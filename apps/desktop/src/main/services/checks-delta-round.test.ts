import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { worktreeFingerprint } from '@oide/git';
import { defaultSettings, readOideFile } from '@oide/store';
import type { AgentSummary, AgentVerification, Project } from '@oide/protocol';
import { deltaSince, headOf, isDocFile, readsDocs, touchesConfig, wholeListWhy } from './checks-carry.js';
import { ChecksService } from './checks.js';
import { wholePass } from './checked-trees.js';
import { checksPlan, VerificationService, type ReviewEnded } from './verification.js';

/**
 * Delta rounds (wiki verification.md › Fix rounds): a resubmit after a review send-back or a conflict round runs only what
 * the change since the checks last passed affects. Real git, the real ChecksService (with checks-carry.ts) and the gate
 * wired as core wires them; only the agent and the reviewer are fake. Each check appends a line to a log outside the
 * worktree, so the test sees what ran (and, for Test on related files, on which files).
 */

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-delta-round-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const GIT_ENV = (cwd: string) => ({ ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, '.no-global-gitconfig') });
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: GIT_ENV(cwd),
  });
}
/** git that may fail (a merge with conflicts). */
function gitMay(cwd: string, ...args: string[]): void {
  try {
    git(cwd, ...args);
  } catch {}
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function setup(opts: { fixesMain?: boolean } = {}) {
  const log = join(temp(), 'ran.log').replace(/\\/g, '/');
  const cmd = (id: string) => `node -e "require('fs').appendFileSync('${log}','${id}\\n'); console.log('${id} ran')"`;
  // Test on related files: logs `test:<files>`.
  const related = `node -e "require('fs').appendFileSync('${log}','test:'+process.argv.slice(1).join(',')+'\\n'); console.log('related ran')" {files}`;
  const repo = temp();
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'docs', 'wiki'), { recursive: true });
  mkdirSync(join(repo, '.oide'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
  writeFileSync(join(repo, 'docs', 'wiki', 'page.md'), '# page\n');
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  const list = [
    { id: 'typecheck', name: 'Typecheck', command: cmd('typecheck'), timeoutSec: 60 },
    { id: 'lint', name: 'Lint', command: cmd('lint'), timeoutSec: 60 },
    { id: 'build', name: 'Build', command: cmd('build'), timeoutSec: 60 },
    { id: 'test', name: 'Test', command: cmd('test'), timeoutSec: 60, relatedFiles: { command: related } },
    { id: 'wiki-lint', name: 'Wiki lint', command: cmd('wiki-lint'), timeoutSec: 60 },
  ];
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: list }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'declare checks');
  const project: Project = { id: 'p1', name: 'demo', path: repo, trusted: true, createdAt: 0 };
  const wt = join(temp(), 'wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
  const agents = new Map<string, AgentSummary>([['a1', { id: 'a1', projectId: 'p1', title: 'Agent 1', status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: 'oide/a1', worktreePath: wt } as AgentSummary]]);
  const settings = defaultSettings();
  settings.agents.verification = { ...settings.agents.verification, checks: true, reviewer: true, reviewWhileChecking: false, maxRounds: 3, rerunFailedChecks: false, rerunOnlyFailed: true };
  const kv = new Map<string, unknown>();
  const track = vi.fn();
  const checks: ChecksService = new ChecksService({
    userDataDir: temp(),
    kv: { get: <T,>(k: string) => kv.get(k) as T | undefined, set: (k, v) => void kv.set(k, v), delete: (k) => kv.delete(k) },
    settings: {
      get: () => settings,
      forProject: async (path, { trusted }) => {
        const r = await readOideFile(path, 'checks');
        // The worktree's dependency install before checks is checks-setup.test.ts's subject: off here.
        return { checks: trusted ? r.value.checks : [], errors: r.errors, installDependencies: false };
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
    track,
    carry: { head: (cwd) => headOf(cwd), wholeListWhy: (cwd, from, now) => wholeListWhy(cwd, from, now), deltaSince: (cwd, from, now) => deltaSince(cwd, from, now) },
  });
  /** The reviewer's next verdicts, in order (then `pass`). */
  const verdicts: Array<'pass' | 'fail'> = [];
  const listeners = new Set<(e: ReviewEnded) => void>();
  const gate: VerificationService = new VerificationService({
    settings: { get: () => settings },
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
    checks: {
      planned: async (id) => checksPlan(await checks.forProject(agents.get(id)!.projectId)),
      run: (id, trigger, o) => checks.run(id, trigger, o),
      idle: (id) => checks.idle(id),
      cancel: (id) => checks.cancel(id),
      output: (id, c) => checks.output(id, c),
      endReason: (id) => checks.endReason(id),
    },
    reviewer: {
      whyNot: () => undefined,
      start: async () => {
        const outcome = verdicts.shift() ?? 'pass';
        setTimeout(() => {
          for (const fn of [...listeners]) fn({ builderId: 'a1', trigger: 'gate', outcome });
        }, 0);
        return { id: 'agt-r' };
      },
      cancel: async () => undefined,
      onEnded: (fn) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    },
    sendFeedback: () => true,
    fingerprint: (id) => worktreeFingerprint(agents.get(id)!.worktreePath!),
    fixesMain: () => opts.fixesMain === true,
    notifyReady: () => undefined,
  });
  const settle = async () => {
    await flush();
    await vi.waitFor(
      async () => {
        await checks.idle('a1');
        const v = agents.get('a1')?.verification;
        if (!v || v.state === 'checking' || v.state === 'reviewing') throw new Error('gate still at work');
      },
      { timeout: 30_000, interval: 20 },
    );
    await flush();
  };
  const submit = async () => {
    gate.noteSubmitted('a1');
    gate.noteTurnEnded('a1');
    await settle();
  };
  let seen = 0;
  /** The checks that ran since the last call, in order. */
  const ran = () => {
    const all = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const out = all.slice(seen);
    seen = all.length;
    return out;
  };
  const commit = (msg: string, edit: () => void) => {
    edit();
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', msg);
  };
  const ALL = ['typecheck', 'lint', 'build', 'test', 'wiki-lint'];
  /** The builder's first submit: every check passes, the reviewer sends it back. */
  const reviewFailsFirst = async () => {
    const info = await checks.forProject('p1');
    await checks.accept('p1', info.hash);
    commit('the feature', () => writeFileSync(join(wt, 'src', 'a.ts'), 'export const a = 2;\n'));
    verdicts.push('fail');
    await submit();
    expect(ran()).toEqual(ALL);
    expect(agents.get('a1')!.verification).toMatchObject({ state: 'fixing', fixing: 'review', round: 1 });
  };
  return { repo, wt, agents, checks, gate, track, verdicts, submit, ran, commit, reviewFailsFirst, ALL, list, run: () => agents.get('a1')!.checksRun!, ver: () => agents.get('a1')!.verification as AgentVerification };
}

// Real git, real processes and two gate passes per test: a few seconds each, more on a busy machine.
describe('delta rounds: a resubmit after a review send-back or a conflict round checks only what changed since the checks passed', { timeout: 30_000 }, () => {
  it('a review fix touching one .ts file runs Typecheck, Lint, Build and Wiki lint in full, and Test on that file only', async () => {
    const s = setup();
    await s.reviewFailsFirst();
    s.commit('address the review', () => writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 2;\n'));
    await s.submit();
    expect(s.ran()).toEqual(['typecheck', 'lint', 'build', 'test:src/b.ts', 'wiki-lint']);
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });
    const rows = s.run().checks;
    expect(rows.find((c) => c.id === 'test')).toMatchObject({ status: 'passed', related: { files: 1, why: 'delta' } });
    expect(rows.some((c) => c.carried)).toBe(false);
    // Never a whole-list answer: landing runs the full list on the merged tree.
    expect(wholePass(s.list, rows)).toBe(false);
    expect((await s.checks.output('a1', 'test')).text).toContain('Running only on the 1 file changed since the checks last passed: src/b.ts');
    expect(s.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'passed', delta: 'code', related_files: '1' }));
  });

  it('a wiki-only review fix runs Wiki lint only; the others keep their pass, "not affected by this change"', async () => {
    const s = setup();
    await s.reviewFailsFirst();
    const head = git(s.wt, 'rev-parse', 'HEAD').trim();
    s.commit('fix the wiki', () => writeFileSync(join(s.wt, 'docs', 'wiki', 'page.md'), '# page\n\nBetter words.\n'));
    await s.submit();
    expect(s.ran()).toEqual(['wiki-lint']);
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });
    const rows = s.run().checks;
    expect(rows.map((c) => [c.id, c.status, c.carried?.unaffected ?? false])).toEqual([
      ['typecheck', 'passed', true],
      ['lint', 'passed', true],
      ['build', 'passed', true],
      ['test', 'passed', true],
      ['wiki-lint', 'passed', false],
    ]);
    expect(rows[0]!.carried!.on).toBe(head.slice(0, 7));
    // The carried checks keep their output for Review.
    expect((await s.checks.output('a1', 'typecheck')).text).toContain('typecheck ran');
    expect(s.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'passed', delta: 'prose', carried: '2-5' }));
  });

  it('a review fix that changes a lockfile runs everything', async () => {
    const s = setup();
    await s.reviewFailsFirst();
    s.commit('fix and bump deps', () => {
      writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 3;\n');
      writeFileSync(join(s.wt, 'package-lock.json'), '{"lockfileVersion":3}\n');
    });
    await s.submit();
    expect(s.ran()).toEqual(s.ALL);
    expect(s.run().checks.some((c) => c.carried || c.related)).toBe(false);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });

  it('a review fix that changes a config file runs everything', async () => {
    const s = setup();
    await s.reviewFailsFirst();
    s.commit('tune tests', () => writeFileSync(join(s.wt, 'vitest.config.ts'), 'export default {};\n'));
    await s.submit();
    expect(s.ran()).toEqual(s.ALL);
  });

  it('a main fixer always runs the whole list', async () => {
    const s = setup({ fixesMain: true });
    await s.reviewFailsFirst();
    s.commit('address the review', () => writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 2;\n'));
    await s.submit();
    expect(s.ran()).toEqual(s.ALL);
  });

  it('a first submit runs the whole list', async () => {
    const s = setup();
    const info = await s.checks.forProject('p1');
    await s.checks.accept('p1', info.hash);
    s.commit('the feature', () => writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 2;\n'));
    await s.submit();
    expect(s.ran()).toEqual(s.ALL);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });

  it("a conflict round: Test runs on the merge's conflicted file and what the agent changed after, not on main's other changes", async () => {
    const s = setup();
    const info = await s.checks.forProject('p1');
    await s.checks.accept('p1', info.hash);
    s.commit('the feature', () => writeFileSync(join(s.wt, 'src', 'a.ts'), 'export const a = 2;\n'));
    await s.submit();
    expect(s.ran()).toEqual(s.ALL);
    expect(s.ver()).toMatchObject({ state: 'verified' });
    // Main moves: it changes a.ts too (a conflict) and adds c.ts (merges cleanly).
    writeFileSync(join(s.repo, 'src', 'a.ts'), 'export const a = 3;\n');
    writeFileSync(join(s.repo, 'src', 'c.ts'), 'export const c = 1;\n');
    git(s.repo, 'add', '-A');
    git(s.repo, 'commit', '-q', '-m', 'main moves');
    expect(await s.gate.conflictRound('a1', async () => undefined)).toBe(true);
    expect(s.ver()).toMatchObject({ state: 'fixing', fixing: 'conflicts' });
    // The agent merges main, resolves the conflict, commits, then touches b.ts.
    gitMay(s.wt, 'merge', '-q', '--no-edit', 'main');
    writeFileSync(join(s.wt, 'src', 'a.ts'), 'export const a = 23;\n');
    git(s.wt, 'add', '-A');
    git(s.wt, 'commit', '-q', '--no-edit');
    s.commit('after the merge', () => writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 9;\n'));
    await s.submit();
    expect(s.ran()).toEqual(['typecheck', 'lint', 'build', 'test:src/a.ts,src/b.ts', 'wiki-lint']);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });
});

describe('checks-carry: what a delta round reads', { timeout: 30_000 }, () => {
  it('touchesConfig, isDocFile and readsDocs', () => {
    for (const p of ['package.json', 'packages/x/package.json', 'tsconfig.json', 'apps/desktop/tsconfig.node.json', 'vitest.config.ts', 'eslint.config.js', 'electron.vite.config.ts', '.prettierrc', 'pnpm-workspace.yaml', 'turbo.json']) expect(touchesConfig(p)).toBe(true);
    for (const p of ['src/a.ts', 'src/config.ts', 'docs/wiki/page.md', 'README.md']) expect(touchesConfig(p)).toBe(false);
    for (const p of ['README.md', 'docs/wiki/pages/verification.md', 'docs/adr/0001.md', 'docs/wiki/raw/design/x.png', '.oide/artifacts/board/board.json', 'a/b.mdx']) expect(isDocFile(p)).toBe(true);
    for (const p of ['src/a.ts', 'md.ts', '.oide/checks.json', 'tools/docs-lint.mjs']) expect(isDocFile(p)).toBe(false);
    expect(readsDocs({ id: 'wiki-lint', name: 'Wiki lint', command: 'pnpm wiki:lint' })).toBe(true);
    expect(readsDocs({ id: 'md', name: 'Markdown', command: 'markdownlint .' })).toBe(true);
    for (const c of [
      { id: 'lint', name: 'Lint', command: 'pnpm lint' },
      { id: 'typecheck', name: 'Typecheck', command: 'pnpm typecheck' },
      { id: 'test', name: 'Test', command: 'pnpm test:check' },
      { id: 'build', name: 'Build', command: 'pnpm build' },
    ])
      expect(readsDocs(c)).toBe(false);
  });

  it('deltaSince: own commits, uncommitted edits, a merge with conflicts; the whole list for setup, config, history and unknown', async () => {
    const repo = temp();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.ts'), '1\n');
    writeFileSync(join(repo, 'b.ts'), '1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'one');
    git(repo, 'checkout', '-q', '-b', 'work');
    const from = { tree: await worktreeFingerprint(repo), head: (await headOf(repo))! };
    expect(await deltaSince(repo, from, from.tree)).toEqual({ files: [] });
    // An own commit and an uncommitted edit.
    writeFileSync(join(repo, 'a.ts'), '2\n');
    git(repo, 'commit', '-q', '-am', 'two');
    writeFileSync(join(repo, 'new.ts'), 'n\n');
    expect(await deltaSince(repo, from, await worktreeFingerprint(repo))).toEqual({ files: ['a.ts', 'new.ts'] });
    rmSync(join(repo, 'new.ts'));
    // Main changes a.ts (a conflict) and adds c.ts (clean); the merge keeps both sides' a.ts.
    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'a.ts'), '3\n');
    writeFileSync(join(repo, 'c.ts'), 'c\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'main');
    git(repo, 'checkout', '-q', 'work');
    gitMay(repo, 'merge', '-q', '--no-edit', 'main');
    writeFileSync(join(repo, 'a.ts'), '23\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '--no-edit');
    expect(await deltaSince(repo, from, await worktreeFingerprint(repo))).toEqual({ files: ['a.ts'] });
    // A lockfile or a config file anywhere in the change: the whole list.
    writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    expect(await deltaSince(repo, from, await worktreeFingerprint(repo))).toEqual({ whole: 'setup' });
    rmSync(join(repo, 'pnpm-lock.yaml'));
    writeFileSync(join(repo, 'tsconfig.json'), '{}\n');
    expect(await deltaSince(repo, from, await worktreeFingerprint(repo))).toEqual({ whole: 'config' });
    rmSync(join(repo, 'tsconfig.json'));
    // History rewritten.
    git(repo, 'checkout', '-q', '--orphan', 'fresh');
    git(repo, 'commit', '-q', '-m', 'fresh');
    expect(await deltaSince(repo, from, await worktreeFingerprint(repo))).toEqual({ whole: 'history' });
    expect(await deltaSince(repo, { tree: 'nope', head: from.head }, from.tree)).toEqual({ whole: 'unknown' });
  });
});
