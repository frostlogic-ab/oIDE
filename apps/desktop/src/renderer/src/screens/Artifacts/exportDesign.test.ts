// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designExportItems, downloadExport, exportDoneMessage, exportPageOf, exportProgressMessage, unsavedExportNote } from './exportDesign';

afterEach(() => vi.restoreAllMocks());

describe('designExportItems', () => {
  const size = { width: 1024, height: 700 };
  it('offers every export on the desktop', () => {
    expect(designExportItems({ size, busy: false, run: () => {} }).map((i) => i.id)).toEqual(['export-png', 'export-png-2x', 'export-png-full', 'export-pdf', 'export-copy', 'export-files']);
  });
  it('exports the page Preview shows, named in the labels; Save files is always every file', () => {
    const run = vi.fn();
    const items = designExportItems({ size, busy: false, page: { path: 'variants/b/index.html', label: 'b' }, run });
    expect(items.map((i) => i.label)).toEqual(['Export b PNG', 'Export b PNG at 2×', 'Export b full page PNG', 'Export b PDF', 'Copy as image', 'Save files to a folder…']);
    for (const i of items) i.onSelect?.();
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      { format: 'png', width: 1024, height: 700, page: 'variants/b/index.html' },
      { format: 'png', width: 1024, height: 700, scale: 2, page: 'variants/b/index.html' },
      { format: 'png', width: 1024, height: 700, fullPage: true, page: 'variants/b/index.html' },
      { format: 'pdf', width: 1024, height: 700, fullPage: true, page: 'variants/b/index.html' },
      { format: 'clipboard', width: 1024, height: 700, page: 'variants/b/index.html' },
      { format: 'files' },
    ]);
  });
  it('says on each item that unsaved edits are left out, and why items are off while one runs', () => {
    const note = unsavedExportNote(7, true)!;
    expect(note).toBe('Exports v7, without your unsaved changes');
    expect(unsavedExportNote(7, false)).toBeUndefined();
    const items = designExportItems({ size, busy: false, unsaved: note, run: () => {} });
    expect(items.every((i) => i.title?.endsWith(note))).toBe(true);
    const busy = designExportItems({ size, busy: true, unsaved: note, run: () => {} });
    expect(busy.every((i) => i.disabled && i.title === 'An export is running.')).toBe(true);
  });
  it('names the previewed page: a variation by its name, another page by its file name', () => {
    expect(exportPageOf(null, 'index.html')).toBeUndefined();
    expect(exportPageOf('index.html', 'index.html')).toBeUndefined();
    expect(exportPageOf('variants/bold/index.html', 'index.html', { name: 'bold' })).toEqual({ path: 'variants/bold/index.html', label: 'bold' });
    expect(exportPageOf('pages/about.html', 'index.html')).toEqual({ path: 'pages/about.html', label: 'about' });
    expect(exportPageOf('variants/b/App.tsx.html', 'App.tsx')).toEqual({ path: 'variants/b/App.tsx.html', label: 'App' });
  });
  it('says what is exporting', () => {
    const page = { path: 'variants/b/index.html', label: 'b' };
    expect(exportProgressMessage('Docs site', { format: 'png', scale: 2 }, page)).toBe('Exporting Docs site (b) as PNG at 2×…');
    expect(exportProgressMessage('Docs site', { format: 'png', fullPage: true })).toBe('Exporting Docs site as a full page PNG…');
    expect(exportProgressMessage('Docs site', { format: 'pdf' })).toBe('Exporting Docs site as PDF…');
    expect(exportProgressMessage('Docs site', { format: 'clipboard' })).toBe('Copying Docs site as an image…');
    expect(exportProgressMessage('Docs site', { format: 'files' })).toBe('Saving the files of Docs site…');
  });
  it('offers only the downloads in web mode, at the Preview size', () => {
    const run = vi.fn();
    const items = designExportItems({ size, busy: false, web: true, run });
    expect(items.map((i) => i.label)).toEqual(['Download PNG', 'Download PNG at 2×', 'Download full page PNG', 'Download PDF']);
    for (const i of items) i.onSelect?.();
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      { format: 'png', width: 1024, height: 700 },
      { format: 'png', width: 1024, height: 700, scale: 2 },
      { format: 'png', width: 1024, height: 700, fullPage: true },
      { format: 'pdf', width: 1024, height: 700, fullPage: true },
    ]);
  });
});

describe('downloads', () => {
  it('says what was downloaded', () => {
    expect(exportDoneMessage('Docs site', { status: 'download', name: 'docs-site.png', mime: 'image/png', data: '' })).toBe('Downloaded docs-site.png');
  });

  it('hands the bytes to the browser as a named download and removes the link', async () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((b: Blob) => {
      created.push(b);
      return 'blob:oide/1';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    let clicked: { href: string; download: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked = { href: this.href, download: this.download };
    });
    downloadExport({ status: 'download', name: 'docs-site.pdf', mime: 'application/pdf', data: btoa('%PDF-1.7') });
    expect(clicked).toEqual({ href: 'blob:oide/1', download: 'docs-site.pdf' });
    expect(created[0]!.type).toBe('application/pdf');
    expect(new TextDecoder().decode(await created[0]!.arrayBuffer())).toBe('%PDF-1.7');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
