import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCheck } from '@oide/protocol';
import { BaseChecksService, FAILING_TTL_MS, baseResult, hasMissingDependency, type BaseChecksGit } from './base-checks.js';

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

/** What a command does on a commit: exit 1 with this output, or pass. */
type Outcome = { exit: number; output?: string };

function harness(opts: { trusted?: boolean; accepted?: boolean; setup?: string; setupExits?: number[]; on?: Record<string, Record<string, Outcome>>; defaultBranch?: string; cpu?: Array<number | undefined> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-base-'));
  dirs.push(dir);
  // Which commit each agent's worktree starts from, and each ref's tip.
  const bases = new Map<string, string>([['/wt/a1', SHA_A], ['/wt/a2', SHA_A], ['/wt/a3', SHA_B]]);
  const tips = new Map<string, string>([['main', SHA_A], ['release/1.x', SHA_B]]);
  /** sha → check id → outcome (default: Test fails on A with an assertion). */
  const on = new Map(Object.entries(opts.on ?? { [SHA_A]: { test: { exit: 1, output: 'AssertionError: expected 1 to be 2' } } }));
  const added: string[] = [];
  const shaOf = new Map<string, string>();
  const git: BaseChecksGit = {
    mergeBase: vi.fn(async (wt: string) => bases.get(wt)),
    resolve: vi.fn(async (_p: string, ref: string) => tips.get(ref.replace(/^origin\//, ''))),
    defaultBranch: vi.fn(async () => opts.defaultBranch ?? 'main'),
    add: vi.fn(async (_p: string, path: string, sha: string) => {
      added.push(sha);
      shaOf.set(path, sha);
    }),
    remove: vi.fn(async () => undefined),
  };
  let running = 0;
  let most = 0;
  const commands: string[] = [];
  const setupExits = [...(opts.setupExits ?? [])];
  const list = { accepted: opts.accepted ?? true };
  const run = vi.fn(async (cwd: string, command: string) => {
    running++;
    most = Math.max(most, running);
    commands.push(command);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (command === opts.setup) return { exitCode: setupExits.shift() ?? 0, signal: null };
    const id = CHECKS.find((c) => c.command === command)?.id ?? '';
    const o = on.get(shaOf.get(cwd) ?? '')?.[id];
    return { exitCode: o?.exit ?? 0, signal: null };
  });
  // The output a command prints: through onOutput, like runShellCommand.
  const runWithOutput = (async (cwd: string, command: string, o: { onOutput?: (c: string, s: 'stdout' | 'stderr') => void }) => {
    const id = CHECKS.find((c) => c.command === command)?.id ?? '';
    const oc = on.get(shaOf.get(cwd) ?? '')?.[id];
    const out = oc?.output ?? (oc && oc.exit !== 0 ? 'AssertionError: expected 1 to be 2' : undefined);
    if (out) o.onOutput?.(out, 'stdout');
    return run(cwd, command);
  }) as never;
  const onMainChanged = vi.fn();
  const onTipPasses = vi.fn();
  const clock = { now: 1_000_000 };
  const cpu = [...(opts.cpu ?? [])];
  const sleep = vi.fn(async (_ms: number) => void (clock.now += 5_000));
  const svc = new BaseChecksService({
    userDataDir: dir,
    project: (id) => (id === 'p1' ? { path: '/repo', trusted: opts.trusted ?? true } : undefined),
    checks: async () => ({ checks: CHECKS, accepted: list.accepted, hash: 'h1' }),
    setup: async () => opts.setup,
    git,
    run: runWithOutput,
    onMainChanged,
    onTipPasses,
    now: () => clock.now,
    sleep,
    pokeDelayMs: 1,
    ...(opts.cpu ? { machine: { cpuLoad: () => (cpu.length ? cpu.shift() : 0.1) } } : {}),
  });
  // The worktree must exist on disk: the temp folder stands in, and the agent's fake path picks its base.
  const compareAs = (agentWt: string, checkIds = ['lint', 'test'], baseRef = 'main') => {
    (git.mergeBase as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => bases.get(agentWt));
    return svc.compare({ projectId: 'p1', worktree: dir, baseRef, checkIds });
  };
  return { svc, dir, git, run, commands, added, onMainChanged, onTipPasses, tips, on, clock, sleep, compareAs, list, setupExits, most: () => most };
}

describe('baseResult: what a base command says about main', () => {
  it('exit 0 passes; a timeout or load-only output says nothing; a code failure fails', () => {
    expect(baseResult({ exitCode: 0, timedOut: false, output: '' })).toBe('passing');
    expect(baseResult({ exitCode: null, timedOut: true, output: '' })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'Error: EPERM: operation not permitted, rmdir' })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'Test timed out in 5000ms.' })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'Test timed out in 5000ms.\nAssertionError: expected 1 to be 2' })).toBe('failing');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'something broke' })).toBe('failing');
  });

  it('missing dependencies in the base worktree say nothing about main', () => {
    expect(baseResult({ exitCode: 127, timedOut: false, output: '' })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'sh: 1: vitest: not found' })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: "Error: Cannot find module 'vitest'" })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: "'vitest' is not recognized as an internal or external command," })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: ' WARN  Local package.json exists, but node_modules missing, did you mean to install?' })).toBe('unknown');
    expect(hasMissingDependency('src/a.test.ts > adds\nAssertionError: expected 1 to be 2')).toBe(false);
  });

  it('without a setup, only a recognisable code failure counts as main failing', () => {
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'something broke' }, { setup: false })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'AssertionError: expected 1 to be 2' }, { setup: false })).toBe('failing');
    expect(baseResult({ exitCode: 2, timedOut: false, output: "src/a.ts(3,1): error TS2304: Cannot find name 'x'." }, { setup: false })).toBe('failing');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'something broke' }, { setup: true })).toBe('failing');
  });
});

describe('BaseChecksService', () => {
  it('runs the failed checks once on the merge-base: failing and passing per check', async () => {
    const h = harness();
    const r = await h.compareAs('/wt/a1');
    expect(r).toEqual({ sha: SHA_A, results: { lint: 'passing', test: 'failing' } });
    expect(h.svc.runs).toBe(1);
    expect(h.added).toEqual([SHA_A]);
  });

  it('two agents on the same base cause one base run, not two', async () => {
    const h = harness();
    const [one, two] = await Promise.all([h.compareAs('/wt/a1'), h.compareAs('/wt/a2')]);
    expect(one).toEqual(two);
    expect(h.svc.runs).toBe(1);
    expect(h.commands.filter((c) => c === 'pnpm test')).toHaveLength(1);
    await h.compareAs('/wt/a1', ['test']);
    expect(h.svc.runs).toBe(1);
  });

  it('a different base runs on its own, one run at a time', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } } } });
    await Promise.all([h.compareAs('/wt/a1', ['test']), h.compareAs('/wt/a3', ['test'])]);
    await h.svc.settled();
    expect(h.most()).toBe(1);
    expect(h.added).toContain(SHA_B);
  });

  it('a setup that fails tells nothing, and is not kept: the next request tries again', async () => {
    const h = harness({ setup: 'pnpm install', setupExits: [1] });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'unknown', test: 'unknown' });
    expect((await h.compareAs('/wt/a2'))?.results).toEqual({ lint: 'passing', test: 'failing' });
    expect(h.svc.runs).toBe(2);
  });

  it('a base check that only hit the machine (a timeout, EPERM) is unknown, never main failing, and runs again next time', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1, output: 'Error: EPERM, operation not permitted' } } } });
    expect((await h.compareAs('/wt/a1', ['test']))?.results).toEqual({ test: 'unknown' });
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    await h.compareAs('/wt/a2', ['test']);
    expect(h.svc.runs).toBe(2);
  });

  it('waits for the machine before each command, as gate check runs do', async () => {
    const h = harness({ cpu: [0.97, 0.95, 0.2, 0.2] });
    await h.compareAs('/wt/a1');
    expect(h.sleep).toHaveBeenCalledTimes(2);
  });

  it('a failing answer holds for 30 minutes, then the check runs again', async () => {
    const h = harness();
    await h.compareAs('/wt/a1', ['test']);
    h.clock.now += FAILING_TTL_MS - 1;
    await h.compareAs('/wt/a1', ['test']);
    expect(h.svc.runs).toBe(1);
    h.clock.now += 2;
    await h.compareAs('/wt/a1', ['test']);
    expect(h.svc.runs).toBe(2);
  });

  it('nothing to compare with: untrusted, a list not accepted, no merge-base', async () => {
    expect(await harness({ trusted: false }).compareAs('/wt/a1')).toBeUndefined();
    expect(await harness({ accepted: false }).compareAs('/wt/a1')).toBeUndefined();
    expect(await harness().compareAs('/wt/none')).toBeUndefined();
  });
});

describe('BaseChecksService: a project without .oide/setup', () => {
  it('a branch-only failure whose base cannot run the tool (no dependencies) is unknown: it goes back to the builder', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1, output: 'sh: 1: vitest: not found' } } } });
    expect((await h.compareAs('/wt/a1', ['test']))?.results).toEqual({ test: 'unknown' });
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('a failure on the base with no sign of the code is unknown too; an assertion fails', async () => {
    const plain = harness({ on: { [SHA_A]: { test: { exit: 1, output: 'exit status 1' } } } });
    expect((await plain.compareAs('/wt/a1', ['test']))?.results).toEqual({ test: 'unknown' });
    const real = harness({ on: { [SHA_A]: { test: { exit: 1, output: 'FAIL src/a.test.ts\nAssertionError: expected 1 to be 2' } } } });
    expect((await real.compareAs('/wt/a1', ['test']))?.results).toEqual({ test: 'failing' });
  });
});

describe('BaseChecksService: leftovers and an older base', () => {
  it('sweep removes base worktrees a quit or a crash left behind, and prunes the project', async () => {
    const h = harness();
    const left = join(h.svc.root, 'p1', 'aaaaaaaaaaaa');
    mkdirSync(join(left, 'node_modules'), { recursive: true });
    writeFileSync(join(left, 'package.json'), '{}');
    expect(await h.svc.sweep([{ id: 'p1', path: '/repo' }])).toBe(1);
    expect(existsSync(left)).toBe(false);
    expect(h.git.remove).toHaveBeenCalledWith('/repo', join(h.svc.root, 'p1'));
    expect(await h.svc.sweep([{ id: 'p1', path: '/repo' }])).toBe(0);
  });

  it('a check that failed on an older base but passes on main’s tip is reported, so that work can come back', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    h.tips.set('main', SHA_C);
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.onTipPasses).toHaveBeenCalledWith('p1', SHA_A, ['test']);
    // On the tip itself: nothing to report.
    const t = harness();
    await t.compareAs('/wt/a1');
    await t.svc.settled();
    expect(t.onTipPasses).not.toHaveBeenCalled();
  });
});

describe('BaseChecksService: what main fails (Autopilot holds on it)', () => {
  it('a failure on main’s tip is recorded', async () => {
    const h = harness();
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toMatchObject({ ref: 'main', sha: SHA_A, checks: [{ id: 'test', name: 'Test' }] });
    expect(h.onMainChanged).toHaveBeenCalledTimes(1);
  });

  it('a failure on an old base whose check passes on main’s tip records nothing', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    h.tips.set('main', SHA_C);
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.added).toEqual([SHA_A, SHA_C]);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onMainChanged).not.toHaveBeenCalled();
  });

  it('a branch that is not the default one (release, stacked) never sets main’s state', async () => {
    const h = harness({ on: { [SHA_B]: { test: { exit: 1 } } } });
    await h.compareAs('/wt/a3', ['test'], 'release/1.x');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('forgets it once those checks pass on a newer tip; nothing runs while the tip is the same and the answer holds', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    await h.svc.refresh();
    expect(h.svc.runs).toBe(1);
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.svc.runs).toBe(2);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onMainChanged).toHaveBeenCalledTimes(2);
  });

  it('an old record is checked again on the same tip: a failure that was not real clears', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } } } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeDefined();
    h.on.set(SHA_A, {});
    h.clock.now += FAILING_TTL_MS;
    await h.svc.refresh('p1');
    expect(h.svc.runs).toBe(2);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('a fix on main whose run gives no answer (the setup fails there) still ends the hold', async () => {
    const h = harness({ setup: 'pnpm install', on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeDefined();
    h.tips.set('main', SHA_C);
    h.setupExits.push(1);
    await h.svc.refresh('p1');
    expect(h.added).toEqual([SHA_A, SHA_C]);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onMainChanged).toHaveBeenCalledTimes(2);
  });

  it('a new tip is asked about every check of the record, not only the one that failed last', async () => {
    const h = harness({ on: { [SHA_A]: { lint: { exit: 1 }, test: { exit: 1 } }, [SHA_C]: { lint: { exit: 1 } } } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')?.checks.map((c) => c.id)).toEqual(['lint', 'test']);
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.svc.mainFailing('p1')).toMatchObject({ sha: SHA_C, checks: [{ id: 'lint' }] });
  });

  it('on the same tip an unanswered look keeps the hold, and is not run again on every look', async () => {
    const h = harness({ setup: 'pnpm install', on: { [SHA_A]: { test: { exit: 1 } } } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    h.clock.now += FAILING_TTL_MS;
    h.setupExits.push(1);
    await h.svc.refresh('p1');
    expect(h.svc.runs).toBe(2);
    expect(h.svc.mainFailing('p1')).toBeDefined();
    await h.svc.refresh('p1');
    await h.svc.refresh('p1');
    expect(h.svc.runs).toBe(2);
  });

  it('a check list that is no longer accepted ends the hold', async () => {
    const h = harness();
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeDefined();
    h.list.accepted = false;
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('poke is debounced and looks only at projects with a record', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    h.svc.poke('p1');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.git.resolve).not.toHaveBeenCalled();
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    (h.git.resolve as ReturnType<typeof vi.fn>).mockClear();
    h.tips.set('main', SHA_C);
    for (let i = 0; i < 5; i++) h.svc.poke('p1');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.git.resolve).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(h.svc.mainFailing('p1')).toBeUndefined());
  });
});
