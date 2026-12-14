import type { AgentEventDraft, PermissionMode, TodoItem, TokenUsage } from '@oide/protocol';
import {
  CodexDelta,
  CodexItem,
  CodexItemNotification,
  CodexPlanUpdated,
  CodexRateLimits,
  CodexTokenUsage,
  CodexTurnCompleted,
  type CodexTokenBreakdown,
  type CodexTurnError,
} from './schemas.js';

/**
 * Codex app-server notifications → oIDE's normalized agent events (ADR 0040). Stateful per agent process: message
 * and reasoning deltas stream as `partial` events and the finished item becomes one `assistant-text` / `thinking`;
 * a command, file change, MCP tool call or web search becomes one `tool-use` and, when it ends, one `tool-result`.
 *
 * Codex's own tools are shown with Claude Code's names, so the Wall, Focus, the permission prompts and the
 * permission rules treat them alike: a shell command is `Bash` (`{command}`), a file change `Edit` or `Write`
 * (`{file_path}`), an MCP tool `mcp__<server>__<tool>` (Codex's own name for it), a web search `WebSearch`.
 *
 * Every shape here was recorded from codex 0.172.0 (tools/codex-fixtures). Unknown notifications are logged and
 * ignored, never thrown.
 */

/** oIDE's permission modes → Codex's approval policy and sandbox (thread/start, turn/start overrides). */
export interface CodexModeSettings {
  approvalPolicy: 'untrusted' | 'on-request' | 'never';
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
}

/**
 * Manual: Codex asks before every command it does not know to be safe and before every file change (recorded:
 * real-tools.jsonl). Edit automatically: the same, and oIDE answers the file-change requests itself. Auto: Codex
 * decides when to ask, inside its workspace sandbox (recorded: real-auto.jsonl). Plan: read-only sandbox. Bypass:
 * no prompts, no sandbox (recorded: real-bypass.jsonl).
 */
export function codexModeSettings(mode: PermissionMode): CodexModeSettings {
  switch (mode) {
    case 'auto':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
    case 'plan':
      return { approvalPolicy: 'untrusted', sandbox: 'read-only' };
    case 'bypassPermissions':
      return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
    default:
      return { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
  }
}

/** The SandboxPolicy object `turn/start` takes for a sandbox mode (`codex app-server generate-ts`, 0.172.0). */
export function codexSandboxPolicy(sandbox: CodexModeSettings['sandbox']): Record<string, unknown> {
  if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' };
  if (sandbox === 'read-only') return { type: 'readOnly', networkAccess: false };
  return { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
}

/**
 * The command Codex runs, as a person reads it: the command line itself without the shell wrapper (`git status`), so
 * what is shown, matched by rules and saved as "Always" is what runs. Codex's parsed actions only when it sent no
 * command line.
 */
export function codexCommandText(c: { command?: string | null | undefined; commandActions?: Array<{ command?: string | undefined }> | null | undefined }): string {
  const raw = c.command?.trim();
  if (raw) return unwrapShell(raw);
  return codexActionCommands(c).join(' && ');
}

/** Every form of a command that deny rules are checked on: the shown text, the raw line, and each parsed action. */
export function codexCommandForms(c: { command?: string | null | undefined; commandActions?: Array<{ command?: string | undefined }> | null | undefined }): string[] {
  return [...new Set([codexCommandText(c), c.command?.trim() ?? '', ...codexActionCommands(c)].filter(Boolean))];
}

function codexActionCommands(c: { commandActions?: Array<{ command?: string | undefined }> | null | undefined }): string[] {
  return (c.commandActions ?? []).map((a) => a.command?.trim()).filter((x): x is string => !!x);
}

/** Shells Codex wraps commands in, and the flag each takes for a command string. */
const SHELL_FLAGS: Readonly<Record<string, readonly string[]>> = {
  pwsh: ['-command', '-c'],
  powershell: ['-command', '-c'],
  bash: ['-c', '-lc'],
  sh: ['-c', '-lc'],
  zsh: ['-c', '-lc'],
  dash: ['-c'],
};

/**
 * `"C:\…\pwsh.exe" -Command 'git status'` / `bash -lc 'git status'` → `git status`: only for a known shell with its own
 * command flag and one quoted argument with no quote of that kind inside. Anything else is shown and matched as the
 * whole line, so what a rule matches is never narrower than what runs.
 */
export function unwrapShell(cmd: string): string {
  const line = cmd.trim();
  const m = /^("([^"]*)"|(\S+))\s+(-\w+)\s+(['"])([\s\S]*)\5$/.exec(line);
  if (!m) return line;
  const program = (m[2] ?? m[3] ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  const flags = SHELL_FLAGS[program];
  const quote = m[5]!;
  const inner = m[6]!;
  if (!flags?.includes(m[4]!.toLowerCase()) || inner.includes(quote)) return line;
  return inner.trim();
}

/**
 * The tool name and input oIDE shows and matches rules on, for a file change of these paths. Every path the change
 * writes is in it: each file, and the destination of a move (`kind.move_path`, `codex app-server generate-ts`), so
 * the checks on edits (inside the worktree, protected paths, deny rules) see all of them.
 */
export function codexFileChangeTool(changes: ReadonlyArray<{ path: string; kind: { type: string; move_path?: unknown }; diff?: string | undefined }>): { name: 'Edit' | 'Write'; input: Record<string, unknown> } {
  const first = changes[0];
  const files = changes.flatMap((c) => [
    { path: c.path, kind: c.kind.type, ...(c.diff !== undefined ? { diff: c.diff } : {}) },
    // A kind oIDE does not know the fields of could name another path: it fails every check ('' is never inside).
    ...(typeof c.kind.move_path === 'string' ? [{ path: c.kind.move_path, kind: 'move' }] : c.kind.move_path !== undefined && c.kind.move_path !== null ? [{ path: '', kind: 'move' }] : []),
  ]);
  // One new file: Write with its content (Codex's diff of an added file is its content, recorded on 0.172.0).
  if (files.length === 1 && first && first.kind.type === 'add') return { name: 'Write', input: { file_path: first.path, content: first.diff ?? '' } };
  return { name: 'Edit', input: { file_path: first?.path ?? '', ...(files.length > 1 ? { files } : {}), ...(first?.diff !== undefined ? { diff: first.diff } : {}) } };
}

/** An MCP tool as Codex names it to the model (and as Claude Code does): `mcp__<server>__<tool>`. */
export function codexMcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** Token totals of one model request. Codex's input count includes the cached part; oIDE counts them apart. */
export function codexTokenUsage(b: CodexTokenBreakdown): TokenUsage {
  const cached = Math.max(0, Math.round(b.cachedInputTokens ?? 0));
  return {
    input: Math.max(0, Math.round(b.inputTokens) - cached),
    output: Math.max(0, Math.round(b.outputTokens)),
    cacheRead: cached,
    cacheCreation: Math.max(0, Math.round(b.cacheWriteInputTokens ?? 0)),
  };
}

/** Codex's error kind (`codexErrorInfo`, a string or an object keyed by the kind). */
export function codexErrorKind(e: Pick<CodexTurnError, 'codexErrorInfo'> | null | undefined): string | undefined {
  const info = e?.codexErrorInfo;
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') return Object.keys(info)[0];
  return undefined;
}

/** How oIDE treats a failed turn: the plan's limit, the sign-in, the model, or another error. */
export function classifyCodexError(e: CodexTurnError | null | undefined): 'rate-limit' | 'auth' | 'model' | 'other' {
  const kind = codexErrorKind(e);
  if (kind === 'usageLimitExceeded' || kind === 'rateLimitExceeded' || kind === 'sessionBudgetExceeded') return 'rate-limit';
  if (kind === 'unauthorized') return 'auth';
  if (kind === 'modelNotFound') return 'model';
  const msg = e?.message ?? '';
  if (/usage limit|rate limit|too many requests|\b429\b/i.test(msg)) return 'rate-limit';
  if (/not (?:signed|logged) in|unauthori[sz]ed|\b401\b|please (?:sign|log) in/i.test(msg)) return 'auth';
  if (/model .*(?:not (?:found|supported|exist)|unknown|does not exist)|unknown model|invalid model/i.test(msg)) return 'model';
  return 'other';
}

const PLAN_STATUS: Record<string, TodoItem['status']> = { completed: 'completed', inProgress: 'in_progress', in_progress: 'in_progress', pending: 'pending' };
const TOOL_RESULT_MAX = 50_000;
const cap = (s: string) => (s.length > TOOL_RESULT_MAX ? `${s.slice(0, TOOL_RESULT_MAX)}…` : s);

interface ToolItem {
  name: string;
  input: unknown;
  done: boolean;
}

export interface CodexTranslatorLog {
  (message: string, detail?: unknown): void;
}

export class CodexTranslator {
  /** Text of the agent message being streamed, per item (deltas before item/completed). */
  private readonly streaming = new Map<string, string>();
  private readonly thoughts = new Map<string, string>();
  /** Tool items (command, file change, MCP call, web search) by item id, with what was shown for them. */
  private readonly tools = new Map<string, ToolItem>();
  private readonly openTools = new Set<string>();
  /** The last agent message of the current turn (the result's text, for the has-a-question check). */
  private turnText = '';
  /** Token totals of the current turn: the sum of its requests (`tokenUsage.last` of each update). */
  private turnUsage: TokenUsage | undefined;
  private lastUsageKey = '';

  constructor(private readonly log?: CodexTranslatorLog) {}

  /** A tool item oIDE showed (the file paths of a change, for its approval request). */
  tool(itemId: string): { name: string; input: unknown } | undefined {
    return this.tools.get(itemId);
  }

  hasOpenTools(): boolean {
    return this.openTools.size > 0;
  }

  beginTurn(): void {
    this.turnText = '';
    this.turnUsage = undefined;
  }

  /** One notification from Codex. Returns the events it stands for (none for bookkeeping). */
  notification(method: string, params: unknown): AgentEventDraft[] {
    switch (method) {
      case 'item/agentMessage/delta': {
        const d = CodexDelta.safeParse(params);
        if (!d.success || !d.data.delta) return [];
        this.streaming.set(d.data.itemId, (this.streaming.get(d.data.itemId) ?? '') + d.data.delta);
        return [{ type: 'partial', kind: 'text', delta: d.data.delta }];
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const d = CodexDelta.safeParse(params);
        if (!d.success || !d.data.delta) return [];
        this.thoughts.set(d.data.itemId, (this.thoughts.get(d.data.itemId) ?? '') + d.data.delta);
        return [{ type: 'partial', kind: 'thinking', delta: d.data.delta }];
      }
      case 'item/started':
      case 'item/completed':
        return this.item(method === 'item/completed', params);
      case 'turn/plan/updated': {
        const p = CodexPlanUpdated.safeParse(params);
        if (!p.success) return [];
        return [{ type: 'todos', todos: p.data.plan.map((s) => ({ content: s.step, status: PLAN_STATUS[s.status] ?? 'pending' })) }];
      }
      case 'thread/tokenUsage/updated':
        return this.tokens(params);
      case 'account/rateLimits/updated':
        return codexPlanUsage(params);
      case 'thread/compacted':
        return [{ type: 'compact', phase: 'done' }];
      default:
        return [];
    }
  }

  private item(completed: boolean, params: unknown): AgentEventDraft[] {
    const n = CodexItemNotification.safeParse(params);
    if (!n.success) {
      this.log?.('codex: ignoring a malformed item notification');
      return [];
    }
    const parsed = CodexItem.safeParse(n.data.item);
    if (!parsed.success) {
      // Kinds oIDE does not show (hook prompts, image views, sub-agent activity…) are expected; they are not errors.
      return [];
    }
    const it = parsed.data;
    switch (it.type) {
      case 'userMessage':
        return [];
      case 'agentMessage': {
        if (!completed) return [];
        this.streaming.delete(it.id);
        if (!it.text) return [];
        if (it.text.trim()) this.turnText = it.text;
        return [{ type: 'assistant-text', text: it.text }];
      }
      case 'reasoning': {
        if (!completed) return [];
        const streamed = this.thoughts.get(it.id);
        this.thoughts.delete(it.id);
        const text = [...it.summary, ...it.content].join('\n\n').trim() || streamed?.trim();
        return text ? [{ type: 'thinking', text }] : [];
      }
      case 'plan':
        // Plan mode's proposed plan: shown as the agent's text.
        if (!completed || !it.text.trim()) return [];
        this.turnText = it.text;
        return [{ type: 'assistant-text', text: it.text }];
      case 'contextCompaction':
        return [{ type: 'compact', phase: completed ? 'done' : 'started' }];
      case 'commandExecution': {
        const command = codexCommandText(it);
        // `processId` is Codex's own session number (not an OS pid): the id of a command left running (ADR 0054).
        const processId = (it as { processId?: unknown }).processId;
        const out = this.toolUse(it.id, 'Bash', { command, ...(it.cwd ? { cwd: it.cwd } : {}), ...(typeof processId === 'string' && processId ? { processId } : {}) });
        if (completed) {
          const output = (it.aggregatedOutput ?? '').replace(/\s+$/, '');
          const failed = it.status === 'failed' || it.status === 'declined' || (typeof it.exitCode === 'number' && it.exitCode !== 0);
          const exit = typeof it.exitCode === 'number' ? `exit ${it.exitCode}` : it.status === 'declined' ? 'declined' : '';
          const exitCode = typeof it.exitCode === 'number' && Number.isInteger(it.exitCode) ? it.exitCode : undefined;
          out.push(...this.toolResult(it.id, failed, [output, exit && failed ? `(${exit})` : ''].filter(Boolean).join('\n'), exitCode));
        }
        return out;
      }
      case 'fileChange': {
        const { name, input } = codexFileChangeTool(it.changes);
        const out = this.toolUse(it.id, name, input);
        if (completed) {
          const failed = it.status !== 'completed';
          const text = it.changes.map((c) => `${c.kind.type === 'add' ? 'Wrote' : c.kind.type === 'delete' ? 'Deleted' : 'Edited'} ${c.path}`).join('\n');
          out.push(...this.toolResult(it.id, failed, failed ? `${it.status === 'declined' ? 'Declined' : 'Failed'}: ${text}` : text));
        }
        return out;
      }
      case 'mcpToolCall': {
        const out = this.toolUse(it.id, codexMcpToolName(it.server, it.tool), it.arguments ?? {});
        if (completed) {
          const failed = it.status !== 'completed' || !!it.error;
          const text = it.error?.message ?? mcpContentText(it.result?.content ?? []);
          out.push(...this.toolResult(it.id, failed, text));
        }
        return out;
      }
      case 'webSearch': {
        const out = this.toolUse(it.id, 'WebSearch', { query: it.query ?? '' });
        if (completed) out.push(...this.toolResult(it.id, false, it.query ? `Searched the web for ${it.query}` : 'Searched the web'));
        return out;
      }
    }
  }

  private toolUse(id: string, name: string, input: unknown): AgentEventDraft[] {
    if (this.tools.has(id)) return [];
    this.tools.set(id, { name, input, done: false });
    this.openTools.add(id);
    return [{ type: 'tool-use', toolUseId: id, name, input }];
  }

  private toolResult(id: string, isError: boolean, content: string, exitCode?: number): AgentEventDraft[] {
    const t = this.tools.get(id);
    if (!t || t.done) return [];
    t.done = true;
    this.openTools.delete(id);
    return [{ type: 'tool-result', toolUseId: id, isError, content: cap(content), ...(exitCode !== undefined ? { exitCode } : {}) }];
  }

  private tokens(params: unknown): AgentEventDraft[] {
    const p = CodexTokenUsage.safeParse(params);
    if (!p.success) return [];
    const { last, total, modelContextWindow } = p.data.tokenUsage;
    // Codex sends the same totals twice at times (after a request and when the turn ends): count each once.
    const key = `${total.totalTokens}/${total.inputTokens}/${total.outputTokens}`;
    const out: AgentEventDraft[] = [];
    if (key !== this.lastUsageKey) {
      this.lastUsageKey = key;
      const u = codexTokenUsage(last);
      this.turnUsage = this.turnUsage
        ? { input: this.turnUsage.input + u.input, output: this.turnUsage.output + u.output, cacheRead: this.turnUsage.cacheRead + u.cacheRead, cacheCreation: this.turnUsage.cacheCreation + u.cacheCreation }
        : u;
    }
    // The last request's prompt and answer are what the context holds now (Codex's own context meter).
    if (modelContextWindow && modelContextWindow > 0) out.push({ type: 'context-usage', used: Math.max(0, last.totalTokens), window: modelContextWindow });
    return out;
  }

  /** Close every tool still open (a turn that ended, or a process that exited) and forget streamed text. */
  closeTurn(): void {
    this.openTools.clear();
    this.streaming.clear();
    this.thoughts.clear();
  }

  /** What a stream left unfinished (an interrupted message): shown as it stands. */
  flush(): AgentEventDraft[] {
    const out: AgentEventDraft[] = [];
    for (const text of this.thoughts.values()) if (text.trim()) out.push({ type: 'thinking', text });
    for (const text of this.streaming.values()) {
      if (!text.trim()) continue;
      this.turnText = text;
      out.push({ type: 'assistant-text', text });
    }
    this.thoughts.clear();
    this.streaming.clear();
    return out;
  }

  /** `turn/completed`: the turn's usage and its result (success, interrupted, or failed with Codex's error). */
  endTurn(params: unknown): AgentEventDraft[] {
    const p = CodexTurnCompleted.safeParse(params);
    const out = this.flush();
    this.closeTurn();
    const usage = this.turnUsage;
    this.turnUsage = undefined;
    if (usage) out.push({ type: 'usage', usage, totalsOnly: true });
    const status = p.success ? p.data.turn.status : 'completed';
    const error = p.success ? p.data.turn.error : undefined;
    const text = this.turnText;
    this.turnText = '';
    if (status === 'completed') {
      out.push({ type: 'result', subtype: 'success', isError: false, ...(text ? { text } : {}), ...(usage ? { usage } : {}) });
      return out;
    }
    if (status === 'interrupted') {
      // Reads like the Claude Code CLI's interrupted turn, so the reducer treats both alike.
      out.push({ type: 'result', subtype: 'error_during_execution', isError: true, ...(text ? { text } : {}), ...(usage ? { usage } : {}) });
      return out;
    }
    out.push(...turnFailure(error ?? { message: 'The Codex turn failed' }, usage));
    return out;
  }
}

/** A failed turn: an error row (sign-in, model) or a rate-limit row, then a failed result. oIDE never retries. */
export function turnFailure(error: CodexTurnError, usage?: TokenUsage): AgentEventDraft[] {
  const kind = classifyCodexError(error);
  const message = error.message;
  const out: AgentEventDraft[] = [];
  if (kind === 'rate-limit') out.push({ type: 'rate-limit', message: `Codex: ${message}` });
  else if (kind === 'auth') out.push({ type: 'error', message: `The Codex CLI is not signed in: ${message}. Sign in from Settings › Codex.`, code: 'auth' });
  else if (kind === 'model') out.push({ type: 'error', message: `Codex does not offer that model: ${message}. Pick another model in the agent's model menu (Focus header) or in Settings › Codex.`, code: 'model_not_found' });
  else out.push({ type: 'error', message: `The Codex turn failed: ${message}`, code: 'api_error' });
  out.push({ type: 'result', subtype: 'error', isError: true, text: message, apiErrorStatus: kind === 'rate-limit' ? 429 : kind === 'auth' ? 401 : kind === 'model' ? 404 : 500, ...(usage ? { usage } : {}) });
  return out;
}

/** The text of an MCP tool result's content blocks. */
function mcpContentText(content: unknown[]): string {
  const parts: string[] = [];
  for (const c of content) {
    const t = (c as { type?: unknown; text?: unknown } | null)?.text;
    if (typeof t === 'string') parts.push(t);
  }
  return parts.join('\n');
}

/**
 * `account/rateLimits/updated` → one `plan-usage` event per usage window (recorded: the primary window, 43200
 * minutes on a free plan). `window` is its length (`43200m`), `utilization` 0..1, `resetsAt` in ms.
 */
export function codexPlanUsage(params: unknown): AgentEventDraft[] {
  const p = CodexRateLimits.safeParse(params);
  if (!p.success) return [];
  const r = p.data.rateLimits;
  const out: AgentEventDraft[] = [];
  for (const w of [r.primary, r.secondary]) {
    if (!w) continue;
    out.push({
      type: 'plan-usage',
      status: r.rateLimitReachedType ? 'rejected' : w.usedPercent >= 100 ? 'rejected' : 'allowed',
      ...(typeof w.windowDurationMins === 'number' ? { window: `${Math.round(w.windowDurationMins)}m` } : {}),
      utilization: Math.max(0, w.usedPercent) / 100,
      ...(typeof w.resetsAt === 'number' ? { resetsAt: w.resetsAt * 1000 } : {}),
    });
  }
  return out;
}

/** The plan type Codex names (`account/rateLimits/updated`, `account/updated`): "free", "plus", "pro". */
export function codexPlanType(params: unknown): string | undefined {
  const p = params as { rateLimits?: { planType?: unknown }; planType?: unknown } | undefined;
  const t = p?.rateLimits?.planType ?? p?.planType;
  return typeof t === 'string' && /^[\w -]{1,40}$/.test(t) ? t : undefined;
}
