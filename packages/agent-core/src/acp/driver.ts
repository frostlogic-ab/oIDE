import { spawn, type ChildProcess } from 'node:child_process';
import { AgentEvent, PermissionMode, type AgentEventDraft, type AgentSpec, type UserMessage } from '@oide/protocol';
import { resolveSpawn } from '../cli.js';
import { ControlError, killTree, LineSplitter, type AgentDriver, type AgentHandle, type DriverStartOptions, type ExitInfo } from '../driver.js';
import { toStreamJson, type StreamJsonUserMessage } from '../messages.js';
import { JsonRpcClosedError, JsonRpcPeer, JsonRpcRequestError, type IncomingRequest, type JsonRpcSettled } from './jsonrpc.js';
import type { AcpLaunch } from './launch.js';
import { AcpInitializeResult, AcpPromptResult, AcpRequestPermission, AcpSessionResult, agyPlanName, type AcpInitializeResult as InitResult } from './schemas.js';
import { AcpTranslator, acpToolInput, acpToolName, agyModeId, oideModeOf } from './translate.js';

/**
 * The Agent Client Protocol driver (ADR 0030): the user's own `agy acp` process, one session per
 * agent, JSON-RPC over stdio. oIDE is the ACP client: it sends prompts, answers the agent's
 * `session/request_permission` through the same prompts Claude Code agents use, and normalizes
 * `session/update` notifications into oIDE events. Verified against agy 1.5.20 (tools/agy-fixtures).
 */

/** ACP prompt content blocks (text, and images: agy advertises `promptCapabilities.image`). */
type AcpPromptBlock = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

/**
 * oIDE's messages name its tools as the Claude Code CLI does (`mcp__oide__artifacts_read` in context chips,
 * artifact messages, review feedback); agy names the same tools `mcp_oide_artifacts_read` (as agyContract does
 * for the system prompt).
 */
function agyToolNames(text: string): string {
  return text.replace(/mcp__oide__/g, 'mcp_oide_');
}

export function toAcpPrompt(msg: StreamJsonUserMessage): AcpPromptBlock[] {
  const c = msg.message.content;
  if (typeof c === 'string') return [{ type: 'text', text: agyToolNames(c) }];
  return c.map((b) => (b.type === 'text' ? { type: 'text' as const, text: agyToolNames(b.text) } : { type: 'image' as const, mimeType: b.source.media_type, data: b.source.data }));
}

/** Errors of a turn: the agent CLI's sign-in is missing, or the plan's quota ran out. */
const AUTH = /authentication required|unauthenticated|not (?:signed|logged) in|please (?:sign|log) in|\b401\b/i;
const RATE = /RESOURCE_EXHAUSTED|\b429\b|quota|rate.?limit|too many requests/i;

/** Claude Code's tools whose bare-name rule means the same agy tool (agy 1.5.20 names, recorded). */
const CLAUDE_TOOL_TO_AGY: Readonly<Record<string, string>> = { Read: 'read_file', Write: 'write_file', Edit: 'edit_file', MultiEdit: 'edit_file' };

/**
 * A rule written in Claude Code's syntax, as agy would name it: `Bash(git push:*)` / `PowerShell(…)` →
 * `run_command(git push:*)`, `mcp__github__create_issue` → `mcp_github_create_issue`, `mcp__github` and
 * `mcp__github__*` → every `mcp_github_` tool, `Edit` → `edit_file`. Settings › Permissions and
 * `.oide/permissions.json` hold Claude Code rules (written before agy existed), so a deny rule there must
 * not stop protecting the project when the agent runs on agy. Undefined for a rule that is already agy's.
 */
export function claudeRuleForAgy(rule: string): { rule: string } | { toolPrefix: string } | undefined {
  const shell = /^(?:Bash|PowerShell)(\(.*\))?$/s.exec(rule);
  if (shell) return { rule: `run_command${shell[1] ?? ''}` };
  if (CLAUDE_TOOL_TO_AGY[rule]) return { rule: CLAUDE_TOOL_TO_AGY[rule] };
  if (!rule.startsWith('mcp__')) return undefined;
  const rest = rule.slice(5);
  const i = rest.indexOf('__', 1);
  if (i === -1) return rest ? { toolPrefix: `mcp_${rest}_` } : undefined;
  const server = rest.slice(0, i);
  const tool = rest.slice(i + 2);
  return !tool || tool === '*' ? { toolPrefix: `mcp_${server}_` } : { rule: `mcp_${server}_${tool}` };
}

/**
 * True when one of `rules` covers an agy tool call: the bare tool name, its exact suggested rule
 * (`run_command(npm test)`), or a command prefix ending in `:*` (`run_command(git push:*)`). Rules in Claude
 * Code's syntax count as their agy equivalent (`claudeRuleForAgy`); this is only used for deny rules.
 */
export function agyRuleMatches(rules: readonly string[], toolName: string, input: unknown): boolean {
  const cmd = toolName === 'run_command' && input && typeof input === 'object' ? (input as { CommandLine?: unknown }).CommandLine : undefined;
  const command = typeof cmd === 'string' ? cmd.replace(/\s+/g, ' ').trim() : undefined;
  // Each part of a compound command is checked too (`cd app && git push`, `a & b`, `(b)`, `$(b)`), as the Claude Code CLI does.
  // Best effort, like Claude Code's own: `bash -c "…"` and similar wrappers are not looked into.
  const parts = command === undefined ? [] : [command, ...command.split(/&&?|\|\|?|;|\r?\n|\$\(|`|\(|\)/).map((p) => p.trim()).filter(Boolean)];
  for (const raw of rules) {
    const translated = claudeRuleForAgy(raw.trim());
    if (translated && 'toolPrefix' in translated) {
      if (toolName.startsWith(translated.toolPrefix)) return true;
      continue;
    }
    const rule = translated?.rule ?? raw.trim();
    if (rule === toolName) return true;
    const m = /^([^()]+)\((.*)\)$/s.exec(rule);
    if (!m || m[1] !== toolName) continue;
    const spec = m[2]!.trim();
    if (spec === '*' || spec === '') return true;
    if (command === undefined) continue;
    const prefix = spec.endsWith(':*') ? spec.slice(0, -2).trim() : undefined;
    if (parts.some((p) => (prefix !== undefined ? p === prefix || p.startsWith(`${prefix} `) : p === spec))) return true;
  }
  return false;
}

/** -32000 is ACP's "Authentication required" (agentclientprotocol.com, agy docs). */
export function classifyAcpError(err: JsonRpcRequestError): 'auth' | 'rate-limit' | 'model' | 'other' {
  if (err.code === -32000 || AUTH.test(err.message)) return 'auth';
  if (RATE.test(err.message)) return 'rate-limit';
  // agy 1.5.20: `-32602 Unknown model ID: <slug>` (recorded: real-badmodel.jsonl).
  if (/unknown model/i.test(err.message)) return 'model';
  return 'other';
}

/**
 * agy starts turns of its own, outside any `session/prompt`, when its background subagents report
 * back (seen live on agy 1.5.20: message chunks after the prompt's response), and sends nothing to
 * mark where such a turn ends. oIDE ends it once agy has been quiet this long with no tool call or
 * permission prompt open; more updates afterwards start another one.
 */
export const BACKGROUND_SETTLE_MS = 5000;
/** After a Stop of such a turn, agy's last updates for it start no new one for this long. */
const QUIET_AFTER_CANCEL_MS = 2000;
/** agy's subagent tool (recorded: real-load-subagents.jsonl). It returns at once; the subagent runs in the background. */
export const AGY_SUBAGENT_TOOL = 'invoke_subagent';

const withPlan = (raw: unknown): { planName?: string } => {
  const planName = agyPlanName(raw);
  return planName ? { planName } : {};
};

const INIT_TIMEOUT_MS = 60_000;
const SESSION_TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 30_000;

class AcpAgentHandle implements AgentHandle {
  readonly id: string;
  sessionId: string;
  readonly exited: Promise<ExitInfo>;
  readonly events: AsyncIterable<AgentEvent>;
  private readonly queue: AgentEvent[] = [];
  private readonly waiters: Array<(r: IteratorResult<AgentEvent>) => void> = [];
  private ended = false;
  private resolveExit!: (e: ExitInfo) => void;
  private readonly child: ChildProcess;
  private readonly peer: JsonRpcPeer;
  private readonly translator: AcpTranslator;
  private readonly stdoutBuf = new LineSplitter();
  private readonly stderrBuf = new LineSplitter();
  private readonly stderrLines: string[] = [];
  private isAlive = true;
  private ownSeq = 0;
  private ready = false;
  private session?: string;
  private initInfo?: { model: string; mode: PermissionMode; cliVersion?: string; slashCommands?: string[]; planName?: string };
  /** agy's latest slash command list, also from before the session was ready. */
  private slashCommands?: string[];
  /** Prompts waiting for the running turn to end (ACP runs one prompt at a time). */
  private readonly prompts: AcpPromptBlock[][] = [];
  private turnRunning = false;
  /** Numbers prompt turns, so a late callback of one never ends the next. */
  private promptSeq = 0;
  /** After a Stop of a turn agy started itself, what it still sends until then starts no new turn. */
  private quietUntil = 0;
  private cancelled = false;
  /** Interrupted (Pause, Stop turn) while no turn ran: queued prompts wait for the next send(). */
  private held = false;
  /** The session could not start; the process is being ended. */
  private bootFailed = false;
  private readonly permissionAborts = new Set<AbortController>();
  /** A turn agy started itself is running (see BACKGROUND_SETTLE_MS). */
  private backgroundTurn = false;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  /** `invoke_subagent` calls whose subagent has not reported back yet (oldest first). */
  private pendingSubagents: string[] = [];
  private readonly launch: AcpLaunch;
  /** Settles when the session started (or could not): mode and model switches wait for it. */
  private readonly booted: Promise<void>;
  private bootSettled!: () => void;

  constructor(
    private readonly opts: DriverStartOptions,
    private readonly platform: NodeJS.Platform,
  ) {
    this.id = opts.agentId;
    this.sessionId = opts.sessionId;
    if (!opts.launch.acp) throw new Error('AcpDriver needs an ACP launch plan (buildAntigravityLaunch)');
    this.launch = opts.launch.acp;
    this.exited = new Promise((r) => (this.resolveExit = r));
    this.booted = new Promise((r) => (this.bootSettled = r));
    this.events = { [Symbol.asyncIterator]: () => ({ next: () => this.next() }) };
    this.translator = new AcpTranslator(opts.log);
    this.translator.onCommands = (names) => {
      // Kept even before the session is ready: the translator reports each list once, so a list agy sends while
      // the session starts (session/load) would otherwise never reach the init event.
      this.slashCommands = names;
      if (!this.initInfo) return;
      this.initInfo.slashCommands = names;
      this.emitInit();
    };
    this.peer = new JsonRpcPeer({
      write: (line) => this.write(line),
      onRequest: (req) => this.onRequest(req),
      onNotification: (method, params) => this.onNotification(method, params),
      ...(opts.log ? { log: opts.log } : {}),
    });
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
    this.child.stdout!.on('data', (d: string) => this.stdoutBuf.push(d, (l) => this.onLine(l)));
    this.child.stderr!.on('data', (d: string) => this.stderrBuf.push(d, (l) => this.pushStderr(l)));
    this.child.stdin!.on('error', (err) => opts.log?.('agent stdin error', err.message));
    this.child.on('error', (err) => {
      this.emit({ type: 'error', message: `Could not start the Antigravity CLI: ${err.message}`, code: 'spawn' });
      this.finish({ code: null, signal: null });
    });
    this.child.on('close', (code, signal) => {
      this.stdoutBuf.end((l) => this.onLine(l));
      this.stderrBuf.end((l) => this.pushStderr(l));
      this.finish({ code, signal: signal ?? null });
    });
  }

  // ------------------------------------------------------------ events queue

  private next(): Promise<IteratorResult<AgentEvent>> {
    const item = this.queue.shift();
    if (item) return Promise.resolve({ value: item, done: false });
    if (this.ended) return Promise.resolve({ value: undefined as never, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private emit(draft: AgentEventDraft, raw?: string): void {
    if (this.ended) return;
    const candidate = { ...draft, agentId: this.id, seq: this.opts.nextSeq ? this.opts.nextSeq() : this.ownSeq++, ts: Date.now() };
    const parsed = AgentEvent.safeParse(candidate);
    if (!parsed.success) {
      this.opts.log?.('dropping invalid normalized event', parsed.error.message);
      return;
    }
    void raw;
    if (parsed.data.type === 'init' && parsed.data.sessionId) this.sessionId = parsed.data.sessionId;
    // A re-sent init (new slash commands) must carry the mode the session is in now, not the launch mode.
    if (parsed.data.type === 'mode-changed' && this.initInfo) {
      const m = PermissionMode.safeParse(parsed.data.mode);
      if (m.success) this.initInfo.mode = m.data;
    }
    const w = this.waiters.shift();
    if (w) w({ value: parsed.data, done: false });
    else this.queue.push(parsed.data);
  }

  private emitAll(drafts: AgentEventDraft[]): void {
    for (const d of drafts) this.emit(d);
  }

  private finish(info: ExitInfo): void {
    if (!this.isAlive) return;
    this.isAlive = false;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    this.peer.close();
    for (const ac of this.permissionAborts) ac.abort();
    this.permissionAborts.clear();
    this.emitAll(this.translator.flush());
    this.emit({ type: 'exit', code: info.code, signal: info.signal });
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
    this.resolveExit(info);
  }

  // ------------------------------------------------------------ io

  get pid(): number | undefined {
    return this.child.pid;
  }
  get alive(): boolean {
    // A process whose session could not start is on its way out: the supervisor must not hand it messages.
    return this.isAlive && !this.bootFailed;
  }
  stderrTail(): string[] {
    return [...this.stderrLines];
  }

  private write(line: string): boolean {
    const stdin = this.child.stdin;
    if (!this.isAlive || !stdin || stdin.destroyed || stdin.writableEnded) return false;
    stdin.write(`${line}\n`);
    return true;
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    this.opts.onRawLine?.(trimmed);
    this.peer.handleLine(trimmed);
  }

  private pushStderr(line: string): void {
    const text = line.replace(/\r$/, '').slice(0, 4000);
    if (!text.trim()) return;
    this.stderrLines.push(text);
    if (this.stderrLines.length > 50) this.stderrLines.shift();
    this.emit({ type: 'stderr', text });
  }

  private onNotification(method: string, params: unknown): void {
    if (method === 'session/update') {
      if (!this.ready) {
        // Before the session is ready no turn runs: what agy sends is the history it replays for session/load (the
        // fallback when it cannot session/resume). The agent's transcript already holds it, so it is read (tool ids,
        // slash commands) but not shown a second time.
        this.translator.update(params);
        return;
      }
      // A late update for a tool call that already finished is not new work.
      const working = this.translator.isWork(params);
      if (working && this.idleForBackground()) {
        if (Date.now() < this.quietUntil) {
          // Just after a Stop of a turn agy started: what it still sends belongs to that turn, not a new one.
          this.emitAll([...this.translator.update(params), ...this.translator.closeTurn()]);
          return;
        }
        // Work with no prompt running: agy started a turn of its own (a background subagent reported back).
        this.beginBackgroundTurn();
      }
      const drafts = this.translator.update(params);
      // Subagents of a replayed session (session/load, before the session is ready) are not this process's to report.
      if (this.ready) for (const d of drafts) if (d.type === 'tool-use' && d.name === AGY_SUBAGENT_TOOL) this.pendingSubagents.push(d.toolUseId);
      this.emitAll(drafts);
      if (this.backgroundTurn && working) this.armSettle();
      return;
    }
    this.opts.log?.(`acp: ignoring notification ${method}`);
  }

  // ------------------------------------------------------------ turns agy starts itself

  /** The session is ready and nothing runs: agy's own work now is a turn it started itself. */
  private idleForBackground(): boolean {
    return this.ready && this.isAlive && !this.turnRunning && !this.backgroundTurn;
  }

  private beginBackgroundTurn(): void {
    this.backgroundTurn = true;
    // A Stop of an earlier turn does not answer this turn's permission prompts.
    this.cancelled = false;
    this.translator.beginTurn();
    // agy wakes the lead when its subagents report: they are done. ACP does not say which one reported,
    // so every subagent still pending counts as done (their own steps are not streamed either).
    for (const toolUseId of this.pendingSubagents.splice(0)) {
      this.emit({ type: 'subagent-task', phase: 'notification', toolUseId, taskId: toolUseId, status: 'completed' });
    }
  }

  private armSettle(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.settleBackgroundTurn(), this.opts.backgroundSettleMs ?? BACKGROUND_SETTLE_MS);
    this.settleTimer.unref?.();
  }

  private settleBackgroundTurn(): void {
    this.settleTimer = undefined;
    if (!this.backgroundTurn || this.turnRunning || !this.isAlive) return;
    // A command still running or a prompt waiting on the user: the turn is not over.
    if (this.translator.hasOpenTools() || this.permissionAborts.size > 0) return this.armSettle();
    this.endBackgroundTurn('end_turn');
  }

  /**
   * End a turn agy started itself. `withResult` false: the user's message takes over, so only what agy
   * said is shown. A result would reach the agent's status after the supervisor marked the user's turn
   * running, and settle it while that turn runs.
   */
  private endBackgroundTurn(stopReason: 'end_turn' | 'cancelled', withResult = true): void {
    if (!this.backgroundTurn) return;
    this.backgroundTurn = false;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    this.emitAll(withResult ? this.translator.endTurn({ stopReason }) : this.translator.closeTurn());
  }

  private async onRequest(req: IncomingRequest): Promise<unknown> {
    if (req.method === 'session/request_permission') return this.onPermission(req.params);
    // oIDE advertises no fs or terminal capability, so the agent uses its own tools for both.
    throw new JsonRpcRequestError(req.method, { code: -32601, message: `oIDE does not handle ${req.method}` });
  }

  // ------------------------------------------------------------ session

  /** initialize → session/new (or session/resume) → model and mode → init event → queued prompts. */
  async boot(): Promise<void> {
    let init: InitResult;
    try {
      const raw = await this.peer.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'oide', version: '1' } }, INIT_TIMEOUT_MS);
      const parsed = AcpInitializeResult.safeParse(raw);
      if (!parsed.success) throw new Error('The Antigravity CLI answered initialize with an unexpected message');
      init = parsed.data;
      const session = await this.openSession(init);
      this.session = session.id;
      const cur = session.result;
      if (this.launch.modelId && cur.models?.currentModelId !== this.launch.modelId) {
        await this.peer.request('session/set_model', { sessionId: session.id, modelId: this.launch.modelId }, CONTROL_TIMEOUT_MS);
      }
      if (this.launch.modeId && cur.modes?.currentModeId !== this.launch.modeId) {
        await this.peer.request('session/set_mode', { sessionId: session.id, modeId: this.launch.modeId }, CONTROL_TIMEOUT_MS);
      }
      this.initInfo = {
        model: this.launch.modelId ?? cur.models?.currentModelId ?? this.opts.launch.model,
        mode: this.launch.bypass ? 'bypassPermissions' : (oideModeOf(this.launch.modeId ?? cur.modes?.currentModeId) ?? 'default'),
        ...(init.agentInfo?.version ? { cliVersion: init.agentInfo.version } : {}),
        ...(this.slashCommands ? { slashCommands: this.slashCommands } : {}),
        ...(session.planName ? { planName: session.planName } : {}),
      };
      // What a replayed session (session/load) left open, such as a command it was killed in, never holds a turn
      // open. Its text is history the transcript already has (see onNotification): dropped, not shown again.
      this.translator.closeTurn();
      this.ready = true;
      this.emitInit();
      void this.pump();
    } catch (err) {
      if (!this.isAlive) return;
      // Nothing can run without a session: not alive from now on (a Resume launches a new process), and
      // the process is ended at once rather than given a grace period.
      this.bootFailed = true;
      this.failTurnStart(err, 'Could not start the Antigravity session', 'spawn');
      killTree(this.child, this.platform);
    } finally {
      this.bootSettled();
    }
  }

  /** Wait (bounded) for the session to start before a mode or model switch. */
  private async whenBooted(): Promise<void> {
    await Promise.race([this.booted, this.exited, new Promise((r) => setTimeout(r, SESSION_TIMEOUT_MS).unref())]);
  }

  private async openSession(init: InitResult): Promise<{ id: string; result: AcpSessionResult; planName?: string }> {
    const meta = this.launch.systemPromptAppend ? { _meta: { antigravity: { systemPrompt: { append: this.launch.systemPromptAppend } } } } : {};
    const caps = init.agentCapabilities;
    const resumeId = this.launch.resumeSessionId;
    if (resumeId) {
      const method = caps?.sessionCapabilities?.resume !== undefined ? 'session/resume' : caps?.loadSession ? 'session/load' : undefined;
      if (method) {
        try {
          const raw = await this.peer.request(method, { sessionId: resumeId, cwd: this.opts.cwd, mcpServers: this.launch.mcpServers, ...meta }, SESSION_TIMEOUT_MS);
          return { id: resumeId, result: AcpSessionResult.parse(raw ?? {}), ...withPlan(raw) };
        } catch (err) {
          if (err instanceof JsonRpcClosedError) throw err;
          this.opts.log?.('acp: resuming the session failed; starting a new one', (err as Error).message);
        }
      }
      this.emit({ type: 'stderr', text: '[oide] The Antigravity session could not be resumed, so a new session started. It does not remember the earlier conversation.' });
    }
    const raw = await this.peer.request('session/new', { cwd: this.opts.cwd, mcpServers: this.launch.mcpServers, ...meta }, SESSION_TIMEOUT_MS);
    const result = AcpSessionResult.parse(raw ?? {});
    if (!result.sessionId) throw new Error('The Antigravity CLI did not return a session id');
    return { id: result.sessionId, result, ...withPlan(raw) };
  }

  private emitInit(): void {
    if (!this.session || !this.initInfo) return;
    this.emit({
      type: 'init',
      sessionId: this.session,
      model: this.initInfo.model,
      cwd: this.opts.cwd,
      tools: [],
      mcpServers: this.launch.mcpServers.map((s) => ({ name: s.name, status: 'configured' })),
      permissionMode: this.initInfo.mode,
      ...(this.initInfo.cliVersion ? { cliVersion: this.initInfo.cliVersion } : {}),
      ...(this.initInfo.slashCommands ? { slashCommands: this.initInfo.slashCommands } : {}),
      ...(this.initInfo.planName ? { planName: this.initInfo.planName } : {}),
    });
  }

  /** A failed request before or during a turn: auth, rate limit or another error, shown on the tile. */
  private failTurnStart(err: unknown, prefix: string, code: 'spawn' | 'api_error' = 'api_error'): void {
    if (err instanceof JsonRpcClosedError) return;
    const message = (err as Error)?.message ?? String(err);
    if (err instanceof JsonRpcRequestError) {
      const kind = classifyAcpError(err);
      if (kind === 'auth') {
        this.emit({ type: 'error', message: `The Antigravity CLI is not signed in: ${message}. Sign in from Settings › Antigravity.`, code: 'auth' });
        return;
      }
      if (kind === 'model') {
        this.emit({ type: 'error', message: `Antigravity does not offer that model: ${message}. Pick another model in the agent's model menu (Focus header) or in Settings › Antigravity.`, code: 'model_not_found' });
        return;
      }
      if (kind === 'rate-limit') {
        // Never retried by oIDE: the user resumes the agent once the quota is back.
        this.emit({ type: 'rate-limit', message: `Antigravity quota reached: ${message}` });
        return;
      }
    }
    this.emit({ type: 'error', message: `${prefix}: ${message}`, code });
  }

  // ------------------------------------------------------------ prompts

  sendRaw(msg: StreamJsonUserMessage): void {
    if (!this.isAlive) {
      this.emit({ type: 'error', message: 'The agent process is not running; message not delivered', code: 'protocol' });
      return;
    }
    this.prompts.push(toAcpPrompt(msg));
    this.held = false;
    void this.pump();
  }

  send(msg: UserMessage): void {
    this.sendRaw(toStreamJson(msg, this.opts.resolveArtifact));
  }

  private async pump(): Promise<void> {
    if (!this.ready || this.turnRunning || !this.isAlive || this.held) return;
    const prompt = this.prompts.shift();
    if (!prompt) return;
    // A message from the user ends a turn agy started itself: what it said so far is its own reply.
    this.endBackgroundTurn('end_turn', false);
    this.turnRunning = true;
    this.cancelled = false;
    this.translator.beginTurn();
    const turn = ++this.promptSeq;
    try {
      // The turn ends as its response line is read: agy may start a turn of its own on the very next line.
      await this.peer.request('session/prompt', { sessionId: this.session, prompt }, undefined, (r) => this.endPrompt(turn, r));
    } catch (err) {
      if (err instanceof JsonRpcClosedError) {
        if (turn === this.promptSeq) this.turnRunning = false;
        return;
      }
      this.endPrompt(turn, { ok: false, error: err });
    }
    void this.pump();
  }

  /** Prompt `turn` is over (its response, or a request that failed without one). Runs once, and only for that turn. */
  private endPrompt(turn: number, r: JsonRpcSettled | { ok: false; error: unknown }): void {
    if (!this.turnRunning || turn !== this.promptSeq) return;
    this.turnRunning = false;
    if (r.ok) {
      const parsed = AcpPromptResult.safeParse(r.value);
      this.emitAll(this.translator.endTurn(parsed.success ? parsed.data : { stopReason: 'end_turn' }));
      return;
    }
    const err = r.error;
    this.emitAll(this.translator.flush());
    this.failTurnStart(err, 'The Antigravity turn failed');
    // apiErrorStatus marks the turn failed (not a question for the user); 429 for a quota error.
    const rate = err instanceof JsonRpcRequestError && classifyAcpError(err) === 'rate-limit';
    this.emit({ type: 'result', subtype: 'error', isError: true, text: (err as Error)?.message ?? String(err), apiErrorStatus: rate ? 429 : 500 });
  }

  // ------------------------------------------------------------ permissions

  private async onPermission(params: unknown): Promise<unknown> {
    const parsed = AcpRequestPermission.safeParse(params);
    if (!parsed.success) throw new JsonRpcRequestError('session/request_permission', { code: -32602, message: 'Malformed permission request' });
    const { toolCall, options } = parsed.data;
    const pick = (...kinds: string[]) => kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean);
    const allow = pick('allow_once', 'allow_always');
    const reject = pick('reject_once', 'reject_always');
    const selected = (o: { optionId: string } | undefined) => (o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } });
    const name = acpToolName(toolCall);
    const input = acpToolInput(toolCall);
    // A prompt with no turn running opens a turn agy started itself, like its other work.
    if (this.idleForBackground() && Date.now() >= this.quietUntil) {
      this.beginBackgroundTurn();
      this.armSettle();
    }
    // Deny first: a deny rule beats oIDE's own auto-allow list, as --disallowedTools beats --allowedTools.
    if (this.launch.autoDeny.includes(name) || agyRuleMatches(this.launch.denyRules ?? [], name, input)) return selected(reject);
    // After a Stop nothing more runs, not even oIDE's own auto-allowed tools.
    if (this.cancelled) return { outcome: { outcome: 'cancelled' } };
    if (this.launch.autoAllow.includes(name)) return selected(allow);
    if (!this.opts.requestPermission) return selected(reject);
    // Text the agent wrote before it asked shows above the prompt.
    this.emitAll(this.translator.flush());
    const ac = new AbortController();
    this.permissionAborts.add(ac);
    try {
      const answer = await this.opts.requestPermission(name, input, toolCall.toolCallId, ac.signal);
      if (ac.signal.aborted || this.cancelled) return { outcome: { outcome: 'cancelled' } };
      return selected(answer.behavior === 'allow' ? allow : reject);
    } finally {
      this.permissionAborts.delete(ac);
    }
  }

  // ------------------------------------------------------------ controls

  /** `session/cancel`: the turn ends with stopReason `cancelled`; open prompts are answered `cancelled`. */
  async interrupt(): Promise<void> {
    if (!this.isAlive) return;
    if (!this.turnRunning && this.backgroundTurn && this.session) {
      // Stop during a turn agy started itself: cancel it like a prompt's turn. What agy still sends for it
      // in the next moments (a late failed tool call, a prompt) is answered cancelled and starts no new turn.
      this.cancelled = true;
      this.quietUntil = Date.now() + QUIET_AFTER_CANCEL_MS;
      this.peer.notify('session/cancel', { sessionId: this.session });
      for (const ac of this.permissionAborts) ac.abort();
      this.endBackgroundTurn('cancelled');
      if (this.prompts.length) this.held = true;
      return;
    }
    if (!this.turnRunning) {
      // Nothing is running yet (the session may still be starting): the queued prompt must not go out
      // on its own once it is ready. The next message (Resume after Pause) releases it.
      if (this.prompts.length) this.held = true;
      return;
    }
    if (!this.session) return;
    this.cancelled = true;
    // What agy still sends for the stopped turn after its response starts no turn of its own.
    this.quietUntil = Date.now() + QUIET_AFTER_CANCEL_MS;
    this.peer.notify('session/cancel', { sessionId: this.session });
    for (const ac of this.permissionAborts) ac.abort();
  }

  async setMode(mode: PermissionMode): Promise<void> {
    // Bypass is agy's --dangerously-skip-permissions, a launch flag: going in or out needs a new process.
    if (mode === 'bypassPermissions' || this.launch.bypass) throw new ControlError('Antigravity switches Bypass only when it starts');
    const modeId = agyModeId(mode);
    if (!modeId) throw new ControlError(`Antigravity has no ${mode} mode`);
    await this.whenBooted();
    if (!this.session) throw new ControlError('The Antigravity session has not started yet');
    await this.peer.request('session/set_mode', { sessionId: this.session, modeId }, CONTROL_TIMEOUT_MS);
    this.launch.modeId = modeId;
    if (this.initInfo) this.initInfo.mode = mode;
  }

  hasHeld(): boolean {
    return this.held && this.prompts.length > 0;
  }

  releaseHeld(): void {
    this.held = false;
    void this.pump();
  }

  /** `session/set_model` (agy takes an `agy models` slug, which carries the thinking level). */
  async setModel(model: string): Promise<void> {
    await this.whenBooted();
    if (!this.session) throw new ControlError('The Antigravity session has not started yet');
    await this.peer.request('session/set_model', { sessionId: this.session, modelId: model }, CONTROL_TIMEOUT_MS);
    this.launch.modelId = model;
    if (this.initInfo) this.initInfo.model = model;
  }

  async dispose(): Promise<void> {
    if (!this.isAlive) return;
    for (const ac of this.permissionAborts) ac.abort();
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

/** The driver for Antigravity's `agy acp` (and, later, other ACP agents: Codex, Cursor). */
export class AcpDriver implements AgentDriver {
  constructor(private readonly defaults: { platform?: NodeJS.Platform; log?: (m: string, d?: unknown) => void } = {}) {}

  async start(_spec: AgentSpec, options?: DriverStartOptions): Promise<AgentHandle> {
    if (!options) throw new Error('AcpDriver.start needs DriverStartOptions (build them with buildAntigravityLaunch)');
    const opts = { ...options, ...(options.log || !this.defaults.log ? {} : { log: this.defaults.log }) };
    const handle = new AcpAgentHandle(opts, options.platform ?? this.defaults.platform ?? process.platform);
    if (options.launch.firstMessage) handle.sendRaw(options.launch.firstMessage);
    void handle.boot();
    return handle;
  }
}
