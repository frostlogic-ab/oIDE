import { join } from 'node:path';
import type {
  OrchestratorRealtimeProvider,
  OrchestratorSettings,
  OrchestratorVoiceMode,
  RealtimeFallbackReason,
  RealtimeVoiceEvent,
  VoiceEvent,
  VoiceModelDownloadSource,
  VoiceOutEvent,
  VoiceOutStopReason,
  VoiceShortcutStatus,
  VoiceStatus,
} from '@oide/protocol';
import type { SecretStore } from '@oide/store';
import type { BrowserTab } from '../context.js';
import type { LexiconAccent } from './kokoro-text.js';
import { loadKokoro, type KokoroPaths, type Synthesizer } from './kokoro.js';
import { TtsEngine, type ForkTtsHelper } from './tts-engine.js';
import { TtsModelStore, type TtsDownloadOutcome } from './tts-model.js';
import { VoiceOutService, type VoiceOutLineOutcome, type VoiceOutSource } from './voice-out.js';
import { loadWhisper, type SttModelPaths, type Transcriber } from './sherpa.js';
import { SttEngine, type ForkSttHelper } from './stt-engine.js';
import { SttModelStore, type DownloadOutcome } from './stt-models.js';
import { VoiceInService, type LatencyBucket, type LengthBucket, type VoiceOutcome } from './voice-in.js';
import { RealtimeVoiceService } from './realtime/realtime-voice.js';

export { VoiceInService } from './voice-in.js';
export { PushToTalkOutcomes } from './push-to-talk-outcome.js';
export { SttModelStore } from './stt-models.js';
export { RealtimeVoiceService } from './realtime/realtime-voice.js';
export { nodeSttHelper, utilityProcessSttHelper, type ForkSttHelper } from './stt-engine.js';
export { nodeTtsHelper, utilityProcessTtsHelper, type ForkTtsHelper } from './tts-engine.js';
export { VoiceOutService } from './voice-out.js';
export { VoiceSetupService } from './voice-setup.js';

/**
 * Voice in, put together for main (ADR 0060, wiki voice-in.md): the model store under `<userData>/voice/stt`, the
 * speech helper process and the voice service that sends transcripts to the orchestrator, and the optional cloud
 * realtime voice in front of it (ADR 0059 Decision 10, wiki realtime-voice.md).
 */
export interface VoiceInSetup {
  service: VoiceInService;
  /** The cloud realtime voice: `relay` the orchestrator's replies to it, `closeAll` on Esc twice, `keyChanged` on a new key. */
  realtime: RealtimeVoiceService;
  models: SttModelStore;
  status(): Promise<VoiceStatus>;
  /** Whether the push-to-talk shortcut works from other apps (`PushToTalkShortcut`): kept for `status`, told to every window. */
  setShortcut(status: VoiceShortcutStatus | undefined): void;
  dispose(): void;
}

export interface VoiceInSetupDeps {
  userDataDir: string;
  settings(): OrchestratorSettings;
  /** Starts the speech helper process; none: the engine loads in this process (tests). */
  forkStt?: ForkSttHelper;
  /**
   * E2E only (`Platform.scriptedStt`): every utterance with speech in it transcribes to this text, the model counts as
   * installed, and no model loads. Everything else (the microphone, sessions, the activity detector, sending) is real.
   */
  scriptedStt?: string;
  available: boolean;
  fetch?: typeof fetch;
  /** `tab`: the browser tab the person spoke in (web mode). */
  send(text: string, tab?: string): Promise<void>;
  /** Web mode: the connected browser tab used last. */
  activeTab?(): BrowserTab | null;
  emit(e: VoiceEvent): void;
  track?(name: 'voice_utterance', props: { trigger: string; outcome: VoiceOutcome; early: boolean; latency: LatencyBucket; length: LengthBucket }): void;
  trackDownload?(props: { model: OrchestratorSettings['sttModel']; outcome: DownloadOutcome; source: VoiceModelDownloadSource }): void;
  listening?(active: boolean): void;
  heard?(text: string): void;
  /** Speech started in a voice session: voice out's barge-in. */
  speechStarted?(): void;
  log?(message: string, detail?: unknown): void;
  /** The secrets store: only the realtime voice service reads its key from it. */
  secrets: Pick<SecretStore, 'get' | 'has'>;
  /** The orchestrator is working on a turn: the cloud connection stays open to say its answer. */
  orchestratorBusy(): boolean;
  /** Notifications are paused (Do not disturb): the cloud voice says nothing aloud. */
  paused?(): boolean;
  emitRealtime(e: RealtimeVoiceEvent): void;
  trackMode?(mode: OrchestratorVoiceMode): void;
  trackFallback?(props: { provider: OrchestratorRealtimeProvider; reason: RealtimeFallbackReason }): void;
}

export function createVoiceIn(d: VoiceInSetupDeps): VoiceInSetup {
  const scripted = d.scriptedStt;
  const models = new SttModelStore({
    dir: join(d.userDataDir, 'voice', 'stt'),
    ...(scripted !== undefined ? { assumeInstalled: true } : {}),
    ...(d.fetch ? { fetch: d.fetch } : {}),
    emit: (status) => d.emit({ kind: 'model', status }),
    ...(d.trackDownload ? { track: d.trackDownload } : {}),
  });
  const engine = d.forkStt && scripted === undefined ? new SttEngine({ fork: d.forkStt, ...(d.log ? { log: d.log } : {}) }) : undefined;
  let local: { key: string; t: Promise<Transcriber> } | undefined;
  const transcriber = (paths: SttModelPaths): Promise<Transcriber> => {
    if (scripted !== undefined) return Promise.resolve(scriptedTranscriber(scripted));
    if (engine) return engine.transcriber(paths);
    const key = JSON.stringify(paths);
    if (local?.key !== key) local = { key, t: loadWhisper(paths) };
    return local.t;
  };
  const realtime = new RealtimeVoiceService({
    settings: d.settings,
    secrets: d.secrets,
    send: d.send,
    orchestratorBusy: d.orchestratorBusy,
    ...(d.paused ? { paused: d.paused } : {}),
    emit: d.emitRealtime,
    voiceEvent: d.emit,
    heard: (text) => d.heard?.(text),
    ...(d.trackFallback ? { track: d.trackFallback } : {}),
    ...(d.log ? { log: d.log } : {}),
    ...(d.fetch ? { fetch: d.fetch } : {}),
  });
  const service = new VoiceInService({
    settings: d.settings,
    model: models,
    transcriber,
    send: d.send,
    emit: d.emit,
    available: () => d.available,
    ...(d.activeTab ? { activeTab: d.activeTab } : {}),
    realtime,
    ...(d.trackMode ? { trackMode: d.trackMode } : {}),
    ...(d.track ? { track: (p) => d.track!('voice_utterance', p) } : {}),
    ...(d.listening ? { listening: d.listening } : {}),
    ...(d.heard ? { heard: d.heard } : {}),
    ...(d.speechStarted ? { speechStarted: d.speechStarted } : {}),
    ...(d.log ? { log: d.log } : {}),
  });
  let shortcut: VoiceShortcutStatus | undefined;
  return {
    service,
    realtime,
    models,
    status: async () => ({ available: d.available, model: await models.status(d.settings().sttModel), ...(shortcut ? { shortcut } : {}) }),
    setShortcut: (status) => {
      shortcut = status;
      d.emit({ kind: 'shortcut', ...(status ? { status } : {}) });
    },
    dispose: () => {
      service.dispose();
      realtime.dispose();
      models.cancel();
      engine?.dispose();
    },
  };
}

/** Loud enough to be speech: the WAV fixtures' quiet is about ±40 of 32768 (as voice-in.test.ts's `scripted`). */
const SPEECH_PEAK = 0.05;

/** `scriptedStt`: the text for audio with speech in it, '' for quiet (Whisper's empty result). */
export function scriptedTranscriber(text: string): Transcriber {
  return { transcribe: async (samples) => (samples.some((x) => Math.abs(x) > SPEECH_PEAK) ? text : '') };
}

/**
 * Voice out, put together for main (ADR 0061, wiki voice-out.md): the Kokoro model under `<userData>/voice/tts`, the
 * long-lived voice helper process and the service that speaks the orchestrator's lines.
 */
export interface VoiceOutSetup {
  service: VoiceOutService;
  models: TtsModelStore;
  dispose(): void;
}

/** Which parts of voice run here. */
export interface VoiceAvailability {
  /** The orchestrator speaks (voice out). */
  out: boolean;
  /** The microphone and speech-to-text (voice in). */
  in: boolean;
  /** The cloud realtime voice. Where it does not run, a cloud voice mode in the settings counts as local voice. */
  cloud: boolean;
  /** The one offer that downloads both models (voice setup): only where both parts run. */
  setup: boolean;
}

/** Web mode listens and speaks with the server's own models; the cloud realtime voice is desktop only for now. */
export function voiceAvailability(web: boolean): VoiceAvailability {
  return { out: true, in: true, cloud: !web, setup: true };
}

export interface VoiceOutSetupDeps {
  userDataDir: string;
  settings(): OrchestratorSettings;
  /** Starts the voice helper process; none: Kokoro loads in this process (tests). */
  forkTts?: ForkTtsHelper;
  available: boolean;
  /** Notifications are paused (Do not disturb): nothing is said aloud. */
  paused?(): boolean;
  fetch?: typeof fetch;
  emit(e: VoiceOutEvent): void;
  /** Web mode: the connected browser tab used last (each line plays in one). */
  activeTab?(): BrowserTab | null;
  trackLine?(props: { source: VoiceOutSource; outcome: VoiceOutLineOutcome; latency: LatencyBucket }): void;
  trackStop?(props: { by: VoiceOutStopReason }): void;
  trackDownload?(outcome: TtsDownloadOutcome, source: VoiceModelDownloadSource): void;
  log?(message: string, detail?: unknown): void;
  /** A cloud realtime voice mode: hand a `say` line to the cloud voice (true when it took it). */
  relay?(text: string): boolean;
}

export function createVoiceOut(d: VoiceOutSetupDeps): VoiceOutSetup {
  const models = new TtsModelStore({
    dir: join(d.userDataDir, 'voice', 'tts'),
    ...(d.fetch ? { fetch: d.fetch } : {}),
    emit: (status) => d.emit({ kind: 'model', status }),
    ...(d.trackDownload ? { track: d.trackDownload } : {}),
  });
  const engine = d.forkTts ? new TtsEngine({ fork: d.forkTts, ...(d.log ? { log: d.log } : {}) }) : undefined;
  let local: { key: string; s: Promise<Synthesizer> } | undefined;
  const synthesizer = (paths: KokoroPaths, accent: LexiconAccent): Promise<Synthesizer> => {
    if (engine) return engine.synthesizer(paths, accent);
    const key = JSON.stringify([paths, accent]);
    if (local?.key !== key) local = { key, s: loadKokoro(paths, accent) };
    return local.s;
  };
  const service = new VoiceOutService({
    settings: d.settings,
    model: { isInstalled: () => models.isInstalled(), paths: () => models.paths(), status: () => models.status(), downloading: () => models.downloading() },
    synthesizer,
    emit: d.emit,
    available: () => d.available,
    ...(d.activeTab ? { activeTab: d.activeTab } : {}),
    ...(d.paused ? { paused: d.paused } : {}),
    ...(d.trackLine ? { trackLine: d.trackLine } : {}),
    ...(d.trackStop ? { trackStop: d.trackStop } : {}),
    ...(d.log ? { log: d.log } : {}),
    ...(d.relay ? { relay: d.relay } : {}),
  });
  return {
    service,
    models,
    dispose: () => {
      service.dispose();
      models.cancel();
      engine?.dispose();
    },
  };
}
