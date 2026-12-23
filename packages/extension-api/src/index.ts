/**
 * @oide/extension-api: the typed surface oIDE extensions are written against.
 *
 * An extension's host entry (`oide.main` in package.json) is an ES module that exports
 * `activate(ctx)` and, optionally, `deactivate()`. oIDE runs it in a separate extension host
 * process and builds `ctx` there; every call below crosses a message channel to oIDE's main
 * process, which checks it against the extension's manifest and the projects it is enabled for.
 *
 * This package has no runtime dependencies. It is mostly types plus a few helpers.
 */

/** Version of this API. Manifests declare a range for it in `oide.engine` (for example `^1.0.0`). */
export const API_VERSION = '1.1.0';

/** Something that can be cleaned up. Push these onto `ctx.subscriptions` to have oIDE dispose them on deactivate. */
export interface Disposable {
  dispose(): void;
}

/**
 * What a handler returns becomes a toast: a string, or `{ message, url }`. From a project's menu, `{ openSettings: true }` opens this
 * extension's part of Settings › Extensions instead. From a status button it does too, and a `message` beside it is shown there.
 */
export type CommandHandler = (...args: unknown[]) => unknown | Promise<unknown>;

export interface CommandsApi {
  /**
   * Register the handler for a command. Commands shown in Ctrl K must also be listed in
   * `oide.contributes.commands`; registering an id the manifest does not declare still works for
   * calls from your own panels.
   */
  register(id: string, handler: CommandHandler): Disposable;
}

export type SettingValue = string | number | boolean | null;

export interface SettingsApi {
  /**
   * Read one of this extension's settings. Settings declared with `secret: true` are read from the
   * OS keychain; you only ever see your own extension's secrets.
   */
  get<T extends SettingValue = SettingValue>(key: string): Promise<T | undefined>;
  /** Write one of this extension's settings (secret ones go to the OS keychain). */
  set(key: string, value: SettingValue): Promise<void>;
}

export type AgentStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'needs-permission'
  | 'has-question'
  | 'turn-ended'
  | 'waiting-on-job'
  | 'ready-for-review'
  | 'paused'
  | 'stopped'
  | 'rate-limited'
  | 'error'
  | 'done'
  | (string & {});

/** What an extension may know about an agent. Only agents in projects where the extension is enabled are listed. */
export interface AgentInfo {
  id: string;
  projectId: string;
  title: string;
  status: AgentStatus;
  model: string;
  branch?: string;
  worktreePath?: string;
}

/** A normalized agent event (`init`, `assistant-text`, `tool-use`, `tool-result`, `status`, …). */
export interface AgentEventInfo {
  agentId: string;
  type: string;
  seq: number;
  ts: number;
  [field: string]: unknown;
}

export interface AgentsApi {
  /** Agents in projects where this extension is enabled. */
  list(filter?: { projectId?: string }): Promise<AgentInfo[]>;
  /** Subscribe to agent events from projects where this extension is enabled. */
  onEvent(listener: (event: AgentEventInfo) => void): Disposable;
  /** Send a user message to an agent, as if typed in its tile. */
  postMessage(agentId: string, text: string): Promise<void>;
}

/** A project this extension is on for. */
export interface ProjectInfo {
  id: string;
  name: string;
  /** Absolute path of the project's main checkout. */
  path: string;
  /** False until the user trusts the project. Do not run anything from an untrusted project's files. */
  trusted: boolean;
}

/** Files that changed in a project's main checkout. */
export interface ProjectFilesChange {
  projectId: string;
  /**
   * Changed, added and deleted paths, relative to the project's folder, with `/` separators on every
   * OS. `null`: too many to list, so look at the whole project again.
   */
  paths: string[] | null;
}

/** Since API 1.1.0. */
export interface ProjectsApi {
  /** Projects where this extension is on. Untrusted ones are listed with `trusted: false`. */
  list(): Promise<ProjectInfo[]>;
  /**
   * A project was added, removed or trusted, or this extension was turned on or off for one. The
   * listener gets the new list, the same as `list()` returns.
   */
  onChange(listener: (projects: ProjectInfo[]) => void): Disposable;
  /**
   * Files changed in the main checkout of a trusted project where this extension is on, in batches.
   * Changes in agents' worktrees, `.git` and `node_modules` are not reported.
   */
  onFilesChanged(listener: (change: ProjectFilesChange) => void): Disposable;
}

export interface PanelsApi {
  /** Open one of this extension's panels (`oide.contributes.panels[].id`). */
  open(panelId: string, options?: { agentId?: string; projectId?: string }): Promise<void>;
  /** Send data to an open panel; it arrives in the iframe as a `message` event. */
  postMessage(panelId: string, data: unknown): Promise<void>;
  /** Receive data a panel sent with `parent.postMessage`. */
  onMessage(panelId: string, listener: (data: unknown) => void): Disposable;
}

/** Since API 1.1.0. */
export interface MenusApi {
  /**
   * Say what state a project is in, so `oide.contributes.menus` entries with `when` show the right items. You name the
   * states: lower-case letters, digits and single dashes, at most 40 characters. `none` is a project with no state yet;
   * setting it clears the state. oIDE keeps the last state across restarts. Rejects when the extension is off for the project.
   *
   * It only decides what the menu shows. The state can change between opening the menu and clicking, so a command
   * handler still checks for itself.
   */
  setProjectState(projectId: string, state: string): Promise<void>;
}

export interface ArtifactContent {
  id: string;
  title: string;
  kind: string;
  content: string;
  version?: string | number;
}

export interface ArtifactsApi {
  read(id: string): Promise<ArtifactContent>;
}

export interface ConfirmOptions {
  /** Window title, at most 80 characters. macOS does not show it, so put the whole question in `message`. */
  title: string;
  /** The question, one line of at most 300 characters. oIDE puts the extension's name before it. */
  message: string;
  /** More text under the question, at most 2000 characters and 20 lines. */
  detail?: string;
  /** The button that says yes, at most 30 characters (for example `Install`). The other button is always Cancel. */
  confirmLabel: string;
  /** Show a warning icon instead of a question mark. */
  danger?: boolean;
}

/** Since API 1.1.0. */
export interface UiApi {
  /**
   * Ask the person a yes or no question in a native dialog. True only when they pressed `confirmLabel`;
   * false when they cancelled or no dialog can be shown. One dialog per extension is open at a time: the next
   * question waits. A command's 15 s timeout pauses meanwhile. Rejects when a field is missing or too long.
   */
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** Open an `https:` page in the system browser, for example a licence or a download page. Rejects any other URL. */
  openExternal(url: string): Promise<void>;
}

export interface StatusAction {
  /** One of this extension's own commands. It gets `{ projectId, projectPath, projectName }` for a project's status, no argument otherwise. */
  command: string;
  /** The button's text, at most 40 characters. */
  title: string;
}

export interface StatusUpdate {
  /** A project where this extension is on. Without it, this is the extension's overall status. */
  projectId?: string;
  /** `working`: busy. `ok`: all good. `attention`: the person has something to do. `error`: it failed. */
  state: 'working' | 'ok' | 'attention' | 'error';
  /** What is happening, one line of at most 200 characters. */
  text: string;
  /** More about it, such as why it failed and what to do next. At most 2000 characters. */
  detail?: string;
  /** 0 to 1, shown as a bar while `working`. oIDE rounds it to whole percents. */
  progress?: number;
  /** At most three buttons. */
  actions?: StatusAction[];
}

/** Since API 1.1.0. */
export interface StatusApi {
  /**
   * Show what this extension is doing in Settings › Extensions and, for a project, in the Projects sidebar. It
   * replaces the last status for the same project. Turning to `error` also shows a toast. Rejects when a field is
   * missing or too long, or when this extension is off for the project.
   */
  set(status: StatusUpdate): Promise<void>;
  /** Remove the status of a project or, without one, the overall status. */
  clear(projectId?: string): Promise<void>;
}

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface ExtensionInfo {
  name: string;
  version: string;
  /** Absolute path of the extension's package folder. */
  path: string;
  /**
   * Absolute path of a writable folder for this extension's own files, in oIDE's user data. It exists
   * when `activate` runs, survives updates and is deleted when the extension is uninstalled. Since API 1.1.0.
   */
  storagePath: string;
}

export interface ExtensionContext {
  readonly extension: ExtensionInfo;
  /** The activation event that started this extension (`onStartup`, `onAgentSpawn`, `onCommand:<id>`). */
  readonly activationEvent: string;
  readonly commands: CommandsApi;
  readonly settings: SettingsApi;
  readonly agents: AgentsApi;
  readonly projects: ProjectsApi;
  readonly panels: PanelsApi;
  readonly menus: MenusApi;
  readonly artifacts: ArtifactsApi;
  readonly ui: UiApi;
  readonly status: StatusApi;
  readonly log: Logger;
  /** Disposed by oIDE when the extension deactivates. */
  readonly subscriptions: Disposable[];
}

/** The shape of an extension's host module. */
export interface ExtensionModule {
  activate?(ctx: ExtensionContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

/** Identity helper that gives plain-JS and TS extensions full typing: `export default defineExtension({ activate(ctx) {…} })`. */
export function defineExtension(module: ExtensionModule): ExtensionModule {
  return module;
}

/** Activation events understood by oIDE. */
export type ActivationEvent = 'onStartup' | 'onAgentSpawn' | `onCommand:${string}` | '*';
