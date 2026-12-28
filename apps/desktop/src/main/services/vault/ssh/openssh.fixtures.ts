import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** The real OpenSSH programs, for the tests. On Windows only its own, not the ones inside Git (see agent.ts). */
function find(name: string): string | undefined {
  const windows = process.platform === 'win32';
  const dirs = windows ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH')] : [...(process.env.PATH ?? '').split(delimiter), '/usr/sbin', '/usr/local/sbin'];
  return dirs.map((dir) => join(dir, windows ? `${name}.exe` : name)).find((file) => existsSync(file));
}

export const openssh = { ssh: find('ssh'), keygen: find('ssh-keygen'), add: find('ssh-add'), keyscan: find('ssh-keyscan'), sshd: find('sshd') };

/** 1002 for OpenSSH 10.2, 0 when the program is not there. */
function version(program: string | undefined): number {
  const [, major, minor] = (program && /OpenSSH\D*_(\d+)\.(\d+)/.exec(spawnSync(program, ['-V'], { encoding: 'utf8' }).stderr)) || [];
  return Number(major ?? 0) * 100 + Number(minor ?? 0);
}

/** The client is 8.9 or later, the first that tells the agent about the session. */
export const bindsSessions = version(openssh.ssh) >= 809;

/**
 * For the config of a test's `sshd`: from 9.8 on it shuts an address out for a while after a few refused logins. Here that
 * is 127.0.0.1, so tests that are refused on purpose would block those after them. An older one does not know the option.
 */
export const noPenalties = version(openssh.sshd) >= 908 ? ['PerSourcePenalties no'] : [];

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program to its end; a failing exit code is a result, not an error. */
export function run(program: string, args: string[], options: { env?: Record<string, string>; input?: string } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    const env = { ...process.env, SSH_AUTH_SOCK: undefined, SSH_ASKPASS_REQUIRE: 'never', ...options.env };
    const child = execFile(program, args, { env, timeout: 15_000, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(options.input ?? '');
  });
}
