import { execFileSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { comparePath, loginShell, mergePath, parseMarked, resolveShellPath, shellArgs, shellPathWanted, type SpawnFn } from './shell-path.js';

const posixOnly = it.runIf(process.platform !== 'win32');

/**
 * A shell script standing in for the login shell; `$last` is the `-c` command. It is run once
 * first: macOS checks a new executable on its first launch (100+ ms), which would eat into the
 * short timeouts below.
 */
function fakeShell(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'oide-shell-'));
  const file = join(dir, 'fakesh');
  writeFileSync(file, `#!/bin/sh\n[ "$1" = --warm ] && exit 0\nfor last; do :; done\n${body}\n`);
  chmodSync(file, 0o755);
  execFileSync(file, ['--warm']);
  return file;
}

/** A spawn that records its call and answers with `stdout`, then closes. */
function recordingSpawn(stdout: string): { spawn: SpawnFn; calls: Array<{ file: string; args: readonly string[]; opts: SpawnOptions }> } {
  const calls: Array<{ file: string; args: readonly string[]; opts: SpawnOptions }> = [];
  const spawn: SpawnFn = (file, args, opts) => {
    calls.push({ file, args, opts });
    const child = new EventEmitter() as ChildProcess;
    const out = new PassThrough();
    Object.assign(child, { stdout: out, pid: 999_999, unref: () => undefined, kill: () => true });
    // Echo the markers the way a shell would run `echo A; printenv PATH; echo B`.
    const cmd = args[args.length - 1]!;
    const [, start, end] = /^echo (\S+); printenv PATH; echo (\S+)$/.exec(cmd)!;
    setImmediate(() => {
      out.end(`Last login: today\n${start}\n${stdout}\n${end}\n`);
      out.on('close', () => child.emit('close', 0));
    });
    return child;
  };
  return { spawn, calls };
}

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
    expect(parseMarked('motd\nS\n/a:/b\nE\ntrailing', 'S', 'E')).toBe('/a:/b');
    expect(parseMarked('S\r\n/a:/b\r\nE\r\n', 'S', 'E')).toBe('/a:/b');
    expect(parseMarked('S\n/a\n/b\nE', 'S', 'E')).toBeUndefined();
    expect(parseMarked('S\n\nE', 'S', 'E')).toBeUndefined();
    expect(parseMarked('S\n/a', 'S', 'E')).toBeUndefined();
    expect(parseMarked('E\n/a\nS', 'S', 'E')).toBeUndefined();
  });

  it('runs a login, interactive shell; csh and tcsh get -ic', () => {
    expect(shellArgs('/bin/zsh', 'cmd')).toEqual(['-l', '-i', '-c', 'cmd']);
    expect(shellArgs('/opt/homebrew/bin/fish', 'cmd')).toEqual(['-l', '-i', '-c', 'cmd']);
    expect(shellArgs('/bin/tcsh', 'cmd')).toEqual(['-ic', 'cmd']);
    expect(shellArgs('/bin/csh', 'cmd')).toEqual(['-ic', 'cmd']);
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

  posixOnly('gives the shell a clean env from home, detached, with no stdin, and reports the merged PATH', async () => {
    const sh = fakeShell('true');
    const { spawn, calls } = recordingSpawn('/home/u/.local/bin:/usr/bin');
    const env = { SHELL: sh, HOME: '/home/u', PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', SECRET_TOKEN: 'kept-as-is' };
    const r = await resolveShellPath({ platform: 'darwin', env, spawn });
    expect(r).toMatchObject({ outcome: 'added', added: 1, path: '/home/u/.local/bin:/usr/bin:/bin', shell: 'fakesh' });
    const { file, args, opts } = calls[0]!;
    expect(file).toBe(sh);
    expect(args.slice(0, 3)).toEqual(['-l', '-i', '-c']);
    expect(args[3]).toMatch(/^echo __OIDE_PATH_START_[0-9a-f]{16}__; printenv PATH; echo __OIDE_PATH_END_[0-9a-f]{16}__$/);
    expect(opts).toMatchObject({ cwd: '/home/u', detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    expect(opts.env).toMatchObject({ OIDE_RESOLVING_ENVIRONMENT: '1', DISABLE_AUTO_UPDATE: 'true', PATH: '/usr/bin:/bin' });
    expect(opts.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    expect(opts.env).not.toHaveProperty('NODE_OPTIONS');
    // The caller's env is never modified.
    expect(env.PATH).toBe('/usr/bin:/bin');
  });

  it('fails (and leaves PATH alone) when spawning throws', async () => {
    const spawn: SpawnFn = () => {
      throw new Error('EAGAIN');
    };
    expect(await resolveShellPath({ platform: 'linux', env: { SHELL: '/bin/sh', PATH: '/usr/bin' }, spawn })).toMatchObject({ outcome: 'failed', added: 0 });
  });

  posixOnly('reads PATH from a real shell process that prints noise first', async () => {
    const sh = fakeShell('echo "Welcome to fakesh"\nPATH="/opt/fake/bin:/usr/bin:/bin" exec /bin/sh -c "$last"');
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tmpdir() } });
    expect(r).toMatchObject({ outcome: 'added', added: 1, path: '/opt/fake/bin:/usr/bin:/bin' });
  });

  posixOnly('does not wait for a job the startup files left running with stdout open', async () => {
    const sh = fakeShell('(sleep 4) &\nPATH="/opt/fake/bin:/usr/bin" /bin/sh -c "$last"');
    const t0 = Date.now();
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin', HOME: tmpdir() }, timeoutMs: 3_000 });
    expect(r.outcome).toBe('added');
    expect(Date.now() - t0).toBeLessThan(2_500);
  });

  posixOnly('gives up after the timeout and kills the shell', async () => {
    const sh = fakeShell('echo $$ > "$(dirname "$0")/pid"\nexec sleep 30');
    const r = await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin:/bin', HOME: tmpdir() }, timeoutMs: 1_000 });
    expect(r).toMatchObject({ outcome: 'timeout', added: 0 });
    expect(r.path).toBeUndefined();
    const pid = Number(readFileSync(join(sh, '..', 'pid'), 'utf8'));
    await new Promise((res) => setTimeout(res, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  posixOnly('fails when the shell exits without running the command', async () => {
    const sh = fakeShell('echo "exec tmux failed"; exit 1');
    expect(await resolveShellPath({ platform: 'linux', env: { SHELL: sh, PATH: '/usr/bin', HOME: tmpdir() } })).toMatchObject({ outcome: 'failed', added: 0 });
  });
});
