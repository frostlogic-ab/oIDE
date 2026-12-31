import { dirname } from 'node:path';
import { type UtilityProcessLike, utilityProcessHelper } from '../utility-helper.js';
import { forkNodeHelper } from '../voice/node-helper.js';
import { type PdfReply, pdfReplySchema, type PdfRequest, type PdfText } from './pdf-messages.js';

/**
 * Main's side of the PDF reader process (pdf-worker.ts, ADR 0072). Every PDF gets a process of its own, ended as soon as
 * it answered, took too long or was cancelled: one stranger's file never meets another, and nothing it does holds main up.
 */

/** A running reader: Electron's `utilityProcess.fork` or a plain Node child process (structural, no Electron import). */
export interface PdfHelper {
  postMessage(msg: PdfRequest): void;
  onMessage(cb: (msg: unknown) => void): void;
  /** `reason` when there is no exit code: a signal, or why it did not start. */
  onExit(cb: (code: number | null, reason?: string) => void): void;
  /** With SIGKILL: a parser in a loop never handles SIGTERM. */
  kill(): void;
}
export type ForkPdfHelper = () => PdfHelper;

/** V8's limits: its heap in MB, and no `eval` or `new Function`. */
const V8_FLAGS = ['--max-old-space-size=512', '--disallow-code-generation-from-strings'];

/** Electron: the reader is a `utilityProcess` running the bundled `out/main/pdf-worker.js`. It ignores Node's `--permission`. */
export const utilityProcessPdfHelper =
  (up: UtilityProcessLike, entry: string): ForkPdfHelper =>
  () =>
    utilityProcessHelper<PdfRequest>(up, entry, { serviceName: 'oIDE PDF reader', execArgv: [`--js-flags=${V8_FLAGS.join(' ')}`] });

/**
 * Plain Node (the web server): a child process running the bundled `out/server/pdf-worker.js`, under Node's own permission
 * model: it can read the folder of its code and write nothing. `opts`: tests, which run it from source.
 */
export const nodePdfHelper = (entry: string, opts: { execArgv?: string[]; readable?: string } = {}): ForkPdfHelper => {
  const permission = ['--permission', '--allow-worker', `--allow-fs-read=${opts.readable ?? dirname(entry)}`];
  return () => forkNodeHelper<PdfRequest>(entry, { execArgv: [...V8_FLAGS, ...permission, ...(opts.execArgv ?? [])], killSignal: 'SIGKILL' });
};

/** `slow`: over the time limit. `stopped`: it ended by itself, over its memory limit or in a crash. `no-start`: it never got to the file. */
export type PdfFailure = 'encrypted' | 'damaged' | 'slow' | 'stopped' | 'no-start';

export class PdfReadError extends Error {
  constructor(readonly why: PdfFailure) {
    super(`The PDF was not read: ${why}.`);
  }
}

export interface PdfLimits {
  /** For the start of the process and the whole file. */
  ms: number;
  pages: number;
  text: number;
  memory: number;
}

/** The text of a PDF, or a `PdfReadError`. Rejects with the signal's reason when it aborts. */
export function readPdf(bytes: Uint8Array, o: { fork: ForkPdfHelper; limits: PdfLimits; signal?: AbortSignal; log?: { warn(...a: unknown[]): void } }): Promise<PdfText> {
  const { signal, limits } = o;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason as Error);
    let helper: PdfHelper;
    try {
      helper = o.fork();
    } catch (err) {
      o.log?.warn('the PDF reader process did not start', { error: (err as Error).message });
      return reject(new PdfReadError('no-start'));
    }
    let ready = false;
    let over = false;
    const finish = (settle: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      helper.kill();
      settle();
    };
    const fail = (why: PdfFailure) => finish(() => reject(new PdfReadError(why)));
    const onAbort = () => finish(() => reject(signal!.reason as Error));
    const timer = setTimeout(() => fail(ready ? 'slow' : 'no-start'), limits.ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    helper.onExit((code, reason) => {
      // Neither can name the file or its words.
      if (!over && !ready) o.log?.warn('the PDF reader process did not start', { code, reason });
      fail(ready ? 'stopped' : 'no-start');
    });
    helper.onMessage((raw) => {
      if (over) return;
      const parsed = pdfReplySchema.safeParse(raw);
      const reply: PdfReply = parsed.success ? parsed.data : { type: 'failed', why: 'damaged' };
      if (reply.type === 'failed') return fail(reply.why);
      if (reply.type === 'text') {
        const { type: _, ...text } = reply;
        return finish(() => resolve(text));
      }
      if (ready) return;
      ready = true;
      // Only now: before this, files and network are not closed yet.
      helper.postMessage({ mainPid: process.pid, bytes, maxPages: limits.pages, maxText: limits.text, memory: limits.memory });
    });
  });
}
