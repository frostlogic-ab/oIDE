import { z } from 'zod';
import { OrchestratorSttModel } from '../../orchestrator.js';
import { VoiceTrigger } from '../../voice-in.js';
import { def } from '../define.js';

/** How long the final transcript took after the utterance ended (voice in, ADR 0060). */
export const VoiceLatencyBucket = z.enum(['<300ms', '300ms-1s', '1-3s', '3s+']);

/**
 * Voice in (ADR 0060): on-device speech-to-text for the orchestrator. Never a transcript, audio, the microphone's
 * name or how long the person spoke.
 */
export const VOICE_EVENTS = {
  voice_utterance: def({
    from: 'main',
    question:
      'Do people talk to the orchestrator with push-to-talk (held or tapped) or the wake word, does what they say reach it (or come out empty, cancelled or failed), does "start before I finish" send early, and is the on-device model fast enough? One per utterance; never its text or audio.',
    props: z.object({
      trigger: VoiceTrigger,
      outcome: z.enum(['sent', 'empty', 'cancelled', 'failed']),
      early: z.boolean(),
      latency: VoiceLatencyBucket,
    }),
  }),
  voice_model_download: def({
    from: 'main',
    question: 'Which on-device speech model size do people download, and do downloads finish, fail or get cancelled? One per download.',
    props: z.object({ model: OrchestratorSttModel, outcome: z.enum(['done', 'failed', 'cancelled']) }),
  }),
} as const;
