import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { SetupStep } from '@oide/protocol';
import { isInside } from './browse.js';
import { findChromium } from './chromium.js';

/**
 * Web server settings, all from the environment (docs/wiki/pages/web-mode.md lists them). The
 * server itself has no login: put it behind the docker-compose nginx (HTTP basic auth) or another
 * authenticating proxy, and keep `OIDE_WEB_HOST` on loopback when it runs without one.
 */
export interface WebConfig {
  host: string;
  port: number;
  userDataDir: string;
  /** Pickers and `web.browse` stay inside this folder (`/` = anywhere). */
  browseRoot: string;
  /** Where pickers open. */
  startPath: string;
  /**
   * When set, requests whose Host header is not in the list are refused (DNS rebinding). Lower-case
   * `host[:port]`. `OIDE_WEB_ALLOWED_HOSTS`, or the loopback names when the server listens on loopback.
   */
  allowedHosts: string[] | null;
  /** `out/renderer`: the built React app. */
  rendererDir: string;
  /** `out/artifact-runtime/react-runtime.js` (React design previews). */
  runtimeFile: string;
  /** `out/server/host-process.js` (extension host code). */
  hostEntry: string;
  /** `out/server/watch-worker.js` (the file watcher process, main/watcher). */
  watcherEntry: string;
  /** `out/server/pdf-worker.js` (the PDF reader process, main/pdf). */
  pdfEntry: string;
  /** `out/server/stt-worker.js` and `tts-worker.js` (the speech and voice helpers, main/voice). */
  sttEntry: string;
  ttsEntry: string;
  extensionsDir: string;
  languageServerDirs: string[];
  bundledIndexPath: string;
  cliPath?: string;
  /** `OIDE_AGY_PATH` and `OIDE_CODEX_PATH`: the other CLIs' paths, as on the desktop (tests); they win over Settings. */
  agyPath?: string;
  codexPath?: string;
  logLevel?: string;
  /**
   * E2E only (`OIDE_E2E_STT`, `Platform.scriptedStt`): a scripted transcript instead of the speech model. Read only by a
   * server that runs from the source checkout on loopback, never by the Docker image.
   */
  scriptedStt?: string;
  /** E2E only (`OIDE_E2E_SETUP`, `Platform.openSetup`), read as `scriptedStt` is: the step of first-run setup every tab starts on. */
  openSetup?: SetupStep;
  /** E2E only (`OIDE_E2E_SETUP=left`, `Platform.setupLeft`), read as `scriptedStt` is: the profile starts with setup left and its tab hidden. */
  setupLeft?: boolean;
  /** E2E only (`OIDE_E2E_CPU_LOAD`, 0..1), read as `scriptedStt` is: the CPU load the checks' capacity check sees, as on the desktop. */
  cpuLoad?: number;
  /**
   * The headless Chromium that renders a design's Export › PNG / PDF (design-render.ts) and opens a research's web pages
   * (web-capture.ts): `OIDE_WEB_CHROMIUM`
   * (an absolute path, or `off`), else the first usual install path that exists. None: Export stays hidden.
   */
  chromiumPath?: string;
  /** `OIDE_WEB_CHROMIUM_SANDBOX=off`: run it with `--no-sandbox` (containers without user namespaces); it then opens no web page. */
  chromiumNoSandbox: boolean;
}

/** The folder holding `pnpm-workspace.yaml` above `start` (dev, the e2e), or null (the Docker image). */
function checkoutRoot(start: string): string | null {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

export function readWebConfig(env: NodeJS.ProcessEnv, serverDir: string): WebConfig {
  const checkout = checkoutRoot(serverDir);
  // The Docker image's /app is four levels up.
  const root = env.OIDE_WEB_APP_ROOT ? resolve(env.OIDE_WEB_APP_ROOT) : (checkout ?? resolve(serverDir, '..', '..', '..', '..'));
  const out = resolve(serverDir, '..');
  const port = Number(env.OIDE_WEB_PORT ?? 8317);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`OIDE_WEB_PORT must be a port number, not ${env.OIDE_WEB_PORT}`);
  const userDataDir = resolve(env.OIDE_USER_DATA || join(homedir(), '.oide-web'));
  const browseRoot = resolve(env.OIDE_WEB_BROWSE_ROOT || parse(homedir()).root);
  const startRaw = env.OIDE_WEB_START_PATH || homedir();
  const start = isAbsolute(startRaw) ? resolve(startRaw) : browseRoot;
  // Pickers must open inside the browse root.
  const startPath = isInside(browseRoot, start) ? start : browseRoot;
  const hosts = (env.OIDE_WEB_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const host = env.OIDE_WEB_HOST || '127.0.0.1';
  // On loopback, only loopback names by default: a page that reaches the port through DNS rebinding is refused.
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const allowedHosts = hosts.length ? hosts : loopback ? [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`] : null;
  const cpuLoad = checkout && loopback && env.OIDE_E2E_CPU_LOAD ? Number(env.OIDE_E2E_CPU_LOAD) : NaN;
  const openSetup = checkout && loopback ? SetupStep.safeParse(env.OIDE_E2E_SETUP).data : undefined;
  const chromiumPath = findChromium(env.OIDE_WEB_CHROMIUM, process.platform);
  const lsp = env.OIDE_WEB_LANGUAGE_SERVERS ? env.OIDE_WEB_LANGUAGE_SERVERS.split(delimiter).filter(Boolean) : [join(root, 'node_modules')];
  return {
    host,
    port,
    userDataDir,
    browseRoot,
    startPath,
    allowedHosts,
    rendererDir: join(out, 'renderer'),
    runtimeFile: join(out, 'artifact-runtime', 'react-runtime.js'),
    hostEntry: join(serverDir, 'host-process.js'),
    watcherEntry: join(serverDir, 'watch-worker.js'),
    pdfEntry: join(serverDir, 'pdf-worker.js'),
    sttEntry: join(serverDir, 'stt-worker.js'),
    ttsEntry: join(serverDir, 'tts-worker.js'),
    extensionsDir: join(root, 'extensions'),
    languageServerDirs: lsp,
    bundledIndexPath: join(root, 'tools', 'marketplace-index', 'bundled', 'index.json'),
    ...(env.OIDE_CLAUDE_PATH ? { cliPath: env.OIDE_CLAUDE_PATH } : {}),
    ...(env.OIDE_AGY_PATH ? { agyPath: env.OIDE_AGY_PATH } : {}),
    ...(env.OIDE_CODEX_PATH ? { codexPath: env.OIDE_CODEX_PATH } : {}),
    ...(checkout && loopback && env.OIDE_E2E_STT ? { scriptedStt: env.OIDE_E2E_STT } : {}),
    ...(openSetup ? { openSetup } : {}),
    ...(checkout && loopback && env.OIDE_E2E_SETUP === 'left' ? { setupLeft: true } : {}),
    ...(cpuLoad >= 0 && cpuLoad <= 1 ? { cpuLoad } : {}),
    ...(env.OIDE_LOG_LEVEL ? { logLevel: env.OIDE_LOG_LEVEL } : {}),
    ...(chromiumPath ? { chromiumPath } : {}),
    chromiumNoSandbox: (env.OIDE_WEB_CHROMIUM_SANDBOX ?? '').trim().toLowerCase() === 'off',
  };
}
