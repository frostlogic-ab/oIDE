import {
  cleanTranscript,
  isClearlyComplete,
  matchWakeWord,
  pcm16ToFloat,
  sttMaxTokensPerSecond,
  VOICE_DICTATION_QUIET_MS,
  VOICE_GAP_MARK,
  VOICE_MESSAGE_MAX_MS,
  VOICE_SAMPLE_RATE,
  VOICE_UTTERANCE_MAX_MS,
  type OrchestratorRealtimeProvider,
  type OrchestratorSettings,
  type OrchestratorVoiceMode,
  type SttLanguage,
  type VoiceEvent,
  type VoiceNotice,
  type VoiceState,
  type VoiceTrigger,
} from '@oide/protocol';
import type { BrowserTab } from '../context.js';
import { IpcError } from '../ipc/router.js';
import type { SttModelPaths, Transcriber } from './sherpa.js';
import { EnergyVad, VAD_FRAME, type VadFrame } from './vad.js';
import type { RealtimeLink } from './realtime/realtime-voice.js';

/**
 * Voice in (ADR 0060, wiki voice-in.md): main's side of the person talking to the orchestrator. The renderer opens a
 * session and streams the microphone to it (16 kHz mono); this service finds the speech in it (`EnergyVad`), shows
 * what was heard so far, and sends each finished utterance's text to the orchestrator once, as
 * `orchestrator.send(text, 'voice')`. Audio lives in memory until it is transcribed and is never stored, logged or
 * sent anywhere; the text goes to the window (`voice.event`) and the orchestrator only.
 *
 * - `push` (the shortcut is held): one utterance until it is let go; pauses inside it do not end it.
 * - `toggle` (tapped): the utterance ends at a pause (or the next tap), then the session closes. How long that pause is
 *   comes from Settings › Orchestrator › Pause before sending (`tapPauseMs`).
 *   With `tapSend: 'press'` (`handsFree`) only the next tap ends it, or 2 minutes without speech.
 * - A push or a tap longer than Whisper hears at once is cut into pieces (`cut`), at a quiet moment when there is one.
 *   Pieces are transcribed in order while the person goes on talking and joined into one message (`Message`) at the end,
 *   after 15 minutes at the latest. The state stays `listening` all along.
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
 * A hands-free tap (`tapSend: 'press'`) never streams: the provider would answer at a pause. A key press opens as `push`,
 * so with that setting its audio is kept here (`undecided`) until the press turns out to be a hold or a tap.
 *
 * In web mode a session belongs to the browser tab that opened it (`VoiceTab`): when that tab goes away, the session ends
 * and nothing of it that is not sent yet is sent.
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

/** A piece is cut in the longest quiet of its last seconds (`CUT_WINDOW_MS`) that lasts at least `CUT_QUIET_MS`. */
export const CUT_WINDOW_MS = 10_000;
export const CUT_QUIET_MS = 200;
/** The window shows how long the person has been talking from here on. */
export const SHOW_TIME_S = 30;
/** Longest text of a `partial` or `final` event: the end of a longer partial, the start of a longer final. */
const SHOWN_MAX = 2000;

const ms = (n: number) => Math.round((n * VOICE_SAMPLE_RATE) / 1000);

export type VoiceOutcome = 'sent' | 'empty' | 'cancelled' | 'failed';
export const LATENCY_BUCKETS = ['<300ms', '300ms-1s', '1-3s', '3s+'] as const;
export type LatencyBucket = (typeof LATENCY_BUCKETS)[number];
export function latencyBucket(msTaken: number): LatencyBucket {
  return msTaken < 300 ? '<300ms' : msTaken < 1000 ? '300ms-1s' : msTaken < 3000 ? '1-3s' : '3s+';
}

export type LengthBucket = '<30s' | '30s-2min' | '2-10min' | '10min+';
export function lengthBucket(msSpoken: number): LengthBucket {
  return msSpoken < 30_000 ? '<30s' : msSpoken < 120_000 ? '30s-2min' : msSpoken < 600_000 ? '2-10min' : '10min+';
}

/** Web mode: the browser tab that opened a session (`BrowserTab`; one object per open event stream). */
export interface VoiceTab {
  readonly id: string | undefined;
  onGone(fn: () => void): () => void;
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
  /** `orchestrator.send(text, 'voice', tab)`; `tab`: the id of the browser tab the person spoke in (web mode). */
  send(text: string, tab?: string): Promise<void>;
  /** Web mode: the connected tab used last. The wake word listens in that one. */
  activeTab?(): VoiceTab | null;
  emit(e: VoiceEvent): void;
  track?(props: { trigger: VoiceTrigger; outcome: VoiceOutcome; early: boolean; latency: LatencyBucket; length: LengthBucket }): void;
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
  /** False where voice in does not run: every session is refused. */
  available?(): boolean;
  /** The cloud realtime voice (`RealtimeVoiceService`): absent or `provider()` undefined means local voice. */
  realtime?: {
    provider(): OrchestratorRealtimeProvider | undefined;
    /** `speaker`: the window or tab that hears the provider's voice. */
    open(sessionId: string, link: RealtimeLink, initial?: Float32Array[], speaker?: BrowserTab): void;
    /** The person's words after the wake word, transcribed here; `fallback` when the provider is not available. */
    ask(text: string, fallback: () => void, speaker?: BrowserTab): void;
    audio(sessionId: string, samples: Float32Array): void;
    close(sessionId: string, cancel: boolean): void;
  };
  /** The voice mode a session uses, when it differs from the last one (`orchestrator_voice_mode`). */
  trackMode?(mode: OrchestratorVoiceMode): void;
  now?(): number;
}

/** What one message has so far. Only text is kept of a piece once it is transcribed. */
interface Message {
  /** The text of each piece, in order ('' until it is transcribed, or when it holds no words). */
  parts: string[];
  /** Every piece so far is transcribed (never rejects: `error`). */
  ready: Promise<void>;
  /** Why the last lost piece was lost. */
  error?: Error;
  /** `Session.clock` when its speech started. */
  since: number;
  /** The time last shown, in seconds. */
  shown: number;
  /** The words of the current piece as last shown. */
  live: string;
  /** It is being sent: its pieces are transcribed also after the session closed. */
  sending: boolean;
}
const newMessage = (since: number): Message => ({ parts: [], ready: Promise.resolve(), since, shown: 0, live: '', sending: false });
const joined = (parts: readonly string[]) => parts.filter(Boolean).join(' ');

/** A stretch of the session's audio, in samples since it opened. */
interface Span {
  from: number;
  to: number;
}
function extend(spans: Span[], from: number, to: number): void {
  const last = spans.at(-1);
  if (last && from <= last.to) last.to = to;
  else spans.push({ from, to });
}

class Session {
  readonly vad = new EnergyVad();
  phase: 'spotting' | 'listening';
  /** Audio of the current utterance (or, while spotting, the current stretch of speech). */
  chunks: Float32Array[] = [];
  samples = 0;
  /** Samples received in the whole session: the clock for timeouts. */
  clock = 0;
  message = newMessage(0);
  /** A tap that only the next press (or a limit) ends: fixed when it is tapped (Settings › `tapSend`). */
  handsFree = false;
  /** The cloud voice this push streams to if it turns out to be a hold (`hold`); its audio waits in `held`. */
  undecided: OrchestratorRealtimeProvider | undefined;
  /** Where the activity detector is, and the quiet and the speech it found in the audio still held here. */
  private framed = 0;
  private quiet: Span[] = [];
  private speech: Span[] = [];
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
   * The cloud voice fell back and the speech model is being checked (`toLocal`), or it is not known yet where this
   * push goes (`undecided`): the microphone's audio since then, not looked at yet. It is fed to the session once the
   * session has its engine (or its provider) and the audio before it.
   */
  held: Float32Array[] | undefined;
  /** The wake word and the request came in one breath: transcribe here, hand the words to this provider as text. */
  ask: OrchestratorRealtimeProvider | undefined;
  /**
   * Opened while the speech model downloads (voice setup): no partial transcripts, and the utterance is kept until the
   * model is ready, then transcribed and sent.
   */
  waitingForModel = false;
  /** Utterances being transcribed or sent (`finish`). */
  finishing = 0;
  /** Stops watching the session's tab (web mode). */
  leaveTab: (() => void) | undefined;

  constructor(
    readonly id: string,
    public trigger: VoiceTrigger,
    readonly tab?: VoiceTab,
    /** The window or tab that hears a cloud voice's answer. */
    readonly speaker?: BrowserTab,
  ) {
    this.phase = trigger === 'wake' ? 'spotting' : 'listening';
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

  /** The activity detector's next frames: remember where it was quiet and where the person spoke. */
  track(frames: readonly VadFrame[]): void {
    for (const f of frames) {
      const from = this.framed;
      this.framed += VAD_FRAME;
      if (!f.loud) extend(this.quiet, from, this.framed);
      // Speech is reported at its third loud frame (`startFrames`).
      else if (f.speaking) extend(this.speech, f.started ? from - 2 * VAD_FRAME : from, this.framed);
    }
  }

  /** Where to cut a piece of at most `limit` samples: in the middle of its longest recent quiet, else at the limit. */
  cutPoint(limit: number): number {
    const start = this.clock - this.samples;
    let best: Span | undefined;
    for (const q of this.quiet) {
      const span = { from: Math.max(q.from, start + limit - ms(CUT_WINDOW_MS)), to: Math.min(q.to, start + limit) };
      const length = span.to - span.from;
      if (length >= ms(CUT_QUIET_MS) && length >= (best ? best.to - best.from : 0)) best = span;
    }
    return best ? Math.floor((best.from + best.to) / 2) - start : limit;
  }

  /** The person spoke in the first `n` samples held here. */
  spokeIn(n: number): boolean {
    const start = this.clock - this.samples;
    return this.speech.some((s) => s.from < start + n && s.to > start);
  }

  /** Take the first `n` samples out; the next one stays the first of what is held here. */
  take(n: number): Float32Array {
    const all = this.audio();
    this.chunks = [all.slice(n)];
    this.samples = all.length - n;
    this.sinceDecode = this.samples;
    this.forget();
    return all.slice(0, n);
  }

  private forget(): void {
    const start = this.clock - this.samples;
    this.quiet = this.quiet.filter((s) => s.to > start);
    this.speech = this.speech.filter((s) => s.to > start);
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
    this.forget();
    this.message = newMessage(this.clock);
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

  /**
   * Start a session. Any other open session ends without sending (one microphone, one session). `tab` (web mode): the
   * tab that asked. Its wake word never takes over from a request spoken in another tab, nor from the wake word of the
   * tab used last: refused with `conflict`. `speaker`: that tab, or the desktop window that asked, to hear a cloud voice.
   */
  async open(trigger: VoiceTrigger, tab?: VoiceTab, speaker?: BrowserTab): Promise<{ sessionId: string }> {
    let opened: Session | undefined;
    let gone = false;
    const leaveTab = tab?.onGone(() => {
      gone = true;
      if (opened) this.abandon(opened);
    });
    try {
      opened = await this.start(trigger, tab, speaker, () => gone);
      opened.leaveTab = leaveTab;
      return { sessionId: opened.id };
    } catch (err) {
      leaveTab?.();
      throw err;
    }
  }

  private async start(trigger: VoiceTrigger, tab: VoiceTab | undefined, speaker: BrowserTab | undefined, gone: () => boolean): Promise<Session> {
    if (this.d.available && !this.d.available()) throw new IpcError('Voice is not available here.', 'unavailable');
    const o = this.d.settings();
    const press = o.tapSend === 'press';
    // A push or a tap talks to the cloud voice when one is chosen and available; the wake word is spotted locally, and
    // a tap that ends with the next press is transcribed locally (the provider would answer at a pause).
    const cloud = trigger === 'wake' || (trigger === 'toggle' && press) ? undefined : this.d.realtime?.provider();
    // The model is downloading (voice setup): a push or a tap is kept and sent once it is ready, with no second press.
    let download: Promise<void> | undefined;
    if (!cloud && !(await this.d.model.isInstalled(o.sttModel))) {
      download = trigger === 'wake' ? undefined : this.d.model.downloading?.(o.sttModel);
      if (!download) throw new IpcError('Download the speech model first.', 'needs_model');
    }
    if (gone()) throw new IpcError('The browser tab is gone.', 'unavailable');
    if (trigger === 'wake' && tab) {
      const other = [...this.sessions.values()].find((s) => s.tab && s.tab !== tab);
      if (other && (other.phase !== 'spotting' || this.d.activeTab?.() === other.tab)) throw new IpcError('Another tab is listening.', 'conflict');
    }
    for (const s of [...this.sessions.values()]) this.drop(s, 'replaced');
    const s = new Session(`v${(this.nextId++).toString(36)}`, trigger, tab, speaker);
    if (!cloud) this.useLocal(s, download);
    s.handsFree = trigger === 'toggle' && press;
    this.sessions.set(s.id, s);
    this.d.listening?.(true);
    this.state(s, s.phase === 'spotting' ? 'spotting' : 'listening');
    if (cloud && press) {
      // A key press opens as a push and may still turn out to be a tap: nothing is streamed before that is known.
      s.undecided = cloud;
      s.held = [];
    } else if (cloud) this.toCloud(s, cloud, []);
    else if (trigger !== 'wake') this.mode('local');
    return s;
  }

  /** The session's tab went away: it ends, and what it heard is dropped, also what is being transcribed. */
  private abandon(s: Session): void {
    s.cancelled = true;
    if (!s.closed) void this.close(s.id, true);
  }

  /** One chunk of the session's microphone stream (base64 16-bit PCM). Chunks for a closed session are dropped. */
  audio(sessionId: string, pcm: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.closing) return;
    const samples = pcm16ToFloat(new Uint8Array(Buffer.from(pcm, 'base64')));
    this.receive(s, samples);
  }

  /**
   * The key was only tapped: a held session ends at the next pause (or the next press, `tapSend`) instead of when the
   * key goes up. Refused with `needs_model` when it must be transcribed here and the speech model is missing.
   */
  async tap(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed || s.trigger !== 'push') return;
    s.trigger = 'toggle';
    // The no-speech timeout counts from the tap.
    s.listenSince = s.clock;
    const o = this.d.settings();
    s.handsFree = !s.cloud && o.tapSend === 'press';
    if (!s.undecided) return;
    // The setting changed back since the press.
    if (!s.handsFree) return this.streamHeld(s);
    s.undecided = undefined;
    const installed = await this.d.model.isInstalled(o.sttModel);
    // Cancelled, replaced or quit during the check.
    if (s.closed) return;
    const download = installed ? undefined : this.d.model.downloading?.(o.sttModel);
    if (!installed && !download) {
      this.drop(s, 'ended');
      throw new IpcError('Download the speech model first.', 'needs_model');
    }
    this.useLocal(s, download);
    this.mode('local');
    this.feedHeld(s);
    // The next press came during the check.
    if (s.closing) await this.close(s.id);
  }

  /** The key is held, not tapped: a push that waited to know streams to the cloud voice from its first sample on. */
  hold(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s?.undecided && !s.closed) this.streamHeld(s);
  }

  /** End a session: what was heard is sent (unless `cancel`); nothing is kept. */
  async close(sessionId: string, cancel = false): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s || s.closed) return;
    // Let go before it was known: only a hold ends this way (a tap is told first).
    if (s.undecided && !cancel) this.streamHeld(s);
    s.closing = true;
    s.cancelled = cancel;
    if (s.cloud) {
      // The provider takes what was said (`ended`) or hands it back to local voice (`fallback`): the session ends then.
      if (!s.cloudEnding) this.endCloud(s, cancel);
      return;
    }
    // The speech model is being checked: `toLocal` (or `tap`) ends the session once it holds everything that was said.
    if (s.held && !cancel) return;
    if (!cancel && s.phase === 'listening' && s.heard && !s.done) {
      const sent = this.finish(s, false);
      // Kept for the speech model (voice setup): the session ends now, its utterance is sent once the model is ready.
      if (!s.waitingForModel) await sent;
      else void sent;
    } else if (cancel && s.phase === 'listening' && s.heard && !s.done) this.d.track?.({ trigger: s.trigger, outcome: 'cancelled', early: false, latency: '<300ms', length: this.length(s, s.message) });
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

  /** Microphone audio: looked at now, or kept while it is not known yet who listens to it (`held`). */
  private receive(s: Session, samples: Float32Array): void {
    if (s.held) s.held.push(samples);
    else this.feed(s, samples);
  }

  private feedHeld(s: Session): void {
    const held = s.held ?? [];
    s.held = undefined;
    for (const samples of held) if (!s.closed) this.receive(s, samples);
  }

  private streamHeld(s: Session): void {
    const provider = s.undecided!;
    s.undecided = undefined;
    const held = s.held ?? [];
    s.held = undefined;
    this.toCloud(s, provider, []);
    // The provider may have fallen back at once: then this waits for the speech model (`toLocal`).
    for (const samples of held) if (!s.closed) this.receive(s, samples);
  }

  /** How long the person spoke in this message so far, pauses included. */
  private length(s: Session, m: Message): LengthBucket {
    return lengthBucket(((s.clock - m.since) / VOICE_SAMPLE_RATE) * 1000);
  }

  private begin(s: Session): void {
    if (!s.heard) s.message.since = s.clock;
    s.heard = true;
    this.languageOf(s);
  }

  /** Feed samples to a session (exported for tests through `audio`). */
  private feed(s: Session, samples: Float32Array): void {
    const wasSpeaking = s.vad.speaking;
    const frames = s.vad.push(samples);
    s.track(frames);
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
      this.begin(s);
      s.speechStarts++;
      this.d.speechStarted?.();
    }
    if (!s.heard) {
      if (s.woke && s.clock - s.listenSince > ms(WAKE_LISTEN_MS)) this.backToSpotting(s);
      else if (s.trigger === 'toggle' && s.clock - s.listenSince > ms(TOGGLE_LISTEN_MS)) {
        // Tapped and nothing said: end it, so the microphone does not stay open.
        this.d.track?.({ trigger: s.trigger, outcome: 'empty', early: false, latency: '<300ms', length: '<30s' });
        this.nothingHeard(s);
        this.drop(s, 'ended');
      } else s.keepLast(ms(PREROLL_MS));
      return;
    }
    const quiet = s.vad.silenceMs;
    if (s.trigger === 'wake') {
      if (s.samples >= ms(VOICE_UTTERANCE_MAX_MS)) return void this.finish(s, false);
    } else {
      this.cut(s);
      const spoken = s.clock - s.message.since;
      this.showTime(s, Math.floor(spoken / VOICE_SAMPLE_RATE));
      if (spoken >= ms(VOICE_MESSAGE_MAX_MS)) return this.stopListening(s, 'length');
      if (s.handsFree && quiet >= VOICE_DICTATION_QUIET_MS) return this.stopListening(s, 'quiet');
    }
    if (quiet === 0) s.earlyChecked = false;
    const o = this.d.settings();
    if (s.trigger !== 'push' && !s.handsFree && quiet >= (s.trigger === 'toggle' ? o.tapPauseMs : PAUSE_MS)) return void this.finish(s, false);
    if (!s.handsFree && o.startOnPartial && quiet >= EARLY_QUIET_MS && !s.earlyChecked) {
      s.earlyChecked = true;
      return void this.partial(s, true);
    }
    if (quiet === 0 && s.sinceDecode >= ms(PARTIAL_EVERY_MS)) void this.partial(s, false);
  }

  /** Listening ends on its own: what was heard is sent, the session closes and the window says why. */
  private stopListening(s: Session, why: VoiceNotice): void {
    this.d.emit({ kind: 'notice', sessionId: s.id, notice: why });
    void this.finish(s, false, undefined, true);
  }

  private showTime(s: Session, seconds: number): void {
    if (seconds < SHOW_TIME_S || seconds === s.message.shown) return;
    s.message.shown = seconds;
    this.d.emit({ kind: 'spoken', sessionId: s.id, seconds });
  }

  /** More audio than Whisper hears at once: transcribe the first pieces now; the rest is the start of the next one. */
  private cut(s: Session): void {
    const limit = ms(VOICE_UTTERANCE_MAX_MS);
    while (s.samples > limit) {
      const n = s.cutPoint(limit);
      // Whisper writes words for a piece that is only quiet ("Thank you."): it is not transcribed.
      const spoke = s.spokeIn(n);
      const piece = s.take(n);
      s.message.live = '';
      if (spoke) this.piece(s, s.message, piece);
    }
  }

  /** Transcribe one piece of a message, after the ones before it. A piece that fails twice leaves a mark. */
  private piece(s: Session, m: Message, audio: Float32Array): void {
    const i = m.parts.push('') - 1;
    const decoded = this.decode(s, audio, false, this.languageOf(s), m).then(
      (text) => {
        m.parts[i] = cleanTranscript(text);
        if (m.sending || s.closed || !m.parts[i]) return;
        this.showWords(s, m);
        this.d.heard?.(m.parts[i]!);
      },
      (err: unknown) => {
        m.parts[i] = VOICE_GAP_MARK;
        m.error = err instanceof Error ? err : new Error(String(err));
        this.d.log?.('a piece of the message was not transcribed', m.error.message);
        if (!s.cancelled) this.d.emit({ kind: 'notice', sessionId: s.id, notice: 'gap' });
      },
    );
    m.ready = Promise.all([m.ready, decoded]).then(() => undefined);
  }

  /** What was heard so far: the end of it, when it is long. */
  private showWords(s: Session, m: Message): void {
    this.d.emit({ kind: 'partial', text: joined([...m.parts, m.live]).slice(-SHOWN_MAX) });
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
    const { utt, speechStarts, message } = s;
    const pieces = message.parts.length;
    s.sinceDecode = 0;
    let text: string;
    try {
      text = await this.decode(s, s.audio(), true, this.languageOf(s));
    } catch (err) {
      // One failed decode must not lose what was said: the words are decoded again with their piece. Only an engine
      // that does not load ends the session.
      const loaded = await s.engine?.then(
        () => true,
        () => false,
      );
      if (!loaded) return this.failed(s, err);
      return this.d.log?.('a partial transcript failed', (err as Error)?.message);
    }
    // A piece was cut meanwhile: this text is (partly) in it.
    if (s.closed || s.closing || s.done || s.utt !== utt || message.parts.length !== pieces) return;
    const shown = this.strip(s, text);
    if (shown) {
      message.live = shown;
      this.showWords(s, message);
      this.d.heard?.(shown);
    }
    // The person spoke again during the decode: `text` is only the start of the request, so it goes on (`listen`).
    if (!early || s.speechStarts !== speechStarts) return;
    if (s.vad.silenceMs >= EARLY_QUIET_MS && isClearlyComplete(shown)) await this.finish(s, true, text);
  }

  /**
   * End the utterance: transcribe what is left of it (or use `text`, already transcribed), send its pieces as one
   * message, once, then go on per trigger (`end`: the session closes).
   */
  private async finish(s: Session, early: boolean, text?: string, end = false): Promise<void> {
    if (s.done) return;
    s.done = true;
    s.finishing++;
    try {
      await this.sendUtterance(s, early, text, end);
    } finally {
      s.finishing--;
      this.release(s);
    }
  }

  private sendFrom(s: Session, words: string): Promise<void> {
    return s.tab ? this.d.send(words, s.tab.id) : this.d.send(words);
  }

  /** The session is over and nothing of it is still to be sent: its tab matters no more. */
  private release(s: Session): void {
    if (!s.closed || s.finishing) return;
    s.leaveTab?.();
    s.leaveTab = undefined;
  }

  private async sendUtterance(s: Session, early: boolean, text: string | undefined, end: boolean): Promise<void> {
    const m = s.message;
    m.sending = true;
    if (s.trigger !== 'wake') this.cut(s);
    // After the last piece there may only have been quiet.
    const last = !m.parts.length || s.spokeIn(s.samples);
    const length = this.length(s, m);
    const audio = s.audio();
    const heard = s.heard && audio.length > 0;
    const { utt, bareWake } = s;
    const language = this.languageOf(s);
    // From here the session holds only what comes after this utterance.
    s.chunks = [];
    s.samples = 0;
    const started = this.d.now?.() ?? Date.now();
    this.state(s, 'transcribing');
    if (s.waitingForModel && s.heard) {
      // The speech model is still downloading: keep this utterance and send it once it is ready. The microphone
      // closes now (a tap, or the key let go); only this utterance's audio is kept, in memory.
      this.d.emit({ kind: 'waiting', sessionId: s.id });
      if (s.trigger !== 'push' || s.closing || end) this.drop(s, 'ended');
    }
    let outcome: VoiceOutcome = 'empty';
    try {
      if (text !== undefined) m.parts.push(cleanTranscript(text));
      else if (heard && last) this.piece(s, m, audio);
      await m.ready;
      // Esc while it was being transcribed.
      if (s.cancelled) return this.d.track?.({ trigger: s.trigger, outcome: 'cancelled', early, latency: '<300ms', length });
      // Nothing but lost pieces: there is no message, only the reason.
      if (m.error && m.parts.every((p) => !p || p === VOICE_GAP_MARK)) throw m.error;
      const raw = joined(m.parts);
      let words = s.woke ? this.strip(s, raw) : raw;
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
        const direct = () => {
          this.mode('local');
          void this.sendFrom(s, words).catch((err: unknown) => this.d.log?.('voice utterance failed', (err as Error).message));
        };
        realtime.ask(words, direct, s.speaker);
        outcome = 'sent';
      } else if (words) {
        await this.sendFrom(s, words);
        outcome = 'sent';
      }
      this.d.emit({ kind: 'final', sessionId: s.id, text: words.slice(0, SHOWN_MAX), sent: outcome === 'sent' });
    } catch (err) {
      outcome = 'failed';
      this.d.log?.('voice utterance failed', (err as Error).message);
      this.d.emit({ kind: 'error', sessionId: s.id, message: String((err as Error).message ?? err).slice(0, 500) });
    }
    const latency = latencyBucket((this.d.now?.() ?? Date.now()) - started);
    this.d.track?.({ trigger: s.trigger, outcome, early, latency, length });
    if (s.closing || s.closed) return;
    if (s.trigger === 'toggle' || end) this.drop(s, 'ended');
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
   * A piece of a message (`m`) that fails is tried once more, and is skipped when its message will not be sent.
   */
  private decode(s: Session, audio: Float32Array, optional: boolean, language: SttLanguage, m?: Message): Promise<string> {
    if (optional && (this.busy || s.waitingForModel)) return Promise.resolve('');
    const run = async () => {
      this.busy = true;
      try {
        if (!s.engine) throw new Error('No speech engine for this session.');
        const engine = await s.engine;
        if (m && (s.cancelled || (s.closed && !m.sending))) return '';
        const transcribe = () => engine.transcribe(audio, language, sttMaxTokensPerSecond(language));
        if (!m) return await transcribe();
        try {
          return await transcribe();
        } catch (err) {
          this.d.log?.('a piece failed, trying once more', (err as Error)?.message);
          return await transcribe();
        }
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
    s.undecided = undefined;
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
    this.release(s);
  }

  // ------------------------------------------------------------------ cloud realtime voice

  /** Transcribe this session here; `download` is the speech model's download under way, if it is not there yet. */
  private useLocal(s: Session, download: Promise<void> | undefined): void {
    s.engine = download ? this.engineAfter(download) : this.engine();
    if (!download) return;
    s.waitingForModel = true;
    const ready = () => (s.waitingForModel = false);
    download.then(ready, ready);
  }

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
      s.speaker,
    );
  }

  /** Audio of a cloud utterance: to the provider; pauses and timeouts are still found here. */
  private listenCloud(s: Session, samples: Float32Array, started: boolean): void {
    if (s.cloudEnding) return;
    this.d.realtime!.audio(s.id, samples);
    if (started) this.begin(s);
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
