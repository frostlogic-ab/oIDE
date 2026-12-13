import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { parseVideoTakeUrl } from '@oide/protocol';

/**
 * The `oide-video:` scheme (ADR 0052, wiki video-export.md › Playing a take): `oide-video://<agentId>/take-<n>.mp4`
 * streams the MP4 of a saved take to the app window, with HTTP Range requests so the `<video>` element can seek.
 *
 * - The URL only names an agent and a take number (`parseVideoTakeUrl`, the exact shape `videoTakeUrl` builds);
 *   `lookup` maps them to the take recorded on that agent (`ArtifactVideoExportService.takeFile`). Nothing from
 *   the URL is ever joined to a path.
 * - `GET` only; one `Range: bytes=a-b` (or `a-`, or `-suffix`) answers 206; an unsatisfiable or malformed one 416.
 * - The file is streamed from disk (`createReadStream` of just the range), never read whole: takes reach 500 MB.
 * - `access-control-allow-origin` only for the app's own origin (`allowOrigin`), never for an opaque one (`null`:
 *   sandboxed artifact and extension iframes, whose CSPs do not allow `oide-video:` anyway).
 *
 * Pure module (no Electron imports): `electron-platform.ts` registers the scheme and calls `serveVideoTake` from
 * `protocol.handle`; unit tests call it with a plain `Request`.
 */

export type VideoTakeLookup = (agentId: string, n: number) => Promise<string | undefined>;

export interface VideoTakeServeOptions {
  /** The app window's own origin(s): only these get `access-control-allow-origin`. */
  allowOrigin: (origin: string) => boolean;
}

/** A byte range of a file of `size` bytes, both ends included. */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * The `Range` header of a request for a file of `size` bytes: undefined without one (the whole file), `'invalid'`
 * when it is malformed, names more than one range, or cannot be satisfied (416), else the range clamped to the file.
 */
export function parseRange(
  header: string | null | undefined,
  size: number,
): ByteRange | 'invalid' | undefined {
  if (header == null) return undefined;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isSafeInteger(suffix) || suffix === 0 || size === 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const last = m[2] === '' ? size - 1 : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(last) || start >= size || last < start)
    return 'invalid';
  return { start, end: Math.min(last, size - 1) };
}

const notFound = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
  });

/** Answer one `oide-video:` request. */
export async function serveVideoTake(
  req: Request,
  lookup: VideoTakeLookup,
  opts: VideoTakeServeOptions,
): Promise<Response> {
  if (req.method !== 'GET')
    return new Response('Method not allowed', {
      status: 405,
      headers: { allow: 'GET', 'cache-control': 'no-store' },
    });
  const take = parseVideoTakeUrl(req.url);
  if (!take) return notFound();
  const file = await lookup(take.agentId, take.n).catch(() => undefined);
  if (!file) return notFound();
  let size: number;
  try {
    const st = await stat(file);
    if (!st.isFile()) return notFound();
    size = st.size;
  } catch {
    return notFound();
  }

  const headers: Record<string, string> = {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    vary: 'Origin',
  };
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null' && opts.allowOrigin(origin))
    headers['access-control-allow-origin'] = origin;

  const range = parseRange(req.headers.get('range'), size);
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'content-range': `bytes */${size}`, 'content-length': '0' },
    });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const length = size === 0 ? 0 : end - start + 1;
  const body =
    length === 0
      ? null
      : (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      'content-length': String(length),
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}
