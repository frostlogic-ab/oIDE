import type { AgentSpec, VaultAccessInfo, VaultEntrySummary, VaultLogResult, VaultUse, VaultWait } from '@oide/protocol';
import { VAULT_ACCESS_LIMITS } from '@oide/protocol';
import type { VaultAskOutcome, VaultBackend, VaultListing } from '@oide/mcp-server';
import type { VaultStore } from '@oide/store';
import { IpcError } from '../../ipc/router.js';
import type { VaultAccess, VaultAgent, VaultAheadResult, VaultRequestEnd } from './access.js';
import type { VaultService } from './vault.js';

export interface VaultAsksOptions {
  store: Pick<VaultStore, 'listEntries'>;
  vault: Pick<VaultService, 'status'>;
  access: Pick<VaultAccess, 'ask' | 'request' | 'onClosed'>;
  agent: (id: string) => VaultAgent | undefined;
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

/** One use that may go ahead now. `done` logs how it went. */
export interface VaultAllowed {
  entry: VaultEntrySummary;
  access: VaultAccessInfo;
  done: (result: VaultLogResult) => void;
}

type Yes = Exclude<VaultRequestEnd, 'denied' | 'gone'>;
type Step<T> = { state: 'allowed'; value: T } | { state: 'waiting'; request: string; name: string };
type Settled<T> = { outcome: 'allowed'; value: T } | Exclude<VaultAskOutcome, { outcome: 'allowed' }>;

/** The orchestrator, reviewers, a board's planning agent and its triage agent never use the Vault. */
export const mayUseVault = (spec: Pick<AgentSpec, 'kind' | 'reviewOf' | 'boardPlan' | 'boardTriage'>): boolean =>
  spec.kind !== 'orchestrator' && spec.reviewOf === undefined && !spec.boardPlan && !spec.boardTriage;

/**
 * Main's side of `vault_list` and `vault_ask` (wiki vault.md › Asking). A call waits here until the person answers its
 * request in `VaultAccess`; while the Vault is locked it waits for the unlock first, since nothing can be looked up
 * before. The ways to use an entry wait here too (`use`). A call that its CLI drops stops waiting, and the request stays open: a yes is then there for the next call.
 */
export class VaultAsks implements Omit<VaultBackend, 'fetch'> {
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
  async ask({ agentId }: { agentId: string }, input: { entry: string; use: VaultUse; reason: string; check?: (entry: string) => void }, signal?: AbortSignal): Promise<VaultAskOutcome> {
    let waited: VaultAheadResult | undefined;
    const r = await this.settled(agentId, signal, (yes) => {
      // Nothing is used here, so there is nothing to ask again for.
      if (waited && yes) return { state: 'allowed', value: { how: yes, name: waited.name, kind: waited.kind, use: waited.use } };
      const entry = this.entryId(input.entry);
      input.check?.(entry);
      waited = this.o.access.ask({ agent: agentId, entry, use: input.use, reason: input.reason });
      const { name, kind, use } = waited;
      return waited.state === 'allowed' ? { state: 'allowed', value: { how: waited.how, name, kind, use } } : { state: 'waiting', request: waited.request, name };
    });
    return r.outcome === 'allowed' ? { outcome: 'allowed', ...r.value } : r;
  }

  /**
   * As `ask`, for the use itself. `start` runs in the same step that uses the access, so a revoke cannot come between the
   * two; `check` may refuse the entry before the person is asked.
   */
  async use<T>(
    agentId: string,
    input: { entry: string; use: VaultUse; reason: string; check: (entry: VaultEntrySummary) => void },
    start: (allowed: VaultAllowed) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T | Exclude<VaultAskOutcome, { outcome: 'allowed' }>> {
    let id: string | undefined;
    const r = await this.settled(agentId, signal, () => {
      const entry = this.entry(id ?? input.entry);
      id = entry.id;
      input.check(entry);
      const asked = this.o.access.request({ agent: agentId, entry: id, use: input.use, reason: input.reason });
      if (asked.state === 'waiting') return { ...asked, name: entry.name };
      // In an object: a promise as such would be awaited before the wait is over.
      return { state: 'allowed', value: { under: start({ entry, access: asked.access, done: asked.done }) } };
    });
    return r.outcome === 'allowed' ? r.value.under : r;
  }

  /** Waits until `step` is allowed or there is a no. After a yes `step` runs again, with that answer. */
  private async settled<T>(agentId: string, signal: AbortSignal | undefined, step: (yes?: Yes) => Step<T>): Promise<Settled<T>> {
    if ((this.waits.get(agentId)?.size ?? 0) >= VAULT_ACCESS_LIMITS.openRequests) {
      throw new IpcError(`${VAULT_ACCESS_LIMITS.openRequests} of your calls wait for the person already. Wait for an answer to one of them.`, 'too_many');
    }
    const wait: Wait = { since: this.now() };
    const wasLocked = this.locked();
    let answer: Settled<T> = { outcome: 'dropped' };
    try {
      for (let yes: Yes | undefined; ; ) {
        while (this.locked()) if ((await this.next(agentId, wait, signal)) === 'dropped') return answer;
        const now = step(yes);
        if (now.state === 'allowed') return (answer = { outcome: 'allowed', value: now.value });
        wait.requestId = now.request;
        const end = await this.next(agentId, wait, signal);
        if (end === 'dropped' || end === 'unlocked') return answer;
        if (end === 'denied' || end === 'gone') return (answer = { outcome: end, name: now.name });
        yes = end;
        delete wait.requestId;
      }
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

  entryId(asked: string): string {
    return this.entry(asked).id;
  }

  /** By id, or by name without regard to case. Names are the person's, so two entries can have the same one. */
  private entry(asked: string): VaultEntrySummary {
    const { entries } = this.o.store.listEntries();
    const byId = entries.find((e) => e.id === asked);
    if (byId) return byId;
    const named = entries.filter((e) => e.name.toLowerCase() === asked.toLowerCase());
    if (named.length === 1) return named[0]!;
    throw named.length
      ? new IpcError('Several entries have that name. Give the id from vault_list.', 'invalid_input')
      : new IpcError('The Vault has no such entry. Call vault_list to see what there is.', 'not_found');
  }
}
