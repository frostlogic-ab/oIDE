import { create } from 'zustand';
import {
  floatToPcm16,
  VOICE_PRESS_LINES,
  VOICE_PRESS_LINES_WEB,
  VOICE_SAMPLE_RATE,
  type OideBridge,
  type OrchestratorSettings,
  type VoiceEvent,
  type VoiceModelStatus,
  type VoiceNotice,
  type VoicePressedInput,
  type VoicePressFailure,
  type VoicePressSource,
  type VoiceState,
  type VoiceTrigger,
} from '@oide/protocol';
import { normalizeCombo, comboFromEvent, type KeyEventLike } from '../keymap';
import { chooseMicrophone, fallbackNotice, isMissingMicrophone, openChosenMicrophone, type ListedMicrophone, type MicrophoneChoice, type OpenedMicrophone } from './chooseMicrophone';
import { listMicrophones, microphoneNeedsHttps, openMicrophone, prepareAudio, type MicrophoneStream, type OpenMicrophoneOptions } from './microphone';
import { connectionLostLine, VOICE_LOST, VOICE_MAYBE_LOST } from '../web/voiceQueue';

/**
 * Voice in, the window's side (ADR 0060, wiki voice-in.md).
 *
 * - **Push-to-talk.** The shortcut (Settings › Orchestrator, default Ctrl+Space) opens the microphone and a voice
 *   session at once. Let go after a hold: the utterance ends and is sent. Let go after a tap (under `TAP_MS`): it
 *   keeps listening until a pause, or until the next press (Settings › "When I tap to talk, send": only the next press,
 *   `pressSends`; with a cloud voice main is then told when a press is a hold, `voice.hold`). Esc drops what was heard. While no oIDE window has
 *   focus, main's global shortcut sends `toggle` (a tap). A press while a tapped request is being transcribed starts
 *   the next request; main still sends the earlier one.
 * - **The microphone button** (`tap`) is a tap of its own: one press listens, the next one sends (`send`), and the pill's
 *   Send and Cancel do the same without a keyboard. On a touch device a page in the background never listens (`leave`).
 * - **Wake word** (off by default). Only while it is on does the microphone stay open between pushes; with it off,
 *   the microphone opens on a press and closes when the session ends.
 * - **The microphone fails.** One that does not open within `MIC_OPEN_MS` is given up on (its stream is closed if it
 *   still comes); one that goes away ends the session. Both say so, and the next press asks for a new stream.
 * - **Every press says what came of it**: the pill shows "Opening the microphone…" until it listens, or one line that
 *   says why it does not, and main hears the outcome once (`voice.pressed`: a log line, and a desktop notification for
 *   a press in another app).
 * - The microphone is one stream (`openMicrophone`); here it goes to main (`voice.audio`) and nowhere else. With a
 *   cloud realtime voice, main forwards it to the provider (wiki realtime-voice.md).
 * - **Web mode**: the audio goes to the oIDE server over the network. When the connection drops or is too slow, the session
 *   ends, says so and sends nothing (`lose`): what arrived may be half a request. On a page that may not use the
 *   microphone (plain HTTP) a press only says so.
 * - Which microphone: the one chosen in Settings, or a connected one while it is missing (`chooseMicrophone.ts`).
 */

/** What `onKey` reads of a keyboard event. */
export type VoiceKeyEvent = Pick<KeyEventLike, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> & { type: string; repeat?: boolean };

/** A press shorter than this is a tap (toggle), not a hold. */
export const TAP_MS = 300;

/** How long a press waits for the microphone to open. */
export const MIC_OPEN_MS = 8000;

/** A wake word session replaced this soon after its tab got the focus lost to a request sent before the server knew of the focus. */
export const WAKE_FOCUS_MS = 2000;

/** With the wake word on, a lost microphone is reopened on its own at most once in this time (never in a loop). */
export const MIC_REOPEN_MS = 60_000;

export const MIC_NOT_OPENED = VOICE_PRESS_LINES['mic-not-opened'];
export const MIC_STILL_OPENING = VOICE_PRESS_LINES['released-early'];
export const MIC_DISCONNECTED = 'The microphone was disconnected.';

/** How much is kept of what is said before main has opened the session. */
export const OPENING_MAX_MS = 10_000;
export const OPENED_TOO_LATE = 'Voice took too long to start, so what you said was not sent. Try again.';
/** Web mode: the wake word's audio did not get through, also after one more try. */
export const WAKE_STOPPED = 'The connection to the oIDE server is too bad to listen for “Hey oIDE”. It listens again when you come back to this tab.';
/** Web mode: another tab, maybe someone else's, took the one microphone slot from a push or a tap. */
export const OTHER_TAB_LISTENS = 'Another oIDE tab started listening, so what you said here was not sent.';

/** A touch device: the page went to the background (another app, a locked phone) while it listened. */
export const LEFT_THE_PAGE = 'oIDE stopped listening when you left the page, so what you said was not sent.';

export interface VoiceInView {
  state: VoiceState;
  /** A press waits for the microphone and main's session: it does not listen yet. */
  opening: boolean;
  /** A press started what it listens to (not the wake word): Send and Cancel act on it. */
  pressed: boolean;
  /** What was heard so far of the utterance. */
  partial: string;
  /** A tap started it, so letting go does not send: a pause does, or the next press. */
  tapped: boolean;
  /** Tapped with "When I press again": only the next press sends, so the pill says how. */
  pressSends: boolean;
  /** How long the person has been talking, in seconds (0: not long enough to show). */
  spoken: number;
  /** What the person must know about this message: a lost piece, why listening stopped. */
  notices: readonly VoiceNotice[];
  /** The last utterance's text, and whether it went to the orchestrator. */
  last: { text: string; sent: boolean } | null;
  /** Microphone level 0..1 while it is open. */
  level: number;
  model: VoiceModelStatus | null;
  /** A press found no speech model on this computer: the pill offers the download. */
  needsModel: boolean;
  /**
   * Not now on that offer: it is not offered again this session (voice setup asked first, this was the once-more).
   * A later press says where to set voice up instead.
   */
  declined: boolean;
  /** What was said is kept while the speech model downloads (voice setup); it is sent once the model is ready. */
  waiting: boolean;
  error: string | null;
  /** Why it does not listen, as a value; `error` is what the person reads. Null once a press starts, and for an error with no such reason. */
  failure: VoicePressFailure | null;
  /** Another microphone listens because the chosen one is not connected; said once per disappearance. */
  micNotice: string | null;
}

export const useVoiceIn = create<VoiceInView>()(() => ({
  state: 'idle',
  opening: false,
  pressed: false,
  partial: '',
  tapped: false,
  pressSends: false,
  spoken: 0,
  notices: [],
  last: null,
  level: 0,
  model: null,
  needsModel: false,
  declined: false,
  waiting: false,
  error: null,
  failure: null,
  micNotice: null,
}));

/** A press after the person said Not now to both offers: no third offer, only where to set voice up. */
export const VOICE_NOT_SET_UP = VOICE_PRESS_LINES['not-set-up'];

type Bridge = Pick<OideBridge, 'invoke' | 'on'>;

export interface VoiceInDeps {
  bridge: Bridge;
  /** Settings › Orchestrator, or null before settings load. */
  settings(): OrchestratorSettings | null;
  openMicrophone(o: OpenMicrophoneOptions): Promise<MicrophoneStream>;
  /** Web mode: the audio context, made in the press itself (Safari starts one only then). */
  prepareAudio?(): AudioContext | undefined;
  listMicrophones(): Promise<readonly ListedMicrophone[]>;
  isMac: boolean;
  /** Web mode: the microphone is guarded by the browser, and other tabs may be other people's. */
  web?: boolean;
  /** This page may not use a microphone at all (web mode on a plain HTTP address). */
  needsHttps?(): boolean;
  now(): number;
}

interface Session {
  id: string | undefined;
  trigger: VoiceTrigger;
  /** The press that started it, until its outcome is reported (none: the wake word). */
  press: VoicePressSource | undefined;
  /** Chunks captured before main gave the session id. */
  queued: string[];
  /** Samples in `queued`. */
  queuedSamples: number;
  ended: boolean;
  /** Main is turning what was said into text (its `transcribing` state): the next press starts a new session. */
  transcribing: boolean;
  /** Dropped (Esc, the wake word turned off, another session took over): a microphone error that comes later is not shown. */
  cancelled: boolean;
  /** The key was down longer than a tap (`watchHold`). */
  held?: boolean;
  /** Its connection to the server was lost, which was already said (`lose`). */
  lost?: boolean;
}

type ChoiceOpened = OpenedMicrophone<MicrophoneStream> & { choice: MicrophoneChoice };

export class VoiceInController {
  private mic: MicrophoneStream | undefined;
  private micOpening: Promise<void> | undefined;
  /** The chosen ids the open microphone answers to (two when its id changed and the new one is being saved). */
  private micFor: Array<string | undefined> = [];
  /** The open microphone stands in for the chosen one. */
  private micIsFallback = false;
  /** The chosen microphone whose absence was already said. */
  private noticedFor: string | undefined;
  private offAudio: (() => void) | undefined;
  private offEnded: (() => void) | undefined;
  /** When a lost microphone was last reopened for the wake word. */
  private reopenedAt = -Infinity;
  private session: Session | undefined;
  /** The ids of this window's sessions: what main says about one can come after it was let go (another window's is not shown). */
  private readonly own = new Set<string>();
  /** The session whose utterance main keeps for the speech model. */
  private keptId: string | undefined;
  /**
   * Sessions main ended before `voice.open` answered here, and why. In web mode events and answers come on different
   * connections, so the end can overtake the answer.
   */
  private readonly endedEarly = new Map<string, 'ended' | 'replaced'>();
  /** When the push-to-talk key went down (a hold or a tap is decided when it goes up). */
  private pressedAt: number | undefined;
  /** What is down is the shortcut, so its key-up ends it (not Space held on a button). */
  private pressedByKey = false;
  /** The press that is down started a session (not the one that stopped a toggled session). */
  private pressStarted = false;
  /** Tells main that the press is a hold once it is longer than a tap. */
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** The session let go of last, while main transcribes it: Esc still drops it. */
  private finishing: Session | undefined;
  private levelTimer: ReturnType<typeof setInterval> | undefined;
  private offEvents: (() => void) | undefined;
  private wakeWanted = false;
  /** The wake word was asked for again (the tab got the focus) while its session was still being opened. */
  private wakeAgain = false;
  /** Web mode: when this tab last got the focus. */
  private focusedAt = -Infinity;
  /** A touch device's page is in the background: nothing opens the microphone (`leave`). */
  private away = false;
  /** How many `model` events came. */
  private modelEvents = 0;

  constructor(private readonly d: VoiceInDeps) {}

  /** Listen to main's `voice.event` and load the model status. Returns a stop. */
  connect(): () => void {
    let stopped = false;
    this.offEvents = this.d.bridge.on('voice.event', (e) => this.onEvent(e));
    // The wake word needs the installed model: with settings already loaded, nothing else starts it.
    void this.loadModel().then((loaded) => {
      if (loaded && !stopped) void this.syncWake();
    });
    void this.syncWake();
    return () => {
      stopped = true;
      this.dispose();
    };
  }

  /** The push-to-talk key (or the orchestrator button) went down (`true`) or up (`false`). */
  push(down: boolean, source: VoicePressSource = 'key'): void {
    if (down) {
      if (this.pressedAt !== undefined) return;
      this.pressedAt = this.d.now();
      this.pressedByKey = source === 'key';
      if (this.listening()) {
        // A toggled session is listening: this press ends it.
        this.pressStarted = false;
        this.endByPress(source);
        return;
      }
      this.pressStarted = true;
      void this.start('push', { press: source });
      this.watchHold();
      return;
    }
    if (this.pressedAt === undefined) return;
    const held = this.d.now() - this.pressedAt;
    this.pressedAt = undefined;
    clearTimeout(this.holdTimer);
    if (!this.pressStarted) return;
    this.pressStarted = false;
    const s = this.session;
    if (!s || s.trigger !== 'push' || s.ended) return;
    if (held < TAP_MS) {
      s.trigger = 'toggle';
      useVoiceIn.setState({ tapped: true, pressSends: this.pressSends() });
      if (s.id) this.tellTap(s);
      return;
    }
    const opening = !s.id;
    this.settle(s, 'released-early');
    void this.stop(false);
    if (opening) useVoiceIn.setState({ error: MIC_STILL_OPENING, failure: 'released-early' });
  }

  /** The orchestrator button is held (`true`) or let go: always a hold, never a tap (the button tells them apart). */
  hold(down: boolean): void {
    if (down) return this.push(true, 'button');
    this.pressedAt = this.pressedAt === undefined ? undefined : this.pressedAt - TAP_MS;
    this.push(false);
  }

  /** A tap from main's global shortcut (no oIDE window had focus). */
  toggle(): void {
    if (this.listening()) this.endByPress('global');
    else void this.start('toggle', { press: 'global' });
  }

  /** A tap on the microphone button: listen, or end and send what a press started. */
  tap(): void {
    if (this.listening()) this.endByPress('button');
    else void this.start('toggle', { press: 'button' });
  }

  /** The pill's Send. Unlike a tap it never starts to listen, also when the request just ended at a pause. */
  send(): void {
    if (this.listening()) this.endByPress('button');
  }

  /** Esc: drop what was heard; nothing is sent. Also just after the key was let go, while it is transcribed. */
  cancel(): boolean {
    const s = this.session;
    const f = this.finishing;
    if (f?.id && (!s || s.trigger === 'wake')) {
      this.finishing = undefined;
      f.cancelled = true;
      this.own.delete(f.id);
      void this.d.bridge.invoke('voice.close', { sessionId: f.id, cancel: true }).catch(() => undefined);
      return true;
    }
    if (!s || s.trigger === 'wake' || s.ended) return false;
    void this.stop(true);
    return true;
  }

  /** The keydown/keyup handler for the window (capture phase). True when the event was push-to-talk's. */
  onKey(e: VoiceKeyEvent): boolean {
    const o = this.d.settings();
    if (!o?.enabled) return false;
    if (e.type === 'keydown' && e.key === 'Escape') return this.cancel();
    const want = normalizeCombo(o.pushToTalk, this.d.isMac);
    const key = want.split('+').pop();
    if (e.type === 'keydown') {
      if (!isPushToTalk(e, o.pushToTalk, this.d.isMac)) return false;
      if (!e.repeat) this.push(true);
      return true;
    }
    if (e.type === 'keyup' && this.pressedAt !== undefined && this.pressedByKey) {
      // Up on the key itself or on one of its modifiers ends the hold.
      const k = keyCombo({ type: e.type, key: e.key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
      if (k === key || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) {
        this.push(false);
        return k === key;
      }
    }
    return false;
  }

  /** Download the speech model (the pill's Download). */
  async downloadModel(): Promise<void> {
    useVoiceIn.setState({ needsModel: false, error: null, failure: null });
    await this.askModel(() => this.d.bridge.invoke('voice.downloadModel', undefined));
  }

  async cancelDownload(): Promise<void> {
    await this.askModel(() => this.d.bridge.invoke('voice.cancelDownload', undefined));
  }

  dismissModelPrompt(): void {
    useVoiceIn.setState({ needsModel: false, declined: true });
  }

  /** Web mode: this tab got the focus, so the wake word listens here. */
  async focused(): Promise<void> {
    this.focusedAt = this.d.now();
    await this.syncWake();
  }

  /** Open or close the wake word's always-open session to match settings (on settings change). */
  async syncWake({ keepError = false }: { keepError?: boolean } = {}): Promise<void> {
    const o = this.d.settings();
    if (o?.enabled && useVoiceIn.getState().error === VOICE_PRESS_LINES.off) useVoiceIn.setState({ error: null, failure: null });
    // The wake word is spotted on the device in every voice mode (with a cloud voice, only what follows it is sent).
    const want = !!o && o.enabled && o.wakeWord && useVoiceIn.getState().model?.installed === true && !this.d.needsHttps?.() && !this.away;
    this.wakeWanted = want;
    const s = this.session;
    if (want && !s) await this.start('wake', { keepError });
    // The server may refuse the session under way because it does not know yet that this tab got the focus.
    else if (want && s?.trigger === 'wake' && !s.id) this.wakeAgain = true;
    else if (!want && s?.trigger === 'wake') await this.stop(true);
  }

  /** The choice changed in Settings: an open microphone (the wake word keeps it open) switches to it. */
  async syncMicrophone(): Promise<void> {
    await this.micOpening?.catch(() => undefined);
    if (!this.mic || this.micFor.includes(this.choice().id)) return;
    try {
      await this.ensureMic();
    } catch (err) {
      const { line, outcome } = this.startError(err);
      useVoiceIn.setState({ error: line, failure: outcome });
    }
  }

  /**
   * Web mode: the event stream dropped, or the tab is being closed. The server ends this tab's sessions and sends nothing more of them, so they end
   * here too. Its cancel is sent as well: the server may notice the lost stream later than this tab.
   */
  disconnected(): void {
    const s = this.session;
    // Only waiting for the wake word: nothing was said, and it starts again once the connection is back.
    if (s) this.lose(s, this.spotting(s) ? undefined : s.transcribing ? VOICE_MAYBE_LOST : VOICE_LOST);
    if (this.finishing) this.lose(this.finishing, VOICE_MAYBE_LOST);
    if (useVoiceIn.getState().waiting) useVoiceIn.setState({ waiting: false, error: VOICE_LOST });
  }

  /**
   * A touch device's page went to the background. The microphone closes at once: a request that is still being spoken is
   * dropped, and the line says so on return; one that is already being transcribed was complete, so it is still sent.
   */
  leave(): void {
    this.away = true;
    this.wakeWanted = false;
    const s = this.session;
    if (s?.transcribing && s.trigger !== 'wake') void this.stop(false);
    else if (s) {
      this.settle(s, 'cancelled');
      this.lose(s, this.spotting(s) ? undefined : LEFT_THE_PAGE);
    }
    this.closeMic();
  }

  /** The page is in front again: the wake word may listen, and what `leave` said stays. */
  async comeBack(): Promise<void> {
    if (!this.away) return;
    this.away = false;
    await this.syncWake({ keepError: true });
  }

  /** Web mode: the event stream is back. What the model's status did meanwhile was missed. */
  async reconnected(): Promise<void> {
    await this.loadModel();
    await this.syncWake();
  }

  dispose(): void {
    this.offEvents?.();
    this.offEvents = undefined;
    const s = this.session;
    if (s?.id) void this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel: true }).catch(() => undefined);
    if (s) {
      s.ended = s.cancelled = true;
      this.settle(s, 'cancelled');
    }
    this.session = undefined;
    useVoiceIn.setState({ opening: false });
    clearTimeout(this.holdTimer);
    this.closeMic();
  }

  // ------------------------------------------------------------------ internals

  private loadModel(): Promise<boolean> {
    return this.askModel(() => this.d.bridge.invoke('voice.status', undefined)).then(
      () => true,
      () => false,
    );
  }

  /** The model's status from an answer, unless a `model` event came meanwhile: that one is newer (`voiceSetup.ts`, `ask`). */
  private async askModel(answer: () => Promise<{ model: VoiceModelStatus }>): Promise<void> {
    const before = this.modelEvents;
    const { model } = await answer();
    if (this.modelEvents === before) useVoiceIn.setState({ model });
  }

  /** What the person reads when a press does not listen for this reason. */
  private line(why: VoicePressFailure): string {
    return (this.d.web ? VOICE_PRESS_LINES_WEB[why] : undefined) ?? VOICE_PRESS_LINES[why];
  }

  /**
   * The session can not go on (its connection was lost): it ends, nothing of it is sent, and the person hears why
   * (`line`). With the wake word on, its session is not taken back here: `syncWake` does, when the stream is back or the
   * tab gets focus.
   */
  private lose(s: Session, line: string | undefined): void {
    if (s.lost) return;
    s.lost = s.ended = s.cancelled = true;
    if (s.id) void this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel: true }).catch(() => undefined);
    if (this.finishing === s) this.finishing = undefined;
    this.settle(s, 'failed');
    if (this.session === s) this.session = undefined;
    if (!this.session) {
      this.closeMic();
      useVoiceIn.setState({ state: 'idle', opening: false, partial: '', spoken: 0 });
    }
    if (line) useVoiceIn.setState({ error: line });
  }

  /** A command of the session failed: when its connection was lost, the session is over. */
  private failed(s: Session, err: unknown): void {
    const line = connectionLostLine(err);
    // Cancelled, or over in good order: there is nothing left to lose.
    if (!line || s.cancelled) return;
    if (!this.spotting(s)) return this.lose(s, line);
    // Nothing was said: the wake word tries once more on its own, never in a loop.
    this.lose(s, undefined);
    if (!this.mayReopen()) useVoiceIn.setState({ error: WAKE_STOPPED });
    else void this.start('wake', { keepError: true });
  }

  /** The session only waits for the wake word. */
  private spotting(s: Session): boolean {
    const { state } = useVoiceIn.getState();
    return s.trigger === 'wake' && state !== 'listening' && state !== 'transcribing';
  }

  /** The wake word may start again on its own after a failure: at most once in `MIC_REOPEN_MS`. */
  private mayReopen(): boolean {
    const now = this.d.now();
    if (!this.wakeWanted || now - this.reopenedAt < MIC_REOPEN_MS) return false;
    this.reopenedAt = now;
    return true;
  }

  private pressSends(): boolean {
    return this.d.settings()?.tapSend === 'press';
  }

  /**
   * A press that may still be a tap: with a cloud voice and "When I press again" main keeps its audio until it hears
   * which one it is, so tell it once the key is down longer than a tap.
   */
  private watchHold(): void {
    clearTimeout(this.holdTimer);
    if (!this.pressSends() || this.d.settings()?.voiceMode === 'local') return;
    this.holdTimer = setTimeout(() => {
      const s = this.session;
      if (this.pressedAt === undefined || s?.trigger !== 'push' || s.ended) return;
      s.held = true;
      if (s.id) this.tellHold(s);
    }, TAP_MS);
  }

  private tellHold(s: Session): void {
    void this.d.bridge.invoke('voice.hold', { sessionId: s.id! }).catch((err: unknown) => this.failed(s, err));
  }

  /** The press was a tap. Main refuses it when it must transcribe it here and has no speech model: offer the download. */
  private tellTap(s: Session): void {
    void this.d.bridge.invoke('voice.tap', { sessionId: s.id! }).catch((err: unknown) => {
      if (needsModel(err)) this.offerModel();
      else this.failed(s, err);
    });
  }

  /** A push or a tap still takes what is said: the next press ends it (once it is transcribed, that starts a new one). */
  private listening(): boolean {
    const s = this.session;
    return !!s && s.trigger !== 'wake' && !s.ended && !s.transcribing;
  }

  /** Report what came of a press to main. */
  private report(source: VoicePressSource, outcome: VoicePressedInput['outcome']): void {
    void this.d.bridge.invoke('voice.pressed', { source, outcome }).catch(() => undefined);
  }

  /** The outcome of the press that started this session, once: only the first one counts. */
  private settle(s: Session, outcome: VoicePressedInput['outcome']): void {
    if (!s.press) return;
    this.report(s.press, outcome);
    s.press = undefined;
  }

  /** This press ends the tapped session (a tap that did not listen yet is given up on: nothing was heard). */
  private endByPress(source: VoicePressSource): void {
    if (this.session) this.settle(this.session, 'cancelled');
    this.report(source, 'ended');
    void this.stop(false);
  }

  /** `keepError`: the wake word's session comes back on its own, so what the last session reported stays on screen. */
  private async start(trigger: VoiceTrigger, { press, keepError = false }: { press?: VoicePressSource; keepError?: boolean } = {}): Promise<void> {
    const o = this.d.settings();
    if (!o?.enabled) {
      if (!press) return;
      const why = o ? 'off' : 'failed';
      useVoiceIn.setState({ needsModel: false, error: VOICE_PRESS_LINES[why], failure: why });
      return this.report(press, why);
    }
    if (this.d.needsHttps?.()) {
      if (!press) return;
      useVoiceIn.setState({ needsModel: false, error: this.line('mic-needs-https'), failure: 'mic-needs-https' });
      return this.report(press, 'mic-needs-https');
    }
    const model = useVoiceIn.getState().model;
    // A push or a tap with a cloud voice needs no local model (main falls back to it, and says so, if it must). While
    // the model downloads (voice setup), a push or a tap is kept by main and sent once it is ready.
    if (model && !model.installed && (trigger === 'wake' || o.voiceMode === 'local') && !(trigger !== 'wake' && model.download)) {
      if (press) this.report(press, this.offerModel());
      return;
    }
    // One session at a time: a push takes over from the wake word's session (same microphone).
    const before = this.session;
    if (before) {
      before.ended = before.cancelled = true;
      this.settle(before, 'cancelled');
      // A request being transcribed is still sent: it is closed, not cancelled.
      const cancel = before.trigger === 'wake' || !before.transcribing;
      if (before.id) void this.d.bridge.invoke('voice.close', { sessionId: before.id, cancel }).catch(() => undefined);
    }
    const s: Session = { id: undefined, trigger, press, queued: [], queuedSamples: 0, ended: false, transcribing: false, cancelled: false };
    this.session = s;
    this.wakeAgain = false;
    useVoiceIn.setState({ opening: !!press, pressed: !!press, partial: '', spoken: 0, tapped: trigger === 'toggle', pressSends: trigger === 'toggle' && this.pressSends(), needsModel: false, ...(keepError ? {} : { error: null, failure: null, notices: [] }) });
    try {
      await this.ensureMic();
      // Ended while the microphone was opening: `openMic` kept the stream only if another session uses it.
      if (s.ended) return;
      const { sessionId } = await this.d.bridge.invoke('voice.open', { trigger });
      if (s.ended || this.session !== s) {
        void this.d.bridge.invoke('voice.close', { sessionId, cancel: true }).catch(() => undefined);
        return;
      }
      s.id = sessionId;
      this.own.add(sessionId);
      const early = this.endedEarly.get(sessionId);
      this.endedEarly.clear();
      if (early) {
        this.settle(s, 'cancelled');
        useVoiceIn.setState({ state: 'idle', opening: false });
        return this.onEvent({ kind: 'closed', sessionId, reason: early });
      }
      this.settle(s, 'listening');
      // Main's `state` for it came before this answer, when its id was not known yet (`onEvent` ignores those).
      useVoiceIn.setState({ state: trigger === 'wake' ? 'spotting' : 'listening', opening: false });
      // A tap that came before main answered.
      if (s.trigger === 'toggle' && trigger === 'push') this.tellTap(s);
      else if (s.held) this.tellHold(s);
      for (const pcm of s.queued.splice(0)) this.sendAudio(s, pcm);
    } catch (err) {
      this.endedEarly.clear();
      if (this.session === s) {
        this.session = undefined;
        // The earlier session's `idle` was not this one's to show.
        useVoiceIn.setState({ state: 'idle', opening: false });
      }
      // Dropped by the person, or another session took over (it waits for the same microphone and reports for itself).
      if (s.cancelled || this.session) return;
      let outcome: VoicePressedInput['outcome'];
      if (needsModel(err)) outcome = this.offerModel();
      else {
        const why = this.startError(err);
        outcome = why.outcome;
        // Web mode: the wake word listens in another tab, which is as it should be; and with no connection the line about
        // it stays, or the banner says so.
        const quiet = trigger === 'wake' && (otherTabListens(err) || !!connectionLostLine(err));
        if (!quiet) useVoiceIn.setState({ error: why.line, failure: why.outcome });
      }
      this.settle(s, outcome);
      this.closeMic();
      if (trigger === 'wake' && otherTabListens(err) && this.wakeAgain && this.wakeWanted) return this.start('wake', { keepError: true });
    }
  }

  /** The first-use offer of the speech model, once a session: after Not now, only where to set voice up. */
  private offerModel(): 'needs-model' | 'not-set-up' {
    const { declined, model } = useVoiceIn.getState();
    if (declined) {
      useVoiceIn.setState({ error: VOICE_NOT_SET_UP, failure: 'not-set-up' });
      return 'not-set-up';
    }
    // The offer states the model and its size: before the status is known, only the line can show.
    useVoiceIn.setState({ failure: 'needs-model', ...(model ? { needsModel: true, error: null } : { error: VOICE_PRESS_LINES['needs-model'] }) });
    return 'needs-model';
  }

  /** End the session (sending what was heard unless `cancel`); with the wake word on, go back to its session. */
  private async stop(cancel: boolean): Promise<void> {
    const s = this.session;
    if (!s || s.ended) return;
    s.ended = true;
    s.cancelled = cancel;
    this.session = undefined;
    // Main may never hear of it (the microphone was still opening), so no `idle` comes for it.
    if (!s.id) useVoiceIn.setState({ state: 'idle', opening: false });
    // Shown at once, not when main has answered: over a slow connection a second press would come before that.
    else useVoiceIn.setState(cancel ? { state: 'idle', partial: '', spoken: 0 } : { state: 'transcribing' });
    this.settle(s, 'cancelled');
    if (s.id && cancel) this.own.delete(s.id);
    if (!cancel) this.finishing = s;
    if (s.id) await this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel }).catch((err: unknown) => this.failed(s, err));
    if (this.finishing === s) this.finishing = undefined;
    await this.afterSession(s);
  }

  private async afterSession(s: Session): Promise<void> {
    if (this.session) return;
    if (this.wakeWanted && s.trigger !== 'wake') return this.start('wake', { keepError: true });
    this.closeMic();
  }

  /** The microphone is open when this resolves (unless every session that waited for it has ended). */
  private async ensureMic(): Promise<void> {
    if (this.mic && !this.micIsFallback && this.micFor.includes(this.choice().id)) return;
    this.micOpening ??= this.openMic();
    await this.micOpening;
    // The stand-in it meant to keep was closed meanwhile (let go, then pressed again at once).
    if (!this.mic && this.session) await this.ensureMic();
  }

  /** Ask for the microphone once, for at most `MIC_OPEN_MS`: `getUserMedia` may never answer. */
  private openMic(): Promise<void> {
    return new Promise((resolve, reject) => {
      let gaveUp = false;
      const timer = setTimeout(() => {
        gaveUp = true;
        this.micOpening = undefined;
        reject(new Error(MIC_NOT_OPENED));
      }, MIC_OPEN_MS);
      this.openChoice().then(
        (opened) => {
          // Too late: the next press may already have asked for another stream.
          if (gaveUp) return opened?.mic.close();
          clearTimeout(timer);
          this.micOpening = undefined;
          if (opened && this.session) this.useMic(opened);
          else opened?.mic.close();
          resolve();
        },
        (err: unknown) => {
          if (gaveUp) return;
          clearTimeout(timer);
          this.micOpening = undefined;
          reject(err as Error);
        },
      );
    });
  }

  private choice(): MicrophoneChoice {
    const o = this.d.settings();
    return { id: o?.microphoneId, label: o?.microphoneLabel };
  }

  /** The chosen microphone, or a connected one while it is missing; null: keep the stand-in that is open. */
  private async openChoice(): Promise<ChoiceOpened | null> {
    const choice = this.choice();
    if (this.mic && this.micIsFallback && this.micFor.includes(choice.id) && chooseMicrophone(choice, await this.d.listMicrophones()).kind !== 'chosen') return null;
    // Only for a press: the wake word starts with none to use.
    let audio = this.session?.press ? this.d.prepareAudio?.() : undefined;
    const take = () => {
      const ctx = audio;
      audio = undefined;
      return ctx;
    };
    try {
      return { choice, ...(await openChosenMicrophone(choice, { open: (o) => this.d.openMicrophone({ ...o, audio: take }), list: () => this.d.listMicrophones() })) };
    } finally {
      // No microphone came to use it.
      void take()?.close().catch(() => undefined);
    }
  }

  private useMic({ mic, choice, fallback, save }: ChoiceOpened): void {
    // It opened without a press (the wake word), so a refusal said before no longer holds.
    if (useVoiceIn.getState().failure === 'mic-blocked') useVoiceIn.setState({ error: null, failure: null });
    // It replaces the one that was open (another choice, or the chosen one is back).
    if (this.mic) this.closeMic();
    this.micFor = save ? [choice.id, save.id] : [choice.id];
    this.micIsFallback = !!fallback;
    if (!fallback) {
      this.noticedFor = undefined;
      useVoiceIn.setState({ micNotice: null });
    } else if (this.noticedFor !== choice.id) {
      this.noticedFor = choice.id;
      useVoiceIn.setState({ micNotice: fallbackNotice(choice, fallback) });
    }
    // Not when the person picked another one meanwhile.
    if (save && this.choice().id === choice.id)
      void this.d.bridge.invoke('settings.update', { patch: { orchestrator: { microphoneId: save.id, microphoneLabel: save.label } } }).catch(() => undefined);
    this.mic = mic;
    this.offAudio = mic.onAudio((samples) => this.onAudio(samples));
    this.levelTimer = setInterval(() => useVoiceIn.setState({ level: this.mic?.level ?? 0 }), 100);
    this.offEnded = mic.onEnded(() => this.micLost());
  }

  /**
   * The microphone went away (unplugged): drop the dead stream and end the session. What was heard is not sent: it may
   * be half a request. The wake word's session comes back once on its own; a push or a tap opens a new stream.
   */
  private micLost(): void {
    this.closeMic();
    const s = this.session;
    // Already ended (its last words are being transcribed): it needs no microphone any more.
    if (!s) return;
    s.ended = s.cancelled = true;
    this.session = undefined;
    if (s.id) void this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel: true }).catch(() => undefined);
    this.settle(s, 'failed');
    useVoiceIn.setState({ error: MIC_DISCONNECTED, opening: false });
    if (this.mayReopen()) void this.start('wake', { keepError: true });
  }

  private closeMic(): void {
    this.offAudio?.();
    this.offAudio = undefined;
    this.offEnded?.();
    this.offEnded = undefined;
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = undefined;
    this.mic?.close();
    this.mic = undefined;
    useVoiceIn.setState({ level: 0 });
  }

  private onAudio(samples: Float32Array): void {
    const s = this.session;
    if (!s || s.ended) return;
    const pcm = toBase64(floatToPcm16(samples));
    if (!s.id) {
      s.queued.push(pcm);
      s.queuedSamples += samples.length;
      // Never a request with a hole in it.
      if (s.queuedSamples > (OPENING_MAX_MS / 1000) * VOICE_SAMPLE_RATE) this.lose(s, OPENED_TOO_LATE);
      return;
    }
    this.sendAudio(s, pcm);
  }

  private sendAudio(s: Session, pcm: string): void {
    void this.d.bridge.invoke('voice.audio', { sessionId: s.id!, pcm }).catch((err: unknown) => this.failed(s, err));
  }

  /** Why a press could not start: the microphone would not open, or main refused the session (`[code] message`). */
  private startError(err: unknown): { outcome: StartFailure; line: string } {
    const message = String((err as Error)?.message ?? err);
    if (message === MIC_NOT_OPENED) return { outcome: 'mic-not-opened', line: message };
    if (message === VOICE_PRESS_LINES['mic-needs-https']) return { outcome: 'mic-needs-https', line: message };
    const refused = /^\[[a-z_]+\]\s*/;
    // The browser may leave the message empty (OverconstrainedError): the name still says what it was.
    const text = refused.test(message) ? '' : `${(err as Error)?.name ?? ''} ${message}`;
    const outcome = /NotAllowed|Permission|denied/i.test(text)
      ? 'mic-blocked'
      : text && isMissingMicrophone(err)
        ? 'no-mic'
        : // Another program holds it, or the device failed.
          /NotReadable|Could not start|AbortError/i.test(text)
          ? 'mic-not-opened'
          : 'failed';
    if (outcome !== 'failed') return { outcome, line: this.line(outcome) };
    return { outcome, line: message.replace(refused, '').trim().slice(0, 300) || VOICE_PRESS_LINES.failed };
  }

  private onEvent(e: VoiceEvent): void {
    const s = this.session;
    switch (e.kind) {
      case 'state':
        // Another window's session, or this window's earlier one, is not ours to show (also before `voice.open` answers).
        if (e.sessionId && s && e.sessionId !== s.id) return;
        // Let go: the pill shows that it is being transcribed, which takes a while after a long message.
        if (!s && e.state !== 'idle' && !(e.state === 'transcribing' && e.sessionId && e.sessionId === this.finishing?.id)) return;
        if (s) s.transcribing = e.state === 'transcribing';
        useVoiceIn.setState({ state: e.state, ...(e.state === 'idle' || e.state === 'spotting' ? { partial: '', spoken: 0 } : {}) });
        return;
      case 'partial':
        if (s) useVoiceIn.setState({ partial: e.text });
        return;
      case 'spoken':
        if (s?.id === e.sessionId) useVoiceIn.setState({ spoken: e.seconds });
        return;
      case 'notice':
        if (this.own.has(e.sessionId)) useVoiceIn.setState(({ notices }) => ({ notices: notices.includes(e.notice) ? notices : [...notices, e.notice] }));
        return;
      case 'final': {
        // An earlier session's: it may show as sent, and what was heard so far of the new request stays. A cloud voice's
        // turn has no session id. An empty one says that nothing was heard, also after the key was let go.
        const earlier = !!s && !!e.sessionId && e.sessionId !== s.id;
        const ours = e.sessionId ? this.own.has(e.sessionId) : !!s;
        if ((ours && !earlier) || e.sent) useVoiceIn.setState({ last: { text: e.text, sent: e.sent }, ...(earlier ? {} : { partial: '' }) });
        if (!e.sessionId || e.sessionId === this.keptId) useVoiceIn.setState({ waiting: false });
        return;
      }
      case 'waiting':
        // Kept for the speech model: the pill says it goes out once the model is ready (no second press).
        if (!this.own.has(e.sessionId)) return;
        this.keptId = e.sessionId;
        useVoiceIn.setState({ waiting: true, partial: '' });
        return;
      case 'model':
        this.modelEvents++;
        useVoiceIn.setState({ model: e.status, ...(e.status.error ? { error: e.status.error } : {}) });
        if (e.status.installed) void this.syncWake();
        return;
      case 'closed':
        if (s && !s.id) this.endedEarly.set(e.sessionId, e.reason);
        if (s && s.id === e.sessionId) {
          s.ended = true;
          this.session = undefined;
          if (e.reason === 'replaced' && this.d.web && s.trigger !== 'wake') useVoiceIn.setState({ error: OTHER_TAB_LISTENS });
          // Main ended it (a toggle sent or timed out, an engine error) or gave the microphone slot to another
          // session, maybe in another window: close this window's microphone. Only after an ordinary end does the
          // wake word's session come back here; a replaced window leaves the slot to the one that took it.
          if (e.reason === 'replaced') {
            this.closeMic();
            // Another tab asked for the wake word before the server heard that this one got the focus: ask once more. The
            // server refuses it when that tab has the focus or a request.
            if (s.trigger === 'wake' && this.wakeWanted && this.d.now() - this.focusedAt < WAKE_FOCUS_MS) {
              this.focusedAt = -Infinity;
              void this.start('wake', { keepError: true });
            }
          } else void this.afterSession(s);
        }
        return;
      case 'toggle':
        this.toggle();
        return;
      // The same keys as `onKey`, pressed inside an iframe of this window (main/voice/push-to-talk-frame.ts).
      case 'press':
        this.push(true);
        return;
      case 'release':
        this.push(false);
        return;
      case 'cancel':
        this.cancel();
        return;
      case 'error':
        // Also after the key was let go: what was said is lost, so the person must hear of it.
        // Nothing of it was sent, so there is no gap to look for in a message.
        if (this.own.has(e.sessionId)) useVoiceIn.setState(({ notices }) => ({ error: e.message, notices: notices.filter((n) => n !== 'gap') }));
        if (this.own.has(e.sessionId) && e.sessionId === this.keptId) useVoiceIn.setState({ waiting: false });
        return;
      case 'speech':
        return;
    }
  }
}

/**
 * The keymap's combo of a key event ("Ctrl+Space"). Fields are copied one by one: on a real KeyboardEvent they are
 * prototype getters, which an object spread would drop.
 */
function keyCombo(e: VoiceKeyEvent): string {
  return comboFromEvent({
    key: e.key,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    metaKey: e.metaKey,
  });
}

/** Whether a key press is the push-to-talk shortcut (Settings `orchestrator.pushToTalk`). */
export function isPushToTalk(e: VoiceKeyEvent, pushToTalk: string, isMac: boolean): boolean {
  return keyCombo(e) === normalizeCombo(pushToTalk, isMac);
}

/**
 * Whether a key press belongs to holding push-to-talk: the shortcut, or its key repeating on its own once a modifier
 * was let go first (Space, just after Ctrl of Ctrl+Space).
 */
export function isPushToTalkHold(e: VoiceKeyEvent, pushToTalk: string, isMac: boolean): boolean {
  if (isPushToTalk(e, pushToTalk, isMac)) return true;
  const bare = keyCombo({ type: e.type, key: e.key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
  return !!e.repeat && bare === normalizeCombo(pushToTalk, isMac).split('+').pop();
}

/** Main refused it because the speech model is not on this computer. */
const needsModel = (err: unknown) => String((err as Error)?.message ?? err).startsWith('[needs_model]');

/** The server refused the wake word: it listens in another tab (or a request is being spoken there). */
const otherTabListens = (err: unknown) => String((err as Error)?.message ?? err).startsWith('[conflict]');

type StartFailure = 'mic-blocked' | 'no-mic' | 'mic-not-opened' | 'mic-needs-https' | 'failed';

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The window's controller (App mounts it with `connectVoiceIn`). */
export let voiceIn: VoiceInController | undefined;

export function connectVoiceIn(d: Omit<VoiceInDeps, 'openMicrophone' | 'listMicrophones'> & Partial<Pick<VoiceInDeps, 'openMicrophone' | 'listMicrophones'>>): () => void {
  const c = new VoiceInController({ openMicrophone: (o) => openMicrophone(o), listMicrophones, ...(d.web ? { needsHttps: microphoneNeedsHttps, prepareAudio: () => prepareAudio() } : {}), ...d });
  voiceIn = c;
  const off = c.connect();
  return () => {
    off();
    if (voiceIn === c) voiceIn = undefined;
  };
}
