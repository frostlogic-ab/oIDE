import { randomUUID } from 'node:crypto';
import {
  askedQuestions,
  ASK_USER_QUESTION_TOOL,
  CANCELLED_APPROVAL_MESSAGE,
  CONFIRM_LABEL_MAX,
  EXIT_PLAN_TOOL,
  hasCancelWord,
  isOrchestratorCancelOnly,
  LISTED_COMMAND_MAX,
  NO_UI_APPROVAL_MESSAGE,
  ORCHESTRATOR_CONFIRM_SECONDS,
  promptConfirmLabel,
  wholeCommand,
  type AgentSummary,
  type ListedPrompt,
  type OrchestratorConfirmAction,
  type OrchestratorConfirmationResult,
  type OrchestratorConfirmFor,
  type OrchestratorConfirmOutcome,
  type OrchestratorEvent,
  type PermissionAnswer,
  type PermissionRequest,
  type PromptAnswerInput,
  type PromptAnswerOutcome,
  type PromptKind,
} from '@oide/protocol';

/**
 * Voice approvals (ADR 0059 decision 8, wiki orchestrator.md › Voice approvals): the Freefall-style countdown in
 * front of every risky step the orchestrator takes, and the backend of its `prompts_list` / `prompt_answer` tools.
 *
 * A countdown (`ConfirmationService.confirm`) pushes `orchestrator.event` `confirm` (the window shows the pill and the
 * voice says the same line, or the caller's `spoken` one) and goes ahead when `confirmSeconds` run out. The pill's
 * Cancel or Esc, or a cancel word heard on the transcript (`hear`, matched here without a model turn), ends it `cancelled`; Now ends it `allowed` at
 * once. With no window and no voice session to show it, it ends `denied-no-ui` without waiting; when they went away
 * while it ran, it ends `denied-no-ui` instead of `allowed`. While notifications are
 * paused (Do not disturb) the line is not spoken, so only a window shows it. While the person has
 * Bypass all permissions on (`bypassApprovals`), none runs: it is `allowed` at once, with no pill, line or window.
 */

/** A countdown ended without an answer from the person: what it was for went away (an aborted call, a prompt answered elsewhere). */
export type ConfirmResult = OrchestratorConfirmOutcome | 'aborted';

export interface ConfirmationDeps {
  emit(e: OrchestratorEvent): void;
  /** Say a countdown's line aloud as it starts (voice out): the caller's `spoken` line, or the pill's label. */
  speak?(line: string): void;
  /** Settings › Orchestrator `confirmSeconds`. */
  seconds(): number;
  /** True while an oIDE window is open (web mode: while a browser tab is connected). */
  hasWindow(): boolean;
  /** Settings › Orchestrator `bypassApprovals`, read at every step: true skips the countdown. Unset: off. */
  bypass?(): boolean;
  /** Notifications are paused (Do not disturb): the line is not spoken, so a voice session alone does not show it. */
  paused?(): boolean;
  track?(props: { outcome: OrchestratorConfirmationResult; for: OrchestratorConfirmFor }): void;
}

interface OpenCountdown {
  for: OrchestratorConfirmFor;
  timer: ReturnType<typeof setTimeout>;
  finish(result: ConfirmResult): void;
}

export class ConfirmationService {
  private readonly open = new Map<string, OpenCountdown>();
  /** A voice session is listening (the voice-in card and the cloud realtime card set it). */
  private voice = false;

  constructor(private readonly d: ConfirmationDeps) {}

  /** How many countdowns run now. */
  get pending(): number {
    return this.open.size;
  }

  /** The voice-in card (or the cloud realtime card) says whether a voice session can say the line and hear a cancel word. */
  setVoiceSession(active: boolean): void {
    this.voice = active;
  }

  /**
   * Run one countdown for `label` and resolve with how it ended. `spoken` is what the voice says when the pill's label
   * does not read well aloud (a list of cards). `command` is all of a shell command the pill shows under its label,
   * passed on as it is; the voice does not say it. `signal` ends it early as `aborted` (the pill goes away; no answer is
   * recorded).
   */
  confirm(req: { for: OrchestratorConfirmFor; label: string; spoken?: string; command?: string; signal?: AbortSignal }): Promise<ConfirmResult> {
    if (req.signal?.aborted) return Promise.resolve('aborted');
    if (this.d.bypass?.() === true) {
      this.d.track?.({ outcome: 'skipped', for: req.for });
      return Promise.resolve('allowed');
    }
    if (!this.presentable()) {
      this.d.track?.({ outcome: 'denied-no-ui', for: req.for });
      return Promise.resolve('denied-no-ui');
    }
    const id = `confirm-${randomUUID()}`;
    const seconds = clampSeconds(this.d.seconds());
    const label = req.label.trim().replace(/\s+/g, ' ').slice(0, CONFIRM_LABEL_MAX);
    return new Promise<ConfirmResult>((resolve) => {
      const onAbort = () => finish('aborted');
      const finish = (result: ConfirmResult) => {
        const c = this.open.get(id);
        if (!c) return;
        this.open.delete(id);
        clearTimeout(c.timer);
        req.signal?.removeEventListener('abort', onAbort);
        this.d.emit({ kind: 'confirm-ended', id, outcome: result === 'aborted' ? 'cancelled' : result });
        if (result !== 'aborted') this.d.track?.({ outcome: result, for: req.for });
        resolve(result);
      };
      // Asked again at the end: the last window (or browser tab) may have gone, the voice session ended or a pause cut
      // the spoken line meanwhile, and then nobody could see, hear or cancel it.
      const timer = setTimeout(() => finish(this.presentable() ? 'allowed' : 'denied-no-ui'), seconds * 1000);
      this.open.set(id, { for: req.for, timer, finish });
      req.signal?.addEventListener('abort', onAbort, { once: true });
      this.d.emit({ kind: 'confirm', id, for: req.for, label, ...(req.command ? { command: req.command } : {}), seconds });
      this.d.speak?.(req.spoken ?? label);
    });
  }

  /** Someone can see the pill (a window or browser tab is open) or hear the line (a voice session, not paused). */
  private presentable(): boolean {
    return this.d.hasWindow() || (this.voice && !this.d.paused?.());
  }

  /** The pill: Cancel (or Esc) or Now, for the exact open countdown id. False when no such countdown runs. */
  answer(id: string, action: OrchestratorConfirmAction): boolean {
    const c = this.open.get(id);
    if (!c) return false;
    c.finish(action === 'now' ? 'allowed' : 'cancelled');
    return true;
  }

  /** Cancel every running countdown (a spoken cancel word, the orchestrator stopped). How many were cancelled. */
  cancelAll(): number {
    const all = [...this.open.values()];
    for (const c of all) c.finish('cancelled');
    return all.length;
  }

  /**
   * A transcript from the person (final, or a partial one the voice layer passes on). When a countdown runs and the
   * words hold a cancel word ("cancel", "stop", "wait", "no"), every countdown is cancelled. True when it cancelled.
   */
  hear(transcript: string): boolean {
    if (!this.open.size || !hasCancelWord(transcript)) return false;
    this.cancelAll();
    return true;
  }

  /** Quit: nothing goes ahead unseen. */
  dispose(): void {
    this.cancelAll();
  }
}

function clampSeconds(s: number): number {
  const n = Number.isFinite(s) ? Math.round(s) : ORCHESTRATOR_CONFIRM_SECONDS.default;
  return Math.min(ORCHESTRATOR_CONFIRM_SECONDS.max, Math.max(ORCHESTRATOR_CONFIRM_SECONDS.min, n));
}

// ---------------------------------------------------------------------------------------------- prompts

/** oIDE's own prompt before an agent starts an agent (ADR 0027), named as the CLI would name the tool. */
const START_AGENT_TOOL = 'mcp__oide__agents_start';

/** What the prompts backend needs of the supervisor (`AgentsService.supervisor`). */
export interface ApprovalsSupervisor {
  list(): AgentSummary[];
  pendingPermissions(agentId: string): PermissionRequest[];
  answerPermission(agentId: string, answer: PermissionAnswer): Promise<boolean>;
}

/** What `prompt_answer` hands back: the outcome, and a line the orchestrator can say. */
export interface PromptAnswerResult {
  outcome: PromptAnswerOutcome;
}

/** Refused before any answer (unknown id, missing answers, Always not offered): the reason, for the orchestrator. */
export class PromptAnswerRefused extends Error {}

/**
 * `prompts_list` and `prompt_answer` (the orchestrator's MCP tools): every pending prompt of the other agents, and
 * answers to them. `deny` goes straight through; `allow` and `always` go through a countdown first, and a cancelled
 * or unseen countdown denies the prompt.
 */
export class PromptApprovals {
  /** Countdowns that run for a prompt: ended (`aborted`) when the prompt is answered elsewhere first. */
  private readonly waiting = new Map<string, AbortController>();

  constructor(
    private readonly d: {
      supervisor: ApprovalsSupervisor;
      confirmations: ConfirmationService;
      now?(): number;
    },
  ) {}

  list(): ListedPrompt[] {
    const now = this.d.now?.() ?? Date.now();
    const out: ListedPrompt[] = [];
    for (const [a, r] of this.pendingAll()) {
      const questions = askedQuestions(r);
      const command = wholeCommand(r.toolName, r.input);
      out.push({
        requestId: r.requestId,
        agentId: a.id,
        agent: a.title,
        kind: kindOf(r),
        summary: r.summary,
        ...(command ? { command: command.slice(0, LISTED_COMMAND_MAX) } : {}),
        ...(command && command.length > LISTED_COMMAND_MAX ? { commandNotShown: command.length - LISTED_COMMAND_MAX } : {}),
        toolName: r.toolName,
        ...(r.suggestedRule && kindOf(r) === 'permission' ? { suggestedRule: r.suggestedRule } : {}),
        ...(questions ? { questions: questions.map((q) => ({ question: q.question, options: q.options.map((o) => o.label), ...(q.multiSelect ? { multiSelect: true } : {}) })) } : {}),
        waitingMs: Math.max(0, now - r.createdAt),
      });
    }
    return out.sort((x, y) => y.waitingMs - x.waitingMs);
  }

  /** Answer one prompt. Throws `PromptAnswerRefused` with a reason the orchestrator can act on. */
  async answer(input: PromptAnswerInput, signal?: AbortSignal): Promise<PromptAnswerResult> {
    const found = this.find(input.requestId);
    if (!found) throw new PromptAnswerRefused(`No pending prompt has the id ${input.requestId}. Call prompts_list for the current ones.`);
    const [agent, req] = found;
    const kind = kindOf(req);
    if (input.decision === 'deny') {
      const ok = await this.d.supervisor.answerPermission(agent.id, { requestId: req.requestId, behavior: 'deny', message: 'Denied by the person, through the orchestrator.' });
      return { outcome: ok ? 'denied' : 'gone' };
    }
    if (input.decision === 'always' && (kind !== 'permission' || !req.suggestedRule)) {
      throw new PromptAnswerRefused('Always is not offered for this prompt. Use allow, or deny.');
    }
    let updatedInput: { answers: Record<string, string> } | undefined;
    if (kind === 'question') {
      const asked = new Set((askedQuestions(req) ?? []).map((q) => q.question));
      const answers = Object.fromEntries(Object.entries(input.answers ?? {}).filter(([q, a]) => asked.has(q) && a.trim()));
      if (!Object.keys(answers).length) throw new PromptAnswerRefused('This prompt asks questions: pass answers keyed by the exact question text (ask the person first), or deny to skip them.');
      updatedInput = { answers };
    }
    // The countdown: a misheard "yes" is never final.
    const abort = new AbortController();
    this.waiting.set(req.requestId, abort);
    const signals = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    let result: ConfirmResult;
    try {
      result = await this.d.confirmations.confirm({ for: 'permission', label: labelFor(input.decision, req, agent), command: wholeCommand(req.toolName, req.input), signal: signals });
    } finally {
      this.waiting.delete(req.requestId);
    }
    if (result === 'aborted') return { outcome: 'gone' };
    if (result !== 'allowed') {
      const message = result === 'cancelled' ? CANCELLED_APPROVAL_MESSAGE : NO_UI_APPROVAL_MESSAGE;
      await this.d.supervisor.answerPermission(agent.id, { requestId: req.requestId, behavior: 'deny', message });
      return { outcome: result };
    }
    const ok = await this.d.supervisor.answerPermission(agent.id, {
      requestId: req.requestId,
      behavior: 'allow',
      always: input.decision === 'always',
      ...(updatedInput ? { updatedInput } : {}),
    });
    if (!ok) return { outcome: 'gone' };
    return { outcome: input.decision === 'always' ? 'always' : 'allowed' };
  }

  /** `supervisor.on('event')` `permission-resolved`: a countdown for that prompt ends at once (it was answered elsewhere). */
  resolved(requestId: string): void {
    this.waiting.get(requestId)?.abort();
  }

  /** Every pending prompt of the other agents: the orchestrator's own are the person's to answer, never its own. */
  private *pendingAll(): Generator<[AgentSummary, PermissionRequest]> {
    for (const a of this.d.supervisor.list()) {
      if (a.archived || a.kind === 'orchestrator') continue;
      for (const r of this.d.supervisor.pendingPermissions(a.id)) yield [a, r];
    }
  }

  private find(requestId: string): [AgentSummary, PermissionRequest] | undefined {
    for (const pair of this.pendingAll()) if (pair[1].requestId === requestId) return pair;
    return undefined;
  }
}

function kindOf(r: Pick<PermissionRequest, 'toolName'>): PromptKind {
  if (r.toolName === ASK_USER_QUESTION_TOOL) return 'question';
  if (r.toolName === EXIT_PLAN_TOOL) return 'plan';
  if (r.toolName === START_AGENT_TOOL) return 'agent-start';
  return 'permission';
}

function labelFor(decision: 'allow' | 'always', r: PermissionRequest, agent: AgentSummary): string {
  const kind = kindOf(r);
  if (kind === 'question') return `Answer ${agent.title}'s questions`.slice(0, CONFIRM_LABEL_MAX);
  if (kind === 'plan') return `Approve ${agent.title}'s plan`.slice(0, CONFIRM_LABEL_MAX);
  return promptConfirmLabel(decision, r.summary, agent.title);
}

/**
 * A request from the person while a countdown runs: a cancel word cancels it here, with no model turn. Words that
 * only cancel ("no", "stop!", "wait wait") end there; anything more still goes to the orchestrator for its next turn.
 * True when the words were used up.
 */
export function heardWhileCounting(confirmations: Pick<ConfirmationService, 'hear'>, text: string): boolean {
  return confirmations.hear(text) && isOrchestratorCancelOnly(text);
}
