import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import type { WebBrowseResult } from '@oide/protocol';
import { IpcError } from '../main/ipc/router.js';

/**
 * `web.browse` (ADR 0025): the folder listing behind the browser's folder and file picker, the web
 * stand-in for the native open dialog. Only inside the browse root (`OIDE_WEB_BROWSE_ROOT`, default
 * the whole file system, as the native dialog would allow); symlinks are resolved before the check.
 */

/** Entries listed per folder; more set `truncated`. */
export const MAX_ENTRIES = 2000;

/** True when `p` is `root` or inside it (both absolute). */
export function isInside(root: string, p: string): boolean {
  const r = resolve(root);
  if (r === parse(r).root) return resolve(p).startsWith(r);
  const rel = relative(r, resolve(p));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export async function browse(root: string, path: string | undefined, fallback: string): Promise<WebBrowseResult> {
  const realRoot = await realpath(root).catch(() => resolve(root));
  const wanted = path && path.trim() ? path.trim() : fallback;
  if (!isAbsolute(wanted) || wanted.includes('\0') || /^[\\/]{2}/.test(wanted)) throw new IpcError('Enter an absolute path on the server', 'invalid_input');
  let dir = await realpath(resolve(wanted)).catch(() => null);
  if (!dir) throw new IpcError('That folder does not exist', 'not_found');
  // A link (or Windows mapped drive) that leads to a network share.
  if (/^[\\/]{2}/.test(dir)) throw new IpcError('Network shares cannot be browsed', 'invalid_input');
  // A file: list its folder instead (typing a file's path into the picker).
  const st = await stat(dir).catch(() => undefined);
  if (st && !st.isDirectory()) dir = dirname(dir);
  if (!isInside(realRoot, dir)) throw new IpcError('That folder is outside the folders this server may open', 'forbidden_path');
  let names: Array<{ name: string; dir: boolean }>;
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    names = await Promise.all(
      entries.map(async (e) => {
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) isDir = (await stat(join(dir!, e.name)).catch(() => undefined))?.isDirectory() ?? false;
        return { name: e.name, dir: isDir };
      }),
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new IpcError(code === 'EACCES' || code === 'EPERM' ? 'No permission to read that folder' : 'That folder could not be read', code === 'EACCES' || code === 'EPERM' ? 'forbidden' : 'internal');
  }
  names.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  const up = dirname(dir);
  const parent = up !== dir && isInside(realRoot, up) ? up : null;
  return { path: dir, parent, root: realRoot, entries: names.slice(0, MAX_ENTRIES), truncated: names.length > MAX_ENTRIES };
}
