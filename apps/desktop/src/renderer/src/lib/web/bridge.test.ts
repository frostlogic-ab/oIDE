// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VOICE_AUDIO_CHUNK_MAX } from '@oide/protocol';
import { createWebBridge, readWebMarker } from './bridge';
import { VOICE_ANSWER_MS, VOICE_LOST, VOICE_MAYBE_LOST, VOICE_TOO_SLOW } from './voiceQueue';

type Handler = (e: { data: string }) => void;

/** Records its listeners so a test can fire 'hello' / 'message' / 'error' itself. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly handlers = new Map<string, Handler[]>();
  readyState = 1;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: Handler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string, data = ''): void {
    for (const fn of this.handlers.get(type) ?? []) fn({ data });
  }
  hello(instance: string): void {
    this.fire('hello', JSON.stringify({ instance }));
  }
  message(event: string, payload: unknown): void {
    this.fire('message', JSON.stringify({ event, payload }));
  }
}

const marker = { token: 'tok/en+1', platform: 'linux', designExport: false };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function setup(fetchImpl: (url: string, init: RequestInit) => Promise<Response> = async () => jsonResponse({ ok: true, value: null })) {
  const fetchMock = vi.fn(fetchImpl);
  const states: string[] = [];
  const bridge = createWebBridge(marker, {
    fetch: fetchMock as unknown as typeof fetch,
    EventSource: FakeEventSource as unknown as typeof EventSource,
    onState: (s) => void states.push(s),
  });
  return { bridge, fetchMock, states, es: FakeEventSource.last! };
}

const tabOf = (es: FakeEventSource) => new URL(es.url, 'http://localhost').searchParams.get('tab');

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  FakeEventSource.last = null;
  // A tab in the background, unless a test says otherwise (jsdom's own answer depends on earlier tests).
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.head.innerHTML = '';
});

describe('readWebMarker', () => {
  it('returns null without the meta tag or with an empty token', () => {
    expect(readWebMarker(document)).toBeNull();
    document.head.innerHTML = '<meta name="oide-web" content="" />';
    expect(readWebMarker(document)).toBeNull();
  });

  it('reads the token and platform', () => {
    document.head.innerHTML = '<meta name="oide-web" content="abc123" data-platform="darwin" />';
    expect(readWebMarker(document)).toEqual({ token: 'abc123', platform: 'darwin', designExport: false });
  });

  it('reads whether the server renders design exports', () => {
    document.head.innerHTML = '<meta name="oide-web" content="abc123" data-platform="linux" data-export="1" />';
    expect(readWebMarker(document)).toEqual({ token: 'abc123', platform: 'linux', designExport: true });
  });

  it('defaults the platform to linux', () => {
    document.head.innerHTML = '<meta name="oide-web" content="abc123" />';
    expect(readWebMarker(document)).toEqual({ token: 'abc123', platform: 'linux', designExport: false });
  });
});

describe('createWebBridge', () => {
  it('opens the event stream with the URL-encoded token and a tab id, and exposes the platform', () => {
    const { bridge, es } = setup();
    expect(es.url.startsWith(`/_oide/events?token=${encodeURIComponent(marker.token)}&tab=`)).toBe(true);
    expect(tabOf(es)).toMatch(/^[0-9a-f]{32}$/);
    expect(bridge.platform).toBe('linux');
  });

  it("sends the proof from vault.confirmTab with this tab's later vault.* commands, a model that is saved and the tokens of MCP servers, and with nothing else", async () => {
    const proof = 'p'.repeat(43);
    const { bridge, fetchMock } = setup(async (_url, init) => jsonResponse({ ok: true, value: String(init.body).includes('vault.confirmTab') ? { proof, validUntil: 1 } : null }));
    const sent = async (command: Parameters<typeof bridge.invoke>[0]) => {
      await bridge.invoke(command, undefined as never);
      return (fetchMock.mock.calls.at(-1)![1].headers as Record<string, string>)['x-oide-vault-proof'];
    };
    expect(await sent('vault.lock')).toBeUndefined();
    expect(await sent('vault.confirmTab')).toBeUndefined();
    expect(await sent('vault.lock')).toBe(proof);
    expect(await sent('settings.saveCustomModel')).toBe(proof);
    for (const command of ['custom.save', 'custom.setHeaderToken', 'custom.authorize', 'custom.importSelected'] as const) expect(await sent(command), command).toBe(proof);
    expect(await sent('custom.remove')).toBeUndefined();
    expect(await sent('app.info')).toBeUndefined();
    expect(await sent('settings.update')).toBeUndefined();
    // Another page load has its own.
    const other = setup();
    await other.bridge.invoke('vault.lock', undefined as never);
    expect(other.fetchMock.mock.calls.at(-1)![1].headers).not.toHaveProperty('x-oide-vault-proof');
  });

  describe('tells the server when this tab is used', () => {
    const uses = (m: { mock: { calls: Array<[string, RequestInit]> } }) => m.mock.calls.filter(([url]) => url === '/_oide/tab');

    it('makes a new id per page load', () => {
      expect(tabOf(setup().es)).not.toBe(tabOf(setup().es));
    });

    it('reports focus with the id of its event stream, every time', () => {
      const { es, fetchMock } = setup();
      expect(uses(fetchMock)).toHaveLength(0);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      expect(uses(fetchMock)).toHaveLength(2);
      const init = uses(fetchMock)[0]![1];
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ 'x-oide-token': marker.token, 'x-oide-tab': tabOf(es) });
    });

    it('reports input at most once every 5 seconds', () => {
      vi.useFakeTimers();
      const { fetchMock } = setup();
      for (let i = 0; i < 20; i++) window.dispatchEvent(new Event(i % 2 ? 'keydown' : 'pointerdown'));
      expect(uses(fetchMock)).toHaveLength(1);
      vi.advanceTimersByTime(4_900);
      window.dispatchEvent(new Event('keydown'));
      expect(uses(fetchMock)).toHaveLength(1);
      vi.advanceTimersByTime(100);
      window.dispatchEvent(new Event('keydown'));
      expect(uses(fetchMock)).toHaveLength(2);
    });

    it('reports a page that opened with focus once it is connected, and not one in the background', () => {
      const focus = vi.mocked(document.hasFocus);
      const { es, fetchMock } = setup();
      es.hello('one');
      expect(uses(fetchMock)).toHaveLength(0);
      focus.mockReturnValue(true);
      es.hello('one');
      expect(uses(fetchMock)).toHaveLength(1);
    });

    it('ignores a report that did not get through', async () => {
      const { fetchMock } = setup(async () => {
        throw new TypeError('Failed to fetch');
      });
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      expect(uses(fetchMock)).toHaveLength(1);
    });
  });

  describe('invoke', () => {
    it('posts JSON with the token and tab headers and returns the value', async () => {
      const { bridge, fetchMock, es } = setup(async () => jsonResponse({ ok: true, value: { version: '1', platform: 'linux', userData: '/d' } }));
      const value = await bridge.invoke('app.info', undefined);
      expect(value).toEqual({ version: '1', platform: 'linux', userData: '/d' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe('/_oide/invoke');
      expect(init.method).toBe('POST');
      expect(init.headers).toMatchObject({ 'content-type': 'application/json', 'x-oide-token': marker.token, 'x-oide-tab': tabOf(es) });
      expect(JSON.parse(init.body as string)).toEqual({ command: 'app.info' });
    });

    it('sends the input in the body', async () => {
      const { bridge, fetchMock } = setup();
      await bridge.invoke('artifacts.previewUrl', { id: 'abc' });
      expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({ command: 'artifacts.previewUrl', input: { id: 'abc' } });
    });

    it('rejects an error result with [code] message', async () => {
      const { bridge } = setup(async () => jsonResponse({ ok: false, error: { code: 'not_found', message: 'No such project' } }));
      await expect(bridge.invoke('app.info', undefined)).rejects.toThrow('[not_found] No such project');
    });

    it('uses [internal] when the error has no code', async () => {
      const { bridge } = setup(async () => jsonResponse({ ok: false, error: { message: 'boom' } }));
      await expect(bridge.invoke('app.info', undefined)).rejects.toThrow('[internal] boom');
    });

    it('rejects a non-JSON 403 with [forbidden]', async () => {
      const { bridge } = setup(async () => new Response('Forbidden', { status: 403 }));
      await expect(bridge.invoke('app.info', undefined)).rejects.toThrow(/^\[forbidden\]/);
    });

    it('rejects other non-JSON failures with [unavailable] and the status', async () => {
      const { bridge } = setup(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
      await expect(bridge.invoke('app.info', undefined)).rejects.toThrow('[unavailable] The oIDE server answered 502');
    });

    it('rejects with [unavailable] when the server cannot be reached', async () => {
      const { bridge } = setup(async () => {
        throw new TypeError('Failed to fetch');
      });
      await expect(bridge.invoke('app.info', undefined)).rejects.toThrow(/^\[unavailable\]/);
    });

    it('rejects an unknown command with not_implemented without calling the server', async () => {
      const { bridge, fetchMock } = setup();
      await expect(bridge.invoke('nope.nothing' as never, undefined as never)).rejects.toThrow('[not_implemented] Unknown command: nope.nothing');
      await expect(bridge.invoke('toString' as never, undefined as never)).rejects.toThrow('[not_implemented]');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('opens a new tab with noopener after shell.openExternal succeeds', async () => {
      const { bridge, fetchMock } = setup(async () => jsonResponse({ ok: true, value: { ok: true } }));
      await bridge.invoke('shell.openExternal', { url: 'https://example.com/docs?a=1' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith('https://example.com/docs?a=1', '_blank', 'noopener,noreferrer');
    });

    it('does not open a tab when shell.openExternal is refused', async () => {
      const { bridge } = setup(async () => jsonResponse({ ok: false, error: { code: 'forbidden', message: 'no' } }));
      await expect(bridge.invoke('shell.openExternal', { url: 'https://example.com/' })).rejects.toThrow('[forbidden]');
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('never opens a non-http(s) URL', async () => {
      const { bridge } = setup(async () => jsonResponse({ ok: true, value: { ok: true } }));
      await bridge.invoke('shell.openExternal', { url: 'javascript:alert(1)' });
      await bridge.invoke('shell.openExternal', { url: 'file:///etc/passwd' });
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('app.newWindow opens this page in a tab and does not call the server', async () => {
      const { bridge, fetchMock } = setup();
      const result = await bridge.invoke('app.newWindow', {});
      expect(result).toEqual({ ok: true });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/localhost(:\d+)?\//), '_blank', 'noopener,noreferrer');
    });
  });

  describe('a voice session', () => {
    const S = { sessionId: 'v1' };
    const OK = { ok: true, value: { ok: true } };
    type Body = { command: string; input: { sessionId: string; pcm?: string; cancel?: boolean } };
    /** 100 ms of audio whose every byte is `n`, as the microphone module sends it (base64 of 16-bit samples). */
    const CHUNK = 3200;
    const chunk = (n: number, bytes = CHUNK) => btoa(String.fromCharCode(n).repeat(bytes));
    /** The chunk numbers a request carried. */
    const numbers = (pcm: string) => {
      const bytes = atob(pcm);
      expect(bytes.length % CHUNK).toBe(0);
      return Array.from({ length: bytes.length / CHUNK }, (_, i) => {
        expect(new Set(bytes.slice(i * CHUNK, (i + 1) * CHUNK)).size).toBe(1);
        return bytes.charCodeAt(i * CHUNK);
      });
    };

    /** A server whose answers wait for the test. `aborted`: the browser gave the request up, as `fetch` does. */
    function slowServer() {
      const requests: Array<Body & { answer(body?: unknown, status?: number): void; drop(): void; aborted: boolean }> = [];
      const s = setup((url, init) => {
        if (url !== '/_oide/invoke') return Promise.resolve(jsonResponse(OK));
        return new Promise<Response>((resolve, reject) => {
          const r = {
            ...(JSON.parse(init.body as string) as Body),
            answer: (body: unknown = OK, status = 200) => resolve(typeof body === 'string' ? new Response(body, { status }) : jsonResponse(body, status)),
            drop: () => reject(new TypeError('Failed to fetch')),
            aborted: false,
          };
          init.signal?.addEventListener('abort', () => {
            r.aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
          requests.push(r);
        });
      });
      const audio = (n: number) => s.bridge.invoke('voice.audio', { ...S, pcm: chunk(n) });
      const close = (cancel = false) => s.bridge.invoke('voice.close', { ...S, cancel });
      return { ...s, requests, audio, close, names: () => requests.map((r) => (r.input.cancel ? 'cancel' : r.command)) };
    }
    const settled = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const outcome = (p: Promise<unknown>) => p.then(() => 'ok', (err: Error) => err.message);

    it('sends one request at a time, in order, joins the audio that waits, and closes after the last chunk', async () => {
      // Every answer takes a different time, the first ones longest: sent side by side, they would arrive out of order.
      const got: Array<{ command: string; chunks?: number[] }> = [];
      let open = 0;
      let most = 0;
      const { bridge } = setup(async (_url, init) => {
        const { command, input } = JSON.parse(init.body as string) as Body;
        most = Math.max(most, ++open);
        await new Promise((r) => setTimeout(r, Math.max(1, 40 - got.length * 15)));
        got.push(input.pcm ? { command, chunks: numbers(input.pcm) } : { command });
        open--;
        return jsonResponse(OK);
      });
      const calls: Array<Promise<unknown>> = [];
      for (let n = 1; n <= 30; n++) {
        calls.push(bridge.invoke('voice.audio', { ...S, pcm: chunk(n) }));
        if (n === 2) calls.push(bridge.invoke('voice.tap', S));
        if (n % 10 === 0) await new Promise((r) => setTimeout(r, 10));
      }
      calls.push(bridge.invoke('voice.close', { ...S, cancel: false }));
      await Promise.all(calls);
      expect(most).toBe(1);
      expect(got.flatMap((g) => g.chunks ?? [])).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
      // The tap stays between the chunks it came between.
      expect(got.slice(0, 3).map((g) => g.chunks ?? g.command)).toEqual([[1], [2], 'voice.tap']);
      expect(got.at(-1)).toEqual({ command: 'voice.close' });
      expect(got.length).toBeLessThan(10);
    });

    it('a joined request stays within VOICE_AUDIO_CHUNK_MAX and splits no sample', async () => {
      const { bridge, requests } = slowServer();
      const send = () => void bridge.invoke('voice.audio', { ...S, pcm: chunk(7, 10_002) }).catch(() => undefined);
      send();
      for (let i = 0; i < 11; i++) send();
      for (let i = 0; i < 12; i++) {
        requests[i]?.answer();
        await settled();
      }
      // The first alone, the others three at a time.
      expect(requests).toHaveLength(5);
      for (const r of requests) {
        expect(r.input.pcm!.length).toBeLessThanOrEqual(VOICE_AUDIO_CHUNK_MAX);
        expect(atob(r.input.pcm!).length % 2).toBe(0);
      }
      expect(requests.reduce((n, r) => n + atob(r.input.pcm!).length, 0)).toBe(12 * 10_002);
    });

    it('sessions do not wait for each other', async () => {
      const { bridge, audio, requests } = slowServer();
      void audio(1);
      void bridge.invoke('voice.audio', { sessionId: 'v2', pcm: chunk(2) });
      expect(requests.map((r) => r.input.sessionId)).toEqual(['v1', 'v2']);
    });

    it('a cancel goes out at once, past the audio that waits, which is never sent', async () => {
      const { audio, close, requests, names } = slowServer();
      const calls = [1, 2, 3].map((n) => outcome(audio(n)));
      const cancelled = outcome(close(true));
      expect(names()).toEqual(['voice.audio', 'cancel']);
      for (const r of requests) r.answer();
      expect(await cancelled).toBe('ok');
      expect(await Promise.all(calls)).toEqual(['ok', expect.stringMatching(/^\[cancelled\]/), expect.stringMatching(/^\[cancelled\]/)]);
      // Audio that was still on its way in the page.
      expect(await outcome(audio(4))).toMatch(/^\[cancelled\]/);
      expect(requests).toHaveLength(2);
    });

    it.each([
      ['a dropped connection', (r: { drop(): void }) => r.drop()],
      ['a proxy error', (r: { answer(b?: unknown, s?: number): void }) => r.answer('<html>', 502)],
      ['a refused chunk', (r: { answer(b?: unknown): void }) => r.answer({ ok: false, error: { code: 'internal', message: 'boom' } })],
    ])('%s ends the session: nothing goes out but its cancel, and the end of the message is refused', async (_what, fail) => {
      const { audio, close, requests, names } = slowServer();
      const calls = [1, 2, 3].map((n) => outcome(audio(n)));
      fail(requests[0]!);
      const lost = `[connection_lost] ${VOICE_LOST}`;
      expect(await Promise.all(calls)).toEqual([lost, lost, lost]);
      expect(await outcome(close())).toBe(lost);
      expect(names()).toEqual(['voice.audio', 'cancel']);
    });

    it('a cancel that does not get through is told again, a few times', async () => {
      vi.useFakeTimers();
      const { audio, requests, names } = slowServer();
      const call = outcome(audio(1));
      requests[0]!.drop();
      await call;
      requests[1]!.drop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(names()).toEqual(['voice.audio', 'cancel', 'cancel']);
      requests[2]!.answer();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests).toHaveLength(3);
    });

    it('a connection too slow for the audio ends the session', async () => {
      const { audio, requests, names } = slowServer();
      const calls = Array.from({ length: 102 }, (_, i) => outcome(audio(i + 1)));
      const slow = `[connection_lost] ${VOICE_TOO_SLOW}`;
      expect(new Set(await Promise.all(calls))).toEqual(new Set([slow]));
      expect(requests[0]!.aborted).toBe(true);
      expect(names()).toEqual(['voice.audio', 'cancel']);
    });

    it('a server that does not answer a chunk ends the session', async () => {
      vi.useFakeTimers();
      const { audio, requests, names } = slowServer();
      const call = outcome(audio(1));
      await vi.advanceTimersByTimeAsync(VOICE_ANSWER_MS - 1);
      expect(requests[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await call).toBe(`[connection_lost] ${VOICE_TOO_SLOW}`);
      expect(names()).toEqual(['voice.audio', 'cancel']);
    });

    it('the close may take long, and a proxy that gives up on it does not lose the message', async () => {
      vi.useFakeTimers();
      const { audio, close, requests, names } = slowServer();
      void audio(1);
      requests[0]!.answer();
      await settled();
      const done = outcome(close());
      await vi.advanceTimersByTimeAsync(VOICE_ANSWER_MS * 5);
      expect(requests[1]!.aborted).toBe(false);
      requests[1]!.answer('<html>', 504);
      expect(await done).toBe('[unavailable] The oIDE server answered 504');
      expect(names()).toEqual(['voice.audio', 'voice.close']);
    });

    it('a connection that drops during the close: the words may have been sent, and it says so', async () => {
      const { close, requests } = slowServer();
      const done = outcome(close());
      requests[0]!.drop();
      expect(await done).toBe(`[connection_lost] ${VOICE_MAYBE_LOST}`);
    });

    it("passes on the server's own refusal of a tap and goes on", async () => {
      const { bridge, audio, requests } = slowServer();
      const tap = outcome(bridge.invoke('voice.tap', S));
      requests[0]!.answer({ ok: false, error: { code: 'needs_model', message: 'Download the speech model first.' } });
      expect(await tap).toBe('[needs_model] Download the speech model first.');
      const more = outcome(audio(1));
      requests[1]!.answer();
      expect(await more).toBe('ok');
    });

    it("opens only once the event stream is up and the server heard of this tab's focus", async () => {
      let heard!: () => void;
      const { bridge, es, fetchMock } = setup((url) => (url === '/_oide/tab' ? new Promise((r) => (heard = () => r(jsonResponse(OK)))) : Promise.resolve(jsonResponse({ ok: true, value: S }))));
      vi.mocked(document.hasFocus).mockReturnValue(true);
      const urls = () => fetchMock.mock.calls.map(([url]) => url);
      const opened = bridge.invoke('voice.open', { trigger: 'wake' });
      await settled();
      expect(urls()).toEqual([]);
      es.hello('one');
      await settled();
      expect(urls()).toEqual(['/_oide/tab']);
      heard();
      expect(await opened).toEqual(S);
      expect(urls()).toEqual(['/_oide/tab', '/_oide/invoke']);
    });

    it('does not open while the event stream is down', async () => {
      const { bridge, es, fetchMock } = setup();
      es.hello('one');
      es.fire('error');
      await expect(bridge.invoke('voice.open', { trigger: 'push' })).rejects.toThrow('[connection_lost] There is no connection');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('events', () => {
    it('delivers a message to the listener and stops after unsubscribe', () => {
      const { bridge, es } = setup();
      const seen: unknown[] = [];
      const off = bridge.on('web.dialogClosed', (p) => seen.push(p));
      es.message('web.dialogClosed', { id: 'abcdefgh' });
      expect(seen).toEqual([{ id: 'abcdefgh' }]);
      off();
      es.message('web.dialogClosed', { id: 'ijklmnop' });
      expect(seen).toHaveLength(1);
    });

    it('does not deliver events to listeners of another event', () => {
      const { bridge, es } = setup();
      const fn = vi.fn();
      bridge.on('web.dialogClosed', fn);
      es.message('web.openUrl', { url: 'https://example.com/' });
      expect(fn).not.toHaveBeenCalled();
    });

    it('rejects an unknown event name', () => {
      const { bridge } = setup();
      expect(() => bridge.on('nope.nothing' as never, () => {})).toThrow('Unknown event');
    });

    it('ignores malformed and non-object messages and keeps a throwing listener from blocking others', () => {
      const { bridge, es } = setup();
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const good = vi.fn();
      bridge.on('web.dialogClosed', () => {
        throw new Error('listener bug');
      });
      bridge.on('web.dialogClosed', good);
      es.fire('message', 'not json');
      es.fire('message', '42');
      es.fire('message', 'null');
      es.fire('message', JSON.stringify({ payload: 1 }));
      expect(good).not.toHaveBeenCalled();
      es.message('web.dialogClosed', { id: 'abcdefgh' });
      expect(good).toHaveBeenCalledWith({ id: 'abcdefgh' });
      expect(err).toHaveBeenCalled();
    });

    it('opens a tab for web.openUrl and still delivers it to listeners', () => {
      const { bridge, es } = setup();
      const fn = vi.fn();
      bridge.on('web.openUrl', fn);
      es.message('web.openUrl', { url: 'https://example.com/login' });
      expect(openSpy).toHaveBeenCalledWith('https://example.com/login', '_blank', 'noopener,noreferrer');
      expect(fn).toHaveBeenCalledWith({ url: 'https://example.com/login' });
    });

    it('does not open a tab for a web.openUrl with a non-http URL or no URL', () => {
      const { es } = setup();
      es.message('web.openUrl', { url: 'javascript:alert(1)' });
      es.message('web.openUrl', {});
      es.message('web.openUrl', null);
      expect(openSpy).not.toHaveBeenCalled();
    });
  });

  describe('connection state (never reloads by itself)', () => {
    it('is live after the first hello, also when the first connection needed a retry', () => {
      const { es, states } = setup();
      es.fire('error');
      es.hello('one');
      expect(states).toEqual(['live']);
    });

    it('reports interrupted, then resumed when the stream comes back (events may be missed)', () => {
      const { es, states } = setup();
      es.hello('one');
      es.fire('error');
      es.hello('one');
      expect(states).toEqual(['live', 'interrupted', 'resumed']);
    });

    it('does not report a repeated hello without an interruption', () => {
      const { es, states } = setup();
      es.hello('one');
      es.hello('one');
      expect(states).toEqual(['live']);
    });

    it('polls the health check while the stream is closed for good, then reports restarted', async () => {
      vi.useFakeTimers();
      let healthy = false;
      const { es, states, fetchMock } = setup(async (url) => (url === '/_oide/health' && healthy ? jsonResponse({ ok: true }) : new Response('down', { status: 502 })));
      es.hello('one');
      es.readyState = 2;
      es.fire('error');
      es.fire('error');
      expect(states).toEqual(['live', 'offline']);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]![0]).toBe('/_oide/health');
      healthy = true;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(states).toEqual(['live', 'offline', 'restarted']);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('treats a 401 from the health check as restarted (a reload asks for the password)', async () => {
      vi.useFakeTimers();
      const { es, states } = setup(async () => new Response('', { status: 401 }));
      es.hello('one');
      es.readyState = 2;
      es.fire('error');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(states).toEqual(['live', 'offline', 'restarted']);
    });

    it('reports unavailable when the server answers but the stream never connected (a proxy may block it)', async () => {
      vi.useFakeTimers();
      const { es, states } = setup(async () => jsonResponse({ ok: true }));
      es.readyState = 2;
      es.fire('error');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(states).toEqual(['offline', 'unavailable']);
    });

    it('keeps polling when the health check cannot be reached', async () => {
      vi.useFakeTimers();
      const { es, states, fetchMock } = setup(async () => {
        throw new TypeError('network');
      });
      es.readyState = 2;
      es.fire('error');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(states).toEqual(['offline']);
    });
  });

  describe('open dialogs', () => {
    const dialog = { id: 'dialog-0001', kind: 'confirm', title: 'Sure?' };

    it('gives a dialog that arrived before anyone listened to a late listener', () => {
      const { bridge, es } = setup();
      es.message('web.dialog', dialog);
      const seen: unknown[] = [];
      bridge.on('web.dialog', (d) => seen.push(d));
      expect(seen).toEqual([dialog]);
    });

    it('forgets a dialog once it is closed', () => {
      const { bridge, es } = setup();
      es.message('web.dialog', dialog);
      es.message('web.dialogClosed', { id: dialog.id });
      const seen: unknown[] = [];
      bridge.on('web.dialog', (d) => seen.push(d));
      expect(seen).toEqual([]);
    });

    it('closes dialogs a hello no longer lists (answered elsewhere or timed out while away)', () => {
      const { bridge, es } = setup();
      const other = { ...dialog, id: 'dialog-0002' };
      es.message('web.dialog', dialog);
      es.message('web.dialog', other);
      const closed: unknown[] = [];
      bridge.on('web.dialogClosed', (d) => closed.push(d));
      es.fire('hello', JSON.stringify({ instance: 'one', dialogs: [other.id] }));
      expect(closed).toEqual([{ id: dialog.id }]);
      const seen: unknown[] = [];
      bridge.on('web.dialog', (d) => seen.push(d));
      expect(seen).toEqual([other]);
    });
  });
});
