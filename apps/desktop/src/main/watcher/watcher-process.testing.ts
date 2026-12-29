import { fileURLToPath } from 'node:url';
import { type ForkWatcherHelper, nodeWatcherHelper } from './watcher-process.js';

/** Test support: the real watch-worker.ts, run from source in a real Node process. */
export const TS_ARGV = ['--import', new URL('../../../../../test/setup/ts-resolve.mjs', import.meta.url).href];
export const WORKER = fileURLToPath(new URL('./watch-worker.ts', import.meta.url));

/** `pids`: every child it started, in order. */
export function sourceWatcherHelper(execArgv = TS_ARGV): { fork: ForkWatcherHelper; pids: number[] } {
  const pids: number[] = [];
  const start = nodeWatcherHelper(WORKER, { execArgv });
  return {
    pids,
    fork: () => {
      const helper = start();
      helper.onPid((pid) => void pids.push(pid));
      return helper;
    },
  };
}
