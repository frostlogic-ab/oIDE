import { fork as cpFork } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentInfo, ArtifactContent, ConfirmOptions, ProjectFilesChange, ProjectInfo, SettingValue } from '@oide/extension-api';
import type { MaybePromise } from './interfaces.js';
import type { HostToMain, MainToHost } from './rpc.js';

/** A running host process, as either `child_process.fork` or Electron's `utilityProcess.fork` gives it. */
export interface HostChild {
  postMessage(msg: MainToHost): void;
  onMessage(cb: (msg: HostToMain) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

export interface ForkOptions {
  /** Shown in task managers, e.g. `oIDE extension: @oide/ext-git`. */
  serviceName: string;
  env: Record<string, string>;
  cwd: string;
}

export type ForkFn = (modulePath: string, opts: ForkOptions) => HostChild;

/** Default path of the host process entry (TypeScript source; bundlers emit their own). */
export const HOST_PROCESS_ENTRY = fileURLToPath(new URL('./host-process.ts', import.meta.url));

/** `child_process.fork` adapter (tests, plain Node). */
export function nodeFork(opts: { execArgv?: string[]; onStderr?: (chunk: string) => void } = {}): ForkFn {
  return (modulePath, o) => {
    const child = cpFork(modulePath, [], { cwd: o.cwd, env: o.env, execArgv: opts.execArgv ?? [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced' });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (c: string) => opts.onStderr?.(c));
    return {
      postMessage: (m) => {
        if (child.connected) child.send(m);
      },
      onMessage: (cb) => child.on('message', (m) => cb(m as HostToMain)),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => {
        child.kill();
      },
    };
  };
}

/** Structural type of Electron's `utilityProcess` module (no Electron import here). */
export interface UtilityProcessModule {
  fork(
    modulePath: string,
    args?: string[],
    options?: { env?: Record<string, string>; cwd?: string; serviceName?: string; stdio?: 'pipe' | 'ignore' | 'inherit' },
  ): {
    postMessage(message: unknown): void;
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number) => void): void;
    kill(): boolean;
  };
}

/**
 * Electron adapter: `new ExtensionHostClient({ fork: utilityProcessFork(utilityProcess), … })`.
 *
 * This is process separation, not a sandbox (SEC-14): the host has full Node (fs, net,
 * child_process). Electron 45's utilityProcess accepts `--permission` / `--allow-fs-*` in
 * `execArgv` but does not enable Node's permission model (`process.permission` stays undefined;
 * checked on 45.4.1), and the RunAsNode fuse is off, so `child_process.fork` of the Electron binary
 * is no fallback. Declared capabilities are therefore consent text only.
 */
export function utilityProcessFork(up: UtilityProcessModule): ForkFn {
  return (modulePath, o) => {
    const child = up.fork(modulePath, [], { env: o.env, cwd: o.cwd, serviceName: o.serviceName, stdio: 'ignore' });
    return {
      postMessage: (m) => child.postMessage(m),
      onMessage: (cb) => child.on('message', (m) => cb(m as HostToMain)),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => {
        child.kill();
      },
    };
  };
}

/** What main implements for the extension API. `ext` is always the calling extension's name. */
export interface HostServices {
  settingsGet(ext: string, key: string): MaybePromise<SettingValue | undefined>;
  settingsSet(ext: string, key: string, value: SettingValue): MaybePromise<void>;
  /** Only agents in projects where `ext` is enabled. */
  listAgents(ext: string, filter: { projectId?: string }): MaybePromise<AgentInfo[]>;
  /** Only projects where `ext` is enabled. */
  listProjects(ext: string): MaybePromise<ProjectInfo[]>;
  postMessage(ext: string, agentId: string, text: string): MaybePromise<void>;
  openPanel(ext: string, panelId: string, opts: { agentId?: string; projectId?: string }): MaybePromise<void>;
  postPanelMessage(ext: string, panelId: string, data: unknown): MaybePromise<void>;
  /** Refused when `ext` is off for the project or `state` is not a state name. */
  setProjectState(ext: string, projectId: string, state: string): MaybePromise<void>;
  readArtifact(ext: string, id: string): MaybePromise<ArtifactContent>;
  /** `status` is what host code sent, unchecked: the implementation validates it. */
  setStatus(ext: string, status: unknown): MaybePromise<void>;
  clearStatus(ext: string, projectId?: string): MaybePromise<void>;
  /** Whether `ext` may see events of agents, and file changes, in `projectId`. */
  canSeeProject(ext: string, projectId: string): MaybePromise<boolean>;
  /** Ask the person, one dialog per extension at a time. `signal` aborts when the host code stops; its answer is then dropped. */
  confirm(ext: string, options: ConfirmOptions, signal: AbortSignal): MaybePromise<boolean>;
  /** Open a page in the system browser; refuses anything but https. */
  openExternal(ext: string, url: string): MaybePromise<void>;
  log(ext: string, level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
}

export interface HostExtension {
  name: string;
  version: string;
  dir: string;
  /** Absolute path of this extension's own writable folder; made before its host code starts. */
  storagePath: string;
  /** Absolute path of the host module. */
  main: string;
  activation: string[];
  panelIds: string[];
  /** Commands from `contributes.commands`. */
  commandIds: string[];
  /**
   * `contributes.deployTargets` ids. Host code registers a command with the same id; Review runs it
   * through `runDeployTarget` with the agent and its worktree as the argument.
   */
  deployTargetIds?: string[];
}

export type HostState = 'stopped' | 'starting' | 'running' | 'reloading' | 'failed';

export interface HostStateChange {
  name: string;
  state: HostState;
  panelIds: string[];
  error?: string;
}

export interface BackoffOptions {
  initialMs?: number;
  maxMs?: number;
  /** Give up after this many crashes within `windowMs`. */
  maxRestarts?: number;
  windowMs?: number;
}

export interface HostClientOptions {
  fork: ForkFn;
  services: HostServices;
  /** Host process entry; defaults to HOST_PROCESS_ENTRY. */
  entry?: string;
  /** Extra env for host processes (built from an allow-list by the caller; never the full env). */
  env?: Record<string, string>;
  backoff?: BackoffOptions;
  /** Activation and command timeout (default 15 s). */
  timeoutMs?: number;
  /** Command timeout alone; defaults to `timeoutMs`. */
  commandTimeoutMs?: number;
}

/** A command's timeout. It stands still while a dialog of its extension is open. */
class CallClock {
  private timer: NodeJS.Timeout | undefined;
  private since = 0;

  constructor(
    private left: number,
    private readonly onTimeout: () => void,
  ) {
    this.run();
  }

  run(): void {
    if (this.timer) return;
    this.since = performance.now();
    this.timer = setTimeout(this.onTimeout, Math.max(0, this.left));
  }

  pause(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.left -= performance.now() - this.since;
  }
}

/** The questions one run of the host code asked: how many are open or waiting, and whether that run ended. */
interface Asking {
  open: number;
  readonly ended: AbortController;
}

interface Runner {
  ext: HostExtension;
  child: HostChild | null;
  state: HostState;
  activatedBy: string | null;
  commands: Set<string>;
  subscribed: boolean;
  projectsSubscribed: boolean;
  filesSubscribed: boolean;
  /** The project list this process was last told (JSON), so only a list that differs is sent. */
  toldProjects: string | undefined;
  /** Project lists are read and sent one after another, so an older list never arrives last. */
  projectsQueue: Promise<unknown>;
  ready: Promise<void> | null;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; clock: CallClock }>;
  asking: Asking;
  crashes: number[];
  stopping: boolean;
  /** Set while the process is being stopped; a start asked for meanwhile waits for it. */
  stopJob: Promise<void> | null;
  restartTimer: NodeJS.Timeout | null;
  /** Settles the `ready` promise handed out while a crash restart waits for its backoff timer. */
  restartWaiters: { resolve: () => void; reject: (e: Error) => void } | null;
  generation: number;
}

/** Env a host process inherits (an allow-list; never the whole environment). */
const BASE_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'LANG',
  // For the `docker` CLI (spannercg's local Spanner Omni). None is a secret; without them it would talk to another Docker than the person's.
  'DOCKER_HOST', // The address of the Docker to use, such as a rootless or Colima socket.
  'DOCKER_CONTEXT', // The name of a saved address to use instead of the current one.
  'DOCKER_CONFIG', // The folder that holds those saved addresses, when it is not ~/.docker.
  // For `gcloud auth application-default login` (spannercg's sign-in to Cloud Spanner) on Linux: where to open the browser. None is a secret.
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
];

/** Event names that activate an extension for `event`. */
export function matchesActivation(activation: string[], event: string): boolean {
  return activation.includes('*') || activation.includes(event);
}

/**
 * Starts one host process per extension with host code, on its activation events; implements
 * the extension API over the channel; restarts crashed hosts with backoff.
 */
export class ExtensionHostClient {
  private runners = new Map<string, Runner>();
  /** Extensions of the last `setExtensions`: a runner still stopping after it was removed is not among them. */
  private wanted = new Set<string>();
  private stateListeners = new Set<(s: HostStateChange) => void>();
  private nextReq = 1;
  private readonly timeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly backoff: Required<BackoffOptions>;

  constructor(private readonly opts: HostClientOptions) {
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.commandTimeoutMs = opts.commandTimeoutMs ?? this.timeoutMs;
    this.backoff = { initialMs: 500, maxMs: 30_000, maxRestarts: 5, windowMs: 120_000, ...opts.backoff };
  }

  /** Replace the set of extensions with host code (enabled ones). Removed ones are stopped. */
  setExtensions(list: HostExtension[]): void {
    this.wanted = new Set(list.map((e) => e.name));
    for (const [name, r] of this.runners) {
      if (this.wanted.has(name)) continue;
      // Turned on again while it was stopping: the runner stays and starts afresh.
      void this.stopRunner(r).then(() => {
        if (!this.wanted.has(name) && this.runners.get(name) === r) this.runners.delete(name);
      });
    }
    for (const ext of list) {
      const r = this.runners.get(ext.name);
      if (r) r.ext = ext;
      else this.runners.set(ext.name, this.newRunner(ext));
    }
  }

  state(name: string): HostState {
    return this.runners.get(name)?.state ?? 'stopped';
  }

  onState(listener: (s: HostStateChange) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Fire an activation event (`onStartup`, `onAgentSpawn`, `onCommand:<id>`). */
  async activate(event: string): Promise<void> {
    const jobs = [...this.runners.values()].filter((r) => matchesActivation(r.ext.activation, event)).map((r) => this.ensureStarted(r, event).catch(() => undefined));
    await Promise.all(jobs);
  }

  /**
   * Fire `event` for extensions that are not running (or are just stopping): one turned on after oIDE
   * started. Running ones are left alone, and so are failed ones, so this can follow every change of
   * the extension list.
   */
  async activateStopped(event: string): Promise<void> {
    const jobs = [...this.runners.values()].filter((r) => this.wanted.has(r.ext.name) && (r.state === 'stopped' || r.stopJob) && matchesActivation(r.ext.activation, event)).map((r) => this.ensureStarted(r, event).catch(() => undefined));
    await Promise.all(jobs);
  }

  /** Run a command, activating its extension first (`onCommand:<id>`). */
  async runCommand(commandId: string, args: unknown[] = []): Promise<unknown> {
    const r = this.ownerOf(commandId);
    if (!r) throw new Error(`No extension provides command ${commandId}`);
    await this.ensureStarted(r, `onCommand:${commandId}`);
    if (!r.commands.has(commandId)) throw new Error(`${r.ext.name} did not register command ${commandId}`);
    return this.call(r, { t: 'run', commandId, args }, `command ${commandId}`);
  }

  /** Commands currently available (contributed plus registered at runtime). */
  commands(): Array<{ extension: string; commandId: string }> {
    const out: Array<{ extension: string; commandId: string }> = [];
    for (const r of this.runners.values()) for (const id of new Set([...r.ext.commandIds, ...r.commands])) if (!r.ext.deployTargetIds?.includes(id)) out.push({ extension: r.ext.name, commandId: id });
    return out;
  }

  /** Forward an agent event to subscribed extensions allowed to see its project. */
  async dispatchAgentEvent(event: { agentId: string } & Record<string, unknown>, projectId: string): Promise<void> {
    for (const r of this.runners.values()) {
      if (!r.subscribed || r.state !== 'running' || !r.child) continue;
      if (!(await this.opts.services.canSeeProject(r.ext.name, projectId))) continue;
      r.child.postMessage({ t: 'event', event });
    }
  }

  /**
   * Projects or enablement changed: every extension that listens gets its new list when that list
   * differs from what it was last told, so it never learns of a change in a project where it is off.
   */
  async dispatchProjectsChanged(): Promise<void> {
    await Promise.all([...this.runners.values()].filter((r) => r.projectsSubscribed).map((r) => this.inOrder(r, () => this.sendProjects(r)).catch(() => undefined)));
  }

  /** Files changed in the main checkout of `change.projectId`: to listening extensions that are on for it. */
  async dispatchFilesChanged(change: ProjectFilesChange): Promise<void> {
    for (const r of this.runners.values()) {
      const child = r.child;
      if (!r.filesSubscribed || !child || r.stopping) continue;
      if (!(await this.opts.services.canSeeProject(r.ext.name, change.projectId))) continue;
      if (r.child === child) child.postMessage({ t: 'files', change });
    }
  }

  /**
   * Data a panel iframe posted to its host code. A stopped host is started first (`onPanel:<id>`),
   * so a panel the user opened can talk to code that was not activated yet. Resolves false when the
   * extension has no such panel or its host code cannot run.
   */
  async sendPanelMessage(extension: string, panelId: string, data: unknown): Promise<boolean> {
    const r = this.runners.get(extension);
    if (!r || !r.ext.panelIds.includes(panelId)) return false;
    try {
      await this.ensureStarted(r, `onPanel:${panelId}`);
    } catch {
      return false;
    }
    if (!r.child || r.state !== 'running') return false;
    r.child.postMessage({ t: 'panel', panelId, data });
    return true;
  }

  /** Run one of `extension`'s deploy targets (a command its host code registered under the target id). */
  async runDeployTarget(extension: string, targetId: string, arg: Record<string, unknown>): Promise<unknown> {
    const r = this.runners.get(extension);
    if (!r || !(r.ext.deployTargetIds ?? []).includes(targetId)) throw new Error(`${extension} has no deploy target ${targetId}`);
    await this.ensureStarted(r, `onDeploy:${targetId}`);
    if (!r.commands.has(targetId)) throw new Error(`${r.ext.name} did not register a handler for deploy target ${targetId}`);
    return this.call(r, { t: 'run', commandId: targetId, args: [arg] }, `deploy target ${targetId}`);
  }

  /** Restart one extension's host code (developer mode). Keeps its activation event. */
  async restart(name: string, ext?: HostExtension): Promise<void> {
    const r = this.runners.get(name);
    if (!r) return;
    if (ext) r.ext = ext;
    const event = r.activatedBy;
    await this.stopRunner(r);
    r.crashes = [];
    if (event) await this.ensureStarted(r, event);
  }

  async stop(name: string): Promise<void> {
    const r = this.runners.get(name);
    if (r) await this.stopRunner(r);
  }

  async dispose(): Promise<void> {
    this.wanted.clear();
    await Promise.all([...this.runners.values()].map((r) => this.stopRunner(r)));
    this.runners.clear();
  }

  private newRunner(ext: HostExtension): Runner {
    return { ext, child: null, state: 'stopped', activatedBy: null, commands: new Set(), subscribed: false, projectsSubscribed: false, filesSubscribed: false, toldProjects: undefined, projectsQueue: Promise.resolve(), ready: null, pending: new Map(), asking: { open: 0, ended: new AbortController() }, crashes: [], stopping: false, stopJob: null, restartTimer: null, restartWaiters: null, generation: 0 };
  }

  /** Deploy targets are not commands: only `runDeployTarget` (Review, with a checked agent) runs them. */
  private ownerOf(commandId: string): Runner | undefined {
    for (const r of this.runners.values()) {
      if (r.ext.deployTargetIds?.includes(commandId)) continue;
      if (r.ext.commandIds.includes(commandId) || r.commands.has(commandId)) return r;
    }
    return undefined;
  }

  private setState(r: Runner, state: HostState, error?: string): void {
    r.state = state;
    const change: HostStateChange = { name: r.ext.name, state, panelIds: r.ext.panelIds };
    if (error) change.error = error;
    for (const l of this.stateListeners) l(change);
  }

  private inOrder<T>(r: Runner, job: () => Promise<T>): Promise<T> {
    const p = r.projectsQueue.then(job);
    r.projectsQueue = p.catch(() => undefined);
    return p;
  }

  /** Send the project list if it differs from what this process was last told. Call through `inOrder`. */
  private async sendProjects(r: Runner): Promise<void> {
    const child = r.child;
    if (!child || r.stopping) return;
    const projects = await this.opts.services.listProjects(r.ext.name);
    const key = JSON.stringify(projects);
    if (r.child !== child || key === r.toldProjects) return;
    r.toldProjects = key;
    child.postMessage({ t: 'projects', projects });
  }

  private ensureStarted(r: Runner, event: string): Promise<void> {
    if (r.stopJob) {
      return r.stopJob.then(() => {
        if (!this.wanted.has(r.ext.name)) throw new Error(`${r.ext.name} host stopped`);
        return this.ensureStarted(r, event);
      });
    }
    if (r.state === 'running' && r.child) return Promise.resolve();
    if (r.ready && (r.state === 'starting' || r.state === 'reloading')) return r.ready;
    if (r.state === 'failed' && r.activatedBy === event) return Promise.reject(new Error(`${r.ext.name} failed to start`));
    return this.start(r, event);
  }

  private buildEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const k of BASE_ENV_KEYS) {
      const v = process.env[k];
      if (v !== undefined) env[k] = v;
    }
    return { ...env, ...this.opts.env, OIDE_EXTENSION_HOST: '1' };
  }

  private start(r: Runner, event: string): Promise<void> {
    if (r.restartTimer) {
      clearTimeout(r.restartTimer);
      r.restartTimer = null;
    }
    // Callers that waited on a pending crash restart get this start's outcome.
    const waiters = r.restartWaiters;
    r.restartWaiters = null;
    r.activatedBy = event;
    r.stopping = false;
    r.commands = new Set();
    r.subscribed = false;
    r.projectsSubscribed = false;
    r.filesSubscribed = false;
    r.toldProjects = undefined;
    r.projectsQueue = Promise.resolve();
    r.asking = { open: 0, ended: new AbortController() };
    const gen = ++r.generation;
    if (r.state !== 'reloading') this.setState(r, 'starting');
    const ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => {
        settle(new Error(`${r.ext.name} did not activate within ${this.timeoutMs} ms`));
        this.setState(r, 'failed', 'activation timed out');
        r.stopping = true;
        r.child?.kill();
      }, this.timeoutMs);
      let child: HostChild;
      try {
        mkdirSync(r.ext.storagePath, { recursive: true });
        child = this.opts.fork(this.opts.entry ?? HOST_PROCESS_ENTRY, { serviceName: `oIDE extension: ${r.ext.name}`, env: this.buildEnv(), cwd: r.ext.dir });
      } catch (e) {
        settle(e as Error);
        this.setState(r, 'failed', (e as Error).message);
        return;
      }
      r.child = child;
      child.onMessage((msg) => {
        if (gen !== r.generation) return;
        if (msg.t === 'activated') {
          for (const c of msg.commands) r.commands.add(c);
          this.setState(r, 'running');
          settle();
        } else if (msg.t === 'activationFailed') {
          this.setState(r, 'failed', msg.error);
          r.stopping = true;
          child.kill();
          settle(new Error(`${r.ext.name} failed to activate: ${msg.error}`));
        } else {
          this.onMessage(r, child, msg);
        }
      });
      child.onExit((code) => {
        if (gen !== r.generation) return;
        r.child = null;
        r.asking.ended.abort();
        for (const [, p] of r.pending) {
          p.clock.pause();
          p.reject(new Error(`${r.ext.name} host exited`));
        }
        r.pending.clear();
        if (r.stopping || r.state === 'failed') {
          if (r.state !== 'failed') this.setState(r, 'stopped');
          settle(new Error(`${r.ext.name} host stopped`));
          return;
        }
        settle(new Error(`${r.ext.name} host exited with code ${code}`));
        this.scheduleRestart(r, code);
      });
      child.postMessage({ t: 'init', ext: { name: r.ext.name, version: r.ext.version, dir: r.ext.dir, storagePath: r.ext.storagePath, main: r.ext.main, activationEvent: event } });
    });
    r.ready = ready;
    if (waiters) ready.then(waiters.resolve, waiters.reject);
    return ready;
  }

  private scheduleRestart(r: Runner, code: number | null): void {
    const now = Date.now();
    r.crashes = r.crashes.filter((t) => now - t < this.backoff.windowMs);
    r.crashes.push(now);
    if (r.crashes.length > this.backoff.maxRestarts) {
      this.setState(r, 'failed', `crashed ${r.crashes.length} times (last exit code ${code})`);
      return;
    }
    const delay = Math.min(this.backoff.initialMs * 2 ** (r.crashes.length - 1), this.backoff.maxMs);
    this.setState(r, 'reloading', `exit code ${code}`);
    const event = r.activatedBy ?? 'onStartup';
    r.ready = new Promise<void>((resolve, reject) => {
      r.restartWaiters = { resolve, reject };
      r.restartTimer = setTimeout(() => {
        r.restartTimer = null;
        void this.start(r, event).catch(() => undefined);
      }, delay);
    });
    r.ready.catch(() => undefined);
  }

  private stopRunner(r: Runner): Promise<void> {
    r.stopJob ??= this.stopNow(r).finally(() => {
      r.stopJob = null;
    });
    return r.stopJob;
  }

  private async stopNow(r: Runner): Promise<void> {
    if (r.restartTimer) {
      clearTimeout(r.restartTimer);
      r.restartTimer = null;
    }
    // A command or panel message waiting for the crash restart must not hang once it never comes.
    r.restartWaiters?.reject(new Error(`${r.ext.name} host stopped`));
    r.restartWaiters = null;
    const child = r.child;
    if (!child) {
      if (r.state !== 'stopped') this.setState(r, 'stopped');
      return;
    }
    r.stopping = true;
    r.asking.ended.abort();
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        child.kill();
        resolve();
      }, 2000);
      child.onExit(() => {
        clearTimeout(t);
        resolve();
      });
      child.postMessage({ t: 'deactivate' });
    });
    r.child = null;
    if (r.state !== 'failed') this.setState(r, 'stopped');
  }

  private call(r: Runner, msg: { t: 'run'; commandId: string; args: unknown[] }, what: string): Promise<unknown> {
    const child = r.child;
    if (!child) return Promise.reject(new Error(`${r.ext.name} is not running`));
    const reqId = this.nextReq++;
    return new Promise((resolve, reject) => {
      const clock = new CallClock(this.commandTimeoutMs, () => {
        r.pending.delete(reqId);
        reject(new Error(`${what} timed out`));
      });
      if (r.asking.open) clock.pause();
      r.pending.set(reqId, { resolve, reject, clock });
      child.postMessage({ ...msg, reqId });
    });
  }

  /** `ctx.ui.confirm`: the clocks of the extension's commands stand still until its last question is answered. */
  private async confirm(r: Runner, options: ConfirmOptions): Promise<boolean> {
    const { asking } = r;
    const { signal } = asking.ended;
    const stopped = () => new Error(`${r.ext.name} host stopped`);
    if (signal.aborted) throw stopped();
    if (++asking.open === 1) for (const p of r.pending.values()) p.clock.pause();
    try {
      const ok = await this.opts.services.confirm(r.ext.name, options, signal);
      if (signal.aborted) throw stopped();
      return ok === true;
    } finally {
      if (--asking.open === 0 && r.asking === asking) for (const p of r.pending.values()) p.clock.run();
    }
  }

  private onMessage(r: Runner, child: HostChild, msg: HostToMain): void {
    const name = r.ext.name;
    const s = this.opts.services;
    switch (msg.t) {
      case 'commands':
        r.commands = new Set(msg.commands);
        break;
      case 'log':
        s.log(name, msg.level, String(msg.message).slice(0, 10_000));
        break;
      case 'result': {
        const p = r.pending.get(msg.reqId);
        if (!p) break;
        r.pending.delete(msg.reqId);
        p.clock.pause();
        if (msg.ok) p.resolve(msg.value);
        else p.reject(new Error(msg.error));
        break;
      }
      case 'request': {
        const reply = (v: Promise<unknown>) =>
          v.then(
            (value) => child.postMessage({ t: 'result', reqId: msg.reqId, ok: true, value }),
            (e: unknown) => child.postMessage({ t: 'result', reqId: msg.reqId, ok: false, error: e instanceof Error ? e.message : String(e) }),
          );
        const p = msg.params;
        const str = (i: number) => {
          const v = p[i];
          if (typeof v !== 'string') throw new Error('bad argument');
          return v;
        };
        const obj = (i: number) => (p[i] && typeof p[i] === 'object' ? (p[i] as Record<string, unknown>) : {});
        const optStr = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
        // Answered in order with the project changes sent to this process, so the last list it gets is the newest.
        const turn = msg.method === 'projects.list' || msg.method === 'projects.subscribe' ? r.projectsQueue : undefined;
        const answered = reply(
          (async () => {
            if (turn) await turn;
            switch (msg.method) {
              case 'settings.get':
                return s.settingsGet(name, str(0));
              case 'settings.set': {
                const v = p[1];
                if (!(v === null || ['string', 'number', 'boolean'].includes(typeof v))) throw new Error('settings values must be string, number, boolean or null');
                return s.settingsSet(name, str(0), v as SettingValue);
              }
              case 'agents.list': {
                const f = obj(0);
                const projectId = optStr(f, 'projectId');
                return s.listAgents(name, projectId ? { projectId } : {});
              }
              case 'agents.postMessage':
                return s.postMessage(name, str(0), str(1));
              case 'agents.subscribe':
                r.subscribed = true;
                return true;
              case 'projects.list': {
                const projects = await s.listProjects(name);
                if (r.child === child) r.toldProjects = JSON.stringify(projects);
                return projects;
              }
              case 'projects.subscribe':
                r.projectsSubscribed = true;
                // A change between its `list()` and this subscription still reaches it.
                if (r.toldProjects !== undefined) await this.sendProjects(r);
                else {
                  const told = JSON.stringify(await s.listProjects(name));
                  if (r.child === child) r.toldProjects = told;
                }
                return true;
              case 'projects.subscribeFiles':
                r.filesSubscribed = true;
                return true;
              case 'panels.open': {
                const id = str(0);
                if (!r.ext.panelIds.includes(id)) throw new Error(`unknown panel ${id}`);
                const o = obj(1);
                const opts: { agentId?: string; projectId?: string } = {};
                const a = optStr(o, 'agentId');
                const pr = optStr(o, 'projectId');
                if (a) opts.agentId = a;
                if (pr) opts.projectId = pr;
                return s.openPanel(name, id, opts);
              }
              case 'panels.postMessage': {
                const id = str(0);
                if (!r.ext.panelIds.includes(id)) throw new Error(`unknown panel ${id}`);
                return s.postPanelMessage(name, id, p[1]);
              }
              case 'menus.setProjectState':
                return s.setProjectState(name, str(0), str(1));
              case 'artifacts.read':
                return s.readArtifact(name, str(0));
              case 'ui.confirm': {
                const o = obj(0);
                const [title, message, confirmLabel, detail] = ['title', 'message', 'confirmLabel', 'detail'].map((k) => optStr(o, k));
                if (title === undefined || message === undefined || confirmLabel === undefined) throw new Error('confirm needs title, message and confirmLabel');
                if (o.detail !== undefined && detail === undefined) throw new Error('confirm: detail must be a string');
                return this.confirm(r, { title, message, confirmLabel, ...(detail !== undefined ? { detail } : {}), danger: o.danger === true });
              }
              case 'ui.openExternal':
                return s.openExternal(name, str(0));
              case 'status.set':
                return s.setStatus(name, p[0]);
              case 'status.clear':
                return s.clearStatus(name, p[0] === undefined || p[0] === null ? undefined : str(0));
              default:
                throw new Error('unknown method');
            }
          })(),
        );
        if (turn) r.projectsQueue = answered.catch(() => undefined);
        break;
      }
      default:
        break;
    }
  }
}
