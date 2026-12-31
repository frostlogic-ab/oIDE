import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowListEnv } from '@oide/agent-core';
import type { VaultSshBackend, VaultSshInput, VaultSshOutcome } from '@oide/mcp-server';
import type { VaultHostKey } from '@oide/protocol';
import { vaultEntrySummary, type VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../ipc/router.js';
import { refuseSignInFromAgent, type VaultAccess } from './access.js';
import type { VaultAsks } from './ask.js';
import { codeOf, notStarted, VaultChildren } from './children.js';
import { readHost } from './places.js';
import type { AgentSockets, MainSsh } from './ssh/agent-sockets.js';
import { opensshProgram } from './ssh/openssh.js';
import type { VaultService } from './vault.js';

export interface VaultSshRunsOptions {
  store: Pick<VaultStore, 'readEntry'>;
  vault: Pick<VaultService, 'status' | 'onLock'>;
  access: Pick<VaultAccess, 'sshAccess' | 'onEnd'>;
  asks: Pick<VaultAsks, 'ask' | 'available'>;
  sockets: Pick<AgentSockets, 'socketFor' | 'follow'>;
  /** The agents this is for: those without a shell. */
  isPlanner: (agent: string) => boolean;
  /** For the files each `ssh` reads: public keys only. Emptied at start. */
  dir: string;
  log: Pick<Logger, 'warn'>;
  env?: () => Record<string, string | undefined>;
  timeMs?: number;
}

/** Where it goes, checked. */
interface Target {
  user: string;
  name: string;
  port: string;
  /** As an entry names it: `name`, or `name:port`. */
  host: string;
}

/**
 * Main's side of `vault_ssh` (wiki vault-ssh.md › For a planning agent): runs `ssh` itself for an agent that has no shell.
 * The agent names the entry, the server and the command, and no option: some of those, such as `ProxyCommand`, run programs
 * on this computer. Whether it may log in is asked as for any other agent, and each login is signed, or not, by `AgentSockets`.
 */
export class VaultSshRuns implements VaultSshBackend {
  private readonly children: VaultChildren;
  private disposed = false;

  constructor(private readonly o: VaultSshRunsOptions) {
    // Left by a crash.
    this.remove(o.dir);
    this.children = new VaultChildren(o.timeMs);
    // Not counted here: `AgentSockets` counts each `ssh` that is logged in, and ends it too. This adds why, and ends one that is not in yet.
    o.access.onEnd((end) => (this.children.accessEnded(end), 0));
    o.vault.onLock(() => this.children.stop(() => true, 'locked'));
  }

  available({ agentId }: { agentId: string }): boolean {
    return this.o.isPlanner(agentId) && this.o.asks.available({ agentId });
  }

  async run(ctx: { agentId: string }, input: VaultSshInput, signal?: AbortSignal): Promise<VaultSshOutcome> {
    const agent = ctx.agentId;
    if (!this.o.isPlanner(agent)) throw new IpcError('vault_ssh is only for the planning agent of a board. Run ssh in your shell.', 'forbidden');
    // All of this before the person is asked.
    const { command, reason } = input;
    const to = readTarget(input);
    refuseSignInFromAgent({ use: { host: to.host }, reason }, [to.user, command]);
    // Its id once it is known: the person may rename it during the wait.
    let entry = input.entry;
    const check = (id: string) => {
      if (this.o.store.readEntry(id).kind !== 'ssh-key') throw refused('That entry is not an SSH key. Use vault_fetch for a web request, or vault_run for a command on this computer.');
      entry = id;
    };
    for (;;) {
      if (signal?.aborted || this.disposed) return { outcome: 'dropped' };
      // Uses nothing yet: a "once" is used up by the login.
      const answer = await this.o.asks.ask(ctx, { entry, use: { host: to.host }, reason, check }, signal);
      if (answer.outcome !== 'allowed') return answer;
      const socket = await this.o.sockets.socketFor(agent);
      if (signal?.aborted || this.disposed || this.o.vault.status().state === 'locked') continue;
      const found = this.o.access.sshAccess({ agent, entry, host: to.host });
      // Revoked or used up in the meantime: asks again.
      if (!found) continue;
      if (!found.hostKeys.length) throw refused('The Vault has no key of that server any more. Make the same call again.');
      return this.start({ agent, entry, reason, ...found }, to, command, socket, signal);
    }
  }

  /** Archived or removed. */
  agentGone(agent: string): void {
    this.children.stop((r) => r.agent === agent, 'archived');
  }

  dispose(): void {
    this.disposed = true;
    this.children.stop(() => true, 'quit');
    this.remove(this.o.dir);
  }

  private start(by: { agent: string; entry: string; reason: string; access: string; hostKeys: VaultHostKey[] }, to: Target, command: string, socket: string, signal?: AbortSignal): Promise<VaultSshOutcome> {
    const own: MainSsh = { entry: by.entry, host: to.host, reason: by.reason };
    const dir = join(this.o.dir, randomUUID());
    let child: ChildProcess;
    try {
      const ssh = opensshProgram('ssh');
      if (!ssh) throw Object.assign(new Error(), { code: 'ENOENT' });
      const { publicKey } = vaultEntrySummary(this.o.store.readEntry(by.entry));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, KNOWN), by.hostKeys.map((k) => `${to.port === '22' ? to.name : `[${to.name}]:${to.port}`} ${k.type} ${k.key}\n`).join(''), { mode: 0o600 });
      if (publicKey) writeFileSync(join(dir, `${KEY}.pub`), `${publicKey}\n`, { mode: 0o600 });
      child = spawn(ssh, sshArgs(to, command), {
        // The options name the files without a path, which `ssh` would read `%`, `$` and spaces in.
        cwd: dir,
        env: { ...allowListEnv(this.o.env?.() ?? process.env), SSH_AUTH_SOCK: socket },
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      this.remove(dir);
      throw refused(notStarted(e));
    }
    // In the step that started it, so before it can ask for a signature.
    const unfollow = child.pid === undefined ? undefined : this.o.sockets.follow(by.agent, child.pid, own);

    return new Promise((resolve) => {
      const of = {
        agent: by.agent,
        entry: by.entry,
        // The one its login used, which can be one given since.
        get access() {
          return own.access ?? by.access;
        },
      };
      this.children.follow(of, child, {
        signal,
        exited: () => {
          unfollow?.();
          this.remove(dir);
        },
        settled: ({ code, stopped, stdout, stderr }) =>
          resolve({
            outcome: 'ran',
            command: `${to.user}@${to.host}: ${/[\r\n]/.test(command) ? JSON.stringify(command) : command}`,
            signed: own.signed === true,
            ...(code !== undefined ? { code } : {}),
            ...(stopped ? { stopped } : {}),
            stdout,
            stderr,
          }),
      });
    });
  }

  private remove(path: string): void {
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (e) {
      this.o.log.warn('[vault] could not delete the files of an ssh', codeOf(e));
    }
  }
}

const refused = (message: string) => new IpcError(message, 'invalid_input');

const KNOWN = 'known_hosts';
const KEY = 'key';

/** Neither can begin with `-`, hold a space, or name more than one user or host. */
function readTarget({ user, host, port }: Pick<VaultSshInput, 'user' | 'host' | 'port'>): Target {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.+@-]*$/.test(user)) throw refused('Give the user name on the server alone, such as deploy: letters, digits and . _ + @ -, not beginning with a sign.');
  const read = /\s/.test(host) ? undefined : readHost(port === undefined ? host : `${host}:${port}`, 'ssh-key');
  if (read === undefined) throw refused('Give one full host name or IPv4 address, such as web.example.com, and its port in port if it is not 22. No options and no user name.');
  const [name = '', at = '22'] = read.split(':');
  return { user, name, port: at, host: read };
}

/**
 * Everything `ssh` gets. Without a config file (`-F none`) the rest has OpenSSH's defaults, which run no program here and
 * share no connection. The command is one argument, which `ssh` sends to the server as it is.
 */
export function sshArgs({ user, name, port }: Pick<Target, 'user' | 'name' | 'port'>, command: string): string[] {
  const options = [
    'BatchMode=yes',
    'PreferredAuthentications=publickey',
    // Only the key of this entry, from the agent: there is no private key file.
    'IdentitiesOnly=yes',
    `IdentityFile=${KEY}`,
    // Only the server's keys that the person allowed. None is added, also when the server offers more.
    'StrictHostKeyChecking=yes',
    `UserKnownHostsFile=${KNOWN}`,
    `GlobalKnownHostsFile=${KNOWN}`,
    'UpdateHostKeys=no',
    'VerifyHostKeyDNS=no',
    'ProxyCommand=none',
    'PermitLocalCommand=no',
    'ClearAllForwardings=yes',
    'ForwardAgent=no',
    'ForwardX11=no',
    'ControlMaster=no',
    'ControlPath=none',
    'ConnectTimeout=30',
  ];
  return ['-F', 'none', '-T', ...options.flatMap((o) => ['-o', o]), '-l', user, '-p', port, '--', name, command];
}
