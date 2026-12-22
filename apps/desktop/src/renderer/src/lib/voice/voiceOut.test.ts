import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { floatToPcm16, type VoiceOutEvent } from '@oide/protocol';
import { VoiceOutController, escapeCounts, useVoiceOut, type AudioOut } from './voiceOut';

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
