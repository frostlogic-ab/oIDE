/**
 * Pure event → transcript-row mapping for the Focus screen. No React here, so it is cheap to test
 * and can run on every batch: one O(n) pass over the agent's events.
 *
 * - Lead transcript = events without `parentToolUseId`; a subagent's transcript = events tagged with
 *   its Task/Agent tool_use id (open question 8: the CLI tags them with --forward-subagent-text).
 * - Consecutive tool calls share one card ("tools" row); results attach to their call by id.
 *   Adjacent Read calls collapse into one "Read N files" line, as on the canvas.
 * - The lead's Agent/Task calls become subagent cards; their tool_result (the report) is absorbed.
 * - Every row carries `v`, the seq of the newest event that changed it, so memoized row
 *   components re-render only when their own content changed.
 */
import { CLI_IMAGE_NOTE, CLI_INTERRUPT_NOTE, permissionExpiredText, type AgentEvent, type CheckResult, type MessageAttachment } from '@oide/protocol';
import { clockText } from '../../../lib/format';
import { isVaultAsk, vaultCallLabel, vaultCallMeta } from './vaultCall';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  seq: number;
  /** When oIDE received the call (its event's `ts`): a running command's elapsed time counts from here. */
  ts?: number;
  result?: { content: string; isError: boolean; seq: number };
  /**
   * Claude Code's Auto mode classifier blocked this call (an `auto-denied` event after its result). `reason`: the
   * classifier's reason from the result text ("Undermining Oversight"), when it gave one.
   */
  autoBlocked?: { reason?: string };
}

/** One visible line in a tool card: one call, or several adjacent Reads merged. */
export interface ToolLine {
  key: string;
  calls: ToolCall[];
}

interface RowBase {
  key: string;
  /** Seq of the first event in the row. */
  seq: number;
  /** Seq of the newest event that changed the row (memo key). */
  v: number;
}

export type TranscriptRow =
  /** `origin: 'oide'`: written by oIDE (merge conflicts sent back to the agent), shown as "Sent by oIDE". */
  | (RowBase & { kind: 'user'; text: string; attachments?: MessageAttachment[]; origin?: 'oide' })
  | (RowBase & { kind: 'assistant'; text: string })
  | (RowBase & { kind: 'thinking'; text: string })
  | (RowBase & { kind: 'tools'; lines: ToolLine[] })
  | (RowBase & {
      kind: 'subagent';
      toolUseId: string;
      description: string;
      prompt: string;
      subagentType?: string;
      report?: { content: string; isError: boolean };
    })
  | (RowBase & { kind: 'notice'; tone: 'info' | 'ok' | 'warn' | 'bad'; text: string })
  /** An `oide-notice` oIDE sent mid-turn (overlap heads-up): one small oIDE line, the message it sent behind a disclosure. */
  | (RowBase & { kind: 'oide-notice'; line: string; text: string })
  | (RowBase & { kind: 'result'; isError: boolean; subtype: string; durationMs?: number; numTurns?: number; text?: string; localCommand?: string })
  | (RowBase & { kind: 'error'; message: string; code?: string })
  | (RowBase & { kind: 'rate-limit'; message: string; resetAt?: number })
  | (RowBase & { kind: 'review'; summary: string; checks: CheckResult[] });

export type TranscriptRowKind = TranscriptRow['kind'];

/** Claude Code's Agent/Task and Antigravity's invoke_subagent {Prompt, Role, TypeName} (ADR 0030). */
export const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['Task', 'Agent', 'invoke_subagent']);

/** Events of the lead (no parent) or of one subagent (tagged with its tool_use id). */
export function eventsFor(events: readonly AgentEvent[], parentToolUseId?: string): AgentEvent[] {
  return parentToolUseId === undefined
    ? events.filter((e) => e.parentToolUseId === undefined)
    : events.filter((e) => e.parentToolUseId === parentToolUseId);
}

/** All subagent-tagged events, grouped by parent tool_use id (one pass). */
export function groupByParent(events: readonly AgentEvent[]): Map<string, AgentEvent[]> {
  const out = new Map<string, AgentEvent[]>();
  for (const e of events) {
    if (e.parentToolUseId === undefined) continue;
    let list = out.get(e.parentToolUseId);
    if (!list) out.set(e.parentToolUseId, (list = []));
    list.push(e);
  }
  return out;
}

const str = (input: unknown, ...keys: string[]): string | undefined => {
  if (!input || typeof input !== 'object') return undefined;
  for (const k of keys) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
};

export const toolPath = (input: unknown): string | undefined => str(input, 'file_path', 'notebook_path', 'path', 'Path');

export function clip(s: string, n = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** oIDE's screenshot tools (ADR 0041), as each CLI names them: their image is shown under the call. */
const CAPTURE_TOOLS: ReadonlySet<string> = new Set(['mcp__oide__capture_page', 'mcp_oide_capture_page', 'mcp__oide__artifact_capture', 'mcp_oide_artifact_capture', 'mcp__oide__web_capture', 'mcp_oide_web_capture']);

/**
 * The evidence id of a finished screenshot call (capture_page, artifact_capture, web_capture): its result's JSON
 * names it (`"id":"ev-…"`). Undefined for any other tool, a refused call or one still running.
 */
export function captureShotId(call: Pick<ToolCall, 'name' | 'result'>): string | undefined {
  if (!CAPTURE_TOOLS.has(call.name) || !call.result || call.result.isError) return undefined;
  return /"id"\s*:\s*"(ev-[a-f0-9]{24})"/.exec(call.result.content)?.[1];
}

/** oIDE's `video_export_finish` (ADR 0052), as each CLI names it: a delivered take is played under the call. */
const VIDEO_FINISH_TOOLS: ReadonlySet<string> = new Set(['mcp__oide__video_export_finish', 'mcp_oide_video_export_finish']);

/**
 * The take number a finished `video_export_finish` delivered: its result's JSON is `{ "ok": true, "take": n, … }`.
 * Undefined for any other tool, a call still running, an error result or a failed take (`ok: false`).
 */
export function videoTakeOf(call: Pick<ToolCall, 'name' | 'result'>): number | undefined {
  if (!VIDEO_FINISH_TOOLS.has(call.name) || !call.result || call.result.isError) return undefined;
  const text = call.result.content.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const { ok, take } = parsed as { ok?: unknown; take?: unknown };
  return ok === true && typeof take === 'number' && Number.isInteger(take) && take >= 1 ? take : undefined;
}

/** Claude Code's Read and Antigravity's read_file (ADR 0030). */
const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'read_file']);
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

/**
 * The image path of a finished, successful Read / read_file call of a PNG, JPEG, GIF or WebP file:
 * Focus shows that image under the line (`agents.readImage`). Undefined for any other call.
 */
export function readImagePath(call: Pick<ToolCall, 'name' | 'input' | 'result'>): string | undefined {
  if (!READ_TOOLS.has(call.name) || !call.result || call.result.isError) return undefined;
  const path = toolPath(call.input);
  return path && IMAGE_FILE.test(path) ? path : undefined;
}

/**
 * Canvas-style label for a tool call: "Read src/x.ts", "Bash npm test", "Edit …". Clipped to `max`
 * characters on one line; `toolLabel(name, input, Infinity)` is the whole label (the line's tooltip).
 */
export function toolLabel(name: string, input: unknown, max = 120): string {
  const path = toolPath(input);
  const cut = (s: string): string => clip(s, max);
  if (isVaultAsk(name)) return cut(vaultCallLabel({ input }));
  switch (name) {
    case 'Read':
      return `Read ${path ?? 'file'}`;
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `Edit ${path ?? 'file'}`;
    case 'Write':
      return `Write ${path ?? 'file'}`;
    case 'Bash':
    case 'PowerShell':
      return cut(`${name} ${str(input, 'command', 'description') ?? ''}`);
    case 'Grep':
      return cut(`Grep ${str(input, 'pattern') ?? ''}${str(input, 'path') ? ` in ${str(input, 'path')}` : ''}`);
    case 'Glob':
      return cut(`Glob ${str(input, 'pattern') ?? ''}`);
    case 'WebFetch':
      return cut(`Fetch ${str(input, 'url') ?? ''}`);
    case 'WebSearch':
      return cut(`Search the web for ${str(input, 'query') ?? ''}`);
    case 'TodoWrite':
      return 'Update plan';
    case 'ExitPlanMode':
      return 'Plan ready';
    case 'ToolSearch':
      return 'Load tools';
    case 'Task':
    case 'Agent':
      return cut(`Delegate ${str(input, 'description', 'subagent_type') ?? 'a task'}`);
    case 'mcp__oide__submit_for_review':
    case 'mcp_oide_submit_for_review':
      return 'Submit for review';
    case 'mcp__oide__set_title':
    case 'mcp_oide_set_title':
      return cut(`Set title: ${str(input, 'title') ?? ''}`);
    case 'mcp__oide__capture_page':
    case 'mcp_oide_capture_page':
      return cut(`Capture ${str(input, 'url') ?? 'a local page'}`);
    case 'mcp__oide__vault_list':
    case 'mcp_oide_vault_list':
      return 'List the vault';
    case 'mcp__oide__video_export_finish':
    case 'mcp_oide_video_export_finish':
      return 'Deliver a take';
    // A research agent opens a public page in oIDE's research browser (ADR 0062).
    case 'mcp__oide__web_capture':
    case 'mcp_oide_web_capture':
      return cut(`Open ${str(input, 'url') ?? 'a web page'}`);
    // Or reads its words (ADR 0072).
    case 'mcp__oide__web_read':
    case 'mcp_oide_web_read':
      return cut(str(input, 'find') ? `Find "${str(input, 'find')}" in ${str(input, 'url') ?? 'a web page'}` : `Read ${str(input, 'url') ?? 'a web page'}`);
    case 'mcp__oide__artifact_capture':
    case 'mcp_oide_artifact_capture': {
      const width = input && typeof input === 'object' ? (input as Record<string, unknown>).width : undefined;
      return cut(`Capture the design${str(input, 'page') ? `: ${str(input, 'page')}` : ''}${typeof width === 'number' ? ` at ${width}px` : ''}`);
    }
    // Antigravity's own tools (agy 1.5.20, ADR 0030).
    case 'run_command':
      return cut(`Run ${str(input, 'CommandLine', 'toolSummary') ?? ''}`);
    case 'read_file':
      return `Read ${path ?? 'file'}`;
    case 'edit_file':
      return `Edit ${path ?? 'file'}`;
    case 'write_file':
      return `Write ${path ?? 'file'}`;
    case 'update_steps':
      return 'Update plan';
    case 'invoke_subagent':
      return cut(`Delegate ${str(input, 'Role', 'TypeName') ?? 'a task'}`);
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(name);
      if (m) return cut(`${m[1]}: ${m[2]!.replace(/_/g, ' ')}`);
      // agy names MCP tools mcp_<server>_<tool>; its own tools carry a short `toolSummary`.
      if (name.startsWith('mcp_')) return cut(`MCP: ${name.slice(4).replace(/_/g, ' ')}`);
      return cut(str(input, 'toolSummary') ?? name);
    }
  }
}

export type DiffLine = { t: '+' | '-' | ' '; s: string };

const splitLines = (s: string): string[] => (s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));

/** Line diff (LCS) of two short strings; large inputs fall back to "all removed, all added". */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.length * b.length > 250_000) return [...a.map((s) => ({ t: '-' as const, s })), ...b.map((s) => ({ t: '+' as const, s }))];
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: ' ', s: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ t: '-', s: a[i++]! });
    else out.push({ t: '+', s: b[j++]! });
  }
  while (i < n) out.push({ t: '-', s: a[i++]! });
  while (j < m) out.push({ t: '+', s: b[j++]! });
  return out;
}

/**
 * Diffs by tool input object (then tool name). Event payloads are immutable once received (the
 * store only appends events), so one input object always yields the same diff, and a row that
 * re-renders, or a subagent card rebuilding its steps, never repeats the LCS. Weak keys: an input
 * leaves the cache with its event. Callers must treat the returned array as read-only.
 */
const diffCache = new WeakMap<object, Map<string, DiffLine[] | null>>();

/** Inline diff for Edit / MultiEdit / Write inputs, or null for other tools. Memoized per input object. */
export function toolDiff(name: string, input: unknown): DiffLine[] | null {
  if (!input || typeof input !== 'object') return null;
  let byName = diffCache.get(input);
  if (!byName) diffCache.set(input, (byName = new Map()));
  if (byName.has(name)) return byName.get(name) ?? null;
  const diff = computeToolDiff(name, input as Record<string, unknown>);
  byName.set(name, diff);
  return diff;
}

function computeToolDiff(name: string, i: Record<string, unknown>): DiffLine[] | null {
  if (name === 'Write' && typeof i.content === 'string') return splitLines(i.content).map((s) => ({ t: '+', s }));
  // Antigravity: write_file {Path, Content}, edit_file {Path, Target, Replacement} (agy 1.5.20).
  if (name === 'write_file' && typeof i.Content === 'string') return splitLines(i.Content).map((s) => ({ t: '+', s }));
  if (name === 'edit_file' && typeof i.Replacement === 'string') return lineDiff(typeof i.Target === 'string' ? i.Target : '', i.Replacement);
  if (name === 'Edit' && typeof i.new_string === 'string') return lineDiff(typeof i.old_string === 'string' ? i.old_string : '', i.new_string);
  if (name === 'MultiEdit' && Array.isArray(i.edits)) {
    return i.edits.flatMap((e: unknown) => {
      const ed = (e ?? {}) as Record<string, unknown>;
      return lineDiff(typeof ed.old_string === 'string' ? ed.old_string : '', typeof ed.new_string === 'string' ? ed.new_string : '');
    });
  }
  return null;
}

export function diffCounts(lines: readonly DiffLine[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.t === '+') additions++;
    else if (l.t === '-') deletions++;
  }
  return { additions, deletions };
}

const firstLine = (s: string): string => clip(s.split('\n').find((l) => l.trim()) ?? '', 60);

/**
 * The exit code a finished command's result reports, in the forms the CLIs were recorded writing:
 * Claude Code's error result "Exit code 2" first line (real-background-exit.jsonl), the "(exit 1)"
 * last line `codex/translate.ts` appends to a failed Codex command (codex real-background.jsonl), and
 * agy's "Command exited with code N." line (agy 1.5.20 real-tools.jsonl). Undefined otherwise.
 */
export function commandExitCode(call: Pick<ToolCall, 'name' | 'result'>): number | undefined {
  if (!COMMAND_TOOLS.has(call.name) || !call.result) return undefined;
  const text = call.result.content;
  const m =
    call.name === 'run_command'
      ? /^Command exited with code (-?\d+)\./m.exec(text)
      : call.result.isError
        ? (/^Exit code (-?\d+)\s*(?:\n|$)/.exec(text) ?? /(?:^|\n)\(exit (-?\d+)\)$/.exec(text.trimEnd()))
        : null;
  return m ? Number(m[1]) : undefined;
}

/**
 * Claude Code's launch result of a background command: "Command running in background with ID: …"
 * (`run_in_background: true`) or "… did not complete within its 3s timeout and was moved to the
 * background (ID: …)" (both in real-background-*.jsonl, CLI 2.1.333).
 */
const BACKGROUND_LAUNCH = /^Command running in background with ID: |was moved to the background \(ID: /m;

/** True for a command still running: its meta shows the elapsed time, so its line ticks every second. */
export function isRunningCommand(line: ToolLine): boolean {
  const c = line.calls[0]!;
  return line.calls.length === 1 && COMMAND_TOOLS.has(c.name) && !c.result && c.ts !== undefined;
}

export type ToolMeta = { text: string; tone: 'dim' | 'ok' | 'bad' | 'running' | 'diff' | 'blocked'; additions?: number; deletions?: number };

/** What a tool line Auto mode blocked says on its right (Focus and the artifact Agent panel). */
export const AUTO_BLOCKED_META = 'Blocked by Auto mode';

/** The classifier's text names its reason: "…denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. …". */
const AUTO_BLOCKED_REASON = /\bReason: \[?([^\]\n]{1,200}?)\]?\.(?:\s|$)/;

/** The reason Auto mode gave for a block, from its tool_result text; undefined when it gave none. */
export function autoBlockReason(content: string | undefined): string | undefined {
  const m = content ? AUTO_BLOCKED_REASON.exec(content) : null;
  return m?.[1]?.trim() || undefined;
}

/**
 * Right-hand meta for a tool line: "+86 −4", "0 errors", "package.json, src/main/…", "exit 2",
 * "in the background". With `now`, a running command reads "running 1m 12s", plus
 * "· times out in 3m 48s" when its input set a `timeout` (ms); without it, "running…".
 */
export function toolMeta(line: ToolLine, now?: number): ToolMeta {
  const calls = line.calls;
  const first = calls[0]!;
  if (calls.length > 1) {
    const paths = calls.map((c) => toolPath(c.input)).filter((p): p is string => !!p);
    return { text: clip(paths.join(', '), 28), tone: 'dim' };
  }
  if (first.autoBlocked) return { text: AUTO_BLOCKED_META, tone: 'blocked' };
  const vault = isVaultAsk(first.name) ? vaultCallMeta(first) : undefined;
  if (vault) return vault;
  const code = commandExitCode(first);
  if (code !== undefined) return { text: `exit ${code}`, tone: code === 0 ? 'dim' : 'bad' };
  if (first.result?.isError) return { text: firstLine(first.result.content) || 'error', tone: 'bad' };
  const diff = toolDiff(first.name, first.input);
  if (diff) return { text: '', tone: 'diff', ...diffCounts(diff) };
  if (!first.result) {
    if (now === undefined || first.ts === undefined || !COMMAND_TOOLS.has(first.name)) return { text: 'running…', tone: 'running' };
    const elapsed = Math.max(0, Math.floor((now - first.ts) / 1000)) * 1000;
    const timeout = field(first.input, 'timeout');
    const left = typeof timeout === 'number' && timeout > 0 ? Math.floor(timeout / 1000) * 1000 - elapsed : undefined;
    const tail = left === undefined ? '' : left > 0 ? ` · times out in ${clockText(left)}` : ' · past its timeout';
    return { text: `running ${clockText(elapsed)}${tail}`, tone: 'running' };
  }
  // A delivered take: its player under the line says it all (the JSON would show the folder's path).
  if (videoTakeOf(first) !== undefined) return { text: 'saved', tone: 'dim' };
  if (first.name === 'Read' || first.name === 'TodoWrite' || first.name === 'read_file' || first.name === 'update_steps') return { text: '', tone: 'dim' };
  if (COMMAND_TOOLS.has(first.name) && BACKGROUND_LAUNCH.test(first.result.content)) return { text: 'in the background', tone: 'dim' };
  return { text: firstLine(first.result.content), tone: 'dim' };
}

/** Title of a tool line; merged Reads (Claude Code's Read, agy's read_file) read "Read 4 files". */
export function toolLineLabel(line: ToolLine, max = 120): string {
  if (line.calls.length > 1) return `Read ${line.calls.length} files`;
  const c = line.calls[0]!;
  // Its answer may name what was asked for by id.
  if (isVaultAsk(c.name)) return clip(vaultCallLabel(c), max);
  const take = videoTakeOf(c);
  return take !== undefined ? `Deliver take ${take}` : toolLabel(c.name, c.input, max);
}

// ---------- what a tool call asked for, unclipped (the expanded line's Command / Input block) ----------

/** What a tool call asked for, in full: shown above its output when the line is expanded. */
export interface ToolInputDetail {
  /** "Command" for a shell command (copy button "Copy command"), "Input" for the rest. */
  kind: 'command' | 'input';
  /** The command line, pattern, URL, query or MCP arguments (pretty JSON), unclipped. Copy copies exactly this. */
  text: string;
  /** Short facts about the call, one per line: its description, "in /wt", "timeout 2m", "in the background", flags. */
  notes: string[];
}

/** MCP arguments longer than this are cut, with "… N more characters". */
export const MCP_INPUT_MAX = 4000;

/** Tools a person reads as a command line: Claude Code's Bash / PowerShell, Codex's commands (translated to `Bash`), agy's run_command. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'run_command']);

/** The full command line of a Bash / PowerShell / run_command call, or undefined for any other call. */
export function toolCommand(name: string, input: unknown): string | undefined {
  if (!COMMAND_TOOLS.has(name)) return undefined;
  const command = name === 'run_command' ? str(input, 'CommandLine') : str(input, 'command');
  return command?.trim() ? command : undefined;
}

/** "timeout 2m", "timeout 1m 30s", "timeout 45s", "timeout 500ms" (Claude Code's `timeout` is in milliseconds). */
function timeoutNote(ms: number): string {
  if (ms < 1000) return `timeout ${ms}ms`;
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  if (m === 0) return `timeout ${s}s`;
  return `timeout ${m}m${s % 60 ? ` ${s % 60}s` : ''}`;
}

const field = (input: unknown, key: string): unknown => (input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined);

/** Grep flags as the person would have typed them: "-i", "-n", "-C 3", "multiline", "output content", "first 20". */
function grepNotes(input: unknown): string[] {
  const notes: string[] = [];
  const path = str(input, 'path');
  if (path) notes.push(`in ${path}`);
  const glob = str(input, 'glob');
  if (glob) notes.push(`glob ${glob}`);
  const type = str(input, 'type');
  if (type) notes.push(`type ${type}`);
  for (const flag of ['-i', '-n']) if (field(input, flag) === true) notes.push(flag);
  for (const flag of ['-A', '-B', '-C', 'context']) {
    const n = field(input, flag);
    if (typeof n === 'number') notes.push(`${flag === 'context' ? '-C' : flag} ${n}`);
  }
  if (field(input, 'multiline') === true) notes.push('multiline');
  const mode = str(input, 'output_mode');
  if (mode) notes.push(`output ${mode}`);
  const head = field(input, 'head_limit');
  if (typeof head === 'number') notes.push(`first ${head}`);
  return notes;
}

/** MCP arguments as pretty JSON, capped at `MCP_INPUT_MAX` characters. Undefined for no arguments. */
function mcpArgs(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Object.keys(input).length === 0) return undefined;
  let json: string;
  try {
    json = JSON.stringify(input, null, 2);
  } catch {
    return undefined;
  }
  return json.length > MCP_INPUT_MAX ? `${json.slice(0, MCP_INPUT_MAX)}\n… ${json.length - MCP_INPUT_MAX} more characters` : json;
}

/**
 * What a tool call asked for, unclipped: the full command (with its description, working folder,
 * timeout and "in the background"), a search's pattern and flags, a fetch's URL and prompt, a web
 * search's query, or an MCP tool's arguments. Undefined for calls whose line already shows them in
 * full (Read, Edit, Write and their agy forms, captures, takes) or that asked for nothing.
 */
export function toolInputDetail(name: string, input: unknown): ToolInputDetail | undefined {
  const command = toolCommand(name, input);
  if (command !== undefined) {
    const notes: string[] = [];
    const description = str(input, 'description');
    if (description) notes.push(description);
    const cwd = str(input, 'cwd', 'Cwd');
    if (cwd) notes.push(`in ${cwd}`);
    const timeout = field(input, 'timeout');
    if (typeof timeout === 'number' && timeout > 0) notes.push(timeoutNote(timeout));
    if (field(input, 'run_in_background') === true) notes.push('in the background');
    return { kind: 'command', text: command, notes };
  }
  switch (name) {
    case 'Grep': {
      const pattern = str(input, 'pattern');
      return pattern ? { kind: 'input', text: pattern, notes: grepNotes(input) } : undefined;
    }
    case 'Glob': {
      const pattern = str(input, 'pattern');
      const path = str(input, 'path');
      return pattern ? { kind: 'input', text: pattern, notes: path ? [`in ${path}`] : [] } : undefined;
    }
    case 'WebFetch': {
      const url = str(input, 'url');
      const prompt = str(input, 'prompt');
      return url ? { kind: 'input', text: url, notes: prompt ? [prompt] : [] } : undefined;
    }
    case 'WebSearch': {
      const query = str(input, 'query');
      return query ? { kind: 'input', text: query, notes: [] } : undefined;
    }
  }
  // Captures and takes already show their result in full under the line.
  if (CAPTURE_TOOLS.has(name) || VIDEO_FINISH_TOOLS.has(name)) return undefined;
  if (/^mcp__.+?__.+$/.test(name) || name.startsWith('mcp_')) {
    const text = mcpArgs(input);
    return text ? { kind: 'input', text, notes: [] } : undefined;
  }
  return undefined;
}

const INVISIBLE: ReadonlySet<AgentEvent['type']> = new Set([
  'init',
  'usage',
  'status',
  'partial',
  'permission-request',
  'todos',
  'subagent',
  'subagent-task',
  'background-tasks',
  'plan-usage',
  'session-renewed',
  'stderr',
  'unknown',
  'tool-result',
]);

/** CLI-replayed user lines: a notice (interrupt, local command output), hidden, or a real message. */
function classifyUserText(text: string): { notice: string } | 'hide' | 'user' {
  const t = text.trim();
  if (CLI_INTERRUPT_NOTE.test(t)) return { notice: 'Interrupted by you' };
  const m = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>$/.exec(t);
  if (m) return { notice: clip(m[1]!.trim() || 'Command finished', 160) };
  if (t.startsWith('<command-name>') || t.startsWith('<local-command')) return 'hide';
  return 'user';
}

/**
 * Build transcript rows from one transcript's events (already filtered with `eventsFor`).
 */
export function buildRows(events: readonly AgentEvent[]): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  const calls = new Map<string, { call: ToolCall; row: TranscriptRow }>();
  const subRows = new Map<string, Extract<TranscriptRow, { kind: 'subagent' }>>();
  let open: Extract<TranscriptRow, { kind: 'tools' }> | null = null;

  const push = (row: TranscriptRow) => {
    open = null;
    rows.push(row);
  };

  /** What each permission prompt asked, by request id: named when it expires. */
  const asked = new Map<string, string>();
  let prev: AgentEvent | undefined;
  for (const e of events) {
    const before = prev;
    prev = e;
    if (e.type === 'permission-request') asked.set(e.request.requestId, e.request.summary);
    if (e.type === 'tool-result') {
      const sub = subRows.get(e.toolUseId);
      if (sub) {
        sub.report = { content: e.content, isError: e.isError };
        sub.v = e.seq;
        continue;
      }
      const hit = calls.get(e.toolUseId);
      if (hit) {
        hit.call.result = { content: e.content, isError: e.isError, seq: e.seq };
        hit.row.v = e.seq;
      }
      continue;
    }
    if (e.type === 'auto-denied') {
      // Follows the call's tool-result: the line reads "Blocked by Auto mode", the reason in its expanded output.
      const hit = calls.get(e.toolUseId);
      if (hit) {
        hit.call.autoBlocked = { reason: autoBlockReason(hit.call.result?.content) };
        hit.row.v = e.seq;
      }
      continue;
    }
    if (e.type === 'tool-use') {
      if (SUBAGENT_TOOLS.has(e.name)) {
        const row: Extract<TranscriptRow, { kind: 'subagent' }> = {
          kind: 'subagent',
          key: `sub:${e.toolUseId}`,
          seq: e.seq,
          v: e.seq,
          toolUseId: e.toolUseId,
          description: str(e.input, 'description', 'Role') ?? 'Subagent',
          prompt: str(e.input, 'prompt', 'Prompt') ?? '',
          subagentType: str(e.input, 'subagent_type', 'TypeName'),
        };
        subRows.set(e.toolUseId, row);
        push(row);
        continue;
      }
      const call: ToolCall = { id: e.toolUseId, name: e.name, input: e.input, seq: e.seq, ts: e.ts };
      if (!open) {
        open = { kind: 'tools', key: `tools:${e.seq}`, seq: e.seq, v: e.seq, lines: [] };
        rows.push(open);
      }
      const current: Extract<TranscriptRow, { kind: 'tools' }> = open;
      const last = current.lines[current.lines.length - 1];
      if ((e.name === 'Read' || e.name === 'read_file') && last && last.calls[0]!.name === e.name) last.calls.push(call);
      else current.lines.push({ key: `t:${e.toolUseId}`, calls: [call] });
      current.v = e.seq;
      calls.set(e.toolUseId, { call, row: current });
      continue;
    }
    if (INVISIBLE.has(e.type)) continue;

    const base = { key: `e:${e.seq}`, seq: e.seq, v: e.seq };
    switch (e.type) {
      case 'user-text': {
        // Stored before the parser dropped it: the CLI's image note right after a tool result.
        if (before?.type === 'tool-result' && !e.origin && CLI_IMAGE_NOTE.test(e.text.trim())) break;
        const c = classifyUserText(e.text);
        if (c === 'hide') break;
        if (e.origin === 'oide' && e.notice) push({ ...base, kind: 'oide-notice', line: e.notice, text: e.text });
        else if (c === 'user') push({ ...base, kind: 'user', text: e.text, ...(e.attachments?.length ? { attachments: e.attachments } : {}), ...(e.origin ? { origin: e.origin } : {}) });
        else push({ ...base, kind: 'notice', tone: 'info', text: c.notice });
        break;
      }
      case 'assistant-text':
        if (e.text.trim()) push({ ...base, kind: 'assistant', text: e.text });
        break;
      case 'thinking': {
        // Consecutive thinking blocks of one message read as one collapsed row.
        const prev = rows[rows.length - 1];
        if (prev?.kind === 'thinking') {
          prev.text = prev.text && e.text ? `${prev.text}\n\n${e.text}` : prev.text || e.text;
          prev.v = e.seq;
        } else push({ ...base, kind: 'thinking', text: e.text });
        break;
      }
      case 'result':
        push({
          ...base,
          kind: 'result',
          isError: e.isError,
          subtype: e.subtype,
          durationMs: e.durationMs,
          numTurns: e.numTurns,
          text: e.text,
          localCommand: e.localCommand,
        });
        break;
      case 'error':
        push({ ...base, kind: 'error', message: e.message, code: e.code });
        break;
      case 'rate-limit':
        push({ ...base, kind: 'rate-limit', message: e.message, resetAt: e.resetAt });
        break;
      case 'compact':
        push({
          ...base,
          kind: 'notice',
          tone: e.phase === 'failed' ? 'bad' : 'info',
          text:
            e.phase === 'started'
              ? 'Compacting the conversation…'
              : e.phase === 'done'
                ? `Compacted${e.preTokens && e.postTokens ? ` · ${Math.round(e.preTokens / 1000)}k → ${Math.round(e.postTokens / 1000)}k tokens` : ''}`
                : 'Compacting failed',
        });
        break;
      case 'mode-changed':
        push({ ...base, kind: 'notice', tone: 'info', text: `Mode changed to ${modeName(e.mode)}` });
        break;
      case 'review-submitted':
        push({ ...base, kind: 'review', summary: e.review.summary, checks: e.review.checks });
        break;
      case 'title-changed':
        push({ ...base, kind: 'notice', tone: 'info', text: e.by === 'user' ? `Renamed to “${e.title}”` : `Named the task “${e.title}”` });
        break;
      case 'permission-resolved':
        // An answer shows in the call's own result; only a prompt nobody answered in time gets a line.
        if (e.reason === 'expired') push({ ...base, kind: 'notice', tone: 'warn', text: permissionExpiredText(asked.get(e.requestId)) });
        break;
      case 'exit':
        if (e.code !== 0 || e.signal) push({ ...base, kind: 'notice', tone: 'bad', text: `The CLI process exited${e.code !== null ? ` with code ${e.code}` : ''}${e.signal ? ` (${e.signal})` : ''}` });
        break;
      default:
        break;
    }
  }
  return rows;
}

const MODE_NAMES: Record<string, string> = {
  default: 'Manual',
  manual: 'Manual',
  acceptEdits: 'Edit automatically',
  plan: 'Plan',
  auto: 'Auto',
  bypassPermissions: 'Bypass',
  dontAsk: "Don't ask",
};
export const modeName = (mode: string): string => MODE_NAMES[mode] ?? mode;

// ---------- subagent steps (card rows and the collapsed "latest" line) ----------

export type StepState = 'done' | 'run' | 'need' | 'error';
export interface SubagentStep {
  key: string;
  state: StepState;
  text: string;
  /** The whole text, unclipped: the step's tooltip. */
  full: string;
  meta: string;
}

/**
 * Steps of one subagent from its tagged events: one per tool call, a trailing "working" line
 * from its latest text while it runs, and its report once done.
 */
export function subagentSteps(
  events: readonly AgentEvent[],
  opts: { status?: string; report?: string; pendingToolUseId?: string; waitsForVault?: boolean } = {},
): SubagentStep[] {
  const steps: SubagentStep[] = [];
  const byId = new Map<string, SubagentStep>();
  const vaultAsks = new Set<SubagentStep>();
  let trailing: string | null = null;
  for (const e of events) {
    if (e.type === 'tool-use') {
      trailing = null;
      const diff = toolDiff(e.name, e.input);
      const counts = diff ? diffCounts(diff) : null;
      const step: SubagentStep = {
        key: e.toolUseId,
        state: 'run',
        text: toolLabel(e.name, e.input),
        full: toolLabel(e.name, e.input, Infinity),
        meta: counts ? [counts.additions ? `+${counts.additions}` : '', counts.deletions ? `−${counts.deletions}` : ''].filter(Boolean).join(' ') : '',
      };
      steps.push(step);
      byId.set(e.toolUseId, step);
      if (isVaultAsk(e.name)) vaultAsks.add(step);
    } else if (e.type === 'tool-result') {
      const step = byId.get(e.toolUseId);
      if (step) {
        step.state = e.isError ? 'error' : 'done';
        const vault = vaultAsks.has(step) ? vaultCallMeta({ result: { content: e.content, isError: !!e.isError, seq: e.seq } }) : undefined;
        if (vault) step.meta = vault.text;
        else if (!step.meta && !step.text.startsWith('Read ')) step.meta = firstLine(e.content);
      }
    } else if (e.type === 'assistant-text' && e.text.trim()) {
      trailing = e.text;
    }
  }
  if (opts.waitsForVault) {
    for (const s of vaultAsks) if (s.state === 'run') Object.assign(s, { state: 'need', meta: 'waiting for you' });
  }
  const active = opts.status === 'running' || opts.status === 'needs-permission' || opts.status === undefined;
  if (opts.pendingToolUseId) {
    const s = byId.get(opts.pendingToolUseId);
    if (s) {
      s.state = 'need';
      s.meta = 'waiting for you';
    }
  } else if (opts.status === 'needs-permission') {
    const last = [...steps].reverse().find((s) => s.state === 'run');
    if (last) {
      last.state = 'need';
      last.meta = 'waiting for you';
    }
  }
  if (!active) for (const s of steps) if (s.state === 'run') s.state = 'done';
  if (active && trailing && opts.status === 'running') steps.push({ key: 'trailing', state: 'run', text: clip(trailing, 90), full: clip(trailing, 2000), meta: '' });
  if (opts.status === 'done' && opts.report) {
    const first = opts.report.split('\n')[0] ?? opts.report;
    steps.push({ key: 'report', state: 'done', text: clip(first, 90), full: clip(first, 2000), meta: '' });
  }
  return steps;
}

/** Files a subagent touched, for "read 6 files" / "package.json" / "2 files". */
export function subagentFiles(events: readonly AgentEvent[]): string {
  const written = new Set<string>();
  const read = new Set<string>();
  for (const e of events) {
    if (e.type !== 'tool-use') continue;
    const p = toolPath(e.input);
    if (!p) continue;
    if (e.name === 'Read') read.add(p);
    else if (e.name === 'Edit' || e.name === 'Write' || e.name === 'MultiEdit' || e.name === 'NotebookEdit') written.add(p);
  }
  if (written.size === 1) return [...written][0]!.split(/[\\/]/).pop()!;
  if (written.size > 1) return `${written.size} files`;
  if (read.size) return `read ${read.size} ${read.size === 1 ? 'file' : 'files'}`;
  return 'no files yet';
}

/** Slash commands the CLI reported in its latest init (`slash_commands`), if any. */
export function reportedSlashCommands(events: readonly AgentEvent[]): string[] | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'init' && e.parentToolUseId === undefined && e.slashCommands?.length) return e.slashCommands;
  }
  return undefined;
}
