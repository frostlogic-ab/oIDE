/**
 * `agents.readImage`: the image file an agent read with Read / read_file, for the thumbnail under that
 * line in Focus. The path comes from the agent's own stored tool call, never from the window, and is
 * sent only when its real path (symlinks resolved) sits inside the agent's working folder, the file is
 * PNG/JPEG/GIF/WebP by its first bytes and at most READ_IMAGE_MAX_BYTES.
 */
import { open } from 'node:fs/promises';
import { READ_IMAGE_MAX_BYTES, type ReadImage } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { assertInside } from '../security/paths.js';
import { sniffImage } from './attachments.js';

/** Claude Code's Read and Antigravity's read_file (ADR 0030): the tools whose image Focus shows. */
export const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'read_file']);

/** The file path of a Read / read_file input ({file_path} or agy's {Path}/{path}), or undefined. */
export function readToolPath(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  for (const k of ['file_path', 'path', 'Path']) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

/** Width and height from a PNG's IHDR or a GIF's logical screen; undefined for the others. */
function dimensions(buf: Buffer): { width?: number; height?: number } {
  if (buf.length >= 24 && buf.subarray(12, 16).toString('latin1') === 'IHDR') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 10 && buf.subarray(0, 3).toString('latin1') === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  return {};
}

const gone = () => new IpcError('This image is no longer available.', 'not_found');

/**
 * Read `filePath` (absolute, or relative to `folder`) as an image of the agent working in `folder`.
 * Throws `not_found` when the file is gone, `forbidden_path` outside the folder, `invalid_input`
 * for a file that is not an image or is too large.
 */
export async function readAgentImage(folder: string, filePath: string): Promise<ReadImage> {
  let real: string;
  try {
    // Symlinks resolved, UNC paths never touched (SEC-39); the folder itself is no image.
    real = assertInside(folder, filePath);
  } catch {
    throw new IpcError('This image is outside the agent’s working folder.', 'forbidden_path');
  }
  let fh;
  try {
    fh = await open(real, 'r');
  } catch {
    throw gone();
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new IpcError('This is not an image file.', 'invalid_input');
    if (st.size > READ_IMAGE_MAX_BYTES) throw new IpcError('This image is larger than 10 MB.', 'invalid_input');
    const buf = await fh.readFile();
    if (buf.length > READ_IMAGE_MAX_BYTES) throw new IpcError('This image is larger than 10 MB.', 'invalid_input');
    const mediaType = sniffImage(buf);
    if (!mediaType) throw new IpcError('This is not a PNG, JPEG, GIF or WebP image.', 'invalid_input');
    return { mediaType, dataBase64: buf.toString('base64'), ...dimensions(buf) };
  } finally {
    await fh.close();
  }
}
