import { create } from 'zustand';
import { floatToPcm16, type OideBridge, type OrchestratorSettings, type VoiceEvent, type VoiceModelStatus, type VoiceState, type VoiceTrigger } from '@oide/protocol';
import { normalizeCombo, comboFromEvent, type KeyEventLike } from '../keymap';
import { chooseMicrophone, fallbackNotice, isMissingMicrophone, openChosenMicrophone, type ListedMicrophone, type MicrophoneChoice, type OpenedMicrophone } from './chooseMicrophone';
import { listMicrophones, openMicrophone, type MicrophoneStream } from './microphone';

/**
 * Voice in, the window's side (ADR 0060, wiki voice-in.md).
 *
 * - **Push-to-talk.** The shortcut (Settings › Orchestrator, default Ctrl+Space) opens the microphone and a voice
 *   session at once. Let go after a hold: the utterance ends and is sent. Let go after a tap (under `TAP_MS`): it
 *   keeps listening until a pause, or until the next press. Esc drops what was heard. While no oIDE window has
 *   focus, main's global shortcut sends `toggle` (a tap). A press while a tapped request is being transcribed starts
 *   the next request; main still sends the earlier one.
 * - **Wake word** (off by default). Only while it is on does the microphone stay open between pushes; with it off,
 *   the microphone opens on a press and closes when the session ends.
 * - **The microphone fails.** One that does not open within `MIC_OPEN_MS` is given up on (its stream is closed if it
 *   still comes); one that goes away ends the session. Both say so, and the next press asks for a new stream.
 * - The microphone is one stream (`openMicrophone`); here it goes to main (`voice.audio`) and nowhere else. With a
 *   cloud realtime voice, main forwards it to the provider (wiki realtime-voice.md).
 * - Which microphone: the one chosen in Settings, or a connected one while it is missing (`chooseMicrophone.ts`).
 */

/** What `onKey` reads of a keyboard event. */
export type VoiceKeyEvent = Pick<KeyEventLike, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> & { type: string; repeat?: boolean };

/** A press shorter than this is a tap (toggle), not a hold. */
export const TAP_MS = 300;

/** How long a press waits for the microphone to open. */
export const MIC_OPEN_MS = 8000;

/** With the wake word on, a lost microphone is reopened on its own at most once in this time (never in a loop). */
export const MIC_REOPEN_MS = 60_000;

export const MIC_NOT_OPENED = 'The microphone did not open. Check that it is connected, or pick another in Settings › Orchestrator.';
export const MIC_STILL_OPENING = 'The microphone was still opening. Hold the key until you see Listening.';
export const MIC_DISCONNECTED = 'The microphone was disconnected.';

export interface VoiceInView {
  state: VoiceState;
  /** What was heard so far of the utterance. */
  partial: string;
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
  /** Another microphone listens because the chosen one is not connected; said once per disappearance. */
  micNotice: string | null;
}

export const useVoiceIn = create<VoiceInView>()(() => ({
  state: 'idle',
  partial: '',
  last: null,
  level: 0,
  model: null,
  needsModel: false,
  declined: false,
  waiting: false,
  error: null,
  micNotice: null,
}));

/** A press after the person said Not now to both offers: no third offer, only where to set voice up. */
export const VOICE_NOT_SET_UP = 'Voice is not set up. Set it up in Settings › Orchestrator; typing works now.';

type Bridge = Pick<OideBridge, 'invoke' | 'on'>;

export interface VoiceInDeps {
  bridge: Bridge;
  /** Settings › Orchestrator, or null before settings load. */
  settings(): OrchestratorSettings | null;
  openMicrophone(o: { deviceId?: string }): Promise<MicrophoneStream>;
  listMicrophones(): Promise<readonly ListedMicrophone[]>;
  isMac: boolean;
  now(): number;
}

interface Session {
  id: string | undefined;
  trigger: VoiceTrigger;
  /** Chunks captured before main gave the session id. */
  queued: string[];
  ended: boolean;
  /** Main is turning what was said into text (its `transcribing` state): the next press starts a new session. */
  transcribing: boolean;
  /** Dropped (Esc, the wake word turned off, another session took over): a microphone error that comes later is not shown. */
  cancelled: boolean;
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
  /** When the push-to-talk key went down (a hold or a tap is decided when it goes up). */
  private pressedAt: number | undefined;
  /** The press that is down started a session (not the one that stopped a toggled session). */
  private pressStarted = false;
  private levelTimer: ReturnType<typeof setInterval> | undefined;
  private offEvents: (() => void) | undefined;
  private wakeWanted = false;

  constructor(private readonly d: VoiceInDeps) {}

  /** Listen to main's `voice.event` and load the model status. Returns a stop. */
  connect(): () => void {
    this.offEvents = this.d.bridge.on('voice.event', (e) => this.onEvent(e));
    void this.d.bridge
      .invoke('voice.status', undefined)
      .then((s) => useVoiceIn.setState({ model: s.model }))
      .catch(() => undefined);
    void this.syncWake();
    return () => this.dispose();
  }

  /** The push-to-talk key (or the orchestrator button) went down (`true`) or up (`false`). */
  push(down: boolean): void {
    if (down) {
      if (this.pressedAt !== undefined) return;
      this.pressedAt = this.d.now();
      if (this.listening()) {
        // A toggled session is listening: this press ends it.
        this.pressStarted = false;
        void this.stop(false);
        return;
      }
      this.pressStarted = true;
      void this.start('push');
      return;
    }
    if (this.pressedAt === undefined) return;
    const held = this.d.now() - this.pressedAt;
    this.pressedAt = undefined;
    if (!this.pressStarted) return;
    this.pressStarted = false;
    const s = this.session;
    if (!s || s.trigger !== 'push' || s.ended) return;
    if (held < TAP_MS) {
      s.trigger = 'toggle';
      if (s.id) void this.d.bridge.invoke('voice.tap', { sessionId: s.id }).catch(() => undefined);
      return;
    }
    const opening = !this.mic;
    void this.stop(false);
    if (opening) useVoiceIn.setState({ error: MIC_STILL_OPENING });
  }

  /** The orchestrator button is held (`true`) or let go: always a hold, never a tap (the button tells them apart). */
  hold(down: boolean): void {
    if (down) return this.push(true);
    this.pressedAt = this.pressedAt === undefined ? undefined : this.pressedAt - TAP_MS;
    this.push(false);
  }

  /** A tap from main's global shortcut (no oIDE window had focus). */
  toggle(): void {
    if (this.listening()) void this.stop(false);
    else void this.start('toggle');
  }

  /** Esc: drop what was heard; nothing is sent. */
  cancel(): boolean {
    const s = this.session;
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
      if (keyCombo(e) !== want) return false;
      if (!e.repeat) this.push(true);
      return true;
    }
    if (e.type === 'keyup' && this.pressedAt !== undefined) {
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
    useVoiceIn.setState({ needsModel: false, error: null });
    const s = await this.d.bridge.invoke('voice.downloadModel', undefined);
    useVoiceIn.setState({ model: s.model });
  }

  async cancelDownload(): Promise<void> {
    const s = await this.d.bridge.invoke('voice.cancelDownload', undefined);
    useVoiceIn.setState({ model: s.model });
  }

  dismissModelPrompt(): void {
    useVoiceIn.setState({ needsModel: false, declined: true });
  }

  /** Open or close the wake word's always-open session to match settings (on settings change). */
  async syncWake(): Promise<void> {
    const o = this.d.settings();
    // The wake word is spotted on the device in every voice mode (with a cloud voice, only what follows it is sent).
    const want = !!o && o.enabled && o.wakeWord && useVoiceIn.getState().model?.installed === true;
    this.wakeWanted = want;
    const s = this.session;
    if (want && !s) await this.start('wake');
    else if (!want && s?.trigger === 'wake') await this.stop(true);
  }

  /** The choice changed in Settings: an open microphone (the wake word keeps it open) switches to it. */
  async syncMicrophone(): Promise<void> {
    await this.micOpening?.catch(() => undefined);
    if (!this.mic || this.micFor.includes(this.choice().id)) return;
    try {
      await this.ensureMic();
    } catch (err) {
      useVoiceIn.setState({ error: micError(err) });
    }
  }

  dispose(): void {
    this.offEvents?.();
    this.offEvents = undefined;
    const s = this.session;
    if (s?.id) void this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel: true }).catch(() => undefined);
    if (s) s.ended = s.cancelled = true;
    this.session = undefined;
    this.closeMic();
  }

  // ------------------------------------------------------------------ internals

  /** A push or a tap still takes what is said: the next press ends it (once it is transcribed, that starts a new one). */
  private listening(): boolean {
    const s = this.session;
    return !!s && s.trigger !== 'wake' && !s.ended && !s.transcribing;
  }

  /** `keepError`: the wake word's session comes back on its own, so what the last session reported stays on screen. */
  private async start(trigger: VoiceTrigger, keepError = false): Promise<void> {
    const o = this.d.settings();
    if (!o?.enabled) return;
    const model = useVoiceIn.getState().model;
    // A push or a tap with a cloud voice needs no local model (main falls back to it, and says so, if it must). While
    // the model downloads (voice setup), a push or a tap is kept by main and sent once it is ready.
    if (model && !model.installed && (trigger === 'wake' || o.voiceMode === 'local') && !(trigger !== 'wake' && model.download)) {
      if (trigger !== 'wake') this.offerModel();
      return;
    }
    // One session at a time: a push takes over from the wake word's session (same microphone).
    const before = this.session;
    if (before) {
      before.ended = before.cancelled = true;
      // A request being transcribed is still sent: it is closed, not cancelled.
      const cancel = before.trigger === 'wake' || !before.transcribing;
      if (before.id) void this.d.bridge.invoke('voice.close', { sessionId: before.id, cancel }).catch(() => undefined);
    }
    const s: Session = { id: undefined, trigger, queued: [], ended: false, transcribing: false, cancelled: false };
    this.session = s;
    useVoiceIn.setState({ partial: '', needsModel: false, ...(keepError ? {} : { error: null }) });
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
      // Main's `state` for it came before this answer, when its id was not known yet (`onEvent` ignores those).
      useVoiceIn.setState({ state: trigger === 'wake' ? 'spotting' : 'listening' });
      // A tap that came before main answered.
      if (s.trigger === 'toggle' && trigger === 'push') void this.d.bridge.invoke('voice.tap', { sessionId }).catch(() => undefined);
      for (const pcm of s.queued.splice(0)) this.sendAudio(sessionId, pcm);
    } catch (err) {
      if (this.session === s) {
        this.session = undefined;
        // The earlier session's `idle` was not this one's to show.
        useVoiceIn.setState({ state: 'idle' });
      }
      // Dropped by the person, or another session took over (it waits for the same microphone and reports for itself).
      if (s.cancelled || this.session) return;
      const message = String((err as Error)?.message ?? err);
      if (message.startsWith('[needs_model]')) this.offerModel();
      else useVoiceIn.setState({ error: micError(err) });
      this.closeMic();
    }
  }

  /** The first-use offer of the speech model, once a session: after Not now, only where to set voice up. */
  private offerModel(): void {
    if (useVoiceIn.getState().declined) useVoiceIn.setState({ error: VOICE_NOT_SET_UP });
    else useVoiceIn.setState({ needsModel: true });
  }

  /** End the session (sending what was heard unless `cancel`); with the wake word on, go back to its session. */
  private async stop(cancel: boolean): Promise<void> {
    const s = this.session;
    if (!s || s.ended) return;
    s.ended = true;
    s.cancelled = cancel;
    this.session = undefined;
    // Main may never hear of it (the microphone was still opening), so no `idle` comes for it.
    if (!s.id) useVoiceIn.setState({ state: 'idle' });
    if (s.id) await this.d.bridge.invoke('voice.close', { sessionId: s.id, cancel }).catch(() => undefined);
    await this.afterSession(s);
  }

  private async afterSession(s: Session): Promise<void> {
    if (this.session) return;
    if (this.wakeWanted && s.trigger !== 'wake') return this.start('wake', true);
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
    return { choice, ...(await openChosenMicrophone(choice, { open: (o) => this.d.openMicrophone(o), list: () => this.d.listMicrophones() })) };
  }

  private useMic({ mic, choice, fallback, save }: ChoiceOpened): void {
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
    useVoiceIn.setState({ error: MIC_DISCONNECTED });
    const now = this.d.now();
    if (!this.wakeWanted || now - this.reopenedAt < MIC_REOPEN_MS) return;
    this.reopenedAt = now;
    void this.start('wake', true);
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
      // Keep at most ~2 s while main opens the session.
      if (s.queued.length < 16) s.queued.push(pcm);
      return;
    }
    this.sendAudio(s.id, pcm);
  }

  private sendAudio(sessionId: string, pcm: string): void {
    void this.d.bridge.invoke('voice.audio', { sessionId, pcm }).catch(() => undefined);
  }

  private onEvent(e: VoiceEvent): void {
    const s = this.session;
    switch (e.kind) {
      case 'state':
        // Another window's session, or this window's earlier one, is not ours to show (also before `voice.open` answers).
        if (e.sessionId && s && e.sessionId !== s.id) return;
        if (!s && e.state !== 'idle') return;
        if (s) s.transcribing = e.state === 'transcribing';
        useVoiceIn.setState({ state: e.state, ...(e.state === 'idle' || e.state === 'spotting' ? { partial: '' } : {}) });
        return;
      case 'partial':
        if (s) useVoiceIn.setState({ partial: e.text });
        return;
      case 'final': {
        // It has no session id. With local voice a session's own comes while it is transcribed, so any other one is an
        // earlier session's: it may show as sent, and what was heard so far of the new request stays.
        const earlier = !!s && !s.transcribing && this.d.settings()?.voiceMode === 'local';
        if ((s && !earlier) || e.sent) useVoiceIn.setState({ last: { text: e.text, sent: e.sent }, ...(earlier ? {} : { partial: '' }) });
        useVoiceIn.setState({ waiting: false });
        return;
      }
      case 'waiting':
        // Kept for the speech model: the pill says it goes out once the model is ready (no second press).
        if (s?.id === e.sessionId || !s) useVoiceIn.setState({ waiting: true, partial: '' });
        return;
      case 'model':
        useVoiceIn.setState({ model: e.status, ...(e.status.error ? { error: e.status.error } : {}) });
        if (e.status.installed) void this.syncWake();
        return;
      case 'closed':
        if (s && s.id === e.sessionId) {
          s.ended = true;
          this.session = undefined;
          // Main ended it (a toggle sent or timed out, an engine error) or gave the microphone slot to another
          // session, maybe in another window: close this window's microphone. Only after an ordinary end does the
          // wake word's session come back here; a replaced window leaves the slot to the one that took it.
          if (e.reason === 'replaced') this.closeMic();
          else void this.afterSession(s);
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
        if (s || useVoiceIn.getState().waiting) useVoiceIn.setState({ error: e.message, waiting: false });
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

/** A readable line for a microphone that would not open. */
function micError(err: unknown): string {
  // The browser may leave the message empty (OverconstrainedError): the name still says what it was.
  const name = String((err as Error)?.name ?? '');
  const message = String((err as Error)?.message ?? err);
  if (/NotAllowed|Permission|denied/i.test(`${name} ${message}`)) return 'oIDE may not use the microphone. Allow it in your system settings, then try again.';
  if (isMissingMicrophone(err)) return 'No microphone was found.';
  const text = message.replace(/^\[[a-z_]+\]\s*/, '').trim().slice(0, 300);
  return text || `The microphone did not open${name && name !== 'Error' ? ` (${name})` : ''}. Try again.`;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The window's controller (App mounts it with `connectVoiceIn`). */
export let voiceIn: VoiceInController | undefined;

export function connectVoiceIn(d: Omit<VoiceInDeps, 'openMicrophone' | 'listMicrophones'> & Partial<Pick<VoiceInDeps, 'openMicrophone' | 'listMicrophones'>>): () => void {
  const c = new VoiceInController({ openMicrophone: (o) => openMicrophone(o), listMicrophones, ...d });
  voiceIn = c;
  const off = c.connect();
  return () => {
    off();
    if (voiceIn === c) voiceIn = undefined;
  };
}
