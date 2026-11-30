import { execFileSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  comparePath,
  loginShell,
  mergePath,
  parseMarked,
  probeCommand,
  readSavedShellPath,
  resolveShellPath,
  saveShellPath,
  shellInvocation,
  shellPathWanted,
  StartupShellPath,
  type ShellPathResult,
  type SpawnFn,
} from './shell-path.js';

const posixOnly = it.runIf(process.platform !== 'win32');

const dirs: string[] = [];
const pids: number[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-shell-'));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/**
 * A shell script standing in for the login shell; `$last` is the `-c` command. It is run once
 * first: macOS checks a new executable on its first launch (100+ ms), which would eat into the
 * short timeouts below.
 */
function fakeShell(body: string, name = 'fakesh'): string {
  const file = join(tempDir(), name);
  writeFileSync(file, `#!/bin/sh\n[ "$1" = --warm ] && exit 0\nfor last; do :; done\n${body}\n`);
  chmodSync(file, 0o755);
  execFileSync(file, ['--warm']);
  return file;
}

async function waitFor(check: () => boolean, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The pid a fake shell wrote to `file` next to it, remembered so `afterAll` can end it. */
async function pidFrom(sh: string, file: string): Promise<number> {
  const p = join(sh, '..', file);
  await waitFor(() => existsSync(p) && readFileSync(p, 'utf8').trim().length > 0);
  const pid = Number(readFileSync(p, 'utf8'));
  pids.push(pid);
  return pid;
}

const MARKS = /__OIDE_PATH_(?:START|END)_[0-9a-f]{16}__/g;

/** A spawn that records its call and answers with `stdout` between the markers, then closes. */
function recordingSpawn(stdout: string): { spawn: SpawnFn; calls: Array<{ file: string; args: readonly string[]; opts: SpawnOptions }> } {
  const calls: Array<{ file: string; args: readonly string[]; opts: SpawnOptions }> = [];
  const spawn: SpawnFn = (file, args, opts) => {
    calls.push({ file, args, opts });
    const child = new EventEmitter() as ChildProcess;
    const out = new PassThrough();
    Object.assign(child, { stdout: out, pid: 999_999, unref: () => undefined, kill: () => true });
    const [start, end] = args[args.length - 1]!.match(MARKS)!;
    setImmediate(() => {
      out.end(`Last login: today\n${start}${stdout}\n${end}`);
      out.on('close', () => child.emit('close', 0));
    });
    return child;
  };
  return { spawn, calls };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const answer = (shellPath: string, inherited: string): ShellPathResult => ({ ...comparePath(shellPath, inherited), shellPath, shell: 'zsh', ms: 400 });

describe('shell PATH', () => {
  it('puts the shell PATH first, then inherited folders it lacks; drops relative, empty and repeated entries', () => {
    expect(mergePath('/home/u/.local/bin:/opt/homebrew/bin:/usr/bin:/bin', '/usr/bin:/bin:/usr/sbin:/sbin')).toBe(
      '/home/u/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    );
    expect(mergePath('.:bin::/a:/a:node_modules/.bin', '/b::./x')).toBe('/a:/b');
  });

  it('changes nothing when the shell adds no folder (oIDE started from a terminal keeps its order)', () => {
    expect(comparePath('/usr/bin:/bin', '/venv/bin:/bin:/usr/bin')).toEqual({ outcome: 'unchanged', added: 0 });
    expect(comparePath('.:relative:/usr/bin', '/usr/bin')).toEqual({ outcome: 'unchanged', added: 0 });
    expect(comparePath('/n/bin:/h/bin:/n/bin:/usr/bin', '/usr/bin:/bin')).toEqual({ outcome: 'added', added: 2, path: '/n/bin:/h/bin:/usr/bin:/bin' });
  });

  it('reads only the line between the markers, whatever the startup files print', () => {
    expect(parseMarked('motd\nS/a:/b\nE\ntrailing', 'S', 'E')).toBe('/a:/b');
    expect(parseMarked('S\r\n/a:/b\r\nE\r\n', 'S', 'E')).toBe('/a:/b');
    expect(parseMarked('S\n/a\n/b\nE', 'S', 'E')).toBeUndefined();
    expect(parseMarked('SE', 'S', 'E')).toBeUndefined();
    expect(parseMarked('S\n/a', 'S', 'E')).toBeUndefined();
    expect(parseMarked('E\n/a\nS', 'S', 'E')).toBeUndefined();
  });

  it('runs a login, interactive shell; csh and tcsh log in through argv[0]', () => {
    expect(shellInvocation('/bin/zsh', 'cmd')).toEqual({ args: ['-l', '-i', '-c', 'cmd'] });
    expect(shellInvocation('/opt/homebrew/bin/fish', 'cmd')).toEqual({ args: ['-l', '-i', '-c', 'cmd'] });
    expect(shellInvocation('/bin/tcsh', 'cmd')).toEqual({ args: ['-ic', 'cmd'], argv0: '-tcsh' });
    expect(shellInvocation('/bin/csh', 'cmd')).toEqual({ args: ['-ic', 'cmd'], argv0: '-csh' });
  });

  it('asks for PATH so that aliases and functions in the startup files cannot answer instead', () => {
    expect(probeCommand('/bin/zsh', 'S', 'E')).toBe('command \\printf S; command \\printenv PATH; command \\printf E');
    expect(probeCommand('/bin/sh', 'S', 'E')).toBe('command \\printf S; command \\printenv PATH; command \\printf E');
    expect(probeCommand('/bin/tcsh', 'S', 'E')).toBe('\\printf S; \\printenv PATH; \\printf E');
    expect(probeCommand('/opt/homebrew/bin/fish', 'S', 'E')).toBe('command printf S; command printenv PATH; command printf E');
    expect(probeCommand('/opt/homebrew/bin/nu', 'S', 'E')).toBe('printf S; printenv PATH; printf E');
  });

  posixOnly('uses $SHELL only when it is an absolute path to a file', () => {
    const sh = fakeShell('true');
    expect(loginShell({ SHELL: sh }, 'darwin', () => '/bin/sh')).toBe(sh);
    expect(loginShell({ SHELL: 'zsh' }, 'darwin', () => sh)).toBe(sh);
    expect(loginShell({ SHELL: '/nope/zsh' }, 'darwin', () => null)).toBe('/bin/zsh');
    expect(loginShell({}, 'linux', () => undefined)).toBe('/bin/sh');
  });

  it('asks the shell in packaged builds on macOS and Linux only, unless OIDE_SHELL_PATH says otherwise', () => {
    expect(shellPathWanted('darwin', true, {})).toBe(true);
    expect(shellPathWanted('linux', true, {})).toBe(true);
    expect(shellPathWanted('darwin', false, {})).toBe(false);
    expect(shellPathWanted('win32', true, { OIDE_SHELL_PATH: '1' })).toBe(false);
    expect(shellPathWanted('darwin', false, { OIDE_SHELL_PATH: '1' })).toBe(true);
    expect(shellPathWanted('darwin', true, { OIDE_SHELL_PATH: '0' })).toBe(false);
  });

  it('skips Windows without spawning anything', async () => {
    const { spawn, calls } = recordingSpawn('/x');
    expect(await resolveShellPath({ platform: 'win32', spawn })).toMatchObject({ outcome: 'skipped' });
    expect(calls).toHaveLength(0);
  });

  it('gives the shell a clean env from home, detached, with no stdin, and reports the merged PATH', async () => {
    const { spawn, calls } = recordingSpawn('/home/u/.local/bin:/usr/bin');
    const env = { HOME: '/home/u', PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', SECRET_TOKEN: 'kept-as-is' };
    const r = await resolveShellPath({ platform: 'darwin', env, shell: '/bin/zsh', spawn });
    expect(r).toMatchObject({ outcome: 'added', added: 1, path: '/home/u/.local/bin:/usr/bin:/bin', shellPath: '/home/u/.local/bin:/usr/bin', shell: 'zsh' });
    const { file, args, opts } = calls[0]!;
    expect(file).toBe('/bin/zsh');
    expect(args.slice(0, 3)).toEqual(['-l', '-i', '-c']);
    expect(args[3]).toMatch(/^command \\printf __OIDE_PATH_START_[0-9a-f]{16}__; command \\printenv PATH; command \\printf __OIDE_PATH_END_[0-9a-f]{16}__$/);
    expect(opts).toMatchObject({ cwd: '/home/u', detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    expect(opts).not.toHaveProperty('argv0');
    expect(opts.env).toMatchObject({ OIDE_RESOLVING_ENVIRONMENT: '1', DISABLE_AUTO_UPDATE: 'true', PATH: '/usr/bin:/bin' });
    expect(opts.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(opts.env).not.toHaveProperty('NODE_OPTIONS');
    // The caller's env is never modified.
    expect(env.PATH).toBe('/usr/bin:/bin');
  });

  it('starts csh and tcsh as login shells through argv[0]', async () => {
    const { spawn, calls } = recordingSpawn('/usr/local/bin:/usr/bin');
    await resolveShellPath({ platform: 'darwin', env: { HOME: '/home/u', PATH: '/usr/bin' }, shell: '/bin/tcsh', spawn });
    expect(calls[0]!.args.slice(0, 1)).toEqual(['-ic']);
    expect(calls[0]!.opts.argv0).toBe('-tcsh');
  });

  it('compares with the PATH oIDE inherited, even when the caller changes PATH meanwhile', async () => {
    const { spawn } = recordingSpawn('/a/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { HOME: '/home/u', PATH: '/usr/bin' };
    const pending = resolveShellPath({ platform: 'linux', env, shell: '/bin/bash', spawn });
    env.PATH = '/a/bin:/usr/bin';
    expect(await pending).toMatchObject({ outcome: 'added', added: 1, path: '/a/bin:/usr/bin' });
  });

  it('fails (and leaves PATH alone) when spawning throws', async () => {
    const spawn: SpawnFn = () => {
      throw new Error('EAGAIN');
    };
    expect(await resolveShellPath({ platform: 'linux', env: { PATH: '/usr/bin' }, shell: '/bin/sh', spawn })).toMatchObject({ outcome: 'failed', added: 0 });
  });

  posixOnly('reads PATH from a real shell process that prints noise first', async () => {
    const sh = fakeShell('echo "Welcome to fakesh"\nPATH="/opt/fake/bin:/usr/bin:/bin" exec /bin/sh -c "$last"', 'sh');
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tempDir() } });
    expect(r).toMatchObject({ outcome: 'added', added: 1, path: '/opt/fake/bin:/usr/bin:/bin' });
  });

  posixOnly('is not fooled by a printenv or printf function in the startup files', async () => {
    const sh = fakeShell(
      ['printenv() { echo "HIJACK"; }', 'printf() { echo "HIJACK"; }', 'PATH="/opt/fake/bin:/usr/bin:/bin"; export PATH', 'eval "$last"'].join('\n'),
      'sh',
    );
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tempDir() } });
    expect(r).toMatchObject({ outcome: 'added', shellPath: '/opt/fake/bin:/usr/bin:/bin' });
  });

  posixOnly('does not wait for a job the startup files left running with stdout open', async () => {
    const sh = fakeShell('(sleep 5) &\necho $! > "$(dirname "$0")/bg"\nPATH="/opt/fake/bin:/usr/bin:/bin" /bin/sh -c "$last"');
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tempDir() }, timeoutMs: 4_000 });
    expect(r.outcome).toBe('added');
    expect(r.ms).toBeLessThan(3_000);
    await pidFrom(sh, 'bg');
  });

  posixOnly('does not wait for the timeout when the shell exits without answering but a job holds stdout', async () => {
    const sh = fakeShell('(sleep 5) &\necho $! > "$(dirname "$0")/bg"\nexit 1');
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tempDir() }, timeoutMs: 4_000 });
    expect(r).toMatchObject({ outcome: 'failed', added: 0 });
    expect(r.ms).toBeLessThan(3_000);
    await pidFrom(sh, 'bg');
  });

  posixOnly('gives up after the timeout and kills the shell', async () => {
    const sh = fakeShell('echo $$ > "$(dirname "$0")/pid"\nexec sleep 30');
    const pending = resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tempDir() }, timeoutMs: 1_000 });
    const pid = await pidFrom(sh, 'pid');
    const r = await pending;
    expect(r).toMatchObject({ outcome: 'timeout', added: 0 });
    expect(r.path).toBeUndefined();
    await waitFor(() => !alive(pid));
  });

  posixOnly('fails when the shell exits without running the command', async () => {
    const sh = fakeShell('echo "exec tmux failed"; exit 1');
    expect(await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin', HOME: tempDir() } })).toMatchObject({ outcome: 'failed', added: 0 });
  });

  // The real shells on this machine, with startup files that print and alias or redefine printf and printenv.
  const REAL_SHELLS = ['/bin/zsh', '/bin/bash', '/bin/sh', '/bin/dash', '/bin/ksh', '/bin/tcsh', '/bin/csh'].filter((s) => process.platform !== 'win32' && existsSync(s));
  it.runIf(REAL_SHELLS.length > 0)('reads PATH through each real login shell installed here', async () => {
    const home = tempDir();
    const posixRc = ['printenv() { echo HIJACK; }', 'printf() { echo HIJACK; }', "alias printenv='echo HIJACK'", "alias printf='echo HIJACK'", 'echo "motd"', ''].join('\n');
    for (const f of ['.zshrc', '.bashrc', '.profile', '.shrc']) writeFileSync(join(home, f), posixRc);
    writeFileSync(join(home, '.bash_profile'), '. ~/.bashrc\n');
    const cshRc = ["alias printenv 'echo HIJACK'", "alias printf 'echo HIJACK'", 'echo "motd"', ''].join('\n');
    for (const f of ['.tcshrc', '.cshrc']) writeFileSync(join(home, f), cshRc);
    for (const shell of REAL_SHELLS) {
      const r = await resolveShellPath({ platform: process.platform, shell, env: { HOME: home, PATH: '/usr/bin:/bin', ENV: join(home, '.shrc'), USER: 'oide-test' } });
      expect([basename(shell), r.outcome]).not.toEqual([basename(shell), 'failed']);
      expect([basename(shell), r.outcome]).not.toEqual([basename(shell), 'timeout']);
      expect(r.shellPath ?? '').not.toContain('HIJACK');
      expect((r.shellPath ?? '').split(':')).toContain('/usr/bin');
    }
  });
});

describe('startup shell PATH', () => {
  const base = { wanted: true, shell: '/bin/zsh', platform: 'darwin' as const };

  it('waits for the shell at the first start, applies its PATH and saves it for the next start', async () => {
    const dir = tempDir();
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const d = deferred<ShellPathResult>();
    const sp = new StartupShellPath({ ...base, dir, env, resolve: () => d.promise });
    let applied = false;
    const p = sp.apply().then((r) => {
      applied = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(applied).toBe(false);
    d.resolve(answer('/u/.local/bin:/usr/bin', '/usr/bin:/bin'));
    expect(await p).toMatchObject({ outcome: 'added', added: 1 });
    expect(env.PATH).toBe('/u/.local/bin:/usr/bin:/bin');
    expect(sp.current()).toMatchObject({ outcome: 'added' });
    expect(readSavedShellPath(dir, '/bin/zsh')).toBe('/u/.local/bin:/usr/bin');
    expect(readSavedShellPath(dir, '/bin/bash')).toBeUndefined();
  });

  it('with a saved PATH, uses an answer that comes within the short wait', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/old/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    const d = deferred<ShellPathResult>();
    const sp = new StartupShellPath({ ...base, dir, env, savedWaitMs: 2_000, resolve: () => d.promise });
    const p = sp.apply();
    setTimeout(() => d.resolve(answer('/new/bin:/usr/bin', '/usr/bin')), 20);
    expect(await p).toMatchObject({ outcome: 'added', added: 1 });
    expect(sp.current().saved).toBeUndefined();
    expect(env.PATH).toBe('/new/bin:/usr/bin');
    expect(readSavedShellPath(dir, '/bin/zsh')).toBe('/new/bin:/usr/bin');
  });

  it('uses the saved PATH after the short wait, then the fresh answer when it comes', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/u/.local/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const d = deferred<ShellPathResult>();
    let t = 0;
    const sp = new StartupShellPath({ ...base, dir, env, savedWaitMs: 50, now: () => t, resolve: () => d.promise });
    t = 20; // startup took 20 ms before apply(): 30 ms of the wait are left
    const t0 = Date.now();
    expect(await sp.apply()).toMatchObject({ outcome: 'added', added: 1, saved: true });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(env.PATH).toBe('/u/.local/bin:/usr/bin:/bin');
    d.resolve(answer('/opt/homebrew/bin:/u/.local/bin:/usr/bin', '/usr/bin:/bin'));
    await sp.fresh;
    expect(env.PATH).toBe('/opt/homebrew/bin:/u/.local/bin:/usr/bin:/bin');
    expect(sp.current()).toMatchObject({ outcome: 'added', added: 2 });
    expect(sp.current().saved).toBeUndefined();
    expect(readSavedShellPath(dir, '/bin/zsh')).toBe('/opt/homebrew/bin:/u/.local/bin:/usr/bin');
  });

  it('does not wait at all when startup already took longer than the wait', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/u/.local/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    let t = 0;
    const sp = new StartupShellPath({ ...base, dir, env, now: () => t, resolve: () => new Promise<ShellPathResult>(() => undefined) });
    t = 10_000;
    const t0 = Date.now();
    expect(await sp.apply()).toMatchObject({ saved: true });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('keeps the saved PATH when the shell does not answer in time, and says so', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/u/.local/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const d = deferred<ShellPathResult>();
    const sp = new StartupShellPath({ ...base, dir, env, savedWaitMs: 0, resolve: () => d.promise });
    await sp.apply();
    d.resolve({ outcome: 'timeout', added: 0, shell: 'zsh', ms: 5_000 });
    expect(await sp.fresh).toMatchObject({ outcome: 'timeout' });
    expect(env.PATH).toBe('/u/.local/bin:/usr/bin:/bin');
    expect(sp.current()).toMatchObject({ outcome: 'timeout', saved: true, added: 1 });
    expect(readSavedShellPath(dir, '/bin/zsh')).toBe('/u/.local/bin:/usr/bin');
  });

  it('keeps the saved PATH when the shell already failed before apply()', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/u/.local/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const sp = new StartupShellPath({ ...base, dir, env, resolve: async () => ({ outcome: 'failed', added: 0, shell: 'zsh', ms: 30 }) });
    await sp.fresh;
    expect(await sp.apply()).toMatchObject({ outcome: 'failed', saved: true, added: 1 });
    expect(env.PATH).toBe('/u/.local/bin:/usr/bin:/bin');
    expect(sp.current()).toMatchObject({ outcome: 'failed', saved: true });
  });

  it('goes back to the inherited PATH when the late answer adds nothing', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/old/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const d = deferred<ShellPathResult>();
    const sp = new StartupShellPath({ ...base, dir, env, savedWaitMs: 0, resolve: () => d.promise });
    await sp.apply();
    expect(env.PATH).toBe('/old/bin:/usr/bin:/bin');
    d.resolve(answer('/usr/bin:/bin', '/usr/bin:/bin'));
    await sp.fresh;
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(sp.current()).toMatchObject({ outcome: 'unchanged' });
  });

  it('uses a fresh answer that came before apply() over the saved one', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/zsh', '/old/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    const sp = new StartupShellPath({ ...base, dir, env, resolve: async () => answer('/new/bin:/usr/bin', '/usr/bin') });
    await sp.fresh;
    expect(await sp.apply()).toMatchObject({ outcome: 'added', added: 1 });
    expect(sp.current().saved).toBeUndefined();
    expect(env.PATH).toBe('/new/bin:/usr/bin');
  });

  it('ignores a PATH saved for another shell', async () => {
    const dir = tempDir();
    saveShellPath(dir, '/bin/bash', '/old/bin:/usr/bin');
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    const sp = new StartupShellPath({ ...base, dir, env, resolve: async () => answer('/usr/bin', '/usr/bin') });
    expect(await sp.apply()).toMatchObject({ outcome: 'unchanged' });
    expect(env.PATH).toBe('/usr/bin');
  });

  it('does nothing when not wanted: no shell, no file, PATH as inherited', async () => {
    const dir = tempDir();
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    const resolve = vi.fn(async () => answer('/x/bin:/usr/bin', '/usr/bin'));
    const sp = new StartupShellPath({ wanted: false, dir, env, platform: 'darwin', resolve });
    expect(await sp.apply()).toMatchObject({ outcome: 'skipped' });
    expect(await sp.fresh).toMatchObject({ outcome: 'skipped' });
    expect(resolve).not.toHaveBeenCalled();
    expect(env.PATH).toBe('/usr/bin');
    expect(existsSync(join(dir, 'shell-path.json'))).toBe(false);
  });

  it('refuses a damaged saved file', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'shell-path.json'), '{"shell":"/bin/zsh","path":"/a\\n/b"}');
    expect(readSavedShellPath(dir, '/bin/zsh')).toBeUndefined();
    writeFileSync(join(dir, 'shell-path.json'), 'not json');
    expect(readSavedShellPath(dir, '/bin/zsh')).toBeUndefined();
  });
});
