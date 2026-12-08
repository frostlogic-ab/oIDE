import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { EVIDENCE_LIMITS, type ArtifactKind, type ArtifactMeta } from '@oide/protocol';
import { ownDesign, ownDesignPageUrl, type OwnDesignDeps } from './artifact-capture.js';
import { PageCaptureService, type CaptureRequest } from './page-capture.js';

/** A real 1x1 PNG (the service checks the header and the size). */
function tinyPng(): Buffer {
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
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, 0x80]))), chunk('IEND', Buffer.alloc(0))]);
}

const meta = (id: string, kind: ArtifactKind, entry: string, extra: Partial<ArtifactMeta> = {}) => ({ id, kind, entry, title: id, version: 3, ...extra }) as unknown as ArtifactMeta;

/** Two designs (one React), a doc, a board and a design still being retrieved; agents of each, a planner and a worktree agent. */
function world() {
  const artifacts: Record<string, ArtifactMeta> = {
    'art-a': meta('art-a', 'design', 'index.html'),
    'art-b': meta('art-b', 'design', 'App.jsx'),
    'art-doc': meta('art-doc', 'doc', 'doc.md'),
    'art-board': meta('art-board', 'board', 'board.json'),
    'art-ret': meta('art-ret', 'design', 'index.html', { retrieval: { status: 'retrieving' } } as Partial<ArtifactMeta>),
  };
  const files: Record<string, string[]> = {
    'art-a': ['index.html', 'pricing.html', 'pages/about.html', 'logo.svg', 'site.css'],
    'art-b': ['App.jsx', 'Hero.jsx', 'variants/dark.jsx'],
    'art-doc': ['doc.md'],
    'art-board': ['board.json'],
    'art-ret': [],
  };
  const agents: Record<string, { artifactId?: string; boardPlan?: true }> = {
    'agt-a': { artifactId: 'art-a' },
    'agt-b': { artifactId: 'art-b' },
    'agt-doc': { artifactId: 'art-doc' },
    'agt-board': { artifactId: 'art-board' },
    'agt-plan': { artifactId: 'art-board', boardPlan: true },
    'agt-ret': { artifactId: 'art-ret' },
    'agt-gone': { artifactId: 'art-deleted' },
    'agt-w': {},
  };
  const deps: OwnDesignDeps = {
    artifactOf: (agentId) => agents[agentId]?.artifactId,
    isPlanner: (agentId) => agents[agentId]?.boardPlan === true,
    meta: (id) => artifacts[id],
    files: async (id) => (files[id] ?? []).map((path) => ({ path, size: 1, text: true })),
    previewUrl: (m) => `oide-artifact://${encodeURIComponent(m.id)}/${m.entry.endsWith('.jsx') ? 'index.html' : m.entry}`,
  };
  return { deps };
}

describe('artifact_capture: whose design main renders (ADR 0041, amendment 2026-12-08)', () => {
  it('only the artifact agent of a design owns one: not doc or board agents, planners, worktree agents, a design still being retrieved or a deleted one', () => {
    const { deps } = world();
    expect(ownDesign(deps, 'agt-a')?.id).toBe('art-a');
    expect(ownDesign(deps, 'agt-b')?.id).toBe('art-b');
    for (const id of ['agt-doc', 'agt-board', 'agt-plan', 'agt-w', 'agt-ret', 'agt-gone', 'agt-unknown']) expect(ownDesign(deps, id), id).toBeUndefined();
  });

  it("builds the URL from the agent's own artifact: the entry, an HTML or SVG page of the current version", async () => {
    const { deps } = world();
    expect(await ownDesignPageUrl(deps, 'agt-a')).toBe('oide-artifact://art-a/index.html?oide-map=off');
    expect(await ownDesignPageUrl(deps, 'agt-a', 'index.html')).toBe('oide-artifact://art-a/index.html?oide-map=off');
    expect(await ownDesignPageUrl(deps, 'agt-a', 'pages/about.html')).toBe('oide-artifact://art-a/pages/about.html?oide-map=off');
    expect(await ownDesignPageUrl(deps, 'agt-a', 'logo.svg')).toBe('oide-artifact://art-a/logo.svg?oide-map=off');
    // A React design opens on its generated page, named by its entry or index.html.
    expect(await ownDesignPageUrl(deps, 'agt-b')).toBe('oide-artifact://art-b/index.html?oide-map=off');
    expect(await ownDesignPageUrl(deps, 'agt-b', 'App.jsx')).toBe('oide-artifact://art-b/index.html?oide-map=off');
    expect(await ownDesignPageUrl(deps, 'agt-b', 'index.html')).toBe('oide-artifact://art-b/index.html?oide-map=off');
    // A React variation (artifacts.md › Variations): its generated page, when its .jsx is a file.
    expect(await ownDesignPageUrl(deps, 'agt-b', 'variants/dark.jsx.html')).toBe('oide-artifact://art-b/variants/dark.jsx.html?oide-map=off');
    await expect(ownDesignPageUrl(deps, 'agt-b', 'variants/gone.jsx.html')).rejects.toThrow(/not a file of the design's current version/);
  });

  it('refuses a page that is not one of its design, with a reason', async () => {
    const { deps } = world();
    await expect(ownDesignPageUrl(deps, 'agt-a', '../art-b/index.html')).rejects.toThrow(/not a file path inside the design/);
    await expect(ownDesignPageUrl(deps, 'agt-a', '.versions/1/index.html')).rejects.toThrow(/not a file path inside the design/);
    await expect(ownDesignPageUrl(deps, 'agt-a', 'artifact.json')).rejects.toThrow(/not a file path inside the design/);
    await expect(ownDesignPageUrl(deps, 'agt-a', 'site.css')).rejects.toThrow(/not a page: capture an \.html or \.svg file/);
    await expect(ownDesignPageUrl(deps, 'agt-b', 'Hero.jsx')).rejects.toThrow(/not a page/);
    await expect(ownDesignPageUrl(deps, 'agt-a', 'missing.html')).rejects.toThrow(/not a file of the design's current version/);
    // A page of another design is not a file of this one.
    await expect(ownDesignPageUrl(deps, 'agt-b', 'pricing.html')).rejects.toThrow(/not a file of the design's current version/);
    for (const agent of ['agt-doc', 'agt-board', 'agt-plan', 'agt-w']) await expect(ownDesignPageUrl(deps, agent), agent).rejects.toThrow(/only for the agent of a design/);
  });

  it("main never captures an artifact other than the calling agent's own", async () => {
    const { deps } = world();
    const seen: Array<CaptureRequest & { at: number }> = [];
    const tracked: Array<[string, string]> = [];
    const capture = new PageCaptureService({
      appDataDir: mkdtempSync(join(tmpdir(), 'oide-acap-')),
      renderArtifact: async (req) => (seen.push({ ...req, at: seen.length }), { ok: true, png: tinyPng(), width: 1, height: 1 }),
      artifactPage: (agentId, page) => ownDesignPageUrl(deps, agentId, page),
      track: (outcome, source) => void tracked.push([outcome, source]),
    });
    expect(capture.artifactsAvailable).toBe(true);
    // Neither has a dev-server renderer here: artifact captures need none.
    expect(capture.available).toBe(false);

    const a = await capture.captureArtifact('agt-a', { page: 'pricing.html', width: 390, fullPage: true });
    await capture.captureArtifact('agt-b', {});
    expect(seen.map((r) => r.url)).toEqual(['oide-artifact://art-a/pricing.html?oide-map=off', 'oide-artifact://art-b/index.html?oide-map=off']);
    expect(seen[0]).toMatchObject({ width: 390, height: EVIDENCE_LIMITS.defaultHeight, fullPage: true });
    // Stored as the agent's own capture.
    expect(await capture.read('agt-a', a.id)).toBeDefined();
    expect(await capture.read('agt-b', a.id)).toBeUndefined();

    // B names A's page, or reaches for it by path: nothing of A's is rendered.
    await expect(capture.captureArtifact('agt-b', { page: 'pricing.html' })).rejects.toThrow(/not a file of the design/);
    await expect(capture.captureArtifact('agt-b', { page: '../art-a/pricing.html' })).rejects.toThrow(/not a file path inside the design/);
    // Agents that own no design render nothing.
    for (const agent of ['agt-doc', 'agt-board', 'agt-plan', 'agt-w']) await expect(capture.captureArtifact(agent, {})).rejects.toThrow(/only for the agent of a design/);
    expect(seen).toHaveLength(2);
    expect(tracked).toEqual([['ok', 'artifact'], ['ok', 'artifact'], ['refused', 'artifact'], ['refused', 'artifact'], ['refused', 'artifact'], ['refused', 'artifact'], ['refused', 'artifact'], ['refused', 'artifact']]);
  });

  it('shares the per-turn limit with capture_page, and refuses a URL that is not an artifact page from the resolver', async () => {
    const { deps } = world();
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-acap-'));
    const png = tinyPng();
    const capture = new PageCaptureService({
      appDataDir,
      render: async () => ({ ok: true, png, width: 1, height: 1 }),
      renderArtifact: async () => ({ ok: true, png, width: 1, height: 1 }),
      artifactPage: (agentId, page) => ownDesignPageUrl(deps, agentId, page),
    });
    for (let i = 0; i < EVIDENCE_LIMITS.perTurn - 1; i++) await capture.capture('agt-a', { url: 'http://localhost:5173/' });
    await capture.captureArtifact('agt-a', {});
    await expect(capture.captureArtifact('agt-a', {})).rejects.toThrow(/already made/);
    capture.endTurn('agt-a');
    await capture.captureArtifact('agt-a', {});
    expect(existsSync(join(appDataDir, 'agents', 'agt-a', 'evidence'))).toBe(true);
  });

  it('is not available without an artifact renderer (web mode)', async () => {
    const capture = new PageCaptureService({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-acap-')) });
    expect(capture.artifactsAvailable).toBe(false);
    await expect(capture.captureArtifact('agt-a', {})).rejects.toThrow(/not available/);
  });
});
