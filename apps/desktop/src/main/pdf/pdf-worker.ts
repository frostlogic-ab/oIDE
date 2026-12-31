/**
 * Entry of oIDE's PDF reader process (Electron `utilityProcess` or a plain Node child process, ADR 0072): the only place
 * pdf.js runs. It reads one PDF, a stranger's file, and is then ended by main (pdf-process.ts). Before it takes the file it
 * closes files, network and other programs for itself. Nothing in a PDF is run, opened or drawn: only the text is taken.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
// Sets `globalThis.pdfjsWorker`, so pdf.js parses here instead of starting a worker from a file.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { lockDown } from './pdf-lockdown.js';
import { type PdfPage, type PdfReply, type PdfRequest, pdfRequestSchema } from './pdf-messages.js';
import { linesOf, pdfDay, type PdfTextItem } from './pdf-text.js';
import { visible } from '../services/visible.js';

interface ParentPortLike {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
  on(event: 'close', cb: () => void): void;
}

const kill = process.kill.bind(process);
const end = () => kill(process.pid, 'SIGKILL');

const pp = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
const send = (m: PdfReply) => {
  if (pp) pp.postMessage(m);
  else if (process.connected) process.send?.(m, undefined, undefined, () => {});
};

/**
 * The parser may hold this thread, so another one looks at the memory and whether oIDE still runs. V8's own limit covers
 * its heap only, and a PDF unpacks into buffers outside it.
 */
const GUARD = `
const { parentPort, workerData } = require('node:worker_threads');
let limits;
parentPort.once('message', (m) => (limits = m));
setInterval(() => {
  if (!limits) return;
  let over = process.memoryUsage.rss() > limits.memory;
  try {
    process.kill(limits.mainPid, 0);
  } catch (err) {
    over ||= err.code === 'ESRCH';
  }
  if (over) process.kill(process.pid, 'SIGKILL');
}, 50);
parentPort.postMessage('on');`;

/** The tables for Chinese, Japanese and Korean fonts, next to the bundle (pdf-cmaps.ts), or in the package from source. */
function characterMaps(): Map<string, Uint8Array> {
  const built = join(import.meta.dirname, 'pdf-cmaps');
  const dir = existsSync(built) ? built : join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps');
  return new Map(readdirSync(dir).filter((f) => f.endsWith('.bcmap')).map((f) => [f, new Uint8Array(readFileSync(join(dir, f)))]));
}

const maps = characterMaps();
/** pdf.js asks it for its data files. Only the character maps exist here: fonts and image decoders are for drawing. */
class Data {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const map = maps.get(filename);
    if (!map) throw new Error('Not in the PDF reader process.');
    return map.slice();
  }
}

const guard = new Worker(GUARD, { eval: true, execArgv: [] });
guard.unref();
await new Promise<void>((resolve, reject) => {
  guard.once('message', () => resolve());
  guard.once('error', reject);
});

async function read(r: PdfRequest): Promise<PdfReply> {
  const tail = Buffer.from(r.bytes.subarray(-2048)).toString('latin1');
  const task = getDocument({
    // A copy: pdf.js takes the buffer away, and does not take Node's own kind.
    data: new Uint8Array(r.bytes),
    verbosity: 0,
    BinaryDataFactory: Data,
    cMapUrl: 'maps/',
    cMapPacked: true,
    useWorkerFetch: false,
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    return { type: 'failed', why: (err as Error).name === 'PasswordException' ? 'encrypted' : 'damaged' };
  }
  const info = await doc.getMetadata().then((m) => m.info as Record<string, unknown>, () => ({}) as Record<string, unknown>);
  const labels = await doc.getPageLabels().catch(() => null);
  const pages: PdfPage[] = [];
  const broken: number[] = [];
  let length = 0;
  for (let number = 1; number <= Math.min(doc.numPages, r.maxPages) && length < r.maxText; number++) {
    try {
      const page = await doc.getPage(number);
      const { items } = await page.getTextContent();
      const lines = linesOf(items.filter((i): i is typeof i & PdfTextItem => 'str' in i));
      const label = visible(labels?.[number - 1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
      pages.push({ number, ...lines, ...(label && label !== String(number) ? { label } : {}) });
      length += lines.text.length;
      page.cleanup();
    } catch {
      broken.push(number);
    }
  }
  if (!doc.numPages || !pages.length) return { type: 'failed', why: 'damaged' };
  const modified = pdfDay(info.ModDate) ?? pdfDay(info.CreationDate);
  return {
    type: 'text',
    title: typeof info.Title === 'string' ? visible(info.Title.slice(0, 2000)).replace(/\s+/g, ' ').trim().slice(0, 1000) : '',
    ...(modified ? { modified } : {}),
    pageCount: doc.numPages,
    pages,
    broken,
    unfinished: !tail.includes('%%EOF'),
  };
}

const onMessage = (raw: unknown) => {
  const r = pdfRequestSchema.safeParse(raw);
  if (!r.success) return end();
  guard.postMessage({ memory: r.data.memory, mainPid: r.data.mainPid });
  read(r.data).then(send, () => send({ type: 'failed', why: 'damaged' }));
};
if (pp) {
  pp.on('close', end);
  pp.on('message', (e) => onMessage(e.data));
} else {
  process.on('disconnect', end);
  process.on('message', onMessage);
}
lockDown();
send({ type: 'ready' });
