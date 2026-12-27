import { VOICE_PRESS_LINES, VOICE_SAMPLE_RATE } from '@oide/protocol';
import type { ListedMicrophone } from './chooseMicrophone';

/**
 * The microphone (ADR 0060, wiki voice-in.md): one audio stream out, 16 kHz mono samples in [-1, 1], about every
 * 128 ms. Voice in sends it to main's on-device speech-to-text; the cloud realtime voice card sends the same stream
 * to its provider. Nothing here stores or sends audio: whoever subscribes decides where it goes.
 *
 * `getUserMedia` asks for audio only (the Electron permission handler refuses anything else, and anything from a
 * frame that is not oIDE's own page). `close()` stops every track, so the operating system's microphone light goes
 * off.
 *
 * In web mode the browser gives the microphone to HTTPS pages and localhost only (`microphoneNeedsHttps`), and the
 * audio context is made in the press itself (`prepareAudio`): Safari starts one only then, and the permission question
 * comes between the press and the stream.
 */

export interface MicrophoneStream {
  /** Every chunk of samples (16 kHz mono). Returns an unsubscribe. */
  onAudio(cb: (samples: Float32Array) => void): () => void;
  /**
   * The stream ended on its own: the device was unplugged or the system took it away (never after `close()`). Called at
   * once when it has already ended. Returns an unsubscribe.
   */
  onEnded(cb: () => void): () => void;
  /** Input level of the last chunk, 0..1 (for a meter). */
  readonly level: number;
  close(): void;
}

/** What `openMicrophone` needs of the browser (tests pass fakes). */
export interface MicrophoneDeps {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createAudioContext(options?: AudioContextOptions): AudioContext;
}

/** This page may not ask for a microphone at all: a plain HTTP address has no `navigator.mediaDevices`. */
export const microphoneNeedsHttps = (): boolean => typeof navigator !== 'undefined' && !navigator.mediaDevices;

export const browserMicrophone: MicrophoneDeps = {
  getUserMedia: async (c) => {
    if (microphoneNeedsHttps()) throw new Error(VOICE_PRESS_LINES['mic-needs-https']);
    return navigator.mediaDevices.getUserMedia(c);
  },
  createAudioContext: (o) => new AudioContext(o),
};

/** The audio inputs the system lists, its `default` alias included; empty when they cannot be listed. */
export async function listMicrophones(): Promise<ListedMicrophone[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  } catch {
    return [];
  }
}

/** Samples per processing block: 2048 at 16 kHz (128 ms), 4096 at 44.1 or 48 kHz (about 90 ms). */
const blockSize = (rate: number) => (rate >= 2 * VOICE_SAMPLE_RATE ? 4096 : 2048);

interface AudioInput {
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
}

/**
 * The microphone in an audio context. Chromium resamples it to the context's rate: 16 kHz is what Whisper takes. Firefox
 * can refuse to connect a microphone that runs at another rate, so then the context runs at its default rate and
 * `resample` makes the 16 kHz.
 */
function connectInput(stream: MediaStream, deps: MicrophoneDeps, prepared?: AudioContext): AudioInput {
  const connect = (options?: AudioContextOptions, ready?: AudioContext): AudioInput => {
    const ctx = ready ?? deps.createAudioContext(options);
    try {
      return { ctx, source: ctx.createMediaStreamSource(stream) };
    } catch (err) {
      void ctx.close().catch(() => undefined);
      throw err;
    }
  };
  try {
    return connect({ sampleRate: VOICE_SAMPLE_RATE }, prepared);
  } catch {
    return connect();
  }
}

/** An audio context made while the person's press is handled, for the microphone that press opens. */
export function prepareAudio(deps: Pick<MicrophoneDeps, 'createAudioContext'> = browserMicrophone): AudioContext | undefined {
  try {
    const ctx = deps.createAudioContext({ sampleRate: VOICE_SAMPLE_RATE });
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    // `connectInput` tries again, also at the default rate.
    return undefined;
  }
}

export interface OpenMicrophoneOptions {
  deviceId?: string;
  /** Hands over the context of `prepareAudio`, once. Asked only when there is a stream for it; it closes with the microphone. */
  audio?: () => AudioContext | undefined;
}

export async function openMicrophone(o: OpenMicrophoneOptions = {}, deps: MicrophoneDeps = browserMicrophone): Promise<MicrophoneStream> {
  const stream = await deps.getUserMedia({
    audio: {
      ...(o.deviceId ? { deviceId: { exact: o.deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
  let input: AudioInput | undefined;
  let proc: ScriptProcessorNode;
  try {
    input = connectInput(stream, deps, o.audio?.());
    // ScriptProcessor, not an AudioWorklet: a worklet module would need a script URL the CSP does not allow.
    proc = input.ctx.createScriptProcessor(blockSize(input.ctx.sampleRate), 1, 1);
  } catch (err) {
    // Never leave the microphone on.
    for (const t of stream.getTracks()) t.stop();
    void input?.ctx.close().catch(() => undefined);
    throw err;
  }
  const { ctx, source } = input;
  const listeners = new Set<(s: Float32Array) => void>();
  let level = 0;
  let closed = false;
  const endedListeners = new Set<() => void>();
  const tracks = stream.getTracks();
  let ended = tracks.some((t) => t.readyState === 'ended');
  const onTrackEnded = () => {
    if (closed || ended) return;
    ended = true;
    for (const cb of [...endedListeners]) cb();
  };
  for (const t of tracks) t.addEventListener('ended', onTrackEnded);
  // A suspended context delivers no audio: it can start that way, or be suspended while the microphone stays open
  // (Safari says `interrupted` when the system took the audio, as the permission question can).
  const keepRunning = () => {
    if (!closed && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => undefined);
  };
  // A browser keeps it suspended until the person clicks or presses a key in the page (the wake word starts without one).
  const page = typeof window === 'undefined' ? undefined : window;
  for (const type of ['pointerdown', 'keydown']) page?.addEventListener(type, keepRunning, { capture: true, passive: true });
  ctx.addEventListener('statechange', keepRunning);
  proc.onaudioprocess = (e) => {
    if (closed) return;
    const raw = e.inputBuffer.getChannelData(0);
    const samples = ctx.sampleRate === VOICE_SAMPLE_RATE ? raw.slice() : resample(raw, ctx.sampleRate, VOICE_SAMPLE_RATE);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]!));
    level = Math.min(1, peak);
    for (const cb of [...listeners]) cb(samples);
  };
  source.connect(proc);
  // The processor runs only when connected to the output; it writes nothing, so nothing is heard.
  proc.connect(ctx.destination);
  keepRunning();
  return {
    onAudio(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onEnded(cb) {
      if (ended && !closed) cb();
      else endedListeners.add(cb);
      return () => endedListeners.delete(cb);
    },
    get level() {
      return level;
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      endedListeners.clear();
      for (const t of tracks) t.removeEventListener('ended', onTrackEnded);
      ctx.removeEventListener('statechange', keepRunning);
      for (const type of ['pointerdown', 'keydown']) page?.removeEventListener(type, keepRunning, { capture: true });
      proc.onaudioprocess = null;
      try {
        source.disconnect();
        proc.disconnect();
      } catch {
        /* already disconnected */
      }
      void ctx.close().catch(() => undefined);
      for (const t of tracks) t.stop();
    },
  };
}

/** Linear resampling (a context that would not run at 16 kHz). */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input.slice();
  const n = Math.max(0, Math.floor((input.length * to) / from));
  const out = new Float32Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * step;
    const a = Math.floor(x);
    const b = Math.min(input.length - 1, a + 1);
    const t = x - a;
    out[i] = input[a]! * (1 - t) + input[b]! * t;
  }
  return out;
}
