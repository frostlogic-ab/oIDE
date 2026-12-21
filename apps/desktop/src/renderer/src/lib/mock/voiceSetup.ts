import { KOKORO_MODEL, STT_MODELS, type OrchestratorSttModel, type VoiceSetupStatus } from '@oide/protocol';

/**
 * dev:web's voice setup (wiki voice-in.md › Setting up voice): `?voice=setup` (both models missing: the offer),
 * `downloading` (the setup under way), `ready` (both in, "Voice is ready") or `downloaded` (both in). Without it,
 * both models are missing.
 */
export function voiceSetupMock(search: string) {
  const mode = new URLSearchParams(search).get('voice');
  const have = {
    stt: new Set<OrchestratorSttModel>(mode === 'ready' || mode === 'downloaded' ? ['whisper-base'] : []),
    tts: mode === 'ready' || mode === 'downloaded',
  };
  let dismissed = false;
  let ready = mode === 'ready';
  const status = (sttModel: OrchestratorSttModel): VoiceSetupStatus => {
    const m = STT_MODELS[sttModel];
    const sttIn = have.stt.has(sttModel);
    const bytes = (sttIn ? 0 : m.bytes) + (have.tts ? 0 : KOKORO_MODEL.bytes);
    const total = m.bytes + KOKORO_MODEL.bytes;
    return {
      available: true,
      offer: bytes > 0 && mode !== 'downloading' && !dismissed && !ready,
      stt: { model: sttModel, label: m.label, bytes: m.bytes, installed: sttIn },
      tts: {
        model: KOKORO_MODEL.id,
        label: KOKORO_MODEL.label,
        bytes: KOKORO_MODEL.bytes,
        installed: have.tts,
      },
      bytes,
      ...(mode === 'downloading'
        ? { download: { received: Math.round(total * 0.42), total, part: 'stt' as const } }
        : {}),
      ready,
    };
  };
  return {
    status,
    start: (sttModel: OrchestratorSttModel) => {
      have.stt.add(sttModel);
      have.tts = true;
      ready = true;
      return status(sttModel);
    },
    dismiss: (sttModel: OrchestratorSttModel, what: 'offer' | 'ready' | 'error') => {
      if (what === 'ready') ready = false;
      else dismissed = true;
      return status(sttModel);
    },
    remove: (sttModel: OrchestratorSttModel, model: 'stt' | 'tts') => {
      if (model === 'stt') have.stt.delete(sttModel);
      else have.tts = false;
      return status(sttModel);
    },
    download: (sttModel: OrchestratorSttModel, model: 'stt' | 'tts') => {
      if (model === 'stt') have.stt.add(sttModel);
      else have.tts = true;
      return status(sttModel);
    },
  };
}
