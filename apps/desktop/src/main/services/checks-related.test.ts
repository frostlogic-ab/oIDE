import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseMergedInFiles, worktreeFingerprint } from '@oide/git';
import { defaultSettings, readOideFile } from '@oide/store';
import type { AgentSummary, AgentVerification, Project } from '@oide/protocol';
import { wholePass } from './checked-trees.js';
import { headOf, wholeListWhy } from './checks-carry.js';
import { needsWholeCheck, RELATED_MAX_FILES, relatedCommand, relatedScope } from './checks-related.js';
import { ChecksService } from './checks.js';
import { checksPlan, VerificationService } from './verification.js';

/**
 * Local landing's recheck (wiki verification.md › Local landing): Verified work whose only change since is main merged
 * in cleanly runs every check whole except one with `relatedFiles`, which runs only the tests related to the files either
 * side changed. Real git, the real ChecksService and the gate wired as core wires them; only the agent is fake. Each
 * check appends what ran to a log outside the worktree.
 */

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-related-'));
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

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function setup(opts: { fixesMain?: boolean } = {}) {
  const log = join(temp(), 'ran.log').replace(/\\/g, '/');
  /** A check that logs its id (and, run on related files, those files). */
  const cmd = (id: string) => `node -e "require('fs').appendFileSync('${log}','${id}'+(process.argv.length>1?' '+process.argv.slice(1).join(','):'')+'\\n'); console.log('${id} ran')"`;
  const repo = temp();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  mkdirSync(join(repo, '.oide'), { recursive: true });
  const list = [
    { id: 'typecheck', name: 'Typecheck', command: cmd('typecheck'), timeoutSec: 60 },
    { id: 'lint', name: 'Lint', command: cmd('lint'), timeoutSec: 60 },
    { id: 'test', name: 'Test', command: cmd('test'), timeoutSec: 60, relatedFiles: { command: `${cmd('test-related')} {files}` } },
    { id: 'build', name: 'Build', command: cmd('build'), timeoutSec: 60 },
  ];
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: list }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'declare checks');
  const project: Project = { id: 'p1', name: 'demo', path: repo, trusted: true, createdAt: 0 };
  const wt = join(temp(), 'wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
  const agents = new Map<string, AgentSummary>([['a1', { id: 'a1', projectId: 'p1', title: 'Agent 1', status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: 'oide/a1', worktreePath: wt } as AgentSummary]]);
  const settings = defaultSettings();
  settings.agents.verification = { ...settings.agents.verification, checks: true, reviewer: false, maxRounds: 3, rerunFailedChecks: false, rerunOnlyFailed: true };
  const kv = new Map<string, unknown>();
  const track = vi.fn();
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
    track,
    carry: { head: (cwd) => headOf(cwd), wholeListWhy: (cwd, from, now) => wholeListWhy(cwd, from, now) },
  });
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
    reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => undefined, onEnded: () => () => undefined },
    sendFeedback: () => false,
    fingerprint: (id) => worktreeFingerprint(agents.get(id)!.worktreePath!),
    fixesMain: () => opts.fixesMain === true,
    mergedMainFiles: (_id, from, now) => baseMergedInFiles(wt, { fromTree: from, currentTree: now, base: 'main' }),
    notifyReady: () => undefined,
    // The test calls `recheck` itself.
    reverifyDelayMs: 3_600_000,
  });
  const settle = async () => {
    await flush();
    await vi.waitFor(
      async () => {
        await checks.idle('a1');
        const v = agents.get('a1')?.verification;
        if (!v || v.state === 'checking') throw new Error('gate still at work');
      },
      { timeout: 30_000, interval: 20 },
    );
    await flush();
  };
  let seen = 0;
  /** The checks that ran since the last call, in order. */
  const ran = () => {
    const all = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const out = all.slice(seen);
    seen = all.length;
    return out;
  };
  const commit = (cwd: string, msg: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(cwd, f, '..'), { recursive: true });
      writeFileSync(join(cwd, f), text);
    }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', msg);
  };
  /** The builder's work, submitted and Verified with the whole list. */
  const verified = async () => {
    await checks.accept('p1', (await checks.forProject('p1')).hash);
    commit(wt, 'branch work', { 'src/feature.ts': 'export const f = 1;\n' });
    gate.noteSubmitted('a1');
    gate.noteTurnEnded('a1');
    await settle();
    expect(ran()).toEqual(['typecheck', 'lint', 'test', 'build']);
    expect(agents.get('a1')!.verification).toMatchObject({ state: 'verified' });
  };
  /** Local landing merges main into the Verified branch, cleanly, and the gate checks it again. */
  const mergeMainAndRecheck = async (mainFiles: Record<string, string>) => {
    commit(repo, 'main moves on', mainFiles);
    git(wt, 'merge', '-q', '--no-edit', 'main');
    const before = agents.get('a1')!.checksRun!;
    await gate.recheck('a1');
    // A new run of the checks, then the gate's end.
    await vi.waitFor(
      () => {
        if (agents.get('a1')!.checksRun === before) throw new Error('no new run yet');
      },
      { timeout: 30_000, interval: 20 },
    );
    await settle();
  };
  return { repo, wt, agents, checks, track, verified, mergeMainAndRecheck, ran, commit, run: () => agents.get('a1')!.checksRun!, ver: () => agents.get('a1')!.verification as AgentVerification };
}

describe('Local landing recheck: main merged in cleanly runs the related tests only', () => {
  it('Typecheck, Lint and Build run whole; Test runs relatedFiles with the files either side changed', async () => {
    const s = setup();
    await s.verified();
    await s.mergeMainAndRecheck({ 'lib/main.ts': 'export const m = 2;\n' });
    expect(s.ran()).toEqual(['typecheck', 'lint', 'test-related lib/main.ts,src/feature.ts', 'build']);
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });
    const rows = s.run().checks;
    expect(rows.map((c) => [c.id, c.status, c.related])).toEqual([
      ['typecheck', 'passed', undefined],
      ['lint', 'passed', undefined],
      ['test', 'passed', { files: 2, why: 'merged-in' }],
      ['build', 'passed', undefined],
    ]);
    // Never a whole-list answer: a related run is not kept in CheckedTrees.
    const list = (await s.checks.forProject('p1')).checks;
    expect(wholePass(list, rows)).toBe(false);
    expect((await s.checks.output('a1', 'test')).text).toContain('only the tests related to the 2 files either side changed');
    expect(s.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'passed', related: '1' }));
  });

  it('a lockfile changed on main: the whole Test runs', async () => {
    const s = setup();
    await s.verified();
    await s.mergeMainAndRecheck({ 'lib/main.ts': 'export const m = 2;\n', 'package-lock.json': '{"lockfileVersion":3}\n' });
    expect(s.ran()).toEqual(['typecheck', 'lint', 'test', 'build']);
    expect(s.run().checks.some((c) => c.related)).toBe(false);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });

  it('a fixer of a failing main runs the whole Test', async () => {
    const s = setup({ fixesMain: true });
    await s.verified();
    await s.mergeMainAndRecheck({ 'lib/main.ts': 'export const m = 2;\n' });
    expect(s.ran()).toEqual(['typecheck', 'lint', 'test', 'build']);
  });

  it('a change of its own since Verified (not only main merged in): the whole Test runs', async () => {
    const s = setup();
    await s.verified();
    s.commit(s.wt, 'more work', { 'src/more.ts': 'export const g = 3;\n' });
    await s.mergeMainAndRecheck({ 'lib/main.ts': 'export const m = 2;\n' });
    expect(s.ran()).toEqual(['typecheck', 'lint', 'test', 'build']);
  });
});

describe('checks-related: when the related tests are enough', () => {
  const all = () => true;

  it('the union of both sides, sorted, without files that are gone', () => {
    expect(relatedScope({ branch: ['src/b.ts', 'src/a.ts'], base: ['lib/c.ts', 'src/a.ts', 'gone.ts'] }, (f) => f !== 'gone.ts')).toEqual({ files: ['lib/c.ts', 'src/a.ts', 'src/b.ts'] });
  });

  it('a lockfile, the setup, the checks list or a test or build config on either side: the whole check', () => {
    for (const f of ['pnpm-lock.yaml', 'packages/x/package-lock.json', '.oide/setup', '.oide/checks.json']) expect(relatedScope({ branch: ['src/a.ts'], base: [f] }, all)).toEqual({ whole: 'setup' });
    for (const f of ['package.json', 'apps/desktop/package.json', 'tsconfig.json', 'packages/x/tsconfig.build.json', 'vitest.config.ts', 'apps/desktop/vitest.workspace.mts', 'vite.config.ts']) {
      expect(needsWholeCheck(f), f).toBe('config');
      expect(relatedScope({ branch: [f], base: [] }, all)).toEqual({ whole: 'config' });
    }
    for (const f of ['src/package.ts', 'docs/tsconfig.md', 'src/vitest.ts']) expect(needsWholeCheck(f), f).toBeUndefined();
  });

  it(`more than ${RELATED_MAX_FILES} files, nothing left, or a path unsafe in a shell line: the whole check`, () => {
    const many = Array.from({ length: RELATED_MAX_FILES + 1 }, (_, i) => `src/f${i}.ts`);
    expect(relatedScope({ branch: many, base: [] }, all)).toEqual({ whole: 'too-many' });
    expect(relatedScope({ branch: ['gone.ts'], base: [] }, () => false)).toEqual({ whole: 'none' });
    expect(relatedScope({ branch: ['src/a b.ts'], base: [] }, all)).toEqual({ whole: 'unsafe' });
    expect(relatedScope({ branch: ['src/a.ts;rm'], base: [] }, all)).toEqual({ whole: 'unsafe' });
  });

  it('relatedCommand puts the files, space-separated, where {files} is', () => {
    expect(relatedCommand('pnpm vitest related --run {files}', ['a.ts', 'b/c.ts'])).toBe('pnpm vitest related --run a.ts b/c.ts');
  });
});
