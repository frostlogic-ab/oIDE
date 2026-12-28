import type { VaultHostKey, VaultLogTarget, VaultWait } from '@oide/protocol';
import { VAULT_ACCESS_LIMITS } from '@oide/protocol';
import { mayUseVault } from '@oide/agent-core';
import type { VaultAskOutcome, VaultBackend, VaultListing } from '@oide/mcp-server';
import type { VaultStore } from '@oide/store';
import { IpcError } from '../../ipc/router.js';
import type { VaultAccess, VaultAgent, VaultRequestEnd } from './access.js';
import type { VaultService } from './vault.js';

export interface VaultAsksOptions {
  store: Pick<VaultStore, 'listEntries'>;
  vault: Pick<VaultService, 'status'>;
  access: Pick<VaultAccess, 'ask' | 'onClosed'>;
  agent: (id: string) => VaultAgent | undefined;
  /** For an SSH key (`AgentSockets.prepare`): the server's keys when the entry has none. Throws when git and ssh could not use it. */
  prepareSsh?: (agent: string, entry: string, use: VaultLogTarget) => Promise<VaultHostKey[] | undefined>;
  /** The agent's oldest call that waits; undefined: none waits any more. */
  setWait: (agent: string, wait: VaultWait | undefined) => void;
  /** Each call that had to wait, once it is over (telemetry). */
  waited?: (agent: string, w: { outcome: VaultAskOutcome['outcome']; locked: boolean; ms: number }) => void;
  now?: () => number;
}

/** One call that waits: for the Vault to be unlocked, or for the answer to `requestId`. */
interface Wait {
  since: number;
  requestId?: string;
  settle?: (end: VaultRequestEnd | 'unlocked') => void;
}

/**
 * Main's side of `vault_list` and `vault_ask` (wiki vault.md › Asking). A call waits here until the person answers its
 * request in `VaultAccess`; while the Vault is locked it waits for the unlock first, since nothing can be looked up
 * before. A call that its CLI drops stops waiting, and the request stays open: a yes is then there for the next call.
 */
export class VaultAsks implements VaultBackend {
  private readonly now: () => number;
  /** By agent, oldest first. */
  private readonly waits = new Map<string, Set<Wait>>();

  constructor(private readonly o: VaultAsksOptions) {
    this.now = o.now ?? Date.now;
    o.access.onClosed((request, end) => {
      for (const w of this.all()) if (w.requestId === request) w.settle?.(end);
    });
  }

  available({ agentId }: { agentId: string }): boolean {
    const { state } = this.o.vault.status();
    const agent = this.o.agent(agentId);
    return (state === 'locked' || state === 'unlocked') && !!agent?.live && mayUseVault(agent.spec);
  }

  /** Without the entries that cannot be read. */
  list(): VaultListing {
    return this.locked() ? { locked: true } : { locked: false, entries: this.o.store.listEntries().entries };
  }

  /** `check`: throws when the entry cannot be used like that. It runs once the Vault is open, before a request is. */
  async ask({ agentId }: { agentId: string }, input: { entry: string; use: VaultLogTarget; reason: string; check?: (entry: string) => void }, signal?: AbortSignal): Promise<VaultAskOutcome> {
    if ((this.waits.get(agentId)?.size ?? 0) >= VAULT_ACCESS_LIMITS.openRequests) {
      throw new IpcError(`${VAULT_ACCESS_LIMITS.openRequests} of your calls wait for the person already. Wait for an answer to one of them.`, 'too_many');
    }
    const wait: Wait = { since: this.now() };
    const wasLocked = this.locked();
    let answer: VaultAskOutcome = { outcome: 'dropped' };
    try {
      while (this.locked()) if ((await this.next(agentId, wait, signal)) === 'dropped') return answer;
      const entry = this.entryId(input.entry);
      input.check?.(entry);
      const hostKeys = await this.o.prepareSsh?.(agentId, entry, input.use);
      // It may take seconds: the Vault may be locked again, or the call dropped.
      while (this.locked()) if ((await this.next(agentId, wait, signal)) === 'dropped') return answer;
      if (signal?.aborted) return answer;
      const asked = this.o.access.ask({ agent: agentId, entry, use: input.use, reason: input.reason }, hostKeys);
      const { name, kind, use } = asked;
      const newHost = hostKeys?.some((k) => !k.known) ? { newHost: { fingerprints: hostKeys.map((k) => k.fingerprint) } } : {};
      if (asked.state === 'allowed') return (answer = { outcome: 'allowed', how: asked.how, name, kind, use, ...newHost });
      wait.requestId = asked.request;
      const end = await this.next(agentId, wait, signal);
      if (end === 'dropped' || end === 'unlocked') return answer;
      return (answer = end === 'denied' || end === 'gone' ? { outcome: end, name } : { outcome: 'allowed', how: end, name, kind, use, ...newHost });
    } finally {
      if (this.waits.get(agentId)?.delete(wait)) {
        this.show(agentId);
        this.o.waited?.(agentId, { outcome: answer.outcome, locked: wasLocked, ms: this.now() - wait.since });
      }
    }
  }

  /** The Vault was made, unlocked or locked. */
  vaultChanged(): void {
    if (!this.locked()) for (const w of this.all()) if (w.requestId === undefined) w.settle?.('unlocked');
    for (const agent of this.waits.keys()) this.show(agent);
  }

  private locked(): boolean {
    return this.o.vault.status().state === 'locked';
  }

  private all(): Wait[] {
    return [...this.waits.values()].flatMap((s) => [...s]);
  }

  private next(agentId: string, wait: Wait, signal?: AbortSignal): Promise<VaultRequestEnd | 'unlocked' | 'dropped'> {
    if (signal?.aborted) return Promise.resolve('dropped');
    let waits = this.waits.get(agentId);
    if (!waits) this.waits.set(agentId, (waits = new Set()));
    waits.add(wait);
    return new Promise((resolve) => {
      wait.settle = resolve;
      signal?.addEventListener('abort', () => resolve('dropped'), { once: true });
      this.show(agentId);
    });
  }

  private show(agentId: string): void {
    const [first] = this.waits.get(agentId) ?? [];
    if (!first) this.waits.delete(agentId);
    this.o.setWait(agentId, first && { since: first.since, locked: this.locked(), ...(first.requestId ? { requestId: first.requestId } : {}) });
  }

  /** By id, or by name without regard to case. Names are the person's, so two entries can have the same one. */
  entryId(asked: string): string {
    const { entries } = this.o.store.listEntries();
    if (entries.some((e) => e.id === asked)) return asked;
    const named = entries.filter((e) => e.name.toLowerCase() === asked.toLowerCase());
    if (named.length === 1) return named[0]!.id;
    throw named.length
      ? new IpcError('Several entries have that name. Give the id from vault_list.', 'invalid_input')
      : new IpcError('The Vault has no such entry. Call vault_list to see what there is.', 'not_found');
  }
}
