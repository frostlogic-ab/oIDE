import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_PRESS_LINES } from '@oide/protocol';
import { browserMicrophone, openMicrophone, prepareAudio } from './microphone';

/** The microphone stream (wiki voice-in.md) on fake browser audio: a stream that ends, and a suspended context. */

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  /** Like a real track: `stop()` ends it with no `ended` event. */
  stop = vi.fn(() => void (this.readyState = 'ended'));
  unplug() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

class FakeContext extends EventTarget {
  sampleRate = 16_000;
  destination = {};
  proc = { onaudioprocess: null as ((e: unknown) => void) | null, connect: vi.fn(), disconnect: vi.fn() };
  resume = vi.fn(async () => this.become('running'));
  close = vi.fn(async () => this.become('closed'));
  constructor(public state: string) {
    super();
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
  createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  createScriptProcessor = () => this.proc;
}

async function open(o: { state?: string; track?: FakeTrack } = {}) {
  const track = o.track ?? new FakeTrack();
  const ctx = new FakeContext(o.state ?? 'running');
  const mic = await openMicrophone(
    {},
    { getUserMedia: async () => ({ getTracks: () => [track] }) as unknown as MediaStream, createAudioContext: () => ctx as unknown as AudioContext },
  );
  return { mic, track, ctx };
}

describe('openMicrophone: the stream ends', () => {
  it('tells its listeners once when the track ends on its own', async () => {
    const { mic, track } = await open();
    const ended = vi.fn();
    const gone = vi.fn();
    mic.onEnded(ended);
    mic.onEnded(gone)();
    track.unplug();
    track.unplug();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
  });

  it('tells a listener at once when the track had already ended', async () => {
    const track = new FakeTrack();
    track.readyState = 'ended';
    const { mic } = await open({ track });
    const ended = vi.fn();
    mic.onEnded(ended);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('close() stops the track and is not an end', async () => {
    const { mic, track, ctx } = await open();
    const ended = vi.fn();
    mic.onEnded(ended);
    mic.close();
    track.unplug();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
  });
});

describe('openMicrophone: the sample rate', () => {
  /** Firefox: the context is made, but a microphone at another rate cannot be connected to it. */
  function firefox(o: { broken?: boolean } = {}) {
    const track = new FakeTrack();
    const contexts: FakeContext[] = [];
    const asked: Array<AudioContextOptions | undefined> = [];
    const opened = openMicrophone(
      {},
      {
        getUserMedia: async () => ({ getTracks: () => [track] }) as unknown as MediaStream,
        createAudioContext: (options) => {
          asked.push(options);
          const ctx = new FakeContext('running');
          ctx.sampleRate = options?.sampleRate ?? 48_000;
          if (options?.sampleRate || o.broken)
            ctx.createMediaStreamSource = () => {
              throw new DOMException('Connecting AudioNodes from AudioContexts with different sample-rate is currently not supported.', 'NotSupportedError');
            };
          contexts.push(ctx);
          return ctx as unknown as AudioContext;
        },
      },
    );
    return { opened, track, contexts, asked };
  }

  it('falls back to the default rate and resamples to 16 kHz', async () => {
    const f = firefox();
    const mic = await f.opened;
    expect(f.asked).toEqual([{ sampleRate: 16_000 }, undefined]);
    // The refused context does not stay open.
    expect(f.contexts[0]!.close).toHaveBeenCalledTimes(1);
    const heard: Float32Array[] = [];
    mic.onAudio((s) => heard.push(s));
    f.contexts[1]!.proc.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.5) } });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toHaveLength(1600);
    expect(heard[0]![800]).toBeCloseTo(0.5);
    expect(f.track.stop).not.toHaveBeenCalled();
    mic.close();
    expect(f.track.stop).toHaveBeenCalledTimes(1);
  });

  it('turns the microphone off when neither rate works', async () => {
    const f = firefox({ broken: true });
    await expect(f.opened).rejects.toThrow(/different sample-rate/);
    expect(f.track.stop).toHaveBeenCalledTimes(1);
    for (const ctx of f.contexts) expect(ctx.close).toHaveBeenCalledTimes(1);
  });
});

describe('browserMicrophone', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a plain HTTP page, which has no mediaDevices: rejects with the line about HTTPS and opens nothing', async () => {
    vi.stubGlobal('navigator', {});
    const createAudioContext = vi.fn();
    await expect(openMicrophone({}, { ...browserMicrophone, createAudioContext })).rejects.toThrow(VOICE_PRESS_LINES['mic-needs-https']);
    expect(createAudioContext).not.toHaveBeenCalled();
  });

  it("a refused permission is passed on as the browser's own error and opens nothing", async () => {
    const refused = new DOMException('Permission denied', 'NotAllowedError');
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => Promise.reject(refused) } });
    const createAudioContext = vi.fn();
    await expect(openMicrophone({}, { ...browserMicrophone, createAudioContext })).rejects.toBe(refused);
    expect(createAudioContext).not.toHaveBeenCalled();
  });
});

describe('openMicrophone: a suspended audio context', () => {
  it('is resumed when it starts suspended; a running one is left alone', async () => {
    expect((await open({ state: 'suspended' })).ctx.resume).toHaveBeenCalledTimes(1);
    expect((await open()).ctx.resume).not.toHaveBeenCalled();
  });

  it('is resumed when it is suspended while the microphone is open, and not after close()', async () => {
    const { mic, ctx } = await open();
    ctx.become('suspended');
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe('running');
    mic.close();
    ctx.become('suspended');
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  it('a resume that fails is not repeated and does not throw', async () => {
    const { ctx } = await open();
    ctx.resume.mockRejectedValue(new Error('no'));
    ctx.become('suspended');
    await Promise.resolve();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });
});

describe('prepareAudio: the context made in the press', () => {
  const stream = async () => ({ getTracks: () => [new FakeTrack()] }) as unknown as MediaStream;

  it('starts at once and is the one the microphone uses and closes', async () => {
    const ctx = new FakeContext('suspended');
    const audio = prepareAudio({ createAudioContext: () => ctx as unknown as AudioContext });
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    const createAudioContext = vi.fn();
    const mic = await openMicrophone({ audio: () => audio }, { getUserMedia: stream, createAudioContext });
    expect(createAudioContext).not.toHaveBeenCalled();
    mic.close();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('is not asked for when the microphone is refused, so its owner can close it', async () => {
    const audio = vi.fn();
    await expect(openMicrophone({ audio }, { getUserMedia: async () => Promise.reject(new Error('NotAllowedError')), createAudioContext: vi.fn() })).rejects.toThrow('NotAllowedError');
    expect(audio).not.toHaveBeenCalled();
  });

  it('a browser that cannot make one then still gets one later', () => {
    expect(
      prepareAudio({
        createAudioContext: () => {
          throw new Error('no');
        },
      }),
    ).toBeUndefined();
  });

  it('runs again after the system interrupted it (Safari)', async () => {
    const { ctx } = await open();
    ctx.become('interrupted');
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });
});
