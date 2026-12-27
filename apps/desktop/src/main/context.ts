import type { BrowserWindow } from 'electron';
import type { AgentEvent, CommandName, IpcResult, WindowOpenTrigger } from '@oide/protocol';
import type { Emit, FrameBatcher } from './ipc/emit.js';
import type { Logger } from './ipc/router.js';
import type { ReliabilityContext, StartupTimer } from './reliability/index.js';
import type { AllowedRoots } from './security/roots.js';
import type { TelemetryObservers } from './telemetry/observers.js';
import type { TelemetryService } from './telemetry/service.js';

/** One connected browser tab (`MainContext.activeTab`): events for it alone, whatever tab is used meanwhile. */
export interface BrowserTab {
  /** Its tab id (`InvokeMeta.tab` of its commands); undefined when the page sent none. */
  readonly id: string | undefined;
  emit: Emit;
  /** Runs `fn` once when the tab disconnects. Returns the function that takes it back. */
  onGone(fn: () => void): () => void;
}

/**
 * Everything a service or handler may need from the shell. Created once in src/main/index.ts and
 * passed to `createServices(ctx)` and `registerAllHandlers(router, services, ctx)`.
 */
export interface MainContext {
  isDev: boolean;
  platform: NodeJS.Platform;
  appVersion: string;
  /** Electron userData folder (or OIDE_USER_DATA when set, used by e2e tests). */
  userDataDir: string;
  /** Validated main → renderer event, sent to every open window (they all show the same profile). */
  emit: Emit;
  /**
   * The same, sent only to the window the user used last: for events that open something in one
   * window (an extension panel), not state every window mirrors. On the web server: the connected
   * browser tab used last; false when none is. Absent in plain-Node tests.
   */
  emitActive?: Emit;
  /**
   * Web server only: the tab with the id `prefer` while it is connected, else the connected browser tab used last (one
   * object per open event stream), or null when none is.
   */
  activeTab?(prefer?: string): BrowserTab | null;
  /**
   * Desktop only: the open window with this webContents id (`InvokeMeta.senderId`), one object per window, or null. For
   * what only the window that asked may get (the cloud voice's sound).
   */
  windowOf?(senderId: number): BrowserTab | null;
  /** Push normalized agent events here; they leave as one `agents.batch` per ~16 ms. */
  agentEvents: FrameBatcher<AgentEvent>;
  /** Folders renderer paths may point into. Register projects/worktrees/artifact stores here. */
  roots: AllowedRoots;
  /** The window the user used last (dialogs, notification clicks), or null when none is open. */
  getWindow(): BrowserWindow | null;
  /**
   * Someone can see oIDE now: a desktop window is open or, on the web server (where `getWindow` is always null), a
   * browser tab is connected.
   */
  hasWindow(): boolean;
  /** Opens another window on the same profile (main/windows.ts). Absent in plain-Node tests. */
  openWindow?(trigger: WindowOpenTrigger): void;
  log: Logger;
  /**
   * Register cleanup that runs before quit (kill ptys, deny pending permissions, close db). Hooks
   * run one after another in registration order, each with a timeout (reliability/shutdown.ts).
   */
  onQuit(fn: () => void | Promise<void>, name?: string): void;
  /** Rotating file logs and opt-in crash reports (the Electron app; absent in plain-Node tests). */
  reliability?: ReliabilityContext;
  /** Opt-in usage analytics and error reports (ADR 0011; absent in plain-Node tests). Main is the only sender. */
  telemetry?: { service: TelemetryService; observers: TelemetryObservers };
  /** Start-up phase timings (reliability/startup-timing.ts); marked during the first start only. Absent in plain-Node tests. */
  startup?: StartupTimer;
  /**
   * Run one IPC command through the window's own router (`IpcRouter.dispatch`), set by src/main/index.ts and src/server/index.ts once the
   * router is built: the orchestrator's `oide_invoke` (ADR 0059). Absent in tests and before then.
   */
  invoke?(request: { command: string; input?: unknown }): Promise<IpcResult<unknown>>;
  /**
   * True when this command with this (parsed) input is certain to ask the person in its own native dialog before it
   * changes anything (main/ipc/own-dialog.ts), set with the handlers. Absent in tests and before then.
   */
  opensOwnDialog?(command: CommandName, input: unknown): Promise<boolean>;
}
