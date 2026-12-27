import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriveNotice, OrchestratorPresentation, UiOpenRequest } from '@oide/protocol';
import type { MainContext } from '../main/context.js';
import { registerOrchestratorHandlers } from '../main/handlers/orchestrator.js';
import { createEmitter } from '../main/ipc/emit.js';
import { IpcRouter } from '../main/ipc/router.js';
import { DriveWindow } from '../main/services/drive-window.js';
import type { Services } from '../main/services/index.js';
import { DRIVE_PAUSED_REFUSAL, DRIVEN_TAB_GONE_REASON, OrchestratorDriveService } from '../main/services/orchestrator-drive.js';
import { createWebServer, type WebServer } from './http.js';

/**
 * Drive mode with several browser tabs (wiki orchestrator.md › Drive or background): the real web server, drive service
 * and `orchestrator.drive` handler, wired as server/index.ts and core.ts do; each tab is an event stream.
 */

const TOKEN = 'test-token-0123456789';
const A = 'tab-aaaaaaaa';
const B = 'tab-bbbbbbbb';
const silent = { debug() {}, warn() {}, error() {}, info() {} };
const BOARD: UiOpenRequest = { to: 'artifact', artifactId: 'board-1' };
const WALL: UiOpenRequest = { to: 'screen', screen: 'wall' };

let web: WebServer;
let base: string;
let drive: OrchestratorDriveService;
let presentation: OrchestratorPresentation;
let notices: DriveNotice[];
let interrupted: number;
/** What happens while the drive rests on a screen. */
let resting: () => Promise<void> | void;

beforeEach(async () => {
  presentation = 'drive';
  notices = [];
  interrupted = 0;
  resting = () => {};
  const router = new IpcRouter();
  web = createWebServer({
    router,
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
  const driveWindow = new DriveWindow({
    emit: createEmitter(() => web.targets()),
    emitActive: createEmitter(() => [web.activeTarget()].filter((t) => t !== null)),
    activeTab: (prefer) => web.activeTab(prefer),
    getWindow: () => null,
    hasWindow: () => web.activeTarget() !== null,
  });
  drive = new OrchestratorDriveService({
    settings: () => ({ presentation, driveSpeed: 'fast' }),
    show: (r) => driveWindow.show(r),
    focus: () => driveWindow.focus(),
    emit: (e) => driveWindow.emit(e),
    hold: (onGone, asked) => driveWindow.hold(onGone, asked),
    release: () => driveWindow.release(),
    isDriven: (tab) => driveWindow.isDriven(tab),
    notify: (m) => void notices.push(m),
    interrupt: async () => void interrupted++,
    sleep: async () => resting(),
  });
  // As OrchestratorService does when no turn runs: the request starts at once.
  const orchestrator = {
    send: async (_text: string, _source: string, tab?: string) => {
      drive.newRequest();
      drive.requestStarted(tab);
    },
  };
  registerOrchestratorHandlers(router, { drive, orchestrator } as unknown as Services, {} as MainContext);
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  web.closeClients();
  web.server.closeAllConnections();
  await new Promise<void>((ok) => web.server.close(() => ok()));
});

/** A connected tab: what it was told (routes, drive states, highlights), its use, its person's input, and closing it. */
async function openTab(id: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/_oide/events?token=${TOKEN}&tab=${id}`, { signal: ac.signal });
  const got: string[] = [];
  let ended = false;
  void (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of res.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      const parts = text.split('\n\n');
      text = parts.pop()!;
      for (const p of parts) {
        if (!p.startsWith('data: ')) continue;
        const { event, payload } = JSON.parse(p.slice(6)) as { event: string; payload: { to?: string; kind?: string; state?: string } };
        got.push(event === 'ui.open' ? `open ${payload.to}` : payload.kind === 'drive' ? payload.state! : payload.kind!);
      }
    }
  })()
    .catch(() => undefined)
    .finally(() => (ended = true));
  const headers = { 'content-type': 'application/json', 'x-oide-token': TOKEN, 'x-oide-tab': id };
  return {
    got,
    ended: () => ended,
    use: () => fetch(`${base}/_oide/tab`, { method: 'POST', headers }),
    ask: () => fetch(`${base}/_oide/invoke`, { method: 'POST', headers, body: JSON.stringify({ command: 'orchestrator.send', input: { text: 'Open the board', source: 'text' } }) }),
    input: async (action: 'pause' | 'resume' | 'stop') => {
      const r = await fetch(`${base}/_oide/invoke`, { method: 'POST', headers, body: JSON.stringify({ command: 'orchestrator.drive', input: { action } }) });
      expect(await r.json()).toEqual({ ok: true, value: { ok: true } });
    },
    close: async () => {
      const open = web.clientCount();
      ac.abort();
      await expect.poll(() => web.clientCount()).toBe(open - 1);
    },
  };
}

/** One drive-mode command that opens `route` and then changes a card. */
async function command(route: UiOpenRequest) {
  const mode = drive.modeFor();
  const refused = await drive.before(mode, route);
  if (!refused) await drive.after(mode, { kind: 'card', cardId: 'c_1' });
  return refused;
}

describe('drive mode with two browser tabs', () => {
  it('only the tab used last routes, shows the banner and pulses, for the whole drive', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await b.use();
    await a.use();
    expect(await command(BOARD)).toBeUndefined();
    // Someone uses the other tab meanwhile: this drive stays where it is.
    await b.use();
    expect(await command(WALL)).toBeUndefined();
    drive.turnEnded();
    await expect.poll(() => a.got).toEqual(['driving', 'open artifact', 'highlight', 'open screen', 'highlight', 'off']);
    expect(b.got).toEqual([]);

    // The next request drives the tab it was asked in.
    await b.ask();
    await command(BOARD);
    await expect.poll(() => b.got).toEqual(['driving', 'open artifact', 'highlight']);
    expect(a.got).toHaveLength(6);
  });

  it('drives the tab the person asked in, also when the other one is used before the ask or while the model thinks', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await b.use();
    expect((await a.ask()).status).toBe(200);
    await b.use();
    await command(BOARD);
    await expect.poll(() => a.got).toEqual(['driving', 'open artifact', 'highlight']);
    expect(b.got).toEqual([]);
    // A later turn of the same request (a notice woke it) stays with that tab too.
    drive.turnEnded();
    await b.use();
    await command(WALL);
    await expect.poll(() => a.got.slice(3)).toEqual(['off', 'driving', 'open screen', 'highlight']);
    expect(b.got).toEqual([]);
  });

  it('a request with no tab (spoken), or whose tab closed before the drive, drives the tab used last', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.ask();
    await a.close();
    await command(BOARD);
    await expect.poll(() => b.got).toEqual(['driving', 'open artifact', 'highlight']);
    drive.turnEnded();
    drive.newRequest();
    drive.requestStarted(undefined);
    await command(WALL);
    await expect.poll(() => b.got.slice(3)).toEqual(['off', 'driving', 'open screen', 'highlight']);
  });

  it("another person's request that waits for the turn does not hand them the closed tab's drive", async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.ask();
    await command(BOARD);
    await a.close();
    // B asks while A's turn still runs: only waiting so far.
    drive.newRequest();
    expect(await command(WALL)).toBeUndefined();
    expect(b.got).toEqual([]);
    drive.turnEnded();
    drive.requestStarted(B);
    await command(WALL);
    await expect.poll(() => b.got).toEqual(['driving', 'open screen', 'highlight']);
  });

  it("the other tab's input neither pauses, resumes nor stops the drive; the driven tab's does", async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.use();
    await command(BOARD);
    await b.use();
    await b.input('pause');
    await b.input('stop');
    expect(drive.state).toBe('driving');
    expect([notices.length, interrupted]).toEqual([0, 0]);

    await a.input('pause');
    expect(drive.state).toBe('paused');
    expect(await command(WALL)).toEqual(DRIVE_PAUSED_REFUSAL);
    await b.input('resume');
    expect(drive.state).toBe('paused');
    await a.input('resume');
    expect(drive.state).toBe('driving');
    expect(notices.map((n) => 'state' in n && n.state)).toEqual(['paused', 'resumed']);
    await a.input('stop');
    expect(drive.state).toBe('off');
    expect(interrupted).toBe(1);
    await expect.poll(() => a.got).toEqual(['driving', 'open artifact', 'highlight', 'paused', 'driving', 'off']);
    expect(b.got).toEqual([]);
  });

  it('closing the driven tab ends the drive; the rest runs in the background, and the next request drives the other tab', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.use();
    // Closed while the drive rests on the board: the command itself still runs.
    resting = async () => {
      resting = () => {};
      await a.close();
    };
    expect(await command(BOARD)).toBeUndefined();
    expect(drive.state).toBe('off');
    expect(drive.modeFor('drive')).toBe('background');
    expect(drive.open('drive')).toBe(DRIVEN_TAB_GONE_REASON);
    expect(await command(WALL)).toBeUndefined();
    // Also for a call whose mode was read just before the tab went.
    expect(await drive.before('drive', WALL)).toBeUndefined();
    expect(b.got).toEqual([]);

    await b.ask();
    await command(BOARD);
    await expect.poll(() => b.got).toEqual(['driving', 'open artifact', 'highlight']);
  });

  it('closing the tab while paused ends the drive, but nothing goes ahead until the person asks again', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.use();
    await command(BOARD);
    await a.input('pause');
    await a.close();
    expect(drive.state).toBe('off');
    expect(await command(WALL)).toEqual(DRIVE_PAUSED_REFUSAL);
    await b.ask();
    expect(await command(WALL)).toBeUndefined();
    await expect.poll(() => b.got).toEqual(['driving', 'open screen', 'highlight']);
  });

  it('a tab that reconnects before its old stream was seen to close: the old one is over, and so is its drive', async () => {
    const a = await openTab(A);
    await a.use();
    await command(BOARD);
    const again = await openTab(A);
    expect(drive.state).toBe('off');
    expect(web.clientCount()).toBe(1);
    await expect.poll(a.ended).toBe(true);
    expect(again.got).toEqual([]);
  });

  it('with no tab the command still runs; one that connects during the turn shows the banner from its first screen', async () => {
    expect(await command(BOARD)).toBeUndefined();
    const a = await openTab(A);
    await command(WALL);
    await expect.poll(() => a.got).toEqual(['driving', 'open screen', 'highlight']);
  });

  it('in the background no tab moves', async () => {
    presentation = 'background';
    const a = await openTab(A);
    await a.use();
    expect(await command(BOARD)).toBeUndefined();
    expect(drive.open(drive.modeFor())).toContain('background');
    drive.turnEnded();
    web.activeTab()!.emit('web.openUrl', { url: 'https://example.com/' });
    await expect.poll(() => a.got).toHaveLength(1);
  });
});

describe('drive mode on the desktop', () => {
  it('raises the window used last and routes it; every window hears the drive', () => {
    const log: string[] = [];
    const w = { isDestroyed: () => false, isMinimized: () => true, restore: () => log.push('restore'), focus: () => log.push('focus') };
    const desktop = new DriveWindow({
      emit: (event) => log.push(`all ${event}`) > 0,
      emitActive: (event) => log.push(`active ${event}`) > 0,
      getWindow: () => w as unknown as ReturnType<MainContext['getWindow']>,
      hasWindow: () => true,
    });
    expect(desktop.hold(() => {})).toBe(false);
    desktop.emit({ kind: 'drive', state: 'driving' });
    expect(desktop.show(WALL)).toBe(true);
    expect(desktop.isDriven(undefined)).toBe(true);
    expect(log).toEqual(['all orchestrator.event', 'restore', 'focus', 'active ui.open']);
  });
});
