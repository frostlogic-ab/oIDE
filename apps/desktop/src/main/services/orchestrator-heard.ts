import {
  askedQuestions,
  HEARD_NEEDS_YOU,
  HEARD_NOTICE_LIMITS,
  isOrchestratorKeptKind,
  orchestratorKeptBlock,
  waitsAfterAutoBlock,
  type AgentStatus,
  type AgentSummary,
  type HeardAutopilot,
  type HeardEvent,
  type HeardEventsNotice,
  type OrchestratorAnnounceScope,
  type UserMessage,
} from '@oide/protocol';
import type { AutopilotSwitches } from './autopilot.js';
import { JobEndHold } from './job-end-hold.js';
import type { OrchestratorHandedOff } from './orchestrator-handed-off.js';
import type { ToldChanges } from './orchestrator-live-state.js';

/**
 * What the orchestrator hears (ADR 0059, wiki orchestrator.md › What the orchestrator hears). The person is not
 * watching the screen, and an agent cannot subscribe to events, so main tells the orchestrator what happened with
 * an `oide-notice` (`notice: 'event'`): an agent finished a turn or failed; Needs you (a permission prompt, an
 * AskUserQuestion, Auto mode stopped it); the gate Verified work or sent it back; work merged; CI failing on main.
 * The orchestrator decides whether any of it is worth saying aloud (its contract).
 *
 * - Told now, or kept (`announceScope`): what needs the person or went wrong, and every event of work the orchestrator
 *   handed off or follows for the person (`OrchestratorHandedOff`; a followed board covers every agent on it, looked up
 *   when the event comes), go out as notices. The routine events of any other agent
 *   (`ORCHESTRATOR_KEPT_WORDS`) start no turn: they are kept for a block before the person's next words (`kept`).
 *   `all`: every event is a notice.
 * - Batching: events within `BATCH_MS` go out as one notice; while the person is talking or a turn runs, at most one
 *   notice every `BUSY_GAP_MS`. Needs you goes at once, with whatever waits.
 * - Settings › Orchestrator › Tell me when agents finish or need me (`announceEvents`) off: nothing is kept or sent.
 * - An orchestrator that is not running gets nothing sent; only the newest `HEARD_NOTICE_LIMITS.events` events are
 *   kept for it, and they go out once it runs again.
 * - While notifications are paused (Do not disturb) nothing is sent, Needs you included: what happened is held and goes
 *   out as one notice when the pause ends, without the prompts answered meanwhile. In memory only.
 * - An agent `waiting-on-job` is still busy: nothing is said. When its command ends, the finished turn is told only if
 *   the CLI does not wake it within `JOB_END_HOLD_MS`.
 * - Each notice carries how Autopilot stands when it is sent, so the orchestrator never fills that in from memory.
 */

/** Events this close together go out as one notice. */
export const BATCH_MS = 3_000;
/** While the person is talking or a turn runs: at most one notice this often (Needs you excepted). */
export const BUSY_GAP_MS = 20_000;
/** setTimeout stores its delay in 32 bits: longer waits fire at once. */
const MAX_TIMER = 2 ** 31 - 1;

/** Statuses a turn runs in: a change from one of these to an idle status is a finished turn. */
const IN_TURN: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);
const TURN_ENDS: ReadonlySet<AgentStatus> = new Set(['ready-for-review', 'has-question', 'turn-ended', 'done']);

/** What a gate end says (`VerificationService.notifyReady`). */
export interface HeardGateEnd {
  outcome: 'verified' | 'failed' | 'skipped' | 'needs-person' | 'base-failing' | 'checks-missing';
  message?: string;
  again?: boolean;
  mergeOnly?: boolean;
  quiet?: boolean;
  line?: { raised: boolean };
  held?: { raised: boolean };
}

export interface OrchestratorHeardDeps {
  /** Settings › Orchestrator: on, and Tell me when agents finish or need me on. */
  enabled(): boolean;
  /** Settings › Orchestrator › How much it hears: `all` keeps nothing for the person's next message. */
  scope(): OrchestratorAnnounceScope;
  /** The agents the orchestrator started, wrote to or follows, and the boards it follows: every event of theirs is told. */
  handedOff: Pick<OrchestratorHandedOff, 'has' | 'hasBoard' | 'drop'>;
  /** The boards an agent works on: those with a card linked to it, or the board it triages. */
  boardsOf?(agentId: string): readonly string[];
  /** `OrchestratorService.notify`: `off` when it is not running (the notice is kept here). */
  deliver(msg: UserMessage): 'now' | 'held' | 'woke' | 'off';
  /** `OrchestratorService.busy`: a turn runs or the person's words wait for one. */
  busy(): boolean;
  /** When the pause of notifications ends (`agents.notifications.snoozedUntil`); 0 or past: not paused. */
  pausedUntil(): number;
  /** Not told about: the orchestrator itself and reviewers (their verdict comes as the gate's). */
  ignored(agentId: string): boolean;
  /** Whether the verification gate holds this agent's "ready for review" back (`VerificationService.holdsReadyNotice`). */
  gateHolds(agentId: string): boolean;
  projectName?(projectId: string): string | undefined;
  /** `AutopilotService.switches`: read when a notice is sent. */
  autopilot?(): AutopilotSwitches | undefined;
  track?(props: { events: number; needs_you: boolean; delivery: 'now' | 'held' | 'woke' }): void;
  now?(): number;
}

interface Seen {
  status: AgentStatus;
  requestId: string | undefined;
  autoBlock: string | undefined;
  fixing: boolean;
}

export class OrchestratorHeardService {
  private queue: HeardEvent[] = [];
  /** Routine events that start no turn, for the block before the person's next words: the newest, and how many older ones fell out. */
  private routine: HeardEvent[] = [];
  private routineOlder = 0;
  /** The permission request a queued event is about: once answered, the event is dropped. Never in the notice. */
  private readonly requestIds = new WeakMap<HeardEvent, string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** `timer` waits for the end of a pause, not for the next batch. */
  private holding = false;
  private lastSent: number | undefined;
  /** The person holds push-to-talk or is mid-sentence (voice in). */
  private talking = false;
  private readonly seen = new Map<string, Seen>();
  /** Agents whose finished turn the gate held back: told when the gate steps aside (`skipped`). */
  private readonly heldByGate = new Set<string>();
  private readonly jobEnds = new JobEndHold();
  private closed = false;

  constructor(private readonly d: OrchestratorHeardDeps) {}

  /** `supervisor.on('summary')`: turn ends, failures and Needs you, by comparing with what it was before. */
  observe(s: AgentSummary): void {
    const prev = this.seen.get(s.id);
    const now: Seen = { status: s.status, requestId: s.pendingPermission?.requestId, autoBlock: s.autoBlocked?.last.toolUseId, fixing: s.verification?.state === 'fixing' };
    this.seen.set(s.id, now);
    // The first summary seen (oIDE started, an agent restored or just spawned): only recorded.
    if (!prev || s.kind === 'orchestrator' || s.archived || this.d.ignored(s.id)) return;
    const agent = { agentId: s.id, title: s.title.trim() || 'Untitled agent' };
    const base = { agent, ...this.project(s.projectId) };
    if (s.status === 'needs-permission' && s.pendingPermission && now.requestId !== prev.requestId) {
      const question = askedQuestions(s.pendingPermission)?.[0]?.question;
      this.push(question !== undefined ? { kind: 'question', ...base, detail: question } : { kind: 'needs-permission', ...base, detail: s.pendingPermission.summary }, now.requestId);
    }
    const autoBlocked = now.autoBlock !== undefined && now.autoBlock !== prev.autoBlock && waitsAfterAutoBlock(s);
    if (autoBlocked) this.push({ kind: 'auto-blocked', ...base, detail: s.autoBlocked!.last.summary || s.autoBlocked!.last.tool });
    if (now.fixing && !prev.fixing) this.push({ kind: 'sent-back', ...base, ...(s.verification?.fixing ? { detail: `to fix: ${s.verification.fixing}` } : {}) });
    if (s.status === prev.status) return;
    this.jobEnds.cancel(s.id);
    if (s.status === 'error') {
      this.push({ kind: 'failed', ...base, ...(s.error ? { detail: s.error } : {}) });
      return;
    }
    if (prev.status === 'waiting-on-job' && s.status === 'turn-ended') {
      this.jobEnds.hold(s.id, () => this.push({ kind: 'finished', ...base, ended: 'turn-ended', ...(s.lastMessage?.trim() ? { detail: s.lastMessage } : {}) }));
      return;
    }
    if (!IN_TURN.has(prev.status) || !TURN_ENDS.has(s.status) || autoBlocked) return;
    // With the gate on, the verdict tells it (`gateEnded`); a gate that steps aside tells the finished turn then.
    if (s.status === 'ready-for-review' && this.d.gateHolds(s.id)) {
      this.heldByGate.add(s.id);
      return;
    }
    const detail = s.status === 'ready-for-review' ? (s.review?.summary ?? s.lastMessage) : s.lastMessage;
    this.push({ kind: 'finished', ...base, ended: s.status as NonNullable<HeardEvent['ended']>, ...(detail?.trim() ? { detail } : {}) });
  }

  /** The Vault is locked and these agents wait for it (`VaultWaitNotices`), the longest wait first. Never what they asked for. */
  vaultLocked(agents: readonly AgentSummary[]): void {
    const [s] = agents.filter((a) => !this.d.ignored(a.id));
    if (!s) return;
    const more = agents.length - 1;
    this.push({ kind: 'vault-locked', agent: { agentId: s.id, title: s.title.trim() || 'Untitled agent' }, ...this.project(s.projectId), ...(more ? { detail: `${more} more ${more === 1 ? 'agent waits' : 'agents wait'} for it too` } : {}) });
  }

  /** The verification gate ended on an agent (`notifyReady`): Verified, over to a person, or stepped aside. */
  gateEnded(agentId: string, end: HeardGateEnd, s: AgentSummary | undefined): void {
    const held = this.heldByGate.delete(agentId);
    if (!s || this.d.ignored(agentId) || end.quiet) return;
    // Verified again with only main merged in, or nothing new: the person already heard.
    if ((end.again && (end.outcome === 'verified' || end.outcome === 'skipped')) || (end.mergeOnly && end.outcome === 'verified')) return;
    // One notice for a line alarm or a held checks list, not one per agent.
    if ((end.line && !end.line.raised) || (end.held && !end.held.raised)) return;
    const base = { agent: { agentId, title: s.title.trim() || 'Untitled agent' }, ...this.project(s.projectId) };
    switch (end.outcome) {
      case 'verified':
        return this.push({ kind: 'verified', ...base, ...(s.review?.summary ? { detail: s.review.summary } : {}) });
      case 'failed':
      case 'checks-missing':
        return this.push({ kind: 'gate-failed', ...base, ...(end.message ? { detail: end.message } : {}) });
      case 'needs-person':
        return this.push({ kind: 'needs-person', ...base });
      case 'skipped':
        if (held && s.status === 'ready-for-review') this.push({ kind: 'finished', ...base, ended: 'ready-for-review', ...(s.review?.summary ? { detail: s.review.summary } : {}) });
        return;
      default:
        return;
    }
  }

  /** `supervisor.on('archived')`: work merged (its branch, or its pull request). */
  archived(s: AgentSummary): void {
    // Read before `forget` drops the id: the merge of handed-off or followed work is told.
    const handedOff = this.tellsAll(s.id);
    this.forget(s.id);
    if (s.archived?.reason !== 'merged' || s.kind === 'orchestrator' || this.d.ignored(s.id)) return;
    this.push({ kind: 'merged', agent: { agentId: s.id, title: s.title.trim() || 'Untitled agent' }, ...this.project(s.projectId) }, undefined, handedOff);
  }

  /** `MainCiWatcher`: a workflow on a project's main turned red. */
  mainCiFailing(projectId: string, workflow: string): void {
    this.push({ kind: 'main-ci-failing', ...this.project(projectId), detail: `workflow ${workflow}` });
  }

  /** The person started or stopped talking (voice in): notices wait at most `BUSY_GAP_MS` apart meanwhile. */
  setTalking(on: boolean): void {
    this.talking = on;
  }

  /** The orchestrator's own summary: it may be running again, so what waited for it goes out. */
  orchestratorChanged(): void {
    if (this.queue.length && !this.timer) this.schedule();
  }

  /** Any setting changed: the pause may have ended or moved, or the switch gone off. */
  settingsChanged(): void {
    if (!this.d.enabled()) {
      this.clearTimer();
      this.queue = [];
      this.dropRoutine();
    } else if (this.holding) {
      this.clearTimer();
      this.flush(true);
    }
  }

  /**
   * The routine events kept for the person's next words, and what to call once they were sent. Nothing while
   * notifications are paused: they stay kept until a message after the pause.
   */
  kept(): ToldChanges {
    const events = this.routine;
    const older = this.routineOlder;
    if (!events.length || !this.d.enabled() || this.d.pausedUntil() > this.now()) return { sent: () => undefined };
    return {
      block: orchestratorKeptBlock(events, older),
      // Only what the block told: an event that came meanwhile waits for the next message.
      sent: () => {
        this.routine = this.routine.filter((e) => !events.includes(e));
        this.routineOlder -= older;
      },
    };
  }

  /** An agent left the Wall (merged, archived or removed). */
  forget(agentId: string): void {
    this.d.handedOff.drop(agentId);
    this.seen.delete(agentId);
    this.heldByGate.delete(agentId);
    this.jobEnds.cancel(agentId);
  }

  dispose(): void {
    this.closed = true;
    this.clearTimer();
    this.jobEnds.dispose();
    this.queue = [];
    this.dropRoutine();
  }

  /** Events waiting to go out (tests). */
  get waiting(): readonly HeardEvent[] {
    return this.queue;
  }

  // ------------------------------------------------------------------ internals

  private push(e: Omit<HeardEvent, 'at'>, requestId?: string, handedOff = e.agent !== undefined && this.tellsAll(e.agent.agentId)): void {
    if (this.closed || !this.d.enabled()) return;
    const detail = e.detail?.replace(/\s+/g, ' ').trim().slice(0, HEARD_NOTICE_LIMITS.detail);
    const { detail: _, ...rest } = e;
    const event: HeardEvent = { ...rest, ...(detail ? { detail } : {}), at: this.now() };
    if (isOrchestratorKeptKind(e.kind) && !handedOff && this.d.scope() !== 'all') {
      const all = [...this.routine, event];
      this.routine = all.slice(-HEARD_NOTICE_LIMITS.events);
      this.routineOlder += all.length - this.routine.length;
      return;
    }
    if (requestId !== undefined) this.requestIds.set(event, requestId);
    this.queue.push(event);
    // Only the newest are kept: an orchestrator that is not running never piles up a backlog.
    if (this.queue.length > HEARD_NOTICE_LIMITS.events) this.queue.splice(0, this.queue.length - HEARD_NOTICE_LIMITS.events);
    if (HEARD_NEEDS_YOU.has(e.kind)) {
      this.clearTimer();
      this.flush(true);
      return;
    }
    if (!this.timer) this.schedule();
  }

  /** Every event of this agent is told: handed off, followed, or on a followed board. */
  private tellsAll(agentId: string): boolean {
    return this.d.handedOff.has(agentId) || (this.d.boardsOf?.(agentId).some((id) => this.d.handedOff.hasBoard(id)) ?? false);
  }

  /** The next notice: `BATCH_MS` from now, and not within `BUSY_GAP_MS` of the last one while busy. */
  private schedule(): void {
    this.clearTimer();
    const now = this.now();
    let due = now + BATCH_MS;
    if (this.lastSent !== undefined && this.isBusy()) due = Math.max(due, this.lastSent + BUSY_GAP_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush(false);
    }, due - now);
    this.timer.unref?.();
  }

  /** Paused: look again when the pause ends (a pause past `MAX_TIMER` takes more than one wait). */
  private hold(until: number): void {
    this.clearTimer();
    this.holding = true;
    this.timer = setTimeout(() => {
      this.clearTimer();
      this.flush(true);
    }, Math.min(until - this.now(), MAX_TIMER));
    this.timer.unref?.();
  }

  /** False for a permission prompt or question that was answered since, or whose agent is gone. */
  private stillWaits(e: HeardEvent): boolean {
    const requestId = this.requestIds.get(e);
    if (requestId === undefined) return true;
    const seen = e.agent && this.seen.get(e.agent.agentId);
    return seen?.status === 'needs-permission' && seen.requestId === requestId;
  }

  private flush(urgent: boolean): void {
    if (!this.queue.length || this.closed) return;
    if (!this.d.enabled()) {
      this.queue = [];
      return;
    }
    const until = this.d.pausedUntil();
    if (until > this.now()) {
      this.hold(until);
      return;
    }
    if (!urgent && this.lastSent !== undefined && this.isBusy() && this.now() - this.lastSent < BUSY_GAP_MS) {
      this.schedule();
      return;
    }
    this.queue = this.queue.filter((e) => this.stillWaits(e));
    if (!this.queue.length) return;
    const events = this.queue.slice(-HEARD_NOTICE_LIMITS.events);
    const msg: HeardEventsNotice = { kind: 'oide-notice', notice: 'event', events, ...this.autopilot() };
    const delivery = this.d.deliver(msg);
    // Not running: kept (the newest only) until it runs again (`orchestratorChanged`).
    if (delivery === 'off') return;
    this.queue = [];
    this.lastSent = this.now();
    this.d.track?.({ events: events.length, needs_you: events.some((e) => HEARD_NEEDS_YOU.has(e.kind)), delivery });
  }

  /** How Autopilot stands now; left out when it cannot be read (the notice goes out all the same). */
  private autopilot(): { autopilot?: HeardAutopilot } {
    try {
      const s = this.d.autopilot?.();
      if (!s) return {};
      const boards = s.boards.slice(0, HEARD_NOTICE_LIMITS.boards).map(({ projectId, ...b }) => ({ ...b, ...this.project(projectId) }));
      return { autopilot: { at: this.now(), paused: s.paused, boards, more: s.boards.length - boards.length } };
    } catch {
      return {};
    }
  }

  private dropRoutine(): void {
    this.routine = [];
    this.routineOlder = 0;
  }

  private isBusy(): boolean {
    return this.talking || this.d.busy();
  }

  private project(projectId: string | undefined): { project?: string } {
    const name = projectId ? this.d.projectName?.(projectId)?.trim().slice(0, 200) : undefined;
    return name ? { project: name } : {};
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.holding = false;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
}
