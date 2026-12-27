import type { BrowserTab, MainContext } from '../context.js';
import { IpcError, type InvokeMeta, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import type { VoiceAvailability } from '../voice/index.js';

/** The `voice.*` commands (ADR 0060, wiki voice-in.md), in registry order. */
export const VOICE_COMMANDS = ['voice.status', 'voice.downloadModel', 'voice.cancelDownload', 'voice.removeModel', 'voice.open', 'voice.audio', 'voice.tap', 'voice.hold', 'voice.close', 'voice.pressed'] as const;
/** The `voiceOut.*` commands (ADR 0061, wiki voice-out.md), in registry order. */
export const VOICE_OUT_COMMANDS = ['voiceOut.status', 'voiceOut.downloadModel', 'voiceOut.cancelDownload', 'voiceOut.removeModel', 'voiceOut.played', 'voiceOut.stop'] as const;
/** The `voiceSetup.*` commands (wiki voice-in.md › Setting up voice), in registry order. */
export const VOICE_SETUP_COMMANDS = ['voiceSetup.status', 'voiceSetup.start', 'voiceSetup.cancel', 'voiceSetup.dismiss'] as const;

/** A store refused (a download under way) or the disk did: a readable IPC error. */
async function removing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new IpcError(`Could not remove the model: ${String((err as Error)?.message ?? err).slice(0, 300)}`, 'conflict');
  }
}

/**
 * Voice in (ADR 0060), voice out (ADR 0061) and voice setup. A part that does not run here (`Services.voiceAvailable`)
 * answers `unavailable`, except its status, which says so. In web mode the microphone is the browser's, and a voice session
 * belongs to the tab that opened it. A cloud voice is heard in the tab, or the desktop window, that opened the session.
 */
export function registerVoiceHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const need = (part: keyof VoiceAvailability) => {
    if (!s.voiceAvailable[part]) throw new IpcError('Voice is not available here.', 'unavailable');
  };
  /** Web mode: the connected tab that sent the command. Without one, nothing would end the session when the tab goes. */
  const tabOf = (meta: InvokeMeta): BrowserTab | undefined => {
    if (!ctx.activeTab) return undefined;
    const tab = meta.tab ? ctx.activeTab(meta.tab) : null;
    if (!tab || tab.id !== meta.tab) throw new IpcError('This browser tab is not connected to the oIDE server.', 'unavailable');
    return tab;
  };
  const listener = () => {
    need('in');
    return s.voice;
  };
  router.register('voice.status', () => s.voice.status());
  router.register('voice.downloadModel', async (input) => {
    const v = listener();
    // The download goes on in the background; progress and the end come as `voice.event` model statuses.
    void v.models.download(s.store.settings.get().orchestrator.sttModel, input?.source ?? 'prompt').catch(() => undefined);
    return v.status();
  });
  router.register('voice.cancelDownload', () => {
    const v = listener();
    v.models.cancel();
    return v.status();
  });
  router.register('voice.removeModel', async () => {
    const v = listener();
    await removing(() => v.models.remove(s.store.settings.get().orchestrator.sttModel));
    return v.status();
  });
  router.register('voice.open', ({ trigger }, meta) => {
    const { service } = listener();
    const tab = tabOf(meta);
    return service.open(trigger, tab, tab ?? ctx.windowOf?.(meta.senderId) ?? undefined);
  });
  router.register('voice.audio', ({ sessionId, pcm }) => {
    listener().service.audio(sessionId, pcm);
    return { ok: true as const };
  });
  router.register('voice.tap', async ({ sessionId }) => {
    await listener().service.tap(sessionId);
    return { ok: true as const };
  });
  router.register('voice.hold', ({ sessionId }) => {
    listener().service.hold(sessionId);
    return { ok: true as const };
  });
  router.register('voice.close', async ({ sessionId, cancel }) => {
    await listener().service.close(sessionId, cancel);
    return { ok: true as const };
  });
  router.register('voice.pressed', (press) => {
    listener();
    s.voicePresses.pressed(press);
    return { ok: true as const };
  });

  // Voice out (ADR 0061): the Kokoro model and the spoken lines.
  const speaker = () => {
    need('out');
    return s.voiceOut;
  };
  router.register('voiceOut.status', () => s.voiceOut.service.status());
  router.register('voiceOut.downloadModel', async (input) => {
    const v = speaker();
    // The download goes on in the background; progress and the end come as `voiceOut.event` model statuses.
    void v.models.download(input?.source ?? 'prompt').catch(() => undefined);
    return v.service.status();
  });
  router.register('voiceOut.cancelDownload', () => {
    const v = speaker();
    v.models.cancel();
    return v.service.status();
  });
  router.register('voiceOut.removeModel', async () => {
    const v = speaker();
    await removing(() => v.models.remove());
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

  // Voice setup: one offer, both models one after the other.
  const setup = () => {
    need('setup');
    return s.voiceSetup;
  };
  router.register('voiceSetup.status', () => s.voiceSetup.status());
  router.register('voiceSetup.start', async () => {
    const v = setup();
    // It goes on in the background; progress and the end come as `voiceSetup.event` statuses.
    void v.start();
    return v.status();
  });
  router.register('voiceSetup.cancel', () => {
    const v = setup();
    v.cancel();
    return v.status();
  });
  router.register('voiceSetup.dismiss', ({ what }) => {
    const v = setup();
    v.dismiss(what);
    return v.status();
  });
}
