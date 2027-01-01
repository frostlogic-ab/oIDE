import { promises as dns } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import type { Duplex, Readable } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { WebReadInput, WebReadResult } from '@oide/mcp-server';
import { publicPageUrl, WEB_READ_LIMITS, type WebReadKind, type WebReadOutcome } from '@oide/protocol';
import type { PdfText } from '../pdf/pdf-messages.js';
import { type ForkPdfHelper, type PdfFailure, PdfReadError, readPdf } from '../pdf/pdf-process.js';
import { isPublicAddress, type ResolvedAddress } from '../security/research-proxy.js';
import { visible } from './visible.js';
import { dayOf, PageTooComplex, pageText } from './web-read-text.js';

/**
 * `web_read` (ADR 0072, security.md › Web reader): a subagent of a research agent reads a public web page word for word.
 * No browser: main sends one GET, follows redirects itself and turns the answer into Markdown (web-read-text.ts).
 *
 * - Public https pages only (`publicPageUrl`), and only when every address of the host is public. The connection goes to
 *   the addresses that were checked, with no second lookup. Each redirect is checked the same way.
 * - Nothing of the person's is sent: no cookies, no sign-in, no proxy. Cookies a site sets live until the call ends.
 * - A PDF is parsed in a process of its own, never in main (main/pdf/).
 * - A page read for one call is kept until the agent's turn ends, so that its parts and `find` fit together.
 *
 * Neither the URL nor anything of the page reaches telemetry or logs.
 */

export type WebReadHow = 'page' | 'part' | 'find';

type Limits = Record<'bytes' | 'text' | 'timeoutMs' | 'perTurn' | 'pdfBytes' | 'pdfPages' | 'pdfText' | 'pdfMs' | 'pdfMemory', number>;

export interface WebReadOptions {
  /** True for a research agent (ADR 0056). */
  isResearch(agentId: string): boolean;
  track?(outcome: WebReadOutcome, how: WebReadHow, kind: WebReadKind): void;
  /** Starts the process that parses a PDF. None: PDFs are refused as not readable. */
  forkPdf?: ForkPdfHelper;
  log?: { warn(...a: unknown[]): void };
  /** Every address of a host name. Default: the system resolver. */
  lookup?(host: string): Promise<ResolvedAddress[]>;
  /** Opens the connection to one of the checked `addresses`. Default: TLS on port 443, with the certificate checked for `host`. */
  connect?(host: string, addresses: ResolvedAddress[]): Duplex;
  limits?: Partial<Limits>;
  now?(): Date;
}

/** Says what happened and what to try next. Never holds words of the page, nor its address. */
export class WebReadError extends Error {
  constructor(
    readonly outcome: WebReadOutcome | 'cancelled',
    message: string,
    readonly kind: WebReadKind = 'page',
  ) {
    super(message);
  }
}

const OTHERWISE = 'Try WebFetch, or find another source with WebSearch.';
/** WebFetch hands over a PDF's bytes, not its words. */
const NOT_THIS_PDF = 'Look for the same content as a web page or in another file with WebSearch; WebFetch does not read PDFs.';
const SEEN = 'If you have web_capture, it shows the page as a person sees it.';

/** Pages kept for `from` and `find`, over all agents. */
const MAX_KEPT = 20;
/** Characters of all kept pages together; the last one stays in any case. */
const MAX_KEPT_TEXT = 20_000_000;
/** Pages read at once; the rest wait their turn. */
const MAX_AT_ONCE = 8;
/** PDFs parsed at once: each has a process of its own, which can take a lot of memory. */
const MAX_PDFS_AT_ONCE = 2;
/** Less than this from a page with scripts: they may draw the rest. */
const LITTLE_TEXT = 200;
/** With more than this before a page's main part, the answer says where that part starts. */
const LONG_MENU = 1000;
const HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,text/markdown;q=0.9,text/plain;q=0.9,application/json;q=0.8,application/xml;q=0.8,*/*;q=0.5',
  'accept-encoding': 'gzip, deflate, br',
  // Honest about what it is; nothing about the person.
  'user-agent': 'Mozilla/5.0 (compatible; oIDE-web-read; +https://github.com/frostlogic-ab/oIDE)',
};

interface Page extends Pick<WebReadResult, 'url' | 'title' | 'status' | 'published' | 'modified' | 'served' | 'readOn' | 'notes'> {
  text: string;
  marks: number[];
  outcome: 'ok' | 'little_text';
  /** `starts`: where each page that was read starts in `text`, and its number, in order. */
  pdf?: { count: number; starts: Array<{ at: number; page: number }> };
}

/** A PDF that arrived and is not parsed yet. */
interface PdfFile extends Pick<Page, 'url' | 'status' | 'served' | 'readOn'> {
  pdf: Buffer;
}

const systemLookup = (host: string): Promise<ResolvedAddress[]> => dns.lookup(host, { all: true, verbatim: true });

/** TLS to one of `addresses`, for `host`. `to`: tests. */
export function tlsTo(host: string, addresses: ResolvedAddress[], to: { port?: number; ca?: string } = {}): Duplex {
  return tlsConnect({
    host,
    port: to.port ?? 443,
    servername: host,
    rejectUnauthorized: true,
    ALPNProtocols: ['http/1.1'],
    ...(to.ca ? { ca: to.ca } : {}),
    // The checked addresses instead of a second lookup, which could answer something else.
    lookup: (_host, opts, done) => (opts.all ? done(null, addresses) : done(null, addresses[0]!.address, addresses[0]!.family)),
  });
}

export class WebReadService {
  /** Calls per agent since its last turn ended. */
  private readonly turnCount = new Map<string, number>();
  /** By agent and the URL it asked for, the one used last at the end. */
  private readonly kept = new Map<string, Page>();
  private readonly loading = new Places(MAX_AT_ONCE);
  private readonly parsing = new Places(MAX_PDFS_AT_ONCE);
  private readonly limits: Limits;

  constructor(private readonly o: WebReadOptions) {
    this.limits = { ...WEB_READ_LIMITS, ...o.limits };
  }

  mayRead(agentId: string): boolean {
    return this.o.isResearch(agentId);
  }

  /** The agent's turn ended, or it left: its count starts again and its pages go. */
  endTurn(agentId: string): void {
    this.turnCount.delete(agentId);
    for (const k of this.kept.keys()) if (k.startsWith(`${agentId}\n`)) this.kept.delete(k);
  }

  /** The MCP server refused a call before it reached main. */
  refused(input?: WebReadInput): void {
    this.o.track?.('refused', howOf(input), 'page');
  }

  async read(agentId: string, input: WebReadInput, signal?: AbortSignal): Promise<WebReadResult> {
    try {
      const page = await this.page(agentId, input, signal);
      const result = await answer(page, input, signal);
      this.o.track?.(page.outcome, howOf(input), page.pdf ? 'pdf' : 'page');
      return result;
    } catch (e) {
      const err = e instanceof WebReadError ? e : new WebReadError('error', `oIDE could not read this page. ${OTHERWISE}`);
      if (err.outcome !== 'cancelled') this.o.track?.(err.outcome, howOf(input), err.kind);
      throw err;
    }
  }

  private async page(agentId: string, input: WebReadInput, signal?: AbortSignal): Promise<Page> {
    if (!this.mayRead(agentId)) throw new WebReadError('refused', 'web_read is only for the subagents of a research agent.');
    const url = publicPageUrl(input.url, 'web_read');
    if (!url.ok) throw new WebReadError('refused', url.reason);
    const used = this.turnCount.get(agentId) ?? 0;
    if (used >= this.limits.perTurn) throw new WebReadError('refused', `web_read was already called ${this.limits.perTurn} times this turn, the most oIDE allows. Work with what you have and report what is missing.`);
    this.turnCount.set(agentId, used + 1);

    url.url.hash = '';
    const key = `${agentId}\n${url.url.href}`;
    const kept = this.kept.get(key);
    // From the top it is read anew.
    const page = kept && (input.from || input.find) ? kept : await this.load(url.url, signal);
    this.kept.delete(key);
    this.kept.set(key, page);
    let text = 0;
    for (const p of this.kept.values()) text += p.text.length;
    for (const [k, p] of this.kept) {
      if (k === key || (this.kept.size <= MAX_KEPT && text <= MAX_KEPT_TEXT)) break;
      this.kept.delete(k);
      text -= p.text.length;
    }
    return page;
  }

  private async load(url: URL, signal?: AbortSignal): Promise<Page> {
    const got = await this.loading.run(() => this.fetch(url, signal), signal);
    return Buffer.isBuffer(got.pdf) ? this.parsing.run(() => this.parse(got as PdfFile, signal), signal) : (got as Page);
  }

  private async parse({ pdf, ...about }: PdfFile, signal?: AbortSignal): Promise<Page> {
    const { pdfMs: ms, pdfPages: pages, pdfMemory: memory, pdfText: text } = this.limits;
    try {
      const read = await readPdf(pdf, { fork: this.o.forkPdf!, limits: { ms, pages, text, memory }, ...(signal ? { signal } : {}), ...(this.o.log ? { log: this.o.log } : {}) });
      return { ...about, ...pdfPage(read, text), ...(read.modified ? { served: undefined } : {}) };
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      if (e instanceof PdfReadError) throw pdfError(e.why, ms);
      throw e;
    }
  }

  /** Read one page within the time limit, redirects included. */
  private async fetch(first: URL, outer?: AbortSignal): Promise<Page | PdfFile> {
    const timeout = AbortSignal.timeout(this.limits.timeoutMs);
    const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
    const cookies = new Cookies();
    let url = first;
    try {
      for (let hops = 0; ; hops++) {
        const res = await this.get(url, cookies, signal);
        try {
          const status = res.statusCode ?? 0;
          cookies.take(url, res.headers['set-cookie']);
          if (![301, 302, 303, 307, 308].includes(status)) {
            refuseStatus(status, res.headers);
            return await this.readPage(url, status, res, signal);
          }
          if (hops >= WEB_READ_LIMITS.redirects) throw new WebReadError('redirects', `The site redirected more than ${WEB_READ_LIMITS.redirects} times, so oIDE stopped. It may want a sign-in or a browser. ${OTHERWISE}`);
          url = redirectTo(url, res.headers.location);
        } finally {
          res.destroy();
        }
      }
    } catch (e) {
      if (e instanceof WebReadError) throw e;
      if (outer?.aborted) throw cancelled();
      if (timeout.aborted) throw new WebReadError('timeout', `The page did not come within ${Math.round(this.limits.timeoutMs / 1000)} seconds. ${OTHERWISE}`);
      if (e instanceof PageTooComplex) throw new WebReadError('error', `This page is built in a way that oIDE does not read (too deep or too many elements). ${SEEN} ${OTHERWISE}`);
      throw connectionError(e);
    }
  }

  /** One GET, to an address that was checked. */
  private async get(url: URL, cookies: Cookies, signal: AbortSignal): Promise<IncomingMessage> {
    signal.throwIfAborted();
    const host = url.hostname;
    const addresses = await orAborted((this.o.lookup ?? systemLookup)(host).catch(() => [] as ResolvedAddress[]), signal);
    if (!addresses.length) throw new WebReadError('unreachable', 'The host name does not resolve: there may be no such site. Check the address, or find the page with WebSearch.');
    // A name with one public and one private address is refused whole.
    if (!addresses.every((a) => isPublicAddress(a.address))) throw new WebReadError('refused', 'oIDE refused to connect: this host name points to an address that is not public (this computer or a local network).');
    const cookie = cookies.for(url);
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        method: 'GET',
        host,
        // Without an agent Node takes 80 for the usual port, and would name :80 or :443 in the Host header.
        port: 443,
        defaultPort: 443,
        path: `${url.pathname}${url.search}`,
        headers: { ...HEADERS, ...(cookie ? { cookie } : {}) },
        maxHeaderSize: 65_536,
        signal,
        // Its own connection, never an agent's: that one could go through a proxy from the environment.
        createConnection: () => (this.o.connect ?? tlsTo)(host, addresses),
      });
      req.on('response', resolve);
      req.on('error', reject);
      req.on('close', () => reject(new Error('closed')));
      req.end();
    });
  }

  private async readPage(url: URL, status: number, res: IncomingMessage, signal: AbortSignal): Promise<Page | PdfFile> {
    const declared = /^\s*([a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80})\s*(?:;|$)/i.exec(res.headers['content-type'] ?? '')?.[1]?.toLowerCase();
    let kind = declared ? kindOf(declared) : undefined;
    const size = Number(res.headers['content-length']) || undefined;
    // Many servers send a PDF as a file of no particular type.
    if (declared && !kind && (!ANY_FILE.test(declared) || !this.o.forkPdf)) throw unsupported(declared, size);
    if (kind === 'pdf' && !this.o.forkPdf) throw unsupported(declared, size);

    const { bytes, cut: bytesCut } = await readBody(res, (start) => {
      const at = this.o.forkPdf ? start.subarray(0, 1024).indexOf('%PDF-') : -1;
      if (kind === 'pdf' && at < 0) throw new WebReadError('damaged', `The site calls this a PDF, but what it sent is not one. ${NOT_THIS_PDF}`, 'pdf');
      if (at === 0 || (at > 0 && !kind)) kind = 'pdf';
      if (declared && !kind) throw unsupported(declared, size);
      if (kind !== 'pdf') return this.limits.bytes;
      if (size && size > this.limits.pdfBytes) throw tooLarge(this.limits.pdfBytes, size);
      return this.limits.pdfBytes;
    });
    signal.throwIfAborted();
    const readOn = (this.o.now?.() ?? new Date()).toISOString().slice(0, 10);
    const served = dayOf(res.headers['last-modified']);
    if (kind === 'pdf') {
      if (bytesCut) throw tooLarge(this.limits.pdfBytes);
      return { pdf: bytes, url: url.href, status, readOn, ...(served ? { served } : {}) };
    }
    // No type given: look at how it starts.
    if (!kind) {
      if (bytes.subarray(0, 1024).includes(0) && !bom(bytes)) throw unsupported(undefined, bytes.length);
      kind = startsAsHtml(bytes.subarray(0, 1024).toString('latin1')) ? 'html' : 'text';
    }
    const raw = decode(bytes, res.headers['content-type'], kind === 'html');
    const notes: string[] = [];
    const page: Page = { url: url.href, title: '', status, readOn, text: '', marks: [], notes, outcome: 'ok' };
    let cut = bytesCut;
    if (kind === 'html') {
      const { hidden, scripts, main, cut: textCut, ...rest } = await pageText(raw, url, this.limits.text, signal);
      Object.assign(page, rest);
      cut ||= textCut;
      if (hidden) notes.push(`${hidden} characters are left out: they are in elements the page hides. ${SEEN}`);
      if (main && main > LONG_MENU && main < page.text.length) notes.push(`The main part of the page starts at ${main}; what comes before is mostly menus. To skip them, call web_read with from: ${main}.`);
      if (page.text.length < LITTLE_TEXT && scripts) {
        page.outcome = 'little_text';
        notes.push(`This page gave little or no text. It has scripts, which may draw the rest, and web_read runs none. ${SEEN} Otherwise look for another page that says the same.`);
      }
    } else {
      const all = visible(raw);
      page.text = all.slice(0, this.limits.text);
      cut ||= all.length > page.text.length;
    }
    if (!page.text.trim() && page.outcome === 'ok') {
      page.outcome = 'little_text';
      notes.push('The page is empty.');
    }
    if (cut) notes.push('The page is longer than oIDE reads: the end of it is missing. Look for a page that holds only the part you need.');
    if (/\/(?:log-?in|sign-?in|sso)(?:[/.]|$)/i.test(url.pathname)) notes.push('The site seems to have sent this to its sign-in page: the page you asked for may need a sign-in.');
    if (served && !page.published && !page.modified) page.served = served;
    return page;
  }
}

/** At most `max` at once; the rest wait their turn. */
class Places {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    else this.running++;
    try {
      if (signal?.aborted) throw cancelled();
      return await work();
    } finally {
      // The place goes straight to the next one that waits.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

const howOf = (input?: WebReadInput): WebReadHow => (input?.find ? 'find' : input?.from ? 'part' : 'page');
const cancelled = () => new WebReadError('cancelled', 'The call was cancelled.');

/** What `p` gives, unless `signal` aborts first (a lookup cannot be stopped). */
function orAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

// ------------------------------------------------------------------ what went wrong

function connectionError(e: unknown): WebReadError {
  const code = String((e as { code?: unknown } | undefined)?.code ?? '');
  if (/CERT|SELF_SIGNED|UNABLE_TO|HOSTNAME_MISMATCH|^ERR_TLS/.test(code)) return new WebReadError('unreachable', `The site's certificate is not valid, so oIDE did not read the page. ${OTHERWISE}`);
  if (/^(?:HPE_|Z_|ERR_BROTLI|ERR__ERROR|ERR_PADDING)/.test(code)) return new WebReadError('site_error', `The site's answer is broken, so oIDE could not read it. ${OTHERWISE}`);
  return new WebReadError('unreachable', `The connection to the site failed or broke off. ${OTHERWISE} (web_read does not work on a computer that reaches the web only through a proxy.)`);
}

/** Throws unless the status says that this is the page. */
function refuseStatus(status: number, headers: IncomingMessage['headers']): void {
  const http = `(HTTP ${status})`;
  if (headers['cf-mitigated'] || status === 403 || status === 451) throw new WebReadError('blocked', `The site refused this ${http}: it keeps automated readers out, or wants a sign-in. Do not ask it again. ${SEEN} Otherwise use another source.`);
  if (status >= 200 && status < 300) return;
  if (status === 404 || status === 410) throw new WebReadError('not_found', `There is no page at this address ${http}. Check the address, or find the page with WebSearch.`);
  if (status === 401 || status === 407) throw new WebReadError('sign_in', `The page needs a sign-in ${http}, which web_read never does. Use a public source.`);
  if (status === 429) throw new WebReadError('blocked', `The site gets too many requests ${http}. Do not ask it again now; use another source.`);
  if (status >= 500) throw new WebReadError('site_error', `The site has a problem of its own ${http}. ${OTHERWISE}`);
  throw new WebReadError('site_error', `The site did not give the page ${http}. ${OTHERWISE}`);
}

function redirectTo(from: URL, location: string | undefined): URL {
  if (!location || !URL.canParse(location, from)) throw new WebReadError('site_error', `The site redirected without a valid address. ${OTHERWISE}`);
  const to = new URL(location, from);
  to.hash = '';
  const checked = publicPageUrl(to.href, 'web_read');
  if (!checked.ok) throw new WebReadError('refused', `The site redirected to an address that oIDE does not open. ${checked.reason}`);
  return checked.url;
}

const inBytes = (n: number): string => (n < 1000 ? `${n} bytes` : n < 1_000_000 ? `${Math.round(n / 1000)} kB` : `${(n / 1_000_000).toFixed(1)} MB`);

function unsupported(type: string | undefined, size: number | undefined): WebReadError {
  const much = size === undefined ? 'of a size the site does not give' : inBytes(size);
  return new WebReadError('unsupported', `This is not a page web_read can read: ${type ?? 'a binary file of unknown type'}, ${much}. It reads HTML, plain text, Markdown, JSON, XML and PDF. Try WebFetch, or look for a page with the same content.`);
}

function tooLarge(max: number, size?: number): WebReadError {
  return new WebReadError('too_large', `This PDF is too large: ${size ? inBytes(size) : `more than ${inBytes(max)}`}, and web_read reads PDFs of up to ${inBytes(max)}. Look for its chapters as separate files, or for the part you need as a web page.`, 'pdf');
}

function pdfError(why: PdfFailure, ms: number): WebReadError {
  const fail = (outcome: WebReadOutcome, message: string) => new WebReadError(outcome, `${message} ${NOT_THIS_PDF}`, 'pdf');
  if (why === 'encrypted') return fail('encrypted', 'This PDF is locked with a password, so its text cannot be read.');
  if (why === 'damaged') return fail('damaged', 'This PDF is damaged or incomplete, so its text cannot be read.');
  if (why === 'slow') return fail('too_costly', `This PDF was not read within ${Math.round(ms / 1000)} seconds, so oIDE stopped.`);
  if (why === 'stopped') return fail('too_costly', 'This PDF made the PDF reader stop: it takes more memory than oIDE allows, or it breaks the reader.');
  return fail('error', "oIDE's PDF reader did not start, so the PDF was not read.");
}

// ------------------------------------------------------------------ a PDF's pages

/** `3, 5-7` */
function ranges(pages: readonly number[]): string {
  const runs: Array<[number, number]> = [];
  for (const p of pages) {
    const run = runs.at(-1);
    if (run && run[1] === p - 1) run[1] = p;
    else runs.push([p, p]);
  }
  const more = runs.length > 20 ? ` and ${runs.length - 20} more` : '';
  return runs.slice(0, 20).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ') + more;
}

/** One text of all pages, each after a line with its number. `find` looks past those lines, so it finds a sentence that goes over two pages. */
function pdfPage(read: PdfText, maxText: number): Pick<Page, 'title' | 'text' | 'marks' | 'notes' | 'outcome' | 'pdf' | 'modified'> {
  const { pageCount: count, pages, broken } = read;
  const empty = pages.filter((p) => !p.text).map((p) => p.number);
  if (empty.length === pages.length) {
    throw new WebReadError('scanned', `This PDF has ${count} ${count === 1 ? 'page' : 'pages'} and no text: it seems to be scanned, so its pages are pictures. web_read does not recognise text in pictures. ${NOT_THIS_PDF}`, 'pdf');
  }
  const marks: number[] = [];
  const starts: Array<{ at: number; page: number }> = [];
  let text = '';
  for (const p of pages) {
    if (text.length >= maxText) break;
    const at = text.length;
    starts.push({ at, page: p.number });
    if (text) text += '\n\n';
    const line = `--- Page ${p.number} of ${count}${p.label ? ` (numbered ${p.label})` : ''} ---`;
    marks.push(text.length, text.length + line.length);
    text += `${line}\n\n`;
    for (const m of p.marks) marks.push(text.length + m);
    text += p.text;
  }
  const last = Math.max(starts.at(-1)!.page, broken.at(-1) ?? 0);
  const cut = text.length > maxText;
  const notes = [
    ...(last < count || cut ? [`The PDF has ${count} pages, and oIDE read it up to page ${last}${cut ? ', not to the end of that page' : ''}. Look for a file that holds only the part you need.`] : []),
    ...(empty.length ? [`No text on page ${ranges(empty)}: empty, or a picture such as a scan or a chart. web_read does not recognise text in pictures.`] : []),
    ...(broken.length ? [`Page ${ranges(broken)} could not be read.`] : []),
    ...(read.unfinished ? ['The file does not end as a PDF does: it may be cut off, with pages or text missing.'] : []),
  ];
  return {
    title: read.title.slice(0, WEB_READ_LIMITS.title),
    text: text.slice(0, maxText),
    marks: marks.filter((m) => m <= maxText),
    notes,
    outcome: 'ok',
    pdf: { count, starts },
    ...(read.modified ? { modified: read.modified } : {}),
  };
}

// ------------------------------------------------------------------ the answer's body

type Kind = 'html' | 'text' | 'pdf';

/** Types that say no more than "a file". */
const ANY_FILE = /^(?:application|binary)\/(?:octet-stream|x-download|download|force-download)$/;

/** Undefined: not one oIDE reads. */
function kindOf(type: string): Kind | undefined {
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (type === 'application/pdf' || type === 'application/x-pdf') return 'pdf';
  return type.startsWith('text/') || /^application\/(?:[a-z0-9.-]+\+)?(?:json|xml|yaml)$/.test(type) || /^application\/(?:x-)?(?:ndjson|yaml|markdown)$/.test(type) || type === 'image/svg+xml' ? 'text' : undefined;
}

/**
 * Whether a text begins like an HTML page, after white space and comments. A plain scan, not one regular expression: a
 * lazy comment body inside a repeated group backtracks exponentially.
 */
function startsAsHtml(text: string): boolean {
  let rest = text.trimStart();
  while (rest.startsWith('<!--')) {
    const end = rest.indexOf('-->', 4);
    if (end < 0) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return /^<(?:!doctype\s+html|html|head|body)\b/i.test(rest);
}

/**
 * At most so many bytes, counted unpacked, so a small file that unpacks to a huge one stops there. `limit` says how many, from
 * the first 1,024 bytes or more (all of a shorter body), or throws when the rest is not worth reading.
 */
async function readBody(res: IncomingMessage, limit: (start: Buffer) => number): Promise<{ bytes: Buffer; cut: boolean }> {
  const coding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  let body: Readable = res;
  if (coding && coding !== 'identity') {
    const unpack = /^(?:x-)?gzip$/.test(coding) ? createGunzip() : coding === 'br' ? createBrotliDecompress() : coding === 'deflate' ? createInflate() : undefined;
    if (!unpack) throw new WebReadError('site_error', `The site packed the page in a way oIDE does not know. ${OTHERWISE}`);
    res.on('error', (e) => unpack.destroy(e));
    body = res.pipe(unpack);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let max: number | undefined;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size < 1024) continue;
    max ??= limit(Buffer.concat(chunks));
    if (size > max) return { bytes: Buffer.concat(chunks).subarray(0, max), cut: true };
  }
  max ??= limit(Buffer.concat(chunks));
  if (size > max) return { bytes: Buffer.concat(chunks).subarray(0, max), cut: true };
  return { bytes: Buffer.concat(chunks), cut: false };
}

function bom(b: Buffer): string | undefined {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if (b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  if (b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  return undefined;
}

/** As a browser finds the encoding: the byte order mark, the header, the page's own `<meta>`, else UTF-8 or Windows-1252. */
function decode(bytes: Buffer, type: string | undefined, html: boolean): string {
  const named = [
    bom(bytes),
    /;\s*charset\s*=\s*["']?([^\s;"']+)/i.exec(type ?? '')?.[1],
    html ? /<meta[^>]{0,500}?charset\s*=\s*(?:["']\s*)?([^\s;"'/>]+)/i.exec(bytes.subarray(0, 4096).toString('latin1'))?.[1] : undefined,
  ];
  for (const label of named) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // An encoding nobody knows: go on.
    }
  }
  // `stream`: a page that was cut may end inside a letter.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// ------------------------------------------------------------------ cookies

/** The cookies of one call: some sites redirect in circles until theirs come back. Each goes only to the host, or its domain, that set it. */
class Cookies {
  private readonly all = new Map<string, { host: string; below: boolean; pair: string }>();

  take(url: URL, set: readonly string[] | undefined): void {
    for (const line of (set ?? []).slice(0, 50)) {
      const [pair = '', ...attributes] = line.split(';').map((s) => s.trim());
      const name = /^([^=\s]+)=/.exec(pair)?.[1];
      if (!name || pair.length > 4096 || !/^[\x20-\x7e]+$/.test(pair)) continue;
      const value = (key: string) => attributes.find((a) => a.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
      const domain = value('domain')?.toLowerCase().replace(/^\./, '');
      if (domain && domain !== url.hostname && !(domain.includes('.') && url.hostname.endsWith(`.${domain}`))) continue;
      const host = domain ?? url.hostname;
      const key = `${host}\n${name}`;
      const maxAge = value('max-age');
      const expires = value('expires');
      this.all.delete(key);
      if (maxAge !== undefined ? Number(maxAge) <= 0 : expires !== undefined && Date.parse(expires) <= Date.now()) continue;
      if (this.all.size < 100) this.all.set(key, { host, below: domain !== undefined, pair });
    }
  }

  for(url: URL): string {
    const fits = [...this.all.values()].filter((c) => c.host === url.hostname || (c.below && url.hostname.endsWith(`.${c.host}`)));
    return fits.map((c) => c.pair).join('; ').slice(0, 16_000);
  }
}

// ------------------------------------------------------------------ parts and places

async function answer(page: Page, input: WebReadInput, signal?: AbortSignal): Promise<WebReadResult> {
  const { text, marks, outcome: _, pdf, ...about } = page;
  const from = input.from ?? 0;
  if (from && from >= text.length) throw new WebReadError('refused', `The page has ${text.length} characters, so nothing starts at ${from}.`);
  const result = { ...about, length: text.length, ...(pdf ? { pageCount: pdf.count } : {}) };
  /** The page of a PDF that holds the character at `i`. */
  const pageAt = (i: number): number => pdf!.starts.findLast((s) => s.at <= i)!.page;
  if (input.find) {
    const places = await placesOf(text, marks, input.find, from, !!pdf, signal);
    return { ...result, places: pdf ? { ...places, shown: places.shown.map((p) => ({ ...p, page: pageAt(p.at) })) } : places };
  }
  const to = partEnd(text, from);
  return { ...result, part: { from, to, text: text.slice(from, to), ...(pdf ? { pages: [pageAt(from), pageAt(to - 1)] as [number, number] } : {}) } };
}

/** Where the part that starts at `from` ends: after a paragraph, a line or a word when one ends near the limit, never inside a letter. */
function partEnd(text: string, from: number): number {
  let end = from;
  for (let room: number = WEB_READ_LIMITS.part; end < text.length; end++) {
    room -= text.charCodeAt(end) < 128 ? 1 : 2;
    if (room < 0) break;
  }
  if (end >= text.length) return text.length;
  const least = from + Math.floor((end - from) * 0.8);
  for (const stop of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(stop, end - stop.length);
    if (at >= least) return at + stop.length;
  }
  return /[\udc00-\udfff]/.test(text[end]!) && end - 1 > from ? end - 1 : end;
}

/** The text without its Markdown syntax, and how to get from a place in it back to one in `text`. */
function plainOf(text: string, marks: readonly number[]): { plain: string; back(i: number): number } {
  const pieces: string[] = [];
  /** Where each piece starts in the plain text, and in `text`. */
  const starts: number[] = [];
  const origins: number[] = [];
  let length = 0;
  let at = 0;
  for (let i = 0; i <= marks.length; i += 2) {
    const end = marks[i] ?? text.length;
    if (end > at) {
      starts.push(length);
      origins.push(at);
      pieces.push(text.slice(at, end));
      length += end - at;
    }
    at = marks[i + 1] ?? text.length;
  }
  const back = (i: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= i) low = mid;
      else high = mid - 1;
    }
    return (origins[low] ?? 0) + i - (starts[low] ?? 0);
  };
  return { plain: pieces.join(''), back };
}

/**
 * `wanted` with any white space between its words, any case, and quotes and dashes in any of their forms. `broken`: the lines of a
 * PDF end where they end on paper, so a word may go on in the next line, after a hyphen of its own or one of the line break.
 */
function searchFor(wanted: string, broken: boolean): RegExp {
  const source = visible(wanted)
    .trim()
    .split(/\s+/)
    .map((word) => {
      const letters = [...word].map((c) => (/['’‘ʼ]/.test(c) ? "['’‘ʼ]" : /["“”„]/.test(c) ? '["“”„]' : DASH.test(c) ? '[-‐‑‒–—]' : c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')));
      return letters.map((c, i) => (!broken || i === letters.length - 1 ? c : c + (DASH.test(c) ? '\\s*' : '(?:[-‐]\\n+)?'))).join('');
    })
    .join('\\s+');
  return new RegExp(source, 'giu');
}

const DASH = /[-‐‑‒–—]/;

/** Characters shown of one match. */
const MAX_MATCH = 1000;
/** In a PDF, `find` pauses after this many characters: a text built for it can cost a second per million on a slow computer. */
const FIND_WINDOW = 50_000;
/** A match that starts in one window may go on this far into the next. (In other texts white space can be any length, so they are searched whole.) */
const FIND_OVER = 5000;

/** Every match of `re` in `s`: where it starts and ends. */
async function* matches(s: string, re: RegExp, window: number, signal?: AbortSignal): AsyncGenerator<[number, number]> {
  for (let start = 0; start < s.length; ) {
    const end = Math.min(start + window, s.length);
    let next = end;
    for (const m of s.slice(start, end + FIND_OVER).matchAll(re)) {
      const at = start + m.index;
      if (at >= end || !m[0]) break;
      next = Math.max(next, at + m[0].length);
      yield [at, at + m[0].length];
    }
    start = next;
    if (start < s.length) await new Promise<void>((r) => setImmediate(r));
    if (signal?.aborted) throw cancelled();
  }
}

async function placesOf(text: string, marks: readonly number[], find: string, from: number, broken: boolean, signal?: AbortSignal): Promise<NonNullable<WebReadResult['places']>> {
  const { plain, back } = plainOf(text, marks);
  const re = searchFor(find, broken);
  const spots = async (s: string, to: (i: number) => number) => {
    const all: Array<[number, number]> = [];
    for await (const [start, end] of matches(s, re, broken ? FIND_WINDOW : s.length, signal)) {
      const at = to(start);
      // Of a match with a great deal of white space or a long address inside, the start is enough.
      if (at >= from) all.push([at, Math.min(to(end - 1) + 1, at + MAX_MATCH)]);
    }
    return all;
  };
  // An address or a piece of Markdown is found in the text as it is.
  let all = await spots(plain, back);
  if (!all.length && marks.length) all = await spots(text, (i) => i);

  const shown: Array<{ at: number; from: number; text: string }> = [];
  let end = -1;
  let next: number | undefined;
  for (const [at, to] of all) {
    // Already in what the last place shows.
    if (to <= end) continue;
    if (shown.length === WEB_READ_LIMITS.places) {
      next = at;
      break;
    }
    const start = Math.max(at - WEB_READ_LIMITS.around, 0);
    end = Math.min(to + WEB_READ_LIMITS.around, text.length);
    // Whole words at both ends.
    const first = start && /\s/.test(text.slice(start, at)) ? start + text.slice(start, at).search(/\s/) + 1 : start;
    if (end < text.length) end = Math.max(text.lastIndexOf(' ', end), text.lastIndexOf('\n', end), to);
    shown.push({ at, from: first, text: text.slice(first, end) });
  }
  return { found: all.length, shown, ...(next !== undefined ? { next } : {}) };
}
