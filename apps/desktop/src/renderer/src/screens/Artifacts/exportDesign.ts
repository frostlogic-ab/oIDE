/**
 * A design's More actions › Export (artifacts.md › Export): PNG at the Preview's size or of the full
 * page, PDF, Copy as image, Save files to a folder…. Main renders the design in its hidden window and
 * shows the native save or folder dialog itself (`artifacts.export`); the renderer gives only the size.
 * Web mode (when the server has a headless Chromium): PNG, full page PNG and PDF only, which come back
 * as the file's bytes and are downloaded by the browser (`downloadExport`).
 * The page is the one Preview shows (a variation, a Canvas frame opened in Preview); PNG also at 2×.
 * Main renders the saved version: with unsaved edits the Viewer says so before it exports
 * (`unsavedExportNote`) and offers Save and export.
 */
import { ARTIFACT_EXPORT_LIMITS, type CommandInput, type CommandOutput } from '@oide/protocol';
import type { MenuItem } from '@oide/ui';
import type { FrameFit } from './model';

export type ExportRequest = Omit<CommandInput<'artifacts.export'>, 'id'>;

/** The page size the Preview shows now, in CSS pixels: the Size's width (or Fit's), the frame's height; 1280 x 800 before it has laid out. */
export function previewExportSize(width: number | undefined, fit: FrameFit | null): { width: number; height: number } {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));
  const w = width ?? fit?.w;
  return {
    width: clamp(w && w > 0 ? w : ARTIFACT_EXPORT_LIMITS.defaultWidth, ARTIFACT_EXPORT_LIMITS.minWidth, ARTIFACT_EXPORT_LIMITS.maxWidth),
    height: clamp(fit?.h && fit.h > 0 ? fit.h : ARTIFACT_EXPORT_LIMITS.defaultHeight, ARTIFACT_EXPORT_LIMITS.minHeight, ARTIFACT_EXPORT_LIMITS.maxHeight),
  };
}

/** The page Preview shows when it is not the entry: its path (sent as `page`) and its name in the menu. */
export interface ExportPage {
  path: string;
  /** A variation's name, or the page's file name without its extension. */
  label: string;
}

/** The previewed page to export: the variation's name, or the file's; undefined for the entry. */
export function exportPageOf(previewPage: string | null, entry: string, variant?: { name: string }): ExportPage | undefined {
  if (!previewPage || previewPage === entry) return undefined;
  const label = variant?.name ?? previewPage.split('/').pop()!.replace(/(\.(jsx|tsx))?\.[^.]+$/i, '');
  return { path: previewPage, label: label || previewPage };
}

/**
 * The menu items, in the order they show; `busy` while one export runs (one at a time). `web`: only the
 * ones the browser can download (no clipboard or folder dialog of this computer from a server). `page`:
 * Preview shows another page than the entry (a variation, a Canvas frame): the images and PDF are of it,
 * and their labels say so. `unsaved`: why the export leaves out the edits on screen (on each item).
 */
export function designExportItems(o: { size: { width: number; height: number }; busy: boolean; web?: boolean; page?: ExportPage; unsaved?: string; run: (req: ExportRequest) => void }): MenuItem[] {
  const { width, height } = o.size;
  const why = o.busy ? 'An export is running.' : undefined;
  const of = o.page ? ` ${o.page.label}` : '';
  const page = o.page ? { page: o.page.path } : {};
  const verb = o.web ? 'Download' : 'Export';
  const title = (what: string) => why ?? [what, o.unsaved].filter(Boolean).join('. ');
  const item = (id: string, label: string, icon: MenuItem['icon'], what: string, req: ExportRequest, hint?: string): MenuItem => ({
    id,
    label,
    icon,
    ...(hint ? { hint } : {}),
    title: title(what),
    disabled: o.busy,
    onSelect: () => o.run(req),
  });
  const pageName = o.page ? `${o.page.label} at` : 'The page at';
  const items: MenuItem[] = [
    item('export-png', `${verb}${of} PNG`, 'image', `${pageName} the size the Preview shows it`, { format: 'png', width, height, ...page }, `${width} × ${height}`),
    item('export-png-2x', `${verb}${of} PNG at 2×`, 'image', `${pageName} the size the Preview shows it, at twice the pixels (sharp on high-density screens)`, { format: 'png', width, height, scale: 2, ...page }, `${width * 2} × ${height * 2}`),
    item('export-png-full', `${verb}${of} full page PNG`, 'image', `${o.page ? o.page.label : 'The whole page'}, top to bottom`, { format: 'png', width, height, fullPage: true, ...page }),
    item('export-pdf', `${verb}${of} PDF`, 'file', `${o.page ? o.page.label : 'The whole page'} as one PDF page`, { format: 'pdf', width, height, fullPage: true, ...page }),
  ];
  if (o.web) return items;
  return [
    ...items,
    item('export-copy', 'Copy as image', 'copy', `A PNG of ${o.page ? o.page.label : 'the page'} at the size the Preview shows it`, { format: 'clipboard', width, height, ...page }),
    item('export-files', 'Save files to a folder…', 'folder', 'Every file of this version, into a new folder', { format: 'files' }),
  ];
}

/** What the "Exporting…" toast says while an export runs (the save dialog comes first on the desktop). */
export function exportProgressMessage(title: string, req: ExportRequest, page?: ExportPage): string {
  const what = `${title}${page ? ` (${page.label})` : ''}`;
  const x2 = req.scale === 2 ? ' at 2×' : '';
  if (req.format === 'files') return `Saving the files of ${title}…`;
  if (req.format === 'clipboard') return `Copying ${what} as an image${x2}…`;
  return `Exporting ${what} as ${req.format === 'pdf' ? 'PDF' : req.fullPage ? 'a full page PNG' : 'PNG'}${x2}…`;
}

/** What the toast says when an export is done (nothing when the dialog was cancelled). */
export function exportDoneMessage(title: string, out: CommandOutput<'artifacts.export'>): string | null {
  if (out.status === 'cancelled') return null;
  if (out.status === 'copied') return `Copied ${title} as an image`;
  if (out.status === 'download') return `Downloaded ${out.name}`;
  if (out.files !== undefined) return `Saved ${out.files} ${out.files === 1 ? 'file' : 'files'} of ${title} to ${out.name}`;
  return `Saved ${out.name}`;
}

/**
 * Unsaved edits are not exported: main renders the saved version. The sentence that says so (in the
 * menu and the confirmation), or undefined when nothing is unsaved.
 */
export function unsavedExportNote(version: number, unsaved: boolean): string | undefined {
  return unsaved ? `Exports v${version}, without your unsaved changes` : undefined;
}

/** Web mode: hand a rendered export to the browser as a download (a Blob URL on a temporary `<a download>`). */
export function downloadExport(out: Extract<CommandOutput<'artifacts.export'>, { status: 'download' }>, doc: Document = document): void {
  const bin = atob(out.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: out.mime }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = out.name;
  a.rel = 'noopener';
  a.style.display = 'none';
  doc.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // After the click has handed the file to the browser's download.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
