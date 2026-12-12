import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runShellCommand } from '@oide/git';
import type { ProjectCheck } from '@oide/protocol';
import { BaseChecksService, FAILING_TTL_MS, baseAnswer, baseResult, hasMissingDependency, type BaseChecksGit } from './base-checks.js';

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

/** A setup command that prints what it sees in OIDE_SETUP. */
const PRINT_SETUP = `node -e "console.log('setup=' + process.env.OIDE_SETUP)"`;

/** The install line oIDE runs for a base commit with a `pnpm-lock.yaml` and no `.oide/setup`. */
const PNPM_INSTALL = 'pnpm install --frozen-lockfile --prefer-offline';

function harness(opts: { trusted?: boolean; accepted?: boolean; setup?: string; setupExits?: number[]; files?: Record<string, string[]>; installDependencies?: boolean; on?: Record<string, Record<string, Outcome>>; defaultBranch?: string; cpu?: Array<number | undefined>; holdLookMs?: number; realSetup?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-base-'));
  dirs.push(dir);
  // Which commit each agent's worktree starts from, and each ref's tip.
  const bases = new Map<string, string>([['/wt/a1', SHA_A], ['/wt/a2', SHA_A], ['/wt/a3', SHA_B]]);
  const tips = new Map<string, string>([['main', SHA_A], ['release/1.x', SHA_B]]);
  /** sha → check id → outcome (default: Test fails on A with an assertion). */
  const on = new Map(Object.entries(opts.on ?? { [SHA_A]: { test: { exit: 1, output: 'AssertionError: expected 1 to be 2' } } }));
  const added: string[] = [];
  /** `a..b`: a is an ancestor of b. */
  const ancestors = new Set<string>([`${SHA_A}..${SHA_C}`]);
  const shaOf = new Map<string, string>();
  const git: BaseChecksGit = {
    mergeBase: vi.fn(async (wt: string) => bases.get(wt)),
    // `origin/<b>` is the local branch's tip unless a test sets it on its own.
    resolve: vi.fn(async (_p: string, ref: string) => tips.get(ref) ?? tips.get(ref.replace(/^origin\//, ''))),
    defaultBranch: vi.fn(async () => opts.defaultBranch ?? 'main'),
    isAncestor: vi.fn(async (_p: string, a: string, b: string) => ancestors.has(`${a}..${b}`)),
    add: vi.fn(async (_p: string, path: string, sha: string) => {
      added.push(sha);
      shaOf.set(path, sha);
      // The files the commit has (a lockfile), checked out into the base worktree.
      const files = opts.files?.[sha];
      if (files) {
        mkdirSync(path, { recursive: true });
        for (const f of files) writeFileSync(join(path, f), '');
      }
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
    if (command === opts.setup || command === PNPM_INSTALL) return { exitCode: setupExits.shift() ?? 0, signal: null };
    const id = CHECKS.find((c) => c.command === command)?.id ?? '';
    const o = on.get(shaOf.get(cwd) ?? '')?.[id];
    return { exitCode: o?.exit ?? 0, signal: null };
  });
  // The output a command prints: through onOutput, like runShellCommand.
  const printed: string[] = [];
  const envs = new Map<string, Record<string, string | undefined> | undefined>();
  const runWithOutput = (async (cwd: string, command: string, o: { onOutput?: (c: string, s: 'stdout' | 'stderr') => void; env?: Record<string, string | undefined> }) => {
    envs.set(command, o.env);
    // `realSetup`: the setup runs in a real shell (it sees exactly the env oIDE passes).
    if (opts.realSetup && command === opts.setup) {
      commands.push(command);
      mkdirSync(cwd, { recursive: true }); // git.add is a fake here
      return runShellCommand(cwd, command, { ...o, onOutput: (c) => void printed.push(c) });
    }
    const id = CHECKS.find((c) => c.command === command)?.id ?? '';
    const oc = on.get(shaOf.get(cwd) ?? '')?.[id];
    const out = oc?.output ?? (oc && oc.exit !== 0 ? 'AssertionError: expected 1 to be 2' : undefined);
    if (out) o.onOutput?.(out, 'stdout');
    return run(cwd, command);
  }) as never;
  const onMainChanged = vi.fn();
  const onTipPasses = vi.fn();
  const onHold = vi.fn();
  const fetched: string[] = [];
  const logs: Array<{ level: string; msg: string; data: unknown }> = [];
  const log = {
    debug: (msg: string, data?: unknown) => void logs.push({ level: 'debug', msg, data }),
    info: (msg: string, data?: unknown) => void logs.push({ level: 'info', msg, data }),
    warn: (msg: string, data?: unknown) => void logs.push({ level: 'warn', msg, data }),
  };
  const clock = { now: 1_000_000 };
  const cpu = [...(opts.cpu ?? [])];
  const sleep = vi.fn(async (_ms: number) => void (clock.now += 5_000));
  const svc = new BaseChecksService({
    userDataDir: dir,
    project: (id) => (id === 'p1' ? { path: '/repo', trusted: opts.trusted ?? true } : undefined),
    checks: async () => ({ checks: CHECKS, accepted: list.accepted, hash: 'h1' }),
    setup: async () => opts.setup,
    ...(opts.installDependencies === undefined ? {} : { installDependencies: async () => opts.installDependencies ?? true }),
    git,
    run: runWithOutput,
    onMainChanged,
    onTipPasses,
    onHold,
    fetchMain: async (_id: string, branch: string) => void fetched.push(branch),
    log,
    ...(opts.holdLookMs ? { holdLookMs: opts.holdLookMs } : {}),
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
  return { svc, dir, git, run, envs, printed, commands, added, onMainChanged, onTipPasses, onHold, fetched, logs, ancestors, tips, on, clock, sleep, compareAs, list, setupExits, most: () => most };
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

  it('says why a command gave no answer', () => {
    expect(baseAnswer({ exitCode: null, timedOut: true, output: '' })).toEqual({ r: 'unknown', why: 'timeout' });
    expect(baseAnswer({ exitCode: 127, timedOut: false, output: '' })).toEqual({ r: 'unknown', why: 'missing_tool' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: 'Error: EPERM: operation not permitted, rmdir' })).toEqual({ r: 'unknown', why: 'machine' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: 'something broke' }, { setup: false })).toEqual({ r: 'unknown', why: 'no_setup' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: 'something broke' })).toEqual({ r: 'failing' });
  });

  it('without a setup, only a recognisable code failure counts as main failing', () => {
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'something broke' }, { setup: false })).toBe('unknown');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'AssertionError: expected 1 to be 2' }, { setup: false })).toBe('failing');
    expect(baseResult({ exitCode: 2, timedOut: false, output: "src/a.ts(3,1): error TS2304: Cannot find name 'x'." }, { setup: false })).toBe('failing');
    expect(baseResult({ exitCode: 1, timedOut: false, output: 'something broke' }, { setup: true })).toBe('failing');
  });
});

describe('baseAnswer: a type error that only says a dependency is not installed', () => {
  // The real output of `pnpm build` in a base worktree without node_modules (card c_qp8gh9bnud).
  const NO_NODE_MODULES =
    "apps/functions build$ tsc --noEmit\napps/functions build: error TS2688: Cannot find type definition file for 'deno'.\napps/functions build:   The file is in the program because:\napps/functions build:     Entry point of type library 'deno' specified in compilerOptions\n WARN  Local package.json exists, but node_modules missing, did you mean to install?\n";

  it('pnpm’s node_modules-missing warning with a TS2688 error is unknown, with and without a setup', () => {
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: NO_NODE_MODULES }, { setup: true })).toEqual({ r: 'unknown', why: 'missing_tool' });
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: NO_NODE_MODULES }, { setup: false })).toEqual({ r: 'unknown', why: 'missing_tool' });
  });

  it('the node_modules-missing warning is decisive, whatever else the output says', () => {
    const out = `${NO_NODE_MODULES}src/a.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.`;
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: out })).toEqual({ r: 'unknown', why: 'missing_tool' });
  });

  it('a TS2307 on a package alone, without the warning, is unknown', () => {
    const out = "src/a.ts(1,20): error TS2307: Cannot find module 'x' or its corresponding type declarations.";
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: out })).toEqual({ r: 'unknown', why: 'missing_tool' });
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: out }, { setup: false })).toEqual({ r: 'unknown', why: 'missing_tool' });
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: "error TS2688: Cannot find type definition file for 'node'." })).toEqual({ r: 'unknown', why: 'missing_tool' });
  });

  it('a real code failure next to a TS2307 still fails', () => {
    const missing = "src/a.ts(1,20): error TS2307: Cannot find module 'x' or its corresponding type declarations.";
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: `${missing}\nsrc/b.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.` })).toEqual({ r: 'failing' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: `${missing}\nAssertionError: expected 1 to be 2` })).toEqual({ r: 'failing' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: `${missing}\n✖ 3 problems (3 errors, 0 warnings)` })).toEqual({ r: 'failing' });
  });

  it('a missing relative module is the code’s own error', () => {
    const out = "src/a.ts(1,20): error TS2307: Cannot find module './gone' or its corresponding type declarations.";
    expect(baseAnswer({ exitCode: 2, timedOut: false, output: out })).toEqual({ r: 'failing' });
  });
});

describe('baseAnswer: what passing tests print is not the failure', () => {
  // The shape of the `pnpm test:check` logs of 45eb72e: passing tests log expected errors, one test timed out.
  const passingNoise = [
    ' RUN  v3.2.4 C:/repo',
    '',
    'stderr | test/security/round2-logs.test.ts > logs > keeps the stack out of the log',
    'TypeError: boom',
    '    at test/security/round2-logs.test.ts:12:11',
    '',
    'stderr | test/integration/archive.test.ts > archive > rejects a bad usage line',
    'contextWindow: Too small: expected number to be >0',
    "Cannot find module 'optional-native-thing'",
    '',
    ' ✓ test/security/round2-logs.test.ts (4 tests) 30ms',
    ' ✓ test/integration/archive.test.ts (9 tests) 120ms',
    ' ❯ test/integration/slow.test.ts (2 tests | 1 failed) 20040ms',
  ].join('\n');
  const report = (body: string) =>
    [passingNoise, '', '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯', '', ' FAIL  test/integration/slow.test.ts > slow > loads', body, '', '⎯⎯⎯⎯⎯⎯[1/1]⎯', '', ' Test Files  1 failed | 2 passed (3)', '      Tests  1 failed | 14 passed (15)'].join('\n');

  it('a run whose only failure is a test timeout is the machine, not main failing', () => {
    const out = report('Error: Test timed out in 20000ms.\nIf this is a long-running test, pass a timeout value as the last argument.');
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: out })).toEqual({ r: 'unknown', why: 'machine' });
  });

  it('a real assertion in the failure report still fails, and with colours on', () => {
    const out = report('AssertionError: expected 2 to be 3');
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: out })).toEqual({ r: 'failing' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: out.replace('Failed Tests 1', '\x1b[1m\x1b[41m Failed Tests 1 \x1b[49m\x1b[22m') })).toEqual({ r: 'failing' });
  });

  it('a failure report of a plain error with a setup fails; without one it says nothing', () => {
    const out = report('Error: something went wrong in loads');
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: out })).toEqual({ r: 'failing' });
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: out }, { setup: false })).toEqual({ r: 'unknown', why: 'no_setup' });
  });

  it('output without a runner failure report is read whole, as before', () => {
    expect(baseAnswer({ exitCode: 1, timedOut: false, output: `${passingNoise}\nError: Test timed out in 20000ms.` })).toEqual({ r: 'failing' });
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

  it('the setup command sees OIDE_SETUP=1 (a real shell); the checks do not', async () => {
    const h = harness({ setup: PRINT_SETUP, realSetup: true });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'passing', test: 'failing' });
    expect(h.envs.get(h.commands[0]!)).toEqual({ OIDE_CHECK_RUN: '1', OIDE_SETUP: '1' });
    expect(h.envs.get('pnpm test')).toEqual({ OIDE_CHECK_RUN: '1' });
    expect(h.printed.join('').trim()).toBe('setup=1');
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

describe('BaseChecksService: the failing test files run once more (rerunFiles), as gate and landing checks do', () => {
  const TEST: ProjectCheck = { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 60, rerunFiles: { command: 'pnpm vitest run {files}', report: 'report.json' } };

  /** `first`: what the whole run prints and whether it writes the report; `again`: the rerun of a.test.ts. */
  function rerunHarness(o: { first: string; report?: boolean; again?: Outcome; staleReport?: boolean; rerunFailed?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'oide-base-rerun-'));
    dirs.push(dir);
    const commands: string[] = [];
    const git: BaseChecksGit = {
      mergeBase: async () => SHA_A,
      resolve: async () => SHA_A,
      defaultBranch: async () => 'main',
      add: async (_p, path) => {
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, 'a.test.ts'), '');
        // A report the base commit carries: it must never name this run's failures.
        if (o.staleReport) writeFileSync(join(path, 'report.json'), JSON.stringify({ testResults: [{ name: 'a.test.ts', status: 'failed' }] }));
      },
      remove: async () => undefined,
    };
    const run = (async (cwd: string, command: string, opts: { onOutput?: (c: string, s: 'stdout' | 'stderr') => void }) => {
      commands.push(command);
      if (command === TEST.command) {
        if (o.report ?? true) writeFileSync(join(cwd, 'report.json'), JSON.stringify({ testResults: [{ name: join(cwd, 'a.test.ts'), status: 'failed' }, { name: join(cwd, 'b.test.ts'), status: 'passed' }] }));
        opts.onOutput?.(o.first, 'stdout');
        return { exitCode: 1, signal: null };
      }
      if (command === 'pnpm install') return { exitCode: 0, signal: null };
      if (o.again?.output) opts.onOutput?.(o.again.output, 'stdout');
      return { exitCode: o.again?.exit ?? 0, signal: null };
    }) as never;
    const svc = new BaseChecksService({
      userDataDir: dir,
      project: () => ({ path: '/repo', trusted: true }),
      checks: async () => ({ checks: [TEST], accepted: true, hash: 'h1' }),
      setup: async () => 'pnpm install',
      git,
      run,
      ...(o.rerunFailed === undefined ? {} : { rerunFailed: () => o.rerunFailed! }),
      now: () => 1_000_000,
      sleep: async () => undefined,
    });
    const compare = async () => (await svc.compare({ projectId: 'p1', worktree: dir, baseRef: 'main', checkIds: ['test'] }))?.results.test;
    return { svc, commands, compare };
  }

  const TIMED_OUT = ' FAIL  a.test.ts > waits\nError: Test timed out in 20000ms.\n Test Files  1 failed | 1 passed (2)';
  const ASSERTION = ' FAIL  a.test.ts > adds\nAssertionError: expected 1 to be 2\n Test Files  1 failed | 1 passed (2)';

  it('one load-timed-out test that passes on its own: main passes, and only its file ran again', async () => {
    const h = rerunHarness({ first: TIMED_OUT });
    expect(await h.compare()).toBe('passing');
    expect(h.commands).toEqual(['pnpm install', 'pnpm test', 'pnpm vitest run a.test.ts']);
  });

  it('a file that fails again on its own: main fails, with the rerun’s failure as the excerpt', async () => {
    const h = rerunHarness({ first: ASSERTION, again: { exit: 1, output: 'AssertionError: expected 3 to be 4' } });
    expect(await h.compare()).toBe('failing');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')?.checks).toEqual([{ id: 'test', name: 'Test' }]);
    expect(h.svc.takeExcerpt('p1', SHA_A, 'test')).toContain('expected 3 to be 4');
  });

  it('no rerun with Run failed checks again off, without a fresh report, or with only a stale one from the commit', async () => {
    const off = rerunHarness({ first: ASSERTION, rerunFailed: false });
    expect(await off.compare()).toBe('failing');
    expect(off.commands).toEqual(['pnpm install', 'pnpm test']);
    const none = rerunHarness({ first: ASSERTION, report: false });
    expect(await none.compare()).toBe('failing');
    expect(none.commands).toEqual(['pnpm install', 'pnpm test']);
    const stale = rerunHarness({ first: ASSERTION, report: false, staleReport: true });
    expect(await stale.compare()).toBe('failing');
    expect(stale.commands).toEqual(['pnpm install', 'pnpm test']);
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

describe('BaseChecksService: no .oide/setup, a lockfile in the base commit', () => {
  /** A failure with no sign of the code: `no_setup` without dependencies, main failing with them. */
  const plainFailure = { [SHA_A]: { test: { exit: 1, output: 'exit status 1' } } };
  const lockfile = { [SHA_A]: ['package.json', 'pnpm-lock.yaml'] };

  it('installs from the lockfile in the base worktree first, then runs the checks, judged as with a setup', async () => {
    const h = harness({ files: lockfile, on: plainFailure });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'passing', test: 'failing' });
    expect(h.commands).toEqual([PNPM_INSTALL, 'pnpm lint', 'pnpm test']);
    const wt = (h.git.add as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string;
    expect(h.run.mock.calls[0]).toEqual([wt, PNPM_INSTALL]);
    expect(h.logs).toContainEqual({ level: 'debug', msg: 'base checks: installing dependencies from the lockfile', data: { project: 'p1', lockfile: 'pnpm-lock.yaml' } });
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toMatchObject({ sha: SHA_A, checks: [{ id: 'test' }] });
  });

  it('an install that fails tells nothing: every check unknown with why setup, and no main record', async () => {
    const h = harness({ files: lockfile, on: plainFailure, setupExits: [1] });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'unknown', test: 'unknown' });
    expect(h.commands).toEqual([PNPM_INSTALL]);
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('a declared .oide/setup runs instead of the lockfile install', async () => {
    const h = harness({ files: lockfile, on: plainFailure, setup: 'make deps' });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'passing', test: 'failing' });
    expect(h.commands).toEqual(['make deps', 'pnpm lint', 'pnpm test']);
  });

  it('installDependencies: false runs no install: as before, no_setup', async () => {
    const h = harness({ files: lockfile, on: plainFailure, installDependencies: false });
    expect((await h.compareAs('/wt/a1'))?.results).toEqual({ lint: 'passing', test: 'unknown' });
    expect(h.commands).toEqual(['pnpm lint', 'pnpm test']);
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('an untrusted project runs nothing, no install either', async () => {
    const h = harness({ files: lockfile, on: plainFailure, trusted: false });
    expect(await h.compareAs('/wt/a1')).toBeUndefined();
    expect(h.run).not.toHaveBeenCalled();
    expect(h.added).toEqual([]);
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

  it('a base that is main’s tip is recorded before compare answers: the gate never says base-failing while main has no hold', async () => {
    const h = harness();
    await h.compareAs('/wt/a1');
    // No `settled()`: Autopilot may evaluate the moment the gate publishes `base-failing`.
    expect(h.svc.mainHold('p1')).toEqual({ check: 'Test' });
    expect(h.onMainChanged).toHaveBeenCalledTimes(1);
    expect(h.svc.runs).toBe(1);
  });

  it('a type error from dependencies that are not installed records no main failure', async () => {
    const output =
      "apps/functions build: error TS2688: Cannot find type definition file for 'deno'.\n WARN  Local package.json exists, but node_modules missing, did you mean to install?";
    const h = harness({ on: { [SHA_A]: { test: { exit: 2, output } } } });
    const r = await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(r?.results.test).toBe('unknown');
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onMainChanged).not.toHaveBeenCalled();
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
    // One look: `main` and `origin/main`.
    expect(h.git.resolve).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(h.svc.mainFailing('p1')).toBeUndefined());
  });
});

describe('BaseChecksService: the hold ends once main is fixed, without a restart', () => {
  /** Main (A) fails Test; recorded by the gate. */
  async function held(o: Parameters<typeof harness>[0] = {}) {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} }, ...o });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toMatchObject({ ref: 'main', sha: SHA_A });
    return h;
  }

  it('a fix merged on GitHub only (origin/main ahead of the local main): the hold fetches main on its own and ends', async () => {
    const h = await held();
    h.tips.set('origin/main', SHA_C);
    await h.svc.lookWhileHolding();
    expect(h.fetched).toEqual(['main']);
    expect(h.added).toEqual([SHA_A, SHA_C]);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.logs).toContainEqual({ level: 'info', msg: 'Autopilot hold ended', data: { project: 'p1', ref: 'main', tipRef: 'origin/main', sha: SHA_A.slice(0, 12), checks: 'Test', why: 'tip_moved' } });
  });

  it('while it holds, the look runs on its own timer (whatever the background fetch says), and stops with the hold', async () => {
    const h = await held({ holdLookMs: 5 });
    h.tips.set('origin/main', SHA_C);
    await vi.waitFor(() => expect(h.svc.mainFailing('p1')).toBeUndefined());
    expect(h.fetched.length).toBeGreaterThan(0);
    const n = h.fetched.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(h.fetched.length).toBe(n);
    await h.svc.dispose();
  });

  it('a record on origin/main ends with a local commit that fixes it, before it is pushed', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    await h.compareAs('/wt/a1', ['test'], 'origin/main');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toMatchObject({ ref: 'origin/main', sha: SHA_A });
    h.tips.set('origin/main', SHA_A);
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.svc.mainFailing('p1')).toBeUndefined();
  });

  it('branches that went apart: the record’s own ref is the tip', async () => {
    const h = await held();
    h.tips.set('origin/main', SHA_B);
    h.clock.now += FAILING_TTL_MS;
    await h.svc.refresh('p1');
    expect(h.svc.mainFailing('p1')).toMatchObject({ sha: SHA_A });
  });

  it('Check main again: a fix outside git (same tip) ends the hold at once; a plain look keeps the kept answer', async () => {
    const h = await held();
    h.on.set(SHA_A, {});
    await h.svc.refresh('p1');
    expect(h.svc.mainFailing('p1')).toBeDefined();
    expect(await h.svc.checkNow('p1')).toEqual({ state: 'passing', sha: SHA_A.slice(0, 12) });
    expect(h.fetched).toEqual(['main']);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onHold).toHaveBeenLastCalledWith({ kind: 'ended', why: 'passing' });
    expect(await h.svc.checkNow('p1')).toEqual({ state: 'none' });
  });

  it('Check main again keeps the hold while main still fails, and two clicks run once', async () => {
    const h = await held();
    const [a, b] = await Promise.all([h.svc.checkNow('p1'), h.svc.checkNow('p1')]);
    expect(a).toEqual({ state: 'failing', check: 'Test', sha: SHA_A.slice(0, 12) });
    expect(b).toBe(a);
    expect(h.svc.runs).toBe(2);
    expect(h.svc.mainFailing('p1')).toBeDefined();
  });

  it('no answer on the same tip twice: the hold says oIDE could not run the check, and why', async () => {
    const h = await held({ setup: 'pnpm install' });
    h.setupExits.push(1);
    expect(await h.svc.checkNow('p1')).toEqual({ state: 'unknown', check: 'Test', sha: SHA_A.slice(0, 12), why: 'setup' });
    expect(h.svc.mainHold('p1')).toEqual({ check: 'Test' });
    const changes = h.onMainChanged.mock.calls.length;
    h.setupExits.push(1);
    await h.svc.checkNow('p1');
    expect(h.svc.mainHold('p1')).toEqual({ check: 'Test', unknown: 'setup' });
    // Autopilot shows it: main changed for it.
    expect(h.onMainChanged.mock.calls.length).toBe(changes + 1);
    // An answer resets the count.
    await h.svc.checkNow('p1');
    expect(h.svc.mainHold('p1')).toEqual({ check: 'Test' });
  });

  it('main.log has a line at info when a hold starts and when it ends, with no output', async () => {
    const h = await held();
    expect(h.logs).toContainEqual({ level: 'info', msg: 'Autopilot hold started: main fails a check', data: { project: 'p1', ref: 'main', sha: SHA_A.slice(0, 12), checks: 'Test' } });
    expect(h.onHold).toHaveBeenCalledWith({ kind: 'started' });
    h.tips.set('main', SHA_C);
    await h.svc.refresh('p1');
    expect(h.logs.filter((l) => l.level === 'info').map((l) => l.msg)).toEqual(['Autopilot hold started: main fails a check', 'Autopilot hold ended']);
    expect(JSON.stringify(h.logs)).not.toContain('AssertionError');
  });

  it('a check the list no longer declares ends the hold as "list changed"', async () => {
    const h = await held();
    h.list.accepted = false;
    await h.svc.checkNow('p1');
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    expect(h.onHold).toHaveBeenLastCalledWith({ kind: 'ended', why: 'list_changed' });
  });
});

describe('BaseChecksService: what a fixer card of a failing main needs (Fix main on its own)', () => {
  it('hands the failing part of the output over once, and remembers the last commit a check passed on', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1, output: 'building…\nok 1\n\u001b[31mAssertionError: expected 1 to be 2\u001b[0m\n  at test.ts:3' } }, [SHA_B]: {} } });
    // B (an older base, the release branch's tip here) passes Test; A (main's tip) fails it.
    await h.compareAs('/wt/a3', ['test']);
    expect(h.svc.lastPassing('p1', 'test')).toBe(SHA_B);
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toMatchObject({ sha: SHA_A, checks: [{ id: 'test' }] });
    const excerpt = h.svc.takeExcerpt('p1', SHA_A, 'test');
    // From the line before the failure, colours removed; nothing for a passing check, and only once.
    expect(excerpt).toBe('ok 1\nAssertionError: expected 1 to be 2\n  at test.ts:3');
    expect(h.svc.takeExcerpt('p1', SHA_A, 'test')).toBeUndefined();
    expect(h.svc.takeExcerpt('p1', SHA_A, 'lint')).toBeUndefined();
  });

  it('lookNow fetches main and looks at its tip at once: a merged fix ends the hold', async () => {
    const h = harness({ on: { [SHA_A]: { test: { exit: 1 } }, [SHA_C]: {} } });
    await h.compareAs('/wt/a1');
    await h.svc.settled();
    expect(h.svc.mainFailing('p1')).toBeDefined();
    h.tips.set('main', SHA_C);
    await h.svc.lookNow('p1');
    expect(h.fetched).toEqual(['main']);
    expect(h.svc.mainFailing('p1')).toBeUndefined();
    // Nothing holds: nothing is fetched.
    await h.svc.lookNow('p1');
    expect(h.fetched).toEqual(['main']);
  });
});
