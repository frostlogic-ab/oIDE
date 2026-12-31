import { z } from 'zod';

/**
 * Evidence in the gate (ADR 0041): screenshots of the running app. An agent captures a page of its
 * local dev server with `mcp__oide__capture_page` (desktop only), and hands the captures it wants the
 * user and the reviewer to see to `submit_for_review` as `evidence`. Images stay on disk in the
 * agent's folder (`<app-data>/agents/<id>/evidence/`); a review carries ids and captions only.
 */
export const EVIDENCE_LIMITS = {
  /** Screenshots on one review. */
  perReview: 10,
  /** Captures one agent may make in one turn. */
  perTurn: 20,
  /** Characters of one caption. */
  caption: 300,
  /** Longest URL `capture_page` takes. */
  url: 2048,
  /** Page size (CSS pixels) a capture renders at by default. */
  defaultWidth: 1280,
  defaultHeight: 800,
  /** Smallest and largest page size, and the largest image (pixels). */
  minWidth: 200,
  minHeight: 200,
  maxWidth: 2000,
  maxHeight: 8000,
  /** Time to load and settle one page. */
  timeoutMs: 15_000,
} as const;

/** `ev-` and 24 hex characters: random, made in main, safe as a file name. */
export const EvidenceId = z.string().regex(/^ev-[a-f0-9]{24}$/, 'Not an evidence id from capture_page');
export type EvidenceId = z.infer<typeof EvidenceId>;

/** One screenshot on a review: its id and the caption the agent gave (untrusted text). */
export const ReviewEvidence = z.object({
  id: EvidenceId,
  caption: z.string().max(EVIDENCE_LIMITS.caption).default(''),
});
export type ReviewEvidence = z.infer<typeof ReviewEvidence>;

/** The image of one screenshot, for the renderer (`review.evidence`). Main checks the PNG before it sends it. */
export const EvidenceImage = z.object({
  mediaType: z.literal('image/png'),
  dataBase64: z.string().min(4),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  /**
   * The width in CSS pixels the page was rendered at (what `capture_page` was asked for). The PNG can be
   * wider (a display scaled above 100%) or narrower (scaled down to fit the size limit). Missing for
   * captures stored before it was kept.
   */
  pageWidth: z.number().int().positive().optional(),
});
export type EvidenceImage = z.infer<typeof EvidenceImage>;

/** Hosts `capture_page` opens: loopback only, as the URL parser writes them. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);
/** `http://<loopback host>:<port>` then a path, query, fragment or nothing; the host written as it is (no 127.1, no credentials). */
const LOOPBACK_URL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?=[/?#]|$)/i;

/**
 * The URL `capture_page` may open, or why not: `http://localhost`, `http://127.0.0.1` or
 * `http://[::1]` with an explicit port (1 to 65535), nothing else (no https, no other host, no
 * user name or password). Checked in oIDE's MCP server and again in main.
 */
export function loopbackPageUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const refused = (why: string) => ({ ok: false as const, reason: `${why} capture_page opens only http://localhost, http://127.0.0.1 or http://[::1] with a port, such as http://localhost:5173/settings.` });
  const s = raw.trim();
  if (!s || s.length > EVIDENCE_LIMITS.url) return refused('The URL is empty or too long.');
  const m = LOOPBACK_URL.exec(s);
  if (!m) return refused('This URL is not a local page.');
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return refused('This URL does not parse.');
  }
  const port = Number(m[2]);
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password) return refused('This URL is not a local page.');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return refused('The port is not valid.');
  return { ok: true, url };
}

/**
 * `web_capture` (research agents only, ADR 0062): a public web page rendered in a hidden window with a
 * session of its own whose every connection goes through main's research proxy (research.md › The browser).
 */
export const WEB_CAPTURE_LIMITS = {
  /** Longest URL `web_capture` takes. */
  url: 2000,
  /** Characters of the page title handed back. */
  title: 300,
  /** Characters of the visible text handed back (whitespace collapsed); the rest is cut with a note. */
  text: 20_000,
  /** Links handed back (text and absolute https href). */
  links: 100,
  /** Characters of one link's text. */
  linkText: 200,
  /** Time to load and settle one page. */
  timeoutMs: 20_000,
} as const;

/**
 * `web_read` (the web-reading subagents of a research agent only, ADR 0072): the words of a public web page, read by main
 * without a browser (research.md › The reader).
 */
export const WEB_READ_LIMITS = {
  /** Characters of the page in one answer; one outside ASCII counts double, as it costs a model more. */
  part: 20_000,
  /** Characters of the text to look for. */
  find: 200,
  /** Places one `find` shows. */
  places: 10,
  /** Characters shown before and after each place. */
  around: 300,
  /** Characters of the page's title handed back. */
  title: 300,
  /** Bytes of a page oIDE reads, unpacked. */
  bytes: 5_000_000,
  /** Characters of a page's text oIDE keeps. */
  text: 1_000_000,
  redirects: 10,
  /** Time for one page, redirects included. */
  timeoutMs: 30_000,
  /** Bytes of a PDF; a larger one is not read at all, since a PDF cut short is worth nothing. */
  pdfBytes: 25_000_000,
  /** Pages of a PDF read, from the first. */
  pdfPages: 1000,
  /** Characters of a PDF's text oIDE keeps: a standard of a thousand pages has more than two million. */
  pdfText: 3_000_000,
  /** Time for reading a PDF once it is here, in a process of its own (main/pdf/). */
  pdfMs: 30_000,
  /** Bytes of memory that process may take. */
  pdfMemory: 1_000_000_000,
  /** Pages, parts and searches in one turn of the research agent, all its subagents together. */
  perTurn: 200,
} as const;

/** How a `web_read` ended (telemetry `web_page_read`). */
export const WebReadOutcome = z.enum(['ok', 'little_text', 'unsupported', 'refused', 'not_found', 'sign_in', 'blocked', 'redirects', 'timeout', 'unreachable', 'site_error', 'error', 'too_large', 'damaged', 'encrypted', 'scanned', 'too_costly']);
export type WebReadOutcome = z.infer<typeof WebReadOutcome>;

/** What a `web_read` read; `page` too when it ended before that was known. */
export const WebReadKind = z.enum(['page', 'pdf']);
export type WebReadKind = z.infer<typeof WebReadKind>;

/** Host names that never name a public site: this computer and local-network suffixes. */
const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.localdomain'] as const;
/** A DNS host name as the URL parser writes it (lower case, punycode): two labels at least, letters, digits and hyphens. */
const DNS_HOST = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

/**
 * The URL `web_capture` or `web_read` may open, or why not: https only, on the default port, with no user name or
 * password, on a DNS host name (no IP literal, no `localhost`, no single-label name, no `.local`,
 * `.internal`, `.lan` or `.home.arpa`), at most WEB_CAPTURE_LIMITS.url characters. Checked in oIDE's
 * MCP server, again in main, and on every navigation or redirect of the page. Where the name resolves to is
 * checked with the connection (the research proxy, web-read.ts): any address that is not public is refused.
 */
export function publicPageUrl(raw: string, tool: 'web_capture' | 'web_read' = 'web_capture'): { ok: true; url: URL } | { ok: false; reason: string } {
  const refused = (why: string) => ({
    ok: false as const,
    reason: `${why} ${tool} opens only public https pages by their host name, such as https://example.com/pricing (no port, user name or IP address, nothing on this computer or the local network).`,
  });
  const s = raw.trim();
  if (!s || s.length > WEB_CAPTURE_LIMITS.url) return refused('The URL is empty or too long.');
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return refused('This URL does not parse.');
  }
  if (url.protocol !== 'https:') return refused('This URL is not https.');
  if (url.port !== '') return refused('This URL names a port.');
  if (url.username || url.password) return refused('This URL carries a user name or password.');
  const host = url.hostname.toLowerCase();
  if (host.startsWith('[') || /^[0-9.]+$/.test(host) || /\.[0-9]+$/.test(host)) return refused('This URL names an IP address.');
  if (host === 'localhost' || LOCAL_HOST_SUFFIXES.some((x) => host.endsWith(x))) return refused('This URL names this computer or the local network.');
  if (!DNS_HOST.test(host)) return refused('This URL does not name a public host.');
  return { ok: true, url };
}

/**
 * Whether a navigation or redirect of a capture stays where it started: same scheme, host and port
 * as the first URL. Anything else (another site, another port, `about:`, `data:`, `file:`) is cut off.
 */
export function sameCaptureOrigin(first: URL | string, next: string): boolean {
  try {
    const a = typeof first === 'string' ? new URL(first) : first;
    const b = new URL(next);
    return b.protocol === 'http:' && b.origin === a.origin;
  } catch {
    return false;
  }
}

/** "3 screenshots" (Wall tile, Review). */
export function screenshotsLabel(n: number): string {
  return `${n} screenshot${n === 1 ? '' : 's'}`;
}

/**
 * Review › Compare with design (ADR 0041, amendment "Review compares with the design"): a design linked on the agent's board
 * card (kanban-boards.md › Designs), as `review.designs` lists it. `available`: a design the card's
 * project may see, with its title and current version; `deleted`: the link names an artifact that is
 * gone; `hidden`: it is no longer a design the board's project may see (another project, a repo design
 * of an untrusted project, or not a design). Only `available` ones can be rendered.
 */
export const ReviewDesign = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('available'),
    id: z.string().min(1).max(128),
    title: z.string().max(500),
    version: z.number().int().nonnegative(),
    /** Its pages: the entry first, then the other .html and .svg files of its current version (at most 50). */
    pages: z.array(z.string().max(512)).max(50),
  }),
  z.object({ status: z.enum(['deleted', 'hidden']), id: z.string().min(1).max(128) }),
]);
export type ReviewDesign = z.infer<typeof ReviewDesign>;

/**
 * The design page a caption names (the builder captions each screenshot with the page it matches), or
 * undefined: the longest of `pages` written whole in the caption, else the one whose file name is.
 * Review › Compare with design and the reviewer's design renders both pick the page this way.
 */
export function pageFromCaption(caption: string, pages: readonly string[]): string | undefined {
  const named = (p: string) => {
    let from = 0;
    for (let i = caption.indexOf(p, from); i >= 0; i = caption.indexOf(p, from)) {
      const before = caption[i - 1] ?? ' ';
      const after = caption[i + p.length] ?? ' ';
      if (!/[\w./-]/.test(before) && !/[\w/-]/.test(after)) return true;
      from = i + 1;
    }
    return false;
  };
  const whole = [...pages].sort((a, b) => b.length - a.length).find(named);
  if (whole) return whole;
  const byName = pages.filter((p) => p.includes('/') && named(p.slice(p.lastIndexOf('/') + 1)));
  return byName.length === 1 ? byName[0] : undefined;
}

/** The design rendered at a width (`review.designShot`): the PNG and the design version it shows. */
export const DesignShot = EvidenceImage.extend({ version: z.number().int().nonnegative() });
export type DesignShot = z.infer<typeof DesignShot>;

/** How Compare with design shows the two images (telemetry `review_design_compare_opened.mode`). */
export const DesignCompareMode = z.enum(['side_by_side', 'overlay']);
export type DesignCompareMode = z.infer<typeof DesignCompareMode>;
