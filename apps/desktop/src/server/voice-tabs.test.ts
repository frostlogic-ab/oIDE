import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, floatToPcm16, type VoiceEvent, type VoiceTrigger } from '@oide/protocol';
import type { MainContext } from '../main/context.js';
import { registerVoiceHandlers } from '../main/handlers/voice.js';
import { createEmitter } from '../main/ipc/emit.js';
import { IpcRouter } from '../main/ipc/router.js';
import type { Services } from '../main/services/index.js';
import { voiceAvailability } from '../main/voice/index.js';
import { VoiceInService } from '../main/voice/voice-in.js';
import { readWav } from '../main/voice/wav.js';
import { createWebServer, type WebServer } from './http.js';

/**
 * Voice sessions with several browser tabs (wiki web-mode.md › The microphone): the real web server, voice service and
 * `voice.*` handlers, wired as server/index.ts and core.ts do; each tab is an event stream.
 */

const TOKEN = 'test-token-0123456789';
const A = 'tab-aaaaaaaa';
const B = 'tab-bbbbbbbb';
const silent = { debug() {}, warn() {}, error() {}, info() {} };
const SPEECH = readWav(readFileSync(join(import.meta.dirname, '../main/voice/fixtures/create-a-design.wav'))).samples;

let web: WebServer;
let base: string;
let service: VoiceInService;
const send = vi.fn(async (_text: string, _tab?: string) => {});
const closed: Array<[string, string]> = [];

beforeEach(async () => {
  send.mockClear();
  closed.length = 0;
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
  const emit = createEmitter(() => web.targets());
  const ctx = { emit, activeTab: (prefer?: string) => web.activeTab(prefer) } as unknown as MainContext;
  service = new VoiceInService({
    settings: () => ({ ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, wakeWord: true }),
    model: { isInstalled: async () => true, paths: () => ({ encoder: 'e', decoder: 'd', tokens: 't' }) },
    transcriber: async () => ({ transcribe: async (s) => (s.some((x) => Math.abs(x) > 0.05) ? 'Open the board.' : '') }),
    send,
    activeTab: () => web.activeTab(),
    emit: (e: VoiceEvent) => {
      if (e.kind === 'closed') closed.push([e.sessionId, e.reason]);
      emit('voice.event', e);
    },
  });
  registerVoiceHandlers(router, { voiceAvailable: voiceAvailability(true), voice: { service } } as unknown as Services, ctx);
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  web.closeClients();
  web.server.closeAllConnections();
  await new Promise<void>((ok) => web.server.close(() => ok()));
});

/** A connected tab: its focus, its voice commands, and closing it. */
async function openTab(id: string) {
  const ac = new AbortController();
  await fetch(`${base}/_oide/events?token=${TOKEN}&tab=${id}`, { signal: ac.signal });
  const headers = { 'content-type': 'application/json', 'x-oide-token': TOKEN, 'x-oide-tab': id };
  const invoke = async (command: string, input: unknown) =>
    (await (await fetch(`${base}/_oide/invoke`, { method: 'POST', headers, body: JSON.stringify({ command, input }) })).json()) as { ok: boolean; value?: { sessionId?: string }; error?: { code: string } };
  return {
    focus: () => fetch(`${base}/_oide/tab`, { method: 'POST', headers }),
    /** The new session's id, or the code it was refused with. */
    listen: async (trigger: VoiceTrigger) => {
      const r = await invoke('voice.open', { trigger });
      return r.value?.sessionId ?? r.error!.code;
    },
    speak: async (sessionId: string) => {
      for (let i = 0; i < SPEECH.length; i += 16_000) await invoke('voice.audio', { sessionId, pcm: Buffer.from(floatToPcm16(SPEECH.subarray(i, i + 16_000))).toString('base64') });
    },
    letGo: (sessionId: string) => invoke('voice.close', { sessionId, cancel: false }),
    close: async () => {
      const open = web.clientCount();
      ac.abort();
      await expect.poll(() => web.clientCount()).toBe(open - 1);
    },
  };
}

describe('voice sessions of browser tabs', () => {
  it('sends what was said, with the tab it was said in', async () => {
    const a = await openTab(A);
    const id = await a.listen('push');
    await a.speak(id);
    expect(await a.letGo(id)).toEqual({ ok: true, value: { ok: true } });
    expect(send.mock.calls).toEqual([['Open the board.', A]]);
  });

  it('a tab closed while it listens ends its session, and nothing is sent', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    const id = await a.listen('push');
    await a.speak(id);
    await a.close();
    await expect.poll(() => closed).toEqual([[id, 'ended']]);
    // A last request that was still on its way.
    await b.letGo(id);
    expect(send).not.toHaveBeenCalled();
    // The microphone is free again.
    expect(await b.listen('push')).toMatch(/^v/);
  });

  it('a page whose event stream is not open cannot start one', async () => {
    const a = await openTab(A);
    await a.close();
    expect(await a.listen('push')).toBe('unavailable');
  });

  it('with the wake word on in two tabs, the one used last listens, and only that one', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.focus();
    const first = await a.listen('wake');
    expect(await b.listen('wake')).toBe('conflict');
    expect(closed).toEqual([]);
    // The person goes to B, and back to A.
    await b.focus();
    const second = await b.listen('wake');
    expect(closed).toEqual([[first, 'replaced']]);
    expect(await a.listen('wake')).toBe('conflict');
    await a.focus();
    expect(await a.listen('wake')).toMatch(/^v/);
    expect(closed).toEqual([[first, 'replaced'], [second, 'replaced']]);
  });

  it('a press counts as use of its tab: the wake word then listens there, not in the tab used before', async () => {
    const a = await openTab(A);
    const b = await openTab(B);
    await a.focus();
    await a.listen('wake');
    const push = await b.listen('push');
    expect(await a.listen('wake')).toBe('conflict');
    await b.letGo(push);
    expect(await b.listen('wake')).toMatch(/^v/);
    expect(await a.listen('wake')).toBe('conflict');
  });
});
