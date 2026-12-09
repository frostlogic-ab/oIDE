import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_EXPORT_LIMITS } from '../../packages/protocol/src/index.js';
import type { ExportRenderRequest } from '../../apps/desktop/src/main/services/artifact-export.js';
import type { Platform } from '../../apps/desktop/src/main/services/platform.js';
import { cleanup, startHarness, tempDir, type Harness } from './harness.js';

/**
 * artifacts.export (apps/desktop/src/main/handlers/artifacts.ts, services/artifact-export.ts) through the
 * real IPC router: only designs, the save path only from the native dialog main shows, and Save files
 * writes every file of the current version without overwriting anything.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) {
    const h = open.pop()!;
    await h.close().catch(() => undefined);
    cleanup(h.userData);
  }
  cleanup(...dirs.splice(0));
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7\n%fake\n');

async function harness(platform: Partial<Platform> = {}): Promise<Harness> {
  const h = await startHarness({ platform });
  open.push(h);
  return h;
}

function out(): string {
  const d = tempDir('oide-export-');
  dirs.push(d);
  return d;
}

/** A design of three files: the entry, a stylesheet and a binary image in a subfolder. */
async function design(h: Harness) {
  const art = await h.call('artifacts.create', { title: 'Pricing page', kind: 'design', content: '<!doctype html><h1>Pricing</h1>' });
  return h.call('artifacts.writeFiles', {
    id: art.id,
    files: [
      { path: 'site.css', encoding: 'utf8', data: 'h1 { color: red }' },
      { path: 'img/logo.png', encoding: 'base64', data: PNG.toString('base64') },
    ],
  });
}

describe('artifacts.export', () => {
  it('refuses an unknown artifact and anything but a design', async () => {
    const render = vi.fn();
    const h = await harness({ exportArtifactPage: render, pickSavePath: async () => join(out(), 'x.png') });
    expect(await h.fails('artifacts.export', { id: 'missing', format: 'png' })).toBe('not_found');
    const doc = await h.call('artifacts.create', { title: 'Notes', kind: 'doc', content: '# Notes' });
    expect(await h.fails('artifacts.export', { id: doc.id, format: 'png' })).toBe('invalid_input');
    expect(await h.fails('artifacts.export', { id: doc.id, format: 'files' })).toBe('invalid_input');
    const board = await h.call('artifacts.create', { title: 'Board', kind: 'whiteboard' });
    expect(await h.fails('artifacts.export', { id: board.id, format: 'pdf' })).toBe('invalid_input');
    expect(render).not.toHaveBeenCalled();
  });

  it('writes only to the path chosen in the native dialog: a path from the renderer is refused', async () => {
    const dir = out();
    const chosen = join(dir, 'chosen.png');
    const render = vi.fn(async (_req: ExportRenderRequest) => ({ ok: true as const, data: PNG }));
    const pickSavePath = vi.fn(async () => chosen);
    const h = await harness({ exportArtifactPage: render, pickSavePath });
    const art = await design(h);

    const elsewhere = join(dir, 'elsewhere.png');
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png', path: elsewhere } as never)).toBe('invalid_input');
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png', filePath: elsewhere } as never)).toBe('invalid_input');
    expect(pickSavePath).not.toHaveBeenCalled();
    expect(existsSync(elsewhere)).toBe(false);

    expect(await h.call('artifacts.export', { id: art.id, format: 'png', width: 768, height: 900 })).toEqual({ status: 'saved', name: 'chosen.png', path: chosen });
    expect(readFileSync(chosen)).toEqual(PNG);
    expect(readdirSync(dir)).toEqual(['chosen.png']);
    expect(pickSavePath).toHaveBeenCalledWith(expect.objectContaining({ defaultName: `${art.slug}.png`, filters: [{ name: 'PNG image', extensions: ['png'] }] }));
    // Main built the URL from the artifact: its own entry, at the preview's size.
    expect(render).toHaveBeenCalledWith({ url: `oide-artifact://${art.id}/index.html`, width: 768, height: 900, fullPage: false, as: 'png', scale: 1 });
  });

  it('cancelled dialog: nothing rendered or written', async () => {
    const render = vi.fn();
    const h = await harness({ exportArtifactPage: render, pickSavePath: async () => null, pickFolder: async () => null });
    const art = await design(h);
    expect(await h.call('artifacts.export', { id: art.id, format: 'pdf' })).toEqual({ status: 'cancelled' });
    expect(await h.call('artifacts.export', { id: art.id, format: 'files' })).toEqual({ status: 'cancelled' });
    expect(render).not.toHaveBeenCalled();
  });

  it('PDF of the full page, another page of the design, and its telemetry format', async () => {
    const dir = out();
    const render = vi.fn(async (_req: ExportRenderRequest) => ({ ok: true as const, data: PDF }));
    const h = await harness({ exportArtifactPage: render, pickSavePath: async () => join(dir, 'pricing') });
    const art = await design(h);
    await h.call('artifacts.writeFiles', { id: art.id, files: [{ path: 'pages/about.html', encoding: 'utf8', data: '<h1>About</h1>' }] });
    // The dialog's name without an extension gets one.
    expect(await h.call('artifacts.export', { id: art.id, format: 'pdf', fullPage: true, page: 'pages/about.html' })).toEqual({ status: 'saved', name: 'pricing.pdf', path: join(dir, 'pricing.pdf') });
    expect(readFileSync(join(dir, 'pricing.pdf'))).toEqual(PDF);
    expect(render).toHaveBeenCalledWith({ url: `oide-artifact://${art.id}/pages/about.html`, width: 1280, height: 800, fullPage: true, as: 'pdf', scale: 1 });
    // A page that is not a file of the design, or not a page, is refused before anything renders.
    render.mockClear();
    expect(await h.fails('artifacts.export', { id: art.id, format: 'pdf', page: 'pages/none.html' })).toBe('invalid_input');
    expect(await h.fails('artifacts.export', { id: art.id, format: 'pdf', page: 'site.css' })).toBe('invalid_input');
    expect(render).not.toHaveBeenCalled();
  });

  it('Copy as image puts the PNG on the clipboard; a failed render writes nothing', async () => {
    const copyImage = vi.fn(async () => undefined);
    const dir = out();
    let fail = false;
    const render = vi.fn(async () => (fail ? { ok: false as const, reason: 'timeout' as const, message: 'The page did not load and settle within 30 seconds.' } : { ok: true as const, data: PNG }));
    const h = await harness({ exportArtifactPage: render, copyImage, pickSavePath: async () => join(dir, 'a.png') });
    const art = await design(h);
    expect(await h.call('artifacts.export', { id: art.id, format: 'clipboard' })).toEqual({ status: 'copied' });
    expect(copyImage).toHaveBeenCalledWith(PNG);
    fail = true;
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png' })).toBe('timeout');
    expect(existsSync(join(dir, 'a.png'))).toBe(false);
  });

  it('without the desktop renderer (web mode) an image export is unavailable', async () => {
    const h = await harness();
    const art = await design(h);
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png' })).toBe('unavailable');
    expect(await h.fails('artifacts.export', { id: art.id, format: 'clipboard' })).toBe('unavailable');
  });

  it('web mode with a renderer: PNG and PDF come back as downloads, nothing is written on the server', async () => {
    const render = vi.fn(async (req: ExportRenderRequest) => ({ ok: true as const, data: req.as === 'pdf' ? PDF : PNG }));
    const h = await harness({ exportArtifactPage: render });
    const art = await design(h);
    expect(await h.call('artifacts.export', { id: art.id, format: 'png', width: 640, height: 480 })).toEqual({ status: 'download', name: `${art.slug}.png`, mime: 'image/png', data: PNG.toString('base64') });
    expect(render).toHaveBeenLastCalledWith({ url: `oide-artifact://${art.id}/index.html`, width: 640, height: 480, fullPage: false, as: 'png', scale: 1 });
    expect(await h.call('artifacts.export', { id: art.id, format: 'pdf', fullPage: true })).toEqual({ status: 'download', name: `${art.slug}.pdf`, mime: 'application/pdf', data: PDF.toString('base64') });
    // No clipboard on a server.
    expect(await h.fails('artifacts.export', { id: art.id, format: 'clipboard' })).toBe('unavailable');
    // A render too large to hand to the browser is refused, not truncated.
    render.mockResolvedValueOnce({ ok: true as const, data: Buffer.alloc(ARTIFACT_EXPORT_LIMITS.downloadBytes + 1) });
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png', fullPage: true })).toBe('export_failed');
  });

  it('Save files writes every file of the current version into a new folder and never overwrites', async () => {
    const parent = out();
    const h = await harness({ pickFolder: async () => parent });
    const art = await design(h);

    // A folder of that name is already there, with a file the export must not touch.
    mkdirSync(join(parent, art.slug));
    writeFileSync(join(parent, art.slug, 'index.html'), 'mine');

    expect(await h.call('artifacts.export', { id: art.id, format: 'files' })).toEqual({ status: 'saved', name: `${art.slug} (2)`, path: join(parent, `${art.slug} (2)`), files: 3 });
    expect(readFileSync(join(parent, art.slug, 'index.html'), 'utf8')).toBe('mine');
    expect(readdirSync(join(parent, art.slug))).toEqual(['index.html']);
    const dest = join(parent, `${art.slug} (2)`);
    expect(readFileSync(join(dest, 'index.html'), 'utf8')).toBe('<!doctype html><h1>Pricing</h1>');
    expect(readFileSync(join(dest, 'site.css'), 'utf8')).toBe('h1 { color: red }');
    expect(readFileSync(join(dest, 'img', 'logo.png'))).toEqual(PNG);

    // Again: the next free name, both earlier folders as they were.
    expect(await h.call('artifacts.export', { id: art.id, format: 'files' })).toMatchObject({ status: 'saved', name: `${art.slug} (3)`, files: 3 });
    expect(readdirSync(parent).sort()).toEqual([art.slug, `${art.slug} (2)`, `${art.slug} (3)`].sort());
  });

  it('PNG at 2× of the page Preview shows: the scale goes to the render, a PDF ignores it, a variation names the file', async () => {
    const dir = out();
    const render = vi.fn(async (req: ExportRenderRequest) => ({ ok: true as const, data: req.as === 'pdf' ? PDF : PNG }));
    const pickSavePath = vi.fn(async (o: { defaultName: string }) => join(dir, o.defaultName));
    const h = await harness({ exportArtifactPage: render, pickSavePath });
    const art = await design(h);
    await h.call('artifacts.writeFiles', { id: art.id, files: [{ path: 'variants/b/index.html', encoding: 'utf8', data: '<h1>B</h1>' }] });
    expect(await h.call('artifacts.export', { id: art.id, format: 'png', width: 800, height: 600, scale: 2, page: 'variants/b/index.html' })).toEqual({ status: 'saved', name: `${art.slug}-b.png`, path: join(dir, `${art.slug}-b.png`) });
    expect(render).toHaveBeenLastCalledWith({ url: `oide-artifact://${art.id}/variants/b/index.html`, width: 800, height: 600, fullPage: false, as: 'png', scale: 2 });
    await h.call('artifacts.export', { id: art.id, format: 'pdf', scale: 2, page: 'variants/b/index.html' });
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ as: 'pdf', scale: 1 }));
    // Only 1× and 2×.
    expect(await h.fails('artifacts.export', { id: art.id, format: 'png', scale: 3 } as never)).toBe('invalid_input');
  });

  it('Show in folder opens only what an export of this session wrote', async () => {
    const dir = out();
    const chosen = join(dir, 'shot.png');
    const revealPath = vi.fn();
    const h = await harness({ exportArtifactPage: async () => ({ ok: true as const, data: PNG }), pickSavePath: async () => chosen, revealPath });
    const art = await design(h);
    expect(await h.fails('artifacts.revealExport', { path: chosen })).toBe('forbidden_path');
    const saved = await h.call('artifacts.export', { id: art.id, format: 'png' });
    expect(saved).toMatchObject({ status: 'saved', path: chosen });
    expect(await h.call('artifacts.revealExport', { path: chosen })).toEqual({ ok: true });
    expect(revealPath).toHaveBeenCalledWith(chosen);
    // Anything else (next to it, relative, the folder it is in) is refused.
    expect(await h.fails('artifacts.revealExport', { path: join(dir, 'other.png') })).toBe('forbidden_path');
    expect(await h.fails('artifacts.revealExport', { path: 'shot.png' })).toBe('forbidden_path');
    expect(await h.fails('artifacts.revealExport', { path: dir })).toBe('forbidden_path');
    expect(revealPath).toHaveBeenCalledTimes(1);
  });

  it('Show in folder is unavailable without a file manager (web mode)', async () => {
    const h = await harness();
    expect(await h.fails('artifacts.revealExport', { path: join(out(), 'x.png') })).toBe('unavailable');
  });
});
