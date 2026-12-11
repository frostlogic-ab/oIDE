import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runShellCommand } from '@oide/git';
import type { ProjectCheck } from '@oide/protocol';
import { LandingChecksService, type LandingChecksOptions } from './landing-checks.js';

/** The landing worktree on a real repository; the commands (install, checks) are fakes that read and write its folder. */

const dirs: string[] = [];
const services: LandingChecksService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const live = () => new AbortController().signal;
type Answer = { exitCode?: number; output?: string };

function setup(o: { answers?: (command: string, dir: string, signal?: AbortSignal) => Answer | Promise<Answer>; checks?: ProjectCheck[]; accepted?: boolean } & Partial<Omit<LandingChecksOptions, 'checks'>> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-batch-'));
  dirs.push(root);
  const main = join(root, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t.invalid'], ['commit.gpgsign', 'false']] as const) git(main, 'config', k, v);
  const commit = (files: Record<string, string>) => {
    for (const [f, body] of Object.entries(files)) writeFileSync(join(main, f), body);
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '-m', 'c');
    return git(main, 'rev-parse', 'HEAD');
  };
  const first = commit({ '.gitignore': 'node_modules\n', 'pnpm-lock.yaml': 'v1\n', 'a.txt': '1\n' });
  const project = { path: main, trusted: true };
  const ran: string[] = [];
  const { answers, checks, accepted, ...rest } = o;
  const make = () => {
    const s = new LandingChecksService({
      userDataDir: join(root, 'data'),
      project: (id) => (id === 'p1' ? project : undefined),
      checks: async () => ({ checks: checks ?? [{ id: 'test', name: 'Test', command: 'test', timeoutSec: 60 }], accepted: accepted ?? true }),
      setup: async () => undefined,
      run: async (dir, command, opts) => {
        ran.push(command);
        if (command.startsWith('pnpm install')) mkdirSync(join(dir, 'node_modules'), { recursive: true });
        const a = (await answers?.(command, dir, opts?.signal)) ?? {};
        if (a.output) opts?.onOutput?.(a.output, 'stdout');
        return { exitCode: a.exitCode ?? 0, signal: null };
      },
      ...rest,
    });
    services.push(s);
    return s;
  };
  return { root, main, first, commit, project, ran, make, service: make() };
}

const INSTALL = 'pnpm install --frozen-lockfile --prefer-offline';

describe('LandingChecksService', { timeout: 60_000 }, () => {
  it('installs the dependencies once, keeps them between batches, and installs again when the lockfile or the setup changes', async () => {
    const oide: { setup?: string } = {};
    const t = setup({ setup: async () => oide.setup });
    const dir = t.service.dirOf('p1');
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'passed' });
    expect(t.ran).toEqual([INSTALL, 'test']);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(t.first);
    expect(git(dir, 'branch', '--show-current')).toBe('');
    writeFileSync(join(dir, 'node_modules', 'kept'), '');
    // What a check left behind: an edit of a tracked file and an untracked file are gone, ignored files stay.
    writeFileSync(join(dir, 'a.txt'), 'left by a check\n');
    writeFileSync(join(dir, 'left.txt'), 'x');

    const second = t.commit({ 'a.txt': '2\n' });
    expect(await t.service.check('p1', second, live())).toEqual({ state: 'passed' });
    expect(t.ran).toEqual([INSTALL, 'test', 'test']);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8').trim()).toBe('2');
    expect(existsSync(join(dir, 'left.txt'))).toBe(false);
    expect(existsSync(join(dir, 'node_modules', 'kept'))).toBe(true);

    const third = t.commit({ 'pnpm-lock.yaml': 'v2\n' });
    await t.service.check('p1', third, live());
    expect(t.ran.slice(3)).toEqual([INSTALL, 'test']);
    oide.setup = 'make deps';
    await t.service.check('p1', third, live());
    await t.service.check('p1', third, live());
    expect(t.ran.slice(5)).toEqual(['make deps', 'test', 'test']);
  });

  it('the setup command sees OIDE_SETUP=1 in the landing worktree (a real shell); the checks do not', async () => {
    const printSetup = `node -e "console.log('setup=' + process.env.OIDE_SETUP)"`;
    const printCheck = `node -e "console.log('check=' + process.env.OIDE_SETUP + ' run=' + process.env.OIDE_CHECK_RUN)"`;
    const printed: string[] = [];
    const t = setup({
      setup: async () => printSetup,
      checks: [{ id: 'test', name: 'Test', command: printCheck, timeoutSec: 60 }],
      run: (dir, command, opts) => runShellCommand(dir, command, { ...opts, onOutput: (c) => void printed.push(c.trim()) }),
    });
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'passed' });
    expect(printed.filter(Boolean)).toEqual(['setup=1', 'check=undefined run=1']);
  });

  it('a failed setup is no answer, and is tried again next time', async () => {
    let ok = false;
    const t = setup({ answers: (c) => ({ exitCode: c === INSTALL && !ok ? 1 : 0 }) });
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'unknown', checks: [], why: 'setup' });
    ok = true;
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'passed' });
    expect(t.ran).toEqual([INSTALL, INSTALL, 'test']);
  });

  it('a check that fails names itself and stops the run; load symptoms and a missing tool are no answer', async () => {
    const checks = ['lint', 'test', 'wiki'].map((id) => ({ id, name: id.toUpperCase(), command: id, timeoutSec: 60 }));
    let answer: Answer = { exitCode: 1, output: 'AssertionError: expected 1 to be 2' };
    const t = setup({ checks, answers: (c) => (c === 'test' ? answer : {}) });
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'failed', checks: ['TEST'] });
    expect(t.ran).toEqual([INSTALL, 'lint', 'test']);
    answer = { exitCode: 1, output: 'Test timed out in 5000ms' };
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'unknown', checks: ['TEST'], why: 'machine' });
    answer = { exitCode: 127, output: 'sh: vitest: command not found' };
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'unknown', checks: ['TEST'], why: 'missing_tool' });
  });

  it('runs the failing test files of a check with rerunFiles once more', async () => {
    const checks: ProjectCheck[] = [{ id: 'test', name: 'Test', command: 'test', timeoutSec: 60, rerunFiles: { command: 'test {files}', report: 'report.json' } }];
    let again = 0;
    const t = setup({
      checks,
      answers: (c, dir) => {
        if (c === 'test') {
          writeFileSync(join(dir, 'report.json'), JSON.stringify({ testResults: [{ name: join(dir, 'a.txt'), status: 'failed' }] }));
          return { exitCode: 1, output: 'AssertionError: expected 1 to be 2' };
        }
        return c === 'test a.txt' ? { exitCode: again } : {};
      },
    });
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'passed' });
    expect(t.ran).toEqual([INSTALL, 'test', 'test a.txt']);
    again = 1;
    expect(await t.service.check('p1', t.first, live())).toMatchObject({ state: 'failed' });
  });

  it('never runs in an untrusted project or with a list nobody accepted', async () => {
    const t = setup({ accepted: false });
    expect(await t.service.check('p1', t.first, live())).toMatchObject({ state: 'unknown' });
    t.project.trusted = false;
    expect(await t.service.check('p1', t.first, live())).toEqual({ state: 'cancelled' });
    expect(t.ran).toEqual([]);
  });

  it('one check at a time per project: a cancelled one ends before the next starts, and gives its slot back', async () => {
    let held = 0;
    let most = 0;
    const order: string[] = [];
    const ctrl = new AbortController();
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const t = setup({
      slot: async () => {
        most = Math.max(most, ++held);
        return () => void held--;
      },
      answers: async (c, _dir, signal) => {
        if (c !== 'test') return {};
        order.push('start');
        if (order.length === 1) {
          started();
          await new Promise((r) => signal!.addEventListener('abort', r, { once: true }));
        }
        order.push('end');
        return {};
      },
    });
    const a = t.service.check('p1', t.first, ctrl.signal);
    await running;
    const b = t.service.check('p1', t.first, live());
    ctrl.abort();
    expect(await a).toEqual({ state: 'cancelled' });
    expect(await b).toEqual({ state: 'passed' });
    expect(order).toEqual(['start', 'end', 'start', 'end']);
    expect([held, most]).toEqual([0, 1]);
  });

  it('the worktree goes when the project no longer merges into main, and one left by the last run goes at startup', async () => {
    const t = setup();
    const dir = t.service.dirOf('p1');
    await t.service.check('p1', t.first, live());
    t.service.retain(new Set(['p1']));
    expect(existsSync(dir)).toBe(true);
    t.service.retain(new Set());
    await t.service.release('p1');
    expect(existsSync(dir)).toBe(false);
    expect(git(t.main, 'worktree', 'list')).not.toContain('landing-checks');

    // Wanted again: made anew, with its dependencies. Then oIDE quits and starts again.
    await t.service.check('p1', t.first, live());
    expect(t.ran).toEqual([INSTALL, 'test', INSTALL, 'test']);
    await t.service.dispose();
    expect(existsSync(dir)).toBe(true);
    const next = t.make();
    const swept = next.sweep([{ id: 'p1', path: t.main }]);
    // A check asked for during the sweep waits for it.
    const check = next.check('p1', t.first, live());
    expect(await swept).toBe(1);
    expect(await check).toEqual({ state: 'passed' });
    expect(t.ran.slice(4)).toEqual([INSTALL, 'test']);
  });
});
