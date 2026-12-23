import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AgentEvent, type AgentEventDraft, type AgentSpec, type BackgroundCommandInfo, type PermissionMode, type UserMessage } from '@oide/protocol';
import type { LaunchPlan } from './args.js';
import { resolveSpawn } from './cli.js';
import { toStreamJson, type ArtifactResolver, type StreamJsonUserMessage } from './messages.js';
import type { Killer, ListProcesses } from './process-tree.js';
import { ParseContext, parseLine, type RawControlRequest, type RawControlResponse } from './parser.js';
import { UsageLedger } from './usage-ledger.js';

/** The driver interface from the build brief. All CLI knowledge lives behind it. */
export interface AgentDriver {
  start(spec: AgentSpec, options?: DriverStartOptions): Promise<AgentHandle>;
}

export interface AgentHandle {
  id: string;
  sessionId: string;
  events: AsyncIterable<AgentEvent>;
  send(msg: UserMessage): void;
  interrupt(): Promise<void>;
  setMode(mode: PermissionMode): Promise<void>;
  /** Switch the model of the running session, when the CLI can (ACP `session/set_model`). Without it the supervisor relaunches. */
  setModel?(model: string): Promise<void>;
  /** ACP: a queued prompt was held by an interrupt before it went out (Pause while starting). */
  hasHeld?(): boolean;
  /** ACP: send the held prompt now (Resume). */
  releaseHeld?(): void;
  /**
   * Stop one background command the agent left running, never the agent (ADR 0054). `sent`: the stop went out
   * and the CLI's own report ends the command; `ended`: the CLI says it had already ended. Throws (ControlError)
   * when the CLI refuses or cannot. Absent: this CLI has no way to stop one command.
   */
  stopBackgroundCommand?(cmd: BackgroundCommandInfo): Promise<'sent' | 'ended'>;
  /**
   * Whether a process just started came up: true once the CLI answered a request (or is still running after a wait),
   * false when it exited. Claude Code only, which reports its session (init) no earlier than its first turn; Codex and
   * Antigravity report theirs when it starts. Only for a process that runs no turn.
   */
  cameUp?(): Promise<boolean>;
  dispose(): Promise<void>;
  /** Extras beyond the brief's interface. */
  readonly pid: number | undefined;
  readonly alive: boolean;
  readonly exited: Promise<ExitInfo>;
  /** Last stderr lines (never contains env values; the CLI's own output only). */
  stderrTail(): string[];
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
}

export interface DriverStartOptions {
  agentId: string;
  sessionId: string;
  cwd: string;
  launch: LaunchPlan;
  /** Shared per-agent sequence so supervisor-made events interleave monotonically. */
  nextSeq?: () => number;
  resolveArtifact?: ArtifactResolver;
  /** Every stdout line as received, for raw storage (including lines that yield no events). */
  onRawLine?: (line: string) => void;
  log?: (message: string, detail?: unknown) => void;
  /**
   * ACP agents (Antigravity): show a permission request to the user and wait for the answer (the
   * supervisor wires it to the broker, so it is the same prompt as a Claude Code agent's). Aborted when
   * the turn is cancelled. Unused by the Claude Code driver, whose prompts arrive over MCP.
   */
  requestPermission?: (toolName: string, input: unknown, toolUseId: string | undefined, signal: AbortSignal) => Promise<{ behavior: 'allow' } | { behavior: 'deny'; message?: string }>;
  /** How long to wait for a control_response before falling back. */
  controlTimeoutMs?: number;
  /** Grace period after closing stdin before killing the process tree. */
  disposeGraceMs?: number;
  /** ACP: how long agy must be quiet before a turn it started itself counts as over (tests shorten it). */
  backgroundSettleMs?: number;
  platform?: NodeJS.Platform;
  /** agy's Stop on a background command (ADR 0054): how processes are listed and ended (tests replace them). */
  processTree?: { list?: ListProcesses; killer?: Killer; graceMs?: number };
}

/** How long `cameUp` waits for the CLI's first answer before it takes a running process as good. */
const CAME_UP_WAIT_MS = 15_000;

export class ControlError extends Error {
  override name = 'ControlError';
}

const rawByEvent = new WeakMap<AgentEvent, string>();
/** The raw stdout JSON line an event was parsed from (set on the first event of each line). */
export function rawJsonOf(e: AgentEvent): string | undefined {
  return rawByEvent.get(e);
}

/** Single-consumer async queue. */
class EventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: Array<(r: IteratorResult<T>) => void> = [];
  private ended = false;
  push(item: T): void {
    if (this.ended) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }
  end(): void {
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.ended) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

/** Kill a process and its children. Windows: `taskkill /T /F`; POSIX: the process group. */
export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null) return;
  if (platform === 'win32') {
    try {
      // Absolute path: a bare `taskkill` could resolve to a file in the current folder (SEC-01).
      const taskkill = join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      const tk = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      tk.on('error', () => child.kill());
    } catch {
      child.kill();
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  }, 2000).unref();
}

/**
 * Splits a chunked stream into lines (without the line end). Only each new chunk is searched for
 * line ends: a large line (a big tool result) arrives in many chunks, and searching and re-slicing
 * the whole buffer on each one made reading it quadratic in its length.
 */
export class LineSplitter {
  private rest = '';
  /** Complete lines not handed out yet, because a callback threw before their turn. */
  private pending: string[] = [];

  push(chunk: string, onLine: (line: string) => void): void {
    const lines = this.pending;
    this.pending = [];
    let start = 0;
    let i: number;
    while ((i = chunk.indexOf('\n', start)) >= 0) {
      lines.push(this.rest + chunk.slice(start, i));
      this.rest = '';
      start = i + 1;
    }
    this.rest += start === 0 ? chunk : chunk.slice(start);
    this.deliver(lines, onLine);
  }

  /** The stream ended: hands out what is left, including a last line without a line end. */
  end(onLine: (line: string) => void): void {
    const lines = this.pending;
    this.pending = [];
    if (this.rest) lines.push(this.rest);
    this.rest = '';
    this.deliver(lines, onLine);
  }

  private deliver(lines: string[], onLine: (line: string) => void): void {
    for (let n = 0; n < lines.length; n++) {
      try {
        onLine(lines[n]!);
      } catch (err) {
        // Like the buffer this replaced: the lines after the one that threw are not lost.
        this.pending = lines.slice(n + 1);
        throw err;
      }
    }
  }
}

class CliAgentHandle implements AgentHandle {
  readonly id: string;
  sessionId: string;
  readonly events: EventQueue<AgentEvent> = new EventQueue();
  readonly exited: Promise<ExitInfo>;
  private resolveExit!: (e: ExitInfo) => void;
  private readonly child: ChildProcess;
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly stdoutBuf = new LineSplitter();
  private readonly stderrBuf = new LineSplitter();
  private readonly stderrLines: string[] = [];
  private isAlive = true;
  private ownSeq = 0;
  private readonly usage = new UsageLedger();
  /** Tool calls of this process awaiting their result (an Auto-mode block is summarized from its call). */
  private readonly parseContext = new ParseContext();

  constructor(
    private readonly opts: DriverStartOptions,
    private readonly platform: NodeJS.Platform,
  ) {
    this.id = opts.agentId;
    this.sessionId = opts.sessionId;
    this.exited = new Promise((r) => (this.resolveExit = r));
    const target = resolveSpawn(opts.launch.command, opts.launch.args, platform);
    this.child = spawn(target.file, target.args, {
      cwd: opts.cwd,
      env: opts.launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: platform !== 'win32',
      ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    this.child.stdout!.setEncoding('utf8');
    this.child.stderr!.setEncoding('utf8');
    this.child.stdout!.on('data', (d: string) => this.onStdout(d));
    this.child.stderr!.on('data', (d: string) => this.onStderr(d));
    this.child.stdin!.on('error', (err) => opts.log?.('agent stdin error', err.message));
    this.child.on('error', (err) => {
      this.emit({ type: 'error', message: `Could not start the Claude Code CLI: ${err.message}`, code: 'spawn' });
      this.finish({ code: null, signal: null });
    });
    this.child.on('close', (code, signal) => {
      // Both skip blank lines themselves.
      this.stdoutBuf.end((line) => this.onLine(line));
      this.stderrBuf.end((line) => this.pushStderr(line));
      this.finish({ code, signal: signal ?? null });
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }
  get alive(): boolean {
    return this.isAlive;
  }
  stderrTail(): string[] {
    return [...this.stderrLines];
  }

  private nextSeq(): number {
    return this.opts.nextSeq ? this.opts.nextSeq() : this.ownSeq++;
  }

  private emit(draft: AgentEventDraft, raw?: string): void {
    const candidate = { ...draft, agentId: this.id, seq: this.nextSeq(), ts: Date.now() };
    const parsed = AgentEvent.safeParse(candidate);
    if (!parsed.success) {
      this.opts.log?.('dropping invalid normalized event', parsed.error.message);
      return;
    }
    if (raw !== undefined) rawByEvent.set(parsed.data, raw);
    if (parsed.data.type === 'init' && parsed.data.sessionId) this.sessionId = parsed.data.sessionId;
    this.events.push(parsed.data);
  }

  private finish(info: ExitInfo): void {
    if (!this.isAlive) return;
    this.isAlive = false;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ControlError('Agent process exited'));
      this.pending.delete(id);
    }
    this.emit({ type: 'exit', code: info.code, signal: info.signal });
    this.events.end();
    this.resolveExit(info);
  }

  private onStdout(chunk: string): void {
    this.stdoutBuf.push(chunk, (line) => this.onLine(line));
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    this.opts.onRawLine?.(trimmed);
    const parsed = parseLine(trimmed, this.opts.log, this.parseContext);
    if (parsed.control) this.onControlResponse(parsed.control);
    if (parsed.controlRequest) this.onControlRequest(parsed.controlRequest);
    const events = parsed.events.flatMap((d) => this.usage.filter(d));
    events.forEach((d, idx) => this.emit(d, idx === 0 ? trimmed : undefined));
  }

  private onStderr(chunk: string): void {
    this.stderrBuf.push(chunk, (line) => this.pushStderr(line));
  }

  private pushStderr(line: string): void {
    const text = line.replace(/\r$/, '').slice(0, 4000);
    if (!text.trim()) return;
    this.stderrLines.push(text);
    if (this.stderrLines.length > 50) this.stderrLines.shift();
    this.emit({ type: 'stderr', text });
  }

  private onControlResponse(c: RawControlResponse): void {
    const p = this.pending.get(c.response.request_id);
    if (!p) return;
    this.pending.delete(c.response.request_id);
    clearTimeout(p.timer);
    if (c.response.subtype === 'success') p.resolve(c.response.response);
    else p.reject(new ControlError(c.response.error ?? `control request failed (${c.response.subtype})`));
  }

  /** The CLI asking us something (e.g. can_use_tool without a prompt tool). oIDE answers through MCP instead. */
  private onControlRequest(r: RawControlRequest): void {
    this.opts.log?.(`unsupported control request from CLI: ${r.request.subtype}`);
    this.write({ type: 'control_response', response: { subtype: 'error', request_id: r.request_id, error: `oIDE does not handle ${r.request.subtype} over stdio` } });
  }

  private write(obj: unknown): boolean {
    const stdin = this.child.stdin;
    if (!this.isAlive || !stdin || stdin.destroyed || stdin.writableEnded) return false;
    stdin.write(`${JSON.stringify(obj)}\n`);
    return true;
  }

  sendRaw(msg: StreamJsonUserMessage): void {
    if (!this.write(msg)) this.emit({ type: 'error', message: 'The agent process is not running; message not delivered', code: 'protocol' });
  }

  send(msg: UserMessage): void {
    this.sendRaw(toStreamJson(msg, this.opts.resolveArtifact));
  }

  /** Send a control request (`interrupt`, `set_permission_mode`) and await its control_response. */
  control(subtype: string, extra: Record<string, unknown> = {}, timeoutMs = this.opts.controlTimeoutMs ?? 5000): Promise<unknown> {
    const request_id = `oide-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new ControlError(`control request ${subtype} timed out`));
      }, timeoutMs);
      this.pending.set(request_id, { resolve, reject, timer });
      if (!this.write({ type: 'control_request', request_id, request: { subtype, ...extra } })) {
        clearTimeout(timer);
        this.pending.delete(request_id);
        reject(new ControlError('Agent process is not running'));
      }
    });
  }

  async interrupt(): Promise<void> {
    if (!this.isAlive) return;
    try {
      await this.control('interrupt');
    } catch (err) {
      this.opts.log?.('interrupt control request failed; sending SIGINT', (err as Error).message);
      if (this.isAlive) this.child.kill('SIGINT');
    }
  }

  async setMode(mode: PermissionMode): Promise<void> {
    await this.control('set_permission_mode', { mode });
  }

  /** An interrupt with no turn to end: the CLI answers it as soon as it reads stdin (0.4 s, checked on 2.1.354). */
  async cameUp(): Promise<boolean> {
    // No answer is no failure (a CLI slow to start): `interrupt()` would end the process then.
    await this.control('interrupt', {}, CAME_UP_WAIT_MS).catch(() => undefined);
    return this.isAlive;
  }

  /**
   * Claude Code's `stop_task` control request (ADR 0054). The CLI answers `success` even for an id it does not
   * know, so the answer proves nothing: the task's `task_notification` (or a task list without it) does.
   */
  async stopBackgroundCommand(cmd: BackgroundCommandInfo): Promise<'sent'> {
    await this.control('stop_task', { task_id: cmd.id });
    return 'sent';
  }

  async dispose(): Promise<void> {
    if (!this.isAlive) return;
    try {
      this.child.stdin?.end();
    } catch {
      /* already closed */
    }
    const grace = this.opts.disposeGraceMs ?? 3000;
    const timedOut = await Promise.race([this.exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), grace).unref())]);
    if (timedOut && this.isAlive) {
      killTree(this.child, this.platform);
      await Promise.race([this.exited, new Promise((r) => setTimeout(r, 5000).unref())]);
    }
  }
}

/** The v1 driver: the user's own `claude` binary in stream-json mode. */
export class ClaudeCliDriver implements AgentDriver {
  constructor(private readonly defaults: { platform?: NodeJS.Platform; log?: (m: string, d?: unknown) => void } = {}) {}

  async start(_spec: AgentSpec, options?: DriverStartOptions): Promise<AgentHandle> {
    if (!options) throw new Error('ClaudeCliDriver.start needs DriverStartOptions (build them with buildLaunch)');
    const opts = { ...options, ...(options.log || !this.defaults.log ? {} : { log: this.defaults.log }) };
    const handle = new CliAgentHandle(opts, options.platform ?? this.defaults.platform ?? process.platform);
    if (options.launch.firstMessage) handle.sendRaw(options.launch.firstMessage);
    return handle;
  }
}
