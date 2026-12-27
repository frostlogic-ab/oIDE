import {
  VOICE_READY_LINE,
  type OrchestratorSettings,
  type OrchestratorSttModel,
  type VoiceModelDownloadSource,
  type VoiceModelStatus,
  type VoiceOutModelStatus,
  type VoiceSetupEvent,
  type VoiceSetupPart,
  type VoiceSetupStatus,
} from '@oide/protocol';

/**
 * Voice setup (wiki voice-in.md › Setting up voice): turning the orchestrator on is the only setup step. With local voice
 * and a model missing, the window shows one offer; Set up downloads the speech-to-text model of Settings › Orchestrator
 * and then the Kokoro voice, here in main, through their own stores (stt-models.ts, tts-model.ts: pinned revisions,
 * SHA-256 and size checks, partial files removed on cancel or failure). Nothing downloads before the person says so.
 *
 * - One progress line: the combined bytes of the models it downloads (a model already there is skipped).
 * - Not now: no offer again this session; the first-use offers (push-to-talk, a reply) stay as the fallback.
 * - When both are in: both engines load (`prewarm`) and the voice makes a short piece of audio nobody hears (`check`: it
 *   can load and still not speak). Then the status says ready ("Voice is ready" in the panel), and it is said aloud when
 *   replies are spoken (`announce`). While the orchestrator is off, neither is: the window hides the line.
 * - A failure: one readable line, Set up retries. Typing to the orchestrator never waits for any of it.
 * - Cloud voice modes never offer it. Web mode does: the models go to the server.
 */

/** What the person sees when the voice is in but makes no audio; the engine's own reason goes to the log only. */
export const VOICE_CHECK_FAILED_MESSAGE =
  'Voice is downloaded, but it could not speak on this computer. Typing to the orchestrator still works.';
/** The same in web mode, where the voice runs on the server. */
export const VOICE_CHECK_FAILED_ON_SERVER_MESSAGE =
  'Voice is downloaded, but it could not speak on the oIDE server. Typing to the orchestrator still works.';

export interface VoiceSetupModels {
  stt: {
    isInstalled(id: OrchestratorSttModel): Promise<boolean>;
    status(id: OrchestratorSttModel): Promise<VoiceModelStatus>;
    download(id: OrchestratorSttModel, source: VoiceModelDownloadSource): Promise<void>;
    cancel(): void;
  };
  tts: {
    isInstalled(): Promise<boolean>;
    status(): Promise<VoiceOutModelStatus>;
    download(source: VoiceModelDownloadSource): Promise<void>;
    cancel(): void;
  };
}

export interface VoiceSetupDeps extends VoiceSetupModels {
  settings(): OrchestratorSettings;
  available: boolean;
  /** Web mode: the voice runs on the server, not on the computer the person sits at. */
  server?: boolean;
  emit(e: VoiceSetupEvent): void;
  /** Load both engines once both models are in (`VoiceInService.prewarm`, `VoiceOutService.prewarm`). */
  prewarm(): Promise<void>;
  /** Make a short piece of audio without playing it; rejects when the voice cannot speak (`VoiceOutService.check`). */
  check(): Promise<void>;
  /** Say "Voice is ready" aloud (voice out decides whether replies are spoken). */
  announce?(text: string): void;
  log?(message: string, detail?: unknown): void;
}

interface Run {
  sttModel: OrchestratorSttModel;
  parts: VoiceSetupPart[];
  total: number;
  part: VoiceSetupPart;
  cancelled: boolean;
  done: Promise<void>;
}

export class VoiceSetupService {
  private run: Run | undefined;
  /** Not now (or the error line closed): no offer again this session. */
  private dismissed = false;
  private error: string | undefined;
  private ready = false;
  private published = 0;

  constructor(private readonly d: VoiceSetupDeps) {}

  private local(): boolean {
    return this.d.available && this.d.settings().voiceMode === 'local';
  }

  async status(): Promise<VoiceSetupStatus> {
    const r = this.run;
    const sttModel = r?.sttModel ?? this.d.settings().sttModel;
    const [stt, tts] = await Promise.all([this.d.stt.status(sttModel), this.d.tts.status()]);
    const bytes = (stt.installed ? 0 : stt.bytes) + (tts.installed ? 0 : tts.bytes);
    const local = this.local();
    let download: VoiceSetupStatus['download'];
    if (r) {
      const got = (m: VoiceModelStatus | VoiceOutModelStatus) =>
        m.installed ? m.bytes : (m.download?.received ?? 0);
      const received = r.parts.reduce((n, p) => n + got(p === 'stt' ? stt : tts), 0);
      download = { received: Math.min(received, r.total), total: r.total, part: r.part };
    }
    return {
      available: this.d.available,
      offer: local && bytes > 0 && !r && !this.dismissed && !this.error && !this.ready,
      stt,
      tts,
      bytes,
      ...(download ? { download } : {}),
      ...(local && this.error ? { error: this.error } : {}),
      ready: local && this.ready,
    };
  }

  /**
   * Set up (or Retry): download what is missing, speech-to-text first, then the voice. A second call while it runs
   * waits for the first. Resolves when the setup ends (done, cancelled or failed; a failure is in the status).
   */
  start(): Promise<void> {
    if (this.run) return this.run.done;
    if (!this.local()) return Promise.resolve();
    const sttModel = this.d.settings().sttModel;
    const r: Run = { sttModel, parts: [], total: 0, part: 'stt', cancelled: false, done: Promise.resolve() };
    this.run = r;
    this.error = undefined;
    this.ready = false;
    r.done = this.go(r);
    return r.done;
  }

  /** Cancel: the download under way stops and its partial files are removed; the offer comes back. */
  cancel(): void {
    const r = this.run;
    if (!r) return;
    r.cancelled = true;
    if (r.part === 'stt') this.d.stt.cancel();
    else this.d.tts.cancel();
  }

  /** Not now on the offer (no offer again this session), or close the ready or error line. */
  dismiss(what: 'offer' | 'ready' | 'error'): void {
    if (what === 'ready') this.ready = false;
    else {
      if (what === 'error') this.error = undefined;
      this.dismissed = true;
    }
    void this.publish();
  }

  /** A model's status changed (download progress, installed, removed): the window's line follows. */
  modelChanged(): void {
    void this.publish();
  }

  /** Quit: the download under way stops. */
  dispose(): void {
    this.cancel();
  }

  // ------------------------------------------------------------------ internals

  private async go(r: Run): Promise<void> {
    try {
      const [stt, tts] = await Promise.all([this.d.stt.status(r.sttModel), this.d.tts.status()]);
      if (!stt.installed) {
        r.parts.push('stt');
        r.total += stt.bytes;
      }
      if (!tts.installed) {
        r.parts.push('tts');
        r.total += tts.bytes;
      }
      for (const part of r.parts) {
        if (r.cancelled) break;
        r.part = part;
        await this.publish();
        if (part === 'stt') await this.d.stt.download(r.sttModel, 'setup');
        else await this.d.tts.download('setup');
      }
      // A cancelled store download resolves without the model: nothing more to do.
      if (r.cancelled || !(await this.d.stt.isInstalled(r.sttModel)) || !(await this.d.tts.isInstalled()))
        return;
      await this.d
        .prewarm()
        .catch((err: unknown) => this.d.log?.('voice prewarm failed', (err as Error)?.message));
      try {
        await this.d.check();
      } catch (err) {
        this.error = this.d.server ? VOICE_CHECK_FAILED_ON_SERVER_MESSAGE : VOICE_CHECK_FAILED_MESSAGE;
        this.d.log?.('voice check failed', (err as Error)?.message);
        return;
      }
      this.ready = true;
      // Turned off while it downloaded: push-to-talk does nothing, so nothing says that voice is ready.
      if (this.d.settings().enabled) this.d.announce?.(VOICE_READY_LINE);
    } catch (err) {
      this.error = readable(r.part, err);
      this.d.log?.('voice setup failed', (err as Error)?.message);
    } finally {
      if (this.run === r) this.run = undefined;
      await this.publish();
    }
  }

  private async publish(): Promise<void> {
    // Statuses are read from disk asynchronously: one that comes back after a newer one is dropped, so the
    // progress line never steps backwards.
    const n = ++this.published;
    try {
      const status = await this.status();
      if (n === this.published) this.d.emit({ kind: 'status', status });
    } catch (err) {
      this.d.log?.('voice setup status failed', (err as Error)?.message);
    }
  }
}

/** One line the person can act on: which model, why in a few words, and that typing still works. */
function readable(part: VoiceSetupPart, err: unknown): string {
  const what = part === 'stt' ? 'speech recognition' : 'speech';
  const raw = String((err as Error)?.message ?? err)
    .replace(/^The (speech|voice) model did not download:\s*/i, '')
    .trim();
  const why = /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(raw)
    ? 'no connection'
    : raw.slice(0, 160);
  return `Voice could not be set up: the ${what} model did not download (${why}). Typing to the orchestrator still works.`.slice(
    0,
    500,
  );
}
