import { z } from 'zod';

/**
 * Voices for the voice-over of an exported video (wiki video-voices.md).
 *
 * The voice-over is spoken by Kokoro-82M (Apache-2.0 weights) through the `kokoro-js` npm package, on the user's
 * own CPU. oIDE itself never loads the model: the video agent runs `resources/video/speak.mjs` in its scratch folder.
 * Each id below is a Kokoro voice id; the renderer plays the bundled sample `assets/voice-samples/<id>.ogg` so the
 * user can hear a voice before picking it. Change this list, then re-run `pnpm voice-samples` and copy the ids into
 * `VOICES` in speak.mjs (a test keeps the three in step).
 */
export const VIDEO_VOICES = [
  { id: 'af_heart', label: 'Heart', accent: 'American', gender: 'female' },
  { id: 'af_bella', label: 'Bella', accent: 'American', gender: 'female' },
  { id: 'af_nicole', label: 'Nicole', accent: 'American', gender: 'female' },
  { id: 'am_michael', label: 'Michael', accent: 'American', gender: 'male' },
  { id: 'am_fenrir', label: 'Fenrir', accent: 'American', gender: 'male' },
  { id: 'am_puck', label: 'Puck', accent: 'American', gender: 'male' },
  { id: 'bf_emma', label: 'Emma', accent: 'British', gender: 'female' },
  { id: 'bf_isabella', label: 'Isabella', accent: 'British', gender: 'female' },
  { id: 'bm_george', label: 'George', accent: 'British', gender: 'male' },
  { id: 'bm_fable', label: 'Fable', accent: 'British', gender: 'male' },
] as const satisfies readonly { id: string; label: string; accent: 'American' | 'British'; gender: 'female' | 'male' }[];

export type VideoVoice = (typeof VIDEO_VOICES)[number];

export const VideoVoiceId = z.enum(VIDEO_VOICES.map((v) => v.id) as [VideoVoice['id'], ...VideoVoice['id'][]]);
export type VideoVoiceId = z.infer<typeof VideoVoiceId>;

export const DEFAULT_VIDEO_VOICE: VideoVoiceId = 'af_heart';

/** Speaking speeds offered for the voice-over (1 is Kokoro's natural pace). */
export const VIDEO_VOICE_SPEEDS = [0.9, 1, 1.1] as const;
export const VideoVoiceSpeed = z.union([z.literal(0.9), z.literal(1), z.literal(1.1)]);
export type VideoVoiceSpeed = z.infer<typeof VideoVoiceSpeed>;

/** The sentence every bundled voice sample speaks (`pnpm voice-samples`). */
export const VIDEO_VOICE_SAMPLE_TEXT = "Here's a quick look at what your app can do.";
