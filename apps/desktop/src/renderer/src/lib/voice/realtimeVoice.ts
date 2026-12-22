import { create } from 'zustand';
import { realtimeFallbackMessage, type OideBridge, type RealtimeVoiceEvent } from '@oide/protocol';
import { SpeechLevelReporter } from './speechLevel';

/**
 * The cloud realtime voice, the window's side (ADR 0059 Decision 10, wiki realtime-voice.md): main holds the
 * connection to OpenAI Realtime or Gemini Live; the window only plays the model's voice (`realtime.event` `audio`, in
 * order, with no gap), stops it at once on barge-in or Esc (`audio-stop`), and shows a toast when the cloud voice falls
 * back to local voice. No audio is kept. `speak-locally` lines (the fallback's line, a reply the cloud voice could not
 * say) are said with one of the system's on-device voices (`speechSynthesis`, `localService` voices only), until voice
 * out's Kokoro takes them over.
 */

/** The cloud voice is connected (or opening) or still playing: Esc twice anywhere in the window stops it. */
export const useRealtimeVoice = create<{ active: boolean }>()(() => ({ active: false }));

/** Say a line with an on-device system voice; nothing when the system has none (never a network voice). */
export function speakOnDevice(text: string): void {
  const synth = globalThis.speechSynthesis as SpeechSynthesis | undefined;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  const local = synth.getVoices().filter((v) => v.localService);
  const lang = (globalThis.navigator?.language ?? 'en').slice(0, 2);
  const voice = local.find((v) => v.lang.startsWith(lang)) ?? local[0];
  if (!voice) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  synth.speak(u);
}

function hushOnDevice(): void {
  (globalThis.speechSynthesis as SpeechSynthesis | undefined)?.cancel();
}

/** The parts of Web Audio the player uses (tests pass a fake). */
export interface PlayerAudio {
  readonly currentTime: number;
  createBuffer(channels: number, length: number, rate: number): { getChannelData(channel: number): Float32Array; readonly duration: number };
  createBufferSource(): {
    buffer: unknown;
    connect(dest: unknown): unknown;
    start(when: number): void;
    stop(): void;
    onended: (() => void) | null;
  };
  readonly destination: unknown;
  resume?(): Promise<void>;
}

export interface RealtimeVoiceDeps {
  bridge: Pick<OideBridge, 'on'>;
  /** The audio output (lazily: an AudioContext is only made when the model first speaks). */
  audio(): PlayerAudio;
  toast(message: string): void;
  /** Say a line with local voice (default: an on-device system voice). */
  say?(text: string): void;
  /** Stop that local line (Esc twice). */
  hush?(): void;
  /** The model is speaking (true) or stopped (false): the orchestrator button's speaking look. */
  speaking?(on: boolean): void;
  /** How loud it speaks right now (0..1), about every 50 ms while something plays, and 0 once it ends. */
  level?(level: number): void;
}

/** Signed 16-bit little-endian PCM (base64) to samples in [-1, 1]. */
export function pcmToSamples(b64: string): Float32Array {
  const bin = atob(b64);
  const n = Math.floor(bin.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 0x8000;
  }
  return out;
}

export class RealtimeVoicePlayer {
  private out: PlayerAudio | undefined;
  /** When the queued audio ends (the output's clock). */
  private at = 0;
  private readonly playing = new Set<ReturnType<PlayerAudio['createBufferSource']>>();
  private connected = false;
  private readonly level: SpeechLevelReporter;

  constructor(private readonly d: RealtimeVoiceDeps) {
    this.level = new SpeechLevelReporter(() => this.out?.currentTime ?? 0, d.level?.bind(d));
  }

  connect(): () => void {
    const off = this.d.bridge.on('realtime.event', (e) => this.onEvent(e));
    return () => {
      off();
      this.stop();
    };
  }

  onEvent(e: RealtimeVoiceEvent): void {
    switch (e.kind) {
      case 'audio':
        return this.play(e.pcm, e.rate);
      case 'audio-stop':
        this.d.hush?.();
        return this.stop();
      case 'fallback':
        this.d.toast(realtimeFallbackMessage(e.provider, e.reason).toast);
        return;
      case 'speak-locally':
        this.d.say?.(e.text);
        return;
      case 'connection':
        this.connected = e.state !== 'closed';
        if (e.state === 'closed' && !this.playing.size) this.d.speaking?.(false);
        this.syncActive();
        return;
    }
  }

  private syncActive(): void {
    const active = this.connected || this.playing.size > 0;
    if (useRealtimeVoice.getState().active !== active) useRealtimeVoice.setState({ active });
  }

  private play(pcm: string, rate: number): void {
    const samples = pcmToSamples(pcm);
    if (!samples.length) return;
    this.out ??= this.d.audio();
    const out = this.out;
    void out.resume?.().catch(() => undefined);
    const buffer = out.createBuffer(1, samples.length, rate);
    buffer.getChannelData(0).set(samples);
    const src = out.createBufferSource();
    src.buffer = buffer;
    src.connect(out.destination);
    // Chunks play back to back; after a gap, start now (with a little headroom so the first chunk is not cut).
    const start = Math.max(this.at, out.currentTime + 0.03);
    src.start(start);
    this.at = start + buffer.duration;
    this.playing.add(src);
    if (this.playing.size === 1) this.d.speaking?.(true);
    this.level.add(samples, rate, start);
    this.syncActive();
    src.onended = () => {
      this.playing.delete(src);
      if (!this.playing.size) {
        this.level.stop();
        this.d.speaking?.(false);
      }
      this.syncActive();
    };
  }

  /** Barge-in or Esc: everything queued stops now. */
  stop(): void {
    for (const src of this.playing) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* not started yet */
      }
    }
    const was = this.playing.size > 0;
    this.playing.clear();
    this.at = 0;
    this.level.stop();
    if (was) this.d.speaking?.(false);
    this.syncActive();
  }
}

/** The window's player (the voice pill host mounts it with `connectRealtimeVoice`). */
export function connectRealtimeVoice(d: Omit<RealtimeVoiceDeps, 'audio'> & Partial<Pick<RealtimeVoiceDeps, 'audio'>>): () => void {
  const player = new RealtimeVoicePlayer({ audio: () => new AudioContext() as unknown as PlayerAudio, say: speakOnDevice, hush: hushOnDevice, ...d });
  return player.connect();
}
