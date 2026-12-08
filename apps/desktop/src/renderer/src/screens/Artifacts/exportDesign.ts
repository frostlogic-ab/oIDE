/**
 * A design's More actions › Export (artifacts.md › Export): PNG at the Preview's size or of the full
 * page, PDF, Copy as image, Save files to a folder…. Main renders the design in its hidden window and
 * shows the native save or folder dialog itself (`artifacts.export`); the renderer gives only the size.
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

/** The menu items, in the order they show; `busy` while one export runs (one at a time). */
export function designExportItems(o: { size: { width: number; height: number }; busy: boolean; run: (req: ExportRequest) => void }): MenuItem[] {
  const { width, height } = o.size;
  const why = o.busy ? 'An export is running.' : undefined;
  return [
    { id: 'export-png', label: 'Export PNG', icon: 'image', hint: `${width} × ${height}`, title: why ?? 'The page at the size the Preview shows it', disabled: o.busy, onSelect: () => o.run({ format: 'png', width, height }) },
    { id: 'export-png-full', label: 'Export PNG, full page', icon: 'image', hint: `${width} wide`, title: why ?? 'The whole page, top to bottom', disabled: o.busy, onSelect: () => o.run({ format: 'png', width, height, fullPage: true }) },
    { id: 'export-pdf', label: 'Export PDF', icon: 'file', title: why ?? 'The whole page as one PDF page', disabled: o.busy, onSelect: () => o.run({ format: 'pdf', width, height, fullPage: true }) },
    { id: 'export-copy', label: 'Copy as image', icon: 'copy', title: why ?? 'A PNG of the page at the size the Preview shows it', disabled: o.busy, onSelect: () => o.run({ format: 'clipboard', width, height }) },
    { id: 'export-files', label: 'Save files to a folder…', icon: 'folder', title: why ?? 'Every file of this version, into a new folder', disabled: o.busy, onSelect: () => o.run({ format: 'files' }) },
  ];
}

/** What the toast says when an export is done (nothing when the dialog was cancelled). */
export function exportDoneMessage(title: string, out: CommandOutput<'artifacts.export'>): string | null {
  if (out.status === 'cancelled') return null;
  if (out.status === 'copied') return `Copied ${title} as an image`;
  if (out.files !== undefined) return `Saved ${out.files} ${out.files === 1 ? 'file' : 'files'} of ${title} to ${out.name}`;
  return `Saved ${out.name}`;
}
