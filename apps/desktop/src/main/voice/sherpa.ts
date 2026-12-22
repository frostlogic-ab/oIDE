import { createRequire } from 'node:module';
import { VOICE_SAMPLE_RATE, type SttLanguage } from '@oide/protocol';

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

/**
 * What the engine does for the voice service: turn 16 kHz mono samples, spoken in `language`, into text.
 * `maxTokensPerSecond` raises how much text it may write per second of audio; without it the engine stops at its own
 * default (6), wherever the text is by then.
 */
export interface Transcriber {
  transcribe(samples: Float32Array, language: SttLanguage, maxTokensPerSecond?: number): Promise<string>;
}

/** The loaded Whisper model. `decode` also says which language the engine used ('' when it refused the code). */
export interface WhisperTranscriber extends Transcriber {
  decode(samples: Float32Array, language: SttLanguage, maxTokensPerSecond?: number): Promise<{ text: string; language: string }>;
}

interface OfflineStream {
  setOption(key: string, value: string): void;
  acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void;
}
interface OfflineRecognizer {
  createStream(): OfflineStream;
  decodeAsync(s: OfflineStream): Promise<{ text?: string; lang?: string }>;
}
interface SherpaModule {
  OfflineRecognizer: { createAsync(config: unknown): Promise<OfflineRecognizer> };
}

/** Load a Whisper model; `threads` CPU threads per decode (2 keeps the rest of the computer responsive). */
export async function loadWhisper(paths: SttModelPaths, threads = 2): Promise<WhisperTranscriber> {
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
  const decode: WhisperTranscriber['decode'] = async (samples, language, maxTokensPerSecond) => {
    const stream = recognizer.createStream();
    stream.setOption('language', language);
    if (maxTokensPerSecond !== undefined) stream.setOption('max_tokens_per_second', String(maxTokensPerSecond));
    stream.acceptWaveform({ sampleRate: VOICE_SAMPLE_RATE, samples });
    const result = await recognizer.decodeAsync(stream);
    return { text: typeof result.text === 'string' ? result.text.trim() : '', language: result.lang ?? '' };
  };
  return {
    decode,
    transcribe: async (samples, language, maxTokensPerSecond) =>
      samples.length === 0 ? '' : (await decode(samples, language, maxTokensPerSecond)).text,
  };
}
