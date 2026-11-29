import { Commands, Events, type IpcResult, type OideBridge } from '@oide/protocol';

/**
 * `window.oide` in web mode (ADR 0024): the same OideBridge as preload, over HTTP to the oIDE web
 * server (apps/desktop/src/server). `invoke` is a POST to /_oide/invoke, events arrive on one
 * EventSource (/_oide/events). The session token comes from the page the server rendered
 * (`<meta name="oide-web">`); another site cannot read it, so it cannot call the server.
 *
 * What the browser does itself: `shell.openExternal` and the server's `web.openUrl` open a new tab;
 * `app.newWindow` opens this page again. When the event stream comes back after an interruption, or
 * the server is back after a restart, the page reloads so the stores rehydrate (as the desktop window
 * does after a renderer crash). Open dialogs are kept for a listener that subscribes late.
 */

export interface WebMarker {
  token: string;
  platform: string;
}

/** The marker the web server puts in index.html, or null (desktop, the dev mock). */
export function readWebMarker(doc: Document = document): WebMarker | null {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="oide-web"]');
  const token = meta?.content;
  if (!meta || !token) return null;
  return { token, platform: meta.dataset.platform || 'linux' };
}

/** While the stream is closed for good (server restarted: old token, or proxy error), poll this often for the server. */
const HEALTH_POLL_MS = 2_000;
/** Dialogs main is waiting on: kept until closed, and given to a listener that subscribes late. */
const STICKY_EVENT = 'web.dialog';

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

export function createWebBridge(marker: WebMarker, opts: { fetch?: typeof fetch; EventSource?: typeof EventSource; reload?: () => void } = {}): OideBridge {
  const doFetch = opts.fetch ?? window.fetch.bind(window);
  const ES = opts.EventSource ?? window.EventSource;
  const reload = opts.reload ?? (() => location.reload());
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

  // Recovery: a stream that comes back after any error may have missed events, so the page reloads
  // and the stores rehydrate. A stream the browser closed for good (the server restarted with a new
  // token, or the proxy answered an error) is not retried by EventSource: poll until the server
  // answers again, then reload.
  let connected = false;
  let interrupted = false;
  let polling = false;
  const pollUntilBack = () => {
    if (polling) return;
    polling = true;
    const tick = () => {
      doFetch('/_oide/health', { cache: 'no-store', credentials: 'same-origin' }).then(
        (r) => (r.ok ? reload() : setTimeout(tick, HEALTH_POLL_MS)),
        () => setTimeout(tick, HEALTH_POLL_MS),
      );
    };
    setTimeout(tick, HEALTH_POLL_MS);
  };
  const source = new ES(`/_oide/events?token=${encodeURIComponent(marker.token)}`);
  source.addEventListener('hello', () => {
    if (connected && interrupted) {
      reload();
      return;
    }
    connected = true;
    interrupted = false;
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
    interrupted = true;
    if (source.readyState === 2 /* CLOSED */) pollUntilBack();
  });

  const call = async (command: string, input: unknown): Promise<unknown> => {
    let res: Response;
    try {
      res = await doFetch('/_oide/invoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-oide-token': marker.token },
        body: JSON.stringify({ command, input }),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new Error('[unavailable] The oIDE server cannot be reached');
    }
    let result: IpcResult<unknown> | null = null;
    try {
      result = (await res.json()) as IpcResult<unknown>;
    } catch {
      /* not JSON (a proxy error page) */
    }
    if (result && result.ok) return result.value;
    if (result && !result.ok) throw new Error(`[${result.error.code ?? 'internal'}] ${result.error.message}`);
    throw new Error(res.status === 401 || res.status === 403 ? '[forbidden] Sign in to this oIDE server again (reload the page)' : `[unavailable] The oIDE server answered ${res.status}`);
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
      const value = await call(command, input);
      if (command === 'shell.openExternal') openTab((input as { url: string }).url);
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

/** True once `installWebBridge` put the web bridge on `window.oide` (App then renders WebDialogs). */
export function isWebMode(): boolean {
  return active;
}

/** main.tsx: in a page served by the oIDE web server (no preload), install the web bridge. */
export function installWebBridge(): boolean {
  if (typeof window === 'undefined' || window.oide) return false;
  const marker = readWebMarker();
  if (!marker) return false;
  window.oide = createWebBridge(marker);
  active = true;
  return true;
}
