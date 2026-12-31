import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { ArtifactHost } from '@oide/protocol';

/**
 * The web server's headless Chromium (ADR 0025 amendment 2026-12-08): the renderer web mode lacks for
 * a design's Export › PNG / PDF (design-render.ts) and a research's `web_capture` (web-capture.ts). Chromium is the operator's own install (the Docker
 * image adds Debian's `chromium`); oIDE bundles none. Each render launches a fresh one:
 *
 * - Driven over `--remote-debugging-pipe` (fds 3 and 4), never a debugging port another local process
 *   could connect to. A small client below speaks the DevTools protocol (JSON messages ending in NUL).
 * - A new temporary profile, deleted afterwards; no extensions, sync, background networking or
 *   component updates; downloads and permission prompts denied.
 * - No network: every connection goes to a proxy that does not exist (`http://127.0.0.1:9`), loopback
 *   included (`<-loopback>`), so a page cannot reach the server's own ports or its network; only the
 *   web hosts the user allowed the artifact (ADR 0032) bypass it. WebRTC may only use the proxy.
 *   A web capture names the research proxy instead (`proxyPort`), and then nothing bypasses it.
 *   The artifact's own files never touch the network: design-render.ts answers them in-process.
 * - Its environment comes from an allow-list (no tokens or keys from the server's env).
 */

/**
 * The flags of a render's Chromium. `hosts`: the artifact's allowed web hosts (exact names), which bypass the dead
 * proxy. `proxyPort`: the research proxy on 127.0.0.1 instead; no host bypasses it, and Chromium resolves no name itself.
 */
export function chromiumArgs(o: { profileDir: string; hosts: readonly string[]; noSandbox: boolean; proxyPort?: number }): string[] {
  const hosts = o.proxyPort === undefined ? o.hosts : [];
  const bypass = ['<-loopback>', ...[...new Set(hosts)].filter((h) => ArtifactHost.safeParse(h).success).sort()].join(';');
  return [
    '--headless',
    '--remote-debugging-pipe',
    `--user-data-dir=${o.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-client-side-phishing-detection',
    '--disable-breakpad',
    '--no-pings',
    '--metrics-recording-only',
    '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,InterestFeedContentSuggestions',
    '--deny-permission-prompts',
    '--mute-audio',
    '--hide-scrollbars',
    // Docker gives /dev/shm 64 MB: a large page would crash the renderer there.
    '--disable-dev-shm-usage',
    `--proxy-server=http://127.0.0.1:${o.proxyPort ?? 9}`,
    `--proxy-bypass-list=${bypass}`,
    ...(o.proxyPort === undefined ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1']),
    // Chrome 159 ignores the name with `force-` (WebRTC then sends UDP past the proxy); older ones may know only that one.
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...(o.noSandbox ? ['--no-sandbox'] : []),
    'about:blank',
  ];
}

/** What a render's Chromium inherits from the server's environment: nothing secret, nothing that changes what it loads. */
const ENV_ALLOW = ['HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_DIRS', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'LOCALAPPDATA', 'PROGRAMFILES', 'ProgramFiles'];

export function chromiumEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of ENV_ALLOW) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

/** Where a Chromium usually is, per platform (absolute paths only: no PATH lookup, SEC-01). */
const KNOWN: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/snap/bin/chromium'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'],
};

/**
 * `OIDE_WEB_CHROMIUM`: `off` (no renderer), an absolute path (it must exist), or unset: the first of
 * the usual install paths that exists, else none (Export stays hidden, as before).
 */
export function findChromium(value: string | undefined, platform: NodeJS.Platform, exists: (p: string) => boolean = existsSync): string | undefined {
  const v = value?.trim();
  if (v && v.toLowerCase() === 'off') return undefined;
  if (v) {
    if (!isAbsolute(v)) throw new Error(`OIDE_WEB_CHROMIUM must be an absolute path or "off", not ${v}`);
    if (!exists(v)) throw new Error(`OIDE_WEB_CHROMIUM: no file at ${v}`);
    return v;
  }
  return (KNOWN[platform] ?? []).find((p) => exists(p));
}

/* ------------------------------------------------------------------ DevTools protocol over a pipe */

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export class CdpError extends Error {}

/** A DevTools protocol connection: commands with answers, and every event to `onEvent`. */
export class CdpPipe {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buffer = '';
  private closedWith: Error | null = null;
  onEvent: (e: CdpEvent) => void = () => {};

  constructor(
    private readonly out: Writable,
    input: Readable,
  ) {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => this.receive(chunk));
    input.on('close', () => this.close(new CdpError('Chromium closed the connection.')));
    input.on('error', (err) => this.close(err));
    out.on('error', (err) => this.close(err));
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** Every command still waiting fails with `err`; later ones fail at once. */
  close(err: Error): void {
    if (this.closedWith) return;
    this.closedWith = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf('\0')) >= 0) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      let msg: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      try {
        msg = JSON.parse(raw) as typeof msg;
      } catch {
        continue; // never thrown: a line we cannot read is ignored
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new CdpError(msg.error.message ?? 'DevTools protocol error'));
        else p.resolve(msg.result ?? {});
      } else if (typeof msg.method === 'string') {
        try {
          this.onEvent({ method: msg.method, params: msg.params ?? {}, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) });
        } catch {
          /* a listener's mistake never ends the connection */
        }
      }
    }
  }
}

export interface RunningChromium {
  cdp: CdpPipe;
  /** The browser process; none when it did not start. */
  pid?: number;
  /** Resolves when the process has exited (crash or close). */
  exited: Promise<void>;
  /** Close it (Browser.close, then kill) and delete its profile. Safe to call twice. */
  dispose(): Promise<void>;
}

/** How long Chromium gets to close by itself before it is killed. */
const CLOSE_GRACE_MS = 2_000;

/** Launch a fresh headless Chromium for one render (see the top of this file). */
export async function launchChromium(o: { path: string; hosts: readonly string[]; noSandbox: boolean; proxyPort?: number; env?: NodeJS.ProcessEnv; onStderr?: (chunk: string) => void }): Promise<RunningChromium> {
  const profileDir = await mkdtemp(join(tmpdir(), 'oide-render-'));
  let child: ChildProcess;
  try {
    child = spawn(o.path, chromiumArgs({ profileDir, hosts: o.hosts, noSandbox: o.noSandbox, ...(o.proxyPort === undefined ? {} : { proxyPort: o.proxyPort }) }), {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      // Without a user session (Docker) the audio library makes a folder in the temp folder and leaves it: keep it in the profile.
      env: { ...chromiumEnv(o.env ?? process.env), PULSE_RUNTIME_PATH: join(profileDir, 'pulse') },
      windowsHide: true,
      shell: false,
    });
  } catch (err) {
    await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (c: string) => o.onStderr?.(c));
  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  child.once('error', (err) => cdp.close(new CdpError(`Chromium did not start: ${err.message}`)));
  void exited.then(() => cdp.close(new CdpError('Chromium exited.')));

  let disposed: Promise<void> | null = null;
  const dispose = () =>
    (disposed ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) {
        void cdp.send('Browser.close').catch(() => undefined);
        const timer = setTimeout(() => child.kill('SIGKILL'), CLOSE_GRACE_MS);
        await exited;
        clearTimeout(timer);
      }
      cdp.close(new CdpError('Chromium was closed.'));
      // Chromium may hold files a moment after it exits (Windows): retry the delete.
      await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    })());
  return { cdp, ...(child.pid === undefined ? {} : { pid: child.pid }), exited, dispose };
}
