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

/** The client is 8.9 or later, the first that tells the agent about the session. */
export const bindsSessions = (() => {
  const [, major, minor] = (openssh.ssh && /OpenSSH\D*_(\d+)\.(\d+)/.exec(spawnSync(openssh.ssh, ['-V'], { encoding: 'utf8' }).stderr)) || [];
  return Number(major) * 100 + Number(minor) >= 809;
})();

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
