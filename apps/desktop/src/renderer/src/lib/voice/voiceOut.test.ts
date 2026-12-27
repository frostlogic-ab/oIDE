// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { floatToPcm16, type VoiceOutEvent } from '@oide/protocol';
import { OUTPUT_WAIT_MS, VoiceOutController, browserAudioOut, escapeCounts, useVoiceOut, type AudioOut } from './voiceOut';

/** A fake Web Audio: records what plays when, and ends a sound only when the test says so. */
function fakeAudio() {
  const sounds: Array<{ length: number; at: number; stopped: boolean; end: () => void }> = [];
  let earcons = 0;
  const audio: AudioOut = {
    currentTime: 0,
    play(samples, sampleRate, at, onEnded) {
      const s = { length: samples.length, at, stopped: false, end: onEnded };
      sounds.push(s);
      return {
        duration: samples.length / sampleRate,
        stop: () => {
          s.stopped = true;
          onEnded();
        },
      };
    },
    earcon: () => void earcons++,
  };
  return { audio, sounds, earcons: () => earcons };
}

const pcm = (n: number) => btoa(String.fromCharCode(...floatToPcm16(new Float32Array(n).fill(0.1))));
const audioEvent = (id: string, n: number, last: boolean): VoiceOutEvent => ({ kind: 'audio', id, pcm: pcm(n), sampleRate: 1000, last });

function setup(busy = false) {
  const a = fakeAudio();
  const invoke = vi.fn(async () => ({ ok: true }));
  let now = 0;
  const speaking: boolean[] = [];
  const c = new VoiceOutController({
    bridge: { invoke: invoke as never, on: () => () => undefined },
    audio: a.audio,
    busy: () => busy,
    setSpeaking: (s) => speaking.push(s),
    now: () => now,
  });
  return { c, ...a, invoke, speaking, at: (t: number) => (now = t) };
}

beforeEach(() => useVoiceOut.setState({ speaking: false, model: null, needsModel: false, error: null }));

describe('VoiceOutController (the window plays what main says)', () => {
  it('plays sentences back to back in the order they come, and reports each line once it has played', () => {
    const t = setup();
    t.c.handle(audioEvent('s1', 500, false));
    t.c.handle(audioEvent('s1', 1000, true));
    t.c.handle(audioEvent('s2', 250, true));
    expect(t.sounds.map((s) => [s.length, s.at])).toEqual([
      [500, 0],
      [1000, 0.5],
      [250, 1.5],
    ]);
    expect(useVoiceOut.getState().speaking).toBe(true);
    t.sounds[0]!.end();
    expect(t.invoke).not.toHaveBeenCalled();
    t.sounds[1]!.end();
    expect(t.invoke).toHaveBeenCalledWith('voiceOut.played', { id: 's1' });
    t.sounds[2]!.end();
    expect(t.invoke).toHaveBeenCalledWith('voiceOut.played', { id: 's2' });
    expect(t.speaking).toEqual([true, false]);
  });

  it('a line that ends early (it failed) is reported when its last queued sentence has played', () => {
    const t = setup();
    t.c.handle(audioEvent('s1', 500, false));
    t.c.handle(audioEvent('s1', 500, false));
    t.c.handle({ kind: 'end', id: 's1' });
    t.sounds[0]!.end();
    expect(t.invoke).not.toHaveBeenCalled();
    t.sounds[1]!.end();
    expect(t.invoke.mock.calls).toEqual([['voiceOut.played', { id: 's1' }]]);
    expect(useVoiceOut.getState().speaking).toBe(false);
  });

  it('a line that ends early after its sentences have played is reported at once', () => {
    const t = setup();
    t.c.handle(audioEvent('s1', 500, false));
    t.sounds[0]!.end();
    expect(t.invoke).not.toHaveBeenCalled();
    t.c.handle({ kind: 'end', id: 's1' });
    expect(t.invoke.mock.calls).toEqual([['voiceOut.played', { id: 's1' }]]);
  });

  it('stop (barge-in) silences it at once and drops every queued sentence', () => {
    const t = setup();
    t.c.handle(audioEvent('s1', 500, false));
    t.c.handle(audioEvent('s1', 500, true));
    t.c.handle({ kind: 'stop', reason: 'barge-in' });
    expect(t.sounds.every((s) => s.stopped)).toBe(true);
    expect(useVoiceOut.getState().speaking).toBe(false);
    // Main dropped the line itself: no played report for it.
    expect(t.invoke).not.toHaveBeenCalled();
    // The next line starts now, not after what was dropped.
    t.c.handle(audioEvent('s2', 100, true));
    expect(t.sounds.at(-1)!.at).toBe(0);
  });

  it('Esc twice within a second while it speaks silences it and interrupts the turn', () => {
    const t = setup();
    t.c.handle(audioEvent('s1', 5000, true));
    t.at(1000);
    expect(t.c.onEscape()).toBe('armed');
    expect(t.invoke).not.toHaveBeenCalled();
    t.at(1900);
    expect(t.c.onEscape()).toBe('interrupted');
    expect(t.sounds[0]!.stopped).toBe(true);
    expect(t.invoke).toHaveBeenCalledWith('orchestrator.interrupt', { by: 'esc' });
  });

  it('Esc twice while the turn runs (nothing spoken yet) interrupts it; too slow or idle does nothing', () => {
    const busy = setup(true);
    busy.at(0);
    busy.c.onEscape();
    busy.at(1500);
    expect(busy.c.onEscape()).toBe('armed');
    expect(busy.invoke).not.toHaveBeenCalled();
    busy.at(2400);
    expect(busy.c.onEscape()).toBe('interrupted');
    expect(busy.invoke).toHaveBeenCalledWith('orchestrator.interrupt', { by: 'esc' });

    const idle = setup(false);
    expect(idle.c.onEscape()).toBe('none');
    expect(idle.c.onEscape()).toBe('none');
    expect(idle.invoke).not.toHaveBeenCalled();
    // A held key's repeats are not a second press.
    const held = setup(true);
    held.c.onEscape();
    expect(held.c.onEscape(true)).toBe('none');
  });

  it('plays the earcon on ack, and keeps the model offer for the pill', () => {
    const t = setup();
    t.c.handle({ kind: 'ack' });
    expect(t.earcons()).toBe(1);
    const status = { model: 'kokoro-v1' as const, label: 'Kokoro voice', bytes: 155_000_000, installed: false };
    t.c.handle({ kind: 'needs-model', status });
    expect(useVoiceOut.getState()).toMatchObject({ needsModel: true, model: status });
    t.c.handle({ kind: 'model', status: { ...status, installed: true } });
    expect(useVoiceOut.getState().needsModel).toBe(false);
  });

  it('counts a window-level Esc only when nothing else handled it, outside editors, terminals, dialogs and menus', () => {
    const at = (selector: string | null) => ({
      closest: (sel: string) => (selector && sel.split(', ').includes(selector) ? {} : null),
    });
    expect(escapeCounts({ defaultPrevented: false, target: at(null) as never })).toBe(true);
    expect(escapeCounts({ defaultPrevented: true, target: at(null) as never })).toBe(false);
    for (const where of ['.monaco-editor', '.xterm', '[role="dialog"]', '[aria-modal="true"]', '[role="menu"]', '[role="listbox"]']) {
      expect(escapeCounts({ defaultPrevented: false, target: at(where) as never }), where).toBe(false);
    }
    expect(escapeCounts({ defaultPrevented: false, target: null })).toBe(true);
  });

  it('an Esc that belonged to something else breaks the pair', () => {
    const t = setup(true);
    t.at(0);
    expect(t.c.onEscape()).toBe('armed');
    // A menu closed with the next Esc: not counted, and the pair starts over.
    t.c.resetEscape();
    t.at(400);
    expect(t.c.onEscape()).toBe('armed');
    expect(t.invoke).not.toHaveBeenCalled();
  });
});

describe('VoiceOutController: the level of the voice', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function levels() {
    const a = fakeAudio();
    const clock = a.audio as { currentTime: number };
    const seen: number[] = [];
    const c = new VoiceOutController({
      bridge: { invoke: (async () => ({ ok: true })) as never, on: () => () => undefined },
      audio: a.audio,
      busy: () => false,
      setLevel: (l) => seen.push(l),
      now: () => 0,
    });
    /** Let `ms` pass on the timers and on the audio clock; returns the levels reported meanwhile. */
    const run = (ms: number) => {
      const from = seen.length;
      for (let t = 0; t < ms; t += 10) {
        clock.currentTime += 0.01;
        vi.advanceTimersByTime(10);
      }
      return seen.slice(from);
    };
    return { c, sounds: a.sounds, seen, run };
  }

  it('reports it about every 50 ms while sentences play, then 0, and leaves no timer', () => {
    const t = levels();
    expect(vi.getTimerCount()).toBe(0);
    t.c.handle(audioEvent('s1', 300, false));
    t.c.handle(audioEvent('s1', 300, true));
    expect(vi.getTimerCount()).toBe(1);
    const during = t.run(500);
    expect(during).toHaveLength(10);
    expect(during.every((l) => l > 0 && l <= 1)).toBe(true);
    t.sounds[0]!.end();
    expect(vi.getTimerCount()).toBe(1);
    t.sounds[1]!.end();
    expect(t.seen.at(-1)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(t.run(200)).toEqual([]);
  });

  it('is 0 after a stop, with no timer, and starts again with the next line', () => {
    const t = levels();
    t.c.handle(audioEvent('s1', 1000, true));
    expect(t.run(100).at(-1)).toBeGreaterThan(0);
    t.c.handle({ kind: 'stop', reason: 'barge-in' });
    expect(t.seen.at(-1)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(t.run(200)).toEqual([]);
    t.c.handle(audioEvent('s2', 1000, true));
    expect(t.run(100).at(-1)).toBeGreaterThan(0);
    t.c.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('web mode: the browser decides whether sound may play', () => {
  /** Web Audio as a browser has it: suspended until `resume` is called in a click or key press (`allowed`). */
  class FakeContext extends EventTarget {
    static made: FakeContext[] = [];
    static allowed = false;
    state = 'suspended';
    currentTime = 0;
    destination = {};
    sources: Array<{ onended: (() => void) | null; stop(): void }> = [];
    constructor() {
      super();
      FakeContext.made.push(this);
    }
    /** Blocked, a real one never answers. */
    resume() {
      if (!FakeContext.allowed) return new Promise<void>(() => undefined);
      queueMicrotask(() => this.become('running'));
      return Promise.resolve();
    }
    become(state: string) {
      if (state === this.state) return;
      this.state = state;
      this.dispatchEvent(new Event('statechange'));
    }
    createBuffer(_c: number, length: number, rate: number) {
      return { duration: length / rate, copyToChannel: () => undefined };
    }
    createBufferSource() {
      const s = { buffer: null, connect: () => undefined, start: () => undefined, onended: null as (() => void) | null, stop: () => s.onended?.() };
      this.sources.push(s);
      return s;
    }
    close() {
      return Promise.resolve();
    }
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);
  let open: Array<() => void> = [];

  function browser() {
    const invoke = vi.fn(async () => ({ ok: true }));
    const speaking: boolean[] = [];
    const audio = browserAudioOut();
    const c = new VoiceOutController({ bridge: { invoke: invoke as never, on: () => () => undefined }, audio, busy: () => false, setSpeaking: (s) => speaking.push(s), now: () => 0 });
    open.push(() => {
      c.dispose();
      audio.dispose();
    });
    return { c, invoke, speaking, ctx: () => FakeContext.made[0]!, played: () => (invoke.mock.calls as unknown as Array<[string, { id: string }]>).map(([, i]) => i.id) };
  }
  /** The person clicks in the page: from now on the browser lets sound out. */
  const click = async () => {
    FakeContext.allowed = true;
    document.body.click();
    await flush();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', FakeContext);
    FakeContext.made = [];
    FakeContext.allowed = false;
    useVoiceOut.setState({ blocked: false });
  });
  afterEach(() => {
    for (const f of open) f();
    open = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('blocked: says so, never shows speaking, tells main the line is over, and plays only the next reply after a click', async () => {
    const t = browser();
    t.c.handle(audioEvent('s1', 500, false));
    t.c.handle(audioEvent('s1', 500, true));
    await vi.advanceTimersByTimeAsync(OUTPUT_WAIT_MS);
    expect(useVoiceOut.getState()).toMatchObject({ blocked: true, speaking: false });
    expect(t.played()).toEqual(['s1']);
    // Known to be blocked: the next lines are dropped at once.
    t.c.handle(audioEvent('s2', 500, true));
    expect(t.played()).toEqual(['s1', 's2']);

    await click();
    expect(useVoiceOut.getState().blocked).toBe(false);
    // Nothing of the old lines comes out.
    expect(t.ctx().sources).toHaveLength(0);
    t.c.handle(audioEvent('s3', 500, true));
    expect(t.ctx().sources).toHaveLength(1);
    expect(useVoiceOut.getState().speaking).toBe(true);
    t.ctx().sources[0]!.onended!();
    expect(t.played()).toEqual(['s1', 's2', 's3']);
    expect(t.speaking).toEqual([true, false]);
  });

  it('a click in the middle of a blocked line does not play the rest of it', async () => {
    const t = browser();
    t.c.handle(audioEvent('s1', 500, false));
    await vi.advanceTimersByTimeAsync(OUTPUT_WAIT_MS);
    await click();
    t.c.handle(audioEvent('s1', 500, true));
    expect(t.ctx().sources).toHaveLength(0);
    expect(t.played()).toEqual(['s1']);
    expect(useVoiceOut.getState().blocked).toBe(false);
    t.c.handle(audioEvent('s2', 500, true));
    expect(t.ctx().sources).toHaveLength(1);
  });

  it('the first input turns sound on, so a typed request is answered aloud with no notice', async () => {
    const t = browser();
    FakeContext.allowed = true;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
    await flush();
    t.c.handle(audioEvent('s1', 500, true));
    expect(t.ctx().sources).toHaveLength(1);
    expect(useVoiceOut.getState()).toMatchObject({ blocked: false, speaking: true });
  });

  it('an output that is slow to start plays what waited, in order; a stop meanwhile drops it', async () => {
    const t = browser();
    t.c.handle(audioEvent('s1', 500, true));
    t.c.handle({ kind: 'stop', reason: 'button' });
    t.c.handle(audioEvent('s2', 500, false));
    t.c.handle(audioEvent('s2', 500, true));
    expect(useVoiceOut.getState().speaking).toBe(false);
    t.ctx().become('running');
    expect(t.ctx().sources).toHaveLength(2);
    expect(useVoiceOut.getState()).toMatchObject({ blocked: false, speaking: true });
    await vi.advanceTimersByTimeAsync(OUTPUT_WAIT_MS);
    expect(useVoiceOut.getState().blocked).toBe(false);
  });

  it('an output the browser suspends while it speaks does not stay on speaking', async () => {
    const t = browser();
    await click();
    t.c.handle(audioEvent('s1', 500, true));
    t.ctx().become('suspended');
    expect(useVoiceOut.getState()).toMatchObject({ blocked: true, speaking: false });
    expect(t.played()).toEqual(['s1']);
    await click();
    expect(useVoiceOut.getState().blocked).toBe(false);
  });

  it('a key on a button waits for its click, so the button is still there for it', async () => {
    browser();
    FakeContext.allowed = true;
    const button = document.body.appendChild(document.createElement('button'));
    button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(FakeContext.made).toHaveLength(0);
    button.click();
    expect(FakeContext.made).toHaveLength(1);
    button.remove();
  });
});
