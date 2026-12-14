import { spawn, type ChildProcess } from 'node:child_process';
import { AgentEvent, type AgentEventDraft, type AgentSpec, type BackgroundCommandInfo, type PermissionMode, type UserMessage } from '@oide/protocol';
import { editStaysInside, requestTargetsProtectedPath } from '../args.js';
import { resolveSpawn } from '../cli.js';
import { ControlError, killTree, LineSplitter, type AgentDriver, type AgentHandle, type DriverStartOptions, type ExitInfo } from '../driver.js';
import { toStreamJson, type StreamJsonUserMessage } from '../messages.js';
import { JsonRpcClosedError, JsonRpcPeer, JsonRpcRequestError, type IncomingRequest } from '../acp/jsonrpc.js';
import { codexMcpConfig, codexOideTool, type CodexLaunch } from './launch.js';
import { codexRuleMatches } from './rules.js';
import { CodexCommandApproval, CodexElicitation, CodexItem, CodexErrorNotification, CodexFileChangeApproval, CodexMcpServerList, CodexThreadResult, CodexTurnStartResult } from './schemas.js';
import { codexCommandForms, codexCommandText, codexFileChangeTool, codexMcpToolName, codexModeSettings, codexPlanType, codexSandboxPolicy, CodexTranslator, turnFailure, type CodexModeSettings } from './translate.js';

/**
 * The Codex driver (ADR 0040): the user's own `codex app-server` process, one thread per agent, JSON-RPC over stdio
 * (Codex's own protocol; no adapter). oIDE is the app-server's client: it starts or resumes the thread, sends each
 * message as a turn, answers Codex's approval requests through the same prompts Claude Code agents use, and
 * normalizes Codex's notifications into oIDE events. Verified against codex 0.172.0 (tools/codex-fixtures).
 */

/** Codex's user input items (`UserInput`, `codex app-server generate-ts`): text, and images as data URLs. */
type CodexInput = { type: 'text'; text: string; text_elements: [] } | { type: 'image'; url: string };

export function toCodexInput(msg: StreamJsonUserMessage): CodexInput[] {
  const c = msg.message.content;
  if (typeof c === 'string') return [{ type: 'text', text: c, text_elements: [] }];
  return c.map((b) => (b.type === 'text' ? { type: 'text' as const, text: b.text, text_elements: [] as [] } : { type: 'image' as const, url: `data:${b.source.media_type};base64,${b.source.data}` }));
}

/** `/compact` alone: Codex compacts with `thread/compact/start`, not with a prompt. */
const COMPACT = /^\s*\/compact\s*$/i;

const INIT_TIMEOUT_MS = 60_000;
const THREAD_TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 30_000;

type Queued = { kind: 'turn'; input: CodexInput[] } | { kind: 'compact' };

class CodexAgentHandle implements AgentHandle {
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
  private readonly translator: CodexTranslator;
  private readonly stdoutBuf = new LineSplitter();
  private readonly stderrBuf = new LineSplitter();
  private readonly stderrLines: string[] = [];
  private isAlive = true;
  private ownSeq = 0;
  private ready = false;
  private thread?: string;
  private initInfo?: { model: string; mode: PermissionMode; cliVersion?: string; planName?: string };
  private readonly prompts: Queued[] = [];
  /** Why Stop on a background command is off for this agent (Codex answered `Method not found`). */
  private noBackgroundStop?: string;
  /** A turn is running (from turn/start, or one Codex began itself) until its turn/completed. */
  private turnRunning = false;
  /** Codex's id of the running turn (turn/start's response or turn/started), for turn/interrupt. */
  private turnId: string | undefined;
  /** Stop asked while the turn's id was not known yet: sent as soon as it is. */
  private interruptPending = false;
  private cancelled = false;
  private held = false;
  private bootFailed = false;
  private readonly permissionAborts = new Set<AbortController>();
  private readonly launch: CodexLaunch;
  /** Mode and model to send with the next turn (a change since the thread started). */
  private overrides: { mode?: CodexModeSettings; model?: string } = {};
  private oideMode: PermissionMode;
  /** File changes of Codex's other threads (subagents), by item id, for their approval requests. */
  private readonly otherFileChanges = new Map<string, { name: string; input: unknown }>();
  private readonly booted: Promise<void>;
  private bootSettled!: () => void;
  /** A reviewer: `mcp_servers.<name>.enabled = false` for every MCP server Codex would load besides the launch's. */
  private serversOff: Record<string, unknown> = {};

  constructor(
    private readonly opts: DriverStartOptions,
    private readonly platform: NodeJS.Platform,
  ) {
    this.id = opts.agentId;
    this.sessionId = opts.sessionId;
    if (!opts.launch.codex) throw new Error('CodexDriver needs a Codex launch plan (buildCodexLaunch)');
    this.launch = opts.launch.codex;
    this.oideMode = opts.launch.mode as PermissionMode;
    this.exited = new Promise((r) => (this.resolveExit = r));
    this.booted = new Promise((r) => (this.bootSettled = r));
    this.events = { [Symbol.asyncIterator]: () => ({ next: () => this.next() }) };
    this.translator = new CodexTranslator(opts.log);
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
      this.emit({ type: 'error', message: `Could not start the Codex CLI: ${err.message}`, code: 'spawn' });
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

  private emit(draft: AgentEventDraft): void {
    if (this.ended) return;
    const candidate = { ...draft, agentId: this.id, seq: this.opts.nextSeq ? this.opts.nextSeq() : this.ownSeq++, ts: Date.now() };
    const parsed = AgentEvent.safeParse(candidate);
    if (!parsed.success) {
      this.opts.log?.('dropping invalid normalized event', parsed.error.message);
      return;
    }
    if (parsed.data.type === 'init' && parsed.data.sessionId) this.sessionId = parsed.data.sessionId;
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
    this.peer.close();
    for (const ac of this.permissionAborts) ac.abort();
    this.permissionAborts.clear();
    this.emitAll(this.translator.flush());
    this.translator.closeTurn();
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

  // ------------------------------------------------------------ notifications

  private onNotification(method: string, params: unknown): void {
    const p = params as { threadId?: unknown; turn?: { id?: unknown }; item?: { type?: unknown; id?: unknown; changes?: unknown } } | undefined;
    // Codex may host other threads (subagents); only this agent's thread is shown. Their file changes are kept, so an
    // approval request for one names its files rather than an empty path.
    if (this.thread && typeof p?.threadId === 'string' && p.threadId !== this.thread) {
      if (method === 'item/started' && p.item?.type === 'fileChange' && typeof p.item.id === 'string') {
        // Parsed as strictly as this thread's own items: one malformed change and no path is known (`''` is never
        // auto-accepted and the user is asked), rather than checking only the changes that parsed.
        const item = CodexItem.safeParse(p.item);
        this.otherFileChanges.set(p.item.id, item.success && item.data.type === 'fileChange' && item.data.changes.length ? codexFileChangeTool(item.data.changes) : { name: 'Edit', input: { file_path: '' } });
        if (this.otherFileChanges.size > 200) this.otherFileChanges.delete(this.otherFileChanges.keys().next().value!);
      }
      return;
    }
    switch (method) {
      case 'turn/started': {
        const id = typeof p?.turn?.id === 'string' ? p.turn.id : undefined;
        if (!this.turnRunning) {
          // A turn Codex started itself: shown like one of the user's, and ended by its turn/completed.
          this.turnRunning = true;
          this.cancelled = false;
          this.translator.beginTurn();
        }
        if (id) this.setTurnId(id);
        return;
      }
      case 'turn/completed':
        this.endTurn(params);
        return;
      case 'error': {
        const e = CodexErrorNotification.safeParse(params);
        // Codex retries some errors itself (`willRetry`): shown as a note, the turn goes on. Otherwise turn/completed follows.
        if (e.success && e.data.willRetry) this.emit({ type: 'stderr', text: `[codex] ${e.data.error.message} (Codex retries on its own)` });
        return;
      }
      case 'account/updated':
      case 'account/rateLimits/updated': {
        const plan = codexPlanType(params);
        if (plan && this.initInfo && this.initInfo.planName !== plan) {
          this.initInfo.planName = plan;
          this.emitInit();
        }
        if (method === 'account/rateLimits/updated') this.emitAll(this.translator.notification(method, params));
        return;
      }
      case 'warning':
      case 'configWarning':
      case 'deprecationNotice': {
        const message = (params as { message?: unknown; summary?: unknown } | undefined)?.message ?? (params as { summary?: unknown } | undefined)?.summary;
        if (typeof message === 'string' && message.trim()) this.emit({ type: 'stderr', text: `[codex] ${message.slice(0, 2000)}` });
        return;
      }
      case 'mcpServer/startupStatus/updated': {
        const s = params as { name?: unknown; status?: unknown; error?: unknown } | undefined;
        if (s?.status === 'failed' && typeof s.name === 'string') this.emit({ type: 'stderr', text: `[codex] The MCP server ${s.name} did not start${typeof s.error === 'string' ? `: ${s.error}` : ''}` });
        return;
      }
      default:
        this.emitAll(this.translator.notification(method, params));
    }
  }

  private setTurnId(id: string): void {
    this.turnId = id;
    if (this.interruptPending) {
      this.interruptPending = false;
      void this.sendInterrupt();
    }
  }

  private endTurn(params: unknown): void {
    if (!this.turnRunning) {
      this.opts.log?.('codex: turn/completed with no turn running');
      return;
    }
    this.turnRunning = false;
    this.turnId = undefined;
    this.interruptPending = false;
    for (const ac of this.permissionAborts) ac.abort();
    this.emitAll(this.translator.endTurn(params));
    void this.pump();
  }

  // ------------------------------------------------------------ session

  private threadParams(): Record<string, unknown> {
    const mode = this.overrides.mode ?? this.launch.mode;
    const model = this.overrides.model ?? this.launch.model;
    return {
      cwd: this.opts.cwd,
      approvalPolicy: mode.approvalPolicy,
      sandbox: mode.sandbox,
      developerInstructions: this.launch.developerInstructions,
      config: { ...this.serversOff, ...(this.launch.config ?? {}), ...codexMcpConfig(this.launch.mcpServers) },
      ...(model ? { model } : {}),
    };
  }

  /**
   * initialize → thread/start (or thread/resume) → init event → queued prompts. `experimentalApi` is on for
   * `thread/backgroundTerminals/terminate` (ADR 0054); the extra notifications it brings are ignored.
   */
  async boot(): Promise<void> {
    try {
      await this.peer.request('initialize', { clientInfo: { name: 'oide', title: 'oIDE', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } }, INIT_TIMEOUT_MS);
      this.peer.notify('initialized', undefined);
      const thread = await this.openThread();
      this.thread = thread.thread.id;
      // What the thread now runs with: a resumed thread takes the launch's mode and model too.
      this.overrides = {};
      this.initInfo = {
        model: thread.model ?? this.launch.model ?? this.opts.launch.model,
        mode: this.oideMode,
        ...(thread.thread.cliVersion ? { cliVersion: thread.thread.cliVersion } : {}),
      };
      this.ready = true;
      this.emitInit();
      void this.pump();
    } catch (err) {
      if (!this.isAlive) return;
      this.bootFailed = true;
      this.failRequest(err, 'Could not start the Codex session', 'spawn');
      killTree(this.child, this.platform);
    } finally {
      this.bootSettled();
    }
  }

  private async whenBooted(): Promise<void> {
    await Promise.race([this.booted, this.exited, new Promise((r) => setTimeout(r, THREAD_TIMEOUT_MS).unref())]);
  }

  /**
   * A reviewer (ADR 0034, layer 6): the MCP servers of the user's own Codex config are switched off for its thread, so
   * oIDE's server is its only one (as `--strict-mcp-config` does for Claude Code). Codex names them in
   * `mcpServerStatus/list` before any thread starts (checked on 0.172.0); a name that cannot be a config key, or no
   * answer, stops the reviewer rather than letting it start with servers it should not have.
   */
  private async otherServersOff(): Promise<Record<string, unknown>> {
    const ours = new Set(this.launch.mcpServers.map((s) => s.name));
    const off: Record<string, unknown> = {};
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = CodexMcpServerList.parse(await this.peer.request('mcpServerStatus/list', { detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}) }, THREAD_TIMEOUT_MS));
      Object.assign(off, codexServersOff(r.data.map((d) => d.name), ours));
      cursor = r.nextCursor ?? undefined;
      if (!cursor) return off;
    }
    throw new Error('Codex lists too many MCP servers to switch off for a reviewer');
  }

  private async openThread(): Promise<CodexThreadResult> {
    if (this.launch.reviewer) this.serversOff = await this.otherServersOff();
    const resumeId = this.launch.resumeThreadId;
    if (resumeId) {
      try {
        const raw = await this.peer.request('thread/resume', { threadId: resumeId, ...this.threadParams(), excludeTurns: true }, THREAD_TIMEOUT_MS);
        return CodexThreadResult.parse(raw);
      } catch (err) {
        if (err instanceof JsonRpcClosedError) throw err;
        this.opts.log?.('codex: resuming the thread failed; starting a new one', (err as Error).message);
      }
      this.emit({ type: 'stderr', text: '[oide] The Codex session could not be resumed, so a new session started. It does not remember the earlier conversation.' });
    }
    const raw = await this.peer.request('thread/start', this.threadParams(), THREAD_TIMEOUT_MS);
    return CodexThreadResult.parse(raw);
  }

  private emitInit(): void {
    if (!this.thread || !this.initInfo) return;
    this.emit({
      type: 'init',
      sessionId: this.thread,
      model: this.initInfo.model,
      cwd: this.opts.cwd,
      tools: [],
      mcpServers: this.launch.mcpServers.map((s) => ({ name: s.name, status: 'configured' })),
      permissionMode: this.initInfo.mode,
      // Codex has no slash commands over the app-server; oIDE turns `/compact` into thread/compact/start.
      slashCommands: ['compact'],
      ...(this.initInfo.cliVersion ? { cliVersion: this.initInfo.cliVersion } : {}),
      ...(this.initInfo.planName ? { planName: this.initInfo.planName } : {}),
    });
  }

  /** A failed request: an auth, model or quota error, or another one, shown on the tile. */
  private failRequest(err: unknown, prefix: string, code: 'spawn' | 'api_error' = 'api_error'): void {
    if (err instanceof JsonRpcClosedError) return;
    const message = (err as Error)?.message ?? String(err);
    if (err instanceof JsonRpcRequestError) {
      const [first] = turnFailure({ message });
      if (first && first.type !== 'error') {
        this.emit(first);
        return;
      }
      if (first && first.type === 'error' && first.code !== 'api_error') {
        this.emit(first);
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
    const c = msg.message.content;
    const text = typeof c === 'string' ? c : c.length === 1 && c[0]!.type === 'text' ? c[0]!.text : undefined;
    this.prompts.push(text !== undefined && COMPACT.test(text) ? { kind: 'compact' } : { kind: 'turn', input: toCodexInput(msg) });
    this.held = false;
    void this.pump();
  }

  send(msg: UserMessage): void {
    this.sendRaw(toStreamJson(msg, this.opts.resolveArtifact, codexOideTool));
  }

  private async pump(): Promise<void> {
    if (!this.ready || this.turnRunning || !this.isAlive || this.held || !this.thread) return;
    const next = this.prompts.shift();
    if (!next) return;
    this.turnRunning = true;
    this.cancelled = false;
    this.translator.beginTurn();
    if (next.kind === 'compact') {
      try {
        // Codex runs the compaction as a turn of its own (turn/started … a contextCompaction item, which shows the
        // compact row … turn/completed; recorded: real-compact.jsonl).
        await this.peer.request('thread/compact/start', { threadId: this.thread }, CONTROL_TIMEOUT_MS);
      } catch (err) {
        if (err instanceof JsonRpcClosedError) return;
        this.turnRunning = false;
        this.interruptPending = false;
        this.emit({ type: 'compact', phase: 'failed' });
        this.failRequest(err, 'Codex could not compact the conversation');
        this.emit({ type: 'result', subtype: 'error', isError: true, text: (err as Error).message, apiErrorStatus: 500 });
        void this.pump();
      }
      return;
    }
    const o = this.overrides;
    this.overrides = {};
    const turnOverrides = {
      ...(o.mode ? { approvalPolicy: o.mode.approvalPolicy, sandboxPolicy: codexSandboxPolicy(o.mode.sandbox) } : {}),
      ...(o.model ? { model: o.model } : {}),
    };
    try {
      const raw = await this.peer.request('turn/start', { threadId: this.thread, input: next.input, ...turnOverrides }, THREAD_TIMEOUT_MS);
      const r = CodexTurnStartResult.safeParse(raw);
      // The turn may be over already (its turn/completed came first): then there is nothing to interrupt.
      if (r.success && this.turnRunning && !this.turnId) this.setTurnId(r.data.turn.id);
    } catch (err) {
      if (err instanceof JsonRpcClosedError) return;
      if (!this.turnRunning) return;
      this.turnRunning = false;
      // A Stop asked while this turn was starting belongs to it, never to the next one.
      this.interruptPending = false;
      // The mode and model were not applied: kept for the next turn.
      this.overrides = { ...o, ...this.overrides };
      this.emitAll(this.translator.flush());
      const message = (err as Error)?.message ?? String(err);
      this.emitAll(turnFailure({ message }));
      void this.pump();
    }
  }

  // ------------------------------------------------------------ requests from Codex

  private async onRequest(req: IncomingRequest): Promise<unknown> {
    switch (req.method) {
      case 'item/commandExecution/requestApproval': {
        const p = CodexCommandApproval.safeParse(req.params);
        if (!p.success) throw new JsonRpcRequestError(req.method, { code: -32602, message: 'Malformed approval request' });
        const shape = { command: p.data.command, commandActions: p.data.commandActions };
        const command = codexCommandText(shape);
        const input = { command, ...(p.data.cwd ? { cwd: p.data.cwd } : {}), ...(p.data.reason ? { description: p.data.reason } : {}) };
        // Deny rules see every form of the command: what is shown, the raw line Codex runs, and each parsed action.
        if (codexCommandForms(shape).some((c) => this.denied('Bash', { command: c }))) return { decision: 'decline' };
        const answer = await this.permission('Bash', input, p.data.itemId);
        return { decision: answer === 'allow' ? 'accept' : answer === 'cancel' ? 'cancel' : 'decline' };
      }
      case 'item/fileChange/requestApproval': {
        const p = CodexFileChangeApproval.safeParse(req.params);
        if (!p.success) throw new JsonRpcRequestError(req.method, { code: -32602, message: 'Malformed approval request' });
        const shown = this.translator.tool(p.data.itemId) ?? this.otherFileChanges.get(p.data.itemId);
        const name = shown?.name ?? 'Edit';
        const input = shown?.input ?? { file_path: '' };
        // Plan: no file changes. Codex's read-only sandbox would still apply one the client accepts (real-plan.jsonl).
        if (this.launch.planMode) {
          this.emit({ type: 'stderr', text: '[oide] Declined a file change: the agent is in Plan mode.' });
          return { decision: 'decline' };
        }
        // Edit automatically: oIDE accepts file changes inside the agent's folder (Codex has no such mode itself): every
        // file, through no link, and never a protected path (.oide/, .claude/, .codex/, .mcp.json…: SEC-12).
        if (
          this.launch.acceptEdits &&
          !this.cancelled &&
          !p.data.grantRoot &&
          editStaysInside(name, input, this.opts.cwd) &&
          !requestTargetsProtectedPath(name, input) &&
          !this.denied(name, input)
        ) {
          return { decision: 'accept' };
        }
        const answer = await this.permission(name, input, p.data.itemId);
        return { decision: answer === 'allow' ? 'accept' : answer === 'cancel' ? 'cancel' : 'decline' };
      }
      case 'mcpServer/elicitation/request': {
        const p = CodexElicitation.safeParse(req.params);
        if (!p.success) throw new JsonRpcRequestError(req.method, { code: -32602, message: 'Malformed elicitation' });
        const meta = p.data._meta;
        // Codex asks before an MCP tool call with an elicitation (recorded: `codex_approval_kind: mcp_tool_call`).
        if (meta?.codex_approval_kind !== 'mcp_tool_call' || !meta.tool_name) {
          // An MCP server's own form: oIDE does not show those, so it is declined.
          this.emit({ type: 'stderr', text: `[oide] Declined a form the MCP server ${p.data.serverName} asked Codex to show: oIDE does not show MCP forms.` });
          return { action: 'decline', content: null, _meta: null };
        }
        const answer = await this.permission(codexMcpToolName(p.data.serverName, meta.tool_name), meta.tool_params ?? {}, undefined);
        return answer === 'allow' ? { action: 'accept', content: {}, _meta: null } : { action: answer === 'cancel' ? 'cancel' : 'decline', content: null, _meta: null };
      }
      default:
        // Sign-in tokens, attestations, dynamic tools, extra sandbox permissions and questions: oIDE never answers
        // them (it never handles Codex's credentials, and registers no tools of its own with Codex).
        throw new JsonRpcRequestError(req.method, { code: -32601, message: `oIDE does not handle ${req.method}` });
    }
  }

  private denied(name: string, input: unknown): boolean {
    return this.launch.autoDeny.includes(name) || codexRuleMatches(this.launch.denyRules, name, input);
  }

  /** Deny rules first, then oIDE's own tools, then the user (the supervisor applies the "Always" rules). */
  private async permission(name: string, input: unknown, toolUseId: string | undefined): Promise<'allow' | 'deny' | 'cancel'> {
    if (this.denied(name, input)) return 'deny';
    if (this.cancelled) return 'cancel';
    if (this.launch.autoAllow.includes(name)) return 'allow';
    if (!this.opts.requestPermission) return 'deny';
    this.emitAll(this.translator.flush());
    const ac = new AbortController();
    this.permissionAborts.add(ac);
    try {
      const answer = await this.opts.requestPermission(name, input, toolUseId, ac.signal);
      if (ac.signal.aborted || this.cancelled) return 'cancel';
      return answer.behavior === 'allow' ? 'allow' : 'deny';
    } finally {
      this.permissionAborts.delete(ac);
    }
  }

  // ------------------------------------------------------------ controls

  private async sendInterrupt(): Promise<void> {
    if (!this.thread || !this.turnId) return;
    try {
      await this.peer.request('turn/interrupt', { threadId: this.thread, turnId: this.turnId }, CONTROL_TIMEOUT_MS);
    } catch (err) {
      this.opts.log?.('codex: turn/interrupt failed', (err as Error).message);
    }
  }

  /** `turn/interrupt`: the turn ends with status `interrupted`; open approvals are answered `cancel`. */
  async interrupt(): Promise<void> {
    if (!this.isAlive) return;
    if (!this.turnRunning) {
      if (this.prompts.length) this.held = true;
      return;
    }
    this.cancelled = true;
    for (const ac of this.permissionAborts) ac.abort();
    if (this.turnId) await this.sendInterrupt();
    else this.interruptPending = true;
  }

  /** Applied from the next turn (`turn/start` overrides approvalPolicy and sandboxPolicy), with no restart. */
  async setMode(mode: PermissionMode): Promise<void> {
    await this.whenBooted();
    if (!this.thread) throw new ControlError('The Codex session has not started yet');
    this.overrides.mode = codexModeSettings(mode);
    this.launch.mode = this.overrides.mode;
    this.launch.acceptEdits = mode === 'acceptEdits';
    this.launch.planMode = mode === 'plan';
    this.launch.bypass = mode === 'bypassPermissions';
    this.oideMode = mode;
    if (this.initInfo) this.initInfo.mode = mode;
    this.emit({ type: 'mode-changed', mode });
  }

  /**
   * `thread/backgroundTerminals/terminate` by the command's `processId` (ADR 0054): `{terminated: true}` → `sent`
   * (its commandExecution item then completes `failed`, exit -1); `{terminated: false}` → it had already ended.
   * `Method not found` (a Codex that dropped the experimental method) turns Stop off for this agent.
   */
  async stopBackgroundCommand(cmd: BackgroundCommandInfo): Promise<'sent' | 'ended'> {
    if (this.noBackgroundStop) throw new ControlError(this.noBackgroundStop);
    await this.whenBooted();
    if (!this.thread) throw new ControlError('The Codex session has not started yet');
    let r: unknown;
    try {
      r = await this.peer.request('thread/backgroundTerminals/terminate', { threadId: this.thread, processId: cmd.id }, CONTROL_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof JsonRpcRequestError && err.code === -32601) {
        this.noBackgroundStop = 'This version of the Codex CLI cannot stop one background command. Stop the agent instead.';
        throw new ControlError(this.noBackgroundStop);
      }
      throw new ControlError(err instanceof Error ? err.message : String(err));
    }
    return (r as { terminated?: unknown } | null)?.terminated === true ? 'sent' : 'ended';
  }

  hasHeld(): boolean {
    return this.held && this.prompts.length > 0;
  }

  releaseHeld(): void {
    this.held = false;
    void this.pump();
  }

  /** Applied from the next turn (`turn/start` overrides the model), with no restart. */
  async setModel(model: string): Promise<void> {
    await this.whenBooted();
    if (!this.thread) throw new ControlError('The Codex session has not started yet');
    this.overrides.model = model;
    this.launch.model = model;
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

/**
 * The `thread/start` config that switches off the MCP servers Codex lists (`mcpServerStatus/list`) besides `ours`
 * (a reviewer, ADR 0034). A name that cannot be a dotted config key throws: the reviewer does not start.
 */
export function codexServersOff(names: readonly string[], ours: ReadonlySet<string>): Record<string, false> {
  const off: Record<string, false> = {};
  for (const name of names) {
    if (ours.has(name)) continue;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw new Error('Codex lists an MCP server oIDE cannot switch off for a reviewer');
    off[`mcp_servers.${name}.enabled`] = false;
  }
  return off;
}

/** The driver for the user's own `codex app-server` (ADR 0040). */
export class CodexDriver implements AgentDriver {
  constructor(private readonly defaults: { platform?: NodeJS.Platform; log?: (m: string, d?: unknown) => void } = {}) {}

  async start(_spec: AgentSpec, options?: DriverStartOptions): Promise<AgentHandle> {
    if (!options) throw new Error('CodexDriver.start needs DriverStartOptions (build them with buildCodexLaunch)');
    const opts = { ...options, ...(options.log || !this.defaults.log ? {} : { log: this.defaults.log }) };
    const handle = new CodexAgentHandle(opts, options.platform ?? this.defaults.platform ?? process.platform);
    if (options.launch.firstMessage) handle.sendRaw(options.launch.firstMessage);
    void handle.boot();
    return handle;
  }
}
