import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { TIP_IDS } from '@oide/protocol';
import { findChromium } from '../src/server/chromium';
import { FAKE_CLAUDE } from './app';

const appDir = resolve(import.meta.dirname, '..');
const serverEntry = join(appDir, 'out/server/index.js');

/** A cold start on a busy machine: the store, the extensions and the language servers load before it listens. */
const START_MS = 60_000;
/** The server gives its own shutdown 12 s (server/index.ts); past this it is killed, and `stop` says so. */
const STOP_MS = 20_000;
/** How much of the server's output a failed start quotes. */
const OUTPUT_TAIL = 4_000;

/** An iPhone 14's window, in Chromium: `(pointer: coarse)`, touch events and the page's own viewport tag. */
export const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

export interface LaunchedWebApp {
  /** The tab. `restart` replaces it, so read it from here each time. */
  page: Page;
  url: string;
  /** The server's own process, to find its children by. `restart` starts another one. */
  serverPid: number;
  userData: string;
  /** Every console error and uncaught exception of every page so far, across restarts. */
  consoleErrors: string[];
  /** A second tab in the same window, on this address (default: `url`). The caller closes it. */
  openTab(url?: string): Promise<Page>;
  /** Closes the tab, stops the server, starts it again on the same profile (another port) and opens a new tab. */
  /** `keepTab`: the page stays open and the server gets the same address, as after a reboot; the page is then one the server no longer knows. */
  restart(o?: { keepTab?: boolean }): Promise<void>;
  /** Closes the browser, stops the server and deletes the profile. */
  close(): Promise<void>;
}

/**
 * The web counterpart of `launchApp` (app.ts): the built web server (out/server/index.js, `pnpm run build:web`) on a
 * free loopback port with a throwaway profile and the fake Claude CLI, its page open in a headless Chromium. The
 * browser is the machine's own Chrome, Chromium or Edge (`findChromium`; `OIDE_WEB_CHROMIUM` picks another): Playwright
 * downloads none. `extraEnv` adds or replaces variables of the server, `browserArgs` adds switches of the browser, and
 * `hosts` are more names the server answers to, on its own port (the browser finds them with `--host-resolver-rules`).
 * `phone` opens the page as a phone does: 390 × 844, a finger as the pointer, the mobile viewport (helpers in phone.ts).
 * `deviceScaleFactor: 1` with it draws frames of another origin (a design, the browser preview) at their real size (wiki phone.md).
 * `OIDE_E2E_SETUP: ''` in `extraEnv` is a first start, which opens setup; it starts as left otherwise, without its tab.
 * `OIDE_E2E_HEADED=1` shows the browser.
 */
export async function launchWebApp(
  extraEnv: Record<string, string> = {},
  { browserArgs = [], hosts = [], phone = false, deviceScaleFactor }: { browserArgs?: string[]; hosts?: string[]; phone?: boolean; deviceScaleFactor?: number } = {},
): Promise<LaunchedWebApp> {
  if (!existsSync(serverEntry)) throw new Error(`No web server at ${serverEntry}. Run \`pnpm run build:web\` in apps/desktop first.`);
  const executablePath = findChromium(process.env.OIDE_WEB_CHROMIUM, process.platform);
  if (!executablePath) throw new Error('No Chrome, Chromium or Edge on this machine. Install one, or set OIDE_WEB_CHROMIUM to its path.');

  const userData = mkdtempSync(join(tmpdir(), 'oide-e2e-web-'));
  const env = serverEnv(userData, extraEnv);
  const consoleErrors: string[] = [];
  let server: WebServer | undefined;
  let browser: Browser | undefined;

  const openPage = async (url: string, beside?: Page): Promise<Page> => {
    const context = beside?.context() ?? (await browser!.newContext(phone ? { ...PHONE, ...(deviceScaleFactor ? { deviceScaleFactor } : {}) } : { viewport: { width: 1440, height: 900 } }));
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`${msg.text()} (${msg.location().url})`);
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err)));
    // Connected to the event stream: the server asks its dialogs only of connected tabs.
    await Promise.all([page.waitForResponse((r) => r.url().includes('/_oide/events')), page.goto(url)]);
    return page;
  };
  const close = async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await server?.stop();
      } finally {
        await rm(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    }
  };

  try {
    server = await startServer(env, hosts);
    await markTipsSeen(server.url);
    browser = await chromium.launch({ executablePath, headless: process.env.OIDE_E2E_HEADED !== '1', args: browserArgs });
    const launched: LaunchedWebApp = {
      page: await openPage(server.url),
      url: server.url,
      serverPid: server.pid,
      userData,
      consoleErrors,
      openTab: (url) => openPage(url ?? launched.url, launched.page),
      restart: async ({ keepTab = false } = {}) => {
        // The tab first: one left open logs its lost event stream as an error.
        if (!keepTab) await launched.page.close();
        await server!.stop();
        server = await startServer(env, hosts, keepTab ? Number(new URL(launched.url).port) : undefined);
        launched.serverPid = server.pid;
        if (keepTab) return;
        launched.url = server.url;
        launched.page = await openPage(server.url);
      },
      close,
    };
    return launched;
  } catch (err) {
    await close().catch(() => undefined);
    throw err;
  }
}

/** `launchApp`'s safe environment, for the server: no real CLI, no network, nothing of the person's own web server. */
function serverEnv(userData: string, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('OIDE_WEB_')) env[k] = v;
  return {
    ...env,
    OIDE_USER_DATA: userData,
    OIDE_CLAUDE_PATH: FAKE_CLAUDE,
    // Never the agy (ADR 0030) or Codex CLI (ADR 0040) installed on this machine: paths that do not exist.
    OIDE_AGY_PATH: join(appDir, 'e2e', 'no-agy'),
    OIDE_CODEX_PATH: join(appDir, 'e2e', 'no-codex'),
    OIDE_TELEMETRY: '0',
    // As launchApp: a check run never waits on the load of the machine the tests run on.
    OIDE_E2E_CPU_LOAD: '0',
    // As launchApp: a fresh profile opens on Agents, not on setup.
    OIDE_E2E_SETUP: 'left',
    OIDE_NPM_REGISTRY: 'off',
    OIDE_WEB_HOST: '127.0.0.1',
    // The pickers never leave the profile, and no design export starts a second browser.
    OIDE_WEB_BROWSE_ROOT: userData,
    OIDE_WEB_START_PATH: userData,
    OIDE_WEB_CHROMIUM: 'off',
    ...extra,
  };
}

interface WebServer {
  url: string;
  pid: number;
  stop(): Promise<void>;
}

/** Starts the server on a free port (or `samePort`) and waits for its health check. */
async function startServer(env: Record<string, string>, hosts: string[], samePort?: number): Promise<WebServer> {
  const port = samePort ?? (await freePort());
  const allowed = hosts.length ? { OIDE_WEB_ALLOWED_HOSTS: ['127.0.0.1', ...hosts].map((h) => `${h}:${port}`).join(',') } : {};
  const child = spawn(process.execPath, [serverEntry], { cwd: appDir, env: { ...env, OIDE_WEB_PORT: String(port), ...allowed }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  const keep = (chunk: Buffer) => (output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL));
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const exited = new Promise<void>((done) => {
    child.once('exit', () => done());
    child.once('error', (err) => {
      keep(Buffer.from(String(err)));
      done();
    });
  });
  // The test runner itself ends (a crash, Ctrl+C): the server goes with it.
  const onRunnerExit = () => killTree(child);
  process.once('exit', onRunnerExit);
  const stop = async () => {
    try {
      await stopServer(child, exited);
    } finally {
      process.off('exit', onRunnerExit);
    }
  };

  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + START_MS;
  while (isRunning(child) && Date.now() < deadline) {
    const healthy = await fetch(`${url}_oide/health`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
    // Still running: the answer came from this server, not from another program that took the port first.
    if (healthy && isRunning(child)) return { url, pid: child.pid!, stop };
    await new Promise((r) => setTimeout(r, 100));
  }
  const why = isRunning(child) ? `did not answer within ${START_MS / 1000} s` : `ended (${child.exitCode ?? child.signalCode ?? 'not started'})`;
  await stop().catch(() => undefined);
  throw new Error(`The web server ${why}:\n${output}`);
}

const isRunning = (child: ChildProcess) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/**
 * SIGTERM, as Docker stops it: agents stop and sessions are saved. Windows has no SIGTERM for another process, so
 * there the server and all it started are ended at once, as in a crash.
 */
async function stopServer(child: ChildProcess, exited: Promise<void>): Promise<void> {
  if (!isRunning(child)) return;
  if (process.platform === 'win32') killTree(child);
  else child.kill('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const late = await Promise.race([exited.then(() => false), new Promise<true>((r) => (timer = setTimeout(() => r(true), STOP_MS)))]);
  clearTimeout(timer);
  if (!late) return;
  killTree(child);
  await exited;
  throw new Error(`The web server did not stop within ${STOP_MS / 1000} s and was killed.`);
}

function killTree(child: ChildProcess): void {
  if (!isRunning(child)) return;
  if (process.platform !== 'win32') {
    child.kill('SIGKILL');
    return;
  }
  try {
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } catch {
    child.kill(); // it ended meanwhile, or taskkill could not end one of its children
  }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done, fail) => probe.once('error', fail).listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

/** One-time teaching tips start as seen (`OIDE_E2E_TIPS=off` in app.ts, which only the desktop app reads), set before a tab opens. */
async function markTipsSeen(url: string): Promise<void> {
  const token = /<meta name="oide-web" content="([^"]+)"/.exec(await (await fetch(url)).text())?.[1];
  if (!token) throw new Error('The web server sent a page without its session token.');
  const res = await fetch(`${url}_oide/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oide-token': token },
    body: JSON.stringify({ command: 'settings.update', input: { patch: { ui: { tipsSeen: [...TIP_IDS] } } } }),
  });
  const result = (await res.json()) as { ok: boolean };
  if (!result.ok) throw new Error(`Could not mark the teaching tips as seen: ${JSON.stringify(result)}`);
}
