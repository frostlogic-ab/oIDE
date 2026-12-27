/**
 * The orchestrator panel's thread (wiki orchestrator.md › The top bar button): one continuous history over every
 * orchestrator agent this computer has had, whatever happened to the CLI session behind it.
 *
 * - Older events come in pages from main (`orchestrator.thread`), new ones live from the agents store. The thread keeps
 *   its own copy, joined by agent and `seq`: the store drops an archived agent and caps each agent's events.
 * - Opening loads until `OPENING_LINES` lines show, and scrolling up until there is at least one more line, so a stretch
 *   of hidden notices never looks like the start.
 * - When web mode's event stream comes back after a drop, the events missed meanwhile are read from main (`catchUp`).
 * - Closing the panel lets it all go; the next opening starts at the newest page again.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AgentEvent } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { onWebResumed } from '../../lib/web/bridge';
import { useAgents } from '../../stores/agents';
import { orchestratorAgentId, useOrchestrator } from '../../stores/orchestrator';
import { newTranscript, readInto, type Transcript, type TranscriptLine } from './transcript';

/** Events per page. */
export const THREAD_PAGE = 300;
/** Lines the panel shows on opening, when the thread has them. */
export const OPENING_LINES = 30;

export interface ThreadView {
  lines: TranscriptLine[];
  /** A page is on its way. */
  loading: boolean;
  /** Older events are left. */
  more: boolean;
  /** The last page could not be read. */
  failed: boolean;
}

/** An event and its time in the thread: never before its agent's previous event, even when the clock went back. */
interface Placed {
  e: AgentEvent;
  at: number;
}

function byPlace(a: Placed, b: Placed): number {
  if (a.at !== b.at) return a.at - b.at;
  if (a.e.agentId !== b.e.agentId) return a.e.agentId < b.e.agentId ? -1 : 1;
  return a.e.seq - b.e.seq;
}

export class OrchestratorThread {
  private view: ThreadView = { lines: [], loading: true, more: true, failed: false };
  private readonly listeners = new Set<() => void>();
  private readonly byAgent = new Map<string, Map<number, AgentEvent>>();
  /** The newest event of each agent, and of the whole thread. */
  private readonly newestOf = new Map<string, Placed>();
  private newest: Placed | undefined;
  private transcript: Transcript = newTranscript();
  private before: string | undefined;
  /** Counts connections: a page asked for before a disconnect is dropped. */
  private connection = 0;
  private filling = false;
  /** The newest event of each agent before the oldest gap not read yet. */
  private gapAfter: Map<string, number> | undefined;

  constructor() {
    this.takeLive();
  }

  readonly subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  readonly snapshot = (): ThreadView => this.view;

  /** Follow the live events and load the newest pages. Returns the disconnect. */
  connect(): () => void {
    const offs = [useAgents.subscribe(() => this.takeLive()), useOrchestrator.subscribe(() => this.takeLive()), onWebResumed(() => void this.catchUp())];
    this.takeLive();
    void this.fill(OPENING_LINES);
    return () => {
      offs.forEach((off) => off());
      this.connection++;
      this.filling = false;
    };
  }

  /** Load older events until there is at least one more line, or nothing is left. */
  older(): Promise<void> {
    return this.fill(this.view.lines.length + 1);
  }

  /** Read what the live events left out while the event stream was down: the newest pages, back to what it had then. */
  async catchUp(): Promise<void> {
    // Nothing loaded yet: the first page is on its way, or failed with the connection.
    if (!this.byAgent.size && this.view.more) return this.fill(OPENING_LINES);
    // Live events go on meanwhile, so what it has now is remembered, also for the next try when this one fails.
    const known = (this.gapAfter ??= new Map([...this.newestOf].map(([id, p]) => [id, p.e.seq])));
    const connection = this.connection;
    let before: string | undefined;
    try {
      do {
        const page = await oide.invoke('orchestrator.thread', { ...(before === undefined ? {} : { before }), limit: THREAD_PAGE });
        if (connection !== this.connection) return;
        this.add(page.events);
        before = page.events.some((e) => e.seq <= (known.get(e.agentId) ?? -1)) ? undefined : page.next;
      } while (before !== undefined);
      if (this.gapAfter === known) this.gapAfter = undefined;
    } catch (err) {
      console.warn('[oide] orchestrator.thread failed after a reconnect', err);
    }
  }

  private async fill(lines: number): Promise<void> {
    if (this.filling || !this.view.more) return;
    this.filling = true;
    const connection = this.connection;
    this.show({ loading: true, failed: false });
    try {
      do {
        const page = await oide.invoke('orchestrator.thread', { ...(this.before === undefined ? {} : { before: this.before }), limit: THREAD_PAGE });
        if (connection !== this.connection) return;
        this.before = page.next;
        this.add(page.events);
        if (page.next === undefined) this.show({ more: false });
      } while (this.view.more && this.view.lines.length < lines);
      this.show({ loading: false });
    } catch (err) {
      if (connection !== this.connection) return;
      console.warn('[oide] orchestrator.thread failed', err);
      this.show({ loading: false, failed: true });
    }
    this.filling = false;
  }

  /** The orchestrator agents' events the store has and the thread does not: the new ones at the end of each list. */
  private takeLive(): void {
    const { byId, order, events } = useAgents.getState();
    const ids = new Set(order.filter((id) => byId[id]?.kind === 'orchestrator'));
    const current = orchestratorAgentId(useOrchestrator.getState().status, byId, order);
    if (current) ids.add(current);
    for (const id of ids) {
      const live = events[id] ?? [];
      const held = this.byAgent.get(id);
      let from = live.length;
      while (from > 0 && !held?.has(live[from - 1]!.seq)) from--;
      if (from < live.length) this.add(live.slice(from));
    }
  }

  /** Join events with the thread, none twice. */
  private add(events: readonly AgentEvent[]): void {
    const fresh = events.filter((e) => {
      const held = this.byAgent.get(e.agentId) ?? new Map<number, AgentEvent>();
      if (held.has(e.seq)) return false;
      this.byAgent.set(e.agentId, held.set(e.seq, e));
      return true;
    });
    if (!fresh.length) return;
    // Live events follow the thread's end: read on from there. Anything else (an older page) is read again in order,
    // so a title seen in it also names the lines after it.
    if (!fresh.every((e) => this.append(e))) this.rebuild();
    this.show({ lines: this.transcript.lines.slice() });
  }

  private append(e: AgentEvent): boolean {
    const own = this.newestOf.get(e.agentId);
    const placed = { e, at: Math.max(e.ts, own?.at ?? 0) };
    if ((own && e.seq < own.e.seq) || (this.newest && byPlace(placed, this.newest) < 0)) return false;
    this.newestOf.set(e.agentId, placed);
    this.newest = placed;
    readInto(this.transcript, [e]);
    return true;
  }

  private rebuild(): void {
    const all: Placed[] = [];
    for (const [agentId, held] of this.byAgent) {
      let at = 0;
      for (const e of [...held.values()].sort((a, b) => a.seq - b.seq)) {
        at = Math.max(at, e.ts);
        const placed = { e, at };
        all.push(placed);
        this.newestOf.set(agentId, placed);
      }
    }
    all.sort(byPlace);
    this.newest = all.at(-1);
    this.transcript = newTranscript();
    readInto(this.transcript, all.map((p) => p.e));
  }

  private show(patch: Partial<ThreadView>): void {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((cb) => cb());
  }
}

/** The panel's thread while it is mounted, and how to load older events. */
export function useOrchestratorThread(): ThreadView & { older(): Promise<void> } {
  const [thread] = useState(() => new OrchestratorThread());
  useEffect(() => thread.connect(), [thread]);
  const view = useSyncExternalStore(thread.subscribe, thread.snapshot);
  return { ...view, older: () => thread.older() };
}
