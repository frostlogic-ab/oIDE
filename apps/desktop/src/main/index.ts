// Must stay the first import: no bare-name program lookup in the cwd on Windows (SEC-01).
import './security/early-env.js';
// Must stay before the rest: silences the node:sqlite ExperimentalWarning before anything loads it.
import './warnings.js';

import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { hostname, release, userInfo } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, crashReporter, dialog, globalShortcut, ipcMain, Menu, Notification, screen, shell } from 'electron';
import { openStore, type Store } from '@oide/store';
import { AppVersion, appVersionValue, cliVersionBucket, countBucket, screenBucket, telemetryTarget, TIP_IDS, type AgentEvent, type WindowOpenTrigger } from '@oide/protocol';
import { buildAppMenuTemplate, type AppMenuDeps } from './app-menu.js';
import { attachEditContextMenu } from './edit-context-menu.js';
import type { MainContext } from './context.js';
import { createAgentEventBatcher, createEmitter } from './ipc/emit.js';
import { attachRouter, IpcRouter, ORCHESTRATOR_SENDER, type Logger } from './ipc/router.js';
import { attachDropChannel } from './handlers/dialog.js';
import { registerAllHandlers } from './handlers/index.js';
import { createServices, type Services } from './services/index.js';
import { profileDir } from './profile.js';
import { shellPathWanted, StartupShellPath } from './shell-path.js';
import { filesFromArgv } from './services/open-files.js';
import { closeSnapshotWindows, registerArtifactScheme } from './services/electron-platform.js';
import { isAllowedExternalUrl } from './security/external.js';
import { confirmNative } from './security/confirm.js';
import { openLink } from './security/open-link.js';
import { hardenApp } from './security/hardening.js';
import { AllowedRoots } from './security/roots.js';
import { loadWindowState, MIN_HEIGHT, MIN_WIDTH, trackWindowState } from './window-state.js';
import { cascadePosition, NEW_WINDOW_ARG, WindowRegistry, windowsBySender } from './windows.js';
import { keepHiddenWindowsRendering, keepWindowHidden, windowsHidden } from './hidden-windows.js';
import { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID, appUserModelId, brandAppShortcuts, releaseForeignShortcuts, resolveAppIcon } from './app-icon.js';
import { CrashReports, LogManager, openWithRecovery, parseLevel, readCrashReportsPref, Redactor, runShutdown, StartupTimer, watchRenderer, writeCrashReportsPref, type ReliabilityContext } from './reliability/index.js';
import { electronTransport, fileSinkTransport, isOnline } from './telemetry/electron.js';
import { TelemetryObservers } from './telemetry/observers.js';
import { createScrubber } from './telemetry/scrub.js';
import { TelemetryService, unavailableReason } from './telemetry/service.js';
import { PushToTalkFrame } from './voice/push-to-talk-frame.js';
import { PushToTalkShortcut } from './voice/push-to-talk-shortcut.js';

/** Injected by electron-vite from `OIDE_UMAMI_HOST` / `OIDE_UMAMI_WEBSITE_ID` (official defaults; empty = compiled out). */
declare const __OIDE_UMAMI_HOST__: string | undefined;
declare const __OIDE_UMAMI_WEBSITE_ID__: string | undefined;

// Tests and portable setups point userData elsewhere with OIDE_USER_DATA; unpackaged runs (`pnpm dev`)
// get their own profile, so they never hand off to an installed oIDE (main/profile.ts, ADR 0029). Must
// happen before the lock below, which is scoped to the userData folder.
const profile = profileDir({ packaged: app.isPackaged, override: process.env.OIDE_USER_DATA, appData: app.getPath('appData') });
if (profile) app.setPath('userData', profile);

// The oIDE icon in the taskbar/dock, also in dev and unpackaged runs (main/app-icon.ts). Installed builds use
// electron-builder's appId as AppUserModelID (the installer's shortcuts carry it); unpackaged runs use their
// own, so a dev shortcut left behind by a deleted worktree can never take over the installed app's icon.
if (process.platform === 'win32') app.setAppUserModelId(appUserModelId(app.isPackaged));
keepHiddenWindowsRendering();
const appIcon = resolveAppIcon({ packaged: app.isPackaged, platform: process.platform, appPath: join(import.meta.dirname, '..', '..'), resourcesPath: process.resourcesPath, exists: existsSync });

// ---------------------------------------------------------------- logs and crash reports (before ready)

const userDataAtBoot = app.getPath('userData');
const redactor = new Redactor({ paths: { [userDataAtBoot]: '<userData>' } });
const logs = new LogManager({
  dir: join(userDataAtBoot, 'logs'),
  level: parseLevel(process.env.OIDE_LOG_LEVEL, process.env.OIDE_DEBUG ? 'debug' : 'info'),
  console: Boolean(process.env.OIDE_DEBUG),
  redactor,
});
const log: Logger & { info(...a: unknown[]): void } = logs.main;
const crashReports = new CrashReports({
  dir: join(userDataAtBoot, 'crash-reports'),
  userDataDir: userDataAtBoot,
  enabled: readCrashReportsPref(userDataAtBoot),
  redactor,
  appVersion: app.getVersion(),
});

// ---------------------------------------------------------------- opt-in telemetry (ADR 0011)

const devServerAtBoot = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const safeUserName = (): string | undefined => {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
};
/** OS version for session data: `10.0.26300` on Windows (the build tells 10 from 11), major.minor elsewhere. */
const osVersion = (): string => {
  const parts = release().split(/[.-]/).filter((p) => /^\d+$/.test(p));
  return parts.slice(0, process.platform === 'win32' ? 3 : 2).join('.') || 'unknown';
};
/** E2E only: unpackaged runs may write telemetry to a file instead of the network (main/telemetry/electron.ts). */
const telemetrySink = !app.isPackaged ? process.env.OIDE_TELEMETRY_SINK || undefined : undefined;
const umamiTarget = telemetryTarget(typeof __OIDE_UMAMI_HOST__ === 'string' ? __OIDE_UMAMI_HOST__ : '', typeof __OIDE_UMAMI_WEBSITE_ID__ === 'string' ? __OIDE_UMAMI_WEBSITE_ID__ : '');
const telemetry = new TelemetryService({
  target: umamiTarget,
  unavailable: unavailableReason(process.env),
  dev: !app.isPackaged,
  appVersion: app.getVersion(),
  session: {
    os: process.platform,
    osVersion: osVersion(),
    arch: process.arch,
    electron: process.versions.electron ?? 'unknown',
    country: app.getLocaleCountryCode(),
  },
  stateFile: join(userDataAtBoot, 'telemetry.json'),
  scrubber: createScrubber({
    redactor,
    username: safeUserName(),
    hostname: hostname(),
    appRoots: [app.getAppPath(), process.resourcesPath].filter((p): p is string => typeof p === 'string' && p.length > 0),
    appOrigins: devServerAtBoot ? [devServerAtBoot] : [],
  }),
  log,
  ...(telemetrySink ? { client: { flushMs: 300, errorFlushMs: 100 } } : {}),
});

let nativeCrashReporterStarted = false;
/** Electron's minidump writer: local only (`uploadToServer: false`), started only when the user opted in. */
function startNativeCrashReporter(): void {
  if (nativeCrashReporterStarted || !crashReports.enabled) return;
  try {
    app.setPath('crashDumps', crashReports.nativeDir);
    crashReporter.start({ uploadToServer: false, compress: true, ignoreSystemCrashHandler: false, globalExtra: { _productName: 'oIDE' } });
    nativeCrashReporterStarted = true;
  } catch (err) {
    log.warn('crash reporter did not start', err);
  }
}
startNativeCrashReporter();

// The main process owns every agent: an exception in one handler must not take them all down.
process.on('uncaughtException', (err) => {
  log.error('uncaught exception in main', err);
  crashReports.record('main-exception', { process: 'main', error: err });
  telemetry.error(err, { source: 'uncaught', process: 'main' });
  logs.flush();
});
process.on('unhandledRejection', (reason) => {
  log.error('unhandled rejection in main', reason);
  crashReports.record('unhandled-rejection', { process: 'main', error: reason });
  telemetry.error(reason, { source: 'unhandledrejection', process: 'main' });
});

app.enableSandbox();
// Privileged schemes must be registered before the app is ready.
registerArtifactScheme();

// One main process per profile (it owns the database, agents and worktrees). Starting oIDE again
// while it runs asks the running process for another window on the same profile (`second-instance`
// in start()) and exits at once, before Chromium touches the profile's caches.
if (!app.requestSingleInstanceLock()) {
  if (!app.isPackaged) console.log(`oIDE is already running with this profile (${app.getPath('userData')}): opened a new window there. Set OIDE_USER_DATA to run a separate profile.`);
  app.exit(0);
} else {
  void start();
}

async function start(): Promise<void> {
  // How long each start-up phase takes, from the process's start (reliability.md › Startup phases).
  const startup = new StartupTimer({ start: 0 });
  // Opened from the Dock or Finder, oIDE has launchd's PATH, not the shell's: `claude`, `gh`, `node`
  // and `pnpm` would look missing. Ask the login shell while Electron gets ready (shell-path.ts).
  const shellPath = new StartupShellPath({ wanted: shellPathWanted(process.platform, app.isPackaged), dir: app.getPath('userData') });
  const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  const rendererDir = join(import.meta.dirname, '../renderer');
  const rendererFileUrl = pathToFileURL(join(rendererDir, 'index.html')).href;
  const rendererDirUrl = pathToFileURL(rendererDir).href + '/';

  const isAppUrl = (url: string): boolean => {
    if (!url) return false;
    if (devServerUrl) {
      try {
        return new URL(url).origin === new URL(devServerUrl).origin;
      } catch {
        return false;
      }
    }
    return url.startsWith(rendererDirUrl) || url.split('#')[0] === rendererFileUrl;
  };

  // Every window shows the same profile; events go to all of them (main/windows.ts).
  const windows = new WindowRegistry<BrowserWindow>();
  /** Set once the app is ready to open windows; earlier relaunches only focus (the first window is coming). */
  let openAnotherWindow: ((trigger: WindowOpenTrigger) => void) | null = null;
  const quitHooks: Array<{ name: string; fn: () => void | Promise<void> }> = [];

  let observers: TelemetryObservers | null = null;
  const sendEvent = createEmitter(() => windows.all().map((w) => w.webContents), log);
  const sendActive = createEmitter(() => {
    const w = windows.active();
    return w ? [w.webContents] : [];
  }, log);
  // Telemetry observes what main tells the renderer (search results, removed agents); it never changes it.
  const observed =
    (send: typeof sendEvent): typeof sendEvent =>
    (event, payload) => {
      const sent = send(event, payload);
      try {
        observers?.emitted(event, payload);
      } catch {}
      return sent;
    };
  const emit = observed(sendEvent);
  const emitActive = observed(sendActive);
  const agentEvents = createAgentEventBatcher(emit);
  const pushAgentEvent = agentEvents.push.bind(agentEvents);
  agentEvents.push = (e: AgentEvent) => {
    pushAgentEvent(e);
    try {
      observers?.agentEvent(e);
    } catch {}
  };
  const roots = new AllowedRoots();

  // Files to open from outside the app (docs/wiki/pages/file-associations.md): the command line of this
  // launch (a double-click in the file manager starts `oide <file>`), a second launch's command line,
  // and macOS `open-file` (Finder, the Dock). Held here until the services exist, then queued for the
  // window (services/open-files.ts). A dev run's `electron .` passes the app folder: never a file to open.
  const live: { services?: Services } = {};
  const earlyFiles: string[] = [];
  const argvFiles = (argv: readonly string[], cwd: string) => filesFromArgv(argv, { cwd, ...(process.defaultApp ? { ignoreUnder: [app.getAppPath()] } : {}) });
  earlyFiles.push(...argvFiles(process.argv, process.cwd()));
  const openFromShell = (paths: string[]): Promise<number> => {
    if (!paths.length) return Promise.resolve(0);
    if (!live.services) {
      earlyFiles.push(...paths);
      return Promise.resolve(paths.length);
    }
    return live.services.openFiles.enqueue(paths, 'shell').catch((err: unknown) => {
      log.warn('could not open files from the file manager', err);
      return 0;
    });
  };
  app.on('open-file', (e, path) => {
    e.preventDefault();
    void openFromShell([path]);
  });

  // oIDE started again (Start menu, a shortcut, the taskbar "New window" task, `pnpm dev`): another window.
  // Started with files (a double-click while oIDE runs): they open in the window used last instead.
  app.on('second-instance', (_e, argv, workingDirectory) => {
    const paths = argvFiles(argv, workingDirectory || process.cwd());
    if (paths.length) {
      void openFromShell(paths).then((opened) => {
        if (opened === 0) relaunched(argv);
      });
      return;
    }
    relaunched(argv);
  });
  const relaunched = (argv: readonly string[]) => {
    if (openAnotherWindow) {
      openAnotherWindow(argv.includes(NEW_WINDOW_ARG) ? 'taskbar' : 'relaunch');
      return;
    }
    const w = windows.active();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.focus();
  };

  // before-quit: from here on the window is never reloaded after a crash. will-quit: flush the
  // last agent events, run the quit hooks in order (each capped), close the logs, exit.
  let quitRequested = false;
  let quitting = false;
  app.on('before-quit', () => {
    quitRequested = true;
    log.info('quit requested');
  });
  app.on('will-quit', (event) => {
    log.debug('will-quit', { quitting, hooks: quitHooks.length });
    if (quitting) return;
    quitting = true;
    quitRequested = true;
    event.preventDefault();
    agentEvents.dispose();
    void runShutdown(quitHooks, { stepMs: 7000, totalMs: 12_000, log }).finally(() => {
      logs.close();
      // app.quit() is a no-op after will-quit was prevented; exit explicitly.
      app.exit(0);
    });
  });

  app.on('child-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || details.reason === 'killed') return;
    log.error('child process gone', { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name ?? details.serviceName });
    crashReports.record('child-process-gone', { process: details.serviceName ?? details.type, reason: details.reason, exitCode: details.exitCode });
    telemetry.error({ name: 'ChildProcessGone', message: `${details.type} ${details.reason}`, stack: '' }, { source: 'child-process-gone', process: details.type, handled: true });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  await app.whenReady();
  startup.mark('whenReady');
  if (appIcon.dock) app.dock?.setIcon(appIcon.dock);
  if (process.platform === 'win32' && !app.isPackaged && appIcon.window) brandDevShortcut(appIcon.window);
  if (process.platform === 'win32' && app.isPackaged) releaseDevShortcuts();

  await hardenApp({ isAppUrl, dev: Boolean(devServerUrl) });
  startup.mark('hardenApp');

  const userDataDir = app.getPath('userData');
  roots.add(userDataDir, 'app-data');
  const pruned = logs.prune();
  log.info('oIDE starting', { version: app.getVersion(), electron: process.versions.electron, platform: process.platform, arch: process.arch, prunedLogs: pruned.length });
  const reliability: ReliabilityContext = {
    logs: { dir: logs.dir, channel: (n) => logs.channel(n), agent: (id) => logs.agent(id), fileLoggingOk: () => !logs.fileLoggingDisabled, redactor },
    crashReports,
  };

  // The database, with recovery prompts: locked → Retry; damaged → backed up first, then the
  // user chooses (never silently replaced). Quit when they choose to.
  const dbFile = join(userDataDir, 'oide.db');
  const backupDir = join(userDataDir, 'backups');
  const store = await openWithRecovery<Store>({
    file: dbFile,
    backupDir,
    open: () => openStore(dbFile, { backupDir }),
    ask: async (p) =>
      (await dialog.showMessageBox({ type: 'error', title: p.title, message: p.message, detail: p.detail, buttons: p.buttons.map((b) => b.label), defaultId: p.defaultId, cancelId: p.cancelId, noLink: true })).response,
    openFolder: (dir) => void shell.openPath(dir),
    log,
  });
  startup.mark('db.open');
  if (!store) {
    log.warn('quitting: the database could not be opened');
    logs.close();
    app.exit(1);
    return;
  }

  // Before any service resolves a tool or starts an agent (restored agents start right away).
  // Waits for the shell's answer: at most 1.5 s from its start when a PATH was saved at an earlier
  // start (then that one is used), else at most 5 s (the first start).
  const startPath = await shellPath.apply();
  startup.mark('shellPath.apply');
  const pathAtStart = process.env.PATH;
  reliability.shellPath = () => shellPath.current();
  log.info('shell PATH', { outcome: startPath.outcome, added: startPath.added, ms: startPath.ms, shell: startPath.shell, saved: startPath.saved === true });

  const ctx: MainContext = {
    isDev: !app.isPackaged,
    platform: process.platform,
    appVersion: app.getVersion(),
    userDataDir,
    emit,
    emitActive,
    windowOf: windowsBySender(windows, log),
    agentEvents,
    roots,
    getWindow: () => windows.active(),
    hasWindow: () => windows.active() !== null,
    openWindow: (trigger) => openAnotherWindow?.(trigger),
    log,
    onQuit: (fn, name) => quitHooks.push({ name: name ?? `hook ${quitHooks.length + 1}`, fn }),
    reliability,
    startup,
  };

  const router = new IpcRouter({
    log,
    validateOutput: true,
    observe: (c, i, o, ms) => observers?.command(c, i, o, ms),
    observeFailure: (c, f) => observers?.commandFailed(c, f),
  });
  // The orchestrator's `oide_invoke` (ADR 0059) runs commands through this same router.
  ctx.invoke = (request) => router.dispatch(request, ORCHESTRATOR_SENDER);
  // Settles on the first window's did-finish-load: the first automatic update check waits 15 s from then.
  let markWindowLoaded!: () => void;
  const windowLoaded = new Promise<void>((resolve) => (markWindowLoaded = resolve));
  const services = await createServices(ctx, { store, windowLoaded });
  // The rest of createServices after its startup block (protocol handlers, the updater).
  startup.mark('services.finish');
  const servicesMs = startup.between('shellPath.apply', 'services.finish') ?? 0;
  // Startup used the saved PATH: when the shell's late answer changed PATH (also while services
  // were starting), find the CLI again if it was not found with the saved one.
  if (startPath.saved) {
    void shellPath.fresh.then(async (r) => {
      log.info('shell PATH answered', { outcome: r.outcome, added: r.added, ms: r.ms });
      if (process.env.PATH === pathAtStart) return;
      const cli = await services.cli.ensure().catch(() => null);
      if (!cli?.found) void services.cli.detect();
    });
  }

  // Telemetry: consent from settings; the network only through its own session (or the e2e file sink).
  observers = new TelemetryObservers(telemetry, { officialIndex: () => services.store.settings.get().marketplace.indexUrl === '' });
  ctx.telemetry = { service: telemetry, observers };
  telemetry.bindSettings(services.store.settings);
  if (telemetry.client && umamiTarget) {
    telemetry.setTransport(telemetrySink ? fileSinkTransport(telemetrySink) : electronTransport(umamiTarget), telemetrySink ? () => true : isOnline);
  }
  const display = screen.getPrimaryDisplay().size;
  telemetry.setContext({ language: app.getLocale(), screen: screenBucket(display.width, display.height) });
  const version = telemetry.noteVersion();
  if (version.changed && AppVersion.safeParse(version.previous).success) telemetry.track('update_installed', { from_version: version.previous!, to_version: app.getVersion() });
  const unknownCliTimer = setInterval(() => observers?.flushUnknownCliEvents(), 30 * 60_000);
  unknownCliTimer.unref();
  ctx.onQuit(async () => {
    clearInterval(unknownCliTimer);
    observers?.flushUnknownCliEvents();
    observers?.dispose();
    await telemetry.shutdown(2_000);
  }, 'telemetry');
  let startReported = false;
  // Time from services ready to the first window's did-finish-load (set then).
  let windowMs = 0;
  let firstLoad = true;
  const logStartup = (): void => {
    if (!firstLoad) return;
    firstLoad = false;
    startup.mark('window');
    windowMs = startup.between('services.finish', 'window') ?? 0;
    const s = startup.summary();
    // Phase names and whole ms only: never paths.
    log.info('startup phases', { totalMs: Math.round(s.totalMs), createServicesMs: Math.round(servicesMs), windowMs: Math.round(windowMs), phases: startup.line() });
  };
  const reportStart = async (): Promise<void> => {
    if (startReported) return;
    startReported = true;
    const coldStartMs = Math.round(performance.now());
    const cli = await Promise.race([services.cli.ensure().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
    const agy = await Promise.race([services.agy.ensure().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 5_000))]);
    const codex = await Promise.race([services.codex.ensure().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 5_000))]);
    telemetry.setCliVersion(cli?.version);
    telemetry.identify();
    telemetry.track('app_started', {
      app_version: appVersionValue(app.getVersion()),
      cold_start_ms: Math.min(coldStartMs, 86_400_000),
      services_ms: Math.min(Math.round(servicesMs), 86_400_000),
      window_ms: Math.min(Math.round(windowMs), 86_400_000),
      cli_found: !!cli?.found,
      cli_version: cli?.found ? cliVersionBucket(cli.version) : 'none',
      cli_path_set: Boolean(services.store.settings.get().claude.cliPath),
      agy_found: !!agy?.found,
      agy_version: agy?.found ? cliVersionBucket(agy.version) : 'none',
      codex_found: !!codex?.found,
      codex_version: codex?.found ? cliVersionBucket(codex.version) : 'none',
      shell_path: (await shellPath.fresh).outcome,
      shell_path_saved: startPath.saved === true,
      projects: countBucket(services.store.projects.list().length),
      agents: countBucket(services.store.agents.list().length),
    });
  };
  // Settings › Privacy › Crash reports: the database is the source of truth; privacy.json mirrors
  // it so the native crash reporter can start before the app is ready on the next launch.
  const syncCrashPref = (on: boolean) => {
    crashReports.setEnabled(on);
    writeCrashReportsPref(userDataDir, on);
    startNativeCrashReporter();
  };
  syncCrashPref(services.store.settings.get().ui.crashReports);
  services.store.settings.onChange((s) => {
    if (s.ui.crashReports === crashReports.enabled) return;
    log.info('crash reports', s.ui.crashReports ? 'on' : 'off');
    syncCrashPref(s.ui.crashReports);
  });
  // E2E only (unpackaged builds): OIDE_E2E_TIPS=off marks every one-time teaching tip as seen before
  // a window opens, so tips never cover what a test is looking at (a test about tips leaves it unset).
  if (!app.isPackaged && process.env.OIDE_E2E_TIPS === 'off') {
    const seen = services.store.settings.get().ui.tipsSeen;
    services.store.settings.update({ ui: { tipsSeen: [...new Set([...seen, ...TIP_IDS])] } });
  }
  registerAllHandlers(router, services, ctx);
  installAppMenu(
    {
      appName: app.name,
      dev: !app.isPackaged,
      send: (item) => emitActive('menu.run', { item }),
      newWindow: () => openAnotherWindow?.('menu'),
      openExternal: (url) => {
        if (isAllowedExternalUrl(url)) void shell.openExternal(url);
      },
      openLogsFolder: () => {
        mkdirSync(logs.dir, { recursive: true });
        void shell.openPath(logs.dir);
      },
      track: (item) => telemetry.track('app_menu_used', { item }),
    },
    services.store.settings,
  );
  attachRouter(router, ipcMain, isAppUrl);
  // Paths of files dropped or pasted on a prompt input, sent only by preload (webUtils.getPathForFile).
  attachDropChannel(ipcMain, services, isAppUrl);
  // Voice in (ADR 0060): push-to-talk while no oIDE window has focus is a global shortcut (a tap toggles listening).
  const pushToTalk = new PushToTalkShortcut({
    register: (acc, cb) => {
      try {
        return globalShortcut.register(acc, cb);
      } catch {
        return false;
      }
    },
    unregister: (acc) => globalShortcut.unregister(acc),
    anyFocused: () => BrowserWindow.getFocusedWindow() !== null,
    settings: () => services.store.settings.get().orchestrator,
    toggle: () => {
      // The window reports what came of it (`voice.pressed`); with none open there is only main to say so.
      if (!emitActive('voice.event', { kind: 'toggle' })) services.voicePresses.noWindow();
    },
    log: (m, d) => log.warn('[voice]', m, d ?? ''),
    info: (m, d) => log.info('[voice]', m, d ?? ''),
    report: (status) => services.voice.setShortcut(status),
    warn: (combo) => emitActive('voice.event', { kind: 'shortcut-taken', combo }),
    track: (state) => telemetry.track('voice_shortcut', { state }),
  });
  /** From the first window's load on: also registers the shortcut when that window opened without focus. */
  const startPushToTalk = () => {
    // Focus moves between windows in two steps (blur, then focus): look once both have happened.
    app.on('browser-window-focus', () => setImmediate(() => pushToTalk.update()));
    app.on('browser-window-blur', () => setImmediate(() => pushToTalk.focusLeft()));
    services.store.settings.onChange(() => setImmediate(() => pushToTalk.settingsChanged()));
    pushToTalk.update();
  };
  ctx.onQuit(() => pushToTalk.dispose(), 'push-to-talk shortcut');
  live.services = services;
  void openFromShell(earlyFiles.splice(0));

  const loadApp = (win: BrowserWindow): Promise<void> => (devServerUrl ? win.loadURL(devServerUrl) : win.loadFile(join(rendererDir, 'index.html')));
  /**
   * Crash isolation: the renderer only draws. When its process dies or hangs, agents, worktrees,
   * the database and the extension host keep running in main; the page reloads and its stores
   * rehydrate from `agents.list` / `agents.events` (reliability/renderer-watchdog.ts).
   */
  const openWindow = (from?: BrowserWindow): BrowserWindow => {
    const win = createWindow(userDataDir, from);
    windows.add(win);
    // Cut / Copy / Paste, selected text and links on right-click in the app page (edit-context-menu.ts).
    attachEditContextMenu(win.webContents, {
      isAppUrl,
      openLink: (url) =>
        void openLink(url, { confirm: (o) => confirmNative(ctx, o), open: (u) => shell.openExternal(u) }).catch((err: unknown) =>
          log.warn('could not open a link from the edit menu', { error: String(err) }),
        ),
      writeClipboard: (text) => clipboard.writeText(text),
      popup: (template) => Menu.buildFromTemplate(template).popup({ window: win }),
    });
    win.on('closed', () => {
      windows.remove(win);
      // A hidden snapshot window (artifact thumbnails) must not keep oIDE running.
      if (windows.size === 0) closeSnapshotWindows();
    });
    win.webContents.on('did-finish-load', () => {
      logStartup();
      markWindowLoaded();
      setTimeout(() => services.flushNotices(), 500);
      void reportStart();
    });
    // Open pull requests are looked at again when the user comes back (throttled, see pr-watch.ts).
    win.on('focus', () => {
      windows.focused(win);
      services.git.onWindowFocus();
    });
    // Push-to-talk while a design preview or an extension panel has the focus: its keys never reach the window's own
    // listener, so main tells this window (voice/push-to-talk-frame.ts).
    const frameKeys = new PushToTalkFrame(process.platform === 'darwin');
    const sendVoice = createEmitter(() => [win.webContents], log);
    win.webContents.on('before-input-event', (event, input) => {
      const inFrame = (win.webContents.focusedFrame?.parent ?? null) !== null;
      const { prevent, send } = frameKeys.onInput(input, services.store.settings.get().orchestrator, inFrame);
      if (prevent) event.preventDefault();
      if (send) sendVoice('voice.event', { kind: send });
    });
    win.on('blur', () => {
      const send = frameKeys.onBlur();
      if (send) sendVoice('voice.event', { kind: send });
    });
    watchRenderer(win.webContents, {
      log,
      reloadApp: () => void loadApp(win).catch((err) => log.error('window reload failed', err)),
      onCrash: (d) => {
        crashReports.record('renderer-gone', { process: 'renderer', reason: d.reason, exitCode: d.exitCode });
        telemetry.error({ name: 'RendererGone', message: d.reason, stack: '' }, { source: 'renderer-gone', process: 'renderer', handled: true });
      },
      onUnresponsive: () => crashReports.record('renderer-unresponsive', { process: 'renderer' }),
      askUnresponsive: async () => {
        const r = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'oIDE',
          message: 'The oIDE window is not responding.',
          detail: 'Your agents keep running in the background. Wait, or reload the window (nothing is lost).',
          buttons: ['Wait', 'Reload window'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return r.response === 1 ? 'reload' : 'wait';
      },
      askCrashLoop: async () => {
        const r = await dialog.showMessageBox(win, {
          type: 'error',
          title: 'oIDE',
          message: 'The oIDE window keeps crashing.',
          detail: 'Your agents are still running in the background. Reload the window to try again, or quit oIDE (sessions stay resumable).',
          buttons: ['Reload window', 'Quit oIDE'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (r.response === 1) app.quit();
        return r.response === 0;
      },
      quitting: () => quitRequested,
    });
    return win;
  };

  const firstWindow = openWindow();
  startup.mark('window.create');
  // Resolves on the window's did-finish-load, where the `window` phase is marked and logged.
  await loadApp(firstWindow);
  // A moment later the page listens to main's events, so a warning about the shortcut is not lost.
  setTimeout(startPushToTalk, 500);

  openAnotherWindow = (trigger) => {
    if (quitRequested) return;
    const win = openWindow(windows.active() ?? undefined);
    void loadApp(win).catch((err) => log.error('window load failed', err));
    log.info('opened a window', { trigger, windows: windows.size });
    telemetry.track('window_opened', { trigger, windows: countBucket(windows.size) });
  };
  // macOS: the Dock menu. Windows: a "New window" task in the taskbar jump list (installed builds;
  // a dev run's electron.exe would need the app path as an argument).
  if (process.platform === 'darwin') app.dock?.setMenu(Menu.buildFromTemplate([{ label: 'New Window', click: () => openAnotherWindow?.('dock') }]));
  if (process.platform === 'win32' && app.isPackaged) {
    try {
      app.setUserTasks([{ program: process.execPath, arguments: NEW_WINDOW_ARG, title: 'New window', description: 'Open another oIDE window', iconPath: process.execPath, iconIndex: 0 }]);
    } catch (err) {
      log.warn('could not set the taskbar tasks', err);
    }
  }

  app.on('activate', () => {
    if (windows.size === 0 && !quitRequested) void loadApp(openWindow());
  });
}

/**
 * Unpackaged Windows runs: give Electron's notification shortcut (Start Menu `Electron.lnk`, our AUMID,
 * target electron.exe) the oIDE icon, or the taskbar shows Electron's logo (main/app-icon.ts). Asking
 * for notification support makes Electron write or refresh that shortcut now; it does so off-thread, so
 * the pass runs again a moment later.
 */
function brandDevShortcut(icon: string): void {
  const programs = startMenuPrograms();
  const run = (): void => {
    try {
      const updated = brandAppShortcuts(
        {
          list: () => readdirSync(programs).filter((n) => n.toLowerCase().endsWith('.lnk')).map((n) => join(programs, n)),
          read: (path) => shell.readShortcutLink(path),
          // 'update' only rewrites the given fields; `target` is required by the type and kept as is.
          setIcon: (path, ico, target) => shell.writeShortcutLink(path, 'update', { target, icon: ico, iconIndex: 0 }),
        },
        { execPath: process.execPath, appId: DEV_APP_USER_MODEL_ID, icon },
      );
      if (updated.length > 0) log.info('set the oIDE icon on the notification shortcut', { count: updated.length });
    } catch (err) {
      log.warn('could not set the oIDE icon on the notification shortcut', { error: String(err) });
    }
  };
  // Creates Electron's notification presenter, which writes/refreshes the shortcut (once per process).
  void Notification.isSupported();
  // Off the startup path; Electron's write is off-thread and can be slow on a cold start, so a few
  // idempotent passes follow.
  for (const ms of [0, 1000, 3000, 10_000, 30_000]) setTimeout(run, ms).unref();
}

const startMenuPrograms = (): string => join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');

/**
 * Packaged Windows runs: release Start Menu shortcuts that carry the installed app's AUMID but launch
 * something else (a dev run's `Electron.lnk`), or the taskbar can show their (often deleted) icon instead
 * of oIDE's (main/app-icon.ts). Off the startup path.
 */
function releaseDevShortcuts(): void {
  const programs = startMenuPrograms();
  setTimeout(() => {
    try {
      const { removed, retagged } = releaseForeignShortcuts(
        {
          list: () => readdirSync(programs).filter((n) => n.toLowerCase().endsWith('.lnk')).map((n) => join(programs, n)),
          read: (path) => shell.readShortcutLink(path),
          exists: existsSync,
          remove: (path) => rmSync(path),
          // 'update' only rewrites the given fields; `target` is required by the type and kept as is.
          setAppUserModelId: (path, appUserModelId, target) => shell.writeShortcutLink(path, 'update', { target, appUserModelId }),
        },
        { execPath: process.execPath, appId: APP_USER_MODEL_ID, devAppId: DEV_APP_USER_MODEL_ID },
      );
      if (removed.length + retagged.length > 0) log.info('released dev shortcuts that shared the oIDE taskbar identity', { removed: removed.length, retagged: retagged.length });
    } catch (err) {
      log.warn('could not check Start Menu shortcuts for the oIDE taskbar identity', { error: String(err) });
    }
  }, 0).unref();
}

/** A window on the saved bounds; one opened from another window (`from`) cascades from it instead. */
function createWindow(userDataDir: string, from?: BrowserWindow): BrowserWindow {
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const state = loadWindowState(userDataDir, workAreas);
  if (from && !from.isDestroyed()) {
    const base = from.getNormalBounds();
    Object.assign(state, { width: base.width, height: base.height, maximized: from.isMaximized() }, cascadePosition(base, base, workAreas));
  }
  const win = new BrowserWindow({
    title: 'oIDE',
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    backgroundColor: '#0E1013',
    ...(appIcon.window ? { icon: appIcon.window } : {}),
    show: false,
    // E2E (OIDE_E2E_HIDDEN): never shown, not in the taskbar, still painting (main/hidden-windows.ts).
    ...(windowsHidden ? { skipTaskbar: true, paintWhenInitiallyHidden: true } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      ...(windowsHidden ? { backgroundThrottling: false } : {}),
    },
  });
  keepWindowHidden(win);
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  trackWindowState(win, userDataDir);
  return win;
}

/**
 * macOS: the native menu bar (main/app-menu.ts), rebuilt when the user rebinds a key so the shown
 * shortcuts follow Settings › Keys. Windows and Linux: no menu bar (packaged builds remove
 * Electron's default; the command bar has every item).
 */
function installAppMenu(deps: Omit<AppMenuDeps, 'keybindings'>, settings: Store['settings']): void {
  if (process.platform !== 'darwin') {
    if (app.isPackaged) Menu.setApplicationMenu(null);
    return;
  }
  let shown = '';
  const apply = (keybindings: AppMenuDeps['keybindings']) => {
    const key = JSON.stringify(keybindings);
    if (key === shown) return;
    shown = key;
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate({ ...deps, keybindings })));
  };
  apply(settings.get().keybindings);
  settings.onChange((s) => apply(s.keybindings));
}
