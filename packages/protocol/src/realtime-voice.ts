import { z } from 'zod';
import { ORCHESTRATOR_REALTIME_LABELS, OrchestratorRealtimeProvider } from './orchestrator.js';

/**
 * The cloud realtime voice (ADR 0059 Decision 10, wiki realtime-voice.md): an optional OpenAI Realtime or Gemini Live
 * model, on the person's own API key, in front of the orchestrator. Main holds the connection; the window only plays
 * the model's voice and shows a toast when it falls back to local voice. Nothing here carries the key, a transcript
 * or a reply.
 */

/** Why the cloud voice gave way to local voice. */
export const RealtimeFallbackReason = z.enum([
  /** No key is stored for the provider (Settings › Orchestrator). */
  'missing-key',
  /** The provider refused the key (wrong, revoked, or out of quota). */
  'refused',
  /** The provider could not be reached, or did not answer in time. */
  'unreachable',
  /** The connection broke while the person was talking. */
  'dropped',
]);
export type RealtimeFallbackReason = z.infer<typeof RealtimeFallbackReason>;

/** Longest `audio` chunk pushed to the window (base64 16-bit PCM; about 2 s at 24 kHz). */
export const REALTIME_AUDIO_CHUNK_MAX = 131_072;

/** The window plays the model's voice at the rate main gives (both providers speak 24 kHz). */
export const REALTIME_OUTPUT_RATE = 24_000;

/** `realtime.event`: main → renderer. */
export const RealtimeVoiceEvent = z.discriminatedUnion('kind', [
  /** The model's voice: mono signed 16-bit little-endian PCM, base64, at `rate` Hz. Played at once, in order. */
  z.object({
    kind: z.literal('audio'),
    pcm: z
      .string()
      .max(REALTIME_AUDIO_CHUNK_MAX)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
    rate: z.number().int().min(8_000).max(48_000),
  }),
  /** Stop playing now and drop what is queued: the person spoke over it (barge-in), or Esc closed the session. */
  z.object({ kind: z.literal('audio-stop') }),
  /** The connection to the provider opened (`open`) or closed (`closed`): the listening pill names the provider. */
  z.object({ kind: z.literal('connection'), provider: OrchestratorRealtimeProvider, state: z.enum(['connecting', 'open', 'closed']) }),
  /** The cloud voice is not available right now: local voice takes over (the window shows a toast). */
  z.object({ kind: z.literal('fallback'), provider: OrchestratorRealtimeProvider, reason: RealtimeFallbackReason }),
  /**
   * Say this with local voice: the fallback's line, or an orchestrator reply the cloud voice took but could not say
   * before its connection closed. The window speaks it on the device only.
   */
  z.object({ kind: z.literal('speak-locally'), text: z.string().min(1).max(4000) }),
]);
export type RealtimeVoiceEvent = z.infer<typeof RealtimeVoiceEvent>;

/** The notice Settings › Orchestrator shows when a cloud voice is chosen. */
export function realtimeVoiceNotice(provider: OrchestratorRealtimeProvider): string {
  return `Your voice and the orchestrator's replies are sent to ${ORCHESTRATOR_REALTIME_LABELS[provider]} while you talk. Usage is billed to your key.`;
}

/** The toast (and, shorter, the spoken line) when the cloud voice falls back to local voice. */
export function realtimeFallbackMessage(provider: OrchestratorRealtimeProvider, reason: RealtimeFallbackReason): { toast: string; spoken: string } {
  const name = ORCHESTRATOR_REALTIME_LABELS[provider];
  const why =
    reason === 'missing-key'
      ? `no ${name} API key is saved in Settings › Orchestrator`
      : reason === 'refused'
        ? `${name} refused your API key`
        : reason === 'unreachable'
          ? `${name} could not be reached`
          : `the connection to ${name} broke`;
  return { toast: `Using local voice: ${why}.`, spoken: `${name} is not available, so I'm using local voice.` };
}
