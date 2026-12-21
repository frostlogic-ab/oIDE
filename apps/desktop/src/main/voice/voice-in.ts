import {
  cleanTranscript,
  isClearlyComplete,
  matchWakeWord,
  pcm16ToFloat,
  VOICE_SAMPLE_RATE,
  VOICE_UTTERANCE_MAX_MS,
  type OrchestratorSettings,
  type VoiceEvent,
  type VoiceState,
  type VoiceTrigger,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { SttModelPaths, Transcriber } from './sherpa.js';
import { EnergyVad } from './vad.js';

/**
 * Voice in (ADR 0060, wiki voice-in.md): main's side of the person talking to the orchestrator. The renderer opens a
 * session and streams the microphone to it (16 kHz mono); this service finds the speech in it (`EnergyVad`), shows
 * what was heard so far, and sends each finished utterance's text to the orchestrator once, as
 * `orchestrator.send(text, 'voice')`. Audio lives in memory for one utterance only and is never stored, logged or
 * sent anywhere; the text goes to the window (`voice.event`) and the orchestrator only.
 *
 * - `push` (the shortcut is held): one utterance until it is let go; pauses inside it do not end it.
 * - `toggle` (tapped): the utterance ends at a pause (or the next tap), then the session closes.
 * - `wake` (wake word on): the microphone stays open; each stretch of speech is checked for "Hey oIDE" and dropped
 *   unless it starts with it. After the wake word it listens until a pause, sends, and goes back to waiting.
 * - `startOnPartial`: at the first short quiet, an utterance whose text reads as a complete request is sent at once,
 *   before the pause that would end it.
 */

/** Quiet that ends a `toggle` or `wake` utterance. */
export const PAUSE_MS = 900;
/** Quiet after which `startOnPartial` checks whether the request is already complete. */
export const EARLY_QUIET_MS = 300;
/** Show a partial transcript after this much new speech. */
export const PARTIAL_EVERY_MS = 800;
/** Audio kept from before speech starts (wake word), so its first sound is not cut. */
export const PREROLL_MS = 400;
/** Only the first seconds of a stretch of speech are checked for the wake word. */
export const WAKE_CHECK_MS = 4000;
/** After a bare "Hey oIDE", how long it waits for the request before it goes back to waiting for the wake word. */
export const WAKE_LISTEN_MS = 8000;
/**
 * A tapped (toggle) session that hears no speech this long ends and its microphone closes: a stray press of the global
 * shortcut in another app must not leave the microphone open to send whatever is said minutes later.
 */
export const TOGGLE_LISTEN_MS = 8000;

const ms = (n: number) => Math.round((n * VOICE_SAMPLE_RATE) / 1000);

export type VoiceOutcome = 'sent' | 'empty' | 'cancelled' | 'failed';
export const LATENCY_BUCKETS = ['<300ms', '300ms-1s', '1-3s', '3s+'] as const;
export type LatencyBucket = (typeof LATENCY_BUCKETS)[number];
export function latencyBucket(msTaken: number): LatencyBucket {
  return msTaken < 300 ? '<300ms' : msTaken < 1000 ? '300ms-1s' : msTaken < 3000 ? '1-3s' : '3s+';
}

export interface VoiceInDeps {
  /** Settings › Orchestrator. */
  settings(): OrchestratorSettings;
  /** The model of Settings › Orchestrator is downloaded; its files. */
  model: { isInstalled(id: OrchestratorSettings['sttModel']): Promise<boolean>; paths(id: OrchestratorSettings['sttModel']): SttModelPaths };
  /** The engine with this model loaded (the speech helper process). */
  transcriber(paths: SttModelPaths): Promise<Transcriber>;
  /** `orchestrator.send(text, 'voice')`. */
  send(text: string): Promise<void>;
  emit(e: VoiceEvent): void;
  track?(props: { trigger: VoiceTrigger; outcome: VoiceOutcome; early: boolean; latency: LatencyBucket }): void;
  log?(message: string, detail?: unknown): void;
  /**
   * A session is open (true) or the last one closed (false): approval countdowns can be answered by voice now
   * (the voice approvals card's `ConfirmationService.setVoiceSession`).
   */
  listening?(active: boolean): void;
  /** Every partial transcript, so a cancel word stops a countdown before the utterance ends (`ConfirmationService.hear`). */
  heard?(text: string): void;
  /**
   * The person started speaking to oIDE (speech in a listening session, or the wake word heard): voice out stops
   * talking at once (barge-in) so the new utterance is heard.
   */
  speechStarted?(): void;
  /** False in web mode: every session is refused. */
  available?(): boolean;
  now?(): number;
}

class Session {
  readonly vad = new EnergyVad();
  phase: 'spotting' | 'listening';
  /** Audio of the current utterance (or, while spotting, the current stretch of speech). */
  chunks: Float32Array[] = [];
  samples = 0;
  /** Samples received in the whole session: the clock for timeouts. */
  clock = 0;
  /** Bumped at each new utterance: a decode that returns late for an older one is ignored. */
  utt = 0;
  heard = false;
  /** The current utterance was finished (sent or being sent); new speech starts the next one. */
  done = false;
  /** The wake word opened this utterance: its text is stripped from the request. */
  woke = false;
  /** While spotting: a stretch of speech too long to start with the wake word; dropped until a pause. */
  ignore = false;
  /** New samples since the last partial decode. */
  sinceDecode = 0;
  /** `startOnPartial` already checked this quiet stretch. */
  earlyChecked = false;
  /** While listening after a bare wake word: `clock` when it began. */
  listenSince = 0;
  closing = false;
  closed = false;
  engine: Promise<Transcriber>;

  constructor(
    readonly id: string,
    public trigger: VoiceTrigger,
    engine: Promise<Transcriber>,
  ) {
    this.phase = trigger === 'wake' ? 'spotting' : 'listening';
    this.engine = engine;
  }

  append(s: Float32Array): void {
    this.chunks.push(s);
    this.samples += s.length;
    this.sinceDecode += s.length;
  }

  audio(): Float32Array {
    const out = new Float32Array(this.samples);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  /** Keep only the last `n` samples (the pre-roll while waiting for speech). */
  keepLast(n: number): void {
    if (this.samples <= n) return;
    const all = this.audio();
    this.chunks = [all.slice(all.length - n)];
    this.samples = n;
  }

  nextUtterance(): void {
    this.utt++;
    this.chunks = [];
    this.samples = 0;
    this.heard = false;
    this.done = false;
    this.ignore = false;
    this.sinceDecode = 0;
    this.earlyChecked = false;
  }
}

export class VoiceInService {
  private readonly sessions = new Map<string, Session>();
  private nextId = 1;
  /** One decode at a time: the helper process decodes in order. */
  private queue: Promise<unknown> = Promise.resolve();
  private busy = false;

  constructor(private readonly d: VoiceInDeps) {}

  /** Start a session. Any other open session ends without sending (one microphone, one session). */
  async open(trigger: VoiceTrigger): Promise<{ sessionId: string }> {
    if (this.d.available && !this.d.available()) throw new IpcError('Voice needs the desktop app.', 'unavailable');
    const o = this.d.settings();
    if (o.voiceMode !== 'local') throw new IpcError('Cloud realtime voice is not available in this version of oIDE yet.', 'unavailable');
    if (!(await this.d.model.isInstalled(o.sttModel))) throw new IpcError('Download the speech model first.', 'needs_model');
    for (const s of [...this.sessions.values()]) this.drop(s, 'replaced');
    const engine = this.d.transcriber(this.d.model.paths(o.sttModel));
    // A failed load is reported once, when the session first needs the engine.
    engine.catch(() => undefined);
    const s = new Session(`v${(this.nextId++).toString(36)}`, trigger, engine);
    this.sessions.set(s.id, s);
    this.d.listening?.(true);
    this.state(s, s.phase === 'spotting' ? 'spotting' : 'listening');
    return { sessionId: s.id };
  }

  /** One chunk of the session's microphone stream (base64 16-bit PCM). Chunks for a closed session are dropped. */
  audio(sessionId: string, pcm: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.closing) return;
    const samples = pcm16ToFloat(new Uint8Array(Buffer.from(pcm, 'base64')));
    this.feed(s, samples);
  }

  /** The key was only tapped: a held session ends at the next pause instead of when the key goes up. */
  tap(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s && !s.closed && s.trigger === 'push') {
      s.trigger = 'toggle';
      // The no-speech timeout counts from the tap.
      s.listenSince = s.clock;
    }
  }

  /** End a session: what was heard is sent (unless `cancel`); nothing is kept. */
  async close(sessionId: string, cancel = false): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed) return;
    s.closing = true;
    if (!cancel && s.phase === 'listening' && s.heard && !s.done) await this.finish(s, false);
    else if (cancel && s.phase === 'listening' && s.heard && !s.done) this.d.track?.({ trigger: s.trigger, outcome: 'cancelled', early: false, latency: '<300ms' });
    this.drop(s, 'ended');
  }

  /** Quit: every session ends without sending. */
  dispose(): void {
    for (const s of [...this.sessions.values()]) this.drop(s, 'ended');
  }

  // ------------------------------------------------------------------ internals

  /** Feed samples to a session (exported for tests through `audio`). */
  private feed(s: Session, samples: Float32Array): void {
    const wasSpeaking = s.vad.speaking;
    const frames = s.vad.push(samples);
    s.clock += samples.length;
    if (s.vad.speaking !== wasSpeaking) this.d.emit({ kind: 'speech', speaking: s.vad.speaking });
    const started = frames.some((f) => f.started);
    if (s.phase === 'spotting') this.spot(s, samples, started);
    else this.listen(s, samples, started);
  }

  private listen(s: Session, samples: Float32Array, started: boolean): void {
    if (s.done) {
      // The last utterance went out; the next starts with new speech (a held push, a wake session).
      if (!started) return;
      s.nextUtterance();
    }
    s.append(samples);
    if (started) {
      s.heard = true;
      this.d.speechStarted?.();
    }
    if (!s.heard) {
      if (s.woke && s.clock - s.listenSince > ms(WAKE_LISTEN_MS)) this.backToSpotting(s);
      else if (s.trigger === 'toggle' && s.clock - s.listenSince > ms(TOGGLE_LISTEN_MS)) {
        // Tapped and nothing said: end it, so the microphone does not stay open.
        this.d.track?.({ trigger: s.trigger, outcome: 'empty', early: false, latency: '<300ms' });
        this.drop(s, 'ended');
      } else s.keepLast(ms(PREROLL_MS));
      return;
    }
    if (s.samples >= ms(VOICE_UTTERANCE_MAX_MS)) return void this.finish(s, false);
    const quiet = s.vad.silenceMs;
    if (quiet === 0) s.earlyChecked = false;
    if (s.trigger !== 'push' && quiet >= PAUSE_MS) return void this.finish(s, false);
    if (this.d.settings().startOnPartial && quiet >= EARLY_QUIET_MS && !s.earlyChecked) {
      s.earlyChecked = true;
      return void this.partial(s, true);
    }
    if (quiet === 0 && s.sinceDecode >= ms(PARTIAL_EVERY_MS)) void this.partial(s, false);
  }

  private spot(s: Session, samples: Float32Array, started: boolean): void {
    if (!s.heard) {
      s.append(samples);
      if (!started) return s.keepLast(ms(PREROLL_MS));
      s.heard = true;
      s.sinceDecode = 0;
      return;
    }
    if (!s.ignore) s.append(samples);
    if (s.vad.silenceMs >= PAUSE_MS) {
      if (s.ignore) return s.nextUtterance();
      return void this.checkWake(s, true);
    }
    if (s.ignore) return;
    if (s.samples > ms(WAKE_CHECK_MS)) {
      // Too long to be someone calling oIDE: drop it until the next pause, decoding nothing more.
      s.ignore = true;
      s.chunks = [];
      s.samples = 0;
      return;
    }
    if (s.sinceDecode >= ms(PARTIAL_EVERY_MS)) void this.checkWake(s, false);
  }

  /** While spotting: does this stretch of speech start with the wake word? */
  private async checkWake(s: Session, ended: boolean): Promise<void> {
    if (!ended && this.busy) return;
    const utt = s.utt;
    const audio = s.audio();
    s.sinceDecode = 0;
    if (ended) s.nextUtterance();
    let text: string;
    try {
      text = await this.decode(s, audio, !ended);
    } catch (err) {
      return this.failed(s, err);
    }
    if (s.closed || s.phase !== 'spotting' || (!ended && s.utt !== utt)) return;
    const wake = matchWakeWord(text);
    if (!wake.matched) return;
    this.d.speechStarted?.();
    s.phase = 'listening';
    s.woke = true;
    if (ended) {
      // "Hey oIDE, …" in one breath, then a pause: that is the whole request. A bare "Hey oIDE": listen for it.
      if (wake.rest) {
        s.chunks = [audio];
        s.samples = audio.length;
        s.heard = true;
        return this.finish(s, false, text);
      }
      s.listenSince = s.clock;
      this.state(s, 'listening');
      return;
    }
    // The wake word was heard while the person is still speaking: this stretch becomes the request.
    this.state(s, 'listening');
    this.d.emit({ kind: 'partial', text: wake.rest });
  }

  /** A partial transcript; with `early`, send now when it reads as a complete request. */
  private async partial(s: Session, early: boolean): Promise<void> {
    if (this.busy) {
      if (early) s.earlyChecked = false;
      return;
    }
    const utt = s.utt;
    s.sinceDecode = 0;
    let text: string;
    try {
      text = await this.decode(s, s.audio(), true);
    } catch (err) {
      return this.failed(s, err);
    }
    if (s.closed || s.closing || s.done || s.utt !== utt) return;
    const shown = this.strip(s, text);
    if (shown) {
      this.d.emit({ kind: 'partial', text: shown.slice(0, 2000) });
      this.d.heard?.(shown);
    }
    if (early && s.vad.silenceMs >= EARLY_QUIET_MS && isClearlyComplete(shown)) await this.finish(s, true, text);
  }

  /** End the utterance: transcribe it (or use `text`, already transcribed), send it once, then go on per trigger. */
  private async finish(s: Session, early: boolean, text?: string): Promise<void> {
    if (s.done) return;
    s.done = true;
    const audio = s.audio();
    const heard = s.heard;
    const started = this.d.now?.() ?? Date.now();
    this.state(s, 'transcribing');
    let outcome: VoiceOutcome = 'empty';
    try {
      const raw = text ?? (heard ? await this.decode(s, audio, false) : '');
      const words = this.strip(s, raw);
      if (words) {
        await this.d.send(words);
        outcome = 'sent';
      }
      this.d.emit({ kind: 'final', text: words.slice(0, 2000), sent: outcome === 'sent' });
    } catch (err) {
      outcome = 'failed';
      this.d.log?.('voice utterance failed', (err as Error).message);
      this.d.emit({ kind: 'error', message: String((err as Error).message ?? err).slice(0, 500) });
    }
    const latency = latencyBucket((this.d.now?.() ?? Date.now()) - started);
    this.d.track?.({ trigger: s.trigger, outcome, early, latency });
    // What was heard is gone now: the next utterance starts empty.
    s.chunks = [];
    s.samples = 0;
    if (s.closing || s.closed) return;
    if (s.trigger === 'toggle') this.drop(s, 'ended');
    else if (s.trigger === 'wake') this.backToSpotting(s);
    else this.state(s, 'listening');
  }

  private backToSpotting(s: Session): void {
    s.phase = 'spotting';
    s.woke = false;
    s.nextUtterance();
    this.state(s, 'spotting');
  }

  /** The request without the wake word (a wake utterance), cleaned of Whisper's noise tags. */
  private strip(s: Session, text: string): string {
    const clean = cleanTranscript(text);
    if (!s.woke) return clean;
    const wake = matchWakeWord(clean);
    return wake.matched ? wake.rest : clean;
  }

  /** Decode in order; `optional` decodes (partials, wake checks) are skipped when one is already running. */
  private decode(s: Session, audio: Float32Array, optional: boolean): Promise<string> {
    if (optional && this.busy) return Promise.resolve('');
    const run = async () => {
      this.busy = true;
      try {
        return await (await s.engine).transcribe(audio);
      } finally {
        this.busy = false;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private failed(s: Session, err: unknown): void {
    if (s.closed) return;
    this.d.log?.('speech engine failed', (err as Error)?.message);
    this.d.emit({ kind: 'error', message: `Voice stopped: ${String((err as Error)?.message ?? err).slice(0, 400)}` });
    this.drop(s, 'ended');
  }

  /** End a session and tell the windows (`closed`), so the one that owns it closes its microphone. */
  private drop(s: Session, reason: 'ended' | 'replaced'): void {
    if (s.closed) return;
    s.closed = true;
    s.chunks = [];
    s.samples = 0;
    this.sessions.delete(s.id);
    if (!this.sessions.size) this.d.listening?.(false);
    if (s.vad.speaking) this.d.emit({ kind: 'speech', speaking: false });
    this.d.emit({ kind: 'state', sessionId: s.id, state: 'idle' });
    this.d.emit({ kind: 'closed', sessionId: s.id, reason });
  }

  private state(s: Session, state: VoiceState): void {
    this.d.emit({ kind: 'state', sessionId: s.id, state });
  }
}
