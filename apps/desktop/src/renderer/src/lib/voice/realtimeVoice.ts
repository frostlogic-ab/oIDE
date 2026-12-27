import { create } from 'zustand';
import { realtimeFallbackMessage, type OideBridge, type RealtimeVoiceEvent } from '@oide/protocol';
import { onWebConnectionChange } from '../web/bridge';
import { SpeechLevelReporter } from './speechLevel';
import { sharedBrowserAudioOut, useVoiceOut, webAudioOut, type AudioOut, type OutputState } from './voiceOut';

/**
 * The cloud realtime voice, the window's side (ADR 0059 Decision 10, wiki realtime-voice.md): main holds the
 * connection to OpenAI Realtime or Gemini Live; the window only plays the model's voice (`realtime.event` `audio`, in
 * order, with no gap), stops it at once on barge-in or Esc (`audio-stop`), and shows a toast when the cloud voice falls
 * back to local voice. No audio is kept. `speak-locally` lines (the fallback's line, a reply the cloud voice could not
 * say) are said with one of the system's on-device voices (`speechSynthesis`, `localService` voices only), until voice
 * out's Kokoro takes them over.
 *
 * Main sends all of it to one window only: the one (in web mode the browser tab) that holds the voice session. In web mode
 * the sound goes through the page's one audio output (`sharedBrowserAudioOut`), which the person's first input turns on;
 * what the browser blocks is dropped, not played later, and the page says so (`useVoiceOut.blocked`).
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

export interface RealtimeVoiceDeps {
  bridge: Pick<OideBridge, 'on'>;
  audio: AudioOut;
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
  /** When the queued audio ends (the output's clock). */
  private at = 0;
  private readonly playing = new Set<{ stop(): void }>();
  /** Web mode: what came while the browser's output starts. */
  private waiting: Array<Extract<RealtimeVoiceEvent, { kind: 'audio' }>> = [];
  private connected = false;
  private readonly level: SpeechLevelReporter;

  constructor(private readonly d: RealtimeVoiceDeps) {
    this.level = new SpeechLevelReporter(() => d.audio.currentTime, d.level?.bind(d));
  }

  connect(): () => void {
    const off = this.d.bridge.on('realtime.event', (e) => this.onEvent(e));
    const offOutput = this.d.audio.onOutput?.((state) => this.outputChanged(state));
    return () => {
      off();
      offOutput?.();
      this.stop();
    };
  }

  onEvent(e: RealtimeVoiceEvent): void {
    switch (e.kind) {
      case 'audio':
        return this.sound(e);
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

  /** Web mode: this tab's event stream dropped. The server closed the provider's connection and cannot say so here. */
  disconnected(): void {
    this.connected = false;
    this.stop();
  }

  private syncActive(): void {
    const active = this.connected || this.playing.size > 0;
    if (useRealtimeVoice.getState().active !== active) useRealtimeVoice.setState({ active });
  }

  /** Played, kept while the browser's output starts, or dropped while the browser blocks it. */
  private sound(e: Extract<RealtimeVoiceEvent, { kind: 'audio' }>): void {
    const output = this.d.audio.output?.() ?? 'ready';
    if (output === 'starting') this.waiting.push(e);
    else if (output === 'blocked') useVoiceOut.setState({ blocked: true });
    else this.play(e.pcm, e.rate);
  }

  private outputChanged(state: OutputState): void {
    const waiting = this.waiting;
    this.waiting = [];
    if (state === 'ready') useVoiceOut.setState({ blocked: false });
    // The browser suspended the output while it played: that sound would go on at some later time.
    else if (this.playing.size) {
      this.stop();
      useVoiceOut.setState({ blocked: true });
    }
    for (const e of waiting) this.sound(e);
  }

  private play(pcm: string, rate: number): void {
    const samples = pcmToSamples(pcm);
    if (!samples.length) return;
    // Chunks play back to back; after a gap, start now (with a little headroom so the first chunk is not cut).
    const start = Math.max(this.at, this.d.audio.currentTime + 0.03);
    const entry = { stop: () => {} };
    const { stop, duration } = this.d.audio.play(samples, rate, start, () => this.ended(entry));
    entry.stop = stop;
    this.at = start + duration;
    this.playing.add(entry);
    if (this.playing.size === 1) this.d.speaking?.(true);
    this.level.add(samples, rate, start);
    this.syncActive();
  }

  private ended(entry: { stop(): void }): void {
    // Already stopped.
    if (!this.playing.delete(entry)) return;
    if (!this.playing.size) {
      this.level.stop();
      this.d.speaking?.(false);
    }
    this.syncActive();
  }

  /** Barge-in or Esc: everything queued stops now. */
  stop(): void {
    const was = [...this.playing];
    this.playing.clear();
    this.waiting = [];
    this.at = 0;
    for (const p of was) p.stop();
    this.level.stop();
    if (was.length) this.d.speaking?.(false);
    this.syncActive();
  }
}

/** The window's player (the voice pill host mounts it). `web`: the window is a browser tab of the oIDE server. */
export function connectRealtimeVoice({ web, ...d }: Omit<RealtimeVoiceDeps, 'audio'> & { web: boolean }): () => void {
  const browser = web ? sharedBrowserAudioOut() : undefined;
  const player = new RealtimeVoicePlayer({ audio: browser?.out ?? webAudioOut(), say: speakOnDevice, hush: hushOnDevice, ...d });
  const off = player.connect();
  // Chromium loads its voices on the first ask: a fallback's line would find none.
  (globalThis.speechSynthesis as SpeechSynthesis | undefined)?.getVoices();
  const offConnection = onWebConnectionChange((s) => {
    if (s === 'interrupted' || s === 'offline') player.disconnected();
  });
  return () => {
    offConnection();
    off();
    browser?.release();
  };
}
