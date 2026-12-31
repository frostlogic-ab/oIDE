import { WEB_READ_LIMITS } from '@oide/protocol';
import { defaultTreeAdapter, html as spec, Parser, type DefaultTreeAdapterMap, type TreeAdapter } from 'parse5';

/**
 * The words of an HTML page as Markdown, for `web_read` (web-read.ts, ADR 0072). Headings, lists, tables, code and links
 * survive; what a reader does not see (comments, scripts, hidden elements, invisible characters) is left out. The page is
 * a stranger's and this runs in main, so every step is bounded: the depth and number of elements, the time to parse and to
 * write, and the length of the text. Both steps work in short slices with a pause after each, so the rest of oIDE runs and a
 * timeout or a cancel gets through. Neither can stop a regular expression: each one here must take linear time on any text.
 */

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['childNode'];
type Parent = DefaultTreeAdapterMap['parentNode'];

export const HTML_LIMITS = {
  /** Browsers stop at this depth too. */
  depth: 512,
  elements: 300_000,
  /** Time spent parsing, not counting the pauses that let the rest of oIDE run. */
  parseMs: 3000,
  /** The same for writing its text. */
  textMs: 3000,
  /** Characters parsed between two pauses. */
  chunk: 32_768,
  /** Writing the text pauses after this long. */
  sliceMs: 20,
} as const;

/** The page is built so that reading it would cost too much. */
export class PageTooComplex extends Error {}

export interface PageText {
  title: string;
  text: string;
  /** Start and end of each piece of inline Markdown syntax in `text` (`[`, `](https://…)`, a backtick), one after the other: `find` looks past them. */
  marks: number[];
  /** The text was longer than the limit. */
  cut: boolean;
  /** As the page gives them, `2026-12-31` or `2026-12`. */
  published?: string;
  modified?: string;
  /** Characters in elements the page hides. */
  hidden: number;
  /** Where the page's main part starts in `text`, when it marks one. */
  main?: number;
  /** The page has scripts, so it may draw more than its HTML holds. */
  scripts: boolean;
}

const KEEP: ReadonlySet<string> = new Set(['\n', '\t', '\u200c', '\u200d']);
/** Without control and format characters: they are invisible, and some can carry text only a model sees. */
export const visible = (s: string): string =>
  s.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\u{e0100}-\u{e01ef}]/gu, (c) => (KEEP.has(c) || (c >= '\u0600' && c <= '\u0605') ? c : ''));

const oneLine = (s: string): string => visible(s).replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ parsing

const pause = () => new Promise<void>((r) => setImmediate(r));

/** Work in slices of `sliceMs`, `textMs` in all. It yields whenever `slices.due()` says so. */
type Work<T = void> = Generator<void, T>;

export class Slices {
  private until = 0;

  due(): boolean {
    return performance.now() >= this.until;
  }

  async run<T>(work: Work<T>, signal?: AbortSignal): Promise<T> {
    for (let spent = 0; ; ) {
      const start = performance.now();
      this.until = start + HTML_LIMITS.sliceMs;
      const step = work.next();
      if (step.done) return step.value;
      spent += performance.now() - start;
      if (spent > HTML_LIMITS.textMs) throw new PageTooComplex();
      await pause();
      signal?.throwIfAborted();
    }
  }
}

async function parsePage(html: string, signal?: AbortSignal): Promise<DefaultTreeAdapterMap['document']> {
  let depth = 0;
  let elements = 0;
  const treeAdapter: TreeAdapter<DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createElement: (...a) => {
      if (++elements > HTML_LIMITS.elements) throw new PageTooComplex();
      return defaultTreeAdapter.createElement(...a);
    },
    onItemPush: () => {
      if (++depth > HTML_LIMITS.depth) throw new PageTooComplex();
    },
    onItemPop: () => void depth--,
  };
  const parser = new Parser<DefaultTreeAdapterMap>({ treeAdapter, scriptingEnabled: true });
  let spent = 0;
  for (let at = 0; ; at += HTML_LIMITS.chunk) {
    const last = at + HTML_LIMITS.chunk >= html.length;
    const start = performance.now();
    parser.tokenizer.write(html.slice(at, at + HTML_LIMITS.chunk), last);
    spent += performance.now() - start;
    if (last) return parser.document;
    if (spent > HTML_LIMITS.parseMs) throw new PageTooComplex();
    await pause();
    signal?.throwIfAborted();
  }
}

// ------------------------------------------------------------------ the text

/** Lists and quotes deeper than this are written at this depth. */
const MAX_PREFIXES = 12;

interface Prefix {
  first: string;
  rest: string;
  used: boolean;
}

/** Builds the text front to back: line breaks and spaces are held until the next word, so none is doubled or left over. */
class Writer {
  private readonly out: string[] = [];
  readonly marks: number[] = [];
  length = 0;
  private gap = 0;
  private space = false;
  /** Nothing written yet in the innermost list item, quote or heading: a block that opens now starts on its line. */
  private fresh = true;
  private readonly prefixes: Prefix[] = [];
  private pending: Array<{ syntax: string }> = [];
  /** What stands for a line break where there can be none (a heading, a link, a table cell). */
  private readonly flat: string[] = [];
  /** `gap` was asked for before the innermost of those began, so it is a real line break. */
  private before = false;

  constructor(readonly max: number) {}

  get full(): boolean {
    return this.length >= this.max;
  }

  get isFlat(): boolean {
    return this.flat.length > 0;
  }

  get inCell(): boolean {
    return this.flat.includes('<br>');
  }

  private put(s: string, mark = false): void {
    if (!s) return;
    if (mark) this.marks.push(this.length, this.length + s.length);
    this.out.push(s);
    this.length += s.length;
  }

  /** At least `n` line breaks before the next word. */
  break(n: number): void {
    if (!this.fresh) this.gap = Math.max(this.gap, n);
  }

  /** A `<br>`: two of them make an empty line. */
  lineBreak(): void {
    if (this.isFlat) this.break(1);
    else if (!this.fresh) this.gap = Math.min(this.gap + 1, 2);
  }

  /** Everything held back, up to where the next word goes. */
  private start(): void {
    if (this.gap && this.isFlat && !this.before && !this.fresh) {
      this.put(' ');
      if (this.flat.at(-1) !== ' ') {
        this.put(this.flat.at(-1)!, true);
        this.put(' ');
      }
    } else if (this.gap || !this.length) {
      if (this.length) this.put('\n'.repeat(this.gap));
      this.putPrefixes();
    } else if (this.prefixes.some((p) => !p.used)) this.putPrefixes();
    else if (this.space) this.put(' ');
    this.gap = 0;
    this.space = false;
    this.fresh = false;
    this.before = false;
    for (const p of this.pending) this.put(p.syntax, true);
    this.pending = [];
  }

  private putPrefixes(): void {
    this.prefixes.forEach((p, i) => {
      if (i < MAX_PREFIXES) this.put(p.used ? p.rest : p.first);
      p.used = true;
    });
  }

  /** Text of the page, its white space collapsed as a browser does. */
  words(raw: string): void {
    if (this.full) return;
    const s = visible(raw).replace(/\s+/g, ' ');
    const t = s.trim();
    if (s.startsWith(' ') && !this.fresh) this.space = true;
    if (!t) return;
    this.start();
    const fits = t.slice(0, this.max - this.length);
    this.put(this.inCell ? fits.replace(/\|/g, '\\|') : fits);
    this.space = s.endsWith(' ');
  }

  /** Inline syntax that is written only when words follow before `close`. */
  open(syntax: string): { syntax: string } {
    const p = { syntax };
    this.pending.push(p);
    return p;
  }

  close(p: { syntax: string }, syntax: string): void {
    const i = this.pending.indexOf(p);
    if (i >= 0) this.pending.splice(i, 1);
    else this.put(syntax, true);
  }

  /** Syntax on its own line or after a space, such as `---`. */
  syntax(s: string): void {
    if (this.full) return;
    this.start();
    this.put(s, true);
  }

  *within(p: { first: string; rest: string }, body: () => Work): Work {
    const before = this.fresh;
    const length = this.length;
    this.prefixes.push({ ...p, used: false });
    this.fresh = true;
    yield* body();
    this.prefixes.pop();
    if (this.length === length) this.fresh = before;
  }

  /** One line: a break inside `body` becomes a space, or `<br>` in a table cell. */
  *line(body: () => Work, cell = this.inCell): Work {
    if (this.gap) this.before = true;
    this.flat.push(cell ? '<br>' : ' ');
    yield* body();
    this.flat.pop();
  }

  /** Lines kept as they are (a code block). */
  lines(all: readonly string[]): void {
    for (const l of all) {
      if (this.full) return;
      this.start();
      this.put(l.slice(0, this.max - this.length));
      this.gap = 1;
    }
  }

  *row(cells: ReadonlyArray<(() => Work) | undefined>): Work {
    if (this.full) return;
    this.start();
    this.put('|');
    for (const cell of cells) {
      this.put(' ');
      this.fresh = true;
      if (cell) yield* this.line(cell, true);
      this.gap = 0;
      this.space = false;
      this.fresh = false;
      this.put(' |');
    }
    this.gap = 1;
  }

  done(): { text: string; marks: number[] } {
    return { text: this.out.join(''), marks: this.marks };
  }
}

const MAX_COLUMNS = 100;

const isElement = (n: Node | Parent): n is Element => 'tagName' in n;
const isText = (n: Node): n is DefaultTreeAdapterMap['textNode'] => n.nodeName === '#text';
const attr = (e: Element, name: string): string | undefined => e.attrs.find((a) => a.name === name)?.value;

/** Never shown, or shown as something other than words. `noscript`: only a reader without scripts sees it. */
const SKIPPED: ReadonlySet<string> = new Set(
  'head script style template noscript object embed video audio canvas datalist defs desc metadata symbol title annotation annotation-xml param source track'.split(' '),
);
const BLOCKS: ReadonlySet<string> = new Set('address article aside body center details dialog div fieldset figcaption figure footer form header hgroup html legend main nav p search section summary'.split(' '));
/** In a link these keep their own shape, and the address follows them. */
const NOT_IN_A_LINK: ReadonlySet<string> = new Set('h1 h2 h3 h4 h5 h6 ul ol dl table pre blockquote'.split(' '));

const HIDING_STYLE = /(?:^|;)(?:display:none|visibility:(?:hidden|collapse)|content-visibility:hidden|opacity:(?:0+(?:\.0*)?|\.0+)%?(?=;|!|$)|font-size:(?:0+(?:\.0*)?|\.0+)(?:[a-z]+|%)?(?=;|!|$)|(?:left|right|top|bottom|text-indent|margin-left):-\d{4,})/;

function withoutComments(css: string): string {
  let out = '';
  for (let at = 0; ; ) {
    const open = css.indexOf('/*', at);
    if (open < 0) return out + css.slice(at);
    out += css.slice(at, open);
    const close = css.indexOf('*/', open + 2);
    if (close < 0) return out;
    at = close + 2;
  }
}

/** What the element itself says. A rule in a stylesheet is not looked up. */
function isHidden(e: Element): boolean {
  const hidden = attr(e, 'hidden');
  // `until-found` is content a reader can open, like closed `<details>`.
  if (hidden !== undefined && hidden.toLowerCase() !== 'until-found') return true;
  if (e.tagName === 'dialog' && attr(e, 'open') === undefined) return true;
  const style = attr(e, 'style');
  return style !== undefined && HIDING_STYLE.test(withoutComments(style.slice(0, 5000)).replace(/\s+/g, '').toLowerCase());
}

/** Every node below `of`, front to back. `into` says whether to look inside an element. */
function* below(of: Parent, into: (e: Element) => boolean = () => true): Generator<Node> {
  const stack: Array<{ nodes: readonly Node[]; i: number }> = [{ nodes: of.childNodes, i: 0 }];
  while (stack.length) {
    const top = stack.at(-1)!;
    const n = top.nodes[top.i++];
    if (!n) stack.pop();
    else {
      yield n;
      if (isElement(n) && into(n)) stack.push({ nodes: n.childNodes, i: 0 });
    }
  }
}

/** A long text is worked on in pieces of this many characters. */
const PIECE = 65_536;

class PageWriter {
  readonly w: Writer;
  hidden = 0;
  main: number | undefined;
  /** A code block was too long to keep whole. */
  cut = false;
  private inLink = false;
  private inCode = false;
  private inSup = false;

  constructor(
    private readonly slices: Slices,
    private readonly base: URL,
    max: number,
  ) {
    this.w = new Writer(max);
  }

  *children(p: Parent): Work {
    for (const n of p.childNodes) {
      if (this.w.full) return;
      if (this.slices.due()) yield;
      if (isText(n)) yield* this.words(n.value);
      else if (isElement(n)) yield* this.element(n);
    }
  }

  private *words(raw: string): Work {
    for (let at = 0; at < raw.length && !this.w.full; ) {
      let end = Math.min(at + PIECE, raw.length);
      // Not between the two halves of a character.
      if (end < raw.length && /[\ud800-\udbff]/.test(raw[end - 1]!)) end--;
      this.w.words(raw.slice(at, end));
      at = end;
      if (this.slices.due()) yield;
    }
  }

  private *holds(e: Element, ...tags: string[]): Work<boolean> {
    for (const n of below(e)) {
      if (isElement(n) && tags.includes(n.tagName)) return true;
      if (this.slices.due()) yield;
    }
    return false;
  }

  private *block(breaks: number, body: () => Work): Work {
    this.w.break(breaks);
    yield* body();
    this.w.break(breaks);
  }

  private *wrapped(syntax: string, e: Element): Work {
    const p = this.w.open(syntax);
    yield* this.children(e);
    this.w.close(p, syntax);
  }

  private *element(e: Element): Work {
    const { w } = this;
    const tag = e.tagName;
    if (SKIPPED.has(tag)) return;
    if (isHidden(e)) {
      for (const n of below(e, (x) => !SKIPPED.has(x.tagName))) {
        if (isText(n)) this.hidden += n.value.trim().length;
        if (this.slices.due()) yield;
      }
      return;
    }
    if (tag === 'main' || attr(e, 'role') === 'main') this.main ??= this.w.length;
    if (BLOCKS.has(tag)) return yield* this.block(tag === 'p' || tag === 'figure' ? 2 : 1, () => this.children(e));
    switch (tag) {
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (w.isFlat) return yield* this.block(1, () => this.children(e));
        return yield* this.block(2, () => w.within({ first: `${'#'.repeat(Number(tag[1]))} `, rest: '' }, () => w.line(() => this.children(e))));
      case 'br':
        return w.lineBreak();
      case 'hr':
        w.break(w.isFlat ? 1 : 2);
        if (!w.isFlat) w.syntax('---');
        return w.break(w.isFlat ? 1 : 2);
      case 'blockquote':
        if (w.isFlat) return yield* this.block(1, () => this.children(e));
        return yield* this.block(2, () => w.within({ first: '> ', rest: '> ' }, () => this.children(e)));
      case 'ul':
      case 'ol':
      case 'menu':
        return yield* this.list(e);
      case 'li':
        // Outside a list.
        return yield* this.block(1, () => this.children(e));
      case 'dl':
        return yield* this.block(2, () => this.children(e));
      case 'dt':
        return yield* this.block(1, () => this.children(e));
      case 'dd':
        if (w.isFlat) return yield* this.block(1, () => this.children(e));
        return yield* this.block(1, () => w.within({ first: ': ', rest: '  ' }, () => this.children(e)));
      case 'table':
        return yield* this.table(e);
      case 'pre':
        return yield* this.code(e);
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt': {
        // Not again inside one: a page could nest hundreds around a long text.
        if (this.inCode) return yield* this.children(e);
        this.inCode = true;
        const tick = (yield* this.text(e)).includes('`') ? '``' : '`';
        yield* w.line(() => this.wrapped(tick, e));
        this.inCode = false;
        return;
      }
      case 'del':
      case 's':
      case 'strike':
        // An old price must not read as a price.
        return yield* this.wrapped('~~', e);
      case 'sup': {
        // 10 to the 6th must not read as 106. A footnote's number is a link.
        if (this.inSup) return yield* this.children(e);
        this.inSup = true;
        const p = w.open((yield* this.holds(e, 'a')) ? '' : '^');
        yield* this.children(e);
        w.close(p, '');
        this.inSup = false;
        return;
      }
      case 'q':
        return yield* this.wrapped('"', e);
      case 'a':
        return yield* this.link(e);
      case 'img':
        return this.image(e);
      case 'iframe': {
        const src = this.address(attr(e, 'src'));
        if (!src || w.isFlat) return;
        w.break(1);
        w.syntax(`[embedded page](${src})`);
        return w.break(1);
      }
      case 'input':
        if (attr(e, 'type')?.toLowerCase() === 'checkbox') w.syntax(attr(e, 'checked') === undefined ? '[ ]' : '[x]');
        return;
      case 'td':
      case 'th':
      case 'button':
      case 'option':
      case 'text':
        w.words(' ');
        yield* this.children(e);
        return w.words(' ');
      case 'tr':
      case 'caption':
      case 'optgroup':
        return yield* this.block(1, () => this.children(e));
      default:
        yield* this.children(e);
    }
  }

  /** An absolute web address that fits in Markdown's `(…)`. */
  private address(raw: string | undefined): string | undefined {
    if (!raw || raw.length > 4000) return undefined;
    try {
      const u = new URL(raw, this.base);
      if (!['https:', 'http:', 'mailto:'].includes(u.protocol) || u.username || u.password) return undefined;
      return u.href.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
    } catch {
      return undefined;
    }
  }

  private *link(e: Element): Work {
    const { w } = this;
    const raw = attr(e, 'href');
    const to = raw?.trim().startsWith('#') ? undefined : this.address(raw);
    if (!to || this.inLink) return yield* this.children(e);
    this.inLink = true;
    if (!w.isFlat && (yield* this.holds(e, ...NOT_IN_A_LINK))) {
      const before = w.length;
      yield* this.children(e);
      if (w.length > before) w.close({ syntax: '' }, ` (${to})`);
    } else {
      const p = w.open('[');
      yield* w.line(() => this.children(e));
      w.close(p, `](${to})`);
    }
    this.inLink = false;
  }

  private image(e: Element): void {
    const alt = oneLine((attr(e, 'alt') ?? '').slice(0, PIECE));
    if (!alt) return;
    const src = this.inLink ? undefined : this.address(attr(e, 'src'));
    if (!src) return this.w.words(alt);
    const p = this.w.open('![');
    this.w.words(alt);
    this.w.close(p, `](${src})`);
  }

  private *list(e: Element): Work {
    const { w } = this;
    if (w.isFlat) return yield* this.block(1, () => this.children(e));
    const ordered = e.tagName === 'ol';
    let n = Number.parseInt(attr(e, 'start') ?? '1', 10) || 1;
    let nested = false;
    for (let p = e.parentNode; p && !nested; p = isElement(p) ? p.parentNode : null) nested = p.nodeName === 'li';
    const items = function* (this: PageWriter): Work {
      for (const c of e.childNodes) {
        if (w.full) return;
        if (this.slices.due()) yield;
        if (!isElement(c)) {
          if (isText(c)) yield* this.words(c.value);
          continue;
        }
        if (c.tagName !== 'li' || isHidden(c)) {
          yield* this.element(c);
          continue;
        }
        n = Number.parseInt(attr(c, 'value') ?? '', 10) || n;
        const first = ordered ? `${n++}. ` : '- ';
        yield* this.block(1, () => w.within({ first, rest: ' '.repeat(first.length) }, () => this.children(c)));
      }
    };
    yield* this.block(nested ? 1 : 2, () => items.call(this));
  }

  /** The words of `e` as they are, with its line breaks, as far as there is room for them. */
  private *text(e: Element): Work<string> {
    const parts: string[] = [];
    let room = this.w.max - this.w.length;
    for (const n of below(e, (x) => !SKIPPED.has(x.tagName) && !isHidden(x))) {
      const s = isText(n) ? n.value : isElement(n) && n.tagName === 'br' ? '\n' : '';
      parts.push(s.slice(0, room));
      room -= s.length;
      if (room < 0) {
        this.cut = true;
        break;
      }
      if (this.slices.due()) yield;
    }
    return visible(parts.join(''));
  }

  private *code(e: Element): Work {
    const { w } = this;
    if (w.isFlat) return yield* this.block(1, () => this.children(e));
    // `trimEnd`, not a regular expression: `\s+$` takes quadratic time on a long run of spaces.
    const text = (yield* this.text(e)).replace(/^\n+/, '').trimEnd();
    if (!text) return;
    const inner = e.childNodes.find((c): c is Element => isElement(c) && c.tagName === 'code');
    const lang = [e, inner].map((x) => /(?:^|\s)(?:language|lang)-([\w+#.-]{1,20})(?=\s|$)/.exec((x && attr(x, 'class')) ?? '')?.[1]).find(Boolean) ?? '';
    let ticks = 3;
    for (const m of text.matchAll(/`{3,}/g)) ticks = Math.max(ticks, m[0].length + 1);
    // A fence longer than any sane one would count against the text.
    const fence = '`'.repeat(Math.min(ticks, 100));
    const lines = text.split('\n');
    w.break(2);
    w.syntax(fence + lang);
    w.break(1);
    for (let i = 0; i < lines.length && !w.full; i += 500) {
      w.lines(lines.slice(i, i + 500));
      if (this.slices.due()) yield;
    }
    w.syntax(fence);
    w.break(2);
  }

  private *table(e: Element): Work {
    const { w } = this;
    const rows: Element[] = [];
    const captions: Element[] = [];
    let head: Element | undefined;
    for (const c of e.childNodes) {
      if (this.slices.due()) yield;
      if (!isElement(c) || isHidden(c)) continue;
      if (c.tagName === 'caption') captions.push(c);
      else if (c.tagName === 'tr') rows.push(c);
      else if (['thead', 'tbody', 'tfoot'].includes(c.tagName)) {
        for (const r of c.childNodes) {
          if (this.slices.due()) yield;
          if (isElement(r) && r.tagName === 'tr' && !isHidden(r)) rows.push(r);
        }
        if (c.tagName === 'thead') head ??= rows[0];
      }
    }
    const cellsOf = (r: Element) => r.childNodes.filter((c): c is Element => isElement(c) && (c.tagName === 'td' || c.tagName === 'th') && !isHidden(c));
    // Laid out with a table rather than one of data: read it as blocks.
    let layout = w.isFlat || ['presentation', 'none'].includes(attr(e, 'role') ?? '') || (yield* this.holds(e, 'table'));
    if (!layout) {
      layout = true;
      for (const r of rows) {
        if (cellsOf(r).length > 1) {
          layout = false;
          break;
        }
        if (this.slices.due()) yield;
      }
    }
    if (layout) return yield* this.block(w.isFlat ? 1 : 2, () => this.children(e));

    const span = (c: Element, name: string, max: number) => Math.min(Math.max(Number.parseInt(attr(c, name) ?? '1', 10) || 1, 1), max);
    /** Row by row, no further than is written. Markdown has no spans: the cells one covers stay empty, so what follows keeps its column. */
    function* grid(): Generator<Array<Element | undefined>> {
      const covered: number[] = [];
      for (const r of rows) {
        const line: Array<Element | undefined> = [];
        const fill = () => {
          for (; (covered[line.length] ?? 0) > 0; line.push(undefined)) covered[line.length]!--;
        };
        for (const c of cellsOf(r)) {
          fill();
          const down = span(c, 'rowspan', 1000) - 1;
          const across = Math.min(span(c, 'colspan', MAX_COLUMNS), MAX_COLUMNS - line.length);
          // Past the last column a cell still keeps its words, in a column of its own.
          for (let i = 0; i < Math.max(across, 1); i++) {
            if (line.length < MAX_COLUMNS) covered[line.length] = down;
            line.push(i ? undefined : c);
          }
        }
        fill();
        yield line;
      }
    }
    const lines = grid();
    // The first rows say how wide it is.
    const start: Array<Array<Element | undefined>> = [];
    for (let l = lines.next(); !l.done; l = lines.next()) if (start.push(l.value) === 200) break;
    const width = Math.max(...start.map((l) => l.length));
    const titled = rows[0] === head || cellsOf(rows[0]!).every((c) => c.tagName === 'th');
    const row = (line: ReadonlyArray<Element | undefined>) => w.row(Array.from({ length: Math.max(width, line.length) }, (_, i) => (line[i] ? () => this.children(line[i]!) : undefined)));
    for (const c of captions) yield* this.block(2, () => this.children(c));
    w.break(2);
    yield* row(titled ? start.shift()! : []);
    w.syntax(`|${' --- |'.repeat(width)}`);
    w.break(1);
    for (const line of start) yield* row(line);
    for (const line of lines) {
      if (w.full) break;
      if (this.slices.due()) yield;
      yield* row(line);
    }
    w.break(2);
  }
}

// ------------------------------------------------------------------ what the head says

/** `2026-12-31` or `2026-12` from what a page calls a date: digits only, so nothing else gets out of the page this way. */
export function dayOf(raw: string | undefined): string | undefined {
  const s = raw?.trim().slice(0, 60);
  if (!s) return undefined;
  const iso = /^(\d{4})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?(?!\d)/.exec(s);
  if (iso) return iso[0];
  if (!/\d{4}/.test(s)) return undefined;
  // Without a time zone it is read as this computer's, so shift it back: the day as written.
  const t = Date.parse(s);
  if (Number.isNaN(t)) return undefined;
  const d = /(?:GMT|UTC|Z)$/i.test(s) ? new Date(t) : new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.getUTCFullYear() < 1990 || d.getUTCFullYear() > 2100 ? undefined : d.toISOString().slice(0, 10);
}

const PUBLISHED: ReadonlySet<string> = new Set(['article:published_time', 'datepublished', 'date', 'dc.date', 'dc.date.issued', 'dcterms.created', 'dcterms.issued', 'citation_publication_date', 'pubdate', 'publish-date', 'parsely-pub-date']);
const MODIFIED: ReadonlySet<string> = new Set(['article:modified_time', 'og:updated_time', 'datemodified', 'dcterms.modified', 'last-modified', 'revised']);

/** `html` as Markdown. `base`: where the page was read, for its relative links. Throws PageTooComplex, or when `signal` aborts. */
export async function pageText(html: string, base: URL, maxText: number, signal?: AbortSignal): Promise<PageText> {
  const doc = await parsePage(html, signal);
  const slices = new Slices();
  return slices.run(write(doc, base, maxText, slices), signal);
}

function* write(doc: DefaultTreeAdapterMap['document'], base: URL, maxText: number, slices: Slices): Work<PageText> {
  let title = '';
  let from = base;
  let published: string | undefined;
  let modified: string | undefined;
  let scripts = false;
  let based = false;
  for (const n of below(doc)) {
    if (slices.due()) yield;
    if (!isElement(n)) continue;
    const words = () => n.childNodes.map((c) => (isText(c) ? c.value : '')).join('');
    if (n.tagName === 'title' && !title && n.namespaceURI === spec.NS.HTML) title = oneLine(words().trimStart().slice(0, 10_000)).slice(0, WEB_READ_LIMITS.title).replace(/[\ud800-\udbff]$/, '');
    else if (n.tagName === 'base' && !based && attr(n, 'href') !== undefined) {
      based = true;
      from = URL.canParse(attr(n, 'href')!, base) ? new URL(attr(n, 'href')!, base) : base;
    } else if (n.tagName === 'script') {
      const type = attr(n, 'type')?.trim().toLowerCase();
      if (type !== 'application/ld+json') scripts = true;
      else {
        const json = words();
        published ??= dayOf(/"datePublished"\s*:\s*"([^"]{4,60})"/.exec(json)?.[1]);
        modified ??= dayOf(/"dateModified"\s*:\s*"([^"]{4,60})"/.exec(json)?.[1]);
      }
    } else if (n.tagName === 'meta' || attr(n, 'itemprop') !== undefined) {
      const name = (attr(n, 'property') ?? attr(n, 'name') ?? attr(n, 'itemprop') ?? '').trim().toLowerCase();
      const value = attr(n, 'content') ?? attr(n, 'datetime');
      if (PUBLISHED.has(name)) published ??= dayOf(value);
      else if (MODIFIED.has(name)) modified ??= dayOf(value);
    }
  }
  const page = new PageWriter(slices, from, maxText);
  yield* page.children(doc);
  const { text, marks } = page.w.done();
  return { title, text, marks, cut: page.cut || page.w.full, ...(published ? { published } : {}), ...(modified ? { modified } : {}), hidden: page.hidden, ...(page.main === undefined ? {} : { main: page.main }), scripts };
}
