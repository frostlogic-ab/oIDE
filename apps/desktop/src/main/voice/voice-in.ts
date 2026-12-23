import {
  cleanTranscript,
  isClearlyComplete,
  matchWakeWord,
  pcm16ToFloat,
  sttMaxTokensPerSecond,
  VOICE_SAMPLE_RATE,
  VOICE_UTTERANCE_MAX_MS,
  type OrchestratorRealtimeProvider,
  type OrchestratorSettings,
  type OrchestratorVoiceMode,
  type SttLanguage,
  type VoiceEvent,
  type VoiceState,
  type VoiceTrigger,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { SttModelPaths, Transcriber } from './sherpa.js';
import { EnergyVad } from './vad.js';
import type { RealtimeLink } from './realtime/realtime-voice.js';

/**
 * Voice in (ADR 0060, wiki voice-in.md): main's side of the person talking to the orchestrator. The renderer opens a
 * session and streams the microphone to it (16 kHz mono); this service finds the speech in it (`EnergyVad`), shows
 * what was heard so far, and sends each finished utterance's text to the orchestrator once, as
 * `orchestrator.send(text, 'voice')`. Audio lives in memory for one utterance only and is never stored, logged or
 * sent anywhere; the text goes to the window (`voice.event`) and the orchestrator only.
 *
 * - `push` (the shortcut is held): one utterance until it is let go; pauses inside it do not end it.
 * - `toggle` (tapped): the utterance ends at a pause (or the next tap), then the session closes. How long that pause is
 *   comes from Settings › Orchestrator › Pause before sending (`tapPauseMs`).
 * - `wake` (wake word on): the microphone stays open; each stretch of speech is checked for "Hey oIDE" and dropped
 *   unless it starts with it. After the wake word it listens until a pause, sends, and goes back to waiting. When the
 *   wake word was all that was said before the pause, it listens up to `WAKE_LISTEN_MS` for the request.
 * - Language: an utterance is decoded in Settings › Orchestrator › Spoken language, one language from start to end; the
 *   wake word is always checked in English.
 * - `startOnPartial`: at the first short quiet, an utterance whose text reads as a complete request is sent at once,
 *   before the pause that would end it, unless the person spoke again while it was decoded.
 *
 * With a cloud realtime voice (Settings › Orchestrator, ADR 0059 Decision 10, wiki realtime-voice.md), a push or a tap
 * streams the microphone to the provider instead (`RealtimeVoiceService`), and the wake word is still spotted here, on
 * the device: only what follows it goes to the provider. A bare "Hey oIDE" then a pause: the request that follows
 * streams as audio. "Hey oIDE, …" in one breath: the request is transcribed here and only the words after the wake
 * word go to the provider, as text (no audio of the wake word leaves the computer). Pauses are still found here. When the provider is not
 * available, the session carries on with local speech-to-text, starting with the audio the provider never got.
 */

/** Quiet that ends a `wake` utterance, or one streamed to a cloud voice. A `toggle` heard here uses `tapPauseMs`. */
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
  /**
   * The model of Settings › Orchestrator is downloaded; its files; and its download under way, if any (a push or a tap
   * during it is kept and sent once the model is ready).
   */
  model: {
    isInstalled(id: OrchestratorSettings['sttModel']): Promise<boolean>;
    paths(id: OrchestratorSettings['sttModel']): SttModelPaths;
    downloading?(id: OrchestratorSettings['sttModel']): Promise<void> | undefined;
  };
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
  /** The cloud realtime voice (`RealtimeVoiceService`): absent or `provider()` undefined means local voice. */
  realtime?: {
    provider(): OrchestratorRealtimeProvider | undefined;
    open(sessionId: string, link: RealtimeLink, initial?: Float32Array[]): void;
    /** The person's words after the wake word, transcribed here; `fallback` when the provider is not available. */
    ask(text: string, fallback: () => void): void;
    audio(sessionId: string, samples: Float32Array): void;
    close(sessionId: string, cancel: boolean): void;
  };
  /** The voice mode a session uses, when it differs from the last one (`orchestrator_voice_mode`). */
  trackMode?(mode: OrchestratorVoiceMode): void;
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
  /** The language of the current utterance, fixed when its speech starts (`languageOf`). */
  language: SttLanguage | undefined;
  /** The current utterance was finished (sent or being sent); new speech starts the next one. */
  done = false;
  /** The wake word opened this utterance: its text is stripped from the request. */
  woke = false;
  /** The wake word was found in this utterance with nothing after it yet: at its pause it may be all that was said. */
  bareWake = false;
  /** While spotting: a stretch of speech too long to start with the wake word; dropped until a pause. */
  ignore = false;
  /** New samples since the last partial decode. */
  sinceDecode = 0;
  /** `startOnPartial` already checked this quiet stretch. */
  earlyChecked = false;
  /** How many times speech started while listening: tells whether the person spoke again during a decode. */
  speechStarts = 0;
  /** While listening after a bare wake word: `clock` when it began. */
  listenSince = 0;
  closing = false;
  closed = false;
  /** The person dropped it (Esc): nothing more is said about it. */
  cancelled = false;
  /** The local speech engine; none while a cloud session has not fallen back. */
  engine: Promise<Transcriber> | undefined;
  /** The provider this utterance streams to (cloud realtime voice), if any. */
  cloud: OrchestratorRealtimeProvider | undefined;
  /** The cloud utterance ended here; waiting for the provider to take it (or to fall back). */
  cloudEnding = false;
  /**
   * The cloud voice fell back and the speech model is being checked (`toLocal`): the microphone's audio since then,
   * not looked at yet. It is fed to the session once the session has its engine and the audio before it.
   */
  held: Float32Array[] | undefined;
  /** The wake word and the request came in one breath: transcribe here, hand the words to this provider as text. */
  ask: OrchestratorRealtimeProvider | undefined;
  /**
   * Opened while the speech model downloads (voice setup): no partial transcripts, and the utterance is kept until the
   * model is ready, then transcribed and sent.
   */
  waitingForModel = false;

  constructor(
    readonly id: string,
    public trigger: VoiceTrigger,
    engine: Promise<Transcriber> | undefined,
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

  /** `keepLead`: the audio held now is the quiet just before the new utterance (its pre-roll), not the last one's. */
  nextUtterance(keepLead = false): void {
    this.utt++;
    if (!keepLead) {
      this.chunks = [];
      this.samples = 0;
    }
    this.heard = false;
    this.language = undefined;
    this.done = false;
    this.ignore = false;
    this.bareWake = false;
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
  private trackedMode: OrchestratorVoiceMode | undefined;

  constructor(private readonly d: VoiceInDeps) {}

  /** Start a session. Any other open session ends without sending (one microphone, one session). */
  async open(trigger: VoiceTrigger): Promise<{ sessionId: string }> {
    if (this.d.available && !this.d.available()) throw new IpcError('Voice needs the desktop app.', 'unavailable');
    const o = this.d.settings();
    // A push or a tap talks to the cloud voice when one is chosen and available; the wake word is spotted locally.
    const cloud = trigger === 'wake' ? undefined : this.d.realtime?.provider();
    // The model is downloading (voice setup): a push or a tap is kept and sent once it is ready, with no second press.
    let download: Promise<void> | undefined;
    if (!cloud && !(await this.d.model.isInstalled(o.sttModel))) {
      download = trigger === 'wake' ? undefined : this.d.model.downloading?.(o.sttModel);
      if (!download) throw new IpcError('Download the speech model first.', 'needs_model');
    }
    for (const s of [...this.sessions.values()]) this.drop(s, 'replaced');
    const s = new Session(`v${(this.nextId++).toString(36)}`, trigger, cloud ? undefined : download ? this.engineAfter(download) : this.engine());
    if (download) {
      s.waitingForModel = true;
      const ready = () => (s.waitingForModel = false);
      download.then(ready, ready);
    }
    this.sessions.set(s.id, s);
    this.d.listening?.(true);
    this.state(s, s.phase === 'spotting' ? 'spotting' : 'listening');
    if (cloud) this.toCloud(s, cloud, []);
    else if (trigger !== 'wake') this.mode('local');
    return { sessionId: s.id };
  }

  /** One chunk of the session's microphone stream (base64 16-bit PCM). Chunks for a closed session are dropped. */
  audio(sessionId: string, pcm: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.closing) return;
    const samples = pcm16ToFloat(new Uint8Array(Buffer.from(pcm, 'base64')));
    if (s.held) s.held.push(samples);
    else this.feed(s, samples);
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
    s.cancelled = cancel;
    if (s.cloud) {
      // The provider takes what was said (`ended`) or hands it back to local voice (`fallback`): the session ends then.
      if (!s.cloudEnding) this.endCloud(s, cancel);
      return;
    }
    // Falling back to local voice: `toLocal` ends the session once it holds everything that was said.
    if (s.held && !cancel) return;
    if (!cancel && s.phase === 'listening' && s.heard && !s.done) {
      const sent = this.finish(s, false);
      // Kept for the speech model (voice setup): the session ends now, its utterance is sent once the model is ready.
      if (!s.waitingForModel) await sent;
      else void sent;
    } else if (cancel && s.phase === 'listening' && s.heard && !s.done) this.d.track?.({ trigger: s.trigger, outcome: 'cancelled', early: false, latency: '<300ms' });
    else if (!cancel) this.nothingHeard(s);
    this.drop(s, 'ended');
  }

  /**
   * Load the speech model ahead of the first utterance (voice setup finished), so the first press is not slowed by
   * it. Local voice only, and only once the model is on this computer.
   */
  async prewarm(): Promise<void> {
    const o = this.d.settings();
    if (o.voiceMode !== 'local' || (this.d.available && !this.d.available()) || !(await this.d.model.isInstalled(o.sttModel))) return;
    await this.engine().catch((err: unknown) => this.d.log?.('speech prewarm failed', (err as Error).message));
  }

  /** Quit: every session ends without sending. */
  dispose(): void {
    for (const s of [...this.sessions.values()]) this.drop(s, 'ended');
  }

  // ------------------------------------------------------------------ internals

  /** A push or a tap is over and no speech was found in it: the window says so (an empty `final`). */
  private nothingHeard(s: Session): void {
    if (s.trigger !== 'wake' && !s.heard && !s.done) this.d.emit({ kind: 'final', sessionId: s.id, text: '', sent: false });
  }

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
    if (s.cloud) return this.listenCloud(s, samples, started);
    if (s.done) {
      // The last utterance went out; the next starts with new speech (a held push, a wake session).
      if (!started) {
        s.append(samples);
        return s.keepLast(ms(PREROLL_MS));
      }
      s.nextUtterance(true);
    }
    s.append(samples);
    if (started) {
      s.heard = true;
      s.speechStarts++;
      this.languageOf(s);
      this.d.speechStarted?.();
    }
    if (!s.heard) {
      if (s.woke && s.clock - s.listenSince > ms(WAKE_LISTEN_MS)) this.backToSpotting(s);
      else if (s.trigger === 'toggle' && s.clock - s.listenSince > ms(TOGGLE_LISTEN_MS)) {
        // Tapped and nothing said: end it, so the microphone does not stay open.
        this.d.track?.({ trigger: s.trigger, outcome: 'empty', early: false, latency: '<300ms' });
        this.nothingHeard(s);
        this.drop(s, 'ended');
      } else s.keepLast(ms(PREROLL_MS));
      return;
    }
    if (s.samples >= ms(VOICE_UTTERANCE_MAX_MS)) return void this.finish(s, false);
    const quiet = s.vad.silenceMs;
    if (quiet === 0) s.earlyChecked = false;
    const o = this.d.settings();
    if (s.trigger !== 'push' && quiet >= (s.trigger === 'toggle' ? o.tapPauseMs : PAUSE_MS)) return void this.finish(s, false);
    if (o.startOnPartial && quiet >= EARLY_QUIET_MS && !s.earlyChecked) {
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
      this.languageOf(s);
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
    const language = this.languageOf(s);
    s.sinceDecode = 0;
    if (ended) s.nextUtterance();
    let text: string;
    try {
      text = await this.decode(s, audio, !ended, 'en');
    } catch (err) {
      return this.failed(s, err);
    }
    if (s.closed || s.phase !== 'spotting' || (!ended && s.utt !== utt)) return;
    const wake = matchWakeWord(cleanTranscript(text));
    if (!wake.matched) return;
    this.d.speechStarted?.();
    s.phase = 'listening';
    s.woke = true;
    if (ended && !wake.rest) return this.awaitRequest(s);
    const cloud = this.d.realtime?.provider();
    // The request is in this stretch: it is transcribed here, and with a cloud voice only its words after the wake
    // word go to the provider (`finish`).
    s.ask = cloud;
    this.mode(cloud ?? 'local');
    if (ended) {
      // "Hey oIDE, …" in one breath, then a pause: that is the whole request.
      s.chunks = [audio];
      s.samples = audio.length;
      s.heard = true;
      s.language = language;
      // The check was in English: its text is the request only when that is what the person speaks.
      return this.finish(s, false, language === 'en' ? text : undefined);
    }
    // The wake word was heard before the pause: this stretch becomes the request, unless nothing follows (`finish`).
    s.bareWake = !wake.rest;
    this.state(s, 'listening');
    // In another language the English text is not what was said: the next partial shows it.
    if (language === 'en') this.d.emit({ kind: 'partial', text: wake.rest });
  }

  /**
   * A bare "Hey oIDE" and its pause are over: listen up to `WAKE_LISTEN_MS` for the request. The session is already in
   * the utterance after the wake word, so what it holds is the request's audio only. With a cloud voice the request
   * streams to the provider (none of the wake word's audio does).
   */
  private awaitRequest(s: Session): void {
    s.listenSince = s.clock;
    s.ask = undefined;
    this.state(s, 'listening');
    const cloud = this.d.realtime?.provider();
    if (!cloud) return this.mode('local');
    // The person may have started while the wake word was being transcribed.
    const spoken = s.heard ? s.chunks : [];
    s.chunks = [];
    s.samples = 0;
    this.toCloud(s, cloud, spoken);
  }

  /** A partial transcript; with `early`, send now when it reads as a complete request. */
  private async partial(s: Session, early: boolean): Promise<void> {
    if (this.busy) {
      if (early) s.earlyChecked = false;
      return;
    }
    const { utt, speechStarts } = s;
    s.sinceDecode = 0;
    let text: string;
    try {
      text = await this.decode(s, s.audio(), true, this.languageOf(s));
    } catch (err) {
      return this.failed(s, err);
    }
    if (s.closed || s.closing || s.done || s.utt !== utt) return;
    const shown = this.strip(s, text);
    if (shown) {
      this.d.emit({ kind: 'partial', text: shown.slice(0, 2000) });
      this.d.heard?.(shown);
    }
    // The person spoke again during the decode: `text` is only the start of the request, so it goes on (`listen`).
    if (!early || s.speechStarts !== speechStarts) return;
    if (s.vad.silenceMs >= EARLY_QUIET_MS && isClearlyComplete(shown)) await this.finish(s, true, text);
  }

  /** End the utterance: transcribe it (or use `text`, already transcribed), send it once, then go on per trigger. */
  private async finish(s: Session, early: boolean, text?: string): Promise<void> {
    if (s.done) return;
    s.done = true;
    const audio = s.audio();
    const heard = s.heard && audio.length > 0;
    const { utt, bareWake } = s;
    const language = this.languageOf(s);
    // From here the session holds only what comes after this utterance.
    s.chunks = [];
    s.samples = 0;
    const started = this.d.now?.() ?? Date.now();
    this.state(s, 'transcribing');
    if (s.waitingForModel && heard) {
      // The speech model is still downloading: keep this utterance and send it once it is ready. The microphone
      // closes now (a tap, or the key let go); only this utterance's audio is kept, in memory.
      this.d.emit({ kind: 'waiting', sessionId: s.id });
      if (s.trigger !== 'push' || s.closing) this.drop(s, 'ended');
    }
    let outcome: VoiceOutcome = 'empty';
    try {
      const raw = text ?? (heard ? await this.decode(s, audio, false, language) : '');
      let words = this.strip(s, raw);
      if (s.woke && (await this.onlyWakeWord(s, raw, audio, bareWake && language !== 'en'))) {
        if (!s.closing && !s.closed) {
          // Speech that started during the decode is the request already; it may even have ended (its own `finish`).
          if (s.utt === utt) s.nextUtterance(true);
          if (!s.done) this.awaitRequest(s);
          return;
        }
        words = '';
      }
      if (words && s.ask && this.d.realtime) {
        // After the wake word with a cloud voice: the model gets the words, and answers or hands them on.
        const realtime = this.d.realtime;
        realtime.ask(words, () => {
          this.mode('local');
          void this.d.send(words).catch((err: unknown) => this.d.log?.('voice utterance failed', (err as Error).message));
        });
        outcome = 'sent';
      } else if (words) {
        await this.d.send(words);
        outcome = 'sent';
      }
      this.d.emit({ kind: 'final', sessionId: s.id, text: words.slice(0, 2000), sent: outcome === 'sent' });
    } catch (err) {
      outcome = 'failed';
      this.d.log?.('voice utterance failed', (err as Error).message);
      this.d.emit({ kind: 'error', sessionId: s.id, message: String((err as Error).message ?? err).slice(0, 500) });
    }
    const latency = latencyBucket((this.d.now?.() ?? Date.now()) - started);
    this.d.track?.({ trigger: s.trigger, outcome, early, latency });
    if (s.closing || s.closed) return;
    if (s.trigger === 'toggle') this.drop(s, 'ended');
    else if (s.trigger === 'wake') this.backToSpotting(s);
    else this.state(s, 'listening');
  }

  private backToSpotting(s: Session): void {
    s.phase = 'spotting';
    s.woke = false;
    s.ask = undefined;
    s.nextUtterance();
    this.state(s, 'spotting');
  }

  /**
   * The utterance was the wake word and nothing else. `inEnglish`: when `text` (in another spoken language) has no
   * recognizable wake word, check the audio in English too, as every wake word check does.
   */
  private async onlyWakeWord(s: Session, text: string, audio: Float32Array, inEnglish: boolean): Promise<boolean> {
    let wake = matchWakeWord(cleanTranscript(text));
    if (!wake.matched && inEnglish) wake = matchWakeWord(cleanTranscript(await this.decode(s, audio, false, 'en')));
    return wake.matched && !wake.rest;
  }

  /** The request without the wake word (a wake utterance), cleaned of Whisper's noise tags. */
  private strip(s: Session, text: string): string {
    const clean = cleanTranscript(text);
    if (!s.woke) return clean;
    const wake = matchWakeWord(clean);
    return wake.matched ? wake.rest : clean;
  }

  /**
   * The language of the current utterance: Settings › Orchestrator › Spoken language as it was when its speech started,
   * so a change applies to the next one.
   */
  private languageOf(s: Session): SttLanguage {
    return (s.language ??= this.d.settings().sttLanguage);
  }

  /**
   * Decode in order, always in a stated language (a guessed one turns noisy English into another) and with that
   * language's token limit, if it has one. `optional` decodes (partials, wake checks) are skipped when one is already running.
   */
  private decode(s: Session, audio: Float32Array, optional: boolean, language: SttLanguage): Promise<string> {
    if (optional && (this.busy || s.waitingForModel)) return Promise.resolve('');
    const run = async () => {
      this.busy = true;
      try {
        if (!s.engine) throw new Error('No speech engine for this session.');
        return await (await s.engine).transcribe(audio, language, sttMaxTokensPerSecond(language));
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
    this.d.emit({ kind: 'error', sessionId: s.id, message: `Voice stopped: ${String((err as Error)?.message ?? err).slice(0, 400)}` });
    this.drop(s, 'ended');
  }

  /** End a session and tell the windows (`closed`), so the one that owns it closes its microphone. */
  private drop(s: Session, reason: 'ended' | 'replaced'): void {
    if (s.closed) return;
    s.closed = true;
    s.held = undefined;
    if (s.cloud) {
      // Still streaming to the provider (replaced, quit): drop it there too.
      s.cloud = undefined;
      this.d.realtime?.close(s.id, true);
    }
    s.chunks = [];
    s.samples = 0;
    this.sessions.delete(s.id);
    if (!this.sessions.size) this.d.listening?.(false);
    if (s.vad.speaking) this.d.emit({ kind: 'speech', speaking: false });
    this.d.emit({ kind: 'state', sessionId: s.id, state: 'idle' });
    this.d.emit({ kind: 'closed', sessionId: s.id, reason });
  }

  // ------------------------------------------------------------------ cloud realtime voice

  private engine(): Promise<Transcriber> {
    const o = this.d.settings();
    const engine = this.d.transcriber(this.d.model.paths(o.sttModel));
    // A failed load is reported once, when the session first needs the engine.
    engine.catch(() => undefined);
    return engine;
  }

  /** The engine once the download under way has installed the model (a failed download fails the utterance). */
  private engineAfter(download: Promise<void>): Promise<Transcriber> {
    const engine = download.then(
      () => this.engine(),
      (err: unknown) => {
        throw new Error(`The speech model did not download: ${String((err as Error)?.message ?? err).slice(0, 300)}`);
      },
    );
    engine.catch(() => undefined);
    return engine;
  }

  /** Stream this utterance to the provider; `initial` is audio heard before it (the wake word's stretch). */
  private toCloud(s: Session, provider: OrchestratorRealtimeProvider, initial: Float32Array[]): void {
    s.cloud = provider;
    s.cloudEnding = false;
    this.mode(provider);
    this.d.realtime!.open(
      s.id,
      {
        ended: () => this.cloudEnded(s),
        fallback: (buffered) => void this.toLocal(s, buffered),
      },
      initial,
    );
  }

  /** Audio of a cloud utterance: to the provider; pauses and timeouts are still found here. */
  private listenCloud(s: Session, samples: Float32Array, started: boolean): void {
    if (s.cloudEnding) return;
    this.d.realtime!.audio(s.id, samples);
    if (started) {
      s.heard = true;
      this.languageOf(s);
    }
    if (s.trigger === 'push') return;
    if (!s.heard) {
      // Tapped (or woken) and nothing said in time: nothing goes to the provider, the connection closes.
      const limit = s.woke ? WAKE_LISTEN_MS : TOGGLE_LISTEN_MS;
      if (s.clock - s.listenSince > ms(limit)) {
        this.nothingHeard(s);
        this.endCloud(s, true);
      }
      return;
    }
    if (s.vad.silenceMs >= PAUSE_MS) this.endCloud(s, false);
  }

  private endCloud(s: Session, cancel: boolean): void {
    if (!s.cloud || s.cloudEnding) return;
    s.cloudEnding = true;
    this.d.realtime!.close(s.id, cancel);
  }

  /** The provider took the utterance: a wake session waits for the wake word again; any other session ends. */
  private cloudEnded(s: Session): void {
    if (s.closed || !s.cloud) return;
    s.cloud = undefined;
    s.cloudEnding = false;
    // Let go (not a closed connection, which also ends it here).
    if (s.closing && !s.cancelled) this.nothingHeard(s);
    if (s.trigger === 'wake' && !s.closing) this.backToSpotting(s);
    else this.drop(s, 'ended');
  }

  /**
   * The provider is not available: carry on with local speech-to-text, starting with the audio it never got. A session
   * that already ended (let go, a pause) is transcribed and sent now. `heard` stays as the voice activity detector left
   * it: the provider gets quiet too, so audio handed back does not mean that the person has spoken. What the microphone
   * sends while the model is checked waits in `held` and follows that audio, so a pause in it ends the whole request.
   */
  private async toLocal(s: Session, buffered: Float32Array[]): Promise<void> {
    if (s.closed || !s.cloud) return;
    const ending = s.cloudEnding || s.closing;
    s.cloud = undefined;
    s.cloudEnding = false;
    s.held = [];
    this.mode('local');
    const o = this.d.settings();
    const installed = await this.d.model.isInstalled(o.sttModel);
    // Cancelled, replaced or quit during the check.
    if (s.closed) return;
    if (!installed) {
      this.d.emit({ kind: 'error', sessionId: s.id, message: 'Cloud voice is not available, and local voice needs the speech model: download it in Settings › Orchestrator.' });
      return this.drop(s, 'ended');
    }
    const held = s.held;
    s.held = undefined;
    s.engine ??= this.engine();
    s.chunks = [...buffered];
    s.samples = buffered.reduce((n, c) => n + c.length, 0);
    s.sinceDecode = s.samples;
    const sent = ending && s.heard && s.samples ? this.finish(s, false) : undefined;
    // A tapped or held session that already ended takes nothing more; a wake session goes on listening.
    if (!ending || s.trigger === 'wake') {
      for (const samples of held) if (!s.closed) this.feed(s, samples);
    }
    await sent;
    // Let go before or during the check: what is not sent yet is sent now, and the session ends.
    if (s.closing) await this.close(s.id);
    else if (ending && s.trigger !== 'wake') this.drop(s, 'ended');
  }

  /** `orchestrator_voice_mode`, once per change. */
  private mode(m: OrchestratorVoiceMode): void {
    if (m === this.trackedMode) return;
    this.trackedMode = m;
    this.d.trackMode?.(m);
  }

  private state(s: Session, state: VoiceState): void {
    this.d.emit({ kind: 'state', sessionId: s.id, state });
  }
}
