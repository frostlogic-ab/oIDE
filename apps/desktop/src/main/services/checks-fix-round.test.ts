import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { worktreeFingerprint } from '@oide/git';
import { defaultSettings, readOideFile } from '@oide/store';
import type { AgentSummary, AgentVerification, Project, UserMessage } from '@oide/protocol';
import { headOf, touchesSetup, wholeListWhy } from './checks-carry.js';
import { ChecksService } from './checks.js';
import { wholePass } from './checked-trees.js';
import { checksPlan, VerificationService } from './verification.js';

/**
 * Fix rounds (wiki verification.md › Fix rounds): after a check-failure send-back the gate reruns only the checks that
 * failed. Real git, the real ChecksService (with checks-carry.ts) and the gate wired as core wires them; only the agent
 * is fake. Each check appends its id to a log outside the worktree, so the test sees what ran.
 */

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-fix-round-'));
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

function setup(opts: { rerunOnlyFailed?: boolean; fixesMain?: boolean } = {}) {
  const log = join(temp(), 'ran.log').replace(/\\/g, '/');
  /** A check that logs its id; `test` fails while the worktree has `bug.txt`. */
  const cmd = (id: string) => `node -e "require('fs').appendFileSync('${log}','${id}\\n'); console.log('${id} ran'); process.exit('${id}'==='test'&&require('fs').existsSync('bug.txt')?1:0)"`;
  const repo = temp();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  mkdirSync(join(repo, '.oide'), { recursive: true });
  const list = ['lint', 'typecheck', 'test'].map((id) => ({ id, name: id, command: cmd(id), timeoutSec: 60 }));
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: list }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'declare checks');
  const project: Project = { id: 'p1', name: 'demo', path: repo, trusted: true, createdAt: 0 };
  const wt = join(temp(), 'wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
  const agents = new Map<string, AgentSummary>([['a1', { id: 'a1', projectId: 'p1', title: 'Agent 1', status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: 'oide/a1', worktreePath: wt } as AgentSummary]]);
  const settings = defaultSettings();
  settings.agents.verification = { ...settings.agents.verification, checks: true, reviewer: false, maxRounds: 3, rerunFailedChecks: false, rerunOnlyFailed: opts.rerunOnlyFailed ?? true };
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
    carry: { head: (cwd) => headOf(cwd), wholeListWhy: (cwd, from, now) => wholeListWhy(cwd, from, now) },
  });
  const sent: UserMessage[] = [];
  const gate: VerificationService = new VerificationService({
    settings: { get: () => settings },
    agents: {
      get: (id) => agents.get(id),
      spec: () => undefined,
      list: () => [...agents.values()],
      send: async (_id, msg) => void sent.push(msg),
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
    notifyReady: () => undefined,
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
  const submit = async () => {
    gate.noteSubmitted('a1');
    gate.noteTurnEnded('a1');
    await settle();
  };
  const accept = async () => {
    const info = await checks.forProject('p1');
    await checks.accept('p1', info.hash);
  };
  /** The checks that ran since the last call, in order. */
  let seen = 0;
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
  /** The builder's first submit fails `test`: it went back as a check-failure round. */
  const failFirst = async () => {
    await accept();
    commit('add a bug', () => writeFileSync(join(wt, 'bug.txt'), 'x\n'));
    await submit();
    expect(ran()).toEqual(['lint', 'typecheck', 'test']);
    expect(agents.get('a1')!.verification).toMatchObject({ state: 'fixing', fixing: 'checks', round: 1 });
  };
  const fix = () => commit('fix the bug', () => rmSync(join(wt, 'bug.txt')));
  return { repo, wt, agents, checks, gate, sent, track, settings, submit, ran, commit, failFirst, fix, run: () => agents.get('a1')!.checksRun!, ver: () => agents.get('a1')!.verification as AgentVerification };
}

// Real git, real processes and two or three gate passes per test: a few seconds each, more on a busy machine.
describe('fix rounds: after a check-failure send-back the gate reruns only the checks that failed', { timeout: 30_000 }, () => {
  it('lint, typecheck and test declared, test fails: the fix round runs only test, the others are carried, Verified', async () => {
    const s = setup();
    await s.failFirst();
    s.fix();
    await s.submit();
    expect(s.ran()).toEqual(['test']);
    expect(s.ver()).toMatchObject({ state: 'verified', checks: 'passed' });
    const rows = s.run().checks;
    expect(rows.map((c) => [c.id, c.status, c.carried?.round])).toEqual([
      ['lint', 'passed', 1],
      ['typecheck', 'passed', 1],
      ['test', 'passed', undefined],
    ]);
    // Never a whole-list answer: landing runs the full list on the merged tree.
    expect(wholePass(['lint', 'typecheck', 'test'].map((id) => ({ id, name: id, command: 'x', timeoutSec: 60 })), rows)).toBe(false);
    // The carried checks keep their output for Review.
    expect((await s.checks.output('a1', 'lint')).text).toContain('lint ran');
    expect(s.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'passed', checks: '2-5', carried: '2-5' }));
    // The builder was told the failed checks run again, and the full list when the work lands.
    const text = JSON.stringify(s.sent);
    expect(text).toContain('check-failure');
  });

  it('a fix commit that touches a lockfile runs the whole list', async () => {
    const s = setup();
    await s.failFirst();
    s.commit('fix and bump deps', () => {
      rmSync(join(s.wt, 'bug.txt'));
      writeFileSync(join(s.wt, 'package-lock.json'), '{"lockfileVersion":3}\n');
    });
    await s.submit();
    expect(s.ran()).toEqual(['lint', 'typecheck', 'test']);
    expect(s.run().checks.some((c) => c.carried)).toBe(false);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });

  it('a changed checks list runs the whole list', async () => {
    const s = setup();
    await s.failFirst();
    s.fix();
    // A person saves another list (here: a longer timeout) and accepts it.
    const list = (await s.checks.forProject('p1')).checks.map((c) => ({ ...c, timeoutSec: 120 }));
    await s.checks.save('p1', list);
    await s.submit();
    expect(s.ran()).toEqual(['lint', 'typecheck', 'test']);
    expect(s.run().checks.some((c) => c.carried)).toBe(false);
  });

  it('main merged into the branch since the failed run: the whole list runs', async () => {
    const s = setup();
    await s.failFirst();
    git(s.repo, 'commit', '-q', '--allow-empty', '-m', 'main moves');
    writeFileSync(join(s.repo, 'other.txt'), 'y\n');
    git(s.repo, 'add', '-A');
    git(s.repo, 'commit', '-q', '-m', 'main adds a file');
    s.fix();
    git(s.wt, 'merge', '-q', '--no-edit', 'main');
    await s.submit();
    expect(s.ran()).toEqual(['lint', 'typecheck', 'test']);
  });

  it('with the setting off, the whole list runs as before', async () => {
    const s = setup({ rerunOnlyFailed: false });
    await s.failFirst();
    s.fix();
    await s.submit();
    expect(s.ran()).toEqual(['lint', 'typecheck', 'test']);
    expect(s.run().checks.some((c) => c.carried)).toBe(false);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });

  it('a main fixer always runs the whole list', async () => {
    const s = setup({ fixesMain: true });
    await s.failFirst();
    s.fix();
    await s.submit();
    expect(s.ran()).toEqual(['lint', 'typecheck', 'test']);
  });

  it('a second fix round that still fails keeps the first round on the carried checks', async () => {
    const s = setup();
    await s.failFirst();
    // The "fix" does not fix it.
    s.commit('try again', () => writeFileSync(join(s.wt, 'notes.txt'), 'tried\n'));
    await s.submit();
    expect(s.ran()).toEqual(['test']);
    expect(s.ver()).toMatchObject({ state: 'fixing', fixing: 'checks', round: 2 });
    s.fix();
    await s.submit();
    expect(s.ran()).toEqual(['test']);
    expect(s.run().checks.filter((c) => c.carried).map((c) => c.carried!.round)).toEqual([1, 1]);
    expect(s.ver()).toMatchObject({ state: 'verified' });
  });
});

describe('checks-carry: when a fix round must run the whole list', () => {
  it('touchesSetup: .oide/setup, .oide/checks.json and lockfiles in any folder', () => {
    for (const p of ['.oide/setup', '.oide/setup.sh', '.oide/checks.json', 'pnpm-lock.yaml', 'packages/x/package-lock.json', 'yarn.lock', 'bun.lockb', '.yarnrc.yml']) expect(touchesSetup(p)).toBe(true);
    for (const p of ['src/a.ts', '.oide/permissions.json', 'docs/pnpm-lock.yaml.md', 'README.md']) expect(touchesSetup(p)).toBe(false);
  });

  it('wholeListWhy: nothing, setup, merged, history and unknown', async () => {
    const repo = temp();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'one');
    const from = { tree: await worktreeFingerprint(repo), head: (await headOf(repo))! };
    expect(from.head).toMatch(/^[0-9a-f]{40}$/);
    // An uncommitted edit of a source file: still safe to carry.
    writeFileSync(join(repo, 'a.txt'), '2\n');
    expect(await wholeListWhy(repo, from, await worktreeFingerprint(repo))).toBeUndefined();
    // A new lockfile, not even committed.
    writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    expect(await wholeListWhy(repo, from, await worktreeFingerprint(repo))).toBe('setup');
    rmSync(join(repo, 'pnpm-lock.yaml'));
    // A merge commit since.
    git(repo, 'commit', '-q', '-am', 'two');
    git(repo, 'checkout', '-q', '-b', 'side', from.head);
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'side');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-edit', 'side');
    expect(await wholeListWhy(repo, from, await worktreeFingerprint(repo))).toBe('merged');
    // History rewritten: the failed run's commit is no longer in the branch.
    git(repo, 'checkout', '-q', '--orphan', 'fresh');
    git(repo, 'commit', '-q', '-m', 'fresh');
    expect(await wholeListWhy(repo, from, await worktreeFingerprint(repo))).toBe('history');
    expect(await wholeListWhy(repo, { tree: 'nope', head: from.head }, from.tree)).toBe('unknown');
  });
});
