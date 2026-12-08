// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designExportItems, downloadExport, exportDoneMessage } from './exportDesign';

afterEach(() => vi.restoreAllMocks());

describe('designExportItems', () => {
  const size = { width: 1024, height: 700 };
  it('offers every export on the desktop', () => {
    expect(designExportItems({ size, busy: false, run: () => {} }).map((i) => i.id)).toEqual(['export-png', 'export-png-full', 'export-pdf', 'export-copy', 'export-files']);
  });
  it('offers only the downloads in web mode, at the Preview size', () => {
    const run = vi.fn();
    const items = designExportItems({ size, busy: false, web: true, run });
    expect(items.map((i) => i.label)).toEqual(['Download PNG', 'Download full page PNG', 'Download PDF']);
    for (const i of items) i.onSelect?.();
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      { format: 'png', width: 1024, height: 700 },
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
