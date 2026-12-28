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
  /** The open requests seen. */
  private told = new Set<string>();

  news(agents: readonly AgentSummary[]): VaultWaitNews {
    const waiting = agents.filter(waitsOnVault).sort((x, y) => x.vaultWait!.since - y.vaultWait!.since);
    const before = this.told;
    // Requests that are over are forgotten: their ids never come back.
    this.told = new Set(agents.flatMap((a) => a.vaultWait?.requestId ?? []));
    // One says it for all: the Vault has one state.
    if (!this.open && waiting.some((a) => a.vaultWait!.locked)) {
      if (this.lockTold) return { requests: [] };
      this.lockTold = true;
      return { locked: waiting, requests: [] };
    }
    return { requests: waiting.filter(({ vaultWait }) => vaultWait!.requestId !== undefined && !before.has(vaultWait!.requestId)) };
  }

  /** Once it was open, a locked Vault is a new notice. */
  changed(locked: boolean): void {
    this.open = !locked;
    if (this.open) this.lockTold = false;
  }
}

/** "Publish waits" or "3 agents wait", for a title and a sentence. Never what they asked for: the Vault keeps its names. */
export const whoWaits = (agents: ReadonlyArray<Pick<AgentSummary, 'title'>>): string => (agents.length === 1 ? `${agents[0]!.title} waits` : `${agents.length} agents wait`);
