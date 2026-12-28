import {
  firstSentences,
  floatToPcm16,
  KOKORO_SPEAKER_IDS,
  REPLY_SENTENCES,
  splitSentences,
  voiceAccent,
  type OrchestratorSettings,
  type VoiceOutEvent,
  type VoiceOutModelStatus,
  type VoiceOutStatus,
  type VoiceOutStopReason,
} from '@oide/protocol';
import type { BrowserTab } from '../context.js';
import { speakableText, withoutInternalIds, type LexiconAccent } from './kokoro-text.js';
import type { KokoroPaths, Synthesizer } from './kokoro.js';
import { latencyBucket, type LatencyBucket } from './voice-in.js';

/**
 * Voice out (ADR 0061, wiki voice-out.md): main's side of the orchestrator speaking. Lines come from its `say` tool
 * and from the final reply of each turn (its first two sentences, when `speakReplies` is on). They are spoken one
 * after another, in the order they came: each loses oIDE's internal ids (`withoutInternalIds`, before the cloud voice
 * gets it too), is made speakable (`speakableText`), cut into sentences, synthesized
 * sentence by sentence in the voice helper (Kokoro, Settings › Orchestrator's voice and speed), and each sentence's
 * audio goes to the window the person used last as soon as it is ready, which plays it in order.
 *
 * `stop(reason)` drops every waiting line and the one being made, and tells the window to stop playing at once: when
 * the person speaks over it (`bargeIn`, voice activity in a voice session), says "stop" or "cancel", presses Esc twice
 * or Stop, or pauses notifications. While they are paused (`paused`, read at each line) nothing is said, no earcon
 * plays and no model download is offered. Nothing is stored: audio lives in memory until the window has it.
 *
 * Web mode (`activeTab`): a line belongs to one browser tab, the one used last when its first sentence is ready. While a
 * line still plays in another tab the next one waits, so two tabs never speak at once. A tab that closes or drops ends
 * its lines; one that never reports back holds the next line only until its audio must be over (`TAB_GRACE_MS`).
 */

export type VoiceOutSource = 'say' | 'reply';
export type VoiceOutLineOutcome = 'played' | 'stopped' | 'needs-model' | 'failed';

/** What the person sees when a line fails; the engine's own reason goes to the log only. */
export const VOICE_FAILED_MESSAGE = "The voice could not speak. Replies are still shown in the orchestrator's panel.";

/** What `check` makes: one short word, never played. */
const CHECK_TEXT = 'Ready.';

/** Web mode: how long past the end of a tab's audio another tab's line still waits for its `played`. */
export const TAB_GRACE_MS = 5_000;

/** Why a line is not spoken (the `say` tool tells the orchestrator). */
export type NotSpoken = 'paused' | 'no-voice' | 'cloud-voice' | 'unavailable' | 'needs-model' | 'only-ids';

export interface VoiceOutDeps {
  settings(): OrchestratorSettings;
  model: {
    isInstalled(): Promise<boolean>;
    paths(): KokoroPaths;
    status(): Promise<VoiceOutModelStatus>;
    /** The download under way (voice setup), if any: a reply that comes meanwhile is spoken when it ends. */
    downloading?(): Promise<void> | undefined;
  };
  /** The voice helper with Kokoro loaded for this accent. */
  synthesizer(paths: KokoroPaths, accent: LexiconAccent): Promise<Synthesizer>;
  /** `voiceOut.event` to the window the person used last. */
  emit(e: VoiceOutEvent): void;
  /** Web mode: the connected browser tab used last, or null when none is. Absent on the desktop: `emit` picks the window. */
  activeTab?(): BrowserTab | null;
  /** False where oIDE cannot speak. */
  available?(): boolean;
  /** Notifications are paused (Do not disturb): nothing is said aloud. Read at each line, so it ends by itself. */
  paused?(): boolean;
  trackLine?(props: { source: VoiceOutSource; outcome: VoiceOutLineOutcome; latency: LatencyBucket }): void;
  trackStop?(props: { by: VoiceOutStopReason }): void;
  log?(message: string, detail?: unknown): void;
  /** A cloud realtime voice mode: the cloud voice says the line in its own words when it is connected (true). */
  relay?(text: string): boolean;
  now?(): number;
}

interface Line {
  id: string;
  text: string;
  source: VoiceOutSource;
  queuedAt: number;
  /** When its first sentence's audio went out. */
  firstAudioAt?: number;
  /** It failed after its first sentence and was tracked as that: the window still plays what it got. */
  failed?: boolean;
  /** Web mode: the browser tab that plays it, from its first sentence on. */
  tab?: BrowserTab;
  /** That tab closed or dropped: the line has ended. */
  tabGone?: boolean;
}

export class VoiceOutService {
  private queue: Line[] = [];
  /** The line being synthesized now. */
  private current: Line | undefined;
  /** Lines whose audio went to the window and that it has not finished playing. */
  private readonly playing = new Map<string, Line>();
  /** Bumped by every stop: work for an older generation is dropped. */
  private gen = 0;
  private pumping = false;
  /** The person was told that the voice fails: not again until a line has been synthesized to its end. */
  private failureShown = false;
  private nextId = 1;
  private disposed = false;
  /** Web mode: when the audio sent so far has played, if its tab started at once. */
  private playsUntil = 0;
  /** Web mode: a line that waits for another tab's looks again (one was played, stopped, or its tab went). */
  private wake: (() => void) | undefined;
  private readonly watchedTabs = new WeakSet<BrowserTab>();
  /** Bumped when a new turn starts (`turnStarted`): a reply held for the model is spoken only if none did. */
  private turn = 0;
  /** A reply that came while the Kokoro model downloaded: spoken when it is ready, unless a newer turn started. */
  private held: { words: string; turn: number } | undefined;

  constructor(private readonly d: VoiceOutDeps) {}

  /** A line is being made, waits, or plays. */
  get speaking(): boolean {
    return this.queue.length > 0 || !!this.current || this.playing.size > 0;
  }

  async status(): Promise<VoiceOutStatus> {
    return { available: this.d.available?.() ?? true, model: await this.d.model.status(), speaking: this.speaking };
  }

  /**
   * The orchestrator's `say { text }`: queue a short line behind the ones before it. Answers whether it will be
   * spoken, and why not when it will not. `from: 'oide'`: a line oIDE adds to something on the screen (a countdown, a
   * dialog's question). With Speak replies off nobody asked for a voice, so for want of the model it offers no download.
   */
  async say(line: string, from: 'orchestrator' | 'oide' = 'orchestrator'): Promise<{ spoken: boolean; reason?: NotSpoken }> {
    if (this.paused()) return { spoken: false, reason: 'paused' };
    const text = withoutInternalIds(line);
    if (!text) return { spoken: false, reason: 'only-ids' };
    const why = this.notSpoken();
    // A cloud realtime voice says it in its own words while it is connected (wiki realtime-voice.md).
    if (why === 'cloud-voice' && this.d.relay?.(text)) return { spoken: true };
    if (why) return { spoken: false, reason: why };
    const installed = await this.d.model.isInstalled();
    // A pause may have started meanwhile: its stop did not see this line yet.
    if (this.paused()) return { spoken: false, reason: 'paused' };
    if (!installed) {
      // While it downloads (voice setup) the progress line is already showing: no second offer.
      if (!this.d.model.downloading?.()) await this.offerModel('say', from === 'orchestrator' || this.d.settings().speakReplies);
      return { spoken: false, reason: 'needs-model' };
    }
    this.enqueue(text, 'say');
    return { spoken: true };
  }

  /** The final reply of a turn: its first sentences are spoken when Settings › Orchestrator › Speak replies is on. */
  async reply(text: string): Promise<void> {
    if (!this.d.settings().speakReplies || this.paused() || this.notSpoken()) return;
    const words = firstSentences(withoutInternalIds(text), REPLY_SENTENCES);
    if (!words) return;
    const installed = await this.d.model.isInstalled();
    if (this.paused()) return;
    if (!installed) {
      const download = this.d.model.downloading?.();
      if (!download) return void (await this.offerModel('reply'));
      // The model is downloading (voice setup): this reply is spoken once it is ready, if no newer turn started.
      const held = { words, turn: this.turn };
      this.held = held;
      download.then(
        () => this.speakHeld(held),
        () => this.held === held && (this.held = undefined),
      );
      return;
    }
    this.enqueue(words, 'reply');
  }

  /** The orchestrator started a new turn: a reply still held for the model is no longer the latest one. */
  turnStarted(): void {
    this.turn++;
    this.held = undefined;
  }

  /** A voice request reached the orchestrator: the window plays its short "heard you" earcon. */
  ack(): void {
    if (this.d.available?.() === false || this.paused()) return;
    this.d.emit({ kind: 'ack' });
  }

  /** The person started speaking in a voice session: stop talking at once and let them be heard. */
  bargeIn(): boolean {
    return this.stop('barge-in');
  }

  /** Stop speaking now: every waiting line and the one being made are dropped. True when something was spoken. */
  stop(reason: VoiceOutStopReason): boolean {
    const was = this.speaking;
    this.gen++;
    this.held = undefined;
    // The line being made may already be playing its first sentences: count it once.
    const dropped = new Set([...this.queue, ...(this.current ? [this.current] : []), ...this.playing.values()]);
    this.queue = [];
    this.current = undefined;
    this.playing.clear();
    this.wake?.();
    if (!was) return false;
    for (const l of dropped) if (!l.failed) this.trackLine(l, 'stopped');
    this.d.emit({ kind: 'stop', reason });
    this.d.trackStop?.({ by: reason });
    return true;
  }

  /** The window finished playing a line (`voiceOut.played`). */
  played(id: string): void {
    const l = this.playing.get(id);
    if (!l) return;
    this.playing.delete(id);
    if (!l.failed) this.trackLine(l, 'played');
    this.wake?.();
  }

  /** Load the voice ahead of the first line (the orchestrator started), so the first line is not slowed by it. */
  async prewarm(): Promise<void> {
    const v = this.d.settings().voice;
    if (this.notSpoken() || !v || !(await this.d.model.isInstalled())) return;
    await this.d.synthesizer(this.d.model.paths(), voiceAccent(v.id)).catch((err: unknown) => this.d.log?.('voice prewarm failed', (err as Error).message));
  }

  /**
   * Make a very short piece of audio with the picked voice and speed, and throw when that fails or gives no samples:
   * a voice can load and still not speak (voice setup asks before it says "Voice is ready"). Nothing is played, sent to
   * the window or tracked. Does nothing when this computer's voice is not used (no voice picked, a cloud voice).
   */
  async check(): Promise<void> {
    const v = this.d.settings().voice;
    if (this.notSpoken() || !v) return;
    const synth = await this.d.synthesizer(this.d.model.paths(), voiceAccent(v.id));
    const out = await synth.synthesize(CHECK_TEXT, KOKORO_SPEAKER_IDS[v.id], v.speed);
    if (!out.samples.length) throw new Error('The voice made no audio.');
  }

  dispose(): void {
    this.disposed = true;
    this.gen++;
    this.held = undefined;
    this.queue = [];
    this.current = undefined;
    this.playing.clear();
    this.wake?.();
  }

  // ------------------------------------------------------------------ internals

  /** Not part of `notSpoken()`: `prewarm` and `check` still load and test the voice during a pause. */
  private paused(): boolean {
    return this.d.paused?.() === true;
  }

  private notSpoken(): NotSpoken | undefined {
    if (this.disposed || this.d.available?.() === false) return 'unavailable';
    const o = this.d.settings();
    // A cloud realtime voice speaks for itself (its card hands it the lines).
    if (o.voiceMode !== 'local') return 'cloud-voice';
    if (!o.voice) return 'no-voice';
    return undefined;
  }

  private speakHeld(held: { words: string; turn: number }): void {
    if (this.held !== held) return;
    this.held = undefined;
    if (held.turn !== this.turn || this.paused() || this.notSpoken() || !this.d.settings().speakReplies) return;
    this.enqueue(held.words, 'reply');
  }

  private async offerModel(source: VoiceOutSource, offer = true): Promise<void> {
    this.trackLine({ id: '', text: '', source, queuedAt: this.now() }, 'needs-model');
    if (offer) this.d.emit({ kind: 'needs-model', status: await this.d.model.status() });
  }

  private enqueue(text: string, source: VoiceOutSource): void {
    this.queue.push({ id: `s${(this.nextId++).toString(36)}`, text, source, queuedAt: this.now() });
    void this.pump();
  }

  /** Speak the waiting lines one after another, in order. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.disposed) {
        const line = this.queue.shift()!;
        this.current = line;
        const gen = this.gen;
        try {
          await this.speak(line, gen);
        } catch (err) {
          if (gen !== this.gen) continue;
          this.d.log?.('voice line failed', (err as Error)?.message ?? err);
          if (!this.failureShown) this.d.emit({ kind: 'error', message: VOICE_FAILED_MESSAGE });
          this.failureShown = true;
          this.trackLine(line, 'failed');
          // Its first sentences may still play: it counts as speaking, so a stop silences them, until the window is done.
          if (this.playing.has(line.id)) {
            line.failed = true;
            this.send(line, { kind: 'end', id: line.id });
          }
        } finally {
          if (this.current === line) this.current = undefined;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async speak(line: Line, gen: number): Promise<void> {
    const voice = this.d.settings().voice;
    if (!voice) return;
    const sentences = splitSentences(speakableText(line.text));
    if (!sentences.length) return;
    // Web mode with no tab open: nobody would hear it, now or later.
    if (this.d.activeTab && !this.d.activeTab()) return;
    const synth = await this.d.synthesizer(this.d.model.paths(), voiceAccent(voice.id));
    for (let i = 0; i < sentences.length; i++) {
      // Settings may change between sentences: each uses the voice and speed of the moment.
      const v = this.d.settings().voice ?? voice;
      const out = await synth.synthesize(sentences[i]!, KOKORO_SPEAKER_IDS[v.id], v.speed);
      const over = () => gen !== this.gen || this.disposed || line.tabGone;
      if (over()) return;
      // A stop can come while it waits for its tab.
      if (i === 0 && (!(await this.takeTab(line, gen)) || over())) return;
      const last = i === sentences.length - 1;
      if (i === 0) {
        line.firstAudioAt = this.now();
        this.playing.set(line.id, line);
      }
      this.playsUntil = Math.max(this.playsUntil, this.now()) + (out.samples.length / out.sampleRate) * 1000;
      this.send(line, { kind: 'audio', id: line.id, pcm: Buffer.from(floatToPcm16(out.samples)).toString('base64'), sampleRate: out.sampleRate, last });
    }
    this.failureShown = false;
  }

  /** To the window used last; in web mode to the line's own tab. */
  private send(line: Line, e: VoiceOutEvent): void {
    if (line.tab) line.tab.emit('voiceOut.event', e);
    else this.d.emit(e);
  }

  /**
   * Web mode: give the line the tab used last, once no other tab plays a line. False when it is not to be spoken: it
   * was stopped meanwhile, or no tab is open. Always true at once on the desktop.
   */
  private async takeTab(line: Line, gen: number): Promise<boolean> {
    const { activeTab } = this.d;
    if (!activeTab) return true;
    for (;;) {
      const tab = activeTab();
      if (!tab) return false;
      const elsewhere = [...this.playing.values()].filter((l) => l.tab !== tab);
      const wait = this.playsUntil + TAB_GRACE_MS - this.now();
      if (!elsewhere.length || wait <= 0) {
        // A tab that never answered (a sleeping laptop): its lines are over by now.
        for (const l of elsewhere) this.endStopped(l);
        line.tab = tab;
        this.watch(tab);
        return !line.tabGone;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
      if (gen !== this.gen || this.disposed) return false;
    }
  }

  /** When this tab closes or drops, its lines end, so they hold up no other. */
  private watch(tab: BrowserTab): void {
    if (this.watchedTabs.has(tab)) return;
    this.watchedTabs.add(tab);
    tab.onGone(() => {
      if (this.current?.tab === tab) this.current.tabGone = true;
      for (const l of [...this.playing.values()]) if (l.tab === tab) this.endStopped(l);
      this.wake?.();
    });
  }

  private endStopped(l: Line): void {
    if (this.playing.delete(l.id) && !l.failed) this.trackLine(l, 'stopped');
  }

  private trackLine(l: Line, outcome: VoiceOutLineOutcome): void {
    const latency = latencyBucket((l.firstAudioAt ?? this.now()) - l.queuedAt);
    this.d.trackLine?.({ source: l.source, outcome, latency });
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
}
