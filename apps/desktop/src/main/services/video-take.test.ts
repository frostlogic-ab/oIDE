import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseVideoTakeUrl, videoTakeUrl, type AgentSummary, type VideoExportState } from '@oide/protocol';
import { ArtifactVideoExportService, type VideoExportDeps } from './artifact-video-export.js';
import { parseRange, serveVideoTake, type VideoTakeLookup } from './video-take.js';

// The file is streamed, never read whole: any readFile while serving fails the test.
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...orig,
    readFile: (...args: Parameters<typeof orig.readFile>) => {
      reads.count++;
      return orig.readFile(...args);
    },
  };
});

/** An MP4's first box: `ftyp` at offset 4, then 100 more bytes 0..99. */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.from(Array.from({ length: 100 }, (_, i) => i)),
]);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oide-video-take-'));
  reads.count = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A take folder `take-<n>` under `root/<agent>` holding `video.mp4` with `bytes`. */
function takeFolder(agent: string, n: number, bytes: Buffer = MP4): string {
  const dir = join(root, agent, `take-${n}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'video.mp4'), bytes);
  return dir;
}

function videoAgent(
  id: string,
  takes: Array<{ n: number; path: string }>,
  extra: Partial<AgentSummary> = {},
): AgentSummary {
  const state: VideoExportState = {
    artifactId: 'art-1',
    artifactTitle: 'Docs site',
    options: { goal: 'A rundown', durationSec: 30, aspect: '16:9', voice: null },
    takes: takes.map((t) => ({ ...t, at: 1 })),
  };
  return { id, purpose: 'video-export', videoExport: state, ...extra } as AgentSummary;
}

function service(live: AgentSummary[], archived: AgentSummary[] = []): ArtifactVideoExportService {
  const agents = {
    get: (id: string) => live.find((a) => a.id === id),
    list: () => live,
    archived: (id: string) => archived.find((a) => a.id === id),
  };
  return new ArtifactVideoExportService({ agents } as unknown as VideoExportDeps);
}

describe('videoTakeUrl / parseVideoTakeUrl', () => {
  it('builds and reads back oide-video://<agentId>/take-<n>.mp4', () => {
    const url = videoTakeUrl('agt-0f6d3c1e-1111-4222-8333-444455556666', 3);
    expect(url).toBe('oide-video://agt-0f6d3c1e-1111-4222-8333-444455556666/take-3.mp4');
    expect(parseVideoTakeUrl(url!)).toEqual({ agentId: 'agt-0f6d3c1e-1111-4222-8333-444455556666', n: 3 });
  });

  it('gives undefined where the scheme is unavailable, for an id that is no lower-case host, or a take out of range', () => {
    expect(videoTakeUrl('agt-1', 1, { available: false })).toBeUndefined();
    expect(videoTakeUrl('Agt-1', 1)).toBeUndefined();
    expect(videoTakeUrl('agt/1', 1)).toBeUndefined();
    expect(videoTakeUrl('agt-1', 0)).toBeUndefined();
    expect(videoTakeUrl('agt-1', 51)).toBeUndefined();
    expect(videoTakeUrl('agt-1', 1.5)).toBeUndefined();
  });

  it('reads nothing but the exact shape: no .., escapes, query, fragment, port or other file', () => {
    for (const url of [
      'oide-video://agt-1/../take-1.mp4',
      'oide-video://agt-1/take-1.mp4/..',
      'oide-video://agt-1/%2e%2e/take-1.mp4',
      'oide-video://agt-1/take-1%2emp4',
      'oide-video://agt-1/take-1.mp4?x=1',
      'oide-video://agt-1/take-1.mp4#t=1',
      'oide-video://agt-1:80/take-1.mp4',
      'oide-video://agt-1/take-01.mp4',
      'oide-video://agt-1/take-51.mp4',
      'oide-video://agt-1/take-1/video.mp4',
      'oide-video://agt-1/storyboard.md',
      'oide-video://../take-1.mp4',
      'oide-video://a.b/take-1.mp4',
      'oide-artifact://agt-1/take-1.mp4',
    ]) {
      expect(parseVideoTakeUrl(url), url).toBeUndefined();
    }
  });
});

describe('ArtifactVideoExportService.takeFile', () => {
  it("resolves a take recorded on the agent to its video.mp4's real path", async () => {
    const dir = takeFolder('a', 1);
    const file = await service([videoAgent('agt-a', [{ n: 1, path: dir }])]).takeFile('agt-a', 1);
    expect(file).toBe(realpathSync.native(join(dir, 'video.mp4')));
  });

  it("still resolves an archived video agent's takes", async () => {
    const dir = takeFolder('a', 2);
    const svc = service(
      [],
      [
        videoAgent('agt-a', [{ n: 2, path: dir }], {
          archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: true },
        } as Partial<AgentSummary>),
      ],
    );
    expect(await svc.takeFile('agt-a', 2)).toBeDefined();
  });

  it("gives nothing for an unknown agent, another agent's take, a take not recorded, or a non-video-export agent", async () => {
    const a1 = takeFolder('a', 1);
    const b1 = takeFolder('b', 1);
    const plain = {
      ...videoAgent('agt-c', [{ n: 1, path: takeFolder('c', 1) }]),
      purpose: undefined,
    } as AgentSummary;
    const svc = service([
      videoAgent('agt-a', [{ n: 1, path: a1 }]),
      videoAgent('agt-b', [{ n: 1, path: b1 }]),
      plain,
    ]);
    expect(await svc.takeFile('agt-x', 1)).toBeUndefined();
    expect(await svc.takeFile('agt-a', 2)).toBeUndefined(); // b's take 1 exists, but a has no take 2
    expect(await svc.takeFile('agt-c', 1)).toBeUndefined();
    expect(await svc.takeFile('agt-b', 1)).toBe(realpathSync.native(join(b1, 'video.mp4')));
  });

  it('gives nothing when the file was replaced by a non-MP4, a folder, or removed', async () => {
    const dir = takeFolder('a', 1);
    const svc = service([videoAgent('agt-a', [{ n: 1, path: dir }])]);
    writeFileSync(join(dir, 'video.mp4'), '<html>not a video</html>');
    expect(await svc.takeFile('agt-a', 1)).toBeUndefined();
    rmSync(join(dir, 'video.mp4'));
    expect(await svc.takeFile('agt-a', 1)).toBeUndefined();
    mkdirSync(join(dir, 'video.mp4'));
    expect(await svc.takeFile('agt-a', 1)).toBeUndefined();
  });

  it('gives nothing for a recorded take path that is not absolute', async () => {
    const svc = service([videoAgent('agt-a', [{ n: 1, path: 'take-1' }])]);
    expect(await svc.takeFile('agt-a', 1)).toBeUndefined();
  });
});

describe('parseRange', () => {
  it('reads one range, clamps its end, and refuses what cannot be served', () => {
    expect(parseRange(null, 1000)).toBeUndefined();
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
    for (const bad of [
      'bytes=1000-',
      'bytes=5-4',
      'bytes=-0',
      'bytes=-',
      'bytes=0-1,5-6',
      'items=0-1',
      'bytes=a-b',
      'bytes=99999999999999999999-',
    ]) {
      expect(parseRange(bad, 1000), bad).toBe('invalid');
    }
  });
});

describe('serveVideoTake', () => {
  const APP = 'file://';
  const opts = { allowOrigin: (o: string) => o === APP };
  const URL1 = 'oide-video://agt-a/take-1.mp4';

  function lookupFor(file: string): VideoTakeLookup & { calls: Array<[string, number]> } {
    const calls: Array<[string, number]> = [];
    const fn = (async (agentId: string, n: number) => {
      calls.push([agentId, n]);
      return agentId === 'agt-a' && n === 1 ? file : undefined;
    }) as VideoTakeLookup & { calls: Array<[string, number]> };
    fn.calls = calls;
    return fn;
  }

  it('answers a request without Range with 200 and the whole file', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    const res = await serveVideoTake(new Request(URL1), lookupFor(file), opts);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(MP4.length));
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-range')).toBeNull();
    expect(Buffer.from(await res.arrayBuffer()).equals(MP4)).toBe(true);
  });

  it('answers bytes=0-99 with 206, 100 bytes and its Content-Range', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    const res = await serveVideoTake(
      new Request(URL1, { headers: { range: 'bytes=0-99' } }),
      lookupFor(file),
      opts,
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-99/${MP4.length}`);
    expect(res.headers.get('content-length')).toBe('100');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(100);
    expect(body.equals(MP4.subarray(0, 100))).toBe(true);
  });

  it('answers an open range from the middle with the rest of the file', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    const res = await serveVideoTake(
      new Request(URL1, { headers: { range: 'bytes=100-' } }),
      lookupFor(file),
      opts,
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 100-${MP4.length - 1}/${MP4.length}`);
    expect(Buffer.from(await res.arrayBuffer()).equals(MP4.subarray(100))).toBe(true);
  });

  it('answers an out-of-bounds or malformed range with 416 and the size', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    for (const range of [`bytes=${MP4.length}-`, 'bytes=50-10', 'bytes=0-1,4-5']) {
      const res = await serveVideoTake(new Request(URL1, { headers: { range } }), lookupFor(file), opts);
      expect(res.status, range).toBe(416);
      expect(res.headers.get('content-range')).toBe(`bytes */${MP4.length}`);
    }
  });

  it('serves GET only', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      expect((await serveVideoTake(new Request(URL1, { method }), lookupFor(file), opts)).status).toBe(405);
    }
  });

  it('gives 404 for a URL of another shape (never looked up) and a take the lookup does not know', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    const lookup = lookupFor(file);
    // (Request, like Chromium, resolves `..` and `%2e%2e` segments before main sees the URL; an encoded slash stays.)
    for (const url of [
      'oide-video://agt-a/take-1.mp4/..',
      'oide-video://agt-a/%2e%2e%2fagt-b%2ftake-1.mp4',
      'oide-video://agt-a/take-1%2Emp4',
      'oide-video://agt-a/video.mp4',
    ]) {
      expect((await serveVideoTake(new Request(url), lookup, opts)).status, url).toBe(404);
    }
    expect(lookup.calls).toEqual([]);
    expect((await serveVideoTake(new Request('oide-video://agt-a/take-2.mp4'), lookup, opts)).status).toBe(
      404,
    );
    expect((await serveVideoTake(new Request('oide-video://agt-b/take-1.mp4'), lookup, opts)).status).toBe(
      404,
    );
  });

  it('allows CORS for the app origin only, never for an opaque or another origin', async () => {
    const file = join(takeFolder('a', 1), 'video.mp4');
    const acao = async (origin?: string) =>
      (
        await serveVideoTake(new Request(URL1, origin ? { headers: { origin } } : {}), lookupFor(file), opts)
      ).headers.get('access-control-allow-origin');
    expect(await acao(APP)).toBe(APP);
    expect(await acao('null')).toBeNull();
    expect(await acao('http://localhost:5173')).toBeNull();
    expect(await acao('oide-artifact://abc')).toBeNull();
    expect(await acao()).toBeNull();
  });

  it('streams a large file in chunks and never reads it whole', async () => {
    // 64 MB, sparse where the file system allows: only the ftyp header is written.
    const file = join(root, 'big.mp4');
    const fd = openSync(file, 'w');
    writeSync(fd, MP4.subarray(0, 12), 0, 12, 0);
    ftruncateSync(fd, 64 * 1024 * 1024);
    closeSync(fd);
    const res = await serveVideoTake(new Request(URL1), lookupFor(file), opts);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(64 * 1024 * 1024));
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value!.byteLength).toBeLessThanOrEqual(1024 * 1024);
    expect(Buffer.from(first.value!.subarray(4, 8)).toString('latin1')).toBe('ftyp');
    await reader.cancel();

    const ranged = await serveVideoTake(
      new Request(URL1, { headers: { range: 'bytes=33554432-' } }),
      lookupFor(file),
      opts,
    );
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-length')).toBe(String(32 * 1024 * 1024));
    await ranged.body!.cancel();
    expect(reads.count).toBe(0);
  });
});
