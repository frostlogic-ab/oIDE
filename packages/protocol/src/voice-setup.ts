import { z } from 'zod';
import type { OrchestratorSttModel } from './orchestrator.js';
import { STT_MODELS, VoiceModelStatus } from './voice-in.js';
import { KOKORO_MODEL, VoiceOutModelStatus } from './voice-out.js';

/**
 * Voice setup (wiki voice-in.md › Setting up voice): one offer, when the orchestrator is turned on with local voice and
 * a model missing, that downloads both on-device models one after the other in main: the speech-to-text model of
 * Settings › Orchestrator (`STT_MODELS[sttModel]`, voice in) and the Kokoro voice (`KOKORO_MODEL`, voice out). Each
 * still downloads through its own store (pinned revision, SHA-256 and size checks); this only runs them in order and
 * shows one progress line. Cloud voice modes never offer it; in web mode the models go to the server.
 */

/** Which download of the setup runs: speech recognition first, then speech. */
export const VoiceSetupPart = z.enum(['stt', 'tts']);
export type VoiceSetupPart = z.infer<typeof VoiceSetupPart>;

/** Where a model download started: the setup offer, Settings › Orchestrator, or a first-use offer (push-to-talk, a reply). */
export const VoiceModelDownloadSource = z.enum(['setup', 'settings', 'prompt']);
export type VoiceModelDownloadSource = z.infer<typeof VoiceModelDownloadSource>;

/** `voice.downloadModel` / `voiceOut.downloadModel`: where the click came from (telemetry only). */
export const VoiceModelDownloadInput = z
  .object({ source: VoiceModelDownloadSource.exclude(['setup']).optional() })
  .strict()
  .optional();

export const VoiceSetupStatus = z.object({
  /** False where voice does not run. */
  available: z.boolean(),
  /**
   * Show the offer: local voice mode, a model missing, no setup under way, and the person has not said Not now in
   * this session. The window shows it once the orchestrator is on (or Settings › Orchestrator's switch is).
   */
  offer: z.boolean(),
  stt: VoiceModelStatus,
  tts: VoiceOutModelStatus,
  /** What Set up downloads now: the bytes of the models still missing. */
  bytes: z.number().int().nonnegative(),
  /** Set up runs: combined bytes of the models it downloads, and which one is under way. */
  download: z
    .object({
      received: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      part: VoiceSetupPart,
    })
    .optional(),
  /** The last setup failed (offline, a checksum): one readable line; Set up retries. */
  error: z.string().max(500).optional(),
  /** The last setup finished: "Voice is ready" until the person closes it. */
  ready: z.boolean(),
});
export type VoiceSetupStatus = z.infer<typeof VoiceSetupStatus>;

/** `voiceSetup.dismiss`: Not now on the offer, or close the ready or error line. */
export const VoiceSetupDismissInput = z.object({ what: z.enum(['offer', 'ready', 'error']) }).strict();

/** `voiceSetup.event`: main → every window. */
export const VoiceSetupEvent = z.object({ kind: z.literal('status'), status: VoiceSetupStatus });
export type VoiceSetupEvent = z.infer<typeof VoiceSetupEvent>;

/** What setting up voice downloads at most: the speech model of Settings › Orchestrator plus the Kokoro voice. */
export function voiceSetupBytes(sttModel: OrchestratorSttModel): number {
  return STT_MODELS[sttModel].bytes + KOKORO_MODEL.bytes;
}

/** The line said in the panel (and aloud when replies are spoken) once both models are ready. */
export const VOICE_READY_LINE = 'Voice is ready.';
