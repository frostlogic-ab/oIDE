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

/** What the engine does for the voice service: turn 16 kHz mono samples into text. */
export interface Transcriber {
  transcribe(samples: Float32Array): Promise<string>;
}

interface OfflineStream {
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
      // language '' : Whisper detects it. tailPaddings -1: sherpa's default padding.
      whisper: { encoder: paths.encoder, decoder: paths.decoder, language: '', task: 'transcribe', tailPaddings: -1 },
      tokens: paths.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  });
  return {
    async transcribe(samples) {
      if (samples.length === 0) return '';
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: VOICE_SAMPLE_RATE, samples });
      const result = await recognizer.decodeAsync(stream);
      return typeof result.text === 'string' ? result.text.trim() : '';
    },
  };
}
