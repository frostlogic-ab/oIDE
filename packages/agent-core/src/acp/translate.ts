import type { AgentEventDraft, PermissionMode, TodoItem, TokenUsage } from '@oide/protocol';
import { AcpSessionNotification, AcpUpdate, type AcpPromptResult, type AcpToolCall, type AcpUsage } from './schemas.js';

/**
 * ACP `session/update` notifications → oIDE's normalized agent events (ADR 0030). Stateful per
 * agent process: message and thought chunks are streamed as `partial` deltas and collected into one
 * `assistant-text` / `thinking` event when something else happens or the turn ends; a tool call
 * becomes one `tool-use` and, when it completes or fails, one `tool-result`.
 *
 * Every shape here was recorded from agy 1.5.20 (tools/agy-fixtures). Unknown update kinds are
 * logged and ignored, never thrown.
 */

/** agy's mode ids (session `modes.availableModes`, recorded on 1.5.20) ↔ oIDE's permission modes. */
const MODE_TO_AGY: Partial<Record<PermissionMode, string>> = {
  default: 'default',
  acceptEdits: 'accept-edits',
  auto: 'auto',
  plan: 'plan',
};
const AGY_TO_MODE: Record<string, PermissionMode> = Object.fromEntries(Object.entries(MODE_TO_AGY).map(([k, v]) => [v, k as PermissionMode]));

/** The agy mode id for an oIDE mode; Bypass has none (it is a launch flag, `--dangerously-skip-permissions`). */
export function agyModeId(mode: PermissionMode): string | undefined {
  return MODE_TO_AGY[mode];
}

/** The oIDE mode for an agy mode id, or undefined for one oIDE does not know. */
export function oideModeOf(agyMode: string | undefined): PermissionMode | undefined {
  return agyMode ? AGY_TO_MODE[agyMode] : undefined;
}

/** Token totals of a turn. Thought tokens are output the model produced, so they count as output. */
export function acpTokenUsage(u: AcpUsage | undefined): TokenUsage {
  return {
    input: Math.max(0, Math.round(u?.inputTokens ?? 0)),
    output: Math.max(0, Math.round((u?.outputTokens ?? 0) + (u?.thoughtTokens ?? 0))),
    cacheRead: Math.max(0, Math.round(u?.cachedReadTokens ?? 0)),
    cacheCreation: Math.max(0, Math.round(u?.cachedWriteTokens ?? 0)),
  };
}

const TOOL_RESULT_MAX = 50_000;

/** The text of a finished tool call: its content blocks, else its raw output. */
export function acpToolResultText(t: Pick<AcpToolCall, 'content' | 'rawOutput'>): string {
  const parts: string[] = [];
  for (const c of t.content ?? []) {
    if (c.type === 'content') {
      const inner = c.content as { type?: unknown; text?: unknown } | undefined;
      if (inner && typeof inner.text === 'string') parts.push(inner.text);
    } else if (c.type === 'diff' && c.path) {
      parts.push(`${c.oldText === undefined || c.oldText === null ? 'Wrote' : 'Edited'} ${c.path}`);
    }
  }
  let text = parts.join('\n');
  if (!text) {
    const raw = t.rawOutput;
    if (typeof raw === 'string') text = raw;
    else if (raw && typeof raw === 'object' && typeof (raw as { output?: unknown }).output === 'string') text = (raw as { output: string }).output;
    else if (raw !== undefined && raw !== null && !(typeof raw === 'object' && Object.keys(raw).length === 0)) text = JSON.stringify(raw);
  }
  return text.length > TOOL_RESULT_MAX ? `${text.slice(0, TOOL_RESULT_MAX)}…` : text;
}

const STEP_STATUS: Record<string, TodoItem['status']> = { done: 'completed', completed: 'completed', in_progress: 'in_progress', pending: 'pending' };

/** agy's plan tool `update_steps` (`args.steps: [{title, status}]`) → oIDE todos. */
export function stepsToTodos(input: unknown): TodoItem[] | undefined {
  const steps = (input as { steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(steps)) return undefined;
  const out: TodoItem[] = [];
  for (const s of steps) {
    if (!s || typeof s !== 'object') continue;
    const title = (s as { title?: unknown }).title;
    const status = (s as { status?: unknown }).status;
    if (typeof title !== 'string' || !title.trim()) continue;
    out.push({ content: title, status: (typeof status === 'string' && STEP_STATUS[status]) || 'pending' });
  }
  return out;
}

/** The tool name oIDE shows and matches rules on: agy's own name, else the ACP title. */
export function acpToolName(t: Pick<AcpToolCall, 'name' | 'title' | 'kind'>): string {
  return t.name?.trim() || t.title?.trim() || t.kind || 'tool';
}

/** The tool's input: agy's `rawInput` (the same as its `args`). */
export function acpToolInput(t: Pick<AcpToolCall, 'rawInput' | 'args'>): unknown {
  return t.rawInput ?? t.args ?? {};
}

/**
 * agy's own notice when the plan's quota is used up. agy 1.5.20 sends it as an ordinary message chunk
 * and ends the turn with `end_turn`, not as an error (recorded: real-quota.jsonl):
 * `\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 165h17m45s.\n`
 * The leading "⚠ " sets it apart from the model's own prose, and agy puts it last: it counts only when
 * nothing but whitespace (or more notices) follows it, so a model quoting it mid-text does not trip it.
 */
const QUOTA_LINE = /(?:^|\n)⚠ ([^\n]*\bquota reached\b[^\n]*)/gi;
const RESETS_IN = /\bResets in (?:(\d{1,6}) ?d ?)?(?:(\d{1,6}) ?h ?)?(?:(\d{1,6}) ?m ?)?(?:(\d{1,6}) ?s)?/i;

/** The last quota notice in `text` when nothing but whitespace follows it. */
function trailingNotice(text: string): RegExpExecArray | undefined {
  const m = [...text.matchAll(QUOTA_LINE)].at(-1);
  return m && text.slice(m.index + m[0].length).trim() === '' ? (m as RegExpExecArray) : undefined;
}

/** The quota notice ending agy's text, with the time until the quota resets when agy says it. */
export function agyQuotaNotice(text: string): { message: string; resetInMs?: number } | undefined {
  const m = trailingNotice(text);
  if (!m) return undefined;
  const message = m[1]!.trim();
  const r = RESETS_IN.exec(message);
  if (!r || !(r[1] || r[2] || r[3] || r[4])) return { message };
  const n = (i: number) => Number(r[i] ?? 0);
  return { message, resetInMs: (((n(1) * 24 + n(2)) * 60 + n(3)) * 60 + n(4)) * 1000 };
}

/** `text` without the quota notices that end it (oIDE shows a rate-limit row for them instead). */
export function withoutQuotaNotice(text: string): string {
  let out = text;
  for (let m = trailingNotice(out); m; m = trailingNotice(out)) out = out.slice(0, m.index);
  return out;
}

export interface TranslatorLog {
  (message: string, detail?: unknown): void;
}

export class AcpTranslator {
  private text = '';
  private thought = '';
  /** The last assistant text of the current turn (the result's text, for the has-a-question check). */
  private turnText = '';
  private readonly tools = new Map<string, { name: string; done: boolean }>();
  /** Tool calls of the current turn that have not finished yet. */
  private readonly openTools = new Set<string>();
  /** agy said the quota is used up during this turn. */
  private quota: { message: string; resetInMs?: number } | undefined;
  private commands: string | undefined;

  constructor(
    private readonly log?: TranslatorLog,
    private readonly now: () => number = Date.now,
  ) {}

  /** True while a tool call of this turn is still running (a turn agy started itself is not over then). */
  hasOpenTools(): boolean {
    return this.openTools.size > 0;
  }

  /**
   * True when an update is the agent at work: text, thoughts, a plan, or a tool call that has not
   * finished. Bookkeeping (`usage_update`, `session_info_update`…) and a late update for a tool call
   * that already finished are not.
   */
  isWork(params: unknown): boolean {
    const u = (params as { update?: { sessionUpdate?: unknown; toolCallId?: unknown; content?: { text?: unknown } } } | undefined)?.update;
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        return typeof u.content?.text === 'string' && u.content.text !== '';
      case 'plan':
        return true;
      case 'tool_call':
      case 'tool_call_update':
        return !(typeof u.toolCallId === 'string' && this.tools.get(u.toolCallId)?.done);
      default:
        return false;
    }
  }

  /**
   * End a turn without a result: what was said so far (the quota notice left out), and nothing of it
   * carries into the next turn. For a turn agy started itself that the user's message takes over, and
   * for what a replayed session left behind.
   */
  closeTurn(): AgentEventDraft[] {
    const out = this.flush();
    this.openTools.clear();
    this.quota = undefined;
    this.turnText = '';
    return out;
  }

  /** One `session/update` notification's params. */
  update(params: unknown): AgentEventDraft[] {
    const n = AcpSessionNotification.safeParse(params);
    if (!n.success) {
      this.log?.('acp: ignoring a malformed session/update');
      return [];
    }
    const u = AcpUpdate.safeParse(n.data.update);
    if (!u.success) {
      // Kinds oIDE does not use yet are expected (new agy versions); a known kind that fails to parse is worth a log.
      this.log?.(`acp: ignoring session/update ${n.data.update.sessionUpdate}`);
      return [];
    }
    return this.apply(u.data);
  }

  private apply(u: AcpUpdate): AgentEventDraft[] {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const out = this.flushThought();
        const t = u.content.type === 'text' ? (u.content.text ?? '') : '';
        if (!t) return out;
        this.text += t;
        out.push({ type: 'partial', kind: 'text', delta: t });
        return out;
      }
      case 'agent_thought_chunk': {
        const out = this.flushText();
        const t = u.content.type === 'text' ? (u.content.text ?? '') : '';
        if (!t) return out;
        this.thought += t;
        out.push({ type: 'partial', kind: 'thinking', delta: t });
        return out;
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.tool(u);
      case 'plan': {
        const todos: TodoItem[] = u.entries.map((e) => ({ content: e.content, status: (e.status && STEP_STATUS[e.status]) || 'pending' }));
        return [{ type: 'todos', todos }];
      }
      case 'current_mode_update': {
        const mode = oideModeOf(u.currentModeId);
        return mode ? [{ type: 'mode-changed', mode }] : [];
      }
      case 'usage_update':
        return u.size > 0 && u.used >= 0 ? [{ type: 'context-usage', used: u.used, window: u.size }] : [];
      case 'available_commands_update': {
        const names = u.availableCommands.map((c) => c.name).filter((x) => /^[\w-]{1,64}$/.test(x));
        const key = names.join('\n');
        if (key === this.commands) return [];
        this.commands = key;
        this.onCommands?.(names);
        return [];
      }
      case 'user_message_chunk':
      case 'session_info_update':
      case 'config_option_update':
        return [];
    }
  }

  /** Called when agy lists its slash commands (the driver re-sends `init` with them). */
  onCommands?: (names: string[]) => void;

  private tool(t: AcpToolCall): AgentEventDraft[] {
    const out = [...this.flushThought(), ...this.flushText()];
    let known = this.tools.get(t.toolCallId);
    if (!known) {
      known = { name: acpToolName(t), done: false };
      this.tools.set(t.toolCallId, known);
      this.openTools.add(t.toolCallId);
      const input = acpToolInput(t);
      out.push({ type: 'tool-use', toolUseId: t.toolCallId, name: known.name, input });
      if (known.name === 'update_steps') {
        const todos = stepsToTodos(input);
        if (todos) out.push({ type: 'todos', todos });
      }
    }
    if (!known.done && (t.status === 'completed' || t.status === 'failed')) {
      known.done = true;
      this.openTools.delete(t.toolCallId);
      // run_command's `rawOutput.exit_code` (agy 1.5.30; -1 when the command was terminated).
      const exitCode = (t.rawOutput as { exit_code?: unknown } | null | undefined)?.exit_code;
      out.push({
        type: 'tool-result',
        toolUseId: t.toolCallId,
        isError: t.status === 'failed',
        content: acpToolResultText(t),
        ...(typeof exitCode === 'number' && Number.isInteger(exitCode) ? { exitCode } : {}),
      });
    }
    return out;
  }

  private flushText(): AgentEventDraft[] {
    if (!this.text) return [];
    let text = this.text;
    this.text = '';
    const quota = agyQuotaNotice(text);
    if (quota) {
      this.quota = quota;
      text = withoutQuotaNotice(text);
      if (!text.trim()) return [];
    }
    if (text.trim()) this.turnText = text;
    return [{ type: 'assistant-text', text }];
  }

  private flushThought(): AgentEventDraft[] {
    if (!this.thought) return [];
    const text = this.thought;
    this.thought = '';
    return [{ type: 'thinking', text }];
  }

  /** Text and thoughts still collecting (before a permission prompt, an error, the end of a turn). */
  flush(): AgentEventDraft[] {
    return [...this.flushThought(), ...this.flushText()];
  }

  /** A new turn starts: its result's text is only what this turn says. */
  beginTurn(): void {
    this.turnText = '';
    this.quota = undefined;
  }

  /** The `session/prompt` response (or the end of a turn agy started itself): the turn is over. */
  endTurn(r: AcpPromptResult): AgentEventDraft[] {
    const out = this.flush();
    // A finished turn has no running tools; a late update for one is still shown, but never holds a turn open.
    this.openTools.clear();
    const usage = acpTokenUsage(r.usage);
    if (r.usage) out.push({ type: 'usage', usage, totalsOnly: true });
    const quota = this.quota;
    this.quota = undefined;
    if (quota && r.stopReason !== 'cancelled') {
      // Never retried by oIDE: the agent waits as rate-limited until the user resumes it.
      const resetAt = quota.resetInMs !== undefined ? this.now() + quota.resetInMs : undefined;
      out.push({ type: 'rate-limit', message: `Antigravity: ${quota.message}`, ...(resetAt !== undefined ? { resetAt } : {}) });
      out.push({ type: 'result', subtype: 'error', isError: true, text: quota.message, apiErrorStatus: 429, ...(r.usage ? { usage } : {}) });
      this.turnText = '';
      return out;
    }
    const cancelled = r.stopReason === 'cancelled';
    out.push({
      type: 'result',
      // A cancelled turn reads like the Claude Code CLI's interrupted turn, so the reducer treats both alike.
      subtype: r.stopReason === 'end_turn' ? 'success' : cancelled ? 'error_during_execution' : r.stopReason,
      isError: r.stopReason !== 'end_turn',
      ...(this.turnText ? { text: this.turnText } : {}),
      ...(r.usage ? { usage } : {}),
    });
    this.turnText = '';
    return out;
  }
}
