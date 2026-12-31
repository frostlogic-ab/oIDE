import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { NEEDS_YOU, isArtifactConversation, isOverBudget, needsPerson, restsOnVault, waitsAfterAutoBlock, type AgentEvent, type AgentSummary, type Scope } from '@oide/protocol';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';

/**
 * Agent state, fed by main:
 * - `agents.summary` (one AgentSummary per change) → `byId`
 * - `agents.batch` (normalized AgentEvents, one batch per ~16 ms) → `events[agentId]`, a live tail
 *   capped at MAX_EVENTS_PER_AGENT. Full history comes from `agents.events` (paged) in Focus.
 * - `agents.removed` → delete; `agents.archived` → off the Wall (stores/archive.ts lists it)
 * - Artifact agents live here too, but only their artifact's Agent panel shows them (`onWall`).
 *
 * `load()` (boot, and every reload of the window) retries with backoff and keeps `loadError` set
 * while it fails, so the Wall shows the problem instead of a silent "No agents yet".
 */
export const MAX_EVENTS_PER_AGENT = 2000;
/**
 * Hard cap per agent once history pages are loaded (Focus scroll-back). Older events stay in
 * the database and are paged in again with `agents.events` when needed; `releaseHistory` drops
 * back to the live tail when Focus closes, so long transcripts never pile up in memory.
 */
export const MAX_RETAINED_EVENTS = 10_000;

/** Shown on the tile and in Focus when a prompt was still waiting for an answer as oIDE quit (it was denied then). */
export const INTERRUPTED_PERMISSION_NOTE = 'oIDE closed while waiting for your answer; send a message to continue.';

/** Waits between `agents.list` attempts; after the last one `load()` gives up until Retry. */
export const LOAD_RETRY_DELAYS_MS = [250, 1000, 2000, 4000, 8000];

export interface AgentCounts {
  total: number;
  running: number;
  needsYou: number;
  review: number;
  subagentsActive: number;
}

interface AgentsState {
  byId: Record<string, AgentSummary>;
  /** Display order (creation order). */
  order: string[];
  events: Record<string, AgentEvent[]>;
  /** Per-agent cap while history is loaded (default MAX_EVENTS_PER_AGENT). */
  limits: Record<string, number>;
  loaded: boolean;
  /** Why the last `agents.list` failed (shown on the Wall); null once it succeeds. */
  loadError: string | null;
  /** A load (with its retries) is in flight. */
  loading: boolean;
  /** Load from main, retrying with backoff. `delays` is a test seam. */
  load(opts?: { delays?: readonly number[] }): Promise<void>;
  applySummary(summary: AgentSummary): void;
  applyBatch(events: AgentEvent[]): void;
  remove(agentId: string): void;
  /** Prepend older events fetched with `agents.events` (Focus transcript paging). */
  prependHistory(agentId: string, events: AgentEvent[]): void;
  /** Drop paged-in history, keeping the live tail (Focus unmount). */
  releaseHistory(agentId: string): void;
}

function sortOrder(byId: Record<string, AgentSummary>): string[] {
  return Object.values(byId)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((a) => a.id);
}

/** Bumped by each load(); an older load that finishes late is dropped. */
let loadGeneration = 0;
/** Ids removed or archived while a load was in flight: its (older) list must not bring them back. */
const goneDuringLoad = new Set<string>();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const useAgents = create<AgentsState>()((set, get) => ({
  byId: {},
  order: [],
  events: {},
  limits: {},
  loaded: false,
  loadError: null,
  loading: false,
  load: async (opts) => {
    const gen = ++loadGeneration;
    goneDuringLoad.clear();
    const delays = opts?.delays ?? LOAD_RETRY_DELAYS_MS;
    set({ loading: true });
    for (let attempt = 0; ; attempt++) {
      try {
        const list = await invokeOr('agents.list', undefined, []);
        if (gen !== loadGeneration) return;
        // Summaries that arrived while the list was in flight are newer than it: keep them.
        const live = get().byId;
        const byId: Record<string, AgentSummary> = {};
        for (const a of list) if (!a.archived && !goneDuringLoad.has(a.id)) byId[a.id] = a;
        for (const [id, a] of Object.entries(live)) if (!byId[id] || a.updatedAt > byId[id]!.updatedAt) byId[id] = a;
        set({ byId, order: sortOrder(byId), loaded: true, loadError: null, loading: false });
        return;
      } catch (err) {
        if (gen !== loadGeneration) return;
        const message = ipcErrorMessage(err);
        console.warn(`[oide] agents.list failed (attempt ${attempt + 1})`, err);
        const delay = delays[attempt];
        if (delay === undefined) {
          set({ loadError: message, loading: false });
          return;
        }
        set({ loadError: message });
        await wait(delay);
        if (gen !== loadGeneration) return;
      }
    }
  },
  applySummary: (summary) => {
    // Archived agents are not Wall agents (stores/archive.ts); a stray one must not add a tile.
    if (summary.archived) {
      if (get().byId[summary.id]) get().remove(summary.id);
      return;
    }
    const prev = get().byId;
    const isNew = !prev[summary.id];
    const byId = { ...prev, [summary.id]: summary };
    set(isNew ? { byId, order: sortOrder(byId) } : { byId });
  },
  applyBatch: (incoming) => {
    if (!incoming.length) return;
    const added = new Map<string, AgentEvent[]>();
    for (const ev of incoming) {
      if (ev.type === 'partial') continue; // streaming deltas are for live typing UIs, not the log
      const list = added.get(ev.agentId);
      if (list) list.push(ev);
      else added.set(ev.agentId, [ev]);
    }
    // A batch of only streaming deltas changes nothing: no new state, so no subscriber runs.
    if (!added.size) return;
    const { limits, events: current } = get();
    const events = { ...current };
    for (const [id, list] of added) {
      // One copy per agent: append, then keep the newest `cap` events.
      const cap = limits[id] ?? MAX_EVENTS_PER_AGENT;
      const next = (current[id] ?? []).concat(list);
      events[id] = next.length > cap ? next.slice(next.length - cap) : next;
    }
    set({ events });
  },
  remove: (agentId) => {
    if (get().loading) goneDuringLoad.add(agentId);
    const byId = { ...get().byId };
    delete byId[agentId];
    const events = { ...get().events };
    delete events[agentId];
    const limits = { ...get().limits };
    delete limits[agentId];
    set({ byId, order: sortOrder(byId), events, limits });
  },
  prependHistory: (agentId, older) => {
    const current = get().events[agentId] ?? [];
    const firstSeq = current[0]?.seq ?? Number.POSITIVE_INFINITY;
    let merged = [...older.filter((e) => e.seq < firstSeq), ...current];
    if (merged.length > MAX_RETAINED_EVENTS) merged = merged.slice(merged.length - MAX_RETAINED_EVENTS);
    // While history is loaded, live events no longer push it out; only the hard cap applies.
    set({ events: { ...get().events, [agentId]: merged }, limits: { ...get().limits, [agentId]: MAX_RETAINED_EVENTS } });
  },
  releaseHistory: (agentId) => {
    const limits = { ...get().limits };
    if (!(agentId in limits)) return;
    delete limits[agentId];
    const arr = get().events[agentId];
    const events = arr && arr.length > MAX_EVENTS_PER_AGENT ? { ...get().events, [agentId]: arr.slice(arr.length - MAX_EVENTS_PER_AGENT) } : get().events;
    set({ events, limits });
  },
}));

// ---------- pure selectors ----------

/**
 * An artifact agent (`artifactId` set: the open view's Agent panel, "Edit …", a board's "Plan: …")
 * belongs to its artifact, not the Wall (ADR 0017, amendment 2026-12-07). The Wall, its counts and
 * filters, J / K / N and Focus's agent list are work that lands in a repository. Agents an artifact
 * agent starts (`agents_start`) work in their own worktrees, carry no `artifactId` and stay on the Wall.
 * A video export session (`purpose: 'video-export'`, ADR 0052) is the exception: it carries its design's
 * `artifactId` but is a Wall session, replied to for every new take until the user archives it.
 * The orchestrator (`kind: 'orchestrator'`, ADR 0059) is never on the Wall: it lives in its own panel.
 */
export function onWall(a: Pick<AgentSummary, 'artifactId' | 'purpose'> & { kind?: AgentSummary['kind'] }): boolean {
  return a.kind !== 'orchestrator' && !isArtifactConversation(a);
}

/** The artifact whose Agent panel shows this agent, or undefined for a Wall agent (`onWall`). */
export function conversationArtifact(a: Pick<AgentSummary, 'artifactId' | 'purpose'> | undefined): string | undefined {
  return a && isArtifactConversation(a) ? a.artifactId : undefined;
}

/**
 * The Wall's agents in a scope, in display order (artifact agents left out, see `onWall`). The
 * Command bar passes `artifactAgents: true`: it still finds them, and opens their artifact.
 */
export function agentsInScope(byId: Record<string, AgentSummary>, order: string[], scope: Scope, opts: { artifactAgents?: boolean } = {}): AgentSummary[] {
  const out: AgentSummary[] = [];
  for (const id of order) {
    const a = byId[id];
    if (a && (scope === 'all' || a.projectId === scope) && (opts.artifactAgents || onWall(a))) out.push(a);
  }
  return out;
}

/** What an artifact's agent is doing, for the mark on the Artifacts list and the rail. */
export type ArtifactAgentMark = 'needs-you' | 'working';

/**
 * Waits for a permission or an answer, or its turn ended on an action Auto mode blocked (`waitsAfterAutoBlock`,
 * cleared when the person writes) or without the Vault's answer (`restsOnVault`): the Artifacts rail item and list
 * mark it "Agent needs you".
 */
export function artifactAgentWaits(a: Pick<AgentSummary, 'artifactId' | 'purpose' | 'archived' | 'status' | 'autoBlocked' | 'vaultWait' | 'budget'>): boolean {
  return isArtifactConversation(a) && !a.archived && (a.status === 'needs-permission' || a.status === 'has-question' || waitsAfterAutoBlock(a) || restsOnVault(a));
}

/**
 * The mark for each artifact whose live agent works or needs you (needs you wins when an artifact
 * has several agents). Artifacts with an idle agent, or none, are not in the map.
 */
export function artifactAgentMarks(agents: Iterable<AgentSummary>): Map<string, ArtifactAgentMark> {
  const out = new Map<string, ArtifactAgentMark>();
  for (const a of agents) {
    if (!a.artifactId || !isArtifactConversation(a) || a.archived) continue;
    if (artifactAgentWaits(a)) out.set(a.artifactId, 'needs-you');
    else if ((a.status === 'queued' || a.status === 'starting' || a.status === 'running') && !out.has(a.artifactId)) out.set(a.artifactId, 'working');
  }
  return out;
}

/** How many artifact agents wait for a permission or an answer (the Artifacts rail item's count). */
export function useArtifactAgentsWaiting(): number {
  return useAgents((s) => {
    let n = 0;
    for (const id of s.order) {
      const a = s.byId[id];
      if (a && artifactAgentWaits(a)) n++;
    }
    return n;
  });
}

/** The agent's turn ended and nothing waits on the user: where the verification gate (ADR 0036) works. */
const settled = (a: Pick<AgentSummary, 'status'>): boolean => a.status === 'ready-for-review' || a.status === 'done';

/**
 * Its check run waits because the project's checks list changed and is not accepted on this computer: it
 * starts on its own once a person accepts the list, so it needs you.
 */
export function waitsForChecksAccept(a: Pick<AgentSummary, 'status' | 'checksRun'>): boolean {
  return a.checksRun?.state === 'queued' && a.checksRun.waiting === 'accept' && settled(a);
}

/**
 * The verification gate runs a step on the submitted work (checks or the reviewer): the tile says
 * Verifying and the agent counts under Running, not under Review.
 */
export function isVerifying(a: Pick<AgentSummary, 'status' | 'verification'>): boolean {
  const s = a.verification?.state;
  return (s === 'checking' || s === 'reviewing') && settled(a);
}

/**
 * The verification gate handed the work over (bound reached, a step gave no answer, or the project's
 * declared checks did not run): it needs you.
 */
export function isGateFailed(a: Pick<AgentSummary, 'status' | 'verification'>): boolean {
  const s = a.verification?.state;
  return (s === 'failed' || s === 'checks-missing') && settled(a);
}

/**
 * Work ready for review that touches paths that always need a person (ADR 0035), the gate not verifying
 * it: while the gate still checks or reviews, nothing waits on the person yet (the tile says Verifying).
 * A failed gate (also after a fix turn that ended without a submit) does not hide it: "Gate failed" and
 * "Needs a person" show together.
 */
export function needsAPerson(a: AgentSummary): boolean {
  return (a.status === 'ready-for-review' || isGateFailed(a)) && needsPerson(a) && !isVerifying(a);
}

/**
 * Waits on the user: the statuses in `NEEDS_YOU`, a failed verification gate (ADR 0036), work ready
 * for review that touches paths that always need a person (ADR 0035): it can never be merged without
 * someone reading it, unattended work paused over its budget per card (ADR 0039), and a turn Auto mode stopped
 * (`waitsAfterAutoBlock`: it ended on an action Auto mode blocked, until the person writes), and one that ended its turn
 * while the Vault still owes it an answer (`restsOnVault`). Needs you, Running and Review never overlap: an agent counts under one of them at
 * most (or none, e.g. paused or stopped).
 */
export function isNeedsYou(a: AgentSummary): boolean {
  return workNeedsYou(a) || vaultNeedsYou(a);
}

/** `isNeedsYou` without the Vault: an open request says nothing about work that was submitted, so it never keeps it from merging. */
export function workNeedsYou(a: AgentSummary): boolean {
  return NEEDS_YOU.has(a.status) || isGateFailed(a) || waitsForChecksAccept(a) || needsAPerson(a) || isOverBudget(a) || waitsAfterAutoBlock(a);
}

const vaultNeedsYou = (a: AgentSummary): boolean => restsOnVault(a) && !isVerifying(a);

export function isRunning(a: AgentSummary): boolean {
  return a.status === 'running' || a.status === 'starting' || (isVerifying(a) && !waitsForChecksAccept(a));
}

/** Ready for the user's review: submitted, and the verification gate (if any) is not verifying or failed. */
export function isReview(a: AgentSummary): boolean {
  return a.status === 'ready-for-review' && !isVerifying(a) && !isGateFailed(a) && !needsAPerson(a) && !waitsForChecksAccept(a) && !waitsAfterAutoBlock(a) && !vaultNeedsYou(a);
}

/** The line alarm a failed gate holds this agent for, if any (its agents count once under Needs you). */
export function lineOf(a: Pick<AgentSummary, 'status' | 'verification'>): string | undefined {
  return isGateFailed(a) ? a.verification?.line?.id : undefined;
}

/**
 * The line alarm this agent was held for while its checks run again ("Run their checks again"): it stays on the
 * alarm's banner until they pass, and does not count under Needs you meanwhile.
 */
export function lineRerunOf(a: Pick<AgentSummary, 'verification'>): string | undefined {
  return a.verification?.state === 'checking' ? a.verification.line?.id : undefined;
}

/**
 * The project whose changed checks list holds this agent's work (`checks-missing`, or a check run that
 * waits, not accepted on this computer): its agents count once under Needs you, like a line alarm. Accepting the list in Review runs
 * every held gate again.
 */
export function heldForChecksList(a: Pick<AgentSummary, 'status' | 'verification' | 'checksRun' | 'projectId'>): string | undefined {
  if (waitsForChecksAccept(a)) return a.projectId;
  return isGateFailed(a) && a.verification?.state === 'checks-missing' && a.verification.missing === 'not-accepted' ? a.projectId : undefined;
}

/**
 * Counts each line alarm, and each project's changed checks list, once: true for an agent that is not
 * held for one, and for the first agent of each `seen` has not met yet.
 */
export function firstOfLine(a: Pick<AgentSummary, 'status' | 'verification' | 'checksRun' | 'projectId'>, seen: Set<string>): boolean {
  const held = heldForChecksList(a);
  const id = lineOf(a) ?? (held ? `checks-list:${held}` : undefined);
  if (!id) return true;
  if (seen.has(id)) return false;
  seen.add(id);
  return true;
}

/**
 * Line alarms (wiki verification.md › Overloaded machine): agents the gate held because two or more of
 * them failed in the same test files within an hour, or whose checks run again after that (`rerunning`). One
 * entry per alarm, its agents in `agents` order.
 */
export interface LineAlarmView {
  id: string;
  agents: AgentSummary[];
  /** The count main gave (agents that failed in these files, some maybe already sent back). */
  count: number;
  files: string[];
  /** The ids of its agents whose checks run again now. */
  rerunning: string[];
}

export function lineAlarms(agents: readonly AgentSummary[]): LineAlarmView[] {
  const byId = new Map<string, LineAlarmView>();
  for (const a of agents) {
    const rerun = lineRerunOf(a) !== undefined;
    if (!isGateFailed(a) && !rerun) continue;
    const line = a.verification?.line;
    if (!line) continue;
    const cur = byId.get(line.id);
    if (cur) {
      cur.agents.push(a);
      cur.count = Math.max(cur.count, line.agents);
      for (const f of line.files) if (!cur.files.includes(f)) cur.files.push(f);
      if (rerun) cur.rerunning.push(a.id);
    } else byId.set(line.id, { id: line.id, agents: [a], count: line.agents, files: [...line.files], rerunning: rerun ? [a.id] : [] });
  }
  return [...byId.values()];
}

/** How many of its subagents are at work (a queued one is not yet). */
export function subagentsAtWork(a: Pick<AgentSummary, 'subagents'>): number {
  return a.subagents.filter((s) => s.status === 'running' || s.status === 'needs-permission').length;
}

export function countAgents(agents: AgentSummary[]): AgentCounts {
  const c: AgentCounts = { total: agents.length, running: 0, needsYou: 0, review: 0, subagentsActive: 0 };
  const lines = new Set<string>();
  for (const a of agents) {
    if (isRunning(a)) c.running++;
    if (isNeedsYou(a) && firstOfLine(a, lines)) c.needsYou++;
    if (isReview(a)) c.review++;
    c.subagentsActive += subagentsAtWork(a);
  }
  return c;
}

/** Next agent (after `currentId`, wrapping) that needs the user, for N. */
export function nextNeedsYou(agents: AgentSummary[], currentId?: string): AgentSummary | undefined {
  const needs = agents.filter(isNeedsYou);
  if (!needs.length) return undefined;
  const idx = agents.findIndex((a) => a.id === currentId);
  return needs.find((a) => agents.indexOf(a) > idx) ?? needs[0];
}

/**
 * Focus's N and "Next that needs you": the next *other* agent that needs the user with the same `kind` of need, else the
 * next one with any need; both after `currentId` in the order of `agents`, wrapping. `kind` is passed in, not read from
 * the open agent: once it is answered it needs nothing, and the next question is still the one to go to.
 */
export function nextNeedOfKind<K>(agents: AgentSummary[], currentId: string | undefined, kind: K | undefined, kindOf: (a: AgentSummary) => K): AgentSummary | undefined {
  const at = agents.findIndex((a) => a.id === currentId);
  const others = [...agents.slice(at + 1), ...agents.slice(0, Math.max(at, 0))].filter(isNeedsYou);
  return (kind === undefined ? undefined : others.find((a) => kindOf(a) === kind)) ?? others[0];
}

/** Agent after/before `currentId` in `agents`, wrapping, for J/K. */
export function stepAgent(agents: AgentSummary[], currentId: string | undefined, dir: 1 | -1): AgentSummary | undefined {
  if (!agents.length) return undefined;
  const idx = agents.findIndex((a) => a.id === currentId);
  const next = idx < 0 ? (dir === 1 ? 0 : agents.length - 1) : (idx + dir + agents.length) % agents.length;
  return agents[next];
}

// ---------- hooks ----------

export function useAgent(agentId: string | undefined): AgentSummary | undefined {
  return useAgents((s) => (agentId ? s.byId[agentId] : undefined));
}

const EMPTY: AgentEvent[] = [];
export function useAgentEvents(agentId: string | undefined): AgentEvent[] {
  return useAgents((s) => (agentId ? (s.events[agentId] ?? EMPTY) : EMPTY));
}

/** The Wall's agents under a project scope, in display order (no artifact agents). */
export function useAgentsInScope(scope: Scope): AgentSummary[] {
  const byId = useAgents((s) => s.byId);
  const order = useAgents((s) => s.order);
  return useMemo(() => agentsInScope(byId, order, scope), [byId, order, scope]);
}

export function useAgentCounts(scope: Scope = 'all'): AgentCounts {
  const agents = useAgentsInScope(scope);
  return useMemo(() => countAgents(agents), [agents]);
}

/**
 * Load the persisted event log (`agents.events`, newest `limit`) for an agent once, merging it
 * under the live tail. Focus calls this; for older pages call `loadOlderEvents(agentId)`.
 */
export function useAgentHistory(agentId: string | undefined, limit = 500): void {
  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    void invokeOr('agents.events', { agentId, limit }, []).then((events) => {
      if (!cancelled && events.length) useAgents.getState().prependHistory(agentId, events);
    }, () => {});
    return () => {
      cancelled = true;
      useAgents.getState().releaseHistory(agentId);
    };
  }, [agentId, limit]);
}

/** Fetch the page of events before the oldest one held. Returns how many were added. */
export async function loadOlderEvents(agentId: string, limit = 500): Promise<number> {
  const first = useAgents.getState().events[agentId]?.[0];
  const before = useAgents.getState().events[agentId]?.length ?? 0;
  const older = await invokeOr('agents.events', { agentId, limit, beforeSeq: first?.seq }, []);
  useAgents.getState().prependHistory(agentId, older);
  // 0 at MAX_RETAINED_EVENTS: the store keeps the newest events and stops growing.
  return Math.max(0, (useAgents.getState().events[agentId]?.length ?? 0) - before);
}

/** Subscribe the store to main's agent events. Returns an unsubscribe. */
export function connectAgents(): () => void {
  const offs = [
    oide.on('agents.summary', (s) => useAgents.getState().applySummary(s)),
    oide.on('agents.batch', ({ events }) => useAgents.getState().applyBatch(events)),
    oide.on('agents.removed', ({ agentId }) => useAgents.getState().remove(agentId)),
    oide.on('agents.archived', (s) => useAgents.getState().remove(s.id)),
  ];
  return () => offs.forEach((off) => off());
}
