import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmitter } from '../main/ipc/emit.js';
import { IpcRouter } from '../main/ipc/router.js';
import { windowFor } from '../main/services/orchestrator-window.js';
import { createWebServer, type WebServer } from './http.js';

/**
 * Which browser tab gets the words a stop gave back (`returned`, wiki orchestrator.md): the real web server, with
 * `windowFor` wired as core.ts does; each tab is an event stream.
 */

const TOKEN = 'test-token-0123456789';
const A = 'tab-aaaaaaaa';
const B = 'tab-bbbbbbbb';
const silent = { debug() {}, warn() {}, error() {}, info() {} };

let web: WebServer;
let base: string;

beforeEach(async () => {
  web = createWebServer({
    router: new IpcRouter(),
    rendererDir: 'none',
    runtimeFile: 'none',
    artifacts: () => {
      throw new Error('not used');
    },
    extensionUi: () => undefined,
    openDialogs: () => [],
    platform: 'linux',
    allowedHosts: null,
    log: silent,
    token: TOKEN,
  });
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  web.closeClients();
  web.server.closeAllConnections();
  await new Promise<void>((ok) => web.server.close(() => ok()));
});

async function openTab(id: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/_oide/events?token=${TOKEN}&tab=${id}`, { signal: ac.signal });
  const got: string[][] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of res.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      const parts = text.split('\n\n');
      text = parts.pop()!;
      for (const p of parts) if (p.startsWith('data: ')) got.push((JSON.parse(p.slice(6)) as { payload: { texts: string[] } }).payload.texts);
    }
  })().catch(() => undefined);
  return {
    got,
    use: () => fetch(`${base}/_oide/tab`, { method: 'POST', headers: { 'x-oide-token': TOKEN, 'x-oide-tab': id } }),
    close: async () => {
      const open = web.clientCount();
      ac.abort();
      await expect.poll(() => web.clientCount()).toBe(open - 1);
    },
  };
}

const giveBack = (tab: string | undefined, text: string) =>
  windowFor({ activeTab: (prefer) => web.activeTab(prefer), getWindow: () => null }, { tab })?.emit('orchestrator.event', { kind: 'returned', texts: [text] }) ?? false;

describe('words a stop gave back, with two browser tabs', () => {
  it('go to the tab they came from, whichever is used now; one that closed: to the tab used last', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await b.use();
    expect(giveBack(A, 'from A')).toBe(true);
    await expect.poll(() => a.got).toEqual([['from A']]);
    expect(b.got).toEqual([]);
    await a.close();
    expect(giveBack(A, 'from A, closed')).toBe(true);
    await expect.poll(() => b.got).toEqual([['from A, closed']]);
    await b.close();
    expect(giveBack(A, 'nobody is here')).toBe(false);
  });
});

describe('words a stop gave back, on the desktop', () => {
  it('go to the window they were typed in; spoken ones, or from a closed window, to the one used last', () => {
    const windows = new Map([1, 2].map((id) => [id, { id: undefined, emit: createEmitter(() => []), onGone: () => () => undefined }]));
    const ctx = {
      windowOf: (id: number) => windows.get(id) ?? null,
      getWindow: () => ({ isDestroyed: () => false, webContents: { id: 2 } }) as never,
    };
    expect(windowFor(ctx, { sender: 1 })).toBe(windows.get(1));
    expect(windowFor(ctx, { sender: 9 })).toBe(windows.get(2));
    expect(windowFor(ctx, {})).toBe(windows.get(2));
    expect(windowFor({ ...ctx, getWindow: () => null }, {})).toBeNull();
  });
});
