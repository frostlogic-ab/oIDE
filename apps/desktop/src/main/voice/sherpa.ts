import { createRequire } from 'node:module';
import { VOICE_SAMPLE_RATE } from '@oide/protocol';

/**
 * The on-device speech engine (ADR 0060): Whisper through sherpa-onnx (`sherpa-onnx-node`, Apache-2.0, with ONNX
 * Runtime inside its per-platform prebuild). It runs in the speech helper process (stt-worker.ts), never in main:
 * a native crash or a long decode there cannot stop the window. Loaded with `require` at run time, so a computer
 * without a prebuild for its platform only loses voice.
 */

export interface SttModelPaths {
  encoder: string;
  decoder: string;
  tokens: string;
}

/** The language codes multilingual Whisper (tiny, base, small) knows; they are its own (Javanese is `jw`). */
export const WHISPER_LANGUAGES = [
  'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja', 'pt', 'tr', 'pl', 'ca', 'nl', 'ar', 'sv', 'it', 'id', 'hi', 'fi',
  'vi', 'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no', 'th', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml',
  'cy', 'sk', 'te', 'fa', 'lv', 'bn', 'sr', 'az', 'sl', 'kn', 'et', 'mk', 'br', 'eu', 'is', 'hy', 'ne', 'mn', 'bs',
  'kk', 'sq', 'sw', 'gl', 'mr', 'pa', 'si', 'km', 'sn', 'yo', 'so', 'af', 'oc', 'ka', 'be', 'tg', 'sd', 'gu', 'am',
  'yi', 'lo', 'uz', 'fo', 'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl', 'mg', 'as', 'tt', 'haw', 'ln',
  'ha', 'ba', 'jw', 'su',
] as const;
export type WhisperLanguage = (typeof WHISPER_LANGUAGES)[number];

/**
 * The language to decode in for a value from another process: a code Whisper knows, else English. The engine must
 * never see anything else: for an unknown code it returns empty text with no error, and for '' it guesses.
 */
export function whisperLanguage(value: unknown): WhisperLanguage {
  return WHISPER_LANGUAGES.find((l) => l === value) ?? 'en';
}

/** What the engine does for the voice service: turn 16 kHz mono samples, spoken in `language`, into text. */
export interface Transcriber {
  transcribe(samples: Float32Array, language: WhisperLanguage): Promise<string>;
}

interface OfflineStream {
  setOption(key: string, value: string): void;
  acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void;
}
interface OfflineRecognizer {
  createStream(): OfflineStream;
  decodeAsync(s: OfflineStream): Promise<{ text?: string }>;
}
interface SherpaModule {
  OfflineRecognizer: { createAsync(config: unknown): Promise<OfflineRecognizer> };
}

/** Load a Whisper model; `threads` CPU threads per decode (2 keeps the rest of the computer responsive). */
export async function loadWhisper(paths: SttModelPaths, threads = 2): Promise<Transcriber> {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule;
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: VOICE_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      // The language is set on each stream below; this is only the default. Never '': Whisper would then guess the
      // language again on every decode. tailPaddings -1: sherpa's default padding.
      whisper: { encoder: paths.encoder, decoder: paths.decoder, language: 'en', task: 'transcribe', tailPaddings: -1 },
      tokens: paths.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  });
  return {
    async transcribe(samples, language) {
      if (samples.length === 0) return '';
      const stream = recognizer.createStream();
      stream.setOption('language', language);
      stream.acceptWaveform({ sampleRate: VOICE_SAMPLE_RATE, samples });
      const result = await recognizer.decodeAsync(stream);
      return typeof result.text === 'string' ? result.text.trim() : '';
    },
  };
}
