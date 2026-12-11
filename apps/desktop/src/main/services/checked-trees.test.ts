import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChecksRunCheck, ProjectCheck } from '@oide/protocol';
import {
  CHECKED_TREES_KEY,
  CHECKED_TREES_MAX,
  CHECKED_TREES_TTL_MS,
  CheckedTrees,
  type CheckedTree,
} from './checked-trees.js';
import { LandingChecksService } from './landing-checks.js';
import { cleanUp, configure, run, setup, WAIT } from './local-landing-testkit.js';

/**
 * Never check the same tree twice (wiki verification.md › Local landing › Batches): the cache of passed answers by
 * tree, on real repositories, and end to end from a gate batch to the landing batch that reuses its answer.
 */

const dirs: string[] = [];
afterEach(async () => {
  await cleanUp();
  for (const d of dirs.splice(0)) {
    try {
      (await import('node:fs')).rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

const TEST: ProjectCheck = { id: 'test', name: 'pnpm test', command: 'pnpm test', timeoutSec: 60 };
const LINT: ProjectCheck = { id: 'lint', name: 'pnpm lint', command: 'pnpm lint', timeoutSec: 60 };
const passed = (c: ProjectCheck): ChecksRunCheck => ({
  id: c.id,
  name: c.name,
  status: 'passed',
  durationMs: 1200,
  exitCode: 0,
});

/** A repository with one commit, and a CheckedTrees over it whose setup and install the test can change. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'oide-checked-trees-'));
  dirs.push(dir);
  run(dir, 'init', '-q', '-b', 'main');
  configure(dir);
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  run(dir, 'add', '-A');
  run(dir, 'commit', '-q', '-m', 'a');
  const kv = new Map<string, unknown>();
  const kvApi = {
    get: <T>(k: string) => kv.get(k) as T | undefined,
    set: (k: string, v: unknown) => void kv.set(k, v),
  };
  const env = { setup: undefined as string | undefined, install: true, now: 1_000_000 };
  const make = () =>
    new CheckedTrees({
      kv: kvApi,
      project: (id) => (id === 'p1' ? { path: dir, trusted: true } : undefined),
      setup: async () => env.setup,
      installDependencies: async () => env.install,
      now: () => env.now,
    });
  const commit = (file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    run(dir, 'add', '-A');
    run(dir, 'commit', '-q', '-m', file);
    return head();
  };
  const head = () => run(dir, 'rev-parse', 'HEAD').trim();
  return { dir, kv, env, make, commit, head };
}

describe('CheckedTrees', () => {
  it('a passed answer is found again for the same tree, list and setup, also from a commit with the same tree', async () => {
    const r = repo();
    const trees = r.make();
    const sha = r.head();
    expect(await trees.record('p1', sha, [LINT, TEST], 'gate-batch', [passed(LINT), passed(TEST)])).toBe(
      true,
    );
    const hit = await trees.find('p1', sha, [LINT, TEST]);
    expect(hit).toMatchObject({
      source: 'gate-batch',
      tree: run(r.dir, 'rev-parse', 'HEAD^{tree}').trim(),
      checks: [{ id: 'lint', name: 'pnpm lint', durationMs: 1200 }, { id: 'test' }],
    });
    // Another commit, same tree (git merge-tree is deterministic: the landing batch's merge commit is new, its tree is not).
    run(r.dir, 'commit', '-q', '--allow-empty', '-m', 'same tree');
    expect(await trees.find('p1', r.head(), [LINT, TEST])).toBeDefined();
    // The tree id itself (a gate run's worktree fingerprint).
    expect(await trees.find('p1', hit!.tree, [LINT, TEST])).toBeDefined();
    // Kept in local state: a new instance (oIDE restarted) finds it.
    expect(await r.make().find('p1', sha, [LINT, TEST])).toBeDefined();
    // Nothing of the output is kept.
    expect(JSON.stringify(r.kv.get(CHECKED_TREES_KEY))).not.toContain('output');
  });

  it('a changed checks list, setup or lockfile never reuses an answer', async () => {
    const r = repo();
    const trees = r.make();
    const sha = r.head();
    await trees.record('p1', sha, [TEST], 'gate-batch', [passed(TEST)]);
    expect(await trees.find('p1', sha, [TEST])).toBeDefined();
    // The list: another command, another timeout, a check more.
    expect(await trees.find('p1', sha, [{ ...TEST, command: 'pnpm test:check' }])).toBeUndefined();
    expect(await trees.find('p1', sha, [{ ...TEST, timeoutSec: 61 }])).toBeUndefined();
    expect(await trees.find('p1', sha, [LINT, TEST])).toBeUndefined();
    // The project's .oide/setup (read from the main checkout, not in the tree).
    r.env.setup = 'pnpm install';
    expect(await trees.find('p1', sha, [TEST])).toBeUndefined();
    r.env.setup = undefined;
    // Installing from the lockfile turned off.
    r.env.install = false;
    expect(await trees.find('p1', sha, [TEST])).toBeUndefined();
    r.env.install = true;
    expect(await trees.find('p1', sha, [TEST])).toBeDefined();
    // A lockfile: a commit adding one, then one changing it.
    const withLock = r.commit('pnpm-lock.yaml', 'lockfileVersion: 9\n');
    await trees.record('p1', withLock, [TEST], 'landing-batch', [passed(TEST)]);
    const changedLock = r.commit('pnpm-lock.yaml', 'lockfileVersion: 9\nfoo: 1\n');
    expect(await trees.find('p1', changedLock, [TEST])).toBeUndefined();
    expect(await trees.find('p1', withLock, [TEST])).toMatchObject({ source: 'landing-batch' });
    // Another project never shares an answer.
    expect(await trees.find('p2', sha, [TEST])).toBeUndefined();
  });

  it('only a whole pass is kept: never a flaky pass, a stop at the first failure, a failure or a timeout', async () => {
    const r = repo();
    const trees = r.make();
    const sha = r.head();
    expect(
      await trees.record('p1', sha, [TEST], 'gate-batch', [
        { ...passed(TEST), status: 'flaky', firstTry: { status: 'failed', exitCode: 1 } },
      ]),
    ).toBe(false);
    expect(await trees.record('p1', sha, [LINT, TEST], 'gate-batch', [passed(LINT)])).toBe(false);
    expect(
      await trees.record('p1', sha, [LINT, TEST], 'gate-batch', [
        passed(LINT),
        { ...passed(TEST), status: 'failed' },
      ]),
    ).toBe(false);
    expect(
      await trees.record('p1', sha, [TEST], 'gate-batch', [{ ...passed(TEST), status: 'timed-out' }]),
    ).toBe(false);
    expect(await trees.record('p1', sha, [LINT, TEST], 'gate-batch', [passed(TEST), passed(LINT)])).toBe(
      false,
    );
    expect(r.kv.get(CHECKED_TREES_KEY)).toBeUndefined();
  });

  it('keeps the last 50 answers, each for 24 h', async () => {
    const kv = new Map<string, unknown>();
    let now = 1_000_000;
    // Git answers for these made-up commits: each is its own tree, with no lockfile.
    const trees = new CheckedTrees({
      kv: {
        get: <T>(k: string) => kv.get(k) as T | undefined,
        set: (k: string, v: unknown) => void kv.set(k, v),
      },
      project: () => ({ path: 'p', trusted: true }),
      setup: async () => undefined,
      git: async (_cwd, args) => (args[0] === 'rev-parse' ? args.at(-1)!.replace('^{tree}', '') : ''),
      now: () => now,
    });
    const shas = Array.from({ length: CHECKED_TREES_MAX + 1 }, (_, i) => i.toString(16).padStart(40, '0'));
    for (const sha of shas) {
      now += 1000;
      expect(await trees.record('p1', sha, [TEST], 'gate-batch', [passed(TEST)])).toBe(true);
    }
    expect((kv.get(CHECKED_TREES_KEY) as CheckedTree[]).length).toBe(CHECKED_TREES_MAX);
    // The oldest went.
    expect(await trees.find('p1', shas[0]!, [TEST])).toBeUndefined();
    expect(await trees.find('p1', shas[1]!, [TEST])).toBeDefined();
    now += CHECKED_TREES_TTL_MS;
    expect(await trees.find('p1', shas.at(-1)!, [TEST])).toBeUndefined();
  });
});

describe('LandingChecksService keeps only whole passes', () => {
  /** A landing checks service on a real repository; `answer` is the fake command. */
  function service(
    checks: ProjectCheck[],
    answer: (command: string, dir: string) => { exitCode: number; output?: string },
  ) {
    const r = repo();
    const trees = r.make();
    const commands: string[] = [];
    const userData = mkdtempSync(join(tmpdir(), 'oide-checked-landing-'));
    dirs.push(userData);
    const svc = new LandingChecksService({
      userDataDir: userData,
      project: () => ({ path: r.dir, trusted: true }),
      checks: async () => ({ checks, accepted: true }),
      setup: async () => undefined,
      installDependencies: async () => false,
      run: (async (
        dir: string,
        command: string,
        o?: { onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void },
      ) => {
        commands.push(command);
        const a = answer(command, dir);
        if (a.output) o?.onOutput?.(a.output, 'stdout');
        return { exitCode: a.exitCode, signal: null };
      }) as never,
      trees: { store: trees, source: 'landing-batch' },
    });
    return { r, trees, svc, commands };
  }

  it('a passed run is kept, and passedBefore answers for it', async () => {
    const t = service([LINT, TEST], () => ({ exitCode: 0 }));
    const sha = t.r.head();
    expect(await t.svc.passedBefore('p1', sha)).toBeUndefined();
    expect(await t.svc.check('p1', sha, new AbortController().signal)).toEqual({ state: 'passed' });
    expect(await t.svc.passedBefore('p1', sha)).toMatchObject({ source: 'landing-batch' });
    await t.svc.dispose();
  });

  it('an unknown answer (no setup, a failure that is not the code) is never kept', async () => {
    const t = service([TEST], () => ({ exitCode: 1, output: 'something went wrong\n' }));
    const sha = t.r.head();
    expect(await t.svc.check('p1', sha, new AbortController().signal)).toMatchObject({ state: 'unknown' });
    expect(await t.svc.passedBefore('p1', sha)).toBeUndefined();
    expect(t.r.kv.get(CHECKED_TREES_KEY)).toBeUndefined();
    await t.svc.dispose();
  });

  it('a flaky pass (its failing test file passed when run once more) is never kept', async () => {
    const check: ProjectCheck = {
      ...TEST,
      rerunFiles: { command: 'pnpm vitest run {files}', report: 'report.json' },
    };
    const t = service([check], (command, dir) => {
      if (command !== TEST.command) return { exitCode: 0 };
      writeFileSync(
        join(dir, 'report.json'),
        JSON.stringify({ testResults: [{ name: 'a.txt', status: 'failed' }] }),
      );
      return { exitCode: 1, output: 'AssertionError: expected 1 to be 2\n' };
    });
    const sha = t.r.head();
    const result = await t.svc.check('p1', sha, new AbortController().signal, { all: true });
    expect(result).toMatchObject({ state: 'passed', rows: [{ row: { status: 'flaky' } }] });
    expect(t.commands).toHaveLength(2);
    expect(await t.svc.passedBefore('p1', sha)).toBeUndefined();
    await t.svc.dispose();
  });
});

describe('Landing reuses a passed gate batch (real repositories)', { timeout: 360_000 }, () => {
  const landed = (t: Awaited<ReturnType<typeof setup>>, n: number) =>
    vi.waitFor(() => expect(t.notices.filter((x) => x.message.startsWith('Merged '))).toHaveLength(n), WAIT);

  it('two agents pass a gate batch, main does not move: landing lands both with no second check run', async () => {
    const t = await setup({ agents: ['a1', 'a2'], batch: 2, trees: true });
    const ends = await t.gateBatch(['a1', 'a2']);
    expect([...ends.values()].map((e) => e.end)).toEqual(['passed', 'passed']);
    // The gate batch's one check ran once, on a tree with both.
    expect(t.gateTrees).toEqual([['a1', 'a2']]);
    // Their reviewers passed (the gate ends Verified on the same worktrees): the landing queue takes them.
    t.landing.start();
    await landed(t, 2);
    // No check ran for the landing batch: the fake command counts every run.
    expect(t.batchTrees).toEqual([]);
    expect(t.gateTrees).toHaveLength(1);
    expect(t.logs.map((l) => l.msg)).toContain('Landing: this tree already passed its checks (gate batch)');
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2, reused: true }]);
    expect(t.mainLog()).toEqual(['Merge oide/a2 (Agent a2)', 'Merge oide/a1 (Agent a1)', 'base']);
    expect(t.notices.map((n) => n.message)).toEqual(
      ['a1', 'a2'].map((id) => `Merged Agent ${id} into main (checked together with 1 other).`),
    );
    await t.dispose();
  });

  it('main moving in between gives a new tree: the checks run again', async () => {
    const t = await setup({ agents: ['a1', 'a2'], batch: 2, trees: true });
    await t.gateBatch(['a1', 'a2']);
    writeFileSync(join(t.main, 'other.txt'), 'someone else\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'other');
    t.landing.start();
    await landed(t, 2);
    expect(t.batchTrees).toEqual([['a1', 'a2']]);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    expect(t.logs.map((l) => l.msg)).not.toContain(
      'Landing: this tree already passed its checks (gate batch)',
    );
    await t.dispose();
  });

  it('a checks list changed since the gate batch: the checks run again', async () => {
    const t = await setup({ agents: ['a1', 'a2'], batch: 2, trees: true });
    await t.gateBatch(['a1', 'a2']);
    t.setChecks([{ ...TEST, command: 'pnpm test:check' }]);
    t.landing.start();
    await landed(t, 2);
    expect(t.batchTrees).toEqual([['a1', 'a2']]);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    await t.dispose();
  });

  it('a main fixer never lands on a kept answer: it goes one at a time', async () => {
    const t = await setup({ agents: ['a1', 'a2'], batch: 2, trees: true, fixers: ['a1'] });
    await t.gateBatch(['a2', 'a1']);
    t.landing.start();
    await landed(t, 2);
    expect(t.batchEnds).toEqual([]);
    expect(t.logs.map((l) => l.msg)).not.toContain(
      'Landing: this tree already passed its checks (gate batch)',
    );
    await t.dispose();
  });
});

describe('ChecksService: a gate run on a tree already passed', () => {
  async function gate(opts: { fixer?: boolean; recorded?: boolean } = {}) {
    const { ChecksService, checksHash } = await import('./checks.js');
    const r = repo();
    // The agent's worktree: main with its work, committed.
    const base = mkdtempSync(join(tmpdir(), 'oide-checked-gate-'));
    dirs.push(base);
    const wt = join(base, 'wt');
    run(r.dir, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
    writeFileSync(join(wt, 'a1.txt'), 'a1 work\n');
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', 'a1');
    const trees = r.make();
    if (opts.recorded !== false)
      await trees.record('p1', run(wt, 'rev-parse', 'HEAD').trim(), [LINT, TEST], 'gate-batch', [
        passed(LINT),
        passed(TEST),
      ]);
    const kv = new Map<string, unknown>([['checks:accepted:p1', checksHash([LINT, TEST])]]);
    const runs: string[] = [];
    let agent = {
      id: 'a1',
      projectId: 'p1',
      title: 'Agent a1',
      status: 'ready-for-review',
      workIn: 'worktree-from-main',
      worktreePath: wt,
    } as unknown as import('@oide/protocol').AgentSummary;
    const checks = new ChecksService({
      userDataDir: join(base, 'user-data'),
      kv: {
        get: <T>(k: string) => kv.get(k) as T | undefined,
        set: (k, v) => void kv.set(k, v),
        delete: (k) => kv.delete(k),
      },
      settings: {
        get: () => ({ agents: { verification: { checks: true } } }) as never,
        forProject: async () => ({ checks: [LINT, TEST], errors: [] }),
      },
      projects: { get: () => ({ id: 'p1', name: 'P', path: r.dir, trusted: true, createdAt: 1 }) as never },
      agents: {
        get: () => agent,
        setChecksRun: (_id, run) => void (agent = { ...agent, checksRun: run } as typeof agent),
      },
      runCommand: (async (_cwd: string, command: string) => {
        runs.push(command);
        return { exitCode: 0, signal: null };
      }) as never,
      mainFile: async () => undefined,
      defaultInstall: async () => undefined,
      passedBefore: async (e) => (opts.fixer ? undefined : trees.find(e.projectId, e.tree, e.checks)),
    });
    await checks.run('a1', 'submit', { rerunFailed: true });
    await checks.idle('a1');
    const out = await checks.output('a1', 'test');
    await checks.dispose();
    return { run: agent.checksRun!, runs, out, tree: run(wt, 'rev-parse', 'HEAD^{tree}').trim() };
  }

  it('ends done with the kept rows and runs nothing', async () => {
    const g = await gate();
    expect(g.runs).toEqual([]);
    expect(g.run).toMatchObject({
      state: 'done',
      fingerprint: g.tree,
      checks: [
        { id: 'lint', status: 'passed', durationMs: 1200 },
        { id: 'test', status: 'passed' },
      ],
    });
    expect(g.out?.text).toContain('did not run this check again');
  });

  it('runs as usual with no kept answer, or for a main fixer', async () => {
    expect((await gate({ recorded: false })).runs).toEqual(['pnpm lint', 'pnpm test']);
    expect((await gate({ fixer: true })).runs).toEqual(['pnpm lint', 'pnpm test']);
  });
});
