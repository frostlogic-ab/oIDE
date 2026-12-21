import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** The `voice.*` commands (ADR 0060, wiki voice-in.md), in registry order. */
export const VOICE_COMMANDS = ['voice.status', 'voice.downloadModel', 'voice.cancelDownload', 'voice.open', 'voice.audio', 'voice.tap', 'voice.close'] as const;
/** The `voiceOut.*` commands (ADR 0061, wiki voice-out.md), in registry order. */
export const VOICE_OUT_COMMANDS = ['voiceOut.status', 'voiceOut.downloadModel', 'voiceOut.cancelDownload', 'voiceOut.played', 'voiceOut.stop'] as const;

/**
 * Voice in (ADR 0060) on main's voice service. In web mode each answers `unavailable` except `voice.status`
 * (which says so): the microphone and the speech model belong to the desktop app.
 */
export function registerVoiceHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  const desktop = () => {
    if (s.platform.web) throw new IpcError('Voice needs the desktop app.', 'unavailable');
    return s.voice;
  };
  router.register('voice.status', () => s.voice.status());
  router.register('voice.downloadModel', async () => {
    const v = desktop();
    // The download goes on in the background; progress and the end come as `voice.event` model statuses.
    void v.models.download(s.store.settings.get().orchestrator.sttModel).catch(() => undefined);
    return v.status();
  });
  router.register('voice.cancelDownload', () => {
    const v = desktop();
    v.models.cancel();
    return v.status();
  });
  router.register('voice.open', ({ trigger }) => desktop().service.open(trigger));
  router.register('voice.audio', ({ sessionId, pcm }) => {
    desktop().service.audio(sessionId, pcm);
    return { ok: true as const };
  });
  router.register('voice.tap', ({ sessionId }) => {
    desktop().service.tap(sessionId);
    return { ok: true as const };
  });
  router.register('voice.close', async ({ sessionId, cancel }) => {
    await desktop().service.close(sessionId, cancel);
    return { ok: true as const };
  });

  // Voice out (ADR 0061): the Kokoro model and the spoken lines. Web mode: `voiceOut.status` says unavailable, the rest refuse.
  const speaker = () => {
    if (s.platform.web) throw new IpcError('Voice needs the desktop app.', 'unavailable');
    return s.voiceOut;
  };
  router.register('voiceOut.status', () => s.voiceOut.service.status());
  router.register('voiceOut.downloadModel', async () => {
    const v = speaker();
    // The download goes on in the background; progress and the end come as `voiceOut.event` model statuses.
    void v.models.download().catch(() => undefined);
    return v.service.status();
  });
  router.register('voiceOut.cancelDownload', () => {
    const v = speaker();
    v.models.cancel();
    return v.service.status();
  });
  router.register('voiceOut.played', ({ id }) => {
    speaker().service.played(id);
    return { ok: true as const };
  });
  router.register('voiceOut.stop', () => {
    speaker().service.stop('button');
    return { ok: true as const };
  });
}
