import { join } from 'node:path';
import type { OrchestratorRealtimeProvider, OrchestratorSettings, OrchestratorVoiceMode, RealtimeFallbackReason, RealtimeVoiceEvent, VoiceEvent, VoiceStatus } from '@oide/protocol';
import type { SecretStore } from '@oide/store';
import { loadWhisper, type SttModelPaths, type Transcriber } from './sherpa.js';
import { SttEngine, type ForkSttHelper } from './stt-engine.js';
import { SttModelStore, type DownloadOutcome } from './stt-models.js';
import { VoiceInService, type LatencyBucket, type VoiceOutcome } from './voice-in.js';
import { RealtimeVoiceService } from './realtime/realtime-voice.js';

export { VoiceInService } from './voice-in.js';
export { SttModelStore } from './stt-models.js';
export { RealtimeVoiceService } from './realtime/realtime-voice.js';
export { utilityProcessSttHelper, type ForkSttHelper } from './stt-engine.js';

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
  dispose(): void;
}

export interface VoiceInSetupDeps {
  userDataDir: string;
  settings(): OrchestratorSettings;
  /** Starts the speech helper (`utilityProcess`); none: the engine loads in this process (plain Node). */
  forkStt?: ForkSttHelper;
  /** False in web mode. */
  available: boolean;
  fetch?: typeof fetch;
  send(text: string): Promise<void>;
  emit(e: VoiceEvent): void;
  track?(name: 'voice_utterance', props: { trigger: string; outcome: VoiceOutcome; early: boolean; latency: LatencyBucket }): void;
  trackDownload?(props: { model: OrchestratorSettings['sttModel']; outcome: DownloadOutcome }): void;
  listening?(active: boolean): void;
  heard?(text: string): void;
  log?(message: string, detail?: unknown): void;
  /** The secrets store: only the realtime voice service reads its key from it. */
  secrets: Pick<SecretStore, 'get' | 'has'>;
  /** The orchestrator is working on a turn: the cloud connection stays open to say its answer. */
  orchestratorBusy(): boolean;
  emitRealtime(e: RealtimeVoiceEvent): void;
  /** Say one line with local voice (the cloud voice's fallback line). */
  speakLocally?(text: string): void;
  trackMode?(mode: OrchestratorVoiceMode): void;
  trackFallback?(props: { provider: OrchestratorRealtimeProvider; reason: RealtimeFallbackReason }): void;
}

export function createVoiceIn(d: VoiceInSetupDeps): VoiceInSetup {
  const models = new SttModelStore({
    dir: join(d.userDataDir, 'voice', 'stt'),
    ...(d.fetch ? { fetch: d.fetch } : {}),
    emit: (status) => d.emit({ kind: 'model', status }),
    ...(d.trackDownload ? { track: d.trackDownload } : {}),
  });
  const engine = d.forkStt ? new SttEngine({ fork: d.forkStt, ...(d.log ? { log: d.log } : {}) }) : undefined;
  let local: { key: string; t: Promise<Transcriber> } | undefined;
  const transcriber = (paths: SttModelPaths): Promise<Transcriber> => {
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
    emit: d.emitRealtime,
    voiceEvent: d.emit,
    heard: (text) => d.heard?.(text),
    ...(d.speakLocally ? { speakLocally: d.speakLocally } : {}),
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
    realtime,
    ...(d.trackMode ? { trackMode: d.trackMode } : {}),
    ...(d.track ? { track: (p) => d.track!('voice_utterance', p) } : {}),
    ...(d.listening ? { listening: d.listening } : {}),
    ...(d.heard ? { heard: d.heard } : {}),
    ...(d.log ? { log: d.log } : {}),
  });
  return {
    service,
    realtime,
    models,
    status: async () => ({ available: d.available, model: await models.status(d.settings().sttModel) }),
    dispose: () => {
      service.dispose();
      realtime.dispose();
      models.cancel();
      engine?.dispose();
    },
  };
}
