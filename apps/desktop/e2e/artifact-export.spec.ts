import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * A design's More actions › Export (artifacts.export), as the user does it: real Electron main and
 * renderer. A React design (blue header band, green body, taller than the window) is exported through
 * the menu; main renders it in the hidden artifact window and writes where the save dialog says (the
 * dialog is answered here, in main). The PNG must be the Preview's size with the design's colours where
 * the preview shows them; the full-page PNG and the PDF must hold the whole page; Save files must write
 * every file without touching an existing folder.
 */

let ctx: LaunchedApp;
let out: string;
const shots = join(import.meta.dirname, '../test-results');

type Invoke = (command: string, input: unknown) => Promise<unknown>;

const BLUE = [0x7a, 0xa2, 0xf7];
const GREEN = [0x7f, 0xc8, 0xa9];
const JSX = [
  "import React, { useState } from 'react';",
  '',
  'export default function Landing() {',
  '  const [n] = useState(3);',
  '  return (',
  "    <div style={{ margin: 0, fontFamily: 'sans-serif' }}>",
  "      <header style={{ background: '#7AA2F7', height: 240, padding: 24 }}><h1>Plans {n}</h1></header>",
  "      <main style={{ background: '#7FC8A9', height: 1400, padding: 24 }}><p>Long page body</p></main>",
  '    </div>',
  '  );',
  '}',
  '',
].join('\n');

test.beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'oide-e2e-export-'));
  mkdirSync(shots, { recursive: true });
  ctx = await launchApp();
});

test.afterAll(async () => {
  await ctx?.close();
  rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

/** The native save dialog (and folder dialog) in main answer with `path`, as if the user chose it. */
async function dialogsAnswer(path: string): Promise<void> {
  await ctx.app.evaluate(({ dialog }, p) => {
    const d = dialog as unknown as Record<string, unknown>;
    d.showSaveDialog = async () => ({ canceled: false, filePath: p });
    d.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, path);
}

/** RGB of one pixel of a PNG file, decoded in the app page (a data: image on a canvas). */
async function pngInfo(page: Page, file: string, points: Array<[number, number]>) {
  const b64 = readFileSync(file).toString('base64');
  return page.evaluate(
    async ([data, pts]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      return { width: img.naturalWidth, height: img.naturalHeight, px: pts.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]) };
    },
    [b64, points] as const,
  );
}
const near = (got: number[], want: number[]) => got.every((v, k) => Math.abs(v - want[k]!) <= 6);

async function exportFromMenu(page: Page, item: RegExp, target: string): Promise<void> {
  await dialogsAnswer(target);
  const viewer = page.getByRole('region', { name: 'E2E export landing (open)' });
  await viewer.getByRole('button', { name: 'More actions for E2E export landing' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test('Export a React design: PNG at the Preview size matches it, at 2×, full page, PDF with the page, Save files', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const meta = (await invoke('artifacts.import', { url: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm', content: JSX, title: 'E2E export landing' })) as { id: string; entry: string; slug: string };
  expect(meta.entry).toBe('App.jsx');

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts' }).click();
  await page.getByRole('button', { name: /E2E export landing/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E export landing (open)' });
  const frame = viewer.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: 'Plans 3' })).toBeVisible({ timeout: 20_000 });
  // Tablet: a fixed 768px page, as the Preview shows it.
  await viewer.getByRole('radio', { name: /Tablet/ }).click();
  await expect(viewer.getByText('768 px')).toBeVisible();

  // PNG at the Preview's size: the hint names it, the file is that size, colours where the preview has them.
  await viewer.getByRole('button', { name: 'More actions for E2E export landing' }).click();
  const hint = await page.getByRole('menuitem', { name: /^Export PNG\s*\d/ }).textContent();
  const [, w, h] = /(\d+) × (\d+)/.exec(hint ?? '')!.map(Number) as [number, number, number];
  expect(w).toBe(768);
  await page.keyboard.press('Escape');
  const png = join(out, 'landing.png');
  await exportFromMenu(page, /^Export PNG\s*\d/, png);
  await expect(page.getByText('Saved landing.png')).toBeVisible({ timeout: 30_000 });
  const shot = await pngInfo(page, png, [[10, 10], [10, 300], [700, 300]]);
  expect({ width: shot.width, height: shot.height }).toEqual({ width: w, height: h });
  expect(near(shot.px[0]!, BLUE), `header is blue, got ${shot.px[0]}`).toBe(true);
  expect(near(shot.px[1]!, GREEN), `body is green, got ${shot.px[1]}`).toBe(true);
  expect(near(shot.px[2]!, GREEN), `body is green on the right, got ${shot.px[2]}`).toBe(true);
  copyFileSync(png, join(shots, 'artifact-export.png'));

  // PNG at 2×: twice the pixels on each side, the same layout (the body's right edge is green at 2× too);
  // the done toast offers Show in folder.
  const png2x = join(out, 'landing@2x.png');
  await exportFromMenu(page, /^Export PNG at 2×/, png2x);
  await expect(page.getByText('Saved landing@2x.png')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Show in folder' }).first()).toBeVisible();
  const sharp = await pngInfo(page, png2x, [[20, 20], [20, 600], [1400, 600]]);
  expect({ width: sharp.width, height: sharp.height }).toEqual({ width: w * 2, height: h * 2 });
  expect(near(sharp.px[0]!, BLUE), `header is blue at 2×, got ${sharp.px[0]}`).toBe(true);
  expect(near(sharp.px[1]!, GREEN), `body is green at 2×, got ${sharp.px[1]}`).toBe(true);
  expect(near(sharp.px[2]!, GREEN), `body is green on the right at 2×, got ${sharp.px[2]}`).toBe(true);

  // Full page: the whole 1640px+ page, the green body to the bottom.
  const full = join(out, 'landing-full.png');
  await exportFromMenu(page, /full page PNG/, full);
  await expect(page.getByText('Saved landing-full.png')).toBeVisible({ timeout: 30_000 });
  const tall = await pngInfo(page, full, [[10, 10], [10, 1600]]);
  expect(tall.width).toBe(768);
  expect(tall.height).toBeGreaterThanOrEqual(1640);
  expect(near(tall.px[1]!, GREEN)).toBe(true);
  copyFileSync(full, join(shots, 'artifact-export-full.png'));

  // PDF: one page the size of the whole page (768px wide = 576pt), with the design painted on it.
  const pdfPath = join(out, 'landing.pdf');
  await exportFromMenu(page, /Export PDF/, pdfPath);
  await expect(page.getByText('Saved landing.pdf')).toBeVisible({ timeout: 30_000 });
  const pdf = readFileSync(pdfPath);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  const text = pdf.toString('latin1');
  expect(text.match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(text)!;
  expect(Math.round(Number(box[1]))).toBe(576);
  expect(Number(box[2])).toBeGreaterThanOrEqual(1640 * 0.75);
  // The content streams paint the header blue and the body green (fill colours of the page itself).
  const streams = [...text.matchAll(/stream\r?\n/g)].map((m) => {
    const start = m.index! + m[0].length;
    const end = text.indexOf('endstream', start);
    try {
      return inflateSync(pdf.subarray(start, end)).toString('latin1');
    } catch {
      return '';
    }
  });
  const fills = streams.join('\n');
  expect(fills).toMatch(/0?\.47\d*\s+0?\.63\d*\s+0?\.96\d*\s+rg/);
  expect(fills).toMatch(/0?\.49\d*\s+0?\.78\d*\s+0?\.66\d*\s+rg/);
  copyFileSync(pdfPath, join(shots, 'artifact-export.pdf'));

  // Save files: every file into a new folder; one of that name already there stays as it was.
  const parent = join(out, 'files');
  mkdirSync(join(parent, meta.slug), { recursive: true });
  await exportFromMenu(page, /Save files to a folder/, parent);
  await expect(page.getByText(new RegExp(`Saved 1 file of E2E export landing to ${meta.slug} \\(2\\)`))).toBeVisible({ timeout: 30_000 });
  expect(readdirSync(join(parent, meta.slug))).toEqual([]);
  expect(readFileSync(join(parent, `${meta.slug} (2)`, 'App.jsx'), 'utf8')).toBe(JSX);
  expect(existsSync(join(parent, `${meta.slug} (2)`, 'index.html'))).toBe(false);
  await page.screenshot({ path: join(shots, 'artifact-export-toast.png') });
});
