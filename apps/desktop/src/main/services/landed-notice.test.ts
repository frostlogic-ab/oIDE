import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { oideNoticeSummary, oideNoticeText } from '@oide/agent-core';
import { LANDED_NOTICE_LIMITS, type AgentSummary, type LandedNoticeMessage, type UserMessage } from '@oide/protocol';
import { GitService } from './git.js';
import { LandedNoticeService, type BaseMove } from './landed-notice.js';
import { PeersService } from './peers.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const configure = (cwd: string) => {
  run(cwd, 'config', 'user.name', 't');
  run(cwd, 'config', 'user.email', 't@t.invalid');
  run(cwd, 'config', 'commit.gpgsign', 'false');
};
const write = (dir: string, file: string, content: string) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), content);
};
const commit = (dir: string, msg: string) => {
  run(dir, 'add', '-A');
  run(dir, 'commit', '-q', '-m', msg);
};

/**
 * A project with a bare origin, its main checkout and one worktree per agent: `a` (waiting, changes
 * src/x.ts), `b` (running, changes src/x.ts too) and `c` (running, changes only src/y.ts). Every change is
 * committed in the agent's branch.
 */
function setup(opts: { enabled?: boolean; bStatus?: AgentSummary['status']; viaPr?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-landed-'));
  dirs.push(root);
  const bare = join(root, 'origin.git');
  const main = join(root, 'main');
  run(root, 'init', '-q', '--bare', '-b', 'main', bare);
  run(root, 'init', '-q', '-b', 'main', main);
  configure(main);
  write(main, 'src/x.ts', 'export const x = 0;\n');
  write(main, 'src/y.ts', 'export const y = 0;\n');
  commit(main, 'base');
  run(main, 'remote', 'add', 'origin', bare);
  run(main, 'push', '-q', '-u', 'origin', 'main');

  const agents = new Map<string, AgentSummary>();
  const addAgent = (id: string, status: AgentSummary['status'], file: string, content: string) => {
    const wt = join(root, `wt-${id}`);
    run(main, 'worktree', 'add', '-q', '-b', `oide/${id}`, wt, 'main');
    write(wt, file, content);
    commit(wt, `${id} work`);
    const a = {
      id,
      projectId: 'p1',
      title: `Agent ${id}`,
      status,
      mode: 'default',
      model: 'opus',
      branch: `oide/${id}`,
      baseRef: 'main',
      worktreePath: wt,
      ...(opts.viaPr ? { pr: { number: 1, url: 'https://github.com/o/r/pull/1', state: 'open' as const, checkedAt: 1 } } : {}),
    } as AgentSummary;
    agents.set(id, a);
    return a;
  };
  addAgent('a', 'ready-for-review', 'src/x.ts', 'export const x = 1; // a\n');
  addAgent('b', opts.bStatus ?? 'running', 'src/x.ts', 'export const x = 2; // b\n');
  addAgent('c', 'running', 'src/y.ts', 'export const y = 3; // c\n');

  const state = { enabled: opts.enabled ?? true };
  const project = { id: 'p1', name: 'P', path: main, trusted: true };
  const sent: { id: string; msg: UserMessage }[] = [];
  const tracked: unknown[] = [];
  const pending: Promise<number>[] = [];
  const moves: BaseMove[] = [];
  const kv = new Map<string, unknown>();

  const peers = new PeersService({ agents: () => [...agents.values()], projectPath: () => main, cardTitle: (a) => (a.id === 'a' ? 'Refactor x' : undefined) });
  // eslint-disable-next-line prefer-const -- the service and git refer to each other
  let landed: LandedNoticeService;
  const git = new GitService({
    ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
    store: {
      ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] } },
      agents: { archivedWorktrees: () => [], archivedCheckouts: () => [] },
    } as never,
    settings: {
      get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never', autoFixPrs: { conflicts: false, ci: false }, landing: { mode: {} } } }),
      onChange: () => () => {},
    } as never,
    worktrees: {} as never,
    projects: { get: () => project, require: () => project, list: () => [project] } as never,
    agents: { list: () => [...agents.values()], get: (id) => agents.get(id), setDiff: () => {}, setPr: () => {}, setKeptBoth: () => {} },
    archiveMerged: vi.fn(async () => {}),
    removeWorktreeOf: vi.fn(async () => false),
    gh: { available: async () => false, prLookup: async () => ({}), prView: async () => undefined, prList: async () => ({ unavailable: true }) } as never,
    onBaseMoved: (m) => {
      moves.push(m);
      pending.push(landed.baseMoved(m));
    },
  });
  landed = new LandedNoticeService({
    peers,
    agent: (id) => agents.get(id),
    projectPath: () => main,
    trusted: () => true,
    enabled: () => state.enabled,
    landsOn: (a) => git.landingRef(a),
    send: (id, msg) => {
      // Like supervisor.send: an idle agent would be woken (it never must be here).
      if (agents.get(id)?.status !== 'running') throw new Error(`woke ${id}`);
      sent.push({ id, msg });
    },
    track: (p) => tracked.push(p),
  });
  const settle = async () => {
    const all = await Promise.all(pending.splice(0));
    return all.reduce((n, x) => n + x, 0);
  };
  const notices = (id: string) => sent.filter((s) => s.id === id).map((s) => s.msg as LandedNoticeMessage);
  /** Another clone merges a change to `file` into main on the remote (a PR merged on GitHub). */
  const mergeOnRemote = (file: string, content: string) => {
    const other = join(root, `other-${Math.random().toString(36).slice(2)}`);
    run(root, 'clone', '-q', '-b', 'main', bare, other);
    configure(other);
    write(other, file, content);
    commit(other, `merged PR touching ${file}`);
    run(other, 'push', '-q', 'origin', 'main');
    return run(other, 'rev-parse', 'HEAD').trim();
  };
  return { root, main, bare, git, landed, agents, state, sent, notices, tracked, moves, settle, mergeOnRemote };
}

describe('Landed work reaches working agents (real git worktrees)', { timeout: 60_000 }, () => {
  it("A's branch merged into main locally: B (running, same file) gets one notice with a conflict predicted; C gets nothing", async () => {
    const t = setup();
    const r = await t.git.mergeLocal('a');
    expect(r.ok).toBe(true);
    expect(await t.settle()).toBe(1);
    expect(t.moves).toHaveLength(1);
    expect(t.moves[0]).toMatchObject({ projectId: 'p1', ref: 'main' });

    expect(t.notices('c')).toEqual([]);
    expect(t.notices('a')).toEqual([]);
    const b = t.notices('b');
    expect(b).toHaveLength(1);
    const msg = b[0]!;
    expect(msg).toMatchObject({ kind: 'oide-notice', notice: 'landed', files: ['src/x.ts'], total: 1, base: 'main', remote: false, conflicts: true });
    expect(msg.landed).toMatchObject({ title: 'Agent a', cardTitle: 'Refactor x' });
    const text = oideNoticeText(msg);
    expect(text).toContain('"src/x.ts"');
    expect(text).toContain('"Agent a" (card "Refactor x")');
    expect(text).toContain('predicted to conflict');
    expect(text).toContain('git merge main');
    expect(text).not.toContain('git fetch');
    expect(text).toContain('Never rebase or force-push');
    expect(text.length).toBeLessThanOrEqual(LANDED_NOTICE_LIMITS.text);
    expect(oideNoticeSummary(msg)).toContain('a conflict is predicted');
    expect(t.tracked).toEqual([{ conflicts: true, files: '1' }]);
  });

  it('a fetch round that finds origin/main moved (a PR merged) sends the same notice, with git fetch first', async () => {
    const t = setup({ viaPr: true });
    const sha = t.mergeOnRemote('src/x.ts', 'export const x = 9; // merged PR\n');
    await t.git.fetchAll();
    expect(await t.settle()).toBe(1);
    expect(t.moves.some((m) => m.ref === 'origin/main' && m.to === sha)).toBe(true);
    expect(t.notices('c')).toEqual([]);
    const b = t.notices('b');
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ notice: 'landed', files: ['src/x.ts'], base: 'origin/main', remote: true, conflicts: true });
    // Nobody oIDE knows landed it: the commit names it.
    expect(b[0]!.landed).toEqual({ sha: sha.slice(0, 12) });
    const text = oideNoticeText(b[0]!);
    expect(text).toContain(`(${sha.slice(0, 7)})`);
    expect(text).toContain('run git fetch, run git merge origin/main');

    // The same move seen again (another fetch, nothing new): nothing more.
    await t.git.fetchAll();
    await t.settle();
    expect(t.notices('b')).toHaveLength(1);
  });

  it('an idle agent gets no notice (keep-current covers it)', async () => {
    const t = setup({ bStatus: 'ready-for-review' });
    await t.git.mergeLocal('a');
    expect(await t.settle()).toBe(0);
    expect(t.sent).toEqual([]);
  });

  it('the same base move never notifies an agent twice', async () => {
    const t = setup();
    await t.git.mergeLocal('a');
    await t.settle();
    expect(t.notices('b')).toHaveLength(1);
    // The same move reported again (twice at once, and later).
    const move = t.moves[0]!;
    const again = await Promise.all([t.landed.baseMoved(move), t.landed.baseMoved({ ...move, landed: undefined })]);
    expect(again).toEqual([0, 0]);
    expect(await t.landed.baseMoved(move)).toBe(0);
    expect(t.notices('b')).toHaveLength(1);
  });

  it('with Tell agents when they change the same files off, nothing is sent', async () => {
    const t = setup({ enabled: false });
    await t.git.mergeLocal('a');
    expect(await t.settle()).toBe(0);
    expect(t.sent).toEqual([]);
    expect(t.tracked).toEqual([]);
  });

  it('an agent that already merged the landed commit hears nothing; a move to a ref it does not land on neither', async () => {
    const t = setup({ viaPr: true });
    // b lands through a PR (origin/main): a local merge into main is not its base moving.
    await t.git.mergeLocal('a');
    expect(await t.settle()).toBe(0);
    // b merged origin/main on its own before oIDE noticed the move.
    const before = run(t.main, 'rev-parse', 'origin/main').trim();
    const sha = t.mergeOnRemote('src/x.ts', 'export const x = 9;\n');
    run(t.main, 'fetch', '-q', 'origin');
    const b = t.agents.get('b')!;
    run(b.worktreePath!, 'merge', '-q', '-X', 'ours', '--no-edit', 'origin/main');
    expect(await t.landed.baseMoved({ projectId: 'p1', ref: 'origin/main', from: before, to: sha })).toBe(0);
    expect(t.sent).toEqual([]);
  });
});
