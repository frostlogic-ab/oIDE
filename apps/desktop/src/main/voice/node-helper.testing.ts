import { fileURLToPath } from 'node:url';

/** Test support: a helper worker run from source in a real Node process, with fixtures/fake-sherpa.mjs as its engine. */
export const WORKER_EXEC_ARGV = ['../../../../../test/setup/ts-resolve.mjs', './fixtures/fake-sherpa.mjs'].flatMap((f) => ['--import', new URL(f, import.meta.url).href]);

export const workerSource = (name: 'stt-worker' | 'tts-worker'): string => fileURLToPath(new URL(`./${name}.ts`, import.meta.url));

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
