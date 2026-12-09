import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ARTIFACT_EXPORT_LIMITS, DESIGN_VARIANTS_DIR, isSafeArtifactPath, type ArtifactExportScale, type ArtifactFile, type ArtifactFileContent, type ArtifactMeta, type CommandInput, type CommandOutput } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { designPageUrl } from './artifact-capture.js';

/**
 * A design's More actions › Export (artifacts.export, artifacts.md › Export). Main does everything:
 * it builds the page URL from the artifact (never from the renderer), renders it in the hidden window
 * the thumbnails use (`Platform.exportArtifactPage`, page-capture-window.ts), and writes only where the
 * user said in a native dialog main shows itself. The renderer never gives a path (the command's input
 * is strict).
 *
 * - `png` / `pdf`: the native save dialog (it asks before replacing a file), then the render, then the file.
 *   `saved` gives the file's full path back for the done toast's Show in folder (`artifacts.revealExport`
 *   accepts only paths an export wrote: `onWritten`).
 * - `clipboard`: the PNG on the system clipboard.
 * - `scale` 2 (PNG and clipboard): twice the pixels on each side, the same CSS layout.
 * - `files`: the native folder dialog; every file of the current version goes into a new folder there,
 *   named after the design (`<slug>`, then `<slug> (2)`, ...): an existing folder or file is never
 *   written into or over, and each file is created exclusively.
 * - Web mode (`download`, ADR 0025 amendment 2026-12-08): no save dialog on a server, so `png` and `pdf`
 *   come back as the file's bytes for the browser to download; nothing is written on the server.
 */

export interface ExportRenderRequest {
  /** `oide-artifact://<id>/<page>`, built here. */
  url: string;
  /** Page size in CSS pixels. */
  width: number;
  height: number;
  /** Grow to the page's height (at most ARTIFACT_EXPORT_LIMITS.fullPageHeight). */
  fullPage: boolean;
  as: 'png' | 'pdf';
  /** Pixels per CSS pixel of a PNG (1 or 2); always 1 for a PDF. */
  scale: ArtifactExportScale;
}
export type ExportRenderOutcome = { ok: true; data: Buffer } | { ok: false; reason: 'refused' | 'timeout' | 'error'; message: string };
/** Renders a page of a design in a hidden window and returns a PNG or PDF of it (electron-platform.ts). */
export type ExportRenderFn = (req: ExportRenderRequest, signal?: AbortSignal) => Promise<ExportRenderOutcome>;

export interface ArtifactExportDeps {
  /** Files of the design's current version. */
  files(id: string): Promise<ArtifactFile[]>;
  /** One file of the current version (text or base64). */
  readFile(id: string, path: string): Promise<ArtifactFileContent>;
  /** The preview URL of the design's entry (`previewUrlOf`). */
  previewUrl(meta: ArtifactMeta): string;
  render?: ExportRenderFn;
  pickSavePath?(o: { title: string; defaultName: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  pickFolder(title?: string): Promise<string | null>;
  copyImage?(png: Buffer): Promise<void>;
  /** Without a save dialog (web mode): hand `png` and `pdf` back as a download instead of `unavailable`. */
  download?: boolean;
  /** A file or folder the export wrote (its full path): Show in folder may open it (`artifacts.revealExport`). */
  onWritten?(path: string): void;
}

export type ExportInput = CommandInput<'artifacts.export'>;
export type ExportResult = CommandOutput<'artifacts.export'>;

/** How many `<slug> (n)` names are tried before giving up. */
const MAX_SUFFIX = 999;

export async function exportDesign(deps: ArtifactExportDeps, meta: ArtifactMeta, input: ExportInput): Promise<ExportResult> {
  if (meta.kind !== 'design') throw new IpcError('Only designs can be exported.', 'invalid_input');
  if (meta.version === 0 || meta.retrieval?.status === 'retrieving') throw new IpcError(`${meta.title} has no files to export yet.`, 'invalid_input');
  if (input.format === 'files') return saveFiles(deps, meta);

  const render = deps.render;
  if (!render) throw new IpcError('Exporting a design as an image or PDF needs the desktop app.', 'unavailable');
  let url: string;
  try {
    url = await designPageUrl(deps, meta, input.page);
  } catch (err) {
    throw new IpcError((err as Error).message.replace(/capture/g, 'export'), 'invalid_input');
  }
  const as = input.format === 'pdf' ? 'pdf' : 'png';
  const req: ExportRenderRequest = {
    url,
    width: input.width ?? ARTIFACT_EXPORT_LIMITS.defaultWidth,
    height: input.height ?? ARTIFACT_EXPORT_LIMITS.defaultHeight,
    fullPage: !!input.fullPage,
    as,
    scale: as === 'png' ? (input.scale ?? 1) : 1,
  };

  if (input.format === 'clipboard') {
    if (!deps.copyImage) throw new IpcError('Copying an image needs the desktop app.', 'unavailable');
    await deps.copyImage(await rendered(render, req));
    return { status: 'copied' };
  }

  const ext = as;
  if (!deps.pickSavePath) {
    if (!deps.download) throw new IpcError('Saving an export needs the desktop app.', 'unavailable');
    const data = await rendered(render, req);
    if (data.length > ARTIFACT_EXPORT_LIMITS.downloadBytes) {
      throw new IpcError(`The ${as.toUpperCase()} is too large to download (${Math.ceil(data.length / 1024 / 1024)} MB). Export it at a smaller size.`, 'export_failed');
    }
    return { status: 'download', name: `${exportBaseName(meta, input.page)}.${ext}`, mime: as === 'pdf' ? 'application/pdf' : 'image/png', data: data.toString('base64') };
  }
  // The save path comes only from the native dialog, asked before the render so the click answers at once.
  const target = await deps.pickSavePath({
    title: as === 'pdf' ? `Export ${meta.title} as PDF` : `Export ${meta.title} as PNG`,
    defaultName: `${exportBaseName(meta, input.page)}.${ext}`,
    filters: [as === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'PNG image', extensions: ['png'] }],
  });
  if (!target) return { status: 'cancelled' };
  if (!isAbsolute(target)) throw new IpcError('Choose where to save the export in the dialog.', 'forbidden_path');
  const data = await rendered(render, req);
  const file = /\.[A-Za-z0-9]{1,8}$/.test(basename(target)) ? resolve(target) : `${resolve(target)}.${ext}`;
  await writeFile(file, data);
  deps.onWritten?.(file);
  return { status: 'saved', name: basename(file), path: file };
}

async function rendered(render: ExportRenderFn, req: ExportRenderRequest): Promise<Buffer> {
  const out = await render(req);
  if (!out.ok) throw new IpcError(out.message, out.reason === 'timeout' ? 'timeout' : 'export_failed');
  return out.data;
}

/**
 * `<slug>`, or `<slug>-<page name>` for another page than the entry: a file name the user can keep. A
 * variation's page (`variants/<name>/index.html`, its React preview) is named after the variation.
 */
export function exportBaseName(meta: Pick<ArtifactMeta, 'slug' | 'title' | 'entry'>, page?: string): string {
  const base = safeName(meta.slug || meta.title) || 'design';
  if (!page || page === meta.entry) return base;
  const variant = new RegExp(`^${DESIGN_VARIANTS_DIR}/([^/]+)/`).exec(page)?.[1];
  const pageName = safeName(variant ?? page.split('/').pop()!.replace(/(\.(jsx|tsx))?\.[^.]+$/i, ''));
  return pageName ? `${base}-${pageName}` : base;
}

function safeName(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '-').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, 80);
}

/** Save files to a folder…: every file of the current version into a new folder inside the one picked. */
async function saveFiles(deps: ArtifactExportDeps, meta: ArtifactMeta): Promise<ExportResult> {
  const picked = await deps.pickFolder(`Save the files of ${meta.title} to a folder`);
  if (!picked) return { status: 'cancelled' };
  if (!isAbsolute(picked)) throw new IpcError('Choose the folder in the dialog.', 'forbidden_path');
  const files = await deps.files(meta.id);
  const dir = await newFolder(resolve(picked), exportBaseName(meta));
  let written = 0;
  for (const f of files) {
    if (!isSafeArtifactPath(f.path)) continue;
    const dest = resolve(dir, ...f.path.split('/'));
    const rel = relative(dir, dest);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const content = await deps.readFile(meta.id, f.path);
    await mkdir(dirname(dest), { recursive: true });
    // `wx`: never over a file that is there (the folder is new, so nothing should be).
    await writeFile(dest, content.encoding === 'base64' ? Buffer.from(content.data, 'base64') : content.data, { flag: 'wx' });
    written++;
  }
  deps.onWritten?.(dir);
  return { status: 'saved', name: basename(dir), path: dir, files: written };
}

/** Create `<parent>/<name>`, or `<name> (2)`, `(3)`, ... when that name is taken: never an existing folder. */
export async function newFolder(parent: string, name: string): Promise<string> {
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const dir = join(parent, n === 1 ? name : `${name} (${n})`);
    try {
      await mkdir(dir); // not recursive: fails with EEXIST when the name is taken, so it is claimed atomically
      return dir;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new IpcError(`${parent}${sep}${name} and ${MAX_SUFFIX} numbered names next to it already exist.`, 'conflict');
}
