import { fileURLToPath } from 'node:url';
import { TS_ARGV } from '../watcher/watcher-process.testing.js';
import { type ForkPdfHelper, nodePdfHelper } from './pdf-process.js';

/** Test support: the real pdf-worker.ts, run from source in a real Node process as the web server runs the built one. */
const ROOT = fileURLToPath(new URL('../../../../..', import.meta.url));
const WORKER = fileURLToPath(new URL('./pdf-worker.ts', import.meta.url));

export const sourcePdfHelper = (execArgv: string[] = []): ForkPdfHelper => nodePdfHelper(WORKER, { execArgv: [...TS_ARGV, ...execArgv], readable: ROOT });
