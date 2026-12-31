import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EVIDENCE_LIMITS, EvidenceId, loopbackPageUrl, publicPageUrl, WEB_CAPTURE_LIMITS, type ImageAttachment, type ReviewEvidence } from '@oide/protocol';
import { matchesImageExt } from './image-files.js';

/**
 * Evidence in the gate (ADR 0041): screenshots of the agent's running app. `capture_page` on oIDE's
 * MCP server lands here. Main checks the URL again (loopback only), counts captures per agent turn,
 * renders the page in a hidden, sandboxed window with its own in-memory session (`Platform.capturePage`,
 * electron-platform.ts), checks the bytes are a PNG and stores it under the agent's own folder,
 * `<app-data>/agents/<id>/evidence/<evidence id>.png`, never in the worktree. The folder goes with the
 * agent (archive or remove: `OideMcpServer.unregisterAgent`). Nothing is uploaded; no URL, caption or
 * image reaches telemetry or logs.
 *
 * `artifact_capture` (amendment 2026-12-08) lands here too: a design's artifact agent captures a page of
 * its own design. The agent names only a file path; main finds the artifact from the agent itself
 * (`artifactPage`, artifact-capture.ts) and renders `oide-artifact://<own id>/<page>` (`renderArtifact`).
 * It shares the per-turn count, the size checks and the evidence folder with `capture_page`.
 *
 * `web_capture` (ADR 0062) lands here too: a research agent opens a public https page (`publicPageUrl`,
 * checked here again). Main renders it in the research window (`capturePublicPage`: its own session,
 * every connection through the research proxy; in web mode the server's headless Chromium, server/web-capture.ts) and hands back, beside the PNG, the final URL, the title,
 * the visible text and the page's https links, cut to WEB_CAPTURE_LIMITS (`cleanWebPage`). It shares
 * the per-turn count and the evidence folder; the page's text and links are kept in the capture's metadata.
 */

export interface CaptureRequest {
  url: string;
  /** Page size in CSS pixels. */
  width: number;
  height: number;
  /** Capture the whole scrolling page (up to EVIDENCE_LIMITS.maxHeight). */
  fullPage: boolean;
}

/**
 * What a public page showed, as the research window read it (`innerText`, `document.title`, anchors):
 * untrusted, unbounded in shape. `cleanWebPage` makes a `WebPage` of it.
 */
export interface RawWebPage {
  url?: unknown;
  title?: unknown;
  text?: unknown;
  links?: unknown;
}

/** The text side of a `web_capture`, within WEB_CAPTURE_LIMITS. */
export interface WebPage {
  /** Where the page ended up (after redirects and navigation): always a public https URL. */
  url: string;
  title: string;
  /** Visible text, whitespace collapsed, at most WEB_CAPTURE_LIMITS.text characters plus the cut note. */
  text: string;
  /** Characters of visible text left out (0 when none was cut). */
  textCut: number;
  /** At most WEB_CAPTURE_LIMITS.links absolute https links, the first of each href. */
  links: Array<{ text: string; href: string }>;
  /** Links left out beyond the limit. */
  linksCut: number;
}

export type CaptureOutcome =
  | { ok: true; png: Buffer; width: number; height: number; page?: RawWebPage }
  /** `refused`: the page went to another origin; `message` says so (it never echoes page content). */
  | { ok: false; reason: 'refused' | 'timeout' | 'error'; message: string };

/** Renders one loopback page in a hidden window and returns a PNG (electron-platform.ts). */
export type CapturePageFn = (req: CaptureRequest, signal?: AbortSignal) => Promise<CaptureOutcome>;

export type CaptureTelemetryOutcome = 'ok' | 'refused' | 'timeout' | 'error';
/** What was captured: a page of the agent's dev server (`capture_page`), of its own design (`artifact_capture`) or of the web (`web_capture`). */
export type CaptureSource = 'dev-server' | 'artifact' | 'web';

export interface PageCaptureOptions {
  /** `<app-data>`: evidence goes to `<app-data>/agents/<id>/evidence/`. */
  appDataDir: string;
  /** None in web mode and plain-Node runs: `capture_page` is not offered. */
  render?: CapturePageFn;
  /** Renders an `oide-artifact://` page (desktop only); with `artifactPage`, `artifact_capture` is offered. */
  renderArtifact?: CapturePageFn;
  /**
   * The `oide-artifact://` URL of a page of this agent's own design (the entry when `page` is left out).
   * Throws with a reason the agent can act on (not a design's artifact agent, not a page of it).
   */
  artifactPage?: (agentId: string, page?: string) => Promise<string>;
  /** Renders a public https page in the research window (the desktop, or a web server's sandboxed Chromium); with `isResearch`, `web_capture` is offered. */
  renderWeb?: CapturePageFn;
  /** True for a research agent (ADR 0056): the only agents that may open a public page. */
  isResearch?: (agentId: string) => boolean;
  /** Evidence ids on the agent's current review: never pruned. */
  keep?: (agentId: string) => readonly string[];
  track?: (outcome: CaptureTelemetryOutcome, source: CaptureSource) => void;
  log?: { warn(msg: string, err?: unknown): void };
  /** Tests: a fixed id source. */
  newId?: () => string;
}

const AGENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
/** Screenshots kept per agent; the oldest go first (a review names at most 10, usually the latest). */
export const MAX_KEPT_PER_AGENT = 100;
const STORED_PNG = /^ev-[a-f0-9]{24}\.png$/;
const PNG_HEADER = 24;

/** Width and height from a PNG's IHDR chunk (bytes 16-23), or undefined when it is not one. */
export function pngSize(buf: Uint8Array): { width: number; height: number } | undefined {
  if (!matchesImageExt('png', buf) || buf.length < PNG_HEADER) return undefined;
  // IHDR must be the first chunk: length 13, then "IHDR".
  if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) return undefined;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

interface StoredMeta {
  caption: string;
  width: number;
  height: number;
  /** The CSS width the page was rendered at (the PNG's own width can differ: display scale, fit to the size limit). */
  pageWidth?: number;
  createdAt: number;
  /** `web_capture`: what the page showed beside the image. */
  page?: WebPage;
}

/** Whitespace runs as one space, blank-line runs as one line break. */
function collapse(s: string): string {
  return s
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim();
}

/**
 * The text side of a public page, cut to WEB_CAPTURE_LIMITS: the final URL (the requested one when the
 * page's own is not a public https URL), the title, the visible text with a note when it was cut, and
 * the first WEB_CAPTURE_LIMITS.links distinct absolute https links (no credentials) with their text.
 */
export function cleanWebPage(raw: RawWebPage | undefined, requested: string): WebPage {
  const finalUrl = typeof raw?.url === 'string' && publicPageUrl(raw.url).ok ? raw.url : requested;
  const title = typeof raw?.title === 'string' ? collapse(raw.title).replace(/\n/g, ' ').slice(0, WEB_CAPTURE_LIMITS.title) : '';
  const all = typeof raw?.text === 'string' ? collapse(raw.text) : '';
  const text = all.slice(0, WEB_CAPTURE_LIMITS.text);
  const links: WebPage['links'] = [];
  const seen = new Set<string>();
  let linksCut = 0;
  for (const l of Array.isArray(raw?.links) ? (raw.links as unknown[]) : []) {
    if (!l || typeof l !== 'object') continue;
    const href = (l as { href?: unknown }).href;
    if (typeof href !== 'string' || href.length > WEB_CAPTURE_LIMITS.url) continue;
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || u.username || u.password) continue;
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    if (links.length >= WEB_CAPTURE_LIMITS.links) {
      linksCut++;
      continue;
    }
    const t = (l as { text?: unknown }).text;
    links.push({ text: typeof t === 'string' ? collapse(t).replace(/\n/g, ' ').slice(0, WEB_CAPTURE_LIMITS.linkText) : '', href: u.href });
  }
  const textCut = all.length - text.length;
  return { url: finalUrl, title, text: textCut ? `${text}\n[oIDE cut the text here: ${textCut} more characters on the page. Capture a more specific page to read them.]` : text, textCut, links, linksCut };
}

export class PageCaptureService {
  /** Captures per agent since its last turn ended. */
  private readonly turnCount = new Map<string, number>();
  /** One capture at a time: each is a whole renderer process. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: PageCaptureOptions) {}

  /** True when this oIDE can capture pages (the desktop app). */
  get available(): boolean {
    return !!this.o.render;
  }

  /** The agent ended a turn (a `result` event): its per-turn count starts again. */
  endTurn(agentId: string): void {
    this.turnCount.delete(agentId);
  }

  /** The agent left (archived or removed): forget its count. Its folder is removed with its MCP registration. */
  forget(agentId: string): void {
    this.turnCount.delete(agentId);
  }

  /** True when this oIDE can capture pages of a design (the desktop app). */
  get artifactsAvailable(): boolean {
    return !!this.o.renderArtifact && !!this.o.artifactPage;
  }

  /** True when this oIDE can open public pages for research agents (the desktop app, or a web server with a sandboxed Chromium). */
  get webAvailable(): boolean {
    return !!this.o.renderWeb && !!this.o.isResearch;
  }

  /** True when `agentId` may call `web_capture`: a research agent, where this oIDE can open public pages. */
  mayCaptureWeb(agentId: string): boolean {
    try {
      return this.webAvailable && this.o.isResearch!(agentId) === true;
    } catch {
      return false;
    }
  }

  /** A capture the MCP server refused before it reached main (not a loopback URL, not a safe page path). */
  refused(source: CaptureSource = 'dev-server'): void {
    this.track('refused', source);
  }

  /**
   * Render, check and store one page. Throws with a sentence the agent can act on; never with page
   * content. The id is new and random; the PNG is returned for the tool's image content.
   */
  async capture(agentId: string, input: { url: string; width?: number; height?: number; fullPage?: boolean; caption?: string }, signal?: AbortSignal): Promise<{ id: string; png: Buffer; width: number; height: number; caption: string }> {
    const render = this.o.render;
    if (!render) throw new Error('Capturing pages is not available here.');
    const url = loopbackPageUrl(input.url);
    if (!url.ok) {
      this.track('refused', 'dev-server');
      throw new Error(url.reason);
    }
    return this.run(agentId, url.url.href, input, render, 'dev-server', signal);
  }

  /**
   * `artifact_capture`: render a page of the agent's own design. The URL comes from `artifactPage`,
   * which finds the artifact from the agent id alone; the agent gives only a file path.
   */
  async captureArtifact(agentId: string, input: { page?: string; width?: number; height?: number; fullPage?: boolean }, signal?: AbortSignal): Promise<{ id: string; png: Buffer; width: number; height: number; caption: string }> {
    const render = this.o.renderArtifact;
    const pageOf = this.o.artifactPage;
    if (!render || !pageOf) throw new Error('Capturing designs is not available here.');
    this.dirOf(agentId);
    let url: string;
    try {
      url = await pageOf(agentId, input.page);
    } catch (err) {
      this.track('refused', 'artifact');
      throw err;
    }
    return this.run(agentId, url, { ...input, caption: input.page ?? '' }, render, 'artifact', signal);
  }

  /**
   * `web_capture` (ADR 0062): a research agent opens a public https page. The URL is checked again here
   * (`publicPageUrl`); the research window checks every navigation and the research proxy every address.
   * Returns the PNG and the page's text side (`cleanWebPage`); never logs or tracks the URL.
   */
  async captureWeb(agentId: string, input: { url: string; width?: number; height?: number; fullPage?: boolean }, signal?: AbortSignal): Promise<{ id: string; png: Buffer; width: number; height: number; caption: string; page: WebPage }> {
    const render = this.o.renderWeb;
    if (!render || !this.o.isResearch) throw new Error('Opening web pages is not available here.');
    this.dirOf(agentId);
    if (!this.mayCaptureWeb(agentId)) {
      this.track('refused', 'web');
      throw new Error('web_capture is only for the research agent of an oIDE research record.');
    }
    const url = publicPageUrl(input.url);
    if (!url.ok) {
      this.track('refused', 'web');
      throw new Error(url.reason);
    }
    const out = await this.run(agentId, url.url.href, input, render, 'web', signal);
    return { ...out, page: out.page! };
  }

  private async run(
    agentId: string,
    url: string,
    input: { width?: number; height?: number; fullPage?: boolean; caption?: string },
    render: CapturePageFn,
    source: CaptureSource,
    signal?: AbortSignal,
  ): Promise<{ id: string; png: Buffer; width: number; height: number; caption: string; page?: WebPage }> {
    const dir = this.dirOf(agentId);
    const used = this.turnCount.get(agentId) ?? 0;
    if (used >= EVIDENCE_LIMITS.perTurn) {
      this.track('refused', source);
      throw new Error(`You already made ${EVIDENCE_LIMITS.perTurn} captures this turn, the most oIDE takes. Use the ones you have.`);
    }
    this.turnCount.set(agentId, used + 1);
    const req: CaptureRequest = {
      url,
      width: clamp(input.width ?? EVIDENCE_LIMITS.defaultWidth, EVIDENCE_LIMITS.minWidth, EVIDENCE_LIMITS.maxWidth),
      height: clamp(input.height ?? EVIDENCE_LIMITS.defaultHeight, EVIDENCE_LIMITS.minHeight, EVIDENCE_LIMITS.maxHeight),
      fullPage: input.fullPage === true,
    };
    let out: CaptureOutcome;
    try {
      out = await this.enqueue(() => (signal?.aborted ? Promise.resolve<CaptureOutcome>({ ok: false, reason: 'error', message: 'The capture was cancelled.' }) : render(req, signal)));
    } catch (err) {
      this.o.log?.warn('page capture failed', err);
      out = { ok: false, reason: 'error', message: 'The page could not be captured.' };
    }
    if (!out.ok) {
      this.track(out.reason, source);
      throw new Error(out.message);
    }
    const size = pngSize(out.png);
    if (!size || size.width > EVIDENCE_LIMITS.maxWidth || size.height > EVIDENCE_LIMITS.maxHeight) {
      this.track('error', source);
      throw new Error('The capture did not produce a valid image.');
    }
    const id = this.o.newId?.() ?? `ev-${randomBytes(12).toString('hex')}`;
    if (!EvidenceId.safeParse(id).success) throw new Error('Internal error: bad evidence id');
    const page = source === 'web' ? cleanWebPage(out.page, url) : undefined;
    const caption = (page ? page.title || page.url : (input.caption ?? '')).slice(0, EVIDENCE_LIMITS.caption);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}.png`), out.png, { mode: 0o600 });
      const meta: StoredMeta = { caption, width: size.width, height: size.height, pageWidth: req.width, createdAt: Date.now(), ...(page ? { page } : {}) };
      await writeFile(join(dir, `${id}.json`), JSON.stringify(meta), { mode: 0o600 });
    } catch (err) {
      this.o.log?.warn('could not store a page capture', err);
      this.track('error', source);
      throw new Error('oIDE could not store the capture.', { cause: err });
    }
    await this.prune(dir, new Set([id, ...(this.o.keep?.(agentId) ?? [])]));
    this.track('ok', source);
    return { id, png: out.png, width: size.width, height: size.height, caption, ...(page ? { page } : {}) };
  }

  /**
   * The evidence of a review: every id must be a capture this agent made (its own folder). Throws and
   * names the unknown ones. An empty caption takes the caption given at capture time.
   */
  async checkEvidence(agentId: string, evidence: ReadonlyArray<{ id: string; caption?: string }>): Promise<ReviewEvidence[]> {
    const dir = this.dirOf(agentId);
    const seen = new Set<string>();
    const out: ReviewEvidence[] = [];
    const unknown: string[] = [];
    for (const e of evidence) {
      if (!EvidenceId.safeParse(e.id).success || !(await isFile(join(dir, `${e.id}.png`)))) {
        unknown.push(e.id);
        continue;
      }
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const caption = e.caption?.trim() ? e.caption.trim() : ((await this.meta(dir, e.id))?.caption ?? '');
      out.push({ id: e.id, caption: caption.slice(0, EVIDENCE_LIMITS.caption) });
    }
    if (unknown.length) {
      const shown = unknown.slice(0, 5).map((id) => JSON.stringify(id.slice(0, 40))).join(', ');
      throw new Error(`oIDE does not know ${unknown.length === 1 ? 'this evidence id' : 'these evidence ids'}: ${shown}${unknown.length > 5 ? ' and more' : ''}. Only captures you made yourself with capture_page count.`);
    }
    return out.slice(0, EVIDENCE_LIMITS.perReview);
  }

  /** One screenshot of the agent, checked as a PNG, or undefined when it is not (or no longer) there. */
  async read(agentId: string, id: string): Promise<{ png: Buffer; width: number; height: number; pageWidth?: number } | undefined> {
    if (!EvidenceId.safeParse(id).success) return undefined;
    const dir = this.dirOf(agentId);
    const png = await readFile(join(dir, `${id}.png`)).catch(() => undefined);
    if (!png) return undefined;
    const size = pngSize(png);
    if (!size) return undefined;
    // The CSS width it was rendered at, when its metadata says so (a number within the capture limits).
    const w = (await this.meta(dir, id))?.pageWidth;
    const pageWidth = typeof w === 'number' && Number.isInteger(w) && w >= EVIDENCE_LIMITS.minWidth && w <= EVIDENCE_LIMITS.maxWidth ? w : undefined;
    return { png, ...size, ...(pageWidth ? { pageWidth } : {}) };
  }

  /**
   * The screenshots of a review as image attachments for the reviewer's first message, in order,
   * within the attachment limits (per image and in total). Missing or oversized ones are left out.
   */
  async attachments(agentId: string, evidence: readonly ReviewEvidence[], limits: { imageBytes: number; imagesTotalBytes: number; count: number }): Promise<Array<{ evidence: ReviewEvidence; image: ImageAttachment; width: number }>> {
    const out: Array<{ evidence: ReviewEvidence; image: ImageAttachment; width: number }> = [];
    let total = 0;
    for (const e of evidence) {
      if (out.length >= limits.count) break;
      const shot = await this.read(agentId, e.id);
      if (!shot || shot.png.length > limits.imageBytes || total + shot.png.length > limits.imagesTotalBytes) continue;
      total += shot.png.length;
      out.push({ evidence: e, image: { kind: 'image', mediaType: 'image/png', dataBase64: shot.png.toString('base64'), name: `screenshot-${out.length + 1}.png` }, width: shot.pageWidth ?? shot.width });
    }
    return out;
  }

  /**
   * Keep the newest MAX_KEPT_PER_AGENT captures of an agent, so a long-lived agent cannot fill the disk.
   * Ids in `keep` (the new capture, those on the current review) are never removed.
   */
  private async prune(dir: string, keep: ReadonlySet<string>): Promise<void> {
    const pngs = (await readdir(dir).catch(() => [] as string[])).filter((n) => STORED_PNG.test(n));
    if (pngs.length <= MAX_KEPT_PER_AGENT) return;
    const removable = pngs.filter((n) => !keep.has(n.slice(0, -'.png'.length)));
    const aged = await Promise.all(removable.map(async (n) => ({ n, t: (await stat(join(dir, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
    aged.sort((a, b) => a.t - b.t);
    for (const { n } of aged.slice(0, pngs.length - MAX_KEPT_PER_AGENT)) {
      await rm(join(dir, n), { force: true }).catch(() => undefined);
      await rm(join(dir, n.replace(/png$/, 'json')), { force: true }).catch(() => undefined);
    }
  }

  private dirOf(agentId: string): string {
    if (!AGENT_ID.test(agentId) || agentId === '.' || agentId === '..') throw new Error('Unknown agent');
    return join(this.o.appDataDir, 'agents', agentId, 'evidence');
  }

  private async meta(dir: string, id: string): Promise<StoredMeta | undefined> {
    try {
      const raw = JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')) as Partial<StoredMeta>;
      return typeof raw.caption === 'string' ? (raw as StoredMeta) : undefined;
    } catch {
      return undefined;
    }
  }

  private track(outcome: CaptureTelemetryOutcome, source: CaptureSource): void {
    try {
      this.o.track?.(outcome, source);
    } catch {
      // Telemetry never breaks a capture.
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(n) ? n : min)));
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() ?? false;
}
