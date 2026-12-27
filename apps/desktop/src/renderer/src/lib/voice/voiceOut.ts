import { create } from 'zustand';
import { ESC_TWICE_MS, pcm16ToFloat, type OideBridge, type VoiceOutEvent, type VoiceOutModelStatus } from '@oide/protocol';
import { isWebMode } from '../web/bridge';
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
 * - Web mode: the browser may block sound until the person clicks or presses a key (`browserAudioOut`). A line it blocks
 *   is dropped, never played later, and `blocked` says so on screen.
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
  /** Whether main can speak at all (`voiceOut.status`); null before it said so. */
  available: boolean | null;
  /** Web mode: the browser blocked the sound of a reply, until the person clicks or presses a key in the page. */
  blocked: boolean;
}

export const useVoiceOut = create<VoiceOutView>()(() => ({ speaking: false, model: null, needsModel: false, declined: false, error: null, available: null, blocked: false }));

/** Whether replies can be spoken here. Before main said so: yes on the desktop, no in the browser. */
export function useVoiceOutAvailable(): boolean {
  return useVoiceOut((s) => s.available ?? !isWebMode());
}

/**
 * Whether the browser lets sound out now: `starting` (asked, not answered yet) becomes `ready` or `blocked` within
 * `OUTPUT_WAIT_MS`.
 */
export type OutputState = 'ready' | 'starting' | 'blocked';

/** What the controller needs of Web Audio (a fake in tests). */
export interface AudioOut {
  readonly currentTime: number;
  /** Play `samples` at `at` (seconds, the context's clock); `onEnded` once it has played or was stopped. */
  play(samples: Float32Array, sampleRate: number, at: number, onEnded: () => void): { stop(): void; duration: number };
  /** The short "heard you" sound. */
  earcon(): void;
  /** Web mode: ask for the output and say where it stands. Absent on the desktop, where sound is always allowed. */
  output?(): OutputState;
  /** Web mode: the output changed to `ready` or `blocked`. Returns the unsubscribe. */
  onOutput?(fn: (state: OutputState) => void): () => void;
}

/** How long a browser gets to start its audio output before its sound counts as blocked (a slow device takes a while). */
export const OUTPUT_WAIT_MS = 1_500;

/** A key press on a button or link turns into a click, which counts instead (the button may go away once sound is on). */
const CLICKS = 'button, a, [role="button"]';

/**
 * Web Audio in a browser tab. Browsers keep an AudioContext suspended until the person clicks or presses a key in the
 * page (autoplay rules), so the first such input starts it, and any later one starts it again if the browser suspended it.
 */
export function browserAudioOut(): AudioOut & { dispose(): void } {
  const listeners = new Set<(state: OutputState) => void>();
  let ctx: AudioContext | undefined;
  let state: OutputState | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (next: OutputState) => {
    if (next !== 'starting') clearTimeout(timer);
    if (next === state) return;
    state = next;
    if (next !== 'starting') for (const fn of [...listeners]) fn(next);
  };
  const context = () => {
    if (!ctx) {
      const c = new AudioContext();
      ctx = c;
      c.addEventListener('statechange', () => set(c.state === 'running' ? 'ready' : 'blocked'));
    }
    return ctx;
  };
  /** Start the output; without an input the browser may leave it suspended, and never answer. */
  const start = () => {
    try {
      const c = context();
      if (c.state === 'running') return set('ready');
      void c.resume().catch(() => undefined);
    } catch {
      // No audio here at all.
      set('blocked');
    }
  };
  const onInput = (e: Event) => {
    if (e.type === 'keydown' && ['Enter', ' '].includes((e as KeyboardEvent).key) && (e.target as Element | null)?.closest?.(CLICKS)) return;
    if (ctx?.state !== 'running') start();
  };
  window.addEventListener('click', onInput, { capture: true });
  window.addEventListener('keydown', onInput, { capture: true });
  return {
    ...webAudioOut(context),
    // Not spread: the clock is read each time.
    get currentTime() {
      return ctx?.currentTime ?? 0;
    },
    output() {
      if (state === undefined) {
        set('starting');
        timer = setTimeout(() => set('blocked'), OUTPUT_WAIT_MS);
        start();
      } else if (ctx?.state === 'running') set('ready');
      return state!;
    },
    onOutput(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      clearTimeout(timer);
      window.removeEventListener('click', onInput, { capture: true });
      window.removeEventListener('keydown', onInput, { capture: true });
      void ctx?.close().catch(() => undefined);
    },
  };
}

let shared: { out: ReturnType<typeof browserAudioOut>; users: number } | undefined;

/** The page's one `browserAudioOut`, for spoken replies and the cloud voice alike: one input turns on both. */
export function sharedBrowserAudioOut(): { out: AudioOut; release(): void } {
  const s = (shared ??= { out: browserAudioOut(), users: 0 });
  s.users++;
  let released = false;
  return {
    out: s.out,
    release() {
      if (released) return;
      released = true;
      if (--s.users) return;
      s.out.dispose();
      if (shared === s) shared = undefined;
    },
  };
}

/** Web Audio, created on first use. */
export function webAudioOut(open?: () => AudioContext): AudioOut {
  let ctx: AudioContext | undefined;
  const context = () => {
    if (open) return open();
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
  /** Web mode: what came while the browser's output starts; played, or dropped when it turns out blocked. */
  private waiting: Array<Extract<VoiceOutEvent, { kind: 'audio' | 'end' }>> = [];
  /** Web mode: a line that was dropped before its end came: the rest of it is dropped too, even once sound is on. */
  private dropping: string | null = null;
  private readonly offOutput: (() => void) | undefined;

  constructor(private readonly d: VoiceOutDeps) {
    this.level = new SpeechLevelReporter(() => d.audio.currentTime, d.setLevel?.bind(d));
    this.offOutput = d.audio.onOutput?.((state) => this.outputChanged(state));
  }

  handle(e: VoiceOutEvent): void {
    switch (e.kind) {
      case 'audio':
      case 'end':
        return this.line(e);
      case 'stop':
        return this.silence();
      case 'ack':
        // A sound the browser blocks would come later, out of place.
        if ((this.d.audio.output?.() ?? 'ready') === 'ready') this.d.audio.earcon();
        return;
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
    this.waiting = [];
    this.dropping = null;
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
    this.offOutput?.();
    this.silence();
  }

  /** A line's audio or its early end: played, kept while the browser's output starts, or dropped while it is blocked. */
  private line(e: Extract<VoiceOutEvent, { kind: 'audio' | 'end' }>): void {
    if (e.id === this.dropping) return this.drop(e);
    const output = this.d.audio.output?.() ?? 'ready';
    if (output === 'starting') this.waiting.push(e);
    else if (output === 'blocked') this.drop(e);
    else if (e.kind === 'audio') this.enqueue(e.id, e.pcm, e.sampleRate, e.last);
    else this.endLine(e.id);
  }

  /**
   * The browser blocks sound: this part of a line is never played, not later either, and the page says how to turn sound
   * on. At the line's end main is told that it is over, so it does not count as speaking.
   */
  private drop(e: Extract<VoiceOutEvent, { kind: 'audio' | 'end' }>): void {
    const over = e.kind === 'end' || e.last;
    this.dropping = over ? null : e.id;
    if (over) this.reportPlayed(e.id);
    // Sound that came on meanwhile needs no notice.
    if (this.d.audio.output?.() !== 'ready') useVoiceOut.setState({ blocked: true });
  }

  private outputChanged(state: OutputState): void {
    const waiting = this.waiting;
    this.waiting = [];
    if (state === 'ready') useVoiceOut.setState({ blocked: false });
    // The browser suspended the output while a line played: its sentences would never end.
    else if (this.playing.length) {
      const cut = this.playing;
      this.silence();
      for (const p of cut) if (p.last) this.reportPlayed(p.id);
      const open = cut.at(-1)!;
      if (!open.last) this.dropping = open.id;
      useVoiceOut.setState({ blocked: true });
    }
    for (const e of waiting) this.line(e);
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
    .then((s) => useVoiceOut.setState({ model: s.model, available: s.available }))
    .catch(() => undefined);
  return () => {
    window.removeEventListener('keydown', onKey);
    off();
    c.dispose();
    if (voiceOut === c) voiceOut = null;
  };
}
