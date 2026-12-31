import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type { PdfReply, PdfRequest } from '../src/main/pdf/pdf-messages';
import { nodePdfHelper, readPdf, utilityProcessPdfHelper } from '../src/main/pdf/pdf-process';
import { launchApp } from './app';

/**
 * The built PDF reader (`web_read`, ADR 0072) where it runs: an Electron `utilityProcess` on the desktop, a Node child process on
 * the web server. web-read-pdf.test.ts runs it from source under Node only, and Electron differs: it ignores Node's `--permission`.
 */
const OUT = resolve(import.meta.dirname, '../out');
const SHEET = readFileSync(resolve(import.meta.dirname, '../src/main/pdf/fixtures/data-sheet.pdf'));

test('desktop: the built PDF reader reads a PDF in Electron, and nothing gets out of its process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-pdf-reader-'));
  let asked = 0;
  const server = createServer((_req, res) => void (asked++, res.end('x')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  // Code of an attacker in the same process: it tries once before the reader is loaded, and again when the PDF arrives.
  const entry = join(dir, 'with-probe.mjs');
  writeFileSync(
    entry,
    `import * as fs from 'node:fs';
const tried = async (work) => { try { await work(); return 'worked'; } catch (err) { return String(err?.cause?.message ?? err?.message); } };
const all = async () => ({
  fetch: await tried(() => fetch(${JSON.stringify(url)})),
  read: await tried(() => fs.readFileSync(${JSON.stringify(entry)})),
  program: await tried(async () => (await import('node:child_process')).spawn(${JSON.stringify(process.execPath)}, ['-v']).on('error', () => {})),
  eval: await tried(() => (0, eval)('1')),
});
const before = await all();
process.parentPort.on('message', async () => process.parentPort.postMessage({ type: 'probe', before, after: await all() }));
await import(${JSON.stringify(pathToFileURL(join(OUT, 'main', 'pdf-worker.js')).href)});
`,
  );
  // What oIDE itself starts it with.
  let options: object = {};
  utilityProcessPdfHelper({ fork: (_entry, _args, o) => ((options = o ?? {}), { pid: undefined, postMessage: () => undefined, on: () => undefined }) }, entry)();
  const { app, close } = await launchApp();
  try {
    const got = await app.evaluate(
      async ({ utilityProcess }, { entry, options, base64 }) => {
        const child = utilityProcess.fork(entry, [], options);
        try {
          return await new Promise<{ probe?: { before: Record<string, string>; after: Record<string, string> }; text?: PdfReply }>((done, fail) => {
            const got: { probe?: never; text?: PdfReply } = {};
            child.once('exit', (code) => fail(new Error(`The PDF reader exited (code ${code}).`)));
            child.on('message', (m: { type: string }) => {
              const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
              if (m.type === 'ready') return child.postMessage({ mainPid: process.pid, bytes, maxPages: 10, maxText: 10_000, memory: 1e9 } satisfies PdfRequest);
              if (m.type === 'probe') got.probe = m as never;
              else got.text = m as PdfReply;
              if (got.probe && got.text) done(got);
            });
          });
        } finally {
          child.kill();
        }
      },
      { entry, options, base64: SHEET.toString('base64') },
    );
    expect(got.text).toMatchObject({ type: 'text', title: 'Pump data sheet P-200', pageCount: 3, broken: [], pages: [{ number: 1 }, { number: 2, text: expect.stringContaining('3 · 10^6 cycles') }, { number: 3 }] });
    expect(got.probe!.before).toEqual({ fetch: 'worked', read: 'worked', program: 'worked', eval: expect.stringContaining('disallowed') });
    const closed = expect.stringContaining('Closed in the PDF reader process');
    expect(got.probe!.after).toEqual({ fetch: closed, read: closed, program: closed, eval: expect.stringContaining('disallowed') });
    expect(asked).toBe(1);
  } finally {
    await close();
    server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test('web server: the built PDF reader reads a PDF under Node, with its character maps next to it', async () => {
  const limits = { ms: 30_000, pages: 10, text: 10_000, memory: 1e9 };
  const read = await readPdf(SHEET, { fork: nodePdfHelper(join(OUT, 'server', 'pdf-worker.js')), limits });
  expect(read).toMatchObject({ title: 'Pump data sheet P-200', pageCount: 3, broken: [] });
  expect(read.pages[1]!.text).toContain('3 · 10^6 cycles');
  expect(readFileSync(join(OUT, 'server', 'pdf-cmaps', '90ms-RKSJ-H.bcmap')).length).toBeGreaterThan(100);
});
