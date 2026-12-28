import { Commands, Events, type CommandOutput, type IpcResult, type OideBridge } from '@oide/protocol';
import { connectionLost, isQueuedVoiceCommand, VoiceQueue, WebCallError } from './voiceQueue';

/**
 * `window.oide` in web mode (ADR 0025): the same OideBridge as preload, over HTTP to the oIDE web
 * server (apps/desktop/src/server). `invoke` is a POST to /_oide/invoke, events arrive on one
 * EventSource (/_oide/events). The session token comes from the page the server rendered
 * (`<meta name="oide-web">`); another site cannot read it, so it cannot call the server.
 *
 * Each page load has a random tab id, sent with the event stream, each command and (POST /_oide/tab) when the tab gets
 * focus or the person's input: the server sends events meant for one window to the tab used last.
 *
 * What the browser does itself: `shell.openExternal` and the server's `web.openUrl` open a new tab;
 * `app.newWindow` opens this page again. Connection trouble is reported (`onState`), never answered
 * with an automatic reload. Open dialogs are kept for a listener that subscribes late.
 *
 * A voice session's commands go out one after another (`voiceQueue.ts`): separate requests can arrive out of order.
 */

export interface WebMarker {
  token: string;
  platform: string;
  /** The server renders a design's Export › PNG / PDF (it has a headless Chromium; `data-export`). */
  designExport: boolean;
}

/** The marker the web server puts in index.html, or null (desktop, the dev mock). */
export function readWebMarker(doc: Document = document): WebMarker | null {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="oide-web"]');
  const token = meta?.content;
  if (!meta || !token) return null;
  return { token, platform: meta.dataset.platform || 'linux', designExport: meta.dataset.export === '1' };
}

/** While the stream is closed for good (server restarted: old token, or proxy error), poll this often for the server. */
const HEALTH_POLL_MS = 2_000;
/** Dialogs main is waiting on: kept until closed, and given to a listener that subscribes late. */
const STICKY_EVENT = 'web.dialog';

/** While the person keeps using this tab, tell the server at most this often. */
const TAB_USED_MS = 5_000;

/** A random id for this page load. `crypto.randomUUID` needs HTTPS or localhost; `getRandomValues` does not. */
function newTabId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** How long `voice.open` waits for a page that has just loaded to connect its event stream. */
const CONNECT_MS = 10_000;
/** How long `voice.open` waits for the server to hear that this tab got focus. */
const USE_REPORT_MS = 2_000;

type Listener = (payload: unknown) => void;

/** Open an http(s) URL in a new tab, never with a handle back to this page. */
function openTab(url: string): void {
  try {
    const u = new URL(url, location.href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
    window.open(u.href, '_blank', 'noopener,noreferrer');
  } catch {
    /* not a URL */
  }
}

/**
 * The event stream as the user should hear about it: `live`; `interrupted` (retrying); `resumed` (back,
 * but events may have been missed: reload to be sure); `offline` (closed, waiting for the server);
 * `restarted` (the server is back with a new session: reload); `unavailable` (the server answers but
 * the stream never connected: a proxy in front may block it).
 */
export type WebConnectionState = 'connecting' | 'live' | 'interrupted' | 'resumed' | 'offline' | 'restarted' | 'unavailable';

/** They save a secret in the Vault once that kind was moved there. */
const SAVES_TO_VAULT: ReadonlySet<string> = new Set(['settings.saveCustomModel', 'custom.save', 'custom.setHeaderToken', 'custom.authorize', 'custom.importSelected']);

export function createWebBridge(marker: WebMarker, opts: { fetch?: typeof fetch; EventSource?: typeof EventSource; onState?: (state: WebConnectionState) => void } = {}): OideBridge {
  const doFetch = opts.fetch ?? window.fetch.bind(window);
  const ES = opts.EventSource ?? window.EventSource;
  const listeners = new Map<string, Set<Listener>>();
  // The server re-sends open dialogs when a tab connects, which can be before React subscribes.
  const openDialogs = new Map<string, unknown>();

  const dispatch = (event: string, payload: unknown) => {
    if (event === 'web.openUrl') {
      const url = (payload as { url?: unknown })?.url;
      if (typeof url === 'string') openTab(url);
    }
    const id = (payload as { id?: unknown })?.id;
    if (event === STICKY_EVENT && typeof id === 'string') openDialogs.set(id, payload);
    if (event === 'web.dialogClosed' && typeof id === 'string') openDialogs.delete(id);
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[oide] listener for ${event} threw`, err);
      }
    }
  };

  // Recovery never reloads the page by itself (that would drop unsaved editor buffers, drafts and
  // prompts): the connection state goes to the banner (components/WebConnectionBanner.tsx), which
  // offers Reload. EventSource retries a dropped stream itself; when the stream comes back events may
  // have been missed (`resumed`). A stream the browser closed for good (the server restarted with a
  // new token, or a proxy answered an error) is not retried: poll the health check, then say a reload
  // is needed (`restarted`; a 401 means the proxy wants the password again, which a reload asks for).
  let state: WebConnectionState = 'connecting';
  /** Calls that wait for the first connection. */
  const connecting = new Set<() => void>();
  const setState = (next: WebConnectionState) => {
    if (next === state) return;
    state = next;
    for (const go of [...connecting]) go();
    opts.onState?.(next);
  };
  let connected = false;
  let polling = false;
  const pollUntilBack = () => {
    if (polling) return;
    polling = true;
    const tick = () => {
      doFetch('/_oide/health', { cache: 'no-store', credentials: 'same-origin' }).then(
        (r) => (r.ok || r.status === 401 ? setState(connected ? 'restarted' : 'unavailable') : setTimeout(tick, HEALTH_POLL_MS)),
        () => setTimeout(tick, HEALTH_POLL_MS),
      );
    };
    setTimeout(tick, HEALTH_POLL_MS);
  };
  const tabId = newTabId();
  const source = new ES(`/_oide/events?token=${encodeURIComponent(marker.token)}&tab=${tabId}`);

  let reportedAt = -Infinity;
  let report: Promise<unknown> = Promise.resolve();
  const reportUse = () => {
    reportedAt = performance.now();
    // Only a hint: a lost report is made good by the next one.
    report = doFetch('/_oide/tab', { method: 'POST', headers: { 'x-oide-token': marker.token, 'x-oide-tab': tabId }, credentials: 'same-origin', cache: 'no-store' }).catch(() => undefined);
  };
  const onInput = () => {
    if (performance.now() - reportedAt >= TAB_USED_MS) reportUse();
  };
  // Getting focus is always told: another tab may have been used since this one's last report.
  window.addEventListener('focus', reportUse);
  for (const type of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(type, onInput, { capture: true, passive: true });

  source.addEventListener('hello', (e) => {
    // Dialogs that were answered (in another tab) or timed out while this tab was away are closed
    // here; the server re-sends the ones still open right after this hello.
    let open: unknown;
    try {
      open = (JSON.parse((e as MessageEvent<string>).data) as { dialogs?: unknown }).dialogs;
    } catch {
      /* no list: keep what we have */
    }
    if (Array.isArray(open)) {
      for (const id of [...openDialogs.keys()]) if (!open.includes(id)) dispatch('web.dialogClosed', { id });
    }
    setState(connected && state !== 'live' ? 'resumed' : 'live');
    connected = true;
    // A page that opened with focus gets no focus event.
    if (document.hasFocus()) reportUse();
  });
  source.addEventListener('message', (e) => {
    let message: unknown;
    try {
      message = JSON.parse((e as MessageEvent<string>).data);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    const { event, payload } = message as { event?: unknown; payload?: unknown };
    if (typeof event === 'string') dispatch(event, payload);
  });
  source.addEventListener('error', () => {
    if (source.readyState === 2 /* CLOSED */) {
      setState('offline');
      pollUntilBack();
    } else if (connected) setState('interrupted');
  });

  /** That the Vault's passphrase was given in this tab. Only here, in memory: a reload or another tab asks again. */
  let vaultProof: string | undefined;

  /** Saving a model's key or an MCP server's token may put it in the Vault, which only the person does. */
  const takesProof = (command: string): boolean => command.startsWith('vault.') || SAVES_TO_VAULT.has(command);

  const call = async (command: string, input: unknown, signal?: AbortSignal): Promise<unknown> => {
    let res: Response;
    try {
      res = await doFetch('/_oide/invoke', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-oide-token': marker.token,
          'x-oide-tab': tabId,
          ...(vaultProof && takesProof(command) ? { 'x-oide-vault-proof': vaultProof } : {}),
        },
        body: JSON.stringify({ command, input }),
        credentials: 'same-origin',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
    } catch {
      throw new WebCallError('[unavailable] The oIDE server cannot be reached', false);
    }
    let result: IpcResult<unknown> | null = null;
    try {
      result = (await res.json()) as IpcResult<unknown>;
    } catch {
      /* not JSON (a proxy error page) */
    }
    if (result && result.ok) {
      if (command === 'vault.confirmTab') vaultProof = (result.value as CommandOutput<'vault.confirmTab'>).proof;
      return result.value;
    }
    if (result && !result.ok) throw new WebCallError(`[${result.error.code ?? 'internal'}] ${result.error.message}`, true);
    throw new WebCallError(res.status === 401 || res.status === 403 ? '[forbidden] Sign in to this oIDE server again (reload the page)' : `[unavailable] The oIDE server answered ${res.status}`, false, res.status);
  };

  const voice = new VoiceQueue(call);
  /**
   * Before `voice.open`. A voice session lives as long as this tab's event stream, so the stream must be up; and the
   * server lets the wake word listen in the tab used last, so it must have heard that this one got focus.
   */
  const readyForVoice = async () => {
    if (state === 'connecting')
      await new Promise<void>((resolve) => {
        const go = () => {
          clearTimeout(timer);
          connecting.delete(go);
          resolve();
        };
        const timer = setTimeout(go, CONNECT_MS);
        connecting.add(go);
      });
    if (state !== 'live' && state !== 'resumed') throw connectionLost('There is no connection to the oIDE server. Try again when it is back.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([report, new Promise((r) => (timer = setTimeout(r, USE_REPORT_MS)))]);
    clearTimeout(timer);
  };

  return {
    async invoke(command, input) {
      if (!Object.prototype.hasOwnProperty.call(Commands, command)) {
        throw new Error(`[not_implemented] Unknown command: ${String(command)}`);
      }
      if (command === 'app.newWindow') {
        openTab(location.href.split('#')[0] ?? location.href);
        return { ok: true } as never;
      }
      if (isQueuedVoiceCommand(command)) return (await voice.send(command, input as { sessionId: string })) as never;
      if (command === 'voice.open') await readyForVoice();
      const value = await call(command, input);
      if (command === 'shell.openExternal') openTab((input as { url: string }).url);
      if (command === 'shell.openLink' && (value as { opened?: boolean } | undefined)?.opened) openTab((input as { url: string }).url);
      return value as never;
    },
    on(event, listener) {
      if (!Object.prototype.hasOwnProperty.call(Events, event)) {
        throw new Error(`Unknown event: ${String(event)}`);
      }
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      const fn = listener as Listener;
      set.add(fn);
      if (event === STICKY_EVENT) for (const d of [...openDialogs.values()]) fn(d);
      return () => {
        set.delete(fn);
      };
    },
    platform: marker.platform,
  };
}

let active = false;
let designExport = false;
let connection: WebConnectionState = 'connecting';
const connectionListeners = new Set<(s: WebConnectionState) => void>();

/** The web bridge's connection state, for the banner. */
export function webConnectionState(): WebConnectionState {
  return connection;
}

export function onWebConnectionChange(fn: (s: WebConnectionState) => void): () => void {
  connectionListeners.add(fn);
  return () => connectionListeners.delete(fn);
}

/** Runs `fn` each time a dropped event stream is back, before its next event: events sent meanwhile were missed. Never on the desktop. */
export function onWebResumed(fn: () => void): () => void {
  return onWebConnectionChange((s) => {
    if (s === 'resumed') fn();
  });
}

/** True once `installWebBridge` put the web bridge on `window.oide` (App then renders WebDialogs). */
export function isWebMode(): boolean {
  return active;
}

/** Web mode with a server that renders a design's Export › PNG / PDF as a download. */
export function webDesignExport(): boolean {
  return active && designExport;
}

/** main.tsx: in a page served by the oIDE web server (no preload), install the web bridge. */
export function installWebBridge(): boolean {
  if (typeof window === 'undefined' || window.oide) return false;
  const marker = readWebMarker();
  if (!marker) return false;
  window.oide = createWebBridge(marker, {
    onState: (s) => {
      connection = s;
      for (const fn of [...connectionListeners]) fn(s);
    },
  });
  active = true;
  designExport = marker.designExport;
  return true;
}
