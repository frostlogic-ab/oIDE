import {
  AGENT_GOAL_MAX,
  AGY_DEFAULT_MODEL,
  CODEX_DEFAULT_MODEL,
  contextBucket,
  countBucket,
  isOrchestratorInterrupt,
  isOrchestratorQuietReply,
  isRpcProvider,
  notificationsPausedUntil,
  ORCHESTRATOR_ACTIVITY_MAX,
  ORCHESTRATOR_HELLO,
  ORCHESTRATOR_RESTART_NOTE,
  ORCHESTRATOR_SEND_MAX,
  ORCHESTRATOR_TURN_NUDGE_MS,
  ORCHESTRATOR_WAITING_MAX,
  providerOf,
  type AgentEvent,
  type AgentProvider,
  type AgentSpec,
  type AgentSpecInput,
  type AgentStatus,
  type AgentSummary,
  type ContextBucket,
  type Effort,
  type OrchestratorDriveState,
  type OrchestratorEvent,
  type OrchestratorRealtimeProvider,
  type OrchestratorSource,
  type OrchestratorState,
  type OrchestratorStatus,
  type OrchestratorStopKind,
  type PermissionMode,
  type Settings,
  type UserMessage,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { BrowserTab } from '../context.js';
import type { VoiceOutService } from '../voice/voice-out.js';
import { heardWhileCounting, type ConfirmationService } from './orchestrator-approvals.js';
import { OrchestratorContext, type RenewalFacts, type RenewalHold, type RenewalLimits } from './orchestrator-context.js';
import type { OrchestratorHandoverService } from './orchestrator-handover.js';
import type { OrchestratorLiveState, ToldChanges } from './orchestrator-live-state.js';

/**
 * The orchestrator service (ADR 0059, wiki orchestrator.md): main owns one long-lived orchestrator conversation that
 * voice, its panel and oIDE's events all feed with text. It is an ordinary agent on the user's own CLI
 * (`kind: 'orchestrator'`) in its scratch folder, so it takes no Max running slot (`takesRunningSlot`), while the
 * agents it starts do.
 *
 * - `start()` keeps exactly one: it reuses the orchestrator agent it finds (after an oIDE restart: the CLI resumes the
 *   same session with `--resume`) or starts one; two starts at once start one.
 * - `send(text, source)` hands the person's words to it as their message. While a turn runs, the words wait here and
 *   go out together as the next turn (not mid-turn, where the CLI could fold them into the running one); a bare
 *   "stop" or "cancel" ends the running turn instead. The status lists them (`waiting`) so its panel shows them. Words
 *   a stop drops go back to the text box of the window they came from (`giveBack`).
 * - A dispatcher, not a worker (wiki orchestrator.md › A dispatcher, not a worker): a turn that ended while only its
 *   background subagents run counts as idle (the agent's status stays `running` until they report), so the person's
 *   words go out at once. A turn still running `ORCHESTRATOR_TURN_NUDGE_MS` after it began, with words waiting, gets one
 *   `waiting` notice mid-turn: hand off and end the turn.
 * - The person's typed message also turns its switch in Settings on (`turnOn`), so that voice works and it comes back
 *   after a restart of oIDE. Nothing an agent sends comes through `send`.
 * - When its CLI exits on its own, it is started again (`--resume`) and its next message carries a short note; at most
 *   `RESTART_LIMIT` times in `RESTART_WINDOW_MS`, never after a rate limit (hard rule 6).
 * - `orchestrator.event` pushes its state, each tool call as a short line and its replies.
 * - Voice out (ADR 0061): the final reply of a turn the person asked for is spoken (its first sentences, when speak
 *   replies is on), a voice request plays the "heard you" earcon, and "stop" / "cancel" or `interrupt` (Esc twice)
 *   stop the speech as well as the turn.
 * - Bypass all permissions (`bypassApprovals`): the supervisor allows its own prompts and the countdowns are skipped, both
 *   read live. A change (`settingsChanged`) also restarts its CLI on its session once idle, for its mode and contract.
 * - Another model or effort in Settings goes to the agent it has (`applyModel`): its CLI starts again on its session once
 *   idle. Another CLI, or a model its session cannot switch to, needs a new agent (`replace`), started once idle: the
 *   old one is stopped, the thread stays, and the person's next words go to the new one after the handover note.
 * - When its context is large, its cache cold or the topic new, its session is renewed between two turns (ADR 0066,
 *   orchestrator-context.ts). What comes meanwhile waits here, and the next message starts with the handover note. The
 *   person sees nothing: the same agent, the same thread, `idle` throughout.
 */

/** Restarts after the CLI exited on its own, within `RESTART_WINDOW_MS`, before it stays in `error`. */
export const RESTART_LIMIT = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;

/** Its first message and the note after a restart live in `@oide/protocol`: its panel hides both lines. */
export { ORCHESTRATOR_HELLO, ORCHESTRATOR_RESTART_NOTE };

/** Statuses in which a turn is under way (or about to be): new words wait for the next turn. */
const BUSY: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);
/** Statuses with no process that the next message alone may not bring back: `start` resumes these. */
const ENDED: ReadonlySet<AgentStatus> = new Set(['stopped', 'error', 'done']);

/** Idle, with a session that can be replaced. */
const RENEWABLE: ReadonlySet<AgentStatus> = new Set(['has-question', 'turn-ended', 'ready-for-review']);

/** What the service needs of the supervisor (`AgentsService.supervisor`). */
export interface OrchestratorSupervisor {
  list(): AgentSummary[];
  get(agentId: string): AgentSummary | undefined;
  /** What it was started with, its model and effort kept up to date (`setModel`). */
  spec?(agentId: string): Pick<AgentSpec, 'strategy'> | undefined;
  /** Another model or effort for its session: now when idle, else when its turn ends. Throws when its session cannot switch to it. */
  setModel?(agentId: string, model: string, effort?: Effort): Promise<void>;
  send(agentId: string, msg: UserMessage): void;
  /** Mid-turn to a running agent, else held until its next message; never wakes it (`now` or `held`). */
  sendOrHold(agentId: string, msg: UserMessage): 'now' | 'held';
  /** Drop held notes (`sendOrHold`) `match` picks before they are delivered: the nudge once nothing waits. */
  dropHeld?(agentId: string, match: (msg: UserMessage) => boolean): number;
  stop(agentId: string): Promise<void>;
  pause(agentId: string): Promise<void>;
  /** `byPerson`: the person asked, so one its plan limit stopped goes on too (with a new turn). */
  resume(agentId: string, opts?: { byPerson?: boolean }): Promise<void>;
  /** Bypass all permissions was turned on: allow its own prompts that already wait. */
  allowOrchestratorWaiting?(): void;
  /** Start its CLI again on its session in `mode`: now when idle, else when its turn ends. */
  restartWhenIdle?(agentId: string, mode: PermissionMode): Promise<void>;
  /** Start one in `error` again in a new process, ending a CLI that is still up; messages it holds go out in the new one. */
  restartErrored?(agentId: string): Promise<void>;
  /** Its CLI is ended only to be started again (`restartWhenIdle`, `restartErrored`): that exit is no crash. */
  isRestarting?(agentId: string): boolean;
  /** Replace its CLI session by a new, empty one behind the same agent; refused while it is not idle. */
  renewSession?(agentId: string): Promise<{ renewed: true } | { renewed: false; reason: string; message: string }>;
}

export interface OrchestratorDeps {
  supervisor: OrchestratorSupervisor;
  /** `AgentsService.spawnOrchestrator`: starts it in `<userData>/orchestrator/<agentId>`, with no running slot. */
  spawn(spec: AgentSpecInput & { kind: 'orchestrator' }): Promise<AgentSummary>;
  settings(): Settings;
  /** Turn the switch in Settings › Orchestrator on (`orchestrator.enabled`). */
  turnOn?(): void;
  /** The project it is filed under (the agents table needs one): the most recently opened. Undefined: none yet. */
  homeProject(): string | undefined;
  /** Whether oIDE found this CLI: tells a missing CLI from another launch that failed. */
  cliFound?(provider: AgentProvider): boolean;
  /** Push `orchestrator.event` to the window. */
  emit(e: OrchestratorEvent): void;
  /** The window or browser tab words go back to when a stop drops them (`windowFor`); null while none is open. */
  windowFor?(from: AskedIn): Pick<BrowserTab, 'emit'> | null;
  /** Whether a cloud realtime key is stored, per provider (the cloud realtime card stores them). */
  realtimeKeys?(): Record<OrchestratorRealtimeProvider, boolean>;
  track?(name: 'orchestrator_started' | 'orchestrator_turned_on' | 'orchestrator_words_returned' | 'orchestrator_turn' | 'orchestrator_notice_turn' | 'orchestrator_session_renewed' | 'orchestrator_agent_changed', props: Record<string, unknown>): void;
  log?(message: string, detail?: unknown): void;
  /**
   * Voice approvals: a cancel word in the person's words cancels a running countdown here, with no model turn, and a
   * stop cancels every countdown.
   */
  confirmations?: Pick<ConfirmationService, 'hear' | 'cancelAll'> & { readonly pending?: number };
  /** Drive or background: each request from the person starts in the default mode; a turn's end ends the drive. */
  drive?: { newRequest(): void; requestStarted?(tab: string | undefined): void; turnEnded(): void; readonly state?: OrchestratorDriveState };
  /** What it was last told of Autopilot and the line's settings: what changed since goes before the person's next words. */
  liveState?: Pick<OrchestratorLiveState, 'started' | 'changes'>;
  /** The routine events it was not woken for (`OrchestratorHeardService.kept`): they go before the person's next words too. */
  keptEvents?(): ToldChanges | undefined;
  /** The note a renewed session starts from: it goes first in the next message, the person's or an event notice. */
  handover?: Pick<OrchestratorHandoverService, 'renewed' | 'pending'>;
  /** A renewal is over: what `notify` answered `off` to meanwhile can go out (`OrchestratorHeardService`). */
  ready?(): void;
  /** Voice out: speaks turn replies, the earcon for a voice request, and stops speaking on "stop" or Esc twice. */
  voice?: Pick<VoiceOutService, 'reply' | 'ack' | 'stop' | 'prewarm'> & Partial<Pick<VoiceOutService, 'turnStarted'>>;
  /** Forget the full tool answers kept for `result_read` (`OideMcpServer.clearResults`): one may hold a secret. */
  clearResults?(): void;
  /** Wait before starting an exited CLI again (default 2 s; tests pass 0). */
  restartDelayMs?: number;
  /** How long a turn runs, with the person's words waiting, before its one nudge (default `ORCHESTRATOR_TURN_NUDGE_MS`). */
  nudgeMs?: number;
  /** When its session is renewed, instead of `RENEWAL`'s numbers (tests, and `OIDE_E2E_RENEW_AT`). */
  renewal?: Partial<RenewalLimits>;
  now?(): number;
}

/** A waiting request as its panel shows it (`OrchestratorStatus.waiting`): a longer one ends in "…" there only. */
const shownText = (text: string) => (text.length > ORCHESTRATOR_SEND_MAX ? `${text.slice(0, ORCHESTRATOR_SEND_MAX - 1)}…` : text);

/** Where the person asked something. */
export interface AskedIn {
  /** Web mode: the browser tab, which drive mode moves for it. */
  tab?: string | undefined;
  /** Desktop: the window it was typed in (`InvokeMeta.senderId`). */
  sender?: number | undefined;
}

interface Pending extends AskedIn {
  text: string;
  source: OrchestratorSource;
  /** It is the first message of its agent, which a stop does not drop: the next start sends it. */
  first?: boolean;
}

export class OrchestratorService {
  private agentId: string | undefined;
  /** Started (Settings › Orchestrator on, or a request) and not stopped since. */
  private on = false;
  private closed = false;
  private starting: Promise<void> | undefined;
  /** The person's words that wait for the running turn to end. */
  private pending: Pending[] = [];
  /** Its CLI was started again: the next message says so first. */
  private restartNote = false;
  private restarts: number[] = [];
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private error: string | undefined;
  /** The code of the last error its CLI or its launch reported (`auth`, `spawn`, …), until a turn worked or it is started again. */
  private errorCode: string | undefined;
  /** `doStart` ends its CLI and starts it again: `starting` throughout, never `off`. */
  private reviving = false;
  /** The status last published for its agent: an exit compares with what it was doing before. */
  private lastStatus: AgentStatus | undefined;
  private lastState: string | undefined;
  /** The turn under way: where its request came from, its tool calls, whether words waited for it and it was nudged (telemetry). */
  private turn: { source: OrchestratorSource; tools: number; waited?: boolean; nudged?: boolean } | undefined;
  /** The turn under way was woken by one of oIDE's notices (`notify`): its tool calls (telemetry). Never set with `turn`. */
  private noticeTurn: { tools: number } | undefined;
  /**
   * Its CLI ended the turn (a `result`) while background subagents still run: the agent's status stays `running` until
   * they report, but nothing is under way for the person. Cleared when a turn starts again (ours, or the CLI's own
   * when a subagent's report wakes it).
   */
  private turnOver = false;
  /** Whether a turn was under way at the last look (`observe`), when it began, and whether it got its nudge. */
  private wasWorking = false;
  private turnStartedAt = 0;
  private nudged = false;
  private nudgeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last reply text of the running turn (its main thread): spoken when the turn ends. */
  private lastReply = '';
  /** The running turn answers the person or one of oIDE's notices (not its hello or restart): its reply is spoken. */
  private speakTurn = false;

  /** An interrupt under way (`interruptTurn`): a second one waits for it instead of pausing again. */
  private interrupting: Promise<void> | undefined;

  /** When its session is renewed; when its CLI last worked, and when the person last spoke or was answered. */
  private readonly context: OrchestratorContext;
  private activeAt: number | undefined;
  private personAt: number | undefined;
  /** The running turn began a new topic (`topicBegan`); how full its context was when that turn ended. */
  private newTopic = false;
  private topicUsed: number | undefined;
  /** The person holds push-to-talk or is mid-sentence (voice in). */
  private talking = false;

  /** Bypass all permissions as last seen (`settingsChanged` compares). */
  private bypass: boolean;

  /** Its new agent is being started (`replace`): `from` is the one it takes over from. */
  private replacing: { from: AgentSummary; done: Promise<void> } | undefined;
  /** The agent whose session cannot switch to the model in Settings: a new one takes over. */
  private refused: string | undefined;
  /** The CLI, model and effort a new agent could not be started with: another choice tries again by itself. */
  private failedWith: string | undefined;
  /** The person's words its CLI was sent but has not shown yet: a launch that failed holds them, and a new agent gets them. */
  private undelivered: Pending[] = [];
  /** Words a stop dropped while no window was open to take them back. */
  private returning: Pending[] = [];

  /** Native dialogs of its commands that wait for the person now. */
  private dialogs = 0;

  constructor(private readonly d: OrchestratorDeps) {
    this.bypass = d.settings().orchestrator.bypassApprovals;
    this.context = new OrchestratorContext({
      facts: () => this.renewalFacts(),
      renew: () => this.renewSession(),
      over: () => this.renewalOver(),
      track: ({ reason, used, ok }) => d.track?.('orchestrator_session_renewed', { reason, before: contextBucket(used), ok }),
      log: (message, detail) => d.log?.(message, detail),
      now: () => this.now(),
      ...(d.renewal ? { limits: d.renewal } : {}),
    });
  }

  /** A native dialog of a command it ran opened: its status says so until the returned function is called. */
  dialogOpened(): () => void {
    this.dialogs++;
    this.publish();
    return () => {
      this.dialogs--;
      this.publish();
    };
  }

  /** Its agent, if it has one (its transcript). */
  get id(): string | undefined {
    return this.current()?.id;
  }

  status(): OrchestratorStatus {
    const o = this.d.settings().orchestrator;
    const a = this.current();
    const state = this.state(a);
    const error = state === 'error' ? (this.error ?? a?.error) : undefined;
    const stopKind = state === 'error' ? this.stopKind(a) : undefined;
    return {
      state,
      ...(a ? { agentId: a.id } : {}),
      voiceMode: o.voiceMode,
      presentation: o.presentation,
      realtimeKeys: this.d.realtimeKeys?.() ?? { 'openai-realtime': false, 'gemini-live': false },
      ...(error ? { error: error.slice(0, 2000) } : {}),
      ...(stopKind ? { stopKind } : {}),
      ...(stopKind === 'plan-limit' && a?.rateLimitResetAt !== undefined ? { limitResetAt: a.rateLimitResetAt } : {}),
      ...(this.pending.length ? { waiting: this.pending.slice(-ORCHESTRATOR_WAITING_MAX).map((p) => shownText(p.text)) } : {}),
      ...(this.dialogs ? { dialog: true as const } : {}),
    };
  }

  /**
   * Start it, or bring back the one it has; two calls at once start one agent. `byPerson`: the person asked for it
   * (Start again, the switch in Settings). Only then does one its plan limit stopped go on (hard rule 6).
   */
  async start(opts: { byPerson?: boolean } = {}): Promise<OrchestratorStatus> {
    // Stopped while it was being started again: that start ends first, then this one brings it back.
    if (this.reviving && !this.on) await this.starting?.catch(() => undefined);
    this.starting ??= this.doStart(opts.byPerson ?? false).finally(() => (this.starting = undefined));
    await this.starting;
    return this.status();
  }

  /** Stop its CLI (the session stays resumable; the next start resumes it). Words still waiting go back to the text box. */
  async stop(): Promise<OrchestratorStatus> {
    const a = this.current();
    // Being started again after an error (`reviving`), it still reads `error`: stopped too.
    const stopping = a !== undefined && (this.reviving || !ENDED.has(a.status));
    // Stopping it also drops what the supervisor still holds for it; one that already ended keeps that for its next start.
    const dropped = [...(stopping ? this.undelivered.filter((p) => !p.first) : []), ...this.pending];
    this.on = false;
    this.pending = [];
    this.undelivered = [];
    this.giveBack(dropped);
    this.turn = undefined;
    this.noticeTurn = undefined;
    this.turnOver = false;
    this.clearRestart();
    this.clearNudge();
    if (this.agentId) this.dropNudge(this.agentId);
    this.d.confirmations?.cancelAll();
    try {
      if (stopping) await this.d.supervisor.stop(a.id);
    } finally {
      this.d.clearResults?.();
    }
    this.publish();
    return this.status();
  }

  /**
   * One request from the person (a final voice transcript or the chat box), as their message. Starts it when it is
   * off. While a turn runs, the words wait for the next turn; a bare "stop" or "cancel" ends the turn instead.
   * A typed one also turns the switch in Settings on. `tab`: the browser tab it came from (web mode); `sender`: the
   * window it was typed in (desktop).
   */
  async send(text: string, source: OrchestratorSource, tab?: string, sender?: number): Promise<void> {
    // Never cut: a long dictation can be longer than `ORCHESTRATOR_SEND_MAX`, what one `orchestrator.send` carries.
    const words = text.trim();
    if (!words) return;
    this.personAt = this.now();
    const interrupting = isOrchestratorInterrupt(words);
    // "stop" / "cancel" always stops what it is saying, whatever else the words do.
    if (interrupting) this.d.voice?.stop(source === 'voice' ? 'voice' : 'button');
    // "No", "stop", "wait" while a countdown runs: cancelled here. Words that only cancel go no further (a bare
    // "stop" must not end the turn that waits for the countdown's outcome); anything more waits for the next turn.
    if (this.d.confirmations && heardWhileCounting(this.d.confirmations, words)) return;
    const a = this.current();
    if (a && this.on && interrupting) {
      // Also when only its background subagents run (its turn is over): "stop" ends them too.
      if (BUSY.has(a.status)) await this.interrupt(a.id);
      else this.dropHeldWords();
      return;
    }
    // Read before the start: a switch the person turns off while it starts stays off. Typed words only: a dictation
    // can come in after the person turned it off.
    const turnOn = source === 'text' && !this.d.settings().orchestrator.enabled;
    this.d.drive?.newRequest();
    const request: Pending = { text: words, source, tab, sender };
    this.pending.push(request);
    if (this.turn && a && this.working(a)) this.turn.waited = true;
    // Heard: a short earcon before the model answers.
    if (source === 'voice') this.d.voice?.ack();
    if (!a || !this.on || ENDED.has(a.status)) {
      try {
        await this.start();
      } catch (err) {
        // The text box keeps what it could not send: held here too, the words would come twice.
        if (source === 'text') this.pending = this.pending.filter((p) => p !== request);
        throw err;
      }
      if (turnOn) this.turnOn();
      return;
    }
    if (turnOn) this.turnOn();
    this.flush();
    this.armNudge();
    this.publish();
  }

  /**
   * Esc twice (or its Stop button): stop speaking at once and end the running turn (pause, then resume: back to
   * idle); the words that waited go back to the text box (`giveBack`). Never starts an orchestrator that is off.
   */
  async interruptTurn(by: 'esc' | 'button'): Promise<void> {
    this.d.voice?.stop(by);
    const a = this.current();
    // Esc twice reaches both voice out and drive mode's banner: one interrupt, not two pause/resume pairs at once.
    // Also when only its background subagents run: they end with it.
    if (a && this.on && BUSY.has(a.status)) {
      this.interrupting ??= this.interrupt(a.id).finally(() => (this.interrupting = undefined));
      await this.interrupting;
    } else this.dropHeldWords();
  }

  /** The running turn began a new topic (OrchestratorTopicsService): its session may be renewed once it ended. */
  topicBegan(): void {
    this.newTopic = true;
  }

  /** The person started or stopped talking (voice in): its session is not renewed meanwhile. */
  setTalking(on: boolean): void {
    if (on === this.talking) return;
    this.talking = on;
    this.personAt = this.now();
    this.context.changed();
  }

  /** `supervisor.on('summary')`: its state, and the words that waited go out once its turn is over. */
  onSummary(s: AgentSummary): void {
    if (s.kind !== 'orchestrator') return;
    // The new agent that takes over, seen before its start returned: from here on its events count.
    const from = this.replacing?.from;
    if (from && s.id !== from.id && s.createdAt >= from.createdAt) this.agentId = s.id;
    if (s.id !== this.current()?.id) return;
    this.lastStatus = s.status;
    // Stopped here or in Focus, or its CLI ended.
    if (ENDED.has(s.status)) this.d.clearResults?.();
    if (s.status !== 'running') this.turnOver = false;
    if (!this.working(s)) this.d.drive?.turnEnded();
    this.flush();
    this.observe();
    this.publish();
    this.context.changed();
  }

  /** `supervisor.on('event')`: tool calls and replies to the window, turn telemetry, and a restart when its CLI exits. */
  onEvent(e: AgentEvent): void {
    if (e.agentId !== this.agentId) return;
    if (e.type === 'exit') return this.onExit();
    if (e.type === 'session-renewed') return this.onRenewed(e.agentId);
    if (e.parentToolUseId) return;
    // By its text: the CLI writes user lines of its own ("[Request interrupted by user]").
    if (e.type === 'user-text' && this.undelivered.length) this.undelivered = this.undelivered.filter((p) => !e.text.includes(p.text));
    if (e.type === 'error') this.errorCode = e.code;
    else if (e.type === 'result' && !e.isError) this.errorCode = undefined;
    // A call read its context, so its cache is warm. Starting its CLI again (`init`) reads nothing.
    if (e.type === 'assistant-text' || e.type === 'tool-use' || e.type === 'usage' || e.type === 'result') this.activeAt = this.now();
    // The CLI started a turn of its own (a background subagent's report woke it): under way again.
    if (this.turnOver && (e.type === 'init' || e.type === 'assistant-text' || e.type === 'tool-use')) {
      this.turnOver = false;
      this.observe();
      this.publish();
    }
    if (e.type === 'tool-use') {
      if (this.turn) this.turn.tools++;
      if (this.noticeTurn) this.noticeTurn.tools++;
      this.d.emit({ kind: 'activity', text: toolLine(e.name, e.input) });
    } else if (e.type === 'assistant-text' && e.text.trim() && !isOrchestratorQuietReply(e.text)) {
      // A reply of only NOTHING_TO_SAY (an event notice not worth saying aloud) is neither shown nor spoken.
      this.lastReply = e.text;
      this.d.emit({ kind: 'reply', text: e.text.slice(0, ORCHESTRATOR_SEND_MAX), speak: this.speaks() });
    } else if (e.type === 'result' && !e.localCommand) {
      const t = this.turn;
      if (this.newTopic) this.topicUsed = this.current()?.contextUsed;
      this.newTopic = false;
      // It is the person's move now.
      if (t) this.personAt = this.now();
      if (t) this.d.track?.('orchestrator_turn', { source: t.source, tools: countBucket(t.tools), ...(t.waited ? { waited: true } : {}), ...(t.nudged ? { nudged: true } : {}), ...this.contextProp() });
      // A failed turn that said nothing (a rate limit) did not choose to stay quiet: it is not counted.
      const told = this.lastReply.trim() !== '';
      if (this.noticeTurn && (told || !e.isError)) this.d.track?.('orchestrator_notice_turn', { ended: told ? 'told' : 'quiet', tools: countBucket(this.noticeTurn.tools), ...this.contextProp() });
      this.turn = undefined;
      this.noticeTurn = undefined;
      // Still `running` after its result: only background subagents run. The turn is over; words that waited go now.
      if (this.current()?.status === 'running') this.turnOver = true;
      // The final reply of a turn for the person or a notice (not oIDE's hello or restart note), when speak replies is on.
      const reply = this.lastReply;
      const speak = this.speakTurn;
      this.lastReply = '';
      this.speakTurn = false;
      if (speak && reply.trim()) void this.d.voice?.reply(reply).catch((err: unknown) => this.d.log?.('speaking the reply failed', (err as Error).message));
      if (this.turnOver) {
        this.d.drive?.turnEnded();
        this.flush();
        this.observe();
        this.publish();
        this.context.changed();
      }
    }
  }

  /**
   * True while a turn runs (or is about to) or the person's words wait for one: oIDE's event notices go out at most
   * every 20 s then (OrchestratorHeardService).
   */
  busy(): boolean {
    if (this.pending.length) return true;
    const a = this.on ? this.current() : undefined;
    return a !== undefined && this.working(a);
  }

  /**
   * True while the running turn was started by the person's words: false in a turn one of oIDE's notices or a
   * subagent's report woke, and in its hello. `cards_approve` and `oide_invoke` approve cards only in the person's own turn.
   */
  turnFromPerson(): boolean {
    return this.turn !== undefined;
  }

  /**
   * One of oIDE's notices (what happened, OrchestratorHeardService): mid-turn while a turn runs, held behind an open
   * prompt until it is answered (`supervisor.sendOrHold`); an idle orchestrator is woken with it as its next turn, so
   * it can tell the person unprompted (it takes no running slot). `off`: it is not running (off, starting, paused,
   * ended, restarting, its session being renewed): nothing was sent, the caller keeps it. An event notice that opens a
   * renewed session carries the handover note.
   */
  notify(msg: UserMessage): 'now' | 'held' | 'woke' | 'off' {
    const a = this.on && !this.error && !this.restartTimer && !this.replacing && !this.context.renewing ? this.current() : undefined;
    if (!a || ENDED.has(a.status) || a.status === 'paused' || a.status === 'queued' || a.status === 'starting' || a.status === 'rate-limited') return 'off';
    if (this.working(a)) return this.d.supervisor.sendOrHold(a.id, msg);
    // The person's words that waited go first, as their own turn; the notice rides behind them.
    if (this.pending.length) return this.d.supervisor.sendOrHold(a.id, msg);
    const over = this.turnOver;
    const turn = this.turn;
    // Before the send: the status it publishes on the way must read as a turn under way.
    this.turnOver = false;
    // This turn is the notice's: a turn of the person's that ended without a result (paused in Focus) is not it.
    this.turn = undefined;
    const noticeTurn = this.noticeTurn;
    this.noticeTurn = { tools: 0 };
    const isEvent = msg.kind === 'oide-notice' && msg.notice === 'event';
    const handover = isEvent ? this.d.handover?.pending(a.id) : undefined;
    try {
      this.d.supervisor.send(a.id, isEvent && handover?.block ? { ...msg, handover: handover.block } : msg);
      handover?.sent();
      this.lastReply = '';
      this.speakTurn = true;
      this.observe();
      this.d.voice?.turnStarted?.();
      return 'woke';
    } catch (err) {
      this.turnOver = over;
      this.turn = turn;
      this.noticeTurn = noticeTurn;
      this.d.log?.('orchestrator notice failed', (err as Error).message);
      return 'off';
    }
  }

  /**
   * Settings were saved. Bypass all permissions turned on or off: the next prompt and countdown read it by themselves; on,
   * its prompts that already wait are allowed too. Its mode and contract are read at launch, so its CLI starts again on
   * its session, now when idle, else when its turn ends. So does another model or effort; another CLI starts a new agent
   * then. One that is off takes them when it starts.
   */
  settingsChanged(): void {
    if (this.closed) return;
    const settings = this.d.settings();
    // The new agent could not be started, and the person picked something else.
    if (this.failedWith !== undefined && this.failedWith !== agentKey(settings)) {
      this.failedWith = undefined;
      void this.start().catch((err: unknown) => this.d.log?.('orchestrator start failed', (err as Error).message));
    } else if (this.on) this.takeSettings();
    const bypass = settings.orchestrator.bypassApprovals;
    if (bypass === this.bypass) return;
    this.bypass = bypass;
    if (bypass) this.d.supervisor.allowOrchestratorWaiting?.();
    const a = this.current();
    // One about to be replaced ends anyway; the new one starts with the new mode.
    if (a && !this.replacing && !this.replaceDue(a)) void this.d.supervisor.restartWhenIdle?.(a.id, modeFor(settings)).catch((err: unknown) => this.d.log?.('orchestrator restart failed', (err as Error).message));
  }

  /** Its agent was removed or archived: the next start starts another. */
  forget(agentId: string): void {
    if (agentId !== this.agentId) return;
    this.agentId = undefined;
    this.lastStatus = undefined;
    this.newTopic = false;
    this.topicUsed = undefined;
    this.d.clearResults?.();
    this.clearRestart();
    this.publish();
  }

  /** Quit: oIDE ends every CLI now, and none of those exits is a crash to recover from. */
  dispose(): void {
    this.closed = true;
    this.clearRestart();
    this.clearNudge();
    this.context.dispose();
  }

  // ------------------------------------------------------------------ internals

  /** The person's typed message reached it with the switch in Settings off: on now, and its panel says so once. */
  private turnOn(): void {
    // Stopped while it started, or another message turned it on meanwhile.
    if (!this.on || !this.d.turnOn || this.d.settings().orchestrator.enabled) return;
    try {
      this.d.turnOn();
    } catch (err) {
      this.d.log?.('turning the orchestrator on in Settings failed', (err as Error).message);
      return;
    }
    this.d.track?.('orchestrator_turned_on', {});
    this.d.emit({ kind: 'turned-on' });
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** What `decideRenewal` needs; undefined while it has no agent, or a supervisor that cannot renew. */
  private renewalFacts(): RenewalFacts | undefined {
    const a = this.current();
    if (!a || !this.d.supervisor.renewSession) return undefined;
    return { used: a.contextUsed, start: a.contextBaseline, activeAt: this.activeAt ?? a.updatedAt, personAt: this.personAt, topicUsed: this.topicUsed, holds: this.renewalHolds(a) };
  }

  private renewalHolds(a: AgentSummary): RenewalHold[] {
    // The CLI lists its live tasks; Codex and Antigravity show subagents that outlive a turn here only.
    const subagents = isRpcProvider(providerOf(a)) && a.subagents.some((s) => s.status === 'running' || s.status === 'needs-permission');
    const holds: Array<[RenewalHold, boolean]> = [
      ['prompt', a.status === 'needs-permission'],
      ['turn', this.working(a)],
      ['background', (a.status === 'running' && this.turnOver) || a.backgroundTasks > 0 || subagents],
      ['not-idle', !this.on || this.replacing !== undefined || this.error !== undefined || this.restartTimer !== undefined || (!RENEWABLE.has(a.status) && a.status !== 'running')],
      ['words', this.pending.length > 0],
      ['countdown', (this.d.confirmations?.pending ?? 0) > 0],
      ['drive', (this.d.drive?.state ?? 'off') !== 'off'],
      ['talking', this.talking],
    ];
    return holds.flatMap(([hold, on]) => (on ? [hold] : []));
  }

  private renewSession(): ReturnType<NonNullable<OrchestratorSupervisor['renewSession']>> {
    return this.d.supervisor.renewSession!(this.current()!.id);
  }

  /** Its context starts empty: the next message carries the note, and it was told nothing of the live state yet. */
  private onRenewed(agentId: string): void {
    this.topicUsed = undefined;
    this.d.clearResults?.();
    this.d.handover?.renewed(agentId);
    this.d.liveState?.started()(agentId);
  }

  /** Renewed or not: the words that waited meanwhile go out, then oIDE's notices. */
  private renewalOver(): void {
    this.flush();
    this.observe();
    this.publish();
    this.d.ready?.();
  }

  /**
   * "stop" or Esc with no turn to end (its session is renewed, a new agent takes over, its CLI starts again): the words
   * that wait go no further, and back to the text box.
   */
  private dropHeldWords(): void {
    if (!this.pending.length) return;
    const dropped = this.pending;
    this.pending = [];
    this.giveBack(dropped);
    this.publish();
  }

  /** Words a stop dropped before the orchestrator read them go back to the window each came from. Nothing sends them again. */
  private giveBack(words: Pending[]): void {
    if (!words.length) return;
    this.d.track?.('orchestrator_words_returned', { count: countBucket(words.length) });
    this.returning.push(...words);
    this.returnWords();
  }

  /** Hand over what a stop gave back; with no window open they wait for the next one that asks for the status. */
  returnWords(): void {
    const words = this.returning;
    this.returning = [];
    // By the window they reach, so that words from a closed one, or spoken ones, keep their place among the others.
    const byWindow = new Map<Pick<BrowserTab, 'emit'>, Pending[]>();
    for (const p of words) {
      const window = this.d.windowFor?.({ tab: p.tab, sender: p.sender });
      if (window) byWindow.set(window, [...(byWindow.get(window) ?? []), p]);
      else this.returning.push(p);
    }
    for (const [window, own] of byWindow) {
      if (!window.emit('orchestrator.event', { kind: 'returned', texts: own.map((p) => p.text) })) this.returning.push(...own);
    }
  }

  /** The orchestrator agent: the one it started or resumed, else the newest left from an earlier run. */
  private current(): AgentSummary | undefined {
    if (this.agentId) {
      const a = this.d.supervisor.get(this.agentId);
      if (a && !a.archived) return a;
      this.agentId = undefined;
    }
    const found = this.d.supervisor
      .list()
      .filter((a) => a.kind === 'orchestrator' && !a.archived)
      .sort((x, y) => y.createdAt - x.createdAt)[0];
    if (found) {
      this.agentId = found.id;
      this.lastStatus = found.status;
      // From an earlier run of oIDE: its last change then, read before a resume sets a new one.
      this.activeAt ??= found.updatedAt;
    }
    return found;
  }

  private async doStart(byPerson: boolean): Promise<void> {
    this.on = true;
    this.error = undefined;
    this.errorCode = undefined;
    // Load the voice now, so the first spoken line does not wait for it.
    void this.d.voice?.prewarm().catch(() => undefined);
    if (this.replacing) return this.replacing.done;
    const a = this.current();
    if (a) {
      // What was picked in Settings while it was off.
      const applying = this.applyModel(a);
      if (applying) await applying;
      if (this.replaceDue(a) && (a.status === 'stopped' || this.replaceable(a))) return this.replace(a);
      if (ENDED.has(a.status)) {
        try {
          // A CLI that is signed out reports that and stays up, and a resume leaves a live CLI as it is. Never `stop`: it
          // drops the words the supervisor holds because their launch failed.
          if (a.status === 'error' && this.d.supervisor.restartErrored) {
            this.reviving = true;
            await this.d.supervisor.restartErrored(a.id);
            // Stopped by the person meanwhile: it stays down, also when the last events of its turn hid that from the supervisor.
            if (!this.on) {
              await this.d.supervisor.stop(a.id);
              return;
            }
          } else await this.d.supervisor.resume(a.id);
        } catch (err) {
          // Its session cannot come back (its folder is gone): a new one takes over.
          this.d.log?.('orchestrator resume failed; starting a new one', (err as Error).message);
          this.agentId = undefined;
          this.reviving = false;
          await this.spawn();
          return;
        } finally {
          this.reviving = false;
        }
      } else if (byPerson && a.status === 'rate-limited' && !this.pending.length) {
        // Words that wait are its next turn (`flush`); without any, it carries on with what the limit cut off.
        this.lastReply = '';
        this.speakTurn = true;
        await this.d.supervisor.resume(a.id, { byPerson: true });
      }
      this.flush();
      this.publish();
      this.context.changed();
      return;
    }
    await this.spawn();
  }

  /** The CLI, model and effort in Settings, for the agent it has: at once when idle, else when its turn ends. */
  private takeSettings(): void {
    const a = this.replacing ? undefined : this.current();
    if (!a) return;
    const applying = this.applyModel(a);
    if (applying) void applying.then(() => this.replaceIfDue());
    else this.replaceIfDue();
  }

  /** True when its agent has to be replaced: that starts now, or once it is idle, and nothing goes to the old one. */
  private replaceIfDue(): boolean {
    const a = this.on && !this.replacing ? this.current() : undefined;
    if (!a || !this.replaceDue(a)) return false;
    if (this.replaceable(a)) void this.replace(a);
    return true;
  }

  /**
   * Another model or effort for its session; undefined when there is nothing to change (or its CLI changes). A session
   * that cannot switch to it (back to a CLI's own default, a custom model) is `refused`: a new agent takes over. Never rejects.
   */
  private applyModel(a: AgentSummary): Promise<void> | undefined {
    const settings = this.d.settings();
    const { provider, effort } = settings.orchestrator;
    const model = modelFor(settings);
    this.refused = undefined;
    const lead = this.d.supervisor.spec?.(a.id)?.strategy.lead;
    if (!lead || !this.d.supervisor.setModel || providerOf(a) !== provider || (lead.model === model && lead.effort === effort)) return undefined;
    const change = lead.model === model ? 'effort' : 'model';
    return this.d.supervisor.setModel(a.id, model, effort).then(
      () => this.d.track?.('orchestrator_agent_changed', { change, provider, new_session: false, ok: true }),
      (err: unknown) => {
        this.d.log?.('its session cannot switch to that model; a new one takes over', (err as Error).message);
        this.refused = a.id;
      },
    );
  }

  /** Settings ask for what this agent cannot become: another CLI, or a model its session cannot switch to. */
  private replaceDue(a: AgentSummary): boolean {
    return providerOf(a) !== this.d.settings().orchestrator.provider || this.refused === a.id;
  }

  /** No turn is cut short. Background work its turn left ends with it, so that is waited for until the person asks something. */
  private replaceable(a: AgentSummary): boolean {
    if (this.working(a) || a.status === 'paused' || a.status === 'stopped' || this.context.renewing) return false;
    return this.pending.length > 0 || !this.renewalHolds(a).includes('background');
  }

  /** Start a new agent with what Settings say now and stop this one. Never rejects: a start that failed is its `error`. */
  private replace(from: AgentSummary): Promise<void> {
    if (this.replacing) return this.replacing.done;
    const done = Promise.resolve()
      .then(() => this.startReplacement(from))
      .finally(() => {
        this.replacing = undefined;
        if (this.closed) return;
        // Settings may have changed again meanwhile.
        if (this.on) this.takeSettings();
        this.flush();
        this.observe();
        this.publish();
        this.context.changed();
      });
    this.replacing = { from, done };
    return done;
  }

  /**
   * The new agent first, so that a start that fails leaves the old one as it was. The person's words wait here until the
   * new CLI is up and idle, never in its first message: if it cannot start, they are still here. The thread is every
   * orchestrator agent's, so nothing of it moves.
   */
  private async startReplacement(from: AgentSummary): Promise<void> {
    const settings = this.d.settings();
    const { provider } = settings.orchestrator;
    const change = providerOf(from) === provider ? 'model' : 'cli';
    this.clearRestart();
    this.error = undefined;
    this.errorCode = undefined;
    this.failedWith = undefined;
    this.publish();
    // What the old one was sent and never got; its supervisor drops them when it is stopped.
    const undelivered = this.undelivered;
    this.undelivered = [];
    try {
      await this.spawn({ replaces: true });
    } catch (err) {
      this.undelivered = undelivered;
      this.error = (err as Error).message;
      this.failedWith = agentKey(settings);
      this.d.log?.('a new orchestrator agent could not be started', this.error);
      this.d.track?.('orchestrator_agent_changed', { change, provider, new_session: true, ok: false });
      return;
    }
    const id = this.agentId!;
    this.d.track?.('orchestrator_agent_changed', { change, provider, new_session: true, ok: true });
    this.d.handover?.renewed(id);
    this.d.clearResults?.();
    this.restarts = [];
    this.restartNote = false;
    this.turnOver = false;
    this.newTopic = false;
    this.topicUsed = undefined;
    this.activeAt = undefined;
    // Turned off meanwhile: the words go back to the text box, and the new one stays down too.
    if (this.on) this.pending.unshift(...undelivered.map((p) => ({ ...p, first: false })));
    else {
      this.giveBack(undelivered);
      await this.end(id);
    }
    void this.end(from.id);
  }

  private async end(agentId: string): Promise<void> {
    if (this.closed || this.d.supervisor.get(agentId)?.status === 'stopped') return;
    await this.d.supervisor.stop(agentId).catch((err: unknown) => this.d.log?.('stopping an orchestrator agent failed', (err as Error).message));
  }

  /** `replaces`: it takes over from another agent, so the words that wait go out after its hello, with the handover note. */
  private async spawn(opts: { replaces?: boolean } = {}): Promise<void> {
    const projectId = this.d.homeProject();
    if (!projectId) {
      this.on = false;
      throw new IpcError('Add a project first: the orchestrator works on your projects.', 'needs_project');
    }
    const settings = this.d.settings();
    const o = settings.orchestrator;
    // Its first message is what the person said (if anything waits), so the first turn answers them.
    const first = opts.replaces ? [] : this.takePending();
    this.undelivered = first.map((p) => ({ ...p, first: true }));
    const goal = first.length ? first.map((p) => p.text).join('\n\n') : ORCHESTRATOR_HELLO;
    const provider = o.provider;
    // A new conversation starts from the state now: only later changes are told.
    const told = this.d.liveState?.started();
    const a = await this.d
      .spawn({
        kind: 'orchestrator',
        ...(provider === 'claude' ? {} : { provider }),
        projectId,
        title: 'Orchestrator',
        goal,
        workIn: 'artifact-folder',
        mode: modeFor(settings),
        strategy: { kind: 'single', lead: { model: modelFor(settings), effort: o.effort } },
        context: [],
        techniques: [],
        extensions: [],
      })
      .catch((err: unknown) => {
        this.pending.unshift(...first);
        this.undelivered = [];
        this.on = false;
        throw err;
      });
    told?.(a.id);
    this.agentId = a.id;
    this.lastStatus = a.status;
    this.turn = first.length ? { source: first[first.length - 1]!.source, tools: 0 } : undefined;
    this.noticeTurn = undefined;
    this.lastReply = '';
    this.speakTurn = first.length > 0;
    this.d.track?.('orchestrator_started', { provider, voice_mode: o.voiceMode, presentation: o.presentation, bypass_approvals: o.bypassApprovals });
    this.publish();
  }

  /**
   * A turn is under way (or about to be): its status says so, unless its CLI ended the turn and only background
   * subagents keep it `running` (`turnOver`).
   */
  private working(a: AgentSummary): boolean {
    return BUSY.has(a.status) && !(a.status === 'running' && this.turnOver && a.id === this.agentId);
  }

  /** How full its context is, as a bucket (telemetry); nothing before its CLI reported it. */
  private contextProp(): { context?: ContextBucket } {
    const used = this.current()?.contextUsed;
    return used ? { context: contextBucket(used) } : {};
  }

  /** Notes when a turn begins (each gets one nudge) and ends (no nudge). */
  private observe(): void {
    const a = this.on ? this.current() : undefined;
    const working = a !== undefined && this.working(a);
    if (working && !this.wasWorking) {
      this.turnStartedAt = this.now();
      this.nudged = false;
    }
    this.wasWorking = working;
    if (!working) this.clearNudge();
    else this.armNudge();
  }

  /** While a turn runs and the person's words wait: one nudge, once the turn is `nudgeMs` old. */
  private armNudge(): void {
    if (this.nudged || this.nudgeTimer || !this.pending.length || !this.wasWorking) return;
    const now = this.now();
    const delay = Math.max(0, this.turnStartedAt + (this.d.nudgeMs ?? ORCHESTRATOR_TURN_NUDGE_MS) - now);
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = undefined;
      this.nudge();
    }, delay);
    this.nudgeTimer.unref?.();
  }

  private nudge(): void {
    const a = this.on ? this.current() : undefined;
    if (this.nudged || !a || !this.pending.length || !this.working(a)) return;
    this.nudged = true;
    if (this.turn) this.turn.nudged = true;
    try {
      // Mid-turn to a running turn; held behind an open prompt until it is answered (never a turn of its own).
      this.d.supervisor.sendOrHold(a.id, { kind: 'oide-notice', notice: 'waiting' });
    } catch (err) {
      this.d.log?.('orchestrator nudge failed', (err as Error).message);
    }
  }

  /** Drop a nudge the supervisor still holds (behind an open prompt): the words it was about are gone or went out. */
  private dropNudge(agentId: string): void {
    if (!this.nudged) return;
    this.d.supervisor.dropHeld?.(agentId, (m) => m.kind === 'oide-notice' && m.notice === 'waiting');
  }

  private clearNudge(): void {
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.nudgeTimer = undefined;
  }

  /**
   * The words that go out next, whole: as many of the waiting requests as one message (or a first message, the agent's
   * goal) holds. Any left over wait for the turn after it. Their request starts now: drive mode moves the tab the last
   * of them was asked in.
   */
  private takePending(): Pending[] {
    let size = 0;
    let n = 0;
    for (const p of this.pending) {
      size += p.text.length + 2;
      if (n > 0 && size > AGENT_GOAL_MAX) break;
      n++;
    }
    const batch = this.pending.splice(0, n);
    if (batch.length) this.d.drive?.requestStarted?.(batch[batch.length - 1]!.tab);
    return batch;
  }

  /** The words that waited go out as one message, once no turn runs; to a new agent when Settings ask for one (`replace`). */
  private flush(): void {
    // While its session is renewed they wait here: the supervisor would hand them over without the note.
    if (!this.on || this.replacing || this.context.renewing || this.replaceIfDue() || !this.pending.length) return;
    const a = this.current();
    if (!a || this.working(a) || ENDED.has(a.status) || a.status === 'paused') return;
    const batch = this.takePending();
    // The words go out now: a nudge still held behind a prompt (the turn ended without it) no longer applies.
    this.dropNudge(a.id);
    const words = batch.map((p) => p.text).join('\n\n');
    const handover = this.d.handover?.pending(a.id);
    const changes = this.d.liveState?.changes(a.id);
    const kept = this.d.keptEvents?.();
    // oIDE's own lines first; they never cut the person's words short. A new session was never "started again".
    const text = [...(handover?.block ? [handover.block] : this.restartNote ? [ORCHESTRATOR_RESTART_NOTE] : []), ...(changes?.block ? [changes.block] : []), ...(kept?.block ? [kept.block] : []), words].join('\n\n');
    this.restartNote = false;
    this.turn = { source: batch[batch.length - 1]!.source, tools: 0 };
    this.noticeTurn = undefined;
    this.lastReply = '';
    this.speakTurn = true;
    // An earlier send that failed is over; this one reports its own.
    this.error = undefined;
    const over = this.turnOver;
    // Before the send: the status it publishes on the way must read as a turn under way (drive mode keeps its drive).
    this.turnOver = false;
    // A reply still held for the voice model (voice setup) is no longer the latest: it is not spoken.
    this.d.voice?.turnStarted?.();
    const undelivered = this.undelivered;
    this.undelivered = [...undelivered, ...batch];
    try {
      // An idle orchestrator wakes at once (it takes no running slot); one with no process resumes its session. One
      // whose turn ended with background subagents still running reads them at once as its next turn.
      this.d.supervisor.send(a.id, { kind: 'text', text });
      // Told only now: after a failed send the note, the changes and the kept events come again.
      handover?.sent();
      changes?.sent();
      kept?.sent();
      this.observe();
    } catch (err) {
      this.turnOver = over;
      this.undelivered = undelivered;
      this.pending.unshift(...batch);
      this.turn = undefined;
      this.error = (err as Error).message;
      this.d.log?.('orchestrator send failed', this.error);
    }
  }

  /** "stop" / "cancel": end the running turn and go back to idle; what waited goes back to the text box, not out. */
  private async interrupt(agentId: string): Promise<void> {
    // Not `undelivered`: the supervisor has those, and they still go out.
    const dropped = this.pending;
    this.pending = [];
    this.giveBack(dropped);
    this.undelivered = [];
    this.turn = undefined;
    this.noticeTurn = undefined;
    this.clearNudge();
    // Nothing waits any more: a nudge held behind a prompt must not reach it with the next message.
    this.dropNudge(agentId);
    // What it says before the interrupt lands is not spoken.
    this.speakTurn = false;
    this.lastReply = '';
    await this.d.supervisor.pause(agentId);
    await this.d.supervisor.resume(agentId);
  }

  private onExit(): void {
    const before = this.lastStatus;
    const a = this.current();
    // Stopped or paused on purpose (here, or the person in Focus), or off: it stays down.
    if (this.closed || !this.on || !a || before === 'stopped' || before === 'paused') return;
    // Ended to start again with other settings: the supervisor brings it back.
    if (this.d.supervisor.isRestarting?.(a.id)) return;
    // A rate limit is not retried (hard rule 6): the person's next request tries again.
    if (a.status === 'rate-limited') return;
    const now = this.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.restarts.length >= RESTART_LIMIT) {
      this.error = `The orchestrator's CLI exited ${RESTART_LIMIT} times in a few minutes${a.error ? `: ${a.error}` : ''}. Start it again when the problem is fixed.`;
      this.on = false;
      this.publish();
      return;
    }
    this.restarts.push(now);
    this.restartNote = true;
    this.turn = undefined;
    this.noticeTurn = undefined;
    this.turnOver = false;
    this.clearRestart();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      const cur = this.current();
      if (!this.on || !cur || cur.id !== a.id || BUSY.has(cur.status)) return;
      void this.d.supervisor.resume(cur.id).catch((err: unknown) => {
        this.error = (err as Error).message;
        this.publish();
      });
    }, this.d.restartDelayMs ?? 2000);
    this.restartTimer.unref?.();
  }

  private clearRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
  }

  private state(a: AgentSummary | undefined): OrchestratorState {
    if (this.error) return 'error';
    if (!this.on) return 'off';
    if (!a || this.restartTimer || this.reviving || this.replacing) return 'starting';
    switch (a.status) {
      case 'queued':
      case 'starting':
        return 'starting';
      case 'running':
        return this.working(a) ? 'working' : 'idle';
      case 'needs-permission':
        return 'needs-you';
      case 'error':
      case 'rate-limited':
        return 'error';
      case 'stopped':
        return 'off';
      default:
        return 'idle';
    }
  }

  /** Why it stopped, in the state `error`. */
  private stopKind(a: AgentSummary | undefined): OrchestratorStopKind {
    if (!this.error && a?.status === 'rate-limited') return 'plan-limit';
    if (this.errorCode === 'auth') return 'signed-out';
    if (this.errorCode === 'spawn' && a && this.d.cliFound?.(providerOf(a)) === false) return 'cli-missing';
    return 'error';
  }

  /** Push the status when it changed. */
  private publish(): void {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastState) return;
    this.lastState = key;
    this.d.emit({ kind: 'status', status });
  }

  /**
   * Replies are spoken with a cloud voice, or with Kokoro when speak replies is on and a voice is picked; never while
   * notifications are paused (Do not disturb).
   */
  private speaks(): boolean {
    const { orchestrator: o, agents } = this.d.settings();
    if (notificationsPausedUntil(agents.notifications, this.d.now?.()) !== undefined) return false;
    return o.voiceMode !== 'local' || (o.speakReplies && o.voice !== null);
  }
}

/**
 * Its permission mode: the CLI's default in Settings, never Bypass (the person approves its actions). With Bypass all
 * permissions on, `default`: every ask then reaches oIDE, which allows it, and Auto mode cannot block a call before that.
 */
function modeFor(settings: Settings): PermissionMode {
  if (settings.orchestrator.bypassApprovals) return 'default';
  const p = settings.orchestrator.provider;
  const mode = p === 'codex' ? settings.codex.defaultMode : p === 'antigravity' ? settings.antigravity.defaultMode : settings.claude.defaultMode;
  return mode === 'bypassPermissions' ? 'default' : mode;
}

const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus', 'fable']);

/** Its model: Settings › Orchestrator's; a Claude alias on another CLI falls back to that CLI's default model. */
function modelFor(settings: Settings): string {
  const { provider, model } = settings.orchestrator;
  if (provider === 'claude' || !CLAUDE_ALIASES.has(model)) return model;
  return provider === 'codex' ? (settings.codex.defaultModel ?? CODEX_DEFAULT_MODEL) : (settings.antigravity.defaultModel ?? AGY_DEFAULT_MODEL);
}

/** What its agent runs on, to tell one choice in Settings from another. */
function agentKey(settings: Settings): string {
  return JSON.stringify([settings.orchestrator.provider, modelFor(settings), settings.orchestrator.effort]);
}

/** One tool call as a short line: its name without the MCP prefix, and the command an `oide_invoke` runs. Never its input. */
export function toolLine(name: string, input: unknown): string {
  const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/^mcp_oide_/, '');
  const command = input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  const line = /oide_invoke$/.test(short) && typeof command === 'string' && /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/.test(command) ? `${short} ${command}` : short;
  return line.slice(0, ORCHESTRATOR_ACTIVITY_MAX);
}
