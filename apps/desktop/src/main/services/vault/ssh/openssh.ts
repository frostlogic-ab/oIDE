import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findOnPath } from '@oide/agent-core';
import { Git } from '@oide/git';
import { IpcError } from '../../../ipc/router.js';

/** The installed OpenSSH programs (wiki vault-ssh.md › What it needs). */

/** The first client that tells the agent which server a session goes to. */
const NEEDED = '8.9';

/** On Windows its own OpenSSH: the one inside Git for Windows cannot open a named pipe. */
export function opensshProgram(name: 'ssh' | 'ssh-keyscan'): string | undefined {
  if (process.platform !== 'win32') return findOnPath(name);
  const file = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', `${name}.exe`);
  return existsSync(file) ? file : undefined;
}

/** What a program printed; one that fails or is not there printed nothing. */
export function output(file: string | undefined, args: string[]): Promise<{ stdout: string; stderr: string }> {
  if (!file) return Promise.resolve({ stdout: '', stderr: '' });
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 15_000, windowsHide: true, encoding: 'utf8' }, (_error, stdout, stderr) => resolve({ stdout, stderr }));
  });
}

/** Why the text of `ssh -V` is not a client the Vault's keys work with; undefined when it is one. */
export function whyNotSsh(version: string): string | undefined {
  const [, major, minor] = /OpenSSH\D*_(\d+)\.(\d+)/.exec(version) ?? [];
  if (major === undefined) return `The Vault's SSH keys need OpenSSH ${NEEDED} or later, and oIDE found no OpenSSH on this computer.`;
  if (Number(major) * 100 + Number(minor) >= 809) return undefined;
  return `The Vault's SSH keys need OpenSSH ${NEEDED} or later: older ones do not say which server a login goes to. This computer has ${major}.${minor}.`;
}

/** Throws, with the version that is needed, when the installed `ssh` cannot bind a session. */
export async function requireOpenSsh(): Promise<void> {
  const why = whyNotSsh((await output(opensshProgram('ssh'), ['-V'])).stderr);
  if (why) throw new IpcError(`${why} Say what is blocked; the user has to update it.`, 'old_openssh');
}

/**
 * The value for `GIT_SSH_COMMAND` in this folder: `ssh`, without connections that outlive the command or are shared.
 * Undefined when git's config names an SSH command there, which the variable would replace.
 */
export async function gitSshCommand(cwd: string): Promise<string | undefined> {
  // Reading one value runs nothing of the repository; as "untrusted" the wrapper would hide the value.
  const own = await new Git({ cwd, trust: 'trusted' }).run(['config', '--get', 'core.sshCommand'], { okExitCodes: [0, 1] });
  if (own.stdout.trim()) return undefined;
  const program = process.platform === 'win32' ? opensshProgram('ssh') : 'ssh';
  if (!program) return undefined;
  return `${program === 'ssh' ? program : `"${program.replaceAll('\\', '/')}"`} -o ControlMaster=no -o ControlPath=none`;
}
