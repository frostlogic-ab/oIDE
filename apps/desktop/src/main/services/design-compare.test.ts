import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ArtifactKind, ArtifactMeta, KanbanBoard } from '@oide/protocol';
import { DesignCompareService, type AgentCardRef } from './design-compare.js';
import type { CaptureRequest } from './page-capture.js';

/** A real PNG of the given size (the service reads its IHDR). */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(1))), chunk('IEND', Buffer.alloc(0))]);
}

const meta = (id: string, kind: ArtifactKind, extra: Partial<ArtifactMeta> = {}) => ({ id, kind, entry: 'index.html', title: `Title of ${id}`, version: 7, ...extra }) as unknown as ArtifactMeta;
const board = (cards: Array<{ id: string; designs?: string[] }>) => ({ cards }) as unknown as KanbanBoard;

/**
 * A board of project p1 whose card c1 links a design of p1, a design of no project, a design of
 * another project, a deleted one, an untrusted repo design and a whiteboard; card c2 links art-other2
 * only. Agent ag1 is on c1, ag2 on c2, ag3 on no card.
 */
function world() {
  const artifacts: Record<string, ArtifactMeta> = {
    'art-a': meta('art-a', 'design', { projectId: 'p1' }),
    'art-free': meta('art-free', 'design', { version: 2 }),
    'art-other': meta('art-other', 'design', { projectId: 'p2' }),
    'art-repo': meta('art-repo', 'design', { projectId: 'p1', location: 'repo' } as Partial<ArtifactMeta>),
    'art-wb': meta('art-wb', 'whiteboard', { projectId: 'p1' }),
    'art-other2': meta('art-other2', 'design', { projectId: 'p1' }),
    'art-board': meta('art-board', 'board', { projectId: 'p1' }),
  };
  const boards: Record<string, KanbanBoard> = {
    'art-board': board([
      { id: 'c1', designs: ['art-a', 'art-free', 'art-other', 'art-gone', 'art-repo', 'art-wb'] },
      { id: 'c2', designs: ['art-other2'] },
    ]),
  };
  const cards: Record<string, AgentCardRef[]> = { ag1: [{ boardId: 'art-board', cardId: 'c1' }], ag2: [{ boardId: 'art-board', cardId: 'c2' }] };
  const renders: CaptureRequest[] = [];
  let trustedP1 = true;
  const svc = new DesignCompareService({
    cardsOf: (agentId) => cards[agentId] ?? [],
    readBoard: async (id) => (boards[id] ? { meta: artifacts[id]!, board: boards[id]! } : undefined),
    meta: (id) => artifacts[id],
    trusted: (id) => id === 'p1' && trustedP1,
    files: async (id) => (id === 'art-a' ? [{ path: 'index.html' }, { path: 'pages/settings.html' }, { path: 'site.css' }] : [{ path: 'index.html' }]) as never,
    previewUrl: (m) => `oide-artifact://${m.id}/${m.entry}`,
    render: async (req) => {
      renders.push(req);
      return { ok: true, png: png(req.width, 1200), width: req.width, height: 1200 };
    },
  });
  return { svc, artifacts, renders, untrust: () => (trustedP1 = false) };
}

describe('DesignCompareService (Review › Compare with design)', () => {
  it("lists the designs linked on the agent's card: available with title and version, deleted, hidden; never a whiteboard", async () => {
    const { svc } = world();
    expect(await svc.designs('ag1')).toEqual([
      { status: 'available', id: 'art-a', title: 'Title of art-a', version: 7, pages: ['index.html', 'pages/settings.html'] },
      { status: 'available', id: 'art-free', title: 'Title of art-free', version: 2, pages: ['index.html'] },
      { status: 'hidden', id: 'art-other' },
      { status: 'deleted', id: 'art-gone' },
      { status: 'available', id: 'art-repo', title: 'Title of art-repo', version: 7, pages: ['index.html'] },
    ]);
    expect(await svc.designs('ag3')).toEqual([]);
  });

  it("refuses a design not linked on the agent's card, even one that exists and is linked on another card", async () => {
    const { svc, renders } = world();
    await expect(svc.shot('ag1', 'art-other2', 1280)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.shot('ag3', 'art-a', 1280)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc.shot('ag2', 'art-a', 1280)).rejects.toMatchObject({ code: 'forbidden' });
    expect(renders).toEqual([]);
  });

  it('refuses a linked design that was deleted or is not visible to the project (another project, an untrusted repo)', async () => {
    const { svc, untrust, renders } = world();
    await expect(svc.shot('ag1', 'art-gone', 1280)).rejects.toMatchObject({ code: 'not_found', message: 'The linked design was deleted.' });
    await expect(svc.shot('ag1', 'art-other', 1280)).rejects.toMatchObject({ code: 'forbidden', message: 'The linked design is not visible to this project.' });
    await expect(svc.shot('ag1', 'art-wb', 1280)).rejects.toMatchObject({ code: 'forbidden' });
    untrust();
    await expect(svc.shot('ag1', 'art-repo', 1280)).rejects.toMatchObject({ code: 'forbidden' });
    expect(renders).toEqual([]);
  });

  it("renders a linked design at the screenshot's width (its whole page) and says which version it shows", async () => {
    const { svc, renders } = world();
    const shot = await svc.shot('ag1', 'art-a', 390);
    expect(shot).toMatchObject({ mediaType: 'image/png', width: 390, height: 1200, version: 7 });
    expect(Buffer.from(shot.dataBase64, 'base64').subarray(1, 4).toString('ascii')).toBe('PNG');
    // A picture: no source map (ADR 0046).
    expect(renders).toEqual([{ url: 'oide-artifact://art-a/index.html?oide-map=off', width: 390, height: 800, fullPage: true }]);
    // A page of the design, built here from the design (never a URL from the renderer).
    await svc.shot('ag1', 'art-a', 390, 'pages/settings.html');
    expect(renders.at(-1)!.url).toBe('oide-artifact://art-a/pages/settings.html?oide-map=off');
    await expect(svc.shot('ag1', 'art-a', 390, 'site.css')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(svc.shot('ag1', 'art-a', 390, '../x.html')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('caches per design version and width: the same request renders once, a new version or width renders again', async () => {
    const { svc, renders, artifacts } = world();
    await Promise.all([svc.shot('ag1', 'art-a', 1280), svc.shot('ag1', 'art-a', 1280)]);
    await svc.shot('ag1', 'art-a', 1280);
    expect(renders).toHaveLength(1);
    await svc.shot('ag1', 'art-a', 390);
    expect(renders).toHaveLength(2);
    artifacts['art-a'] = { ...artifacts['art-a']!, version: 8 };
    expect((await svc.shot('ag1', 'art-a', 1280)).version).toBe(8);
    expect(renders).toHaveLength(3);
  });

  it("names the card's available designs for the builder's contract; before the agent is linked, only the card its own goal names", async () => {
    const { svc } = world();
    const goal = (boardId: string, cardId: string) => `Do it.

This task is a ticket on a board. Read the card in full with oIDE's board_read tool {"id":"${boardId}","cardId":"${cardId}"}.`;
    expect(await svc.forBuilder('ag1', { projectId: 'p1', goal: 'anything' })).toEqual(['art-a', 'art-free', 'art-repo']);
    // ag3 is on no card yet: the card named in its goal (on a board of its project) counts.
    expect(await svc.forBuilder('ag3', { projectId: 'p1', goal: goal('art-board', 'c2') })).toEqual(['art-other2']);
    // No card named, an unknown card, or a board of another project: nothing.
    expect(await svc.forBuilder('ag3', { projectId: 'p1', goal: 'Build the settings page like the design art-a.' })).toEqual([]);
    expect(await svc.forBuilder('ag3', { projectId: 'p1', goal: goal('art-board', 'c9') })).toEqual([]);
    expect(await svc.forBuilder('ag3', { projectId: 'p2', goal: goal('art-board', 'c2') })).toEqual([]);
    // The goal never opens Review: only the agent's linked card does.
    expect(await svc.designs('ag3')).toEqual([]);
  });

  it("renders the card's designs for a reviewer: the page each caption names at its screenshot's width, once each, within the limits", async () => {
    const { svc, renders } = world();
    const limits = { count: 10, imageBytes: 5 * 1024 * 1024, imagesTotalBytes: 20 * 1024 * 1024 };
    const shots = [
      { caption: 'Settings: matches pages/settings.html', width: 1280 },
      { caption: 'Home page', width: 390 },
      { caption: 'Settings again (settings.html)', width: 1280 },
    ];
    const out = await svc.forReview('ag1', shots, limits);
    // art-a, art-free and art-repo are available (the hidden and deleted ones are not linked for a review).
    expect(out.linked).toBe(3);
    expect(out.renders.map((r) => [r.id, r.page, r.width, r.screenshots])).toEqual([
      ['art-a', 'pages/settings.html', 1280, [1, 3]],
      ['art-a', 'index.html', 390, [2]],
      ['art-free', 'index.html', 1280, [1, 3]],
      ['art-free', 'index.html', 390, [2]],
      ['art-repo', 'index.html', 1280, [1, 3]],
      ['art-repo', 'index.html', 390, [2]],
    ]);
    expect(out.renders[0]).toMatchObject({ title: 'Title of art-a', version: 7 });
    expect(renders[0]).toEqual({ url: 'oide-artifact://art-a/pages/settings.html?oide-map=off', width: 1280, height: 800, fullPage: true });
    // Within the count left after the screenshots.
    expect((await svc.forReview('ag1', shots, { ...limits, count: 2 })).renders).toHaveLength(2);
    // No screenshots: the designs are counted, nothing is rendered.
    const before = renders.length;
    expect(await svc.forReview('ag1', [], limits)).toEqual({ linked: 3, renders: [] });
    expect(renders).toHaveLength(before);
    // A card without a design.
    expect(await svc.forReview('ag3', shots, limits)).toEqual({ linked: 0, renders: [] });
  });

  it('a design that fails to render is left out of the reviewer renders', async () => {
    const svc = new DesignCompareService({
      cardsOf: () => [{ boardId: 'b', cardId: 'c' }],
      readBoard: async () => ({ meta: meta('b', 'board'), board: board([{ id: 'c', designs: ['d'] }]) }),
      meta: (id) => (id === 'd' ? meta('d', 'design') : undefined),
      trusted: () => true,
      files: async () => [],
      previewUrl: (m) => `oide-artifact://${m.id}/${m.entry}`,
      render: async () => ({ ok: false, message: 'The page did not load.' }) as never,
      log: { warn: () => undefined },
    });
    expect(await svc.forReview('ag', [{ caption: '', width: 1280 }], { count: 10, imageBytes: 1e9, imagesTotalBytes: 1e9 })).toEqual({ linked: 1, renders: [] });
  });

  it('is unavailable without a renderer (web mode)', async () => {
    const svc = new DesignCompareService({
      cardsOf: () => [{ boardId: 'b', cardId: 'c' }],
      readBoard: async () => ({ meta: meta('b', 'board'), board: board([{ id: 'c', designs: ['d'] }]) }),
      meta: (id) => (id === 'd' ? meta('d', 'design') : undefined),
      trusted: () => true,
      files: async () => [],
      previewUrl: (m) => `oide-artifact://${m.id}/${m.entry}`,
    });
    expect(svc.available).toBe(false);
    await expect(svc.shot('ag', 'd', 1280)).rejects.toMatchObject({ code: 'unavailable' });
  });
});
