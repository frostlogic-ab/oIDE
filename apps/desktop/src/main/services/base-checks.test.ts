import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCheck } from '@oide/protocol';
import { BaseChecksService, type BaseChecksGit } from './base-checks.js';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const CHECKS: ProjectCheck[] = [
  { id: 'lint', name: 'Lint', command: 'pnpm lint', timeoutSec: 60 },
  { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 60 },
];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function harness(opts: { trusted?: boolean; accepted?: boolean; setup?: string; failOn?: Record<string, string[]>; setupExit?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-base-'));
  dirs.push(dir);
  // Which commit each worktree (agent) starts from, and each ref's tip.
  const bases = new Map<string, string>([['/wt/a1', SHA_A], ['/wt/a2', SHA_A], ['/wt/a3', SHA_B]]);
  const tips = new Map<string, string>([['main', SHA_A]]);
  /** sha → check ids that fail there. */
  const failOn = new Map(Object.entries(opts.failOn ?? { [SHA_A]: ['test'] }));
  const order = [SHA_A, SHA_B, SHA_C];
  const added: string[] = [];
  const removed: string[] = [];
  const shaOf = new Map<string, string>();
  const git: BaseChecksGit = {
    mergeBase: vi.fn(async (wt: string) => bases.get(wt)),
    resolve: vi.fn(async (_p: string, ref: string) => tips.get(ref)),
    isAncestor: vi.fn(async (_p: string, a: string, b: string) => order.indexOf(a) <= order.indexOf(b)),
    add: vi.fn(async (_p: string, path: string, sha: string) => {
      added.push(sha);
      shaOf.set(path, sha);
    }),
    remove: vi.fn(async (_p: string, path: string) => void removed.push(path)),
  };
  let running = 0;
  let most = 0;
  const commands: string[] = [];
  const run = vi.fn(async (cwd: string, command: string) => {
    running++;
    most = Math.max(most, running);
    commands.push(command);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (command === opts.setup) return { exitCode: opts.setupExit ?? 0, signal: null };
    const sha = shaOf.get(cwd) ?? '';
    const id = CHECKS.find((c) => c.command === command)?.id ?? '';
    return { exitCode: (failOn.get(sha) ?? []).includes(id) ? 1 : 0, signal: null };
  });
  const onMainChanged = vi.fn();
  const svc = new BaseChecksService({
    userDataDir: dir,
    project: (id) => (id === 'p1' ? { path: '/repo', trusted: opts.trusted ?? true } : undefined),
    checks: async () => ({ checks: CHECKS, accepted: opts.accepted ?? true, hash: 'h1' }),
    setup: async () => opts.setup,
    git,
    run: run as never,
    onMainChanged,
  });
  // The worktree must exist on disk: the temp folder stands in, and the agent's fake path picks its base.
  const compareAs = (agentWt: string, checkIds = ['lint', 'test']) => {
    (git.mergeBase as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => bases.get(agentWt));
    return svc.compare({ projectId: 'p1', worktree: dir, baseRef: 'main', checkIds });
  };
  return { svc, git, run, commands, added, removed, onMainChanged, tips, failOn, compareAs, most: () => most };
}

describe('BaseChecksService', () => {
  it('runs the failed checks once on the merge-base: failing and passing per check', async () => {
    const h = harness();
    const r = await h.compareAs('/wt/a1');
    expect(r).toEqual({ sha: SHA_A, results: { lint: 'passing', test: 'failing' } });
    expect(h.svc.runs).toBe(1);
    expect(h.added).toEqual([SHA_A]);
    // The throwaway worktree is gone afterwards.
    expect(h.removed.length).toBeGreaterThanOrEqual(1);
  });

  it('two agents on the same base cause one base run, not two', async () => {
    const h = harness();
    const [one, two] = await Promise.all([h.compareAs('/wt/a1'), h.compareAs('/wt/a2')]);
    expect(one).toEqual(two);
    expect(h.svc.runs).toBe(1);
    expect(h.commands.filter((c) => c === 'pnpm test')).toHaveLength(1);
    // Later, the result is kept: still one run.
    await h.compareAs('/wt/a1', ['test']);
    expect(h.svc.runs).toBe(1);
  });

  it('a check the first request did not ask for runs once more; a different base runs on its own, one run at a time', async () => {
    const h = harness({ failOn: { [SHA_A]: ['test'], [SHA_B]: [] } });
    await h.compareAs('/wt/a1', ['test']);
    await Promise.all([h.compareAs('/wt/a2', ['lint', 'test']), h.compareAs('/wt/a3', ['test'])]);
    expect(h.svc.runs).toBe(3);
    expect(h.commands.filter((c) => c === 'pnpm test')).toHaveLength(2);
    expect(h.most()).toBe(1);
  });

  it('the setup runs first; a setup that fails tells nothing (unknown)', async () => {
    const h = harness({ setup: 'pnpm install', setupExit: 1 });
    const r = await h.compareAs('/wt/a1');
    expect(h.commands).toEqual(['pnpm install']);
    expect(r?.results).toEqual({ lint: 'unknown', test: 'unknown' });
  });

  it('nothing to compare with: untrusted, a list not accepted, no merge-base', async () => {
    expect(await harness({ trusted: false }).compareAs('/wt/a1')).toBeUndefined();
    expect(await harness({ accepted: false }).compareAs('/wt/a1')).toBeUndefined();
    expect(await harness().compareAs('/wt/none')).toBeUndefined();
  });

  it('remembers what main fails, and forgets it once those checks pass on a newer tip of main', async () => {
    const h = harness({ failOn: { [SHA_A]: ['test'], [SHA_C]: [] } });
    await h.compareAs('/wt/a1');
    expect(h.svc.mainFailing('p1')).toEqual({ ref: 'main', sha: SHA_A, checks: [{ id: 'test', name: 'Test' }] });
    expect(h.onMainChanged).toHaveBeenCalledTimes(1);
    // Nothing moved: no run.
    await h.svc.refresh();
    expect(h.svc.runs).toBe(1);
    // Main moved on and was fixed: one run of the failing check on the new tip.
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.svc.runs).toBe(2);
    expect(h.commands.at(-1)).toBe('pnpm test');
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onMainChanged).toHaveBeenCalledTimes(2);
  });

  it('an older base failing never overrides a newer record', async () => {
    const h = harness({ failOn: { [SHA_A]: ['test'], [SHA_B]: ['lint'] } });
    await h.compareAs('/wt/a3');
    expect(h.svc.mainFailing('p1')?.sha).toBe(SHA_B);
    await h.compareAs('/wt/a1');
    expect(h.svc.mainFailing('p1')).toMatchObject({ sha: SHA_B, checks: [{ id: 'lint', name: 'Lint' }] });
  });
});
