import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SshAgentRef } from '@oide/agent-core';
import { mayUseVaultSsh, type AgentSpec, type VaultEntrySummary, type VaultHostKey, type VaultUse } from '@oide/protocol';
import type { VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../../ipc/router.js';
import type { VaultAccess, VaultAccessEnd } from '../access.js';
import { readHost } from '../places.js';
import { startSshAgent, type SshAgent, type SshVerdict } from './agent.js';
import { findHostKeys } from './host-keys.js';
import { readSshPrivateKey, type SshKey } from './keys.js';
import { gitSshCommand, requireOpenSsh } from './openssh.js';
import { sameSsh, sshProcesses, type SshProcess, type SshProcesses } from './processes.js';
import type { SshPublicKey } from './public-key.js';

/** How a login that `ssh` asked for ended (telemetry). `no_process`: no `ssh` of this agent asked, so none could be ended later. */
export type SshLoginOutcome = 'signed' | 'failed' | 'host_key' | 'no_access' | 'no_process';

export interface AgentSocketsOptions {
  store: Pick<VaultStore, 'state' | 'readEntry'>;
  access: Pick<VaultAccess, 'sshKeys' | 'useSshKey' | 'saveHostKeys'>;
  /** There is a Vault, locked or not. */
  available: () => boolean;
  agent: (id: string) => { live: boolean; spec: Pick<AgentSpec, 'boardPlan'> } | undefined;
  /** Its spec does not tell, so `mayUseVaultSsh` cannot. */
  isRetrievalAgent?: (id: string) => boolean;
  /** The process of the agent's CLI. */
  pid: (agent: string) => number | undefined;
  /** An entry has new host keys: tells the windows. */
  changed: (entry: string) => void;
  login?: (agent: string, outcome: SshLoginOutcome) => void;
  log: Pick<Logger, 'warn'>;
  /** For tests. */
  hostKeys?: (host: string) => Promise<VaultHostKey[]>;
  processes?: SshProcesses;
  requireOpenSsh?: () => Promise<void>;
}

interface Login {
  entry: string;
  access: string;
  /** The `ssh` it was for: more than one when several were logging in at that moment. */
  ssh: SshProcess[];
}

/** An `ssh` that main runs for an agent (`vault_ssh`): one login, with one entry, at one host. */
export interface MainSsh {
  entry: string;
  host: string;
  /** Why the agent runs this one, for the log: others at the same host can have other reasons. */
  reason: string;
  /** Set at its login: the access that was used. */
  access?: string;
  signed?: boolean;
}

interface AgentSocket {
  started: Promise<SshAgent>;
  /** Set once it listens. */
  agent?: SshAgent;
  /** Entries whose key it has listed. */
  offered: Set<string>;
  logins: Login[];
  /** By process. */
  main: Map<number, MainSsh>;
}

/** A Unix socket's path has at most 103 bytes on macOS and 107 on Linux. */
const MAX_PATH = 103;

/**
 * One SSH agent for each oIDE agent (wiki vault-ssh.md › One for each agent), so `git` and `ssh` in it log in with the
 * keys it may use and with no others. The keys stay here. Who may use one, and at which server, is `VaultAccess`'s to say,
 * at every signature.
 */
export class AgentSockets {
  private readonly sockets = new Map<string, AgentSocket>();
  /** Keys as they were read, by entry; emptied at a lock. `publicKey` shows when one was replaced. */
  private readonly keys = new Map<string, { publicKey: string | undefined; key: SshKey }>();
  private readonly processes: SshProcesses;
  private readonly findHostKeys: (host: string) => Promise<VaultHostKey[]>;

  constructor(private readonly o: AgentSocketsOptions) {
    this.processes = o.processes ?? sshProcesses();
    this.findHostKeys = o.hostKeys ?? findHostKeys;
  }

  // ---------------------------------------------------------------- an agent's life

  /** At each start of the agent; it keeps its socket until `close`. Undefined for an agent that never logs in with a key of the Vault, and without one. */
  async open(spec: AgentSpec, agentId: string, cwd: string): Promise<SshAgentRef | undefined> {
    if (!this.o.available() || !mayUseVaultSsh(spec) || this.o.isRetrievalAgent?.(agentId) || !this.o.agent(agentId)?.live) return undefined;
    const path = await this.listening(agentId);
    const git = await gitSshCommand(cwd).catch(() => undefined);
    return { socket: path, ...(git ? { gitSshCommand: git } : {}) };
  }

  /**
   * The socket of an agent for which main runs `ssh`: a board's planning agent, which has no shell. Made at its first use,
   * and the path is for that `ssh` only, never for the agent's CLI.
   */
  async socketFor(agentId: string): Promise<string> {
    if (!this.o.available() || !this.o.agent(agentId)?.live) throw new IpcError('There is no such agent at work, or no Vault.', 'no_ssh_agent');
    return this.listening(agentId);
  }

  /** Main started this `ssh` for the agent: it may sign, though it is not below the agent's CLI. Until the returned function is called. */
  follow(agentId: string, pid: number, ssh: MainSsh): () => void {
    const main = this.sockets.get(agentId)?.main;
    main?.set(pid, ssh);
    return () => void main?.delete(pid);
  }

  private async listening(agentId: string): Promise<string> {
    let socket = this.sockets.get(agentId);
    if (!socket) this.sockets.set(agentId, (socket = this.start(agentId)));
    try {
      return (await socket.started).path;
    } catch (e) {
      if (this.sockets.get(agentId) === socket) this.sockets.delete(agentId);
      throw e;
    }
  }

  /** Archived or removed. */
  async close(agentId: string): Promise<void> {
    const socket = this.sockets.get(agentId);
    if (!socket) return;
    this.sockets.delete(agentId);
    this.endLogins([socket], () => true);
    await socket.started.then((a) => a.close()).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.sockets.keys()].map((id) => this.close(id)));
  }

  /** The Vault was locked: nothing is signed any more, and what is logged in ends. */
  locked(): void {
    this.keys.clear();
    const all = [...this.sockets.values()];
    this.endLogins(all, () => true);
    this.drop(all);
  }

  /** For `VaultAccess.onEnd`: how many `ssh` were ended. */
  accessEnded({ entry, access }: VaultAccessEnd): number {
    if (access === undefined) this.keys.delete(entry);
    const with_ = [...this.sockets.values()].filter((s) => s.offered.has(entry));
    this.drop(with_);
    return this.endLogins(with_, (l) => l.entry === entry && (access === undefined || l.access === access));
  }

  /** For `VaultAccess.countOpen`: each `ssh` that is logged in, as the access it used. */
  async openUses(): Promise<string[]> {
    const logins = [...this.sockets.values()].flatMap((s) => s.logins);
    if (!logins.length) return [];
    const running = await this.processes.list();
    return logins.flatMap((l) => running.filter((p) => l.ssh.some((s) => sameSsh(s, p))).map(() => l.access));
  }

  /** Its connections: one that is about to get a signature gets none. */
  private drop(sockets: AgentSocket[]): void {
    for (const s of sockets) s.agent?.closeConnections();
  }

  private endLogins(sockets: AgentSocket[], which: (l: Login) => boolean): number {
    const ended = sockets.flatMap((s) => s.logins.filter(which)).flatMap((l) => l.ssh);
    for (const s of sockets) s.logins = s.logins.filter((l) => !which(l));
    if (!ended.length) return 0;
    try {
      const running = this.processes.listNow().filter((p) => ended.some((e) => sameSsh(e, p)));
      return running.filter((p) => this.processes.kill(p.pid)).length;
    } catch (e) {
      this.o.log.warn('[vault] could not end the ssh of ended access', (e as { code?: unknown }).code ?? 'unknown');
      return 0;
    }
  }

  // ---------------------------------------------------------------- the agent's `ssh`

  private start(agentId: string): AgentSocket {
    // `<app-data>/agents/<id>/` can be too long, and so can a temp folder.
    const dir = process.platform !== 'win32' && Buffer.byteLength(join(tmpdir(), 'oide-ssh-XXXXXX', 'agent')) > MAX_PATH ? '/tmp' : tmpdir();
    const socket: AgentSocket = {
      offered: new Set(),
      logins: [],
      main: new Map(),
      started: startSshAgent({
        dir,
        keys: () => this.keysFor(agentId, socket).map((k) => k.key),
        maySign: (key, hostKey) => this.maySign(agentId, socket, key, hostKey),
        log: (message) => this.o.log.warn('[vault]', message),
      }),
    };
    void socket.started.then(
      (a) => (socket.agent = a),
      () => undefined,
    );
    return socket;
  }

  private keysFor(agentId: string, socket: AgentSocket): Array<{ entry: VaultEntrySummary; key: SshKey }> {
    if (this.sockets.get(agentId) !== socket) return [];
    return this.o.access.sshKeys(agentId).flatMap((entry) => {
      const key = this.keyOf(entry);
      if (!key) return [];
      socket.offered.add(entry.id);
      return [{ entry, key }];
    });
  }

  private keyOf({ id, publicKey }: VaultEntrySummary): SshKey | undefined {
    const read = this.keys.get(id);
    if (read && read.publicKey === publicKey) return read.key;
    try {
      const entry = this.o.store.readEntry(id);
      if (entry.kind !== 'ssh-key') return undefined;
      const key = readSshPrivateKey(entry.secret.privateKey);
      this.keys.set(id, { publicKey, key });
      return key;
    } catch (e) {
      this.o.log.warn('[vault] could not read an SSH key', (e as { code?: unknown }).code ?? 'unknown');
      return undefined;
    }
  }

  private async maySign(agentId: string, socket: AgentSocket, key: SshKey, hostKey: SshPublicKey): Promise<SshVerdict> {
    const refuse = (outcome: SshLoginOutcome): false => {
      this.o.login?.(agentId, outcome);
      return false;
    };
    const running = await this.processes.list();
    const root = this.o.pid(agentId);
    const path = socket.agent?.path;
    const mine = running.filter((p) => p.socket === path || socket.main.has(p.pid) || (root !== undefined && p.parents.includes(root)));
    const ssh = path === undefined ? [] : await this.processes.askingAt(path, mine);
    if (!ssh.length) return refuse('no_process');

    // No wait from here on: a revoke, a lock or the end of the agent comes before all of this or after it.
    let refused: 'host_key' | 'no_access' = 'no_access';
    // The same key can be in several entries, each for its own hosts.
    const entries = this.keysFor(agentId, socket).filter((k) => k.key.blob.equals(key.blob)).map((k) => k.entry.id);
    const main = ssh.flatMap((p) => socket.main.get(p.pid) ?? []);
    // Main's own `ssh` is for one entry at one host, and logs in once.
    const tries: Array<{ entry: string; main?: MainSsh }> =
      main.length === ssh.length ? main.filter((m) => m.access === undefined && entries.includes(m.entry)).map((m) => ({ entry: m.entry, main: m })) : entries.map((entry) => ({ entry }));
    for (const { entry, main: own } of tries) {
      const use = this.o.access.useSshKey({ agent: agentId, entry, hostKey: hostKey.blob.toString('base64'), ...(own ? { only: own.host, reason: own.reason } : {}) });
      if ('refused' in use) {
        if (use.refused === 'host_key') refused = 'host_key';
        continue;
      }
      const open = socket.logins.filter((l) => l.ssh.some((s) => running.some((p) => sameSsh(s, p))));
      socket.logins = [...open, { entry, access: use.access.id, ssh }];
      if (own) own.access = use.access.id;
      return (signed) => {
        if (own) own.signed = signed;
        use.done(signed ? { ok: true, signed } : { ok: false });
        this.o.login?.(agentId, signed ? 'signed' : 'failed');
      };
    }
    return refuse(refused);
  }

  // ---------------------------------------------------------------- host keys

  /**
   * For `vault_ask`, before the person is asked: the keys of a server the entry has none of, to show with the request.
   * Throws, with what to do, when `git` and `ssh` of this agent could not use the key whatever the person says.
   */
  async prepare(agentId: string, entryId: string, use: VaultUse): Promise<VaultHostKey[] | undefined> {
    const entry = this.o.store.readEntry(entryId);
    const host = entry.kind === 'ssh-key' && 'host' in use ? readHost(use.host, entry.kind) : undefined;
    if (entry.kind !== 'ssh-key' || host === undefined) return undefined; // `VaultAccess.ask` says what is wrong
    await (this.o.requireOpenSsh ?? requireOpenSsh)();
    // For a board's planning agent main runs `ssh` itself, and makes the socket then.
    if (!this.sockets.has(agentId) && !this.o.agent(agentId)?.spec.boardPlan) {
      throw new IpcError("git and ssh cannot reach the Vault's keys from here: you were started before there was a Vault. Ask the user to stop and resume you, and say what is blocked.", 'no_ssh_agent');
    }
    if (entry.hostKeys.some((k) => k.host === host)) return undefined;
    const keys = await this.findHostKeys(host);
    if (!keys.length) {
      throw new IpcError(`oIDE could not read the SSH host key of ${host}, so it cannot check that a login goes there. Check the name. If only the user can reach it, ask them to add its key to their known_hosts file.`, 'no_host_key');
    }
    return keys;
  }

  /** After an entry was saved: the keys of its hosts that have none yet. One that cannot be read now is read when an agent asks. */
  async learn({ id, kind, hosts, hostKeys = [] }: VaultEntrySummary): Promise<void> {
    if (kind !== 'ssh-key') return;
    for (const host of hosts.filter((h) => !hostKeys.some((k) => k.host === h))) {
      try {
        const found = await this.findHostKeys(host);
        // Locked, or removed, in the meantime.
        if (!found.length || this.o.store.state() !== 'open') continue;
        this.o.access.saveHostKeys(id, found);
        this.o.changed(id);
      } catch (e) {
        this.o.log.warn('[vault] could not save a host key', (e as { code?: unknown }).code ?? 'unknown');
      }
    }
  }
}
