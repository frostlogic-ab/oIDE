import {
  AGY_DEFAULT_MODEL,
  CODEX_DEFAULT_MODEL,
  countBucket,
  isOrchestratorInterrupt,
  isOrchestratorQuietReply,
  ORCHESTRATOR_ACTIVITY_MAX,
  ORCHESTRATOR_HELLO,
  ORCHESTRATOR_RESTART_NOTE,
  ORCHESTRATOR_SEND_MAX,
  type AgentEvent,
  type AgentSpecInput,
  type AgentStatus,
  type AgentSummary,
  type OrchestratorEvent,
  type OrchestratorRealtimeProvider,
  type OrchestratorSource,
  type OrchestratorState,
  type OrchestratorStatus,
  type PermissionMode,
  type Settings,
  type UserMessage,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { VoiceOutService } from '../voice/voice-out.js';
import { heardWhileCounting, type ConfirmationService } from './orchestrator-approvals.js';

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
 *   "stop" or "cancel" ends the running turn instead.
 * - When its CLI exits on its own, it is started again (`--resume`) and its next message carries a short note; at most
 *   `RESTART_LIMIT` times in `RESTART_WINDOW_MS`, never after a rate limit (hard rule 6).
 * - `orchestrator.event` pushes its state, each tool call as a short line and its replies.
 * - Voice out (ADR 0061): the final reply of a turn the person asked for is spoken (its first sentences, when speak
 *   replies is on), a voice request plays the "heard you" earcon, and "stop" / "cancel" or `interrupt` (Esc twice)
 *   stop the speech as well as the turn.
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

/** What the service needs of the supervisor (`AgentsService.supervisor`). */
export interface OrchestratorSupervisor {
  list(): AgentSummary[];
  get(agentId: string): AgentSummary | undefined;
  send(agentId: string, msg: UserMessage): void;
  /** Mid-turn to a running agent, else held until its next message; never wakes it (`now` or `held`). */
  sendOrHold(agentId: string, msg: UserMessage): 'now' | 'held';
  stop(agentId: string): Promise<void>;
  pause(agentId: string): Promise<void>;
  resume(agentId: string): Promise<void>;
}

export interface OrchestratorDeps {
  supervisor: OrchestratorSupervisor;
  /** `AgentsService.spawnOrchestrator`: starts it in `<userData>/orchestrator/<agentId>`, with no running slot. */
  spawn(spec: AgentSpecInput & { kind: 'orchestrator' }): Promise<AgentSummary>;
  settings(): Settings;
  /** The project it is filed under (the agents table needs one): the most recently opened. Undefined: none yet. */
  homeProject(): string | undefined;
  /** Push `orchestrator.event` to the window. */
  emit(e: OrchestratorEvent): void;
  /** Whether a cloud realtime key is stored, per provider (the cloud realtime card stores them). */
  realtimeKeys?(): Record<OrchestratorRealtimeProvider, boolean>;
  track?(name: 'orchestrator_started' | 'orchestrator_turn', props: Record<string, unknown>): void;
  log?(message: string, detail?: unknown): void;
  /**
   * Voice approvals: a cancel word in the person's words cancels a running countdown here, with no model turn, and a
   * stop cancels every countdown.
   */
  confirmations?: Pick<ConfirmationService, 'hear' | 'cancelAll'>;
  /** Drive or background: each request from the person starts in the default mode; a turn's end ends the drive. */
  drive?: { newRequest(): void; turnEnded(): void };
  /** Voice out: speaks turn replies, the earcon for a voice request, and stops speaking on "stop" or Esc twice. */
  voice?: Pick<VoiceOutService, 'reply' | 'ack' | 'stop' | 'prewarm'> & Partial<Pick<VoiceOutService, 'turnStarted'>>;
  /** Wait before starting an exited CLI again (default 2 s; tests pass 0). */
  restartDelayMs?: number;
  now?(): number;
}

interface Pending {
  text: string;
  source: OrchestratorSource;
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
  /** The status last published for its agent: an exit compares with what it was doing before. */
  private lastStatus: AgentStatus | undefined;
  private lastState: string | undefined;
  /** The turn under way: where its request came from and its tool calls (telemetry). */
  private turn: { source: OrchestratorSource; tools: number } | undefined;
  /** The last reply text of the running turn (its main thread): spoken when the turn ends. */
  private lastReply = '';
  /** The running turn answers the person or one of oIDE's notices (not its hello or restart): its reply is spoken. */
  private speakTurn = false;

  /** An interrupt under way (`interruptTurn`): a second one waits for it instead of pausing again. */
  private interrupting: Promise<void> | undefined;

  constructor(private readonly d: OrchestratorDeps) {}

  /** Its agent, if it has one (its transcript). */
  get id(): string | undefined {
    return this.current()?.id;
  }

  status(): OrchestratorStatus {
    const o = this.d.settings().orchestrator;
    const a = this.current();
    const error = this.error ?? (a?.status === 'error' || a?.status === 'rate-limited' ? a.error : undefined);
    return {
      state: this.state(a),
      ...(a ? { agentId: a.id } : {}),
      voiceMode: o.voiceMode,
      presentation: o.presentation,
      realtimeKeys: this.d.realtimeKeys?.() ?? { 'openai-realtime': false, 'gemini-live': false },
      ...(error ? { error: error.slice(0, 2000) } : {}),
    };
  }

  /** Start it, or bring back the one it has; two calls at once start one agent. */
  async start(): Promise<OrchestratorStatus> {
    this.starting ??= this.doStart().finally(() => (this.starting = undefined));
    await this.starting;
    return this.status();
  }

  /** Stop its CLI (the session stays resumable; the next start resumes it). Words still waiting are dropped. */
  async stop(): Promise<OrchestratorStatus> {
    this.on = false;
    this.pending = [];
    this.turn = undefined;
    this.clearRestart();
    this.d.confirmations?.cancelAll();
    const a = this.current();
    if (a && !ENDED.has(a.status)) await this.d.supervisor.stop(a.id);
    this.publish();
    return this.status();
  }

  /**
   * One request from the person (a final voice transcript or the chat box), as their message. Starts it when it is
   * off. While a turn runs, the words wait for the next turn; a bare "stop" or "cancel" ends the turn instead.
   */
  async send(text: string, source: OrchestratorSource): Promise<void> {
    const words = text.trim().slice(0, ORCHESTRATOR_SEND_MAX);
    if (!words) return;
    const interrupting = isOrchestratorInterrupt(words);
    // "stop" / "cancel" always stops what it is saying, whatever else the words do.
    if (interrupting) this.d.voice?.stop(source === 'voice' ? 'voice' : 'button');
    // "No", "stop", "wait" while a countdown runs: cancelled here. Words that only cancel go no further (a bare
    // "stop" must not end the turn that waits for the countdown's outcome); anything more waits for the next turn.
    if (this.d.confirmations && heardWhileCounting(this.d.confirmations, words)) return;
    const a = this.current();
    if (a && this.on && interrupting) {
      if (BUSY.has(a.status)) await this.interrupt(a.id);
      return;
    }
    this.d.drive?.newRequest();
    this.pending.push({ text: words, source });
    // Heard: a short earcon before the model answers.
    if (source === 'voice') this.d.voice?.ack();
    if (!a || !this.on || ENDED.has(a.status)) {
      await this.start();
      return;
    }
    this.flush();
  }

  /**
   * Esc twice (or its Stop button): stop speaking at once and end the running turn (pause, then resume: back to
   * idle); the words that waited are dropped. Never starts an orchestrator that is off.
   */
  async interruptTurn(by: 'esc' | 'button'): Promise<void> {
    this.d.voice?.stop(by);
    const a = this.current();
    // Esc twice reaches both voice out and drive mode's banner: one interrupt, not two pause/resume pairs at once.
    if (a && this.on && BUSY.has(a.status)) {
      this.interrupting ??= this.interrupt(a.id).finally(() => (this.interrupting = undefined));
      await this.interrupting;
    }
  }

  /** `supervisor.on('summary')`: its state, and the words that waited go out once its turn is over. */
  onSummary(s: AgentSummary): void {
    if (s.kind !== 'orchestrator' || s.id !== this.current()?.id) return;
    this.lastStatus = s.status;
    if (!BUSY.has(s.status)) this.d.drive?.turnEnded();
    this.flush();
    this.publish();
  }

  /** `supervisor.on('event')`: tool calls and replies to the window, turn telemetry, and a restart when its CLI exits. */
  onEvent(e: AgentEvent): void {
    if (e.agentId !== this.agentId) return;
    if (e.type === 'exit') return this.onExit();
    if (e.parentToolUseId) return;
    if (e.type === 'tool-use') {
      if (this.turn) this.turn.tools++;
      this.d.emit({ kind: 'activity', text: toolLine(e.name, e.input) });
    } else if (e.type === 'assistant-text' && e.text.trim() && !isOrchestratorQuietReply(e.text)) {
      // A reply of only NOTHING_TO_SAY (an event notice not worth saying aloud) is neither shown nor spoken.
      this.lastReply = e.text;
      this.d.emit({ kind: 'reply', text: e.text.slice(0, ORCHESTRATOR_SEND_MAX), speak: this.speaks() });
    } else if (e.type === 'result' && !e.localCommand) {
      if (this.turn) this.d.track?.('orchestrator_turn', { source: this.turn.source, tools: countBucket(this.turn.tools) });
      this.turn = undefined;
      // The final reply of a turn for the person or a notice (not oIDE's hello or restart note), when speak replies is on.
      const reply = this.lastReply;
      const speak = this.speakTurn;
      this.lastReply = '';
      this.speakTurn = false;
      if (speak && reply.trim()) void this.d.voice?.reply(reply).catch((err: unknown) => this.d.log?.('speaking the reply failed', (err as Error).message));
    }
  }

  /**
   * True while a turn runs (or is about to) or the person's words wait for one: oIDE's event notices go out at most
   * every 20 s then (OrchestratorHeardService).
   */
  busy(): boolean {
    if (this.pending.length) return true;
    const a = this.on ? this.current() : undefined;
    return a !== undefined && BUSY.has(a.status);
  }

  /**
   * One of oIDE's notices (what happened, OrchestratorHeardService): mid-turn while a turn runs, held behind an open
   * prompt until it is answered (`supervisor.sendOrHold`); an idle orchestrator is woken with it as its next turn, so
   * it can tell the person unprompted (it takes no running slot). `off`: it is not running (off, starting, paused,
   * ended, restarting): nothing was sent, the caller keeps it.
   */
  notify(msg: UserMessage): 'now' | 'held' | 'woke' | 'off' {
    const a = this.on && !this.error && !this.restartTimer ? this.current() : undefined;
    if (!a || ENDED.has(a.status) || a.status === 'paused' || a.status === 'queued' || a.status === 'starting' || a.status === 'rate-limited') return 'off';
    if (BUSY.has(a.status)) return this.d.supervisor.sendOrHold(a.id, msg);
    // The person's words that waited go first, as their own turn; the notice rides behind them.
    if (this.pending.length) return this.d.supervisor.sendOrHold(a.id, msg);
    try {
      this.d.supervisor.send(a.id, msg);
      this.lastReply = '';
      this.speakTurn = true;
      this.d.voice?.turnStarted?.();
      return 'woke';
    } catch (err) {
      this.d.log?.('orchestrator notice failed', (err as Error).message);
      return 'off';
    }
  }

  /** Its agent was removed or archived: the next start starts another. */
  forget(agentId: string): void {
    if (agentId !== this.agentId) return;
    this.agentId = undefined;
    this.lastStatus = undefined;
    this.clearRestart();
    this.publish();
  }

  /** Quit: oIDE ends every CLI now, and none of those exits is a crash to recover from. */
  dispose(): void {
    this.closed = true;
    this.clearRestart();
  }

  // ------------------------------------------------------------------ internals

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
    }
    return found;
  }

  private async doStart(): Promise<void> {
    this.on = true;
    this.error = undefined;
    // Load the voice now, so the first spoken line does not wait for it.
    void this.d.voice?.prewarm().catch(() => undefined);
    const a = this.current();
    if (a) {
      if (ENDED.has(a.status)) {
        try {
          await this.d.supervisor.resume(a.id);
        } catch (err) {
          // Its session cannot come back (its folder is gone): a new one takes over.
          this.d.log?.('orchestrator resume failed; starting a new one', (err as Error).message);
          this.agentId = undefined;
          await this.spawn();
          return;
        }
      }
      this.flush();
      this.publish();
      return;
    }
    await this.spawn();
  }

  private async spawn(): Promise<void> {
    const projectId = this.d.homeProject();
    if (!projectId) {
      this.on = false;
      throw new IpcError('Add a project first: the orchestrator works on your projects.', 'needs_project');
    }
    const settings = this.d.settings();
    const o = settings.orchestrator;
    // Its first message is what the person said (if anything waits), so the first turn answers them.
    const first = this.pending.splice(0);
    const goal = first.length ? first.map((p) => p.text).join('\n\n') : ORCHESTRATOR_HELLO;
    const provider = o.provider;
    const a = await this.d
      .spawn({
        kind: 'orchestrator',
        ...(provider === 'claude' ? {} : { provider }),
        projectId,
        title: 'Orchestrator',
        goal: goal.slice(0, ORCHESTRATOR_SEND_MAX),
        workIn: 'artifact-folder',
        mode: modeFor(settings),
        strategy: { kind: 'single', lead: { model: modelFor(settings), effort: o.effort } },
        context: [],
        techniques: [],
        extensions: [],
      })
      .catch((err: unknown) => {
        this.pending.unshift(...first);
        this.on = false;
        throw err;
      });
    this.agentId = a.id;
    this.lastStatus = a.status;
    this.turn = first.length ? { source: first[first.length - 1]!.source, tools: 0 } : undefined;
    this.lastReply = '';
    this.speakTurn = first.length > 0;
    this.d.track?.('orchestrator_started', { provider, voice_mode: o.voiceMode, presentation: o.presentation });
    this.publish();
  }

  /** The words that waited go out as one message, once no turn runs. */
  private flush(): void {
    if (!this.on || !this.pending.length) return;
    const a = this.current();
    if (!a || BUSY.has(a.status) || ENDED.has(a.status) || a.status === 'paused') return;
    const batch = this.pending.splice(0);
    const text = [...(this.restartNote ? [ORCHESTRATOR_RESTART_NOTE] : []), ...batch.map((p) => p.text)].join('\n\n');
    this.restartNote = false;
    this.turn = { source: batch[batch.length - 1]!.source, tools: 0 };
    this.lastReply = '';
    this.speakTurn = true;
    // A reply still held for the voice model (voice setup) is no longer the latest: it is not spoken.
    this.d.voice?.turnStarted?.();
    try {
      // An idle orchestrator wakes at once (it takes no running slot); one with no process resumes its session.
      this.d.supervisor.send(a.id, { kind: 'text', text: text.slice(0, ORCHESTRATOR_SEND_MAX) });
    } catch (err) {
      this.pending.unshift(...batch);
      this.turn = undefined;
      this.error = (err as Error).message;
      this.d.log?.('orchestrator send failed', this.error);
    }
  }

  /** "stop" / "cancel": end the running turn and go back to idle; nothing that waited goes out. */
  private async interrupt(agentId: string): Promise<void> {
    this.pending = [];
    this.turn = undefined;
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
    // A rate limit is not retried (hard rule 6): the person's next request tries again.
    if (a.status === 'rate-limited') return;
    const now = this.d.now?.() ?? Date.now();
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
    if (!a || this.restartTimer) return 'starting';
    switch (a.status) {
      case 'queued':
      case 'starting':
        return 'starting';
      case 'running':
        return 'working';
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

  /** Push the status when it changed. */
  private publish(): void {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastState) return;
    this.lastState = key;
    this.d.emit({ kind: 'status', status });
  }

  /** Replies are spoken with a cloud voice, or with Kokoro when speak replies is on and a voice is picked. */
  private speaks(): boolean {
    const o = this.d.settings().orchestrator;
    return o.voiceMode !== 'local' || (o.speakReplies && o.voice !== null);
  }
}

/** Its permission mode: the CLI's default in Settings, never Bypass (the person approves its actions). */
function modeFor(settings: Settings): PermissionMode {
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

/** One tool call as a short line: its name without the MCP prefix, and the command an `oide_invoke` runs. Never its input. */
export function toolLine(name: string, input: unknown): string {
  const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/^mcp_oide_/, '');
  const command = input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  const line = /oide_invoke$/.test(short) && typeof command === 'string' && /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/.test(command) ? `${short} ${command}` : short;
  return line.slice(0, ORCHESTRATOR_ACTIVITY_MAX);
}
