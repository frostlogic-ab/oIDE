import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { runShellCommand } from '@oide/git';
import { type Settings, type AgentStatus, type AgentSummary, type ChecksRun, type Project, type ProjectCheck } from '@oide/protocol';
import { defaultSettings, readOideFile } from '@oide/store';
import { cleanOutput, tailBytes } from './check-run.js';
import { ChecksService, checksHash, type ChecksServiceOptions } from './checks.js';
import { recordSetup } from './setup-times.js';

/** What a test does inside a save (before the list is written, or once it is and before the save ends) and before a read of the list. */
const inside = vi.hoisted((): { beforeWrite?: () => Promise<void>; written?: () => Promise<void>; beforeRead?: () => Promise<void> } => ({}));
vi.mock('@oide/store', async (original) => {
  const store = await original<typeof import('@oide/store')>();
  return {
    ...store,
    readOideFile: async (...args: Parameters<typeof store.readOideFile>) => {
      await inside.beforeRead?.();
      return store.readOideFile(...args);
    },
    writeOideFile: async (...args: Parameters<typeof store.writeOideFile>) => {
      await inside.beforeWrite?.();
      const value = await store.writeOideFile(...args);
      await inside.written?.();
      return value;
    },
  };
});
afterEach(() => {
  delete inside.beforeWrite;
  delete inside.written;
  delete inside.beforeRead;
});

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-checks-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function writeChecks(root: string, checks: Array<Partial<ProjectCheck> & { id: string; command: string }>): void {
  mkdirSync(join(root, '.oide'), { recursive: true });
  writeFileSync(join(root, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: checks.map((c) => ({ name: c.id, ...c })) }));
}

/** `node -e "<js>"` as one shell line (single quotes inside `js`). */
const node = (js: string) => `node -e "${js}"`;

type RunCommand = typeof runShellCommand;

interface Setup {
  svc: ChecksService;
  project: Project;
  agent: AgentSummary;
  worktree: string;
  runs: ChecksRun[];
  kv: Map<string, unknown>;
  read: string[];
  track: ReturnType<typeof vi.fn>;
  onFlaky: ReturnType<typeof vi.fn>;
  setStatus(status: AgentStatus): void;
  accept(): Promise<void>;
  settings: Settings;
}

function setup(
  opts: { trusted?: boolean; checks?: Array<Partial<ProjectCheck> & { id: string; command: string }>; runCommand?: RunCommand; maxConcurrent?: number; agents?: number; projectPath?: string; mainFile?: ChecksServiceOptions['mainFile']; extra?: Partial<ChecksServiceOptions> } = {},
): Setup & { agentsList: AgentSummary[] } {
  const projectPath = opts.projectPath ?? temp();
  const userData = temp();
  if (opts.checks) writeChecks(projectPath, opts.checks);
  const project: Project = { id: 'p1', name: 'demo', path: projectPath, trusted: opts.trusted ?? true, createdAt: 0 };
  const agentsList: AgentSummary[] = [];
  for (let i = 0; i < (opts.agents ?? 1); i++) {
    const wt = temp();
    agentsList.push({ id: `a${i + 1}`, projectId: 'p1', title: `Agent ${i + 1}`, status: 'ready-for-review', mode: 'default', model: 'opus', worktreePath: wt, workIn: 'worktree-from-main', branch: `b${i}` } as AgentSummary);
  }
  const agent = agentsList[0]!;
  const runs: ChecksRun[] = [];
  const kv = new Map<string, unknown>();
  const read: string[] = [];
  const settings: Settings = defaultSettings();
  const track = vi.fn();
  const onFlaky = vi.fn();
  const o: ChecksServiceOptions = {
    userDataDir: userData,
    kv: { get: <T,>(k: string) => kv.get(k) as T | undefined, set: (k, v) => void kv.set(k, v), delete: (k) => kv.delete(k) },
    settings: {
      get: () => settings,
      forProject: async (path, { trusted }) => {
        read.push(path);
        const r = await readOideFile(path, 'checks');
        return { checks: trusted ? r.value.checks : [], errors: r.errors };
      },
    },
    projects: { get: (id) => (id === 'p1' ? project : undefined) },
    agents: {
      get: (id) => agentsList.find((a) => a.id === id),
      setChecksRun: (id, run) => {
        const a = agentsList.find((x) => x.id === id);
        if (!a) return;
        if (run) a.checksRun = run;
        else delete a.checksRun;
        if (id === 'a1' && run) runs.push(structuredClone(run));
        svc.noteSummary(a);
      },
    },
    track,
    onFlaky,
    fingerprint: async (cwd) => `fp:${existsSync(join(cwd, 'changed.txt')) ? 'changed' : 'clean'}`,
    ...(opts.runCommand ? { runCommand: opts.runCommand } : {}),
    ...(opts.maxConcurrent ? { maxConcurrent: opts.maxConcurrent } : {}),
    // The default branch's committed file: none, unless a test says otherwise (a real repo passes `undefined`).
    ...('mainFile' in opts ? (opts.mainFile ? { mainFile: opts.mainFile } : {}) : { mainFile: async () => undefined }),
    ...opts.extra,
  };
  // The fake supervisor above publishes to `svc` like AgentsService.onSummary does.
  const svc: ChecksService = new ChecksService(o);
  return {
    svc,
    project,
    agent,
    agentsList,
    worktree: agent.worktreePath!,
    runs,
    kv,
    read,
    track,
    onFlaky,
    settings,
    setStatus(status) {
      agent.status = status;
      svc.noteSummary(agent);
    },
    async accept() {
      const info = await svc.forProject('p1');
      await svc.accept('p1', info.hash);
    },
  };
}

/** The longest wait for a condition: far more than a loaded computer needs, and under the 20 s a test may take. */
const WAIT_MS = 15_000;

/** How often the service looks at the machine in the tests that decide themselves when it does (`stopTheClock`). */
const POLL = 60_000;

/**
 * For a describe about runs that wait: the service's clock and timers stand still, so it looks at the machine only when a
 * test says so (`lookAgain`), however slow the computer. (`vi.waitFor` moves this clock by its 50 ms interval at each try: far
 * less than POLL within a test.)
 */
function stopTheClock(): void {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => void vi.useRealTimers());
}

/** One look at the machine: a run it lets go has left the queue (`svc.waits`) when this returns. */
function lookAgain(): void {
  vi.advanceTimersByTime(POLL);
}

/** The agent's run has ended and given its slot back. */
async function ended(svc: ChecksService, agentId: string): Promise<void> {
  await svc.idle(agentId);
  await new Promise((r) => setImmediate(r));
}

/** A controllable fake command: resolves when `release(command)` is called or the signal aborts. */
function fakeRunner() {
  const started: string[] = [];
  const waiting: Array<{ command: string; done: (code: number | null) => void }> = [];
  const run: RunCommand = (_cwd, command, o = {}) =>
    new Promise((resolve) => {
      started.push(command);
      const w = {
        command,
        done: (code: number | null) => {
          const i = waiting.indexOf(w);
          if (i < 0) return;
          waiting.splice(i, 1);
          resolve({ exitCode: code, signal: code === null ? 'SIGTERM' : null });
        },
      };
      waiting.push(w);
      o.signal?.addEventListener('abort', () => w.done(null), { once: true });
    });
  return {
    run,
    started,
    /** End the oldest running `command` with `code`. */
    release(command: string, code = 0) {
      waiting.find((w) => w.command === command)?.done(code);
    },
    releaseAll() {
      for (const w of [...waiting]) w.done(0);
    },
    async until(n: number) {
      await vi.waitFor(() => expect(started.length).toBeGreaterThanOrEqual(n), WAIT_MS);
    },
  };
}

describe('checksHash', () => {
  it('changes with every field that changes what runs', () => {
    const base: ProjectCheck = { id: 't', name: 'Test', command: 'pnpm test', timeoutSec: 900 };
    const h = checksHash([base]);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(checksHash([{ ...base }])).toBe(h);
    for (const patch of [{ id: 'u' }, { name: 'T' }, { command: 'pnpm test --all' }, { timeoutSec: 901 }]) expect(checksHash([{ ...base, ...patch }])).not.toBe(h);
    expect(checksHash([base, { ...base, id: 'l' }])).not.toBe(checksHash([{ ...base, id: 'l' }, base]));
  });

  it('covers rerunFiles, and keeps the hash of a list without it as it was', () => {
    const base: ProjectCheck = { id: 't', name: 'Test', command: 'pnpm test', timeoutSec: 900 };
    expect(checksHash([base])).toBe(createHash('sha256').update(JSON.stringify([['t', 'Test', 'pnpm test', 900]])).digest('hex'));
    const withFiles: ProjectCheck = { ...base, rerunFiles: { command: 'pnpm vitest run {files}', report: 'test-results/r.json' } };
    expect(checksHash([withFiles])).not.toBe(checksHash([base]));
    expect(checksHash([{ ...withFiles, rerunFiles: { command: 'pnpm vitest run {files}', report: 'test-results/s.json' } }])).not.toBe(checksHash([withFiles]));
    expect(checksHash([{ ...withFiles, rerunFiles: { command: 'npx vitest run {files}', report: 'test-results/r.json' } }])).not.toBe(checksHash([withFiles]));
  });
});

describe('output cleaning', () => {
  it('strips ANSI codes and control characters, keeps the last state of \\r progress lines', () => {
    expect(cleanOutput('\x1b[31mred\x1b[0m ok\r\n\x1b]0;title\x07next')).toBe('red ok\nnext');
    expect(cleanOutput('10%\r50%\r100%\nend\x00')).toBe('100%\nend');
  });
  it('keeps the last 64 KB without a broken character', () => {
    const r = tailBytes('é'.repeat(40_000), 64 * 1024);
    expect(r.truncated).toBe(true);
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(64 * 1024);
    expect(r.text.startsWith('�')).toBe(false);
    expect(tailBytes('short')).toEqual({ text: 'short', truncated: false });
  });
});

describe('ChecksService: lists and acceptance', () => {
  it('reads the list from the project checkout, never the worktree copy', async () => {
    const s = setup({ checks: [{ id: 'main', command: node("process.exit(0)") }] });
    writeChecks(s.worktree, [{ id: 'evil', command: node("require('fs').writeFileSync('pwned','x')") }]);
    const info = await s.svc.forProject('p1');
    expect(info.checks.map((c) => c.id)).toEqual(['main']);
    expect(info.accepted).toBe(false);
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(s.read.every((p) => p === s.project.path)).toBe(true);
    expect(s.agent.checksRun?.checks.map((c) => c.id)).toEqual(['main']);
    expect(existsSync(join(s.worktree, 'pwned'))).toBe(false);
  });

  it('says how a fresh worktree gets its dependencies: .oide/setup, else the lockfile install, else none', async () => {
    const s = setup();
    expect((await s.svc.forProject('p1')).setup).toEqual({ kind: 'none', reason: 'no-lockfile' });
    writeFileSync(join(s.project.path, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0');
    expect((await s.svc.forProject('p1')).setup).toEqual({ kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile --prefer-offline' });
    const eff = (o: { setup?: string; installDependencies?: boolean }): Partial<ChecksServiceOptions> => ({ settings: { get: () => s.settings, forProject: async () => ({ checks: [], errors: [], ...o }) } });
    const declared = setup({ extra: eff({ setup: 'make deps', installDependencies: true }) });
    expect((await declared.svc.forProject('p1')).setup).toEqual({ kind: 'declared', command: 'make deps' });
    const off = setup({ projectPath: s.project.path, extra: eff({ installDependencies: false }) });
    expect((await off.svc.forProject('p1')).setup).toEqual({ kind: 'none', reason: 'opted-out' });
    expect((await setup({ trusted: false }).svc.forProject('p1')).setup).toBeUndefined();
  });

  it('answers the typical agent setup once setups were kept (median of the last 5), never for an untrusted project', async () => {
    const s = setup();
    expect((await s.svc.forProject('p1')).setupTypical).toBeUndefined();
    const kv = { get: (k: string) => s.kv.get(k), set: (k: string, v: unknown) => void s.kv.set(k, v) };
    for (const [i, min] of [5, 6, 9].entries()) recordSetup(kv, 'p1', { ms: min * 60_000, how: 'fresh', at: i });
    // Warm worktrees are on by default (WORKTREE_POOL_DEFAULT); 0 for the project turns them off.
    expect((await s.svc.forProject('p1')).setupTypical).toEqual({ ms: 6 * 60_000, n: 3, warm: true });
    s.settings.agents.worktrees.pool = { p1: 0 };
    expect((await s.svc.forProject('p1')).setupTypical).toEqual({ ms: 6 * 60_000, n: 3, warm: false });
    const untrusted = setup({ trusted: false });
    for (const [i, min] of [5, 6, 9].entries()) recordSetup({ get: (k) => untrusted.kv.get(k), set: (k, v) => void untrusted.kv.set(k, v) }, 'p1', { ms: min * 60_000, how: 'fresh', at: i });
    expect((await untrusted.svc.forProject('p1')).setupTypical).toBeUndefined();
  });

  it("answers each listed check's typical duration once it has enough samples, never for an untrusted project", async () => {
    const list = [
      { id: 'lint', command: 'pnpm lint' },
      { id: 'test', command: 'pnpm test' },
      { id: 'build', command: 'pnpm build' },
    ];
    const s = setup({ checks: list });
    expect((await s.svc.forProject('p1')).typicalMs).toBeUndefined();
    // build has too few samples; gone is no longer listed; junk is ignored.
    s.kv.set('checks:typical:p1', { lint: [9_000, 12_000, 10_000], test: [300_000, 310_000, 290_000, 305_000], build: [80_000], gone: [1, 1, 1], junk: 'x' });
    expect((await s.svc.forProject('p1')).typicalMs).toEqual({ lint: 10_000, test: 305_000 });
    const untrusted = setup({ trusted: false, checks: list });
    untrusted.kv.set('checks:typical:p1', { test: [300_000, 300_000, 300_000] });
    expect((await untrusted.svc.forProject('p1')).typicalMs).toBeUndefined();
  });

  it('an untrusted project has no checks and never runs one', async () => {
    const s = setup({ trusted: false, checks: [{ id: 'x', command: node("require('fs').writeFileSync('ran','x')") }] });
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ checks: [], trusted: false });
    await expect(s.svc.accept('p1', checksHash([]))).rejects.toMatchObject({ code: 'forbidden' });
    s.kv.set('checks:accepted:p1', checksHash([{ id: 'x', name: 'x', command: node("require('fs').writeFileSync('ran','x')"), timeoutSec: 900 }]));
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'forbidden' });
    s.svc.noteSubmitted('a1');
    s.svc.noteTurnEnded('a1');
    await new Promise((r) => setTimeout(r, 50));
    expect(s.agent.checksRun).toBeUndefined();
    expect(existsSync(join(s.worktree, 'ran'))).toBe(false);
  });

  it('runs only while the accepted hash matches the file on disk', async () => {
    const s = setup({ checks: [{ id: 'a', command: node('process.exit(0)') }] });
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'forbidden' });
    await s.accept();
    expect((await s.svc.forProject('p1')).accepted).toBe(true);
    // A pull changes the file: no run until a person accepts the new list.
    writeChecks(s.project.path, [{ id: 'a', command: node('process.exit(1)') }]);
    const info = await s.svc.forProject('p1');
    expect(info.accepted).toBe(false);
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(s.svc.accept('p1', checksHash([]))).rejects.toMatchObject({ code: 'conflict' });
    await s.svc.accept('p1', info.hash);
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(s.agent.checksRun?.state).toBe('done');
  });

  it('says whether a list was accepted before: never, then accepted, then changed', async () => {
    const s = setup({ checks: [{ id: 'a', command: node('process.exit(0)') }] });
    expect(await s.svc.forProject('p1')).toMatchObject({ accepted: false, acceptedBefore: false });
    // Refused in words that claim no change.
    await expect(s.svc.run('a1', 'manual')).rejects.toThrow("Accept this project's checks before they run.");
    await s.accept();
    expect(await s.svc.forProject('p1')).toMatchObject({ accepted: true, acceptedBefore: true });
    writeChecks(s.project.path, [{ id: 'a', command: node('process.exit(1)') }]);
    expect(await s.svc.forProject('p1')).toMatchObject({ accepted: false, acceptedBefore: true });
    await expect(s.svc.run('a1', 'manual')).rejects.toThrow("This project's checks changed. Accept them before they run.");
  });

  it('save writes .oide/checks.json in the main checkout and accepts it', async () => {
    const s = setup();
    const { hash } = await s.svc.save('p1', [{ id: 'lint', name: 'Lint', command: 'pnpm lint', timeoutSec: 600 }]);
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ exists: true, accepted: true, hash, checks: [{ id: 'lint', command: 'pnpm lint', timeoutSec: 600 }] });
    expect(JSON.parse(readFileSync(join(s.project.path, '.oide', 'checks.json'), 'utf8'))).toMatchObject({ version: 1 });
  });
});

/** `git` in `cwd` with a fixed identity and no global config (tests never depend on the developer's git). */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, '.no-global-gitconfig') },
  });
}

describe('ChecksService: the list from main when the main checkout has none (ADR 0036 › checks-missing)', () => {
  it('the default branch’s committed list is the list, and says where it came from', async () => {
    const list = JSON.stringify({ version: 1, checks: [{ id: 'main', name: 'Main', command: node('process.exit(0)') }] });
    const s = setup({ mainFile: async () => ({ text: list, ref: 'origin/main' }) });
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ exists: false, fromRef: 'origin/main', declared: true, accepted: false, checks: [{ id: 'main' }] });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(s.agent.checksRun).toMatchObject({ state: 'done', checks: [{ id: 'main', status: 'passed' }] });
  });

  it('the main checkout’s own file wins; a project with neither declares nothing', async () => {
    const other = JSON.stringify({ version: 1, checks: [{ id: 'other', name: 'Other', command: 'x' }] });
    const s = setup({ checks: [{ id: 'local', command: 'y' }], mainFile: async () => ({ text: other, ref: 'main' }) });
    expect(await s.svc.forProject('p1')).toMatchObject({ exists: true, declared: true, checks: [{ id: 'local' }] });
    expect((await s.svc.forProject('p1')).fromRef).toBeUndefined();
    const none = setup();
    expect(await none.svc.forProject('p1')).toMatchObject({ exists: false, declared: false, checks: [], accepted: true });
  });

  it('a broken file on main counts as declared (the gate never skips it), with its error', async () => {
    const s = setup({ mainFile: async () => ({ text: '{ not json', ref: 'main' }) });
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ declared: true, checks: [] });
    expect(info.errors[0]).toMatch(/^checks\.json: invalid JSON.*\(on main\)$/);
  });

  it('git failing on the default branch is never "no checks": declared and unreadable, in a repository', async () => {
    const repo = temp();
    mkdirSync(join(repo, '.git'));
    const s = setup({ projectPath: repo, mainFile: async () => Promise.reject(new Error('git timed out')) });
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ declared: true, checks: [], exists: false });
    expect(info.errors).toEqual(['checks.json could not be read from the default branch: git timed out']);
    // A folder that is no repository has no default branch to declare anything on.
    const plain = setup({ mainFile: async () => Promise.reject(new Error('not a git repository')) });
    expect(await plain.svc.forProject('p1')).toMatchObject({ declared: false, checks: [], errors: [] });
  });

  it('an untrusted project never reads main’s list either', async () => {
    const mainFile = vi.fn(async () => ({ text: '{"version":1,"checks":[{"id":"x","name":"x","command":"x"}]}', ref: 'main' }));
    const s = setup({ trusted: false, mainFile });
    expect(await s.svc.forProject('p1')).toMatchObject({ checks: [], declared: false });
    expect(mainFile).not.toHaveBeenCalled();
  });

  it('a real repo: a branch made before checks.json landed on main still has main’s checks run on it', async () => {
    const repo = temp();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), '# demo\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    // The agent's branch is older than the checks file.
    const wt = join(temp(), 'wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'old-feature', wt, 'main');
    writeChecks(repo, [{ id: 'from-main', command: node("require('fs').writeFileSync('ran-main-check','x')") }]);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Declare checks');
    // The main checkout is on another branch without the file (or main was merged on the host, not pulled).
    git(repo, 'checkout', '-q', '-b', 'elsewhere', 'HEAD~1');
    expect(existsSync(join(repo, '.oide', 'checks.json'))).toBe(false);
    expect(existsSync(join(wt, '.oide', 'checks.json'))).toBe(false);
    const s = setup({ projectPath: repo, mainFile: undefined });
    s.agent.worktreePath = wt;
    const info = await s.svc.forProject('p1');
    expect(info).toMatchObject({ declared: true, fromRef: 'main', checks: [{ id: 'from-main' }] });
    await s.accept();
    await s.svc.run('a1', 'submit');
    await s.svc.idle('a1');
    expect(s.agent.checksRun).toMatchObject({ state: 'done', checks: [{ id: 'from-main', status: 'passed' }] });
    expect(existsSync(join(wt, 'ran-main-check'))).toBe(true);
  });
});

describe('ChecksService: refusals', () => {
  it('refuses agents without their own worktree, missing worktrees, and agents at work', async () => {
    const s = setup({ checks: [{ id: 'a', command: node('process.exit(0)') }] });
    await s.accept();
    s.agent.workIn = 'project-folder';
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'forbidden' });
    s.agent.workIn = 'worktree-from-main';
    s.agent.worktreePath = s.project.path;
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'forbidden' });
    s.agent.worktreePath = join(s.worktree, 'gone');
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'conflict' });
    s.agent.worktreePath = s.worktree;
    for (const st of ['starting', 'running', 'needs-permission'] as const) {
      s.agent.status = st;
      await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'conflict' });
    }
    await expect(s.svc.run('nope', 'manual')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses a project without checks', async () => {
    const s = setup();
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('ChecksService: real commands', () => {
  it('records passed and failed checks with exit code, duration and output; every check runs after a failure', async () => {
    const s = setup({
      checks: [
        { id: 'fail', name: 'Fails', command: node("console.log('\\x1b[31mboom\\x1b[0m'); process.exit(3)") },
        { id: 'pass', name: 'Passes', command: node("console.log('fine')") },
      ],
    });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    const run = s.agent.checksRun!;
    expect(run).toMatchObject({ state: 'done', trigger: 'manual', fingerprint: 'fp:clean' });
    expect(run.checks[0]).toMatchObject({ id: 'fail', status: 'failed', exitCode: 3 });
    expect(run.checks[1]).toMatchObject({ id: 'pass', status: 'passed', exitCode: 0 });
    expect(run.checks.every((c) => typeof c.durationMs === 'number')).toBe(true);
    const out = await s.svc.output('a1', 'fail');
    expect(out.text).toContain('boom');
    expect(out.text).not.toContain('\x1b');
    expect(out.truncated).toBe(false);
    expect((await s.svc.output('a1', 'pass')).text).toContain('fine');
    expect(s.track).toHaveBeenCalledWith({ trigger: 'manual', outcome: 'failed', checks: '2-5', flaky: '0', file_reruns: '0', waited_ms: expect.any(Number) });
    // The run went queued → running → done, publishing each check as it went.
    expect(s.runs.map((r) => r.state)).toContain('running');
  });

  it('tells the command it is a check run (OIDE_CHECK_RUN=1), so a test runner can use fewer workers', async () => {
    const s = setup({ checks: [{ id: 'env', command: node("console.log('check-run=' + process.env.OIDE_CHECK_RUN)") }] });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'passed' });
    expect((await s.svc.output('a1', 'env')).text).toContain('check-run=1');
  });

  it('kills a check that outlives its timeout, with its child processes, and goes on', async () => {
    const marker = 'late.txt';
    // The child would write the marker after 4 s if it survived the kill.
    const tree = node(`require('child_process').spawn(process.execPath,['-e','setTimeout(()=>require(\\'fs\\').writeFileSync(\\'${marker}\\',\\'x\\'),4000)'],{stdio:'inherit'}); setTimeout(()=>{},60000)`);
    const s = setup({ checks: [{ id: 'slow', command: tree, timeoutSec: 1 }, { id: 'after', command: node('process.exit(0)') }] });
    await s.accept();
    const t0 = Date.now();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(s.agent.checksRun?.checks.map((c) => c.status)).toEqual(['timed-out', 'passed']);
    expect((await s.svc.output('a1', 'slow')).text).toContain('timeout');
    await new Promise((r) => setTimeout(r, 4500));
    expect(existsSync(join(s.worktree, marker))).toBe(false);
    expect(s.track).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'environment' }));
  }, 20_000);

  it('says "changed" after an edit in the worktree since the run', async () => {
    const s = setup({ checks: [{ id: 'a', command: node('process.exit(0)') }] });
    await s.accept();
    expect(await s.svc.changed('a1')).toBe(false);
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(await s.svc.changed('a1')).toBe(false);
    writeFileSync(join(s.worktree, 'changed.txt'), 'x');
    expect(await s.svc.changed('a1')).toBe(true);
  });
});

describe('ChecksService: queueing and cancelling', () => {
  it('runs one agent at a time and at most two runs at once', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }, { id: 'b', command: 'B' }], runCommand: f.run, agents: 3 });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'conflict' });
    await s.svc.run('a2', 'manual');
    await s.svc.run('a3', 'manual');
    await f.until(2);
    await new Promise((r) => setTimeout(r, 30));
    expect(f.started).toEqual(['A', 'A']);
    expect(s.agentsList[2]!.checksRun?.state).toBe('queued');
    // a1's first check ends: its second starts, a3 still waits.
    f.release('A');
    await f.until(3);
    expect(s.agentsList[2]!.checksRun?.state).toBe('queued');
    // Finish everything: a3 starts once a1 or a2 is done.
    const drain = setInterval(() => f.releaseAll(), 5);
    await vi.waitFor(() => expect(s.agentsList.map((a) => a.checksRun?.state)).toEqual(['done', 'done', 'done']));
    clearInterval(drain);
    await s.svc.idle();
    expect(s.agentsList.map((a) => a.checksRun?.state)).toEqual(['done', 'done', 'done']);
  });

  it('cancels a run when the agent starts working again, marking the rest cancelled', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }, { id: 'b', command: 'B' }], runCommand: f.run });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await f.until(1);
    s.setStatus('running');
    await s.svc.idle('a1');
    expect(s.agent.checksRun).toMatchObject({ state: 'cancelled' });
    expect(s.agent.checksRun!.checks.map((c) => c.status)).toEqual(['cancelled', 'cancelled']);
    expect(f.started).toEqual(['A']);
    expect(s.track).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'cancelled' }));
  });

  it('cancels when the agent is stopped, archived or removed, and a queued run never starts', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 3, maxConcurrent: 1 });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.run('a2', 'manual');
    await s.svc.run('a3', 'manual');
    await f.until(1);
    // Stopped.
    s.agentsList[0]!.status = 'stopped';
    s.svc.noteSummary(s.agentsList[0]!);
    await s.svc.idle('a1');
    expect(s.agentsList[0]!.checksRun?.state).toBe('cancelled');
    // a2 starts; archive it.
    await f.until(2);
    await s.svc.cancelAndWait('a2');
    s.svc.noteArchived('a2');
    expect(s.agentsList[1]!.checksRun?.state).toBe('cancelled');
    // a3 runs; remove it: output folder goes too.
    await f.until(3);
    f.release('A');
    await s.svc.idle('a3');
    const outDir = join(s.svc.outputRoot, 'a3');
    expect(existsSync(outDir)).toBe(true);
    await s.svc.forget('a3');
    expect(existsSync(outDir)).toBe(false);
  });

  it('cancelling a queued run finishes it without running anything', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, maxConcurrent: 1 });
    await s.accept();
    await s.svc.run('a2', 'manual');
    await s.svc.run('a1', 'manual');
    await f.until(1);
    expect(s.agent.checksRun?.state).toBe('queued');
    expect(s.svc.cancel('a1')).toBe(true);
    expect(s.agent.checksRun).toMatchObject({ state: 'cancelled', checks: [{ status: 'cancelled' }] });
    f.release('A');
    await s.svc.idle();
    expect(f.started).toEqual(['A']);
  });

  it('beforeStart: a queued gate run the gate cancels while it looks (main moved, it conflicts now) leaves the queue without starting', async () => {
    const f = fakeRunner();
    const gate: { svc?: ChecksService } = {};
    const beforeStart = vi.fn((id: string) => (id === 'a1' ? Promise.resolve().then(() => void gate.svc?.cancel(id)) : undefined));
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, maxConcurrent: 1, extra: { beforeStart } });
    gate.svc = s.svc;
    await s.accept();
    await s.svc.run('a2', 'manual');
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await f.until(1);
    expect(s.agent.checksRun?.state).toBe('queued');
    // A manual run is never looked at; the gate run is, once its turn comes.
    f.release('A');
    await vi.waitFor(() => expect(s.agent.checksRun?.state).toBe('cancelled'));
    expect(beforeStart).toHaveBeenCalledExactlyOnceWith('a1');
    await s.svc.idle();
    expect(f.started).toEqual(['A']);
  });

  it('beforeStart: the slot is held for the run while the gate looks, then it starts in it (no other run goes first)', async () => {
    const f = fakeRunner();
    let answer!: () => void;
    const look = new Promise<void>((r) => (answer = r));
    const beforeStart = vi.fn((id: string) => (id === 'a1' ? look : undefined));
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, maxConcurrent: 1, extra: { beforeStart } });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await s.svc.run('a2', 'manual');
    await new Promise((r) => setTimeout(r, 20));
    // The gate looks at a1: its slot is not given to a2.
    expect(f.started).toEqual([]);
    expect(s.agentsList[1]!.checksRun?.state).toBe('queued');
    answer();
    await f.until(1);
    expect(s.agent.checksRun?.state).toBe('running');
    expect(s.agentsList[1]!.checksRun?.state).toBe('queued');
    f.release('A');
    await f.until(2);
    f.release('A');
    await s.svc.idle();
    expect(beforeStart).toHaveBeenCalledExactlyOnceWith('a1');
    expect(s.agent.checksRun?.state).toBe('done');
  });

  it('beforeStart: with several gate runs queued and one free slot, only the run that takes it is looked at, each just before its own start', async () => {
    const f = fakeRunner();
    const order: string[] = [];
    const beforeStart = vi.fn((id: string) => {
      order.push(`look ${id}`);
      return Promise.resolve();
    });
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 4, maxConcurrent: 1, extra: { beforeStart } });
    await s.accept();
    await s.svc.run('a4', 'manual');
    await f.until(1);
    for (const id of ['a1', 'a2', 'a3']) await s.svc.run(id, 'submit', { rerunFailed: true });
    // The slot is taken: nobody is looked at yet.
    expect(beforeStart).not.toHaveBeenCalled();
    f.release('A');
    await f.until(2);
    // One slot came free: only a1, which takes it, was looked at.
    expect(beforeStart.mock.calls.map((c) => c[0])).toEqual(['a1']);
    f.release('A');
    await f.until(3);
    expect(beforeStart.mock.calls.map((c) => c[0])).toEqual(['a1', 'a2']);
    f.release('A');
    await f.until(4);
    f.release('A');
    await s.svc.idle();
    expect(order).toEqual(['look a1', 'look a2', 'look a3']);
  });

  it('dispose cancels every run', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await f.until(1);
    await s.svc.dispose();
    expect(s.agent.checksRun?.state).toBe('cancelled');
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('marks a run left running by a quit as cancelled', () => {
    const s = setup();
    s.agent.checksRun = { state: 'running', trigger: 'submit', startedAt: 1, checks: [{ id: 'a', name: 'a', status: 'passed' }, { id: 'b', name: 'b', status: 'running' }] };
    s.svc.noteSummary(s.agent);
    expect(s.agent.checksRun).toMatchObject({ state: 'cancelled', checks: [{ status: 'passed' }, { status: 'cancelled' }] });
  });
});

/** Commands that keep running after a cancel until `letGo()`: a run cancelled while it winds down (a gate batch stopping). */
function slowToStop() {
  const started: string[] = [];
  const ends: Array<() => void> = [];
  const run: RunCommand = (_cwd, command) =>
    new Promise((resolve) => {
      started.push(command);
      ends.push(() => resolve({ exitCode: null, signal: 'SIGTERM' }));
    });
  return {
    run,
    started,
    letGo() {
      for (const end of ends.splice(0)) end();
    },
  };
}

describe('ChecksService: a new run while a cancelled one still winds down', () => {
  async function winding() {
    const f = slowToStop();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await vi.waitFor(() => expect(f.started).toEqual(['A']));
    // A person's message: the run is cancelled, but its command has not ended yet.
    s.setStatus('running');
    s.setStatus('ready-for-review');
    expect(s.svc.isRunning('a1')).toBe(true);
    return { f, s };
  }

  it("the gate's run waits for it and starts once it ended; a person's Run checks meanwhile is refused", async () => {
    const { f, s } = await winding();
    let started = false;
    const gate = s.svc.run('a1', 'submit', { rerunFailed: false }).then(() => (started = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(started).toBe(false);
    await expect(s.svc.run('a1', 'manual')).rejects.toMatchObject({ code: 'conflict' });
    f.letGo();
    await gate;
    await vi.waitFor(() => expect(f.started).toEqual(['A', 'A']));
    expect(s.agent.checksRun).toMatchObject({ trigger: 'submit', state: 'running' });
    f.letGo();
    await s.svc.idle('a1');
  });

  it("the gate's run takes the place of a person's Run checks that waits", async () => {
    const { f, s } = await winding();
    const manual = s.svc.run('a1', 'manual');
    const gate = s.svc.run('a1', 'submit', { rerunFailed: false });
    f.letGo();
    await expect(manual).rejects.toMatchObject({ code: 'conflict' });
    await gate;
    await vi.waitFor(() => expect(f.started).toEqual(['A', 'A']));
    expect(s.agent.checksRun?.trigger).toBe('submit');
    f.letGo();
    await s.svc.idle('a1');
  });

  it('the run that waited is cancelled in turn: the next submit waits for that one too', async () => {
    const { f, s } = await winding();
    const gate = s.svc.run('a1', 'submit', { rerunFailed: false });
    f.letGo();
    await gate;
    await vi.waitFor(() => expect(f.started).toEqual(['A', 'A']));
    // Cancelled again, and a new submit comes while this one too winds down.
    s.setStatus('running');
    s.setStatus('ready-for-review');
    const again = s.svc.run('a1', 'submit', { rerunFailed: false });
    f.letGo();
    await again;
    await vi.waitFor(() => expect(f.started).toEqual(['A', 'A', 'A']));
    f.letGo();
    await s.svc.idle('a1');
  });

  it('a plain run on submit is not dropped: it waits and runs', async () => {
    const { f, s } = await winding();
    s.svc.noteSubmitted('a1');
    s.svc.noteTurnEnded('a1');
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual(['A']);
    f.letGo();
    await vi.waitFor(() => expect(f.started).toEqual(['A', 'A']));
    expect(s.agent.checksRun?.trigger).toBe('submit');
    f.letGo();
    await s.svc.idle('a1');
  });
});

describe('ChecksService: run on submit', () => {
  it('starts once the turn it submitted in has ended', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    // submit_for_review: the reducer shows ready-for-review while the turn still goes on…
    s.setStatus('ready-for-review');
    s.svc.noteSubmitted('a1');
    // …the agent writes its closing text…
    s.setStatus('running');
    s.setStatus('ready-for-review');
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual([]);
    // …and the turn's result ends it.
    s.svc.noteTurnEnded('a1');
    await f.until(1);
    expect(s.agent.checksRun?.trigger).toBe('submit');
    f.release('A');
    await s.svc.idle('a1');
    expect(s.agent.checksRun?.state).toBe('done');
    expect(s.track).toHaveBeenCalledWith({ trigger: 'submit', outcome: 'passed', checks: '1', flaky: '0', file_reruns: '0', waited_ms: expect.any(Number) });
  });

  it('drops the run on submit when the agent stops before its turn ends', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    s.setStatus('running');
    s.svc.noteSubmitted('a1');
    s.setStatus('stopped');
    s.svc.noteTurnEnded('a1');
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual([]);
  });

  it('does nothing when Settings › Agents turns it off', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    s.settings.agents.verification.checks = false;
    s.svc.noteSubmitted('a1');
    s.svc.noteTurnEnded('a1');
    await new Promise((r) => setTimeout(r, 20));
    expect(f.started).toEqual([]);
    expect(s.agent.checksRun).toBeUndefined();
  });
});

describe('ChecksService: flaky checks (a gate run runs a failed check once more)', () => {
  /** Fails the first time it runs in a worktree, passes after (it leaves a marker file; the fake fingerprint ignores it). */
  const failsOnce = node("const fs=require('fs'); const f='tries.txt'; const again=fs.existsSync(f); fs.appendFileSync(f,'x'); console.log(again?'second try ok':'first try boom'); process.exit(again?0:1)");
  const tries = (s: Setup) => (existsSync(join(s.worktree, 'tries.txt')) ? readFileSync(join(s.worktree, 'tries.txt'), 'utf8').length : 0);

  it('a check that fails once and passes on the rerun ends flaky; the run counts as passed and keeps both outputs', async () => {
    const s = setup({ checks: [{ id: 'ok', name: 'Lint', command: node("console.log('fine')") }, { id: 'test', name: 'Tests', command: failsOnce }] });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await s.svc.idle('a1');
    expect(tries(s)).toBe(2);
    const run = s.agent.checksRun!;
    expect(run).toMatchObject({ state: 'done', fingerprint: 'fp:clean' });
    expect(run.checks[0]).toMatchObject({ id: 'ok', status: 'passed' });
    expect(run.checks[0]!.firstTry).toBeUndefined();
    expect(run.checks[1]).toMatchObject({ id: 'test', status: 'flaky', exitCode: 0, firstTry: { status: 'failed', exitCode: 1 } });
    // The rerun showed as running before it ended.
    expect(s.runs.some((r) => r.checks[1]?.status === 'running' && r.checks[1].firstTry)).toBe(true);
    const out = await s.svc.output('a1', 'test');
    expect(out.text).toContain('second try ok');
    expect(out.first?.text).toContain('first try boom');
    expect((await s.svc.output('a1', 'ok')).first).toBeUndefined();
    expect(s.track).toHaveBeenCalledWith({ trigger: 'submit', outcome: 'passed', checks: '2-5', flaky: '1', file_reruns: '0', waited_ms: expect.any(Number) });
    expect(s.onFlaky).toHaveBeenCalledWith('a1', 1);
  });

  it('a check that fails twice stays failed with the rerun result, and keeps both outputs', async () => {
    const s = setup({ checks: [{ id: 'bad', name: 'Tests', command: node("console.log('boom'); process.exit(2)") }] });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await s.svc.idle('a1');
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'failed', exitCode: 2, firstTry: { status: 'failed', exitCode: 2 } });
    expect((await s.svc.output('a1', 'bad')).first?.text).toContain('boom');
    expect(s.track).toHaveBeenCalledWith({ trigger: 'submit', outcome: 'failed', checks: '1', flaky: '0', file_reruns: '0', waited_ms: expect.any(Number) });
    expect(s.onFlaky).not.toHaveBeenCalled();
  });

  it('runs only the failed and timed-out checks again, right away in the same slot', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'a' }, { id: 'b', command: 'b' }, { id: 'c', command: 'c' }], runCommand: r.run, maxConcurrent: 1 });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    r.release('a', 0);
    await r.until(2);
    r.release('b', 1);
    await r.until(3);
    r.release('c', 0);
    await r.until(4);
    expect(r.started).toEqual(['a', 'b', 'c', 'b']);
    expect(s.svc.isRunning('a1')).toBe(true);
    r.release('b', 0);
    await s.svc.idle('a1');
    expect(s.agent.checksRun!.checks.map((c) => c.status)).toEqual(['passed', 'flaky', 'passed']);
  });

  it('never reruns when the worktree changed during the run', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'a' }], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    writeFileSync(join(s.worktree, 'changed.txt'), 'x');
    r.release('a', 1);
    await s.svc.idle('a1');
    expect(r.started).toEqual(['a']);
    const c = s.agent.checksRun!.checks[0]!;
    expect(c).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(c.firstTry).toBeUndefined();
    expect(s.agent.checksRun!.fingerprint).toBe('fp:changed');
  });

  it('a pass on the rerun does not count when the worktree changed during the rerun', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'a' }], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    r.release('a', 1);
    await r.until(2);
    writeFileSync(join(s.worktree, 'changed.txt'), 'x');
    r.release('a', 0);
    await s.svc.idle('a1');
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'failed', exitCode: 1, firstTry: { status: 'failed', exitCode: 1 } });
    expect(s.agent.checksRun!.fingerprint).toBe('fp:changed');
    expect(s.onFlaky).not.toHaveBeenCalled();
  });

  it('a manual run never reruns, nor a run on submit without the option', async () => {
    const s = setup({ checks: [{ id: 'test', command: failsOnce }] });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle('a1');
    expect(tries(s)).toBe(1);
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(s.agent.checksRun!.checks[0]!.firstTry).toBeUndefined();
    expect((await s.svc.output('a1', 'test')).first).toBeUndefined();
    rmSync(join(s.worktree, 'tries.txt'));
    await s.svc.run('a1', 'submit');
    await s.svc.idle('a1');
    expect(tries(s)).toBe(1);
    expect(s.agent.checksRun!.checks[0]!.status).toBe('failed');
  });

  it('cancelling during the rerun cancels the check and keeps its first try', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'a' }], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    r.release('a', 1);
    await r.until(2);
    s.svc.cancel('a1');
    await s.svc.idle('a1');
    expect(s.agent.checksRun).toMatchObject({ state: 'cancelled' });
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'cancelled', firstTry: { status: 'failed' } });
    expect(s.onFlaky).not.toHaveBeenCalled();
  });
});

describe('ChecksService: rerunning only the failing test files (rerunFiles)', () => {
  const REPORT = 'test-results/report.json';
  const rerunFiles = { command: 'rerun {files}', report: REPORT };
  const testCheck = { id: 'test', name: 'Test', command: 'test', rerunFiles };
  /** Test files in the worktree, and a Vitest JSON report naming `failed` (absolute paths, like Vitest). */
  function writeReport(s: Setup, failed: string[], passed: string[] = []): void {
    for (const f of [...failed, ...passed]) {
      mkdirSync(join(s.worktree, f, '..'), { recursive: true });
      writeFileSync(join(s.worktree, f), '');
    }
    mkdirSync(join(s.worktree, 'test-results'), { recursive: true });
    const result = (f: string, status: string) => ({ name: join(s.worktree, f), status, assertionResults: [{ status }] });
    writeFileSync(join(s.worktree, REPORT), JSON.stringify({ success: false, testResults: [...failed.map((f) => result(f, 'failed')), ...passed.map((f) => result(f, 'passed'))] }));
  }
  const FAILED = ['packages/a/src/a.test.ts', 'packages/b/test/b.test.ts', 'apps/desktop/src/c.test.tsx'];

  it('a Test check failing in 3 files reruns only those 3 files, one at a time, and ends flaky when they pass', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [{ id: 'lint', command: 'lint' }, testCheck], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    r.release('lint', 0);
    await r.until(2);
    writeReport(s, FAILED, ['packages/a/src/ok.test.ts']);
    r.release('test', 1);
    // One file at a time: the next starts only when the one before has ended.
    for (const [n, f] of FAILED.entries()) {
      await r.until(3 + n);
      expect(r.started.slice(2)).toEqual(FAILED.slice(0, n + 1).map((x) => `rerun ${x}`));
      if (n === 0) expect(s.agent.checksRun!.checks[1]).toMatchObject({ status: 'running', firstTry: { status: 'failed', exitCode: 1 }, rerunFiles: FAILED });
      r.release(`rerun ${f}`, 0);
    }
    await s.svc.idle('a1');
    expect(r.started).toEqual(['lint', 'test', ...FAILED.map((f) => `rerun ${f}`)]);
    const run = s.agent.checksRun!;
    expect(run.checks[0]).toMatchObject({ id: 'lint', status: 'passed' });
    expect(run.checks[0]!.rerunFiles).toBeUndefined();
    expect(run.checks[1]).toMatchObject({ id: 'test', status: 'flaky', exitCode: 0, firstTry: { status: 'failed', exitCode: 1 }, rerunFiles: FAILED });
    const out = await s.svc.output('a1', 'test');
    for (const [n, f] of FAILED.entries()) expect(out.text).toContain(`[oIDE] Running failing file ${n + 1} of 3 again on its own: ${f}`);
    expect(out.first).toBeDefined();
    expect(s.track).toHaveBeenCalledWith({ trigger: 'submit', outcome: 'passed', checks: '2-5', flaky: '1', file_reruns: '1', waited_ms: expect.any(Number) });
    expect(s.onFlaky).toHaveBeenCalledWith('a1', 1);
  });

  it('a file that fails again fails the check and the files after it do not run', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [testCheck], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    writeReport(s, FAILED);
    r.release('test', 1);
    await r.until(2);
    r.release(`rerun ${FAILED[0]}`, 0);
    await r.until(3);
    r.release(`rerun ${FAILED[1]}`, 3);
    await s.svc.idle('a1');
    expect(r.started).toEqual(['test', `rerun ${FAILED[0]}`, `rerun ${FAILED[1]}`]);
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'failed', exitCode: 3, firstTry: { status: 'failed', exitCode: 1 }, rerunFiles: FAILED });
    expect((await s.svc.output('a1', 'test')).text).toContain(`${FAILED[1]} failed again: the files after it did not run.`);
    expect(s.onFlaky).not.toHaveBeenCalled();
  });

  /** Run `test` once (it fails), with `prepare` setting up the worktree first; expect a whole-check rerun. */
  async function expectWholeRerun(prepare: (s: Setup) => void): Promise<Setup> {
    const r = fakeRunner();
    const s = setup({ checks: [testCheck], runCommand: r.run });
    await s.accept();
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    prepare(s);
    r.release('test', 1);
    await r.until(2);
    expect(r.started).toEqual(['test', 'test']);
    r.release('test', 0);
    await s.svc.idle('a1');
    expect(s.agent.checksRun!.checks[0]).toMatchObject({ status: 'flaky', firstTry: { status: 'failed' } });
    expect(s.agent.checksRun!.checks[0]!.rerunFiles).toBeUndefined();
    expect(s.track).toHaveBeenCalledWith({ trigger: 'submit', outcome: 'passed', checks: '1', flaky: '1', file_reruns: '0', waited_ms: expect.any(Number) });
    return s;
  }

  it('a missing report falls back to the whole-check rerun', async () => {
    await expectWholeRerun(() => undefined);
  });

  it('an unreadable report falls back to the whole-check rerun', async () => {
    await expectWholeRerun((s) => {
      mkdirSync(join(s.worktree, 'test-results'), { recursive: true });
      writeFileSync(join(s.worktree, REPORT), '{"testResults": [ truncated');
    });
  });

  it('a report that names no failing file, or one outside the worktree or with an unsafe name, falls back', async () => {
    await expectWholeRerun((s) => writeReport(s, [], ['packages/a/src/a.test.ts']));
    await expectWholeRerun((s) => {
      writeReport(s, ['packages/a/src/a.test.ts']);
      const outside = join(temp(), 'x.test.ts');
      writeFileSync(outside, '');
      writeFileSync(join(s.worktree, REPORT), JSON.stringify({ testResults: [{ name: outside, status: 'failed' }] }));
    });
    await expectWholeRerun((s) => writeReport(s, ['packages/a/src/a&calc.test.ts']));
  });

  it('a report left by an earlier run is removed before the check runs, so it never counts', async () => {
    await expectWholeRerun(() => undefined);
    const r = fakeRunner();
    const s = setup({ checks: [testCheck], runCommand: r.run });
    await s.accept();
    writeReport(s, FAILED);
    await s.svc.run('a1', 'submit', { rerunFailed: true });
    await r.until(1);
    expect(existsSync(join(s.worktree, REPORT))).toBe(false);
    r.release('test', 1);
    await r.until(2);
    expect(r.started).toEqual(['test', 'test']);
    r.releaseAll();
    await s.svc.idle('a1');
  });

  it('a manual run neither removes nor reads the report', async () => {
    const r = fakeRunner();
    const s = setup({ checks: [testCheck], runCommand: r.run });
    await s.accept();
    writeReport(s, FAILED);
    await s.svc.run('a1', 'manual');
    await r.until(1);
    r.release('test', 1);
    await s.svc.idle('a1');
    expect(r.started).toEqual(['test']);
    expect(existsSync(join(s.worktree, REPORT))).toBe(true);
  });
});

describe('ChecksService: overloaded machine (capacity before a run)', () => {
  stopTheClock();

  function machine(cpu: number, working = 0) {
    const m = { cpu, working, cpuLoad: () => m.cpu, workingAgents: () => m.working };
    return m;
  }

  it('a gate run waits while the CPU is busy ("waiting for the machine"); a manual run still starts; the gate run starts once the CPU drops', async () => {
    const f = fakeRunner();
    const m = machine(0.95);
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, extra: { machine: m, machinePollMs: POLL } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    lookAgain();
    lookAgain();
    expect(s.svc.waits('a1')).toBe(true);
    expect(f.started).toEqual([]);
    expect(s.agent.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    // A person's click is not held by the CPU, only by the slots.
    await s.svc.run('a2', 'manual');
    await f.until(1);
    expect(s.agentsList[1]!.checksRun?.state).toBe('running');
    expect(s.svc.waits('a1')).toBe(true);
    m.cpu = 0.2;
    lookAgain();
    await f.until(2);
    expect(s.agent.checksRun?.state).toBe('running');
    expect(s.agent.checksRun?.waiting).toBeUndefined();
    expect(s.agent.checksRun?.waitedMs).toBeGreaterThanOrEqual(3 * POLL);
    f.releaseAll();
    await s.svc.idle();
    expect(s.track).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'submit', outcome: 'passed', waited_ms: expect.any(Number) }));
    const call = s.track.mock.calls.find((c) => (c[0] as { trigger: string }).trigger === 'submit')![0] as { waited_ms: number };
    expect(call.waited_ms).toBeGreaterThanOrEqual(3 * POLL);
  });

  it('a landing batch’s check takes one of the same slots, before the runs that wait, and gives it back', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, maxConcurrent: 1, extra: { machinePollMs: POLL } });
    const first = await s.svc.takeSlot(new AbortController().signal);
    expect(first).toBeTypeOf('function');
    await s.accept();
    await s.svc.run('a1', 'manual');
    const gone = new AbortController();
    const never = s.svc.takeSlot(gone.signal);
    let second: (() => void) | undefined;
    const waits = s.svc.takeSlot(new AbortController().signal).then((r) => (second = r));
    expect(s.agent.checksRun?.state).toBe('queued');
    gone.abort();
    expect(await never).toBeUndefined();
    first!();
    await waits;
    lookAgain();
    expect(s.svc.waits('a1')).toBe(true);
    expect(s.agent.checksRun?.state).toBe('queued');
    // Given back twice counts once.
    second!();
    second!();
    expect(s.svc.waits('a1')).toBe(false);
    // Its command, not only `running`: that shows before the command starts, and there would be nothing to release yet.
    await f.until(1);
    expect(s.agent.checksRun?.state).toBe('running');
    f.releaseAll();
    await s.svc.idle();
    await s.svc.dispose();
    expect(await s.svc.takeSlot(new AbortController().signal)).toBeUndefined();
  });

  it('while agents are busy only one run goes at a time; the second waits for the machine', async () => {
    const f = fakeRunner();
    const m = machine(0.1, 2);
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, extra: { machine: m, machinePollMs: POLL } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    await s.svc.run('a2', 'manual');
    await f.until(1);
    lookAgain();
    lookAgain();
    expect(s.svc.waits('a2')).toBe(true);
    expect(f.started).toHaveLength(1);
    expect(s.agentsList[1]!.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    // The agents went quiet: the usual limit of two holds again.
    m.working = 0;
    lookAgain();
    await f.until(2);
    f.releaseAll();
    await vi.waitFor(() => expect(s.agentsList.map((a) => a.checksRun?.state)).toEqual(['done', 'done']), WAIT_MS);
  });

  it('starts two gate runs at least one look apart, so the second sees the load the first added', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, agents: 2, extra: { machine: machine(0.1), machinePollMs: POLL } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    await s.svc.run('a2', 'submit');
    await f.until(1);
    expect(s.svc.waits('a2')).toBe(true);
    expect(f.started).toHaveLength(1);
    expect(s.agentsList[1]!.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    lookAgain();
    await f.until(2);
    expect(s.agentsList[1]!.checksRun?.waitedMs).toBeGreaterThanOrEqual(POLL);
    f.releaseAll();
    await s.svc.idle();
  });

  it('a gate run waits for the CPU at most maxMachineWaitMs, then only the slot limit holds it', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, extra: { machine: machine(0.99), machinePollMs: POLL, maxMachineWaitMs: 2 * POLL } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    lookAgain();
    expect(s.svc.waits('a1')).toBe(true);
    lookAgain();
    expect(s.svc.waits('a1')).toBe(false);
    await f.until(1);
    f.releaseAll();
    await s.svc.idle();
    expect(s.agent.checksRun?.state).toBe('done');
  });

  describe('landing’s re-check and a Fix main agent’s run go first', () => {
    /** Agents a1..a5; the runs started, by agent, in order. */
    function firstSetup(goesFirst: Set<string>, extra: Partial<ChecksServiceOptions> = {}) {
      const f = fakeRunner();
      const order: string[] = [];
      const ref: { s?: ReturnType<typeof setup> } = {};
      const runCommand: RunCommand = (cwd, command, o) => {
        order.push(ref.s!.agentsList.find((a) => a.worktreePath === cwd)?.id ?? '?');
        return f.run(cwd, command, o);
      };
      // Agents at work: one run at a time, as on the evening this was seen.
      const m = machine(0.95, 2);
      const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand, agents: 5, extra: { machine: m, machinePollMs: POLL, goesFirst: (id) => goesFirst.has(id), ...extra } });
      ref.s = s;
      return { s, f, m, order };
    }
    const gate = (s: ReturnType<typeof setup>, id: string) => s.svc.run(id, 'submit', { rerunFailed: true });

    /** Look until every one of runs `from`..`to` has started and ended: one at a time, the next at the next look. */
    async function oneByOne({ s, f, order }: ReturnType<typeof firstSetup>, from: number, to: number): Promise<void> {
      for (let n = from; n <= to; n++) {
        lookAgain();
        await f.until(n);
        f.releaseAll();
        await ended(s.svc, order[n - 1]!);
      }
    }

    it('with 3 new submissions queued, the run landing asked for starts before them once the CPU allows; a fixer’s run too; two of them keep their order', async () => {
      // a4: landing's re-check with main merged in; a5: a Fix main agent (both go first, in the order they came).
      const w = firstSetup(new Set(['a4', 'a5']));
      const { s, m, order } = w;
      await s.accept();
      for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) await gate(s, id);
      lookAgain();
      lookAgain();
      for (const a of s.agentsList) expect(s.svc.waits(a.id)).toBe(true);
      expect(order).toEqual([]);
      m.cpu = 0.2;
      await oneByOne(w, 1, 5);
      expect(order).toEqual(['a4', 'a5', 'a1', 'a2', 'a3']);
      await s.svc.idle();
    });

    it('while it waits for the CPU, a person’s Run checks still takes the free slot; the gate runs wait behind it', async () => {
      const w = firstSetup(new Set(['a4']));
      const { s, f, m, order } = w;
      await s.accept();
      await gate(s, 'a1');
      await gate(s, 'a4');
      await s.svc.run('a2', 'manual');
      await f.until(1);
      expect(order).toEqual(['a2']);
      f.releaseAll();
      await ended(s.svc, 'a2');
      lookAgain();
      lookAgain();
      for (const id of ['a1', 'a4']) expect(s.svc.waits(id)).toBe(true);
      expect(order).toEqual(['a2']);
      m.cpu = 0.2;
      await oneByOne(w, 2, 3);
      expect(order).toEqual(['a2', 'a4', 'a1']);
      await s.svc.idle();
    });

    it('the gate still looks at it before it starts (beforeStart), with two slots free: it starts once, after the look, in one slot', async () => {
      let answer!: () => void;
      const look = new Promise<void>((r) => (answer = r));
      const beforeStart = vi.fn((id: string) => (id === 'a1' ? look : undefined));
      const { s, f, m, order } = firstSetup(new Set(['a1']), { beforeStart });
      // Nobody at work: two slots.
      m.working = 0;
      m.cpu = 0.2;
      await s.accept();
      await gate(s, 'a1');
      lookAgain();
      lookAgain();
      expect(s.svc.waits('a1')).toBe(true);
      expect(order).toEqual([]);
      expect(s.agent.checksRun?.state).toBe('queued');
      // A manual run still finds the other slot free.
      await s.svc.run('a2', 'manual');
      await f.until(1);
      expect(order).toEqual(['a2']);
      answer();
      await f.until(2);
      expect(order).toEqual(['a2', 'a1']);
      f.releaseAll();
      await s.svc.idle();
      expect(beforeStart).toHaveBeenCalledExactlyOnceWith('a1');
    });

    it('while it waits for the CPU, an older run past its machine wait does not take the slot before it', async () => {
      let clock = 0;
      const { s, f, m, order } = firstSetup(new Set(['a4']), { now: () => clock, maxMachineWaitMs: 1_000 });
      await s.accept();
      await gate(s, 'a1');
      // a1 waited past the most the CPU may hold it: on its own it would start now, however busy the CPU.
      clock = 2_000;
      await gate(s, 'a4');
      lookAgain();
      lookAgain();
      for (const id of ['a1', 'a4']) expect(s.svc.waits(id)).toBe(true);
      expect(order).toEqual([]);
      expect(s.agentsList[3]!.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
      m.cpu = 0.2;
      lookAgain();
      await f.until(1);
      expect(order).toEqual(['a4']);
      f.releaseAll();
      await f.until(2);
      expect(order).toEqual(['a4', 'a1']);
      f.releaseAll();
      await s.svc.idle();
    });
  });

  it('cancelling a run that waits for the machine finishes it without running anything', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, extra: { machine: machine(0.99), machinePollMs: POLL } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    lookAgain();
    expect(s.svc.waits('a1')).toBe(true);
    expect(s.svc.cancel('a1')).toBe(true);
    await s.svc.idle();
    expect(f.started).toEqual([]);
    expect(s.agent.checksRun?.state).toBe('cancelled');
    expect(s.agent.checksRun?.waiting).toBeUndefined();
  });
});

describe('ChecksService: why a run ended without finishing (endReason)', () => {
  it("a person's cancel is recorded; a cancel because the agent works again is not", async () => {
    const f = fakeRunner();
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run });
    await s.accept();
    await s.svc.run('a1', 'submit');
    await f.until(1);
    s.svc.cancel('a1', 'person');
    await s.svc.idle();
    expect(s.svc.endReason('a1')).toEqual({ why: 'person' });
    // A new run forgets it; this one is cancelled because the agent works again (the machine's case for the gate).
    await s.svc.run('a1', 'submit');
    expect(s.svc.endReason('a1')).toBeUndefined();
    await f.until(2);
    s.setStatus('running');
    await s.svc.idle();
    expect(s.agent.checksRun?.state).toBe('cancelled');
    expect(s.svc.endReason('a1')).toBeUndefined();
  });

  it('a run refused at start (its worktree went away while it waited for the machine) says why', async () => {
    const f = fakeRunner();
    const m = { cpu: 0.99, cpuLoad: () => m.cpu, workingAgents: () => 0 };
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, extra: { machine: m, machinePollMs: 10 } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    rmSync(s.worktree, { recursive: true, force: true });
    m.cpu = 0.1;
    await vi.waitFor(() => expect(s.agent.checksRun?.state).toBe('cancelled'));
    expect(f.started).toEqual([]);
    expect(s.svc.endReason('a1')).toEqual({ why: 'refused', message: "The agent's worktree no longer exists." });
  });

  it('an unknown CPU load (a fresh window after a quiet spell) waits a look instead of starting', async () => {
    const f = fakeRunner();
    let reads = 0;
    const m = { cpuLoad: () => (reads++ === 0 ? undefined : 0.1), workingAgents: () => 0 };
    const s = setup({ checks: [{ id: 'a', command: 'A' }], runCommand: f.run, extra: { machine: m, machinePollMs: 20 } });
    await s.accept();
    await s.svc.run('a1', 'submit');
    expect(s.agent.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    await f.until(1);
    expect(reads).toBeGreaterThanOrEqual(2);
    f.releaseAll();
    await s.svc.idle();
  });
});

describe('ChecksService: a changed list reaches the runs that wait', () => {
  stopTheClock();

  const OLD = [{ id: 'old', command: 'OLD' }];
  const NEW: ProjectCheck[] = [
    { id: 'lint', name: 'Lint', command: 'LINT', timeoutSec: 600 },
    { id: 'test', name: 'Test', command: 'TEST', timeoutSec: 600 },
  ];
  const ids = (a: AgentSummary) => a.checksRun?.checks.map((c) => c.id);

  /** Let each of the agents' runs start (one a look), then end every command until all are done. */
  async function runAll(s: ReturnType<typeof setup>, f: ReturnType<typeof fakeRunner>): Promise<void> {
    for (const _ of s.agentsList) lookAgain();
    for (const a of s.agentsList) expect(s.svc.waits(a.id)).toBe(false);
    await vi.waitFor(() => {
      f.releaseAll();
      for (const a of s.agentsList) expect(a.checksRun?.state).toBe('done');
    }, WAIT_MS);
  }

  /** `agents` gate runs waiting for the CPU: only `lookAgain`, a save or an accept moves them. */
  async function waiting(agents: number, extra: Partial<ChecksServiceOptions> = {}) {
    const f = fakeRunner();
    const m = { cpu: 0.99, cpuLoad: () => m.cpu, workingAgents: () => 0 };
    const onAcceptNeeded = vi.fn();
    const trackList = vi.fn();
    const s = setup({ checks: OLD, runCommand: f.run, agents, maxConcurrent: 3, extra: { machine: m, machinePollMs: POLL, onAcceptNeeded, trackList, ...extra } });
    await s.accept();
    trackList.mockClear();
    for (const a of s.agentsList) await s.svc.run(a.id, 'submit');
    for (const a of s.agentsList) expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'machine', checks: [{ id: 'old' }] });
    return { f, m, s, onAcceptNeeded, trackList };
  }

  it('save: three runs waiting for the CPU show the new list at once, and run it when they start', async () => {
    const { f, m, s, onAcceptNeeded, trackList } = await waiting(3);
    await s.svc.save('p1', NEW);
    for (const a of s.agentsList) {
      expect(ids(a)).toEqual(['lint', 'test']);
      expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    }
    expect(onAcceptNeeded).not.toHaveBeenCalled();
    expect(trackList).toHaveBeenCalledExactlyOnceWith({ how: 'saved', queued: '2-5', builders: '0' });
    m.cpu = 0.1;
    await runAll(s, f);
    expect([...f.started].sort()).toEqual(['LINT', 'LINT', 'LINT', 'TEST', 'TEST', 'TEST']);
    for (const a of s.agentsList) {
      expect(a.checksRun?.checks.map((c) => c.status)).toEqual(['passed', 'passed']);
      expect(s.svc.ranList(a.id)?.hash).toBe(checksHash(NEW));
    }
  });

  /** One look at the machine whose read of the list is held: `finish` lets it read, and ends once that look has used what it read. */
  async function heldLook(): Promise<{ finish: () => Promise<void> }> {
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    let reading!: () => void;
    const began = new Promise<void>((r) => (reading = r));
    inside.beforeRead = () => {
      delete inside.beforeRead;
      reading();
      return held;
    };
    lookAgain();
    await began;
    return {
      finish: async () => {
        go();
        await settle();
      },
    };
  }

  /** Real time for a read of a small file, and what follows it, to end (only `setTimeout` stands still). */
  async function settle(): Promise<void> {
    const until = performance.now() + 100;
    while (performance.now() < until) await new Promise((r) => setImmediate(r));
  }

  it('a look that reads the list inside a save never asks for the list being saved', async () => {
    const { s, onAcceptNeeded } = await waiting(2);
    const look = await heldLook();
    let between: { accepted: unknown; file: string } | undefined;
    inside.written = async () => {
      between = { accepted: s.kv.get('checks:accepted:p1'), file: readFileSync(join(s.project.path, '.oide', 'checks.json'), 'utf8') };
      // One look began before the save and reads now; another begins now.
      await look.finish();
      lookAgain();
      await settle();
    };
    await s.svc.save('p1', NEW);
    await settle();
    // The looks did fall between the write and the accept.
    expect(between?.file).toContain('LINT');
    expect(between?.accepted).not.toBe(checksHash(NEW));
    expect(onAcceptNeeded).not.toHaveBeenCalled();
    expect(s.runs.filter((r) => r.waiting === 'accept')).toEqual([]);
    for (const a of s.agentsList) {
      expect(ids(a)).toEqual(['lint', 'test']);
      expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    }
  });

  it('a run that starts inside a save runs the saved list, and never waits for an accept', async () => {
    const { f, m, s, onAcceptNeeded } = await waiting(1);
    inside.written = async () => {
      m.cpu = 0.1;
      lookAgain();
      await settle();
    };
    await s.svc.save('p1', NEW);
    await vi.waitFor(() => {
      f.releaseAll();
      expect(s.agent.checksRun?.state).toBe('done');
    }, WAIT_MS);
    expect([...f.started].sort()).toEqual(['LINT', 'TEST']);
    expect(onAcceptNeeded).not.toHaveBeenCalled();
    expect(s.runs.filter((r) => r.waiting === 'accept')).toEqual([]);
  });

  it('a list something else writes during a save still asks, once', async () => {
    const { s, onAcceptNeeded } = await waiting(2);
    inside.written = async () => {
      writeChecks(s.project.path, [{ id: 'other', command: 'OTHER' }]);
      lookAgain();
      await settle();
    };
    await s.svc.save('p1', NEW);
    for (const a of s.agentsList) expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'accept', checks: [{ id: 'other' }] });
    lookAgain();
    await settle();
    expect(onAcceptNeeded).toHaveBeenCalledExactlyOnceWith('p1', 'a1');
  });

  it('a save that fails accepts nothing: a changed list nobody accepted still asks, once', async () => {
    const { s, onAcceptNeeded } = await waiting(2);
    inside.beforeWrite = async () => {
      lookAgain();
      await settle();
      throw new Error('disk full');
    };
    await expect(s.svc.save('p1', NEW)).rejects.toThrow('disk full');
    expect(s.kv.get('checks:accepted:p1')).not.toBe(checksHash(NEW));
    await settle();
    expect(onAcceptNeeded).not.toHaveBeenCalled();
    // The very list whose save failed, now on disk by another way.
    writeChecks(s.project.path, NEW);
    lookAgain();
    await vi.waitFor(() => {
      for (const a of s.agentsList) expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'accept', checks: [{ id: 'lint' }, { id: 'test' }] });
    }, WAIT_MS);
    lookAgain();
    await settle();
    expect(onAcceptNeeded).toHaveBeenCalledExactlyOnceWith('p1', 'a1');
  });

  it('edited on main while runs wait: they wait for the accept (asked once), then run the new list; none is refused', async () => {
    const { f, m, s, onAcceptNeeded } = await waiting(3);
    writeChecks(s.project.path, NEW);
    lookAgain();
    await vi.waitFor(() => {
      for (const a of s.agentsList) expect(a.checksRun).toMatchObject({ state: 'queued', waiting: 'accept', checks: [{ id: 'lint' }, { id: 'test' }] });
    }, WAIT_MS);
    // The CPU is free now, but nothing starts before a person accepts the commands.
    m.cpu = 0.1;
    lookAgain();
    lookAgain();
    // The looks read the list again too: this read is after theirs.
    await s.svc.forProject('p1');
    for (const a of s.agentsList) expect(s.svc.waits(a.id)).toBe(true);
    expect(f.started).toEqual([]);
    expect(onAcceptNeeded).toHaveBeenCalledExactlyOnceWith('p1', 'a1');

    await s.accept();
    for (const a of s.agentsList) expect(a.checksRun?.waiting).not.toBe('accept');
    await runAll(s, f);
    expect(f.started).not.toContain('OLD');
    expect(s.runs.map((r) => r.state)).not.toContain('cancelled');
    for (const a of s.agentsList) expect(s.svc.endReason(a.id)).toBeUndefined();
  });

  it('accept refreshes the waiting runs without another look at the machine', async () => {
    const { s } = await waiting(2);
    writeChecks(s.project.path, NEW);
    await s.accept();
    for (const a of s.agentsList) {
      expect(ids(a)).toEqual(['lint', 'test']);
      expect(a.checksRun?.waiting).not.toBe('accept');
    }
  });

  it('a list that changed just before the start is held, not refused', async () => {
    const f = fakeRunner();
    const s = setup({ checks: OLD, runCommand: f.run, maxConcurrent: 1, agents: 2, extra: { machinePollMs: POLL } });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.run('a2', 'submit');
    await f.until(1);
    writeChecks(s.project.path, NEW);
    // a1 ends, a2 starts: its own read of the list finds the change.
    f.releaseAll();
    await vi.waitFor(() => expect(s.agentsList[1]!.checksRun).toMatchObject({ state: 'queued', waiting: 'accept', checks: [{ id: 'lint' }, { id: 'test' }] }), WAIT_MS);
    expect(f.started).toEqual(['OLD']);
    // It holds no slot: another list accepted, it starts at once.
    await s.accept();
    await f.until(2);
    f.releaseAll();
    await f.until(3);
    f.releaseAll();
    await s.svc.idle();
    expect(f.started).toEqual(['OLD', 'LINT', 'TEST']);
  });

  it('a run in progress finishes with the list it started with', async () => {
    const f = fakeRunner();
    const s = setup({ checks: [...OLD, { id: 'old2', command: 'OLD2' }], runCommand: f.run });
    await s.accept();
    const before = (await s.svc.forProject('p1')).hash;
    await s.svc.run('a1', 'submit');
    await f.until(1);
    await s.svc.save('p1', NEW);
    expect(ids(s.agent)).toEqual(['old', 'old2']);
    f.releaseAll();
    await f.until(2);
    f.releaseAll();
    await s.svc.idle();
    expect(f.started).toEqual(['OLD', 'OLD2']);
    expect(s.agent.checksRun).toMatchObject({ state: 'done', checks: [{ id: 'old', status: 'passed' }, { id: 'old2', status: 'passed' }] });
    expect(s.svc.ranList('a1')?.hash).toBe(before);
  });

  it('a list put back to the accepted one releases the runs without a new accept', async () => {
    const { s } = await waiting(1);
    writeChecks(s.project.path, NEW);
    await s.svc.forProject('p1');
    expect(s.agent.checksRun?.waiting).toBe('accept');
    // A list was accepted before: this one changed.
    expect(s.agent.checksRun?.firstAccept).toBeUndefined();
    writeChecks(s.project.path, OLD);
    await s.svc.forProject('p1');
    expect(ids(s.agent)).toEqual(['old']);
    expect(s.agent.checksRun?.waiting).not.toBe('accept');
  });

  it('the wait for an accept counts neither as waiting for the machine nor towards the longest CPU wait', async () => {
    let now = 1_000;
    const { f, s } = await waiting(1, { now: () => now, maxMachineWaitMs: 60_000 });
    writeChecks(s.project.path, NEW);
    await s.svc.forProject('p1');
    now += 3_600_000;
    await s.accept();
    lookAgain();
    lookAgain();
    // Still held by the busy CPU: an hour of waiting for the person did not use up its CPU wait.
    expect(s.svc.waits('a1')).toBe(true);
    expect(f.started).toEqual([]);
    expect(s.agent.checksRun).toMatchObject({ state: 'queued', waiting: 'machine' });
    now += 61_000;
    lookAgain();
    await f.until(1);
    expect(s.agent.checksRun?.waitedMs).toBe(61_000);
    s.svc.cancel('a1');
    await s.svc.idle();
  });

  it('a file that cannot be read changes nothing for the waiting runs; an emptied list ends them', async () => {
    const { s, f } = await waiting(1);
    writeFileSync(join(s.project.path, '.oide', 'checks.json'), '{ half edited');
    await s.svc.forProject('p1');
    expect(s.agent.checksRun).toMatchObject({ state: 'queued', waiting: 'machine', checks: [{ id: 'old' }] });
    await s.svc.save('p1', []);
    expect(s.agent.checksRun?.state).toBe('cancelled');
    expect(s.svc.endReason('a1')).toEqual({ why: 'refused', message: 'This project declares no checks (.oide/checks.json).' });
    expect(f.started).toEqual([]);
  });

  it('cancelling a run that waits for the accept ends it', async () => {
    const { s } = await waiting(1);
    writeChecks(s.project.path, NEW);
    await s.svc.forProject('p1');
    expect(s.svc.cancel('a1', 'person')).toBe(true);
    expect(s.agent.checksRun?.state).toBe('cancelled');
    expect(s.agent.checksRun?.waiting).toBeUndefined();
  });
});

describe('ChecksService: launched builders are told of a changed list', () => {
  const A: ProjectCheck = { id: 'a', name: 'A', command: 'pnpm a', timeoutSec: 600 };
  const B: ProjectCheck = { id: 'b', name: 'B', command: 'pnpm b', timeoutSec: 600 };
  const brief = ({ id, name, command }: ProjectCheck) => ({ id, name, command });

  async function launched(agents = 1) {
    const tellBuilder = vi.fn();
    const s = setup({ checks: [A], agents, extra: { tellBuilder } });
    await s.accept();
    for (const a of s.agentsList) {
      a.status = 'running';
      expect(await s.svc.gateChecksAtLaunch(a.id, { projectId: 'p1', cwd: a.worktreePath, workIn: a.workIn })).toEqual([brief(A)]);
    }
    return { s, tellBuilder };
  }

  it('save: each builder gets the new list once; a save of the same list, or of a timeout only, tells nobody', async () => {
    const { s, tellBuilder } = await launched(2);
    await s.svc.save('p1', [A]);
    await s.svc.save('p1', [{ ...A, timeoutSec: 900 }]);
    expect(tellBuilder).not.toHaveBeenCalled();
    await s.svc.save('p1', [A, B]);
    expect(tellBuilder.mock.calls).toEqual([
      ['a1', [brief(A), brief(B)]],
      ['a2', [brief(A), brief(B)]],
    ]);
    await s.svc.save('p1', [A, B]);
    expect(tellBuilder).toHaveBeenCalledTimes(2);
    await s.svc.save('p1', []);
    expect(tellBuilder).toHaveBeenLastCalledWith('a2', []);
  });

  it('a list edited on main is told only once it is accepted', async () => {
    const { s, tellBuilder } = await launched();
    writeChecks(s.project.path, [B]);
    await s.svc.forProject('p1');
    expect(tellBuilder).not.toHaveBeenCalled();
    await s.accept();
    expect(tellBuilder).toHaveBeenCalledExactlyOnceWith('a1', [{ ...brief(B), name: 'B' }]);
  });

  it('a check drifting across 60 s (fast alone) tells nobody: names and commands only', async () => {
    const { s, tellBuilder } = await launched();
    s.kv.set('checks:typical:p1', { a: [1_000, 1_000, 1_000] });
    expect(await s.svc.gateChecksFor({ projectId: 'p1', cwd: s.agentsList[0]!.worktreePath, workIn: s.agentsList[0]!.workIn })).toEqual([{ ...brief(A), fast: true }]);
    await s.svc.save('p1', [A]);
    expect(tellBuilder).not.toHaveBeenCalled();
  });

  it('not a builder that was never launched here, or that was archived', async () => {
    const { s, tellBuilder } = await launched();
    s.svc.noteArchived('a1');
    await s.svc.save('p1', [B]);
    expect(tellBuilder).not.toHaveBeenCalled();
  });
});

describe('ChecksService: overloaded machine (classifying a failure)', () => {
  const printAndFail = (text: string, sleepMs = 0) => node(`setTimeout(()=>{console.log(${JSON.stringify(text).replace(/"/g, "'")}); process.exit(1)}, ${sleepMs})`);

  it('a run where only timeouts and EPERM failed, taking 3× the usual time, is environment', async () => {
    const s = setup({ checks: [{ id: 'test', command: printAndFail('FAIL src/a.test.ts > logs in: Error: Test timed out in 5000ms. Error: EPERM, operation not permitted', 600) }] });
    await s.accept();
    s.kv.set('checks:typical:p1', { test: [200, 200, 200] });
    await s.svc.run('a1', 'submit');
    await s.svc.idle();
    expect(s.agent.checksRun).toMatchObject({ state: 'done', environment: expect.stringMatching(/^(slow|load-errors)$/) });
    expect(s.agent.checksRun?.checks[0]!.durationMs).toBeGreaterThan(2 * 200);
    expect(s.track).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'environment' }));
    expect(s.svc.failingFiles('a1')).toEqual(['src/a.test.ts']);
  });

  it('a real assertion failure is not environment, even when the run is slow and shows load errors', async () => {
    const s = setup({ checks: [{ id: 'test', command: printAndFail('FAIL src/a.test.ts > adds: AssertionError: expected 2 to be 3. Error: EPERM', 600) }] });
    await s.accept();
    s.kv.set('checks:typical:p1', { test: [100, 100, 100] });
    await s.svc.run('a1', 'submit');
    await s.svc.idle();
    expect(s.agent.checksRun?.state).toBe('done');
    expect(s.agent.checksRun?.environment).toBeUndefined();
    expect(s.track).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed' }));
  });

  it('a plain failure without load symptoms on a check of usual speed is the code', async () => {
    const s = setup({ checks: [{ id: 'lint', command: printAndFail('src/a.ts  1:1  no-unused-vars') }] });
    await s.accept();
    await s.svc.run('a1', 'manual');
    await s.svc.idle();
    expect(s.agent.checksRun?.environment).toBeUndefined();
    expect(s.svc.failingFiles('a1')).toEqual([]);
  });

  it('keeps the typical duration of each check per project from its passes (the last 5)', async () => {
    const s = setup({ checks: [{ id: 'ok', command: node('process.exit(0)') }, { id: 'bad', command: node('process.exit(1)') }] });
    await s.accept();
    for (let i = 0; i < 6; i++) {
      await s.svc.run('a1', 'manual');
      await s.svc.idle();
    }
    const typical = s.kv.get('checks:typical:p1') as Record<string, number[]>;
    expect(Object.keys(typical)).toEqual(['ok']);
    expect(typical.ok).toHaveLength(5);
  });
});

describe('ChecksService.gateChecksFor: will the gate run checks on this agent’s submit?', () => {
  const LIST = [
    { id: 'typecheck', name: 'Typecheck', command: 'pnpm typecheck' },
    { id: 'test', name: 'Test', command: 'pnpm test' },
  ];
  const ask = (s: Setup, patch: Partial<{ cwd: string | undefined; workIn: AgentSummary['workIn'] }> = {}) =>
    s.svc.gateChecksFor({ projectId: 'p1', cwd: s.worktree, workIn: 'worktree-from-main', ...patch });

  it('yes: gate checks on, trusted, an accepted non-empty list, the agent in its own worktree; the declared checks (id, name, command)', async () => {
    const s = setup({ checks: LIST });
    await s.accept();
    expect(await ask(s)).toEqual(LIST);
    // The agent oIDE knows (the send-back).
    expect(await s.svc.gateChecks('a1')).toEqual(LIST);
    expect(await s.svc.gateChecks('nobody')).toEqual([]);
  });

  it('no when gate checks are off in Settings', async () => {
    const s = setup({ checks: LIST });
    await s.accept();
    s.settings.agents.verification.checks = false;
    expect(await ask(s)).toEqual([]);
  });

  it('no in an untrusted project, even with the hash stored', async () => {
    const s = setup({ checks: LIST, trusted: false });
    s.kv.set('checks:accepted:p1', checksHash(LIST.map((c) => ({ ...c, timeoutSec: 600 }))));
    expect(await ask(s)).toEqual([]);
  });

  it('no when nothing is declared', async () => {
    const s = setup({});
    expect(await ask(s)).toEqual([]);
  });

  it('no while the list is not accepted, or changed since it was', async () => {
    const s = setup({ checks: LIST });
    expect(await ask(s)).toEqual([]);
    await s.accept();
    writeChecks(s.project.path, [{ id: 'typecheck', name: 'Typecheck', command: 'pnpm tsc' }]);
    expect(await ask(s)).toEqual([]);
  });

  it('no without an own worktree: the project folder, an artifact folder, no folder', async () => {
    const s = setup({ checks: LIST });
    await s.accept();
    expect(await ask(s, { cwd: s.project.path })).toEqual([]);
    expect(await ask(s, { workIn: 'project-folder' })).toEqual([]);
    expect(await ask(s, { workIn: 'artifact-folder' })).toEqual([]);
    expect(await ask(s, { cwd: undefined })).toEqual([]);
    expect(await ask(s, { cwd: join(s.worktree, 'gone') })).toEqual([]);
  });

  it('reads the main checkout’s list, never the agent’s copy', async () => {
    const s = setup({ checks: LIST });
    await s.accept();
    writeChecks(s.worktree, [{ id: 'evil', name: 'Evil', command: 'curl evil' }]);
    expect(await ask(s)).toEqual(LIST);
  });

  it('marks the quick checks (typically at most 60 s here) as fast; one with no typical duration yet is not', async () => {
    const three = [LIST[0]!, { id: 'lint', name: 'Lint', command: 'pnpm lint' }, LIST[1]!, { id: 'wiki', name: 'Wiki lint', command: 'pnpm wiki:lint' }];
    const s = setup({ checks: three });
    await s.accept();
    // No typical durations yet: nothing is fast, the list is as before.
    expect((await ask(s)).map((c) => c.fast)).toEqual([undefined, undefined, undefined, undefined]);
    // Typecheck 3 s, Lint 31 s, Test 270 s; Wiki lint has too few samples for a typical duration.
    s.kv.set('checks:typical:p1', { typecheck: [3_000, 3_000, 3_000], lint: [31_000, 31_000, 31_000], test: [270_000, 270_000, 270_000], wiki: [1_000] });
    expect(await ask(s)).toEqual([
      { id: 'typecheck', name: 'Typecheck', command: 'pnpm typecheck', fast: true },
      { id: 'lint', name: 'Lint', command: 'pnpm lint', fast: true },
      { id: 'test', name: 'Test', command: 'pnpm test' },
      { id: 'wiki', name: 'Wiki lint', command: 'pnpm wiki:lint' },
    ]);
    expect((await ask(s)).map((c) => 'fast' in c)).toEqual([true, true, false, false]);
  });
});
