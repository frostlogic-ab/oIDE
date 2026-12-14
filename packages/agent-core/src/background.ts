import { BACKGROUND_OUTPUT_TAIL, type AgentEvent, type AgentProvider, type BackgroundCommandInfo, type BackgroundCommandStatus } from '@oide/protocol';

/**
 * BackgroundCommandTracker: one per agent. Builds one record per command the agent left running, from the
 * agent's event stream, as SubagentTracker does for subagents. Nothing is stored besides the events and the
 * summary: a new tracker starts from the summary's list (see `initial`).
 *
 * Claude Code (CLI 2.1.333, tools/fake-claude/fixtures/real-background-*.jsonl; wiki cli-integration ›
 * Background commands):
 * - Launch: `Bash {command, description, run_in_background: true[, timeout]}` (lead or subagent), then
 *   `system/task_started {task_id, tool_use_id, is_backgrounded: true, task_type: "local_bash"}` (a subagent's: its own
 *   Bash call's tool_use_id, plus `owned_by_subagent`, `parent_task_id`; real-background-subagent.jsonl) and the result
 *   "Command running in background with ID: <id>. Output is being written to: <file> …" with
 *   `tool_use_result.backgroundTaskId`. A foreground Bash past its `timeout` is moved there the same way ("…was
 *   moved to the background (ID: <id>)… If it is still running after 30m in the background, it will be stopped").
 * - Output: no output tool in 2.1.333; the agent `Read`s the output file. Each such read refreshes the tail.
 * - End: `task_updated {patch: {status}}` then `task_notification {status, summary}`: `completed` / `failed`
 *   ("…failed with exit code 3"), `killed` + `stopped` for the agent's `TaskStop`, for oIDE's `stop_task`, and for
 *   its background time limit ("…was stopped after reaching its background time limit"). A task that leaves
 *   `background_tasks_changed.tasks[]` without either is gone too.
 *
 * Codex (0.172.0, tools/codex-fixtures real-background*.jsonl) and agy (1.5.30, tools/agy-fixtures
 * real-background*.jsonl) have no launch notice: a command call (Codex `Bash`, agy `run_command`) still open when
 * its turn ends is running in the background. Its tool-result, possibly turns later, ends it with the CLI's exit
 * code; agy's "Command was terminated by signal or canceled." is the agent's `manage_task kill`.
 *
 * When the agent's CLI process exits, every command still running is `stopped` (they were its children).
 */

/** Claude Code tool calls that can start a background command. */
const CLAUDE_COMMAND_TOOLS = new Set(['Bash']);
/** Codex / agy command calls: background when still open at the end of their turn. */
const OPEN_COMMAND_TOOLS = new Set(['Bash', 'run_command']);
const KILL_TOOLS = new Set(['TaskStop']);
const LAUNCHED = /running in background with ID: ([A-Za-z0-9_-]{1,200})/;
const MOVED = /moved to the background \(ID: ([A-Za-z0-9_-]{1,200})\)/;
const MOVED_HEAD = /\n?Command did not complete within [\s\S]*$/;
const MOVED_LIMIT = /still running after (\d{1,5})m in the background/;
const OUTPUT_FILE = /Output is being written to: (\S+)/;
const EXIT_CODE = /exit code (-?\d{1,10})/i;
const TIME_LIMIT = /time limit/i;
const AGY_TERMINATED = /^Command was terminated by signal or canceled\./;
const AGY_OUTPUT = /\n\nCommand output:\n([\s\S]*)$/;
const CODEX_EXIT = /\n?\(exit -?\d+\)$/;
const READ_LINE = /^\s*\d+\t/;

interface Call {
  toolUseId: string;
  name: string;
  command: string;
  description?: string;
  subagentId?: string;
  /** Bash `timeout` of a `run_in_background` call: the limit the CLI stops it at. */
  timeoutMs?: number;
  processId?: string;
  ts: number;
}

interface Entry {
  info: BackgroundCommandInfo;
  /** The CLI's own end report arrived (task_notification, or the call's result): nothing later changes the status. */
  settled: boolean;
  outputFile?: string;
}

export interface BackgroundTrackerOptions {
  /** The agent's CLI (unset = Claude Code): which launch shapes apply. */
  provider?: AgentProvider;
  /** The list from the summary this tracker starts from. Its process is gone, so what was running is `stopped`. */
  initial?: BackgroundCommandInfo[];
  /** When the initial list's running commands are taken as stopped (default: now). */
  now?: number;
}

function tail(s: string): string {
  return s.length > BACKGROUND_OUTPUT_TAIL ? s.slice(-BACKGROUND_OUTPUT_TAIL) : s;
}

/** A Read result (`cat -n` lines, "1\tstep 1") back to the file's text. Unchanged when it is not in that form. */
export function readResultText(content: string): string {
  const lines = content.split('\n');
  if (lines.at(-1)?.trim() === '') lines.pop();
  if (!lines.length || !lines.every((l) => READ_LINE.test(l))) return content;
  // The last numbered line is the empty one after the file's final newline.
  if (lines.at(-1)!.replace(READ_LINE, '') === '') lines.pop();
  return lines.map((l) => `${l.replace(READ_LINE, '')}\n`).join('');
}

function samePath(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  return n(a) === n(b);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

export class BackgroundCommandTracker {
  private readonly entries = new Map<string, Entry>();
  /** Command calls without a result yet, by tool_use id. */
  private readonly calls = new Map<string, Call>();
  /** Background command by the tool_use id that started it. */
  private readonly byTool = new Map<string, string>();
  /** Read calls of a command's output file → that command. */
  private readonly reads = new Map<string, string>();
  /** The agent's kill-tool calls → the task id they stop. */
  private readonly kills = new Map<string, string>();
  private readonly claude: boolean;

  constructor(
    readonly agentId: string,
    opts: BackgroundTrackerOptions = {},
  ) {
    this.claude = !opts.provider || opts.provider === 'claude';
    const now = opts.now ?? Date.now();
    for (const c of opts.initial ?? []) {
      const info: BackgroundCommandInfo = c.status === 'running' ? { ...c, status: 'stopped', endedAt: c.endedAt ?? now } : { ...c };
      this.entries.set(info.id, { info, settled: true });
      this.byTool.set(info.toolUseId, info.id);
    }
  }

  /** Feed one event. Returns the commands whose record changed. */
  onEvent(e: AgentEvent): BackgroundCommandInfo[] {
    const changed = new Set<Entry>();
    switch (e.type) {
      case 'tool-use':
        this.onToolUse(e);
        break;
      case 'tool-result':
        this.onToolResult(e, changed);
        break;
      case 'subagent-task':
        this.onTask(e, changed);
        break;
      case 'background-tasks':
        if (this.claude && e.tasks) {
          const live = new Set(e.tasks.map((t) => t.taskId));
          for (const entry of this.entries.values()) {
            if (entry.info.status === 'running' && !live.has(entry.info.id) && this.end(entry, 'stopped', e.ts, false)) changed.add(entry);
          }
        }
        break;
      case 'result':
        // Codex / agy: a command call the turn left open runs on in the background.
        if (!this.claude && !e.parentToolUseId) {
          for (const call of this.calls.values()) {
            if (!OPEN_COMMAND_TOOLS.has(call.name) || this.byTool.has(call.toolUseId)) continue;
            changed.add(this.start(call.processId ?? call.toolUseId, call));
          }
        }
        break;
      case 'exit':
        this.calls.clear();
        for (const entry of this.entries.values()) {
          if (entry.info.status === 'running' && this.end(entry, 'stopped', e.ts, true)) changed.add(entry);
        }
        break;
      default:
        break;
    }
    return [...changed].map((x) => ({ ...x.info }));
  }

  private onToolUse(e: Extract<AgentEvent, { type: 'tool-use' }>): void {
    const input = (e.input && typeof e.input === 'object' ? e.input : {}) as Record<string, unknown>;
    if (this.claude && KILL_TOOLS.has(e.name)) {
      const taskId = str(input.task_id);
      if (taskId) this.kills.set(e.toolUseId, taskId);
      return;
    }
    if (this.claude && e.name === 'Read') {
      const path = str(input.file_path);
      const entry = path ? this.byOutputFile(path) : undefined;
      if (entry) this.reads.set(e.toolUseId, entry.info.id);
      return;
    }
    const tools = this.claude ? CLAUDE_COMMAND_TOOLS : OPEN_COMMAND_TOOLS;
    if (!tools.has(e.name) || this.calls.has(e.toolUseId) || this.byTool.has(e.toolUseId)) return;
    const command = str(input.command) ?? str(input.CommandLine);
    if (!command) return;
    const description = str(input.description) ?? str(input.toolSummary);
    const timeout = input.timeout;
    const timeoutMs = input.run_in_background === true && typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0 ? timeout : undefined;
    const processId = str(input.processId);
    this.calls.set(e.toolUseId, {
      toolUseId: e.toolUseId,
      name: e.name,
      command,
      ...(description ? { description } : {}),
      ...(e.parentToolUseId ? { subagentId: e.parentToolUseId } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
      ...(processId ? { processId } : {}),
      ts: e.ts,
    });
  }

  private onToolResult(e: Extract<AgentEvent, { type: 'tool-result' }>, changed: Set<Entry>): void {
    // The agent read a command's output file.
    const readOf = this.reads.get(e.toolUseId);
    if (readOf !== undefined) {
      this.reads.delete(e.toolUseId);
      const entry = this.entries.get(readOf);
      if (entry && !e.isError) {
        const text = tail(readResultText(e.content));
        if (text !== entry.info.outputTail) {
          entry.info.outputTail = text;
          changed.add(entry);
        }
      }
      return;
    }
    // The agent's kill tool answered.
    const killed = this.kills.get(e.toolUseId);
    if (killed !== undefined) {
      this.kills.delete(e.toolUseId);
      const entry = this.entries.get(killed);
      if (entry && !e.isError && this.end(entry, 'stopped', e.ts, false)) changed.add(entry);
      return;
    }
    // A background command's own call ends (Codex / agy, turns after it started).
    const id = this.byTool.get(e.toolUseId);
    if (id !== undefined && !this.claude) {
      this.calls.delete(e.toolUseId);
      const entry = this.entries.get(id);
      if (entry && this.finishOpenCall(entry, e)) changed.add(entry);
      return;
    }
    const call = this.calls.get(e.toolUseId);
    if (!call) return;
    this.calls.delete(e.toolUseId);
    if (!this.claude) return; // It ended inside its own turn: never a background command.
    const taskId = e.backgroundTaskId ?? LAUNCHED.exec(e.content)?.[1] ?? MOVED.exec(e.content)?.[1];
    if (!taskId) return;
    const entry = this.entries.get(taskId) ?? this.start(taskId, call);
    const file = OUTPUT_FILE.exec(e.content)?.[1];
    if (file) entry.outputFile = file;
    if (MOVED.test(e.content)) {
      // A foreground command moved past its timeout: what it printed so far heads the result.
      const head = e.content.replace(MOVED_HEAD, '');
      if (head.trim() && !entry.info.outputTail) entry.info.outputTail = tail(head);
      const limit = MOVED_LIMIT.exec(e.content)?.[1];
      if (limit && !entry.info.timeoutMs) entry.info.timeoutMs = Number(limit) * 60_000;
    }
    changed.add(entry);
  }

  private onTask(e: Extract<AgentEvent, { type: 'subagent-task' }>, changed: Set<Entry>): void {
    if (!this.claude) return;
    if (e.taskType && e.taskType !== 'local_bash') return;
    let entry = this.entries.get(e.taskId);
    if (!entry && e.phase === 'started' && e.backgrounded === true && e.toolUseId) {
      const call = this.calls.get(e.toolUseId);
      if (call) entry = this.start(e.taskId, call);
    }
    if (!entry) return;
    changed.add(entry);
    if (e.outputFile) entry.outputFile = e.outputFile;
    if (e.phase !== 'updated' && e.phase !== 'notification') return;
    const st = e.status?.toLowerCase();
    const status: BackgroundCommandStatus | undefined =
      st === 'completed'
        ? 'done'
        : st === 'failed' || st === 'error'
          ? 'failed'
          : st === 'killed' || st === 'stopped' || st === 'cancelled'
            ? e.summary && TIME_LIMIT.test(e.summary)
              ? 'timed-out'
              : 'stopped'
            : undefined;
    const notified = e.phase === 'notification';
    if (status) this.end(entry, status, e.ts, notified);
    const code = notified && e.summary ? EXIT_CODE.exec(e.summary)?.[1] : undefined;
    if (code !== undefined && entry.info.exitCode === undefined) entry.info.exitCode = Number(code);
  }

  /** Codex / agy: the command's call completed; its result is the whole output and the exit code. */
  private finishOpenCall(entry: Entry, e: Extract<AgentEvent, { type: 'tool-result' }>): boolean {
    if (entry.settled) return false;
    const agyTerminated = AGY_TERMINATED.test(e.content);
    const output = AGY_OUTPUT.exec(e.content)?.[1] ?? e.content.replace(CODEX_EXIT, '');
    if (output.trim()) entry.info.outputTail = tail(output);
    if (e.exitCode !== undefined) entry.info.exitCode = e.exitCode;
    const failed = e.isError || (e.exitCode !== undefined && e.exitCode !== 0);
    // A stop by oIDE reads as a failure (Codex: exit -1; agy: exit 1, ADR 0054); agy's own kill says so.
    const status: BackgroundCommandStatus = agyTerminated || (failed && entry.info.stopRequested) ? 'stopped' : failed ? 'failed' : 'done';
    this.end(entry, status, e.ts, true);
    return true;
  }

  private start(id: string, call: Call): Entry {
    const info: BackgroundCommandInfo = {
      id,
      agentId: this.agentId,
      toolUseId: call.toolUseId,
      ...(call.subagentId ? { subagentId: call.subagentId } : {}),
      command: call.command,
      ...(call.description ? { description: call.description } : {}),
      status: 'running',
      startedAt: call.ts,
      ...(call.timeoutMs ? { timeoutMs: call.timeoutMs } : {}),
    };
    const entry: Entry = { info, settled: false };
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.byTool.set(call.toolUseId, id);
    return entry;
  }

  /** End (or re-state, before the CLI's own report) a command. False when nothing changed. */
  private end(entry: Entry, status: BackgroundCommandStatus, ts: number, settle: boolean): boolean {
    if (entry.settled) return false;
    if (settle) entry.settled = true;
    if (entry.info.status === status) return settle;
    entry.info.status = status;
    entry.info.endedAt ??= ts;
    return true;
  }

  private byOutputFile(path: string): Entry | undefined {
    let hit: Entry | undefined;
    // The latest command writing there (paths differ per task; sanitized recordings share one).
    for (const entry of this.entries.values()) if (entry.outputFile && samePath(entry.outputFile, path)) hit = entry;
    return hit;
  }

  /** oIDE asked the CLI to stop it (ADR 0054). Returns its record, or undefined when it is unknown. */
  requestStop(id: string): BackgroundCommandInfo | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    entry.info.stopRequested = true;
    return { ...entry.info };
  }

  /** The stop did not take (the CLI refused, or the command still ran after the wait): it is no longer under way. */
  clearStop(id: string): BackgroundCommandInfo | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    delete entry.info.stopRequested;
    return { ...entry.info };
  }

  get(id: string): BackgroundCommandInfo | undefined {
    const e = this.entries.get(id);
    return e ? { ...e.info } : undefined;
  }

  /** Every command, oldest first. */
  list(): BackgroundCommandInfo[] {
    return [...this.entries.values()].map((e) => ({ ...e.info }));
  }

  running(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.info.status === 'running') n++;
    return n;
  }
}
