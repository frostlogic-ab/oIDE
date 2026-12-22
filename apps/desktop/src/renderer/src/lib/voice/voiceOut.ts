import { create } from 'zustand';
import { ESC_TWICE_MS, pcm16ToFloat, type OideBridge, type VoiceOutEvent, type VoiceOutModelStatus } from '@oide/protocol';
import { SpeechLevelReporter } from './speechLevel';

/**
 * Voice out, the window's side (ADR 0061, wiki voice-out.md). Main synthesizes the orchestrator's lines with Kokoro
 * and sends each sentence's audio here (`voiceOut.event`, to the window the person used last); this plays them in
 * order with Web Audio, and tells main when a line has been heard (`voiceOut.played`).
 *
 * - `end`: a line failed after its first sentence and gets no more audio; it is reported once what came has played.
 * - `stop` (barge-in, "stop", Esc twice, Stop) silences it at once and drops every queued sentence.
 * - `ack`: a voice request reached the orchestrator; a short two-note earcon says it was heard.
 * - Esc twice within `ESC_TWICE_MS` while the orchestrator works or speaks: silence now, and main interrupts the turn
 *   (`orchestrator.interrupt { by: 'esc' }`). The first Esc still does what it does anywhere else.
 * - `needs-model`: a line could not be spoken because the Kokoro model is not downloaded; the orchestrator panel
 *   offers the download.
 */

export interface VoiceOutView {
  /** A line is playing or queued. */
  speaking: boolean;
  model: VoiceOutModelStatus | null;
  /** A line was not spoken for lack of the Kokoro model: the orchestrator panel offers the download. */
  needsModel: boolean;
  /** Not now on that offer: it is not offered again this session (voice setup asked first, this was the once-more). */
  declined: boolean;
  error: string | null;
}

export const useVoiceOut = create<VoiceOutView>()(() => ({ speaking: false, model: null, needsModel: false, declined: false, error: null }));

/** What the controller needs of Web Audio (a fake in tests). */
export interface AudioOut {
  readonly currentTime: number;
  /** Play `samples` at `at` (seconds, the context's clock); `onEnded` once it has played or was stopped. */
  play(samples: Float32Array, sampleRate: number, at: number, onEnded: () => void): { stop(): void; duration: number };
  /** The short "heard you" sound. */
  earcon(): void;
}

/** Web Audio, created on first use. */
export function webAudioOut(): AudioOut {
  let ctx: AudioContext | undefined;
  const context = () => {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  };
  return {
    get currentTime() {
      return ctx?.currentTime ?? 0;
    },
    play(samples, sampleRate, at, onEnded) {
      const c = context();
      const buffer = c.createBuffer(1, Math.max(1, samples.length), sampleRate);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(c.destination);
      src.onended = onEnded;
      src.start(Math.max(at, c.currentTime));
      return {
        duration: buffer.duration,
        stop: () => {
          try {
            src.stop();
          } catch {
            // Not started yet or already ended.
          }
        },
      };
    },
    earcon() {
      const c = context();
      const t = c.currentTime + 0.01;
      // Two soft rising notes, 90 ms each: heard, before the model answers.
      for (const [i, freq] of [587.33, 880].entries()) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = t + i * 0.1;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.09);
        osc.connect(gain).connect(c.destination);
        osc.start(start);
        osc.stop(start + 0.1);
      }
    },
  };
}

type Bridge = Pick<OideBridge, 'invoke' | 'on'>;

export interface VoiceOutDeps {
  bridge: Bridge;
  audio: AudioOut;
  /** The orchestrator's turn runs (Esc twice interrupts it). */
  busy(): boolean;
  /** The speaking look of the orchestrator button. */
  setSpeaking?(speaking: boolean): void;
  /** How loud it speaks right now (0..1), about every 50 ms while something plays, and 0 once it ends. */
  setLevel?(level: number): void;
  now(): number;
}

interface Playing {
  id: string;
  last: boolean;
  handle: { stop(): void };
}

export type EscResult = 'none' | 'armed' | 'interrupted';

export class VoiceOutController {
  private playing: Playing[] = [];
  /** When the next sentence starts (the context's clock): sentences play back to back. */
  private playhead = 0;
  private lastEsc = 0;
  private readonly level: SpeechLevelReporter;

  constructor(private readonly d: VoiceOutDeps) {
    this.level = new SpeechLevelReporter(() => d.audio.currentTime, d.setLevel?.bind(d));
  }

  handle(e: VoiceOutEvent): void {
    switch (e.kind) {
      case 'audio':
        return this.enqueue(e.id, e.pcm, e.sampleRate, e.last);
      case 'end':
        return this.endLine(e.id);
      case 'stop':
        return this.silence();
      case 'ack':
        return this.d.audio.earcon();
      case 'model':
        useVoiceOut.setState({ model: e.status, ...(e.status.installed ? { needsModel: false } : {}) });
        return;
      case 'needs-model':
        useVoiceOut.setState({ model: e.status, needsModel: !useVoiceOut.getState().declined });
        return;
      case 'error':
        useVoiceOut.setState({ error: e.message });
        return;
    }
  }

  /**
   * Esc: the second within `ESC_TWICE_MS`, while the orchestrator works or speaks, silences it here at once and
   * asks main to interrupt the turn. `armed`: a first Esc counted (it goes on to do what it does elsewhere).
   */
  onEscape(repeat = false): EscResult {
    if (repeat || !(this.d.busy() || this.playing.length > 0)) return 'none';
    const now = this.d.now();
    if (this.lastEsc && now - this.lastEsc <= ESC_TWICE_MS) {
      this.lastEsc = 0;
      this.silence();
      void this.d.bridge.invoke('orchestrator.interrupt', { by: 'esc' }).catch(() => undefined);
      return 'interrupted';
    }
    this.lastEsc = now;
    return 'armed';
  }

  /** An Esc that belonged to something else (a dialog, an editor): the next Esc starts a new pair. */
  resetEscape(): void {
    this.lastEsc = 0;
  }

  /** Stop playing now and drop every queued sentence (main drops its own lines when it stops). */
  silence(): void {
    const was = this.playing;
    this.playing = [];
    this.playhead = 0;
    for (const p of was) p.handle.stop();
    this.level.stop();
    if (was.length) this.setSpeaking(false);
  }

  async downloadModel(): Promise<void> {
    const status = await this.d.bridge.invoke('voiceOut.downloadModel', undefined);
    useVoiceOut.setState({ model: status.model, error: null });
  }

  async cancelDownload(): Promise<void> {
    const status = await this.d.bridge.invoke('voiceOut.cancelDownload', undefined);
    useVoiceOut.setState({ model: status.model });
  }

  dismissModelPrompt(): void {
    useVoiceOut.setState({ needsModel: false, declined: true });
  }

  dispose(): void {
    this.silence();
  }

  private enqueue(id: string, pcm: string, sampleRate: number, last: boolean): void {
    const samples = pcm16ToFloat(base64Bytes(pcm));
    const at = Math.max(this.playhead, this.d.audio.currentTime);
    const entry: Playing = { id, last, handle: { stop: () => undefined } };
    const started = this.d.audio.play(samples, sampleRate, at, () => this.ended(entry));
    entry.handle = started;
    this.playhead = at + started.duration;
    this.playing.push(entry);
    if (this.playing.length === 1) this.setSpeaking(true);
    this.level.add(samples, sampleRate, at);
  }

  /** No more audio for this line: its last queued sentence reports it, or this does when none is left. */
  private endLine(id: string): void {
    const queued = this.playing.findLast((p) => p.id === id);
    if (queued) queued.last = true;
    else this.reportPlayed(id);
  }

  private reportPlayed(id: string): void {
    void this.d.bridge.invoke('voiceOut.played', { id }).catch(() => undefined);
  }

  private ended(entry: Playing): void {
    const i = this.playing.indexOf(entry);
    // Already silenced: main dropped the line itself.
    if (i < 0) return;
    this.playing.splice(i, 1);
    if (entry.last) this.reportPlayed(entry.id);
    if (!this.playing.length) {
      this.playhead = 0;
      this.level.stop();
      this.setSpeaking(false);
    }
  }

  private setSpeaking(speaking: boolean): void {
    useVoiceOut.setState({ speaking });
    this.d.setSpeaking?.(speaking);
  }
}

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Where Esc has its own job: an editor, a terminal, a dialog, a menu or a list box. */
const OWN_ESCAPE = '.monaco-editor, .xterm, [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [role="combobox"]';

/**
 * Whether a window-level Esc counts toward Esc twice: not one something already handled (`defaultPrevented`), and not
 * one pressed in an editor, a terminal, a dialog or a menu, where Esc closes or cancels something of its own. The
 * orchestrator panel counts its own presses.
 */
export function escapeCounts(e: Pick<KeyboardEvent, 'defaultPrevented' | 'target'>): boolean {
  if (e.defaultPrevented) return false;
  const t = e.target as { closest?: (selector: string) => unknown } | null;
  return !(t && typeof t.closest === 'function' && t.closest(OWN_ESCAPE));
}

/** The window's one controller, once connected (`connectVoiceOut`). */
export let voiceOut: VoiceOutController | null = null;

/** Connect the window's voice out: main's events, and Esc twice on the window. Returns the disconnect. */
export function connectVoiceOut(d: VoiceOutDeps): () => void {
  const c = new VoiceOutController(d);
  voiceOut = c;
  const off = d.bridge.on('voiceOut.event', (e) => c.handle(e));
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Closing a menu, then a dialog, is not Esc twice: such an Esc also breaks a pair.
    if (!escapeCounts(e)) return c.resetEscape();
    if (c.onEscape(e.repeat) === 'interrupted') e.preventDefault();
  };
  // Bubble phase: an element that handles Esc itself and stops it (the orchestrator panel) keeps it.
  window.addEventListener('keydown', onKey);
  void d.bridge
    .invoke('voiceOut.status', undefined)
    .then((s) => useVoiceOut.setState({ model: s.model }))
    .catch(() => undefined);
  return () => {
    window.removeEventListener('keydown', onKey);
    off();
    c.dispose();
    if (voiceOut === c) voiceOut = null;
  };
}
