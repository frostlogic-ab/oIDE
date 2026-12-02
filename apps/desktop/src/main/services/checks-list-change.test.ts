import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, readOideFile } from '@oide/store';
import type { AgentSummary, AgentVerification, Project, Settings } from '@oide/protocol';
import { ChecksService, type ChecksServiceOptions } from './checks.js';
import { checksPlan, VerificationService, verifiedWithoutChecks, type GateEnd } from './verification.js';

/**
 * Regression (ADR 0036 amendment 2026-12-02): a change to `.oide/checks.json` merged on the default branch
 * made every gate after it read "Verified · checks skipped", because a list nobody had accepted yet counted
 * as no list. Real git, the real ChecksService and gate wired as core wires them; only the agents are fake.
 */

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-list-change-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, '.no-global-gitconfig') },
  });
}

const PASS = 'node -e "process.exit(0)"';

function writeList(root: string, checks: Array<{ id: string; command: string; rerun?: boolean }>): void {
  mkdirSync(join(root, '.oide'), { recursive: true });
  const list = checks.map((c) => ({ id: c.id, name: c.id, command: c.command, timeoutSec: 60, ...(c.rerun ? { rerunFiles: { command: 'node -e "0" {files}', report: 'r.json' } } : {}) }));
  writeFileSync(join(root, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: list }, null, 2));
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function setup(opts: { agents?: number; reviewer?: boolean; mainFile?: ChecksServiceOptions['mainFile'] } = {}) {
  // The project: main declares a list, accepted on this machine.
  const repo = temp();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  writeList(repo, [{ id: 'test', command: PASS }]);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'declare checks');
  const project: Project = { id: 'p1', name: 'demo', path: repo, trusted: true, createdAt: 0 };
  const agents = new Map<string, AgentSummary>();
  for (let i = 1; i <= (opts.agents ?? 1); i++) {
    const wt = join(temp(), `wt${i}`);
    git(repo, 'worktree', 'add', '-q', '-b', `oide/a${i}`, wt, 'main');
    agents.set(`a${i}`, { id: `a${i}`, projectId: 'p1', title: `Agent ${i}`, status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/a${i}`, worktreePath: wt } as AgentSummary);
  }
  const settings = defaultSettings();
  settings.agents.verification = { ...settings.agents.verification, checks: true, reviewer: opts.reviewer ?? false, maxRounds: 3, rerunFailedChecks: false };
  const kv = new Map<string, unknown>();
  const checks: ChecksService = new ChecksService({
    userDataDir: temp(),
    kv: { get: <T,>(k: string) => kv.get(k) as T | undefined, set: (k, v) => void kv.set(k, v), delete: (k) => kv.delete(k) },
    settings: {
      get: () => settings,
      forProject: async (path, { trusted }) => {
        const r = await readOideFile(path, 'checks');
        return { checks: trusted ? r.value.checks : [], errors: r.errors };
      },
    },
    projects: { get: (id) => (id === 'p1' ? project : undefined) },
    agents: {
      get: (id) => agents.get(id),
      setChecksRun: (id, run) => {
        const a = agents.get(id);
        if (!a) return;
        const next = { ...a };
        if (run) next.checksRun = run;
        else delete next.checksRun;
        agents.set(id, next);
        checks.noteSummary(next);
      },
    },
    fingerprint: async () => 'fp',
    ...(opts.mainFile ? { mainFile: opts.mainFile } : {}),
  });
  const ends: Array<{ id: string; end: GateEnd }> = [];
  const reviewerStart = vi.fn(async () => ({}));
  const gate: VerificationService = new VerificationService({
    settings: { get: () => settings as Settings },
    agents: {
      get: (id) => agents.get(id),
      spec: () => undefined,
      list: () => [...agents.values()],
      send: async () => undefined,
      setVerification: (id, v) => {
        const a = agents.get(id)!;
        const next = { ...a } as AgentSummary;
        if (v) next.verification = v;
        else delete next.verification;
        agents.set(id, next);
        gate.noteSummary(next);
      },
    },
    projects: { get: (id) => (id === 'p1' ? project : undefined) },
    // As core wires it: the list from main, through checksPlan.
    checks: {
      planned: async (id) => checksPlan(await checks.forProject(agents.get(id)!.projectId)),
      run: (id, trigger, o) => checks.run(id, trigger, o),
      idle: (id) => checks.idle(id),
      cancel: (id) => checks.cancel(id),
      output: (id, c) => checks.output(id, c),
      endReason: (id) => checks.endReason(id),
    },
    reviewer: { whyNot: () => undefined, start: reviewerStart, cancel: async () => undefined, onEnded: () => () => undefined },
    sendFeedback: () => false,
    fingerprint: async () => 'fp-1',
    notifyReady: (id, end) => void ends.push({ id, end }),
  });
  /** Until the gate let go of every agent (it reads git and runs real commands). */
  const settle = async () => {
    await flush();
    await vi.waitFor(
      async () => {
        for (const id of agents.keys()) await checks.idle(id);
        if ([...agents.keys()].some((id) => gate.active(id))) throw new Error('gate still at work');
      },
      { timeout: 20_000, interval: 20 },
    );
    await flush();
  };
  const submit = async (id: string) => {
    gate.noteSubmitted(id);
    gate.noteTurnEnded(id);
    await settle();
  };
  const accept = async () => {
    const info = await checks.forProject('p1');
    await checks.accept('p1', info.hash);
    gate.checksAccepted('p1');
    await settle();
  };
  return { repo, agents, checks, gate, ends, submit, accept, reviewerStart, ver: (id = 'a1') => agents.get(id)?.verification as AgentVerification | undefined };
}

describe('a checks-list change merged on the default branch, then a branch submits (ADR 0036 amendment 2026-12-02)', () => {
  it('holds the gate in checks-missing with "The checks list changed", never Verified with checks skipped', async () => {
    const s = setup();
    await s.accept();
    await s.submit('a1');
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });

    // The incident: the list gains a field (here `rerunFiles`), merged on main. Its hash changes.
    writeList(s.repo, [{ id: 'test', command: PASS, rerun: true }]);
    git(s.repo, 'commit', '-q', '-am', 'checks: rerun failing files');
    expect((await s.checks.forProject('p1')).accepted).toBe(false);

    await s.submit('a1');
    expect(s.ver()).toMatchObject({ state: 'checks-missing', missing: 'not-accepted', checks: 'skipped' });
    expect(s.ver()!.reason).toMatch(/^The checks list changed: accept it in Review/);
    expect(verifiedWithoutChecks(s.ver())).toBe(false);
  });

  it('with the reviewer on, its pass never turns skipped checks into Verified, and no reviewer turn is spent', async () => {
    const s = setup({ reviewer: true });
    await s.accept();
    writeList(s.repo, [{ id: 'test', command: PASS, rerun: true }]);
    git(s.repo, 'commit', '-q', '-am', 'checks: rerun failing files');
    await s.submit('a1');
    expect(s.ver()).toMatchObject({ state: 'checks-missing', missing: 'not-accepted' });
    expect(s.reviewerStart).not.toHaveBeenCalled();
  });

  it('raises one notice for the project, not one per agent; accepting runs every held gate again', async () => {
    const s = setup({ agents: 3 });
    await s.accept();
    writeList(s.repo, [{ id: 'test', command: PASS, rerun: true }]);
    git(s.repo, 'commit', '-q', '-am', 'checks: rerun failing files');
    for (const id of ['a1', 'a2', 'a3']) await s.submit(id);
    for (const id of ['a1', 'a2', 'a3']) expect(s.ver(id)).toMatchObject({ state: 'checks-missing', missing: 'not-accepted' });
    const held = s.ends.filter((e) => e.end.outcome === 'checks-missing');
    expect(held.map((e) => e.end.held?.raised)).toEqual([true, false, false]);

    await s.accept();
    for (const id of ['a1', 'a2', 'a3']) expect(s.ver(id)).toMatchObject({ state: 'verified', checks: 'passed' });

    // The next change to the list raises its own notice again.
    writeList(s.repo, [{ id: 'test', command: PASS }]);
    git(s.repo, 'commit', '-q', '-am', 'checks: drop rerun');
    await s.submit('a1');
    expect(s.ends.at(-1)!.end).toMatchObject({ outcome: 'checks-missing', held: { raised: true } });
  });

  it('a list the main checkout lacks and git cannot read is unreadable: held, never skipped', async () => {
    // Git fails reading the default branch (timed out, a lock, a broken repository).
    const s = setup({ mainFile: async () => Promise.reject(new Error('git timed out')) });
    await s.accept();
    // The main checkout moves off the file (another branch without it), so the default branch is asked.
    git(s.repo, 'checkout', '-q', '--orphan', 'elsewhere');
    git(s.repo, 'rm', '-rq', '--cached', '.');
    rmSync(join(s.repo, '.oide'), { recursive: true, force: true });
    expect(await s.checks.forProject('p1')).toMatchObject({ declared: true, checks: [], exists: false });
    await s.submit('a1');
    expect(s.ver()).toMatchObject({ state: 'checks-missing', missing: 'unreadable', checks: 'skipped' });
    expect(s.ver()!.reason).toMatch(/^Checks file unreadable \(checks\.json could not be read from the default branch: git timed out\)/);
  });

  it('a branch without the file (made before it landed) still has main’s list held, then run', async () => {
    const s = setup();
    // a1's worktree drops the file on its branch: the list comes from main, never from the branch.
    const wt = s.agents.get('a1')!.worktreePath!;
    git(wt, 'rm', '-q', '.oide/checks.json');
    git(wt, 'commit', '-q', '-m', 'no checks here');
    await s.submit('a1');
    expect(s.ver()).toMatchObject({ state: 'checks-missing', missing: 'not-accepted' });
    await s.accept();
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });
  });
});
