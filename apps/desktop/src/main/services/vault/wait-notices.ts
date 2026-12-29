import type { AgentSummary } from '@oide/protocol';
import { waitsOnVault } from '@oide/protocol';

/** What there is to tell the person now. */
export interface VaultWaitNews {
  /** The Vault is locked and these agents wait for it, the longest wait first: told once until it is unlocked. */
  locked?: AgentSummary[];
  /** Agents with a request nobody was told about. */
  requests: AgentSummary[];
}

/**
 * Which waits for the Vault the person has not been told about yet (wiki vault.md › Telling the person). One unlock frees
 * every agent, so a locked Vault is one notice however many wait; each request is its own, since each needs an answer. It
 * looks at all agents together: which of them changed says nothing about what is new.
 */
export class VaultWaitNotices {
  private lockTold = false;
  /** While it opens, the agents hear of it one after another: a summary that still says locked is old. */
  private open = false;
  /** The requests seen. A summary names only one of its agent's requests: one that none names any more can come back. */
  private readonly told = new Set<string>();

  /** `isOpen`: nobody has answered this request yet (`VaultAccess.isOpen`). Asked only while the Vault is open: after a restart it knows the requests only then. */
  constructor(private readonly isOpen: (request: string) => boolean) {}

  news(agents: readonly AgentSummary[]): VaultWaitNews {
    const waiting = agents.filter(waitsOnVault).sort((x, y) => x.vaultWait!.since - y.vaultWait!.since);
    const named = new Set(agents.flatMap((a) => a.vaultWait?.requestId ?? []));
    // Requests that are over are forgotten, once no summary names them: one can be a moment behind.
    if (this.open) for (const id of this.told) if (!named.has(id) && !this.isOpen(id)) this.told.delete(id);
    const fresh = new Set([...named].filter((id) => !this.told.has(id)));
    for (const id of fresh) this.told.add(id);
    // One says it for all: the Vault has one state.
    if (!this.open && waiting.some((a) => a.vaultWait!.locked)) {
      if (this.lockTold) return { requests: [] };
      this.lockTold = true;
      return { locked: waiting, requests: [] };
    }
    return { requests: waiting.filter(({ vaultWait }) => vaultWait!.requestId !== undefined && fresh.has(vaultWait!.requestId)) };
  }

  /** Once it was open, a locked Vault is a new notice. */
  changed(locked: boolean): void {
    this.open = !locked;
    if (this.open) this.lockTold = false;
  }
}

/** "Publish waits" or "3 agents wait", for a title and a sentence. Never what they asked for: the Vault keeps its names. */
export const whoWaits = (agents: ReadonlyArray<Pick<AgentSummary, 'title'>>): string => (agents.length === 1 ? `${agents[0]!.title} waits` : `${agents.length} agents wait`);
