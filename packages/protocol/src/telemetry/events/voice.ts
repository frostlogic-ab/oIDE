import { z } from 'zod';
import { OrchestratorSttModel } from '../../orchestrator.js';
import { VoicePressOutcome, VoicePressSource, VoiceShortcutState, VoiceTrigger } from '../../voice-in.js';
import { VoiceOutStopReason } from '../../voice-out.js';
import { VoiceModelDownloadSource } from '../../voice-setup.js';
import { def } from '../define.js';

/** How long the final transcript took after the utterance ended (voice in, ADR 0060). */
export const VoiceLatencyBucket = z.enum(['<300ms', '300ms-1s', '1-3s', '3s+']);

/** How long the person spoke, pauses included, from the first speech to the end. */
export const VoiceLengthBucket = z.enum(['<30s', '30s-2min', '2-10min', '10min+']);

/**
 * Voice in (ADR 0060): on-device speech-to-text for the orchestrator. Never a transcript, audio or the microphone's
 * name; of how long the person spoke, only a coarse bucket (`VoiceLengthBucket`).
 */
export const VOICE_EVENTS = {
  voice_utterance: def({
    from: 'main',
    question:
      'Do people talk to the orchestrator with push-to-talk (held or tapped) or the wake word, does what they say reach it (or come out empty, cancelled or failed), does "start before I finish" send early, is the on-device model fast enough, and do people dictate for minutes at a time (`length`, a coarse bucket)? One per utterance; never its text or audio.',
    props: z.object({
      trigger: VoiceTrigger,
      outcome: z.enum(['sent', 'empty', 'cancelled', 'failed']),
      early: z.boolean(),
      latency: VoiceLatencyBucket,
      length: VoiceLengthBucket,
    }),
  }),
  voice_press: def({
    from: 'main',
    question:
      'When people press push-to-talk (the shortcut in oIDE, the orchestrator button held, the microphone button or Send, or the shortcut in another app), does it start listening, and if not, why? One per press; never what was said, an error text or the microphone.',
    props: z.object({ source: VoicePressSource, outcome: VoicePressOutcome }),
  }),
  voice_model_download: def({
    from: 'main',
    question:
      'Which on-device speech model size do people download, from where (the one voice setup offer, Settings, or the first push-to-talk), and do downloads finish, fail or get cancelled? One per download.',
    props: z.object({ model: OrchestratorSttModel, outcome: z.enum(['done', 'failed', 'cancelled']), source: VoiceModelDownloadSource }),
  }),
  voice_shortcut: def({
    from: 'main',
    question:
      'Does the push-to-talk shortcut work while another app has focus, or is it taken by another app or not usable there (no modifier, a key the system does not take)? One per result that differs from the last, while the orchestrator is on; never the shortcut.',
    props: z.object({ state: VoiceShortcutState }),
  }),
  voice_out_line: def({
    from: 'main',
    question:
      'Voice out (ADR 0061): are the orchestrator say lines and spoken replies heard to the end, stopped by the person, or not spoken because the Kokoro model is missing or synthesis failed, and how soon does the first sound come? One per line; never its text or audio.',
    props: z.object({
      source: z.enum(['say', 'reply']),
      outcome: z.enum(['played', 'stopped', 'needs-model', 'failed']),
      latency: VoiceLatencyBucket,
    }),
  }),
  voice_out_stopped: def({
    from: 'main',
    question: 'How do people stop the orchestrator speaking: by talking over it (barge-in), saying stop or cancel, Esc twice, the Stop button, or pausing notifications (paused)? One per stop of speech under way.',
    props: z.object({ by: VoiceOutStopReason }),
  }),
  voice_out_model_download: def({
    from: 'main',
    question:
      'Do downloads of the Kokoro voice model for spoken replies finish, fail or get cancelled, and where did they start (the one voice setup offer, Settings, or a reply that could not be spoken)? One per download.',
    props: z.object({ outcome: z.enum(['done', 'failed', 'cancelled']), source: VoiceModelDownloadSource }),
  }),
} as const;
