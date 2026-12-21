import { join } from 'node:path';
import type { OrchestratorSettings, VoiceEvent, VoiceStatus } from '@oide/protocol';
import { loadWhisper, type SttModelPaths, type Transcriber } from './sherpa.js';
import { SttEngine, type ForkSttHelper } from './stt-engine.js';
import { SttModelStore, type DownloadOutcome } from './stt-models.js';
import { VoiceInService, type LatencyBucket, type VoiceOutcome } from './voice-in.js';

export { VoiceInService } from './voice-in.js';
export { SttModelStore } from './stt-models.js';
export { utilityProcessSttHelper, type ForkSttHelper } from './stt-engine.js';

/**
 * Voice in, put together for main (ADR 0060, wiki voice-in.md): the model store under `<userData>/voice/stt`, the
 * speech helper process and the voice service that sends transcripts to the orchestrator.
 */
export interface VoiceInSetup {
  service: VoiceInService;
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
  const service = new VoiceInService({
    settings: d.settings,
    model: models,
    transcriber,
    send: d.send,
    emit: d.emit,
    available: () => d.available,
    ...(d.track ? { track: (p) => d.track!('voice_utterance', p) } : {}),
    ...(d.listening ? { listening: d.listening } : {}),
    ...(d.heard ? { heard: d.heard } : {}),
    ...(d.log ? { log: d.log } : {}),
  });
  return {
    service,
    models,
    status: async () => ({ available: d.available, model: await models.status(d.settings().sttModel) }),
    dispose: () => {
      service.dispose();
      models.cancel();
      engine?.dispose();
    },
  };
}
