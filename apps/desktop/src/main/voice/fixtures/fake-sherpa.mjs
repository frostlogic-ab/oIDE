// `node --import …/fake-sherpa.mjs <worker>.ts`: the real stt-worker.ts and tts-worker.ts in a real Node process, with
// this engine in place of `sherpa-onnx-node` (stt-engine.test.ts, tts-engine.test.ts: no model, no native library).
// It says what arrived, or ends the process as a native crash would.
import { registerHooks } from 'node:module';

const source = `
  const crash = () => process.kill(process.pid, 'SIGKILL');
  const info = () => ({ pid: process.pid, env: Object.keys(process.env) });
  exports.OfflineRecognizer = {
    createAsync: async () => ({
      createStream: () => ({ setOption() {}, acceptWaveform(w) { this.samples = w.samples; } }),
      async decodeAsync({ samples }) {
        if (samples.length === 1) crash();
        const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
        return { text: JSON.stringify({ ...info(), type: samples.constructor.name, bytes }) };
      },
    }),
  };
  exports.OfflineTts = {
    createAsync: async () => ({
      sampleRate: 24000,
      async generateAsync({ text }) {
        if (text === 'crash') crash();
        if (text === 'pid') return { samples: Float32Array.of(process.pid), sampleRate: 24000 };
        return { samples: Float32Array.from({ length: Number(text) }, (_, i) => Math.sin(i)), sampleRate: 24000 };
      },
    }),
  };
`;

registerHooks({
  resolve: (specifier, context, next) => (specifier === 'sherpa-onnx-node' ? { url: 'fake:sherpa-onnx-node', format: 'commonjs', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url === 'fake:sherpa-onnx-node' ? { format: 'commonjs', source, shortCircuit: true } : next(url, context)),
});
