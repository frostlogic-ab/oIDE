import {
  realtimeFallbackMessage,
  realtimeVoiceInstructions,
  REALTIME_AUDIO_CHUNK_MAX,
  REALTIME_SEND_TOOL,
  VOICE_SAMPLE_RATE,
  VOICE_UTTERANCE_MAX_MS,
  type OrchestratorRealtimeProvider,
  type OrchestratorSettings,
  type RealtimeFallbackReason,
  type RealtimeVoiceEvent,
  type VoiceEvent,
} from '@oide/protocol';
import { secretKeys, type SecretStore } from '@oide/store';
import type { BrowserTab } from '../../context.js';
import { withoutInternalIds } from '../kokoro-text.js';
import { adapterFor, REALTIME_DEFAULT_MODELS, REALTIME_ENDPOINTS, type ProviderEvent, type RealtimeAdapter, type RealtimeEndpoint } from './providers.js';

/**
 * The cloud realtime voice (ADR 0059 Decision 10, wiki realtime-voice.md): an optional OpenAI Realtime or Gemini Live
 * model on the person's own API key, in front of the CLI orchestrator. It is strictly voice:
 *
 * - It hears the person (the microphone stream of a voice session) and speaks (`realtime.event` `audio`).
 * - Its one tool is `orchestrator_send { text }`, which becomes `orchestrator.send(text, 'voice')`. Nothing else of
 *   oIDE reaches it: no MCP tools, artifacts, files or prompts.
 * - The orchestrator's replies reach it as text (`relay`), and it says them in its own words.
 * - Approvals stay in oIDE: the provider's input transcript goes to `heard` (the countdown's cancel words), never
 *   to the model as a decision.
 * - The connection is open only while a voice session listens, and for a short while after (to say the answer):
 *   until the model and the orchestrator are done and `LINGER_MS` pass with nothing new, at most `MAX_LINGER_MS`.
 * - A missing or refused key, or a provider it cannot reach, falls back to local voice (`fallback`): a toast, a
 *   spoken line (`speak-locally`), telemetry with the reason, and the session's audio so far is handed back to local
 *   speech-to-text. A reply it took but could not say before the connection closed is said with local voice too.
 * - One window or browser tab hears it (`speaker`): the one that holds the voice session, or held the last one. When it
 *   closes or drops, the connection closes too: nobody would hear the answer, and it is billed.
 * - While notifications are paused (`paused`, Do not disturb) the person can still talk to it, but nothing is said: the
 *   window gets no `audio` and no `speak-locally`, and the model gets no replies to say. `pause()` when one starts.
 *
 * The key is read here and nowhere else (`secrets.get`), sent only to its provider, and never logged: every text
 * that could hold it (a URL, a provider error) goes through `scrub` first.
 */

/** Wait for the provider to take the setup before falling back as `unreachable`. */
export const READY_TIMEOUT_MS = 8000;
/** After the person stopped talking: close once nothing happened this long (and the model and orchestrator are done). */
export const LINGER_MS = 10_000;
/** After the person stopped talking: close at the latest this long after. */
export const MAX_LINGER_MS = 120_000;
/** After an `unreachable` or `dropped` fallback, sessions use local voice this long before trying the provider again. */
export const RETRY_AFTER_MS = 60_000;
/** Audio kept while the connection opens (handed back to local voice when it fails). */
const BUFFER_MAX_SAMPLES = Math.round((VOICE_UTTERANCE_MAX_MS * VOICE_SAMPLE_RATE) / 1000);

/** What the voice-in session hears back from its link to the provider. */
export interface RealtimeLink {
  /** The provider is not available: carry on with local voice; `buffered` is the session's audio it never sent. */
  fallback(buffered: Float32Array[], reason: RealtimeFallbackReason): void;
  /** The provider took the session's audio (after `close`): the session is over on this side. */
  ended(): void;
}

/** The WHATWG WebSocket main uses (Node's global one; tests may pass another). */
export interface RealtimeSocket {
  binaryType: string;
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: { data?: unknown; code?: number; reason?: string }) => void): void;
}
export type RealtimeSocketCtor = new (url: string, protocols?: string[]) => RealtimeSocket;

export interface RealtimeVoiceDeps {
  settings(): OrchestratorSettings;
  /** The secret store: the realtime voice key is read here only (`voice:<provider>`). */
  secrets: Pick<SecretStore, 'get' | 'has'>;
  /** `orchestrator.send(text, 'voice', tab)`; `tab`: the id of the browser tab the person spoke in (web mode). */
  send(text: string, tab?: string): Promise<void>;
  /** Notifications are paused (Do not disturb): nothing is said aloud. */
  paused?(): boolean;
  /** True while the orchestrator works on a turn (the connection stays open to say its answer). */
  orchestratorBusy(): boolean;
  /** `realtime.event` when the session came with no `speaker`. */
  emit(e: RealtimeVoiceEvent): void;
  /** `voice.event` to the window (the provider's input transcript, shown in the listening pill). */
  voiceEvent(e: VoiceEvent): void;
  /** Every input transcript, so a cancel word stops a countdown here, never decided by the model (`ConfirmationService.hear`). */
  heard(text: string): void;
  track?(props: { provider: OrchestratorRealtimeProvider; reason: RealtimeFallbackReason }): void;
  log?(message: string, detail?: unknown): void;
  WebSocket?: RealtimeSocketCtor;
  fetch?: typeof fetch;
  endpoints?: Partial<Record<OrchestratorRealtimeProvider, RealtimeEndpoint>>;
  now?(): number;
}

interface Attached {
  id: string;
  link: RealtimeLink;
  /** Audio not yet sent (while the connection opens). */
  buffered: Float32Array[];
  samples: number;
  /** The person stopped talking; the turn closes once the connection is ready. */
  closing: boolean;
}

/** Text for the model: the orchestrator's reply to say, or the person's words (after the wake word, transcribed here). */
interface Pending {
  text: string;
  from: 'orchestrator' | 'person';
  /** The person's words when the provider never got them: they go to the orchestrator directly. */
  fallback?: () => void;
}

class Connection {
  state: 'connecting' | 'ready' | 'closed' = 'connecting';
  session: Attached | undefined;
  /** Text waiting for the connection, or for the model's current response to end. */
  pending: Pending[] = [];
  responding = false;
  /** A response is due once the current one ends (OpenAI refuses two at once). */
  respondDue = false;
  /** The response under way was meant for another window or tab: its sound is dropped. */
  muted = false;
  /** When the person last stopped talking (linger), and when anything last happened. */
  detachedAt = 0;
  lastActivity = 0;
  readyTimer: ReturnType<typeof setTimeout> | undefined;
  lingerTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    readonly provider: OrchestratorRealtimeProvider,
    readonly config: string,
    readonly adapter: RealtimeAdapter,
    readonly ws: RealtimeSocket,
  ) {}
}

export class RealtimeVoiceService {
  private conn: Connection | undefined;
  /** Providers that fell back: sessions go to local voice until `until` (or the key changes). */
  private readonly down = new Map<OrchestratorRealtimeProvider, { reason: RealtimeFallbackReason; until: number }>();
  private keyWords: string[] = [];
  /** The window or tab that hears the voice. Kept after the connection closed (its last words may still play). */
  private speaker: BrowserTab | undefined;
  private leaveSpeaker: (() => void) | undefined;

  constructor(private readonly d: RealtimeVoiceDeps) {}

  /** The cloud provider a new voice session should talk to, or undefined: local voice. */
  provider(): OrchestratorRealtimeProvider | undefined {
    const mode = this.d.settings().voiceMode;
    if (mode === 'local') return undefined;
    const down = this.down.get(mode);
    if (down && this.now() < down.until) return undefined;
    if (down) this.down.delete(mode);
    return mode;
  }

  /** Open (or reuse) the connection for a voice session; `initial` is audio heard before it, `speaker` hears the answer. */
  open(sessionId: string, link: RealtimeLink, initial: Float32Array[] = [], speaker?: BrowserTab): void {
    this.speakTo(speaker);
    const got = this.acquire();
    if (typeof got === 'string') return link.fallback(initial, got);
    const c = got;
    if (c.session) {
      // One microphone: an older session still attached gives way.
      const old = c.session;
      c.session = undefined;
      old.link.ended();
    }
    if (c.lingerTimer) clearTimeout(c.lingerTimer);
    c.lingerTimer = undefined;
    const s: Attached = { id: sessionId, link, buffered: [], samples: 0, closing: false };
    c.session = s;
    c.lastActivity = this.now();
    for (const chunk of initial) this.audio(sessionId, chunk);
  }

  /** One chunk of the session's microphone (16 kHz mono). */
  audio(sessionId: string, samples: Float32Array): void {
    const c = this.conn;
    const s = c?.session;
    if (!c || !s || s.id !== sessionId || s.closing) return;
    if (c.state === 'ready') return this.sendAll(c, c.adapter.audio(samples));
    if (s.samples + samples.length > BUFFER_MAX_SAMPLES) return;
    s.buffered.push(samples);
    s.samples += samples.length;
  }

  /**
   * The person stopped talking (`cancel`: Esc, drop it). A cancel closes the connection at once and stops the voice;
   * otherwise the turn closes and the connection stays to say the answer.
   */
  close(sessionId: string, cancel: boolean): void {
    const c = this.conn;
    const s = c?.session;
    if (!c || !s || s.id !== sessionId) return;
    if (cancel) {
      c.session = undefined;
      this.closeConnection(c, true);
      s.link.ended();
      return;
    }
    s.closing = true;
    if (c.state === 'ready') this.endTurn(c);
  }

  /**
   * The person's request, already transcribed on the device (the wake word and the request in one breath): only the
   * words after the wake word go to the model, as text. `fallback` runs when the provider is not available (the words
   * then go to the orchestrator directly).
   */
  ask(text: string, fallback: () => void, speaker?: BrowserTab): void {
    const t = text.trim();
    if (!t) return;
    this.speakTo(speaker);
    const got = this.acquire();
    if (typeof got === 'string') return fallback();
    got.lastActivity = this.now();
    got.pending.push({ text: t.slice(0, 4000), from: 'person', fallback });
    if (got.state === 'ready') this.flushPending(got);
    else if (!got.session) got.detachedAt = this.now();
  }

  /**
   * The orchestrator's reply (or a line it says, or an oIDE notice it passes on): the model says it in its own words.
   * True only when a ready connection took it (then local voice stays quiet); false: speak it locally. A reply it took
   * but could not say before the connection closed is pushed back as `speak-locally`. The model never gets oIDE's
   * internal ids, so it cannot read one out; the panel shows the whole reply.
   */
  relay(text: string): boolean {
    const c = this.conn;
    const t = withoutInternalIds(text).trim();
    // Paused: not said at all (local voice stays quiet too).
    if (!c || c.state !== 'ready' || !t || this.d.paused?.()) return false;
    c.lastActivity = this.now();
    c.pending.push({ text: t.slice(0, 4000), from: 'orchestrator' });
    this.flushPending(c);
    return true;
  }

  /** True while a connection is open (or opening). */
  get active(): boolean {
    return !!this.conn && this.conn.state !== 'closed';
  }

  /**
   * Notifications were paused: stop the voice at once and drop the replies that wait. The connection and the person's
   * own words stay: they can still talk to it.
   */
  pause(): void {
    if (this.conn) this.conn.pending = this.conn.pending.filter((p) => p.from === 'person');
    this.emit({ kind: 'audio-stop' });
  }

  /** Esc twice, the orchestrator stopped: close the connection now and stop the voice. */
  closeAll(): void {
    const c = this.conn;
    if (!c) return;
    const s = c.session;
    c.session = undefined;
    this.closeConnection(c, true);
    s?.link.ended();
  }

  /** The key for `provider` was saved or removed: try it again on the next session. */
  keyChanged(provider: OrchestratorRealtimeProvider): void {
    this.down.delete(provider);
    if (this.conn?.provider === provider) this.closeAll();
  }

  dispose(): void {
    this.closeAll();
    this.leaveSpeaker?.();
  }

  // ------------------------------------------------------------------ internals

  private emit(e: RealtimeVoiceEvent): void {
    if (this.speaker) this.speaker.emit('realtime.event', e);
    else this.d.emit(e);
  }

  /**
   * The person talks in this window or tab now: it alone hears the voice. The one before falls silent, and the rest of an
   * answer meant for it is dropped.
   */
  private speakTo(speaker: BrowserTab | undefined): void {
    if (speaker === this.speaker) return;
    const c = this.conn;
    if (this.speaker) {
      this.emit({ kind: 'audio-stop' });
      if (c) this.emit({ kind: 'connection', provider: c.provider, state: 'closed' });
    }
    this.leaveSpeaker?.();
    this.speaker = speaker;
    this.leaveSpeaker = speaker?.onGone(() => this.closeAll());
    if (!c) return;
    c.muted = c.responding;
    this.emit({ kind: 'connection', provider: c.provider, state: c.state === 'ready' ? 'open' : 'connecting' });
  }

  /** Something the window says aloud: dropped while notifications are paused. A line it says itself holds no internal id. */
  private aloud(e: Extract<RealtimeVoiceEvent, { kind: 'audio' | 'speak-locally' }>): void {
    if (this.d.paused?.()) return;
    if (e.kind === 'audio') return this.emit(e);
    const text = withoutInternalIds(e.text);
    if (text) this.emit({ ...e, text });
  }

  /** The connection for the chosen provider: the open one, or a new one; a fallback reason when there can be none. */
  private acquire(): Connection | RealtimeFallbackReason {
    const provider = this.d.settings().voiceMode;
    if (provider === 'local') return 'unreachable';
    const key = this.readKey(provider);
    if (!key) {
      this.fallBack(provider, 'missing-key', true);
      return 'missing-key';
    }
    const config = this.configKey(provider, key);
    const c = this.conn;
    if (c && c.state !== 'closed' && c.config === config) return c;
    if (c) this.closeConnection(c, false);
    return this.connect(provider, key, config) ?? 'unreachable';
  }

  /** The only read of the realtime voice key in oIDE (a test checks it). */
  private readKey(provider: OrchestratorRealtimeProvider): string | undefined {
    let key: string | undefined;
    try {
      key = this.d.secrets.get(secretKeys.realtimeVoice(provider))?.trim();
    } catch (err) {
      this.d.log?.('realtime voice key could not be read', (err as Error).name);
      return undefined;
    }
    if (key) {
      // Scrub the key, and its URL-encoded form, from anything logged.
      this.keyWords = [...new Set([key, encodeURIComponent(key)])];
    }
    return key || undefined;
  }

  /** A provider's text without the key in it (a socket error can quote its URL). */
  private scrub(text: string): string {
    let out = text;
    for (const k of this.keyWords) if (k) out = out.split(k).join('[key]');
    return out.replace(/(key=)[^&\s"']+/gi, '$1[key]').replace(/openai-insecure-api-key\.[^\s,"']+/gi, 'openai-insecure-api-key.[key]');
  }

  private configKey(provider: OrchestratorRealtimeProvider, key: string): string {
    const o = this.d.settings();
    // A changed key, model or voice opens a new connection. The key itself is not kept here, only a short digest.
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
    return JSON.stringify([provider, o.realtimeModel ?? '', o.realtimeVoice ?? '', h]);
  }

  private connect(provider: OrchestratorRealtimeProvider, key: string, config: string): Connection | undefined {
    const Ctor = this.d.WebSocket ?? (globalThis as { WebSocket?: RealtimeSocketCtor }).WebSocket;
    if (!Ctor) {
      this.d.log?.('realtime voice: no WebSocket in this runtime');
      return undefined;
    }
    const endpoint = this.d.endpoints?.[provider] ?? REALTIME_ENDPOINTS[provider];
    const adapter = adapterFor(provider);
    const o = this.d.settings();
    const model = o.realtimeModel ?? REALTIME_DEFAULT_MODELS[provider];
    let ws: RealtimeSocket;
    try {
      const protocols = adapter.protocols(key);
      ws = protocols ? new Ctor(adapter.url(endpoint, key, model), protocols) : new Ctor(adapter.url(endpoint, key, model));
    } catch (err) {
      this.d.log?.('realtime voice: could not open the connection', this.scrub(String((err as Error)?.message ?? err)));
      return undefined;
    }
    ws.binaryType = 'arraybuffer';
    const c = new Connection(provider, config, adapter, ws);
    this.conn = c;
    this.emit({ kind: 'connection', provider, state: 'connecting' });
    c.readyTimer = setTimeout(() => {
      if (c.state === 'connecting') void this.failConnection(c, 'unreachable');
    }, READY_TIMEOUT_MS);
    c.readyTimer.unref?.();
    ws.addEventListener('open', () => {
      if (c.state === 'closed') return;
      this.sendAll(c, adapter.setup({ instructions: realtimeVoiceInstructions({ provider }), model, voice: o.realtimeVoice }));
    });
    ws.addEventListener('message', (ev) => {
      if (c.state === 'closed') return;
      for (const e of adapter.parse(ev.data)) this.onProviderEvent(c, e);
    });
    ws.addEventListener('close', (ev) => void this.onClose(c, ev.code ?? 1006, String(ev.reason ?? ''), endpoint, key));
    // `error` is always followed by `close`, which decides.
    ws.addEventListener('error', () => undefined);
    return c;
  }

  private onProviderEvent(c: Connection, e: ProviderEvent): void {
    switch (e.type) {
      case 'ready': {
        if (c.state !== 'connecting') return;
        c.state = 'ready';
        if (c.readyTimer) clearTimeout(c.readyTimer);
        this.emit({ kind: 'connection', provider: c.provider, state: 'open' });
        const s = c.session;
        if (s) {
          for (const chunk of s.buffered.splice(0)) this.sendAll(c, c.adapter.audio(chunk));
          s.samples = 0;
          if (s.closing) this.endTurn(c);
        } else this.armLinger(c);
        this.flushPending(c);
        return;
      }
      case 'audio':
        c.lastActivity = this.now();
        if (c.muted) return;
        for (const pcm of splitBase64(e.pcm, REALTIME_AUDIO_CHUNK_MAX)) this.aloud({ kind: 'audio', pcm, rate: e.rate });
        return;
      case 'interrupted':
        // Barge-in: the provider heard the person over its voice and stopped; the window stops playing.
        this.emit({ kind: 'audio-stop' });
        return;
      case 'input-transcript': {
        const text = e.text.trim();
        if (!text) return;
        c.lastActivity = this.now();
        // Cancel words are matched in oIDE, on what the provider heard, before the model does anything with it.
        this.d.heard(text);
        this.d.voiceEvent(e.final ? { kind: 'final', text: text.slice(0, 2000), sent: true } : { kind: 'partial', text: text.slice(0, 2000) });
        return;
      }
      case 'tool-call':
        return this.onToolCall(c, e);
      case 'response-started':
        c.responding = true;
        c.muted = false;
        return;
      case 'response-done':
        c.responding = false;
        c.muted = false;
        c.lastActivity = this.now();
        if (c.pending.length) this.flushPending(c);
        else if (c.respondDue) {
          c.respondDue = false;
          this.sendAll(c, c.adapter.respond());
        }
        return;
      case 'refused':
        if (c.state === 'connecting') void this.failConnection(c, 'refused');
        else this.lost(c, 'refused');
        return;
      case 'error':
        this.d.log?.('realtime voice: provider error', this.scrub(e.message));
        return;
    }
  }

  /** `orchestrator_send { text }`: the one thing the model can do. Anything else is refused. */
  private onToolCall(c: Connection, e: Extract<ProviderEvent, { type: 'tool-call' }>): void {
    c.lastActivity = this.now();
    const args = e.args && typeof e.args === 'object' ? (e.args as { text?: unknown }) : {};
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    let output: string;
    if (e.name !== REALTIME_SEND_TOOL) output = JSON.stringify({ ok: false, error: `Unknown tool. Your only tool is ${REALTIME_SEND_TOOL}.` });
    else if (!text) output = JSON.stringify({ ok: false, error: 'The text is empty.' });
    else {
      // Not awaited: the orchestrator may need a few seconds to start; its reply comes back through `relay`.
      const words = text.slice(0, 20_000);
      const tab = this.speaker?.id;
      void (tab ? this.d.send(words, tab) : this.d.send(words)).catch((err: unknown) => {
        this.d.log?.('realtime voice: orchestrator_send failed', (err as Error)?.message);
        const line = `The orchestrator could not take that request: ${String((err as Error)?.message ?? err).slice(0, 300)}`;
        if (!this.relay(line)) this.aloud({ kind: 'speak-locally', text: line });
      });
      output = JSON.stringify({ ok: true, note: 'The orchestrator has the request. Its reply will come as a message. Do not say it is done before then.' });
    }
    this.sendAll(c, c.adapter.toolOutput({ id: e.id, name: e.name }, output));
    this.requestResponse(c);
  }

  private requestResponse(c: Connection): void {
    const msgs = c.adapter.respond();
    if (!msgs.length) return;
    if (c.responding) c.respondDue = true;
    else this.sendAll(c, msgs);
  }

  private flushPending(c: Connection): void {
    if (c.state !== 'ready' || c.responding || !c.pending.length) return;
    for (const p of c.pending.splice(0)) this.sendAll(c, p.from === 'person' ? c.adapter.userText(p.text) : c.adapter.say(p.text));
    c.respondDue = false;
    this.sendAll(c, c.adapter.respond());
    if (!c.session) this.armLinger(c);
  }

  /** The person's turn is over: tell the provider, detach the session and keep the connection to say the answer. */
  private endTurn(c: Connection): void {
    const s = c.session;
    if (!s) return;
    this.sendAll(c, c.adapter.endOfInput());
    c.session = undefined;
    c.detachedAt = this.now();
    c.lastActivity = this.now();
    s.link.ended();
    this.armLinger(c);
  }

  private armLinger(c: Connection): void {
    if (c.lingerTimer) clearTimeout(c.lingerTimer);
    if (!c.detachedAt) c.detachedAt = this.now();
    const check = () => {
      c.lingerTimer = undefined;
      if (c.state === 'closed' || c.session) return;
      const now = this.now();
      const quiet = now - c.lastActivity >= LINGER_MS;
      const busy = c.responding || c.pending.length > 0 || this.d.orchestratorBusy();
      if (now - c.detachedAt >= MAX_LINGER_MS || (quiet && !busy)) return this.closeConnection(c, false);
      c.lingerTimer = setTimeout(check, 1000);
      c.lingerTimer.unref?.();
    };
    c.lingerTimer = setTimeout(check, 1000);
    c.lingerTimer.unref?.();
  }

  private async onClose(c: Connection, code: number, reason: string, endpoint: RealtimeEndpoint, key: string): Promise<void> {
    if (c.state === 'closed') return;
    if (c.state === 'connecting') {
      if (c.adapter.refusedClose(code, reason)) return this.failConnection(c, 'refused');
      // A failed handshake does not say why: ask the provider's REST API whether the key is the problem.
      return this.failConnection(c, await this.probe(c, endpoint, key));
    }
    this.lost(c, c.adapter.refusedClose(code, reason) ? 'refused' : 'dropped');
  }

  private async probe(c: Connection, endpoint: RealtimeEndpoint, key: string): Promise<RealtimeFallbackReason> {
    const f = this.d.fetch ?? globalThis.fetch;
    if (!f) return 'unreachable';
    const { url, init } = c.adapter.probe(endpoint, key);
    try {
      const res = await f(url, { ...init, signal: AbortSignal.timeout(5000) });
      return res.status === 400 || res.status === 401 || res.status === 403 ? 'refused' : 'unreachable';
    } catch {
      return 'unreachable';
    }
  }

  /** The connection never became ready: the session carries on with local voice. */
  private async failConnection(c: Connection, reason: RealtimeFallbackReason): Promise<void> {
    if (c.state === 'closed') return;
    const s = c.session;
    c.session = undefined;
    const asked = c.pending.some((p) => p.from === 'person');
    this.closeConnection(c, false);
    this.fallBack(c.provider, reason, !!s || asked);
    s?.link.fallback(s.buffered.splice(0), reason);
  }

  /** The connection closed after it was ready: a session still talking falls back; otherwise it just ends. */
  private lost(c: Connection, reason: RealtimeFallbackReason): void {
    const s = c.session;
    c.session = undefined;
    this.closeConnection(c, false);
    if (!s && reason !== 'refused') return;
    this.fallBack(c.provider, reason, !!s);
    s?.link.fallback([], reason);
  }

  /**
   * Local voice takes over: toast, spoken line (only when someone was talking to it), telemetry; the provider rests a
   * while (until the key changes, for a key problem).
   */
  private fallBack(provider: OrchestratorRealtimeProvider, reason: RealtimeFallbackReason, speak: boolean): void {
    const forever = reason === 'missing-key' || reason === 'refused';
    this.down.set(provider, { reason, until: forever ? Number.POSITIVE_INFINITY : this.now() + RETRY_AFTER_MS });
    this.emit({ kind: 'fallback', provider, reason });
    this.d.track?.({ provider, reason });
    this.d.log?.('realtime voice: falling back to local voice', reason);
    if (speak) this.aloud({ kind: 'speak-locally', text: realtimeFallbackMessage(provider, reason).spoken });
  }

  private closeConnection(c: Connection, stopVoice: boolean): void {
    if (c.state === 'closed') return;
    c.state = 'closed';
    if (c.readyTimer) clearTimeout(c.readyTimer);
    if (c.lingerTimer) clearTimeout(c.lingerTimer);
    // Nothing it took is lost: the person's words go to the orchestrator, its replies are said with local voice.
    // After Esc (stopVoice) the person asked for quiet: replies are not said, only shown in the panel.
    for (const p of c.pending.splice(0)) {
      if (p.from === 'person') p.fallback?.();
      else if (!stopVoice) this.aloud({ kind: 'speak-locally', text: p.text });
    }
    try {
      c.ws.close(1000, 'done');
    } catch {
      /* already closed */
    }
    if (this.conn === c) this.conn = undefined;
    if (stopVoice) this.emit({ kind: 'audio-stop' });
    this.emit({ kind: 'connection', provider: c.provider, state: 'closed' });
  }

  private sendAll(c: Connection, msgs: unknown[]): void {
    if (c.state === 'closed') return;
    for (const m of msgs) {
      try {
        c.ws.send(JSON.stringify(m));
      } catch (err) {
        this.d.log?.('realtime voice: send failed', this.scrub(String((err as Error)?.message ?? err)));
        return;
      }
    }
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
}

/** Split base64 PCM into chunks the window takes (on a 4-character boundary, keeping 16-bit samples whole). */
export function splitBase64(b64: string, max: number): string[] {
  if (b64.length <= max) return [b64];
  const size = max - (max % 8);
  const out: string[] = [];
  for (let i = 0; i < b64.length; i += size) out.push(b64.slice(i, i + size));
  return out;
}

