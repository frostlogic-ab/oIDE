import { z } from 'zod';
import { VIDEO_VOICES, type VideoVoiceId } from './video-voices.js';

/**
 * Voice out (ADR 0059 Decision 9, ADR 0061, wiki voice-out.md): the orchestrator speaks with Kokoro, the voices of
 * video export, on this computer. Main synthesizes each line in its voice helper process (sherpa-onnx, the engine of
 * voice in) and sends the audio to the window the person used last, which plays it. Nothing is stored or sent.
 *
 * What is spoken: the orchestrator's `say { text }` lines mid-turn, and the final reply of each turn cut to its first
 * `REPLY_SENTENCES` sentences when Settings › Orchestrator › `speakReplies` is on. Voice activity while it speaks
 * (barge-in), a spoken "stop" or "cancel", or Esc twice within `ESC_TWICE_MS` stop it at once.
 */

/** The orchestrator's MCP tool for a short spoken progress line mid-turn (offered to the orchestrator only). */
export const SAY_TOOL = 'say';
/** Longest `say` line. */
export const SAY_MAX = 300;
export const SayInput = z.object({ text: z.string().trim().min(1).max(SAY_MAX) }).strict();
export type SayInput = z.infer<typeof SayInput>;

/** A turn's final reply is spoken up to this many sentences; the whole text stays in the panel. */
export const REPLY_SENTENCES = 2;

/** Esc twice within this long stops speech and interrupts the orchestrator's turn. */
export const ESC_TWICE_MS = 1000;

/** The sample rate Kokoro speaks at. */
export const VOICE_OUT_SAMPLE_RATE = 24_000;

/** One file of the Kokoro model, pinned to a revision and checked by its SHA-256 after download. */
export interface KokoroModelFile {
  role: 'model' | 'voices' | 'tokens' | 'lexicon-us' | 'lexicon-gb';
  name: string;
  bytes: number;
  sha256: string;
}

export interface KokoroModelInfo {
  id: 'kokoro-v1';
  label: string;
  /** Hugging Face repository and the commit every file is pinned to. */
  repo: string;
  revision: string;
  files: readonly KokoroModelFile[];
  bytes: number;
}

const KOKORO_FILES: KokoroModelFile[] = [
  { role: 'model', name: 'model.int8.onnx', bytes: 114_202_993, sha256: '75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e' },
  { role: 'voices', name: 'voices.bin', bytes: 28_200_960, sha256: '1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29' },
  { role: 'tokens', name: 'tokens.txt', bytes: 687, sha256: '6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425' },
  { role: 'lexicon-us', name: 'lexicon-us-en.txt', bytes: 5_956_885, sha256: '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14' },
  { role: 'lexicon-gb', name: 'lexicon-gb-en.txt', bytes: 6_366_635, sha256: 'c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7' },
];

/**
 * Kokoro-82M v1.0 (hexgrad, Apache-2.0 weights) as an int8 ONNX export for sherpa-onnx (`csukuangfj/kokoro-int8-
 * multi-lang-v1_0`, Apache-2.0). Downloaded on first use into `<userData>/voice/tts/kokoro-v1/`, never bundled.
 */
export const KOKORO_MODEL: KokoroModelInfo = {
  id: 'kokoro-v1',
  label: 'Kokoro voice',
  repo: 'csukuangfj/kokoro-int8-multi-lang-v1_0',
  revision: '57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2',
  files: KOKORO_FILES,
  bytes: KOKORO_FILES.reduce((n, f) => n + f.bytes, 0),
};

/** The download URL of one Kokoro file (pinned revision). */
export function kokoroFileUrl(file: KokoroModelFile): string {
  return `https://huggingface.co/${KOKORO_MODEL.repo}/resolve/${KOKORO_MODEL.revision}/${file.name}`;
}

/**
 * Each catalogue voice's speaker id in the model's `voices.bin` (its own `speaker2id` metadata, read 2026-12-21:
 * the v1.0 voices in alphabetical order).
 */
export const KOKORO_SPEAKER_IDS: Record<VideoVoiceId, number> = {
  af_heart: 3,
  af_bella: 2,
  af_nicole: 6,
  am_michael: 16,
  am_fenrir: 14,
  am_puck: 18,
  bf_emma: 21,
  bf_isabella: 22,
  bm_george: 26,
  bm_fable: 25,
};

/** Which lexicon a voice reads with: its accent's. */
export function voiceAccent(id: VideoVoiceId): 'us' | 'gb' {
  return VIDEO_VOICES.find((v) => v.id === id)?.accent === 'British' ? 'gb' : 'us';
}

/**
 * Sentences of a text, in order: split after . ! ? (and …) followed by a space or the end, and at line breaks.
 * "e.g." and decimals stay inside their sentence.
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/)) {
    const flat = para.replace(/\s+/g, ' ').trim();
    if (!flat) continue;
    let start = 0;
    const re = /[.!?…]+["'”’)\]]*(?=\s+|$)/g;
    for (const m of flat.matchAll(re)) {
      const end = m.index + m[0].length;
      const before = flat.slice(start, m.index);
      // "e.g.", "i.e.", "etc." and single letters ("J. Smith") do not end a sentence.
      if (m[0] === '.' && /(?:\b(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr)|\b\p{L})$/u.test(before)) continue;
      const s = flat.slice(start, end).trim();
      if (s) out.push(s);
      start = end;
    }
    const rest = flat.slice(start).trim();
    if (rest) out.push(rest);
  }
  return out;
}

/** The first `n` sentences of a text, joined with a space. */
export function firstSentences(text: string, n: number = REPLY_SENTENCES): string {
  return splitSentences(text).slice(0, n).join(' ');
}

/** The Kokoro model on this computer. */
export const VoiceOutModelStatus = z.object({
  model: z.literal('kokoro-v1'),
  label: z.string().max(100),
  bytes: z.number().int().nonnegative(),
  installed: z.boolean(),
  download: z.object({ received: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).optional(),
  error: z.string().max(500).optional(),
});
export type VoiceOutModelStatus = z.infer<typeof VoiceOutModelStatus>;

export const VoiceOutStatus = z.object({
  /** False where oIDE cannot speak. */
  available: z.boolean(),
  model: VoiceOutModelStatus,
  /** A line is being spoken or waits to be. */
  speaking: z.boolean(),
});
export type VoiceOutStatus = z.infer<typeof VoiceOutStatus>;

/**
 * Why speech stopped: the person spoke over it, said "stop" / "cancel", pressed Esc twice or Stop, or paused
 * notifications (Do not disturb).
 */
export const VoiceOutStopReason = z.enum(['barge-in', 'voice', 'esc', 'button', 'paused']);
export type VoiceOutStopReason = z.infer<typeof VoiceOutStopReason>;

/** Longest audio chunk (one sentence, base64 16-bit PCM at 24 kHz): 60 s. */
export const VOICE_OUT_AUDIO_MAX = 4_000_000;

const LineId = z.string().regex(/^s[0-9a-z]{1,24}$/);

/** `voiceOut.played`: the window finished (or stopped) playing this line. */
export const VoiceOutPlayedInput = z.object({ id: LineId }).strict();

/** `voiceOut.event`: main → the window the person used last. */
export const VoiceOutEvent = z.discriminatedUnion('kind', [
  /**
   * One sentence of a line, in order: base64 signed 16-bit little-endian mono PCM. `last` ends the line (the window
   * answers `voiceOut.played { id }` when it has played it).
   */
  z.object({ kind: z.literal('audio'), id: LineId, pcm: z.string().max(VOICE_OUT_AUDIO_MAX), sampleRate: z.number().int().min(8000).max(48_000), last: z.boolean() }),
  /**
   * A line ends without more audio: it failed after its first sentence. What was sent still plays; the window answers
   * `voiceOut.played { id }` once it has, at once when nothing of the line is left.
   */
  z.object({ kind: z.literal('end'), id: LineId }),
  /** Stop playing at once and drop every queued sentence. */
  z.object({ kind: z.literal('stop'), reason: VoiceOutStopReason }),
  /** A voice request reached the orchestrator: play the short "heard you" earcon. */
  z.object({ kind: z.literal('ack') }),
  z.object({ kind: z.literal('model'), status: VoiceOutModelStatus }),
  /** A line could not be spoken because the Kokoro model is not downloaded yet: offer the download. */
  z.object({ kind: z.literal('needs-model'), status: VoiceOutModelStatus }),
  z.object({ kind: z.literal('error'), message: z.string().max(500) }),
]);
export type VoiceOutEvent = z.infer<typeof VoiceOutEvent>;
