import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, EVIDENCE_LIMITS, sameCaptureOrigin, WEB_CAPTURE_LIMITS } from '@oide/protocol';
import { cleanWebPage, MAX_KEPT_PER_AGENT, PageCaptureService, pngSize, type CaptureOutcome, type CaptureRequest, type RawWebPage } from './page-capture.js';

/** A real (tiny) PNG of `w` x `h` grey pixels. */
function makePng(w: number, h: number): Buffer {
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
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0; // filter byte
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * A stand-in for the Electron window (electron-platform.ts) that follows the same rules over real HTTP:
 * same-origin redirects are followed, one to another origin cuts the capture off (`refused`), and the
 * page has `timeoutMs` to answer. It "renders" a PNG of the requested size.
 */
function nodeRenderer(timeoutMs: number) {
  const seen: CaptureRequest[] = [];
  const render = async (req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> => {
    seen.push(req);
    const first = new URL(req.url);
    let url = req.url;
    const deadline = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    try {
      for (let hops = 0; hops < 5; hops++) {
        const res = await fetch(url, { redirect: 'manual', signal: deadline });
        const to = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && to) {
          const next = new URL(to, url).href;
          if (!sameCaptureOrigin(first, next)) return { ok: false, reason: 'refused', message: `The page tried to leave ${first.origin}, so oIDE cut the capture off.` };
          url = next;
          continue;
        }
        await res.text();
        return { ok: true, png: makePng(req.width / 10, req.height / 10), width: req.width / 10, height: req.height / 10 };
      }
      return { ok: false, reason: 'error', message: 'Too many redirects.' };
    } catch {
      return deadline.aborted && !signal?.aborted ? { ok: false, reason: 'timeout', message: 'The page did not load and settle in time.' } : { ok: false, reason: 'error', message: 'The page did not load.' };
    }
  };
  return { render, seen };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

/** The project's "dev server": `/` a page, `/login` a same-origin redirect, `/away` a redirect off loopback, `/slow` never answers. */
async function devServer(): Promise<string> {
  const server = createServer((req, res) => {
    if (req.url === '/login') return void res.writeHead(302, { location: '/' }).end();
    if (req.url === '/away') return void res.writeHead(302, { location: 'http://example.com/steal' }).end();
    if (req.url === '/other-port') return void res.writeHead(302, { location: 'http://127.0.0.1:9/' }).end();
    if (req.url === '/slow') return; // never answers
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Settings</h1>');
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function setup(timeoutMs = 2000) {
  const appDataDir = mkdtempSync(join(tmpdir(), 'oide-capture-'));
  const tracked: string[] = [];
  const r = nodeRenderer(timeoutMs);
  const capture = new PageCaptureService({ appDataDir, render: r.render, track: (o) => void tracked.push(o) });
  return { appDataDir, tracked, capture, seen: r.seen };
}

describe('PageCaptureService (ADR 0041)', () => {
  it('captures a page of a local dev server, stores the PNG under the agent folder (never the worktree) and knows its id', async () => {
    const base = await devServer();
    const { capture, appDataDir, tracked, seen } = setup();
    const out = await capture.capture('agt-1', { url: `${base}/`, caption: 'Settings page' });
    expect(out.id).toMatch(/^ev-[a-f0-9]{24}$/);
    expect(pngSize(out.png)).toEqual({ width: 128, height: 80 });
    expect(seen[0]).toEqual({ url: `${base}/`, width: EVIDENCE_LIMITS.defaultWidth, height: EVIDENCE_LIMITS.defaultHeight, fullPage: false });
    const dir = join(appDataDir, 'agents', 'agt-1', 'evidence');
    expect(readdirSync(dir).sort()).toEqual([`${out.id}.json`, `${out.id}.png`]);
    expect(tracked).toEqual(['ok']);

    // The review takes the capture's caption when the agent gives none.
    expect(await capture.checkEvidence('agt-1', [{ id: out.id }])).toEqual([{ id: out.id, caption: 'Settings page' }]);
    expect(await capture.checkEvidence('agt-1', [{ id: out.id, caption: 'Own words' }, { id: out.id }])).toEqual([{ id: out.id, caption: 'Own words' }]);
    expect((await capture.read('agt-1', out.id))?.width).toBe(128);
    // The CSS width it was rendered at is kept beside the PNG (Review › Compare with design renders the design at it).
    expect((await capture.read('agt-1', out.id))?.pageWidth).toBe(EVIDENCE_LIMITS.defaultWidth);
    const phone = await capture.capture('agt-1', { url: `${base}/`, width: 390 });
    expect(await capture.read('agt-1', phone.id)).toMatchObject({ width: 39, pageWidth: 390 });
  });

  it('follows a redirect within the first origin', async () => {
    const base = await devServer();
    const { capture, tracked } = setup();
    await expect(capture.capture('agt-1', { url: `${base}/login` })).resolves.toMatchObject({ width: 128 });
    expect(tracked).toEqual(['ok']);
  });

  it('cuts off a page that redirects off loopback (or to another port) and reports it', async () => {
    const base = await devServer();
    const { capture, tracked, appDataDir } = setup();
    await expect(capture.capture('agt-1', { url: `${base}/away` })).rejects.toThrow(/tried to leave/);
    await expect(capture.capture('agt-1', { url: `${base}/other-port` })).rejects.toThrow(/tried to leave/);
    expect(tracked).toEqual(['refused', 'refused']);
    expect(existsSync(join(appDataDir, 'agents', 'agt-1', 'evidence'))).toBe(false);
  });

  it('times out a page that does not answer', async () => {
    const base = await devServer();
    const { capture, tracked } = setup(200);
    await expect(capture.capture('agt-1', { url: `${base}/slow` })).rejects.toThrow(/did not load and settle/);
    expect(tracked).toEqual(['timeout']);
  });

  it('refuses a URL outside loopback before anything renders', async () => {
    const { capture, tracked, seen } = setup();
    await expect(capture.capture('agt-1', { url: 'http://example.com:80/' })).rejects.toThrow(/only http:\/\/localhost/);
    await expect(capture.capture('agt-1', { url: 'https://localhost:5173/' })).rejects.toThrow(/only http:\/\/localhost/);
    expect(seen).toEqual([]);
    expect(tracked).toEqual(['refused', 'refused']);
  });

  it('takes at most 20 captures per agent turn; the count starts again when the turn ends', async () => {
    const base = await devServer();
    const { capture } = setup();
    for (let i = 0; i < EVIDENCE_LIMITS.perTurn; i++) await capture.capture('agt-1', { url: `${base}/` });
    await expect(capture.capture('agt-1', { url: `${base}/` })).rejects.toThrow(/20 captures this turn/);
    // Another agent has its own count.
    await expect(capture.capture('agt-2', { url: `${base}/` })).resolves.toBeDefined();
    capture.endTurn('agt-1');
    await expect(capture.capture('agt-1', { url: `${base}/` })).resolves.toBeDefined();
  });

  it('keeps at most MAX_KEPT_PER_AGENT screenshots per agent, dropping the oldest', async () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-capture-'));
    const png = makePng(10, 10);
    const capture = new PageCaptureService({ appDataDir, render: async () => ({ ok: true, png, width: 10, height: 10 }), keep: () => ids.slice(0, 1) });
    const ids: string[] = [];
    for (let i = 0; i < MAX_KEPT_PER_AGENT + 3; i++) {
      if (i % EVIDENCE_LIMITS.perTurn === 0) capture.endTurn('agt-1');
      ids.push((await capture.capture('agt-1', { url: 'http://localhost:5173/' })).id);
      // Distinct modification times, oldest first.
      if (i < 4) await new Promise((r) => setTimeout(r, 15));
    }
    const kept = readdirSync(join(appDataDir, 'agents', 'agt-1', 'evidence'));
    expect(kept.filter((n) => n.endsWith('.png'))).toHaveLength(MAX_KEPT_PER_AGENT);
    expect(kept.filter((n) => n.endsWith('.json'))).toHaveLength(MAX_KEPT_PER_AGENT);
    // The oldest is on the current review: kept; the next oldest go instead.
    expect(await capture.read('agt-1', ids[0]!)).toBeDefined();
    expect(await capture.read('agt-1', ids[1]!)).toBeUndefined();
    expect(await capture.read('agt-1', ids[3]!)).toBeUndefined();
    expect(await capture.read('agt-1', ids.at(-1)!)).toBeDefined();
  });

  it('clamps the page size to the limits', async () => {
    const base = await devServer();
    const { capture, seen } = setup();
    await capture.capture('agt-1', { url: `${base}/`, width: 50_000, height: 10, fullPage: true });
    expect(seen[0]).toMatchObject({ width: EVIDENCE_LIMITS.maxWidth, height: EVIDENCE_LIMITS.minHeight, fullPage: true });
  });

  it('refuses an evidence id of another agent, a made-up id and a path-like id', async () => {
    const base = await devServer();
    const { capture } = setup();
    const mine = await capture.capture('agt-1', { url: `${base}/` });
    await expect(capture.checkEvidence('agt-2', [{ id: mine.id }])).rejects.toThrow(/does not know this evidence id/);
    await expect(capture.checkEvidence('agt-1', [{ id: 'ev-000000000000000000000000' }])).rejects.toThrow(/does not know/);
    await expect(capture.checkEvidence('agt-1', [{ id: '../agt-2/evidence/x' }])).rejects.toThrow(/does not know/);
    expect(await capture.read('agt-2', mine.id)).toBeUndefined();
    expect(await capture.read('agt-1', '../../mcp')).toBeUndefined();
    await expect(capture.checkEvidence('..', [])).rejects.toThrow(/Unknown agent/);
  });

  it('refuses bytes that are not a PNG, or bigger than the limit', async () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-capture-'));
    const tracked: string[] = [];
    let png: Buffer = Buffer.from('<script>alert(1)</script>');
    const capture = new PageCaptureService({ appDataDir, render: async () => ({ ok: true, png, width: 1, height: 1 }), track: (o) => void tracked.push(o) });
    await expect(capture.capture('agt-1', { url: 'http://localhost:5173/' })).rejects.toThrow(/not produce a valid image/);
    png = makePng(EVIDENCE_LIMITS.maxWidth + 1, 1);
    await expect(capture.capture('agt-1', { url: 'http://localhost:5173/' })).rejects.toThrow(/not produce a valid image/);
    expect(tracked).toEqual(['error', 'error']);
  });

  it('is not available without a renderer (web mode)', async () => {
    const capture = new PageCaptureService({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-capture-')) });
    expect(capture.available).toBe(false);
    await expect(capture.capture('agt-1', { url: 'http://localhost:5173/' })).rejects.toThrow(/not available/);
  });

  it('hands the reviewer the screenshots as image attachments, within the attachment limits', async () => {
    const base = await devServer();
    const { capture } = setup();
    const a = await capture.capture('agt-1', { url: `${base}/`, caption: 'A' });
    const b = await capture.capture('agt-1', { url: `${base}/` });
    const evidence = [
      { id: a.id, caption: 'A' },
      { id: 'ev-000000000000000000000000', caption: 'gone' },
      { id: b.id, caption: 'B' },
    ];
    const all = await capture.attachments('agt-1', evidence, ATTACHMENT_LIMITS);
    expect(all.map((x) => x.evidence.caption)).toEqual(['A', 'B']);
    expect(all[0]!.image).toMatchObject({ kind: 'image', mediaType: 'image/png', name: 'screenshot-1.png' });
    expect(Buffer.from(all[0]!.image.dataBase64, 'base64').equals(a.png)).toBe(true);
    const one = await capture.attachments('agt-1', evidence, { ...ATTACHMENT_LIMITS, imagesTotalBytes: a.png.length });
    expect(one).toHaveLength(1);
  });
});

describe('PageCaptureService.captureWeb (web_capture, ADR 0062)', () => {
  /** A research window stand-in: never touches the network; returns a PNG and the raw page it is given. */
  function webSetup(page: (req: CaptureRequest) => RawWebPage = (req) => ({ url: req.url, title: 'Pricing', text: 'Plans\n\n\n  Pro   $10', links: [{ text: 'Docs', href: 'https://example.com/docs' }] })) {
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-capture-'));
    const tracked: Array<[string, string]> = [];
    const seen: CaptureRequest[] = [];
    const png = makePng(10, 10);
    const capture = new PageCaptureService({
      appDataDir,
      renderWeb: async (req) => (seen.push(req), { ok: true, png, width: 10, height: 10, page: page(req) }),
      // The loopback renderer must never see a web URL.
      render: async () => {
        throw new Error('capture_page renderer used for a web page');
      },
      isResearch: (id) => id.startsWith('agt-r'),
      track: (o, src) => void tracked.push([o, src]),
    });
    return { appDataDir, capture, tracked, seen };
  }

  it('opens a public https page for a research agent and returns the image, the title, the text and the links', async () => {
    const { capture, tracked, seen, appDataDir } = webSetup();
    expect(capture.webAvailable).toBe(true);
    const out = await capture.captureWeb('agt-r1', { url: 'https://example.com/pricing?x=1' });
    expect(seen).toEqual([{ url: 'https://example.com/pricing?x=1', width: EVIDENCE_LIMITS.defaultWidth, height: EVIDENCE_LIMITS.defaultHeight, fullPage: false }]);
    expect(out.page).toEqual({ url: 'https://example.com/pricing?x=1', title: 'Pricing', text: 'Plans\nPro $10', textCut: 0, links: [{ text: 'Docs', href: 'https://example.com/docs' }], linksCut: 0 });
    expect(out.caption).toBe('Pricing');
    expect(readdirSync(join(appDataDir, 'agents', 'agt-r1', 'evidence')).sort()).toEqual([`${out.id}.json`, `${out.id}.png`]);
    expect(tracked).toEqual([['ok', 'web']]);
  });

  it.each(['http://example.com/', 'https://example.com:8443/', 'https://u:p@example.com/', 'https://93.184.215.14/', 'https://localhost/', 'https://intranet/', 'https://printer.local/', 'http://localhost:5173/'])('refuses %s before anything renders', async (url) => {
    const { capture, tracked, seen } = webSetup();
    await expect(capture.captureWeb('agt-r1', { url })).rejects.toThrow(/web_capture opens only public https pages/);
    expect(seen).toEqual([]);
    expect(tracked).toEqual([['refused', 'web']]);
  });

  it('refuses any agent that is not a research agent, and is unavailable without a renderer', async () => {
    const { capture, seen, tracked } = webSetup();
    await expect(capture.captureWeb('agt-builder', { url: 'https://example.com/' })).rejects.toThrow(/only for the research agent/);
    expect(seen).toEqual([]);
    expect(tracked).toEqual([['refused', 'web']]);
    const none = new PageCaptureService({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-capture-')), isResearch: () => true });
    expect(none.webAvailable).toBe(false);
    await expect(none.captureWeb('agt-r1', { url: 'https://example.com/' })).rejects.toThrow(/not available/);
  });

  it('counts toward the 20 captures per turn shared with capture_page', async () => {
    const { capture } = webSetup();
    for (let i = 0; i < EVIDENCE_LIMITS.perTurn; i++) await capture.captureWeb('agt-r1', { url: `https://example.com/p${i}` });
    await expect(capture.captureWeb('agt-r1', { url: 'https://example.com/more' })).rejects.toThrow(/20 captures this turn/);
    capture.endTurn('agt-r1');
    await expect(capture.captureWeb('agt-r1', { url: 'https://example.com/more' })).resolves.toBeDefined();
  });

  it('cuts the text and the links at their limits', async () => {
    const text = 'word '.repeat(WEB_CAPTURE_LIMITS.text); // 5x the limit after collapsing
    const links = [
      { text: 'mail', href: 'mailto:a@example.com' },
      { text: 'plain', href: 'http://example.com/a' },
      { text: 'creds', href: 'https://u:p@example.com/a' },
      { text: 'local', href: 'javascript:alert(1)' },
      ...Array.from({ length: 150 }, (_, i) => ({ text: `  Link\n ${i} ${'x'.repeat(400)}`, href: `https://example.com/l/${i}` })),
      { text: 'dup', href: 'https://example.com/l/0' },
    ];
    const { capture } = webSetup((req) => ({ url: req.url, title: 'T'.repeat(1000), text, links }));
    const { page } = await capture.captureWeb('agt-r1', { url: 'https://example.com/' });
    expect(page.textCut).toBe(text.trim().length - WEB_CAPTURE_LIMITS.text);
    expect(page.text.startsWith('word word')).toBe(true);
    expect(page.text).toMatch(/\[oIDE cut the text here: \d+ more characters on the page\./);
    expect(page.text.length).toBeLessThan(WEB_CAPTURE_LIMITS.text + 200);
    expect(page.title).toHaveLength(WEB_CAPTURE_LIMITS.title);
    expect(page.links).toHaveLength(WEB_CAPTURE_LIMITS.links);
    expect(page.linksCut).toBe(50);
    expect(page.links.every((l) => l.href.startsWith('https://example.com/l/'))).toBe(true);
    expect(page.links[0]!.text.startsWith('Link 0 x')).toBe(true);
    expect(page.links[0]!.text).toHaveLength(WEB_CAPTURE_LIMITS.linkText);
  });

  it('reports the URL the page ended on only when it is a public https URL', () => {
    expect(cleanWebPage({ url: 'https://www.example.com/after-redirect' }, 'https://example.com/').url).toBe('https://www.example.com/after-redirect');
    expect(cleanWebPage({ url: 'chrome-error://chromewebdata/' }, 'https://example.com/').url).toBe('https://example.com/');
    expect(cleanWebPage(undefined, 'https://example.com/')).toEqual({ url: 'https://example.com/', title: '', text: '', textCut: 0, links: [], linksCut: 0 });
    expect(cleanWebPage({ text: 42, links: 'nope', title: {} }, 'https://example.com/')).toMatchObject({ text: '', links: [], title: '' });
  });

  it('a failed render is reported and counted', async () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-capture-'));
    const tracked: Array<[string, string]> = [];
    const capture = new PageCaptureService({ appDataDir, renderWeb: async () => ({ ok: false, reason: 'refused', message: 'The page tried to leave the public web.' }), isResearch: () => true, track: (o, s) => void tracked.push([o, s]) });
    await expect(capture.captureWeb('agt-r1', { url: 'https://example.com/' })).rejects.toThrow(/tried to leave/);
    expect(tracked).toEqual([['refused', 'web']]);
  });
});
