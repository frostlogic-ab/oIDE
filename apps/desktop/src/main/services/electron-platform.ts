import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, net, Notification, powerMonitor, protocol, safeStorage, shell, utilityProcess } from 'electron';
import { utilityProcessFork } from '@oide/extension-host';
import { SetupStep, VIDEO_TAKE_SCHEME } from '@oide/protocol';
import type { ArtifactStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { utilityProcessDeleteHelper } from '../reliability/tree-deleter.js';
import { utilityProcessSttHelper } from '../voice/stt-engine.js';
import { utilityProcessTtsHelper } from '../voice/tts-engine.js';
import { utilityProcessPdfHelper } from '../pdf/pdf-process.js';
import { utilityProcessWatcherHelper } from '../watcher/watcher-process.js';
import { TRUST_DETAIL, trustPromptText } from '../security/confirm.js';
import { blockExternalOpen } from '../security/hardening.js';
import { windowsHidden } from '../hidden-windows.js';
import { artifactIdOfUrl, resolveArtifactRequest, type PreviewDrafts } from './artifact-preview.js';
import type { SnapshotOutcome } from './artifact-thumbnails.js';
import { captureArtifactPage, captureLoopbackPage, capturePublicPage, closeCaptureWindows, exportArtifactPage, HIDDEN_PAGE_PREFERENCES } from './page-capture-window.js';
import { ARTIFACT_CSP, ARTIFACT_SCHEME } from './core.js';
import { EXTENSION_SCHEME, resolveExtensionUrl, type ExtensionUiLookup } from './extension-ui.js';
import { serveVideoTake, type VideoTakeLookup, type VideoTakeServeOptions } from './video-take.js';
import type { Platform } from './platform.js';
import type { TerminalService } from './terminals.js';

/**
 * Must run before `app.whenReady()`: the artifact preview, extension UI and video take schemes (one call registers
 * all: Electron keeps only the last list). `oide-video` is `corsEnabled` so the app window may later draw a frame
 * of a take into a canvas (the handler allows only the app's own origin).
 */
export function registerArtifactScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true, bypassCSP: false } },
    { scheme: EXTENSION_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true, bypassCSP: false } },
    { scheme: VIDEO_TAKE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: true, stream: true, bypassCSP: false } },
  ]);
}

/**
 * Serve `oide-video://<agentId>/take-<n>.mp4`: the MP4 of a take recorded on that video export agent (live or
 * archived), streamed with Range support (video-take.ts). `lookup` is `ArtifactVideoExportService.takeFile`.
 */
export function handleVideoScheme(lookup: VideoTakeLookup, opts: VideoTakeServeOptions): void {
  protocol.handle(VIDEO_TAKE_SCHEME, (req) => serveVideoTake(req, lookup, opts));
}

/**
 * Serve `oide-ext://<origin>/<file>`: panel and artifact-viewer files of one extension, only from
 * inside its folder, with a CSP that blocks network access (see extension-ui.ts). The renderer shows
 * them in `<iframe sandbox="allow-scripts">`.
 */
export function handleExtensionScheme(lookup: ExtensionUiLookup): void {
  protocol.handle(EXTENSION_SCHEME, async (req) => {
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const hit = resolveExtensionUrl(lookup, req.url);
    if (!hit) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = await readFile(hit.file);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': hit.mime,
        'content-security-policy': hit.csp,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'cross-origin-resource-policy': 'same-site',
        'referrer-policy': 'no-referrer',
      },
    });
  });
}

/**
 * The bundled React preview runtime (ADR 0013): `<resources>/artifact-runtime/` when packaged,
 * `apps/desktop/out/artifact-runtime/` in dev and e2e (built by the desktop `build` / `dev` scripts).
 */
export function artifactRuntimeFile(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'artifact-runtime', 'react-runtime.js')
    : join(devRepoRoot(app.getAppPath()), 'apps', 'desktop', 'out', 'artifact-runtime', 'react-runtime.js');
}

/**
 * Serve `oide-artifact://<id>/<file>`: only files inside that artifact's folder, the generated page of a
 * React design and the bundled runtime (artifact-preview.ts), with a CSP that blocks all network
 * access except the web hosts the user allowed for that artifact (`cspFor`, ADR 0032). The renderer
 * shows it in `<iframe sandbox="allow-scripts">`.
 */
/** A preview file that took longer than this to read is logged (debug): a stalled disk queue in main shows up here. */
const SLOW_PREVIEW_READ_MS = 100;

export function handleArtifactScheme(artifacts: ArtifactStore, cspFor: (id: string) => string, opts: { runtimeFile?: string; log?: { debug(...a: unknown[]): void }; drafts?: PreviewDrafts } = {}): void {
  const runtimeFile = opts.runtimeFile ?? artifactRuntimeFile();
  const cspOf = (url: string) => {
    const id = artifactIdOfUrl(url);
    return id ? cspFor(id) : ARTIFACT_CSP;
  };
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const started = performance.now();
    const hit = await resolveArtifactRequest(artifacts, req.url, existsSync(runtimeFile) ? runtimeFile : undefined, opts.drafts);
    if (!hit) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = 'body' in hit ? hit.body : await readFile(hit.file);
    const ms = Math.round(performance.now() - started);
    if (ms >= SLOW_PREVIEW_READ_MS) opts.log?.debug('slow artifact preview read', { ms });
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': hit.mime,
        'content-security-policy': cspOf(req.url),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'cross-origin-resource-policy': 'same-site',
      },
    });
  });
}

/** The page size a design is rendered at for its card (the iframe preview's 1280px page). */
const SNAPSHOT_PAGE = { width: 1280, height: 800 };
/** Width of the stored JPEG: sharp on a 2x screen at the grid's card width, about 30-80 KB. */
const SNAPSHOT_WIDTH = 640;
/** After load: time for a React design to compile and render, and for web fonts and images to paint. */
const SNAPSHOT_SETTLE_MS = 900;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const snapshotWindows = new Set<BrowserWindow>();

/**
 * Grid thumbnails (artifact-thumbnails.ts): render one artifact page in a hidden, offscreen window
 * and return a JPEG of its first screen. The window has the app window's web preferences (sandboxed,
 * no Node, no preload) and the default session, so the page is served by the same oide-artifact://
 * handler with the same CSP (no network but the hosts the user allowed; and `sandbox allow-scripts`, so it is an opaque origin with no
 * dialogs, as in the iframe); hardening.ts blocks its navigation and window.open. It is destroyed
 * right after the capture, on a load failure, on a crash, or after SNAPSHOT_TIMEOUT_MS.
 */
export function snapshotArtifactPage(url: string): Promise<SnapshotOutcome> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      ...SNAPSHOT_PAGE,
      useContentSize: true,
      show: false,
      skipTaskbar: true,
      focusable: false,
      paintWhenInitiallyHidden: true,
      enableLargerThanScreen: true,
      // The same hardened preferences as the capture window (page-capture-window.ts), on the default session.
      webPreferences: { ...HIDDEN_PAGE_PREFERENCES },
    });
    // Windows shrinks a new window to fit the display (`enableLargerThanScreen` is macOS only), so on a
    // 1024x768 or 1366x768 screen the design would render narrower than its 1280px page; a resize after
    // creation is not clamped.
    const [contentWidth, contentHeight] = win.getContentSize();
    if (contentWidth !== SNAPSHOT_PAGE.width || contentHeight !== SNAPSHOT_PAGE.height) win.setContentSize(SNAPSHOT_PAGE.width, SNAPSHOT_PAGE.height);
    snapshotWindows.add(win);
    let done = false;
    const finish = (r: SnapshotOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      snapshotWindows.delete(win);
      if (!win.isDestroyed()) win.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), SNAPSHOT_TIMEOUT_MS);
    const wc = win.webContents;
    // The page is this window's top-level document: it may not navigate, open windows, or reach the
    // system browser (hardening.ts would otherwise open an allow-listed https link on navigation).
    blockExternalOpen(wc);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.setAudioMuted(true);
    wc.on('render-process-gone', () => finish({ ok: false, reason: 'failed' }));
    wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) finish({ ok: false, reason: 'failed' }); // -3: aborted by a later load
    });
    wc.once('did-finish-load', () => {
      setTimeout(() => {
        if (done || win.isDestroyed()) return;
        wc.capturePage()
          .then((img) => {
            if (img.isEmpty()) return finish({ ok: false, reason: 'failed' });
            const small = img.getSize().width > SNAPSHOT_WIDTH ? img.resize({ width: SNAPSHOT_WIDTH, quality: 'good' }) : img;
            finish({ ok: true, jpeg: small.toJPEG(78) });
          })
          .catch(() => finish({ ok: false, reason: 'failed' }));
      }, SNAPSHOT_SETTLE_MS);
    });
    win.loadURL(url).catch(() => finish({ ok: false, reason: 'failed' }));
  });
}

/** The last app window closed: drop hidden snapshot and capture windows so `window-all-closed` (quit) fires. */
export function closeSnapshotWindows(): void {
  for (const w of [...snapshotWindows]) if (!w.isDestroyed()) w.destroy();
  snapshotWindows.clear();
  closeCaptureWindows();
}

/**
 * The monorepo root in unpackaged builds (dev and e2e). `app.getAppPath()` is `apps/desktop` under
 * `electron-vite dev` but `apps/desktop/out/main` when launched as `electron out/main/index.js`, so
 * walk up to the folder that holds `pnpm-workspace.yaml`.
 */
export function devRepoRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(start, '..', '..');
    dir = up;
  }
}

export function electronPlatform(ctx: MainContext, terminals: TerminalService): Platform {
  const win = () => {
    const w = ctx.getWindow();
    return w && !w.isDestroyed() ? w : undefined;
  };
  const repoRoot = app.isPackaged ? '' : devRepoRoot(app.getAppPath());
  // E2E only (unpackaged builds): answer the trust dialog without showing it.
  const autoTrust = !app.isPackaged ? process.env.OIDE_E2E_TRUST : undefined;
  const setupStep = SetupStep.safeParse(process.env.OIDE_E2E_SETUP);
  // E2E only (unpackaged builds): folders projects.open may open by path (SEC-08).
  const openable = !app.isPackaged && process.env.OIDE_E2E_OPEN_PATHS ? process.env.OIDE_E2E_OPEN_PATHS.split(delimiter).filter(Boolean) : undefined;
  return {
    isOnline: () => net.isOnline(),
    onPower: ({ suspend, resume }) => {
      powerMonitor.on('suspend', suspend);
      powerMonitor.on('resume', resume);
      return () => {
        powerMonitor.off('suspend', suspend);
        powerMonitor.off('resume', resume);
      };
    },
    cipher: {
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(Buffer.from(b)),
      available: () => safeStorage.isEncryptionAvailable(),
    },
    pickFolder: async (title) => {
      const w = win();
      const options: Electron.OpenDialogOptions = { title: title ?? 'Choose a folder', properties: ['openDirectory', 'createDirectory'] };
      const r = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickFile: async (title, filters) => {
      const w = win();
      const options: Electron.OpenDialogOptions = { title: title ?? 'Choose a file', properties: ['openFile'], filters };
      const r = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickFiles: async (title, filters) => {
      const w = win();
      const options: Electron.OpenDialogOptions = { title: title ?? 'Attach files', properties: ['openFile', 'multiSelections'], ...(filters?.length ? { filters } : {}) };
      const r = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options);
      return r.canceled ? [] : r.filePaths;
    },
    pickSavePath: async ({ title, defaultName, filters }) => {
      const w = win();
      const options: Electron.SaveDialogOptions = { title, defaultPath: join(app.getPath('downloads'), defaultName), filters, properties: ['createDirectory', 'showOverwriteConfirmation'] };
      const r = w ? await dialog.showSaveDialog(w, options) : await dialog.showSaveDialog(options);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    copyImage: (png) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]),
    clipboard: { readText: () => clipboard.readText(), clear: () => clipboard.clear() },
    confirmTrust: async ({ name, path }) => {
      if (autoTrust) return autoTrust === 'trust';
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        title: 'Trust this project?',
        ...trustPromptText(name, path, TRUST_DETAIL),
        buttons: ['Trust project', 'Not now'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      };
      const w = win();
      const r = w ? await dialog.showMessageBox(w, options) : await dialog.showMessageBox(options);
      return r.response === 0;
    },
    notify: (title, body, onClick) => {
      // A hidden e2e run (main/hidden-windows.ts) shows no desktop notifications either.
      if (windowsHidden || !Notification.isSupported()) return;
      const n = new Notification({ title, body });
      if (onClick) n.on('click', onClick);
      n.show();
    },
    setAttention: (count, flash) => {
      try {
        if (process.platform === 'darwin' || process.platform === 'linux') app.setBadgeCount(Math.max(0, count));
        const w = win();
        if (process.platform === 'win32' && w && !w.isDestroyed()) {
          if (count === 0) w.flashFrame(false);
          else if (flash && !w.isFocused()) w.flashFrame(true);
        }
      } catch {
        // Badges are best effort (no Unity launcher on most Linux desktops).
      }
    },
    openExternal: (url) => shell.openExternal(url),
    openPath: (path) => shell.openPath(path),
    revealPath: (path) => shell.showItemInFolder(path),
    trashItem: (path) => shell.trashItem(path),
    forkHost: utilityProcessFork(utilityProcess),
    hostEntry: join(import.meta.dirname, 'host-process.js'),
    // Worktree deletes run in their own utility process (reliability/tree-deleter.ts, ADR 0045).
    forkTreeDelete: utilityProcessDeleteHelper(utilityProcess, join(import.meta.dirname, 'tree-delete.js')),
    // Checkouts are watched in their own utility process, which main can kill (watcher/watcher-process.ts, ADR 0071).
    forkWatcher: utilityProcessWatcherHelper(utilityProcess, join(import.meta.dirname, 'watch-worker.js')),
    // web_read's PDFs, strangers' files, are parsed in a utility process each (pdf/pdf-process.ts, ADR 0072).
    forkPdf: utilityProcessPdfHelper(utilityProcess, join(import.meta.dirname, 'pdf-worker.js')),
    // Voice in: the on-device speech model runs in its own utility process (voice/stt-engine.ts, ADR 0060).
    forkStt: utilityProcessSttHelper(utilityProcess, join(import.meta.dirname, 'stt-worker.js')),
    // E2E only (unpackaged builds): a scripted transcript stands in for the speech model (voice/index.ts).
    ...(!app.isPackaged && process.env.OIDE_E2E_STT ? { scriptedStt: process.env.OIDE_E2E_STT } : {}),
    // E2E only (unpackaged builds): every window starts on this step of first-run setup.
    ...(!app.isPackaged && setupStep.success ? { openSetup: setupStep.data } : {}),
    ...(!app.isPackaged && process.env.OIDE_E2E_SETUP === 'left' ? { setupLeft: true } : {}),
    // E2E only (unpackaged builds): the orchestrator's session is renewed after every turn above this many tokens.
    ...(!app.isPackaged && Number(process.env.OIDE_E2E_RENEW_AT) > 0
      ? { orchestratorRenewal: { largeTokens: Number(process.env.OIDE_E2E_RENEW_AT), hugeTokens: Number(process.env.OIDE_E2E_RENEW_AT), grownTokens: 1 } }
      : {}),
    // Voice out: Kokoro speaks in its own long-lived utility process (voice/tts-engine.ts, ADR 0061).
    forkTts: utilityProcessTtsHelper(utilityProcess, join(import.meta.dirname, 'tts-worker.js')),
    builtinExtensionDirs: app.isPackaged ? [join(process.resourcesPath, 'extensions')] : [join(repoRoot, 'extensions')],
    languageServerDirs: app.isPackaged ? [join(process.resourcesPath, 'language-servers', 'node_modules')] : [join(repoRoot, 'node_modules')],
    bundledIndexPath: app.isPackaged ? join(process.resourcesPath, 'marketplace', 'index.json') : join(repoRoot, 'tools', 'marketplace-index', 'bundled', 'index.json'),
    // electron-builder.yml copies resources/video to <resources>/video (ADR 0052).
    videoSpeakHelperPath: app.isPackaged ? join(process.resourcesPath, 'video', 'speak.mjs') : join(repoRoot, 'apps', 'desktop', 'resources', 'video', 'speak.mjs'),
    ...(process.env.OIDE_CLAUDE_PATH ? { cliPathOverride: process.env.OIDE_CLAUDE_PATH } : {}),
    ...(process.env.OIDE_AGY_PATH ? { agyPathOverride: process.env.OIDE_AGY_PATH } : {}),
    ...(process.env.OIDE_CODEX_PATH ? { codexPathOverride: process.env.OIDE_CODEX_PATH } : {}),
    ...(openable ? { openablePaths: openable } : {}),
    terminals,
    snapshotPage: snapshotArtifactPage,
    // Screenshots of the agent's dev server (ADR 0041): desktop only.
    capturePage: captureLoopbackPage,
    // A design's agent sees its own design (artifact_capture): same hardened window, the artifact's CSP.
    captureArtifactPage,
    // A research agent opens a public page (web_capture, ADR 0062): its own session, every connection through the research proxy.
    capturePublicPage,
    // A design's More actions › Export (PNG, PDF, Copy as image): same hardened window, the artifact's CSP.
    exportArtifactPage,
    background: true,
  };
}
