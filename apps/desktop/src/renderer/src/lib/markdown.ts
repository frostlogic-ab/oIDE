import DOMPurify from 'dompurify';
import { Marked, Parser, Renderer, type MarkedExtension, type Token, type Tokens } from 'marked';
import { isCardImagePath } from '@oide/protocol';
import { addColourSwatches } from './colourSwatches';

/** Removes a leading `---` front-matter block (and a BOM) from Markdown. */
export function stripFrontMatter(md: string): string {
  const BOM = String.fromCharCode(0xfeff);
  return (md.startsWith(BOM) ? md.slice(1) : md).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

const checkbox = ({ checked }: Tokens.Checkbox) => `<span class="oide-md-task${checked ? ' oide-md-task-done' : ''}" role="img" aria-label="${checked ? 'Done' : 'Not done'}"></span>`;

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A heading's text without Markdown (`**x**` is x, a link is its text). */
const plainParser = new Parser();
const plainText = (tokens: Token[]) => plainParser.parseInline(tokens, plainParser.textRenderer).trim();

/**
 * A heading's id: its text, lowercased, spaces to dashes, punctuation dropped (GitHub-style, so a
 * `#install` link finds it); `slugger` adds `-1`, `-2` … to a repeated one. The `oide-h-` prefix keeps an id from naming a document property
 * (DOMPurify drops an id like `title` or `forms`) and from clashing with the app's own ids.
 */
export function headingId(text: string): string {
  return `oide-h-${text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'section'}`;
}

function slugger() {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = headingId(text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

/** A doc's headings in order, with the ids `renderMarkdown` gives them (the Preview's Outline). */
export interface DocHeading {
  id: string;
  depth: number;
  text: string;
}

/**
 * Inline code with break points (`<wbr>`) after `/` and `_` and before `.`, so a path like
 * `packages/ui/src/tokens.css` wraps between its parts instead of widening a table cell. `-` is one
 * already. The text is escaped first; copying it gives the same text (a `<wbr>` adds nothing).
 * Code with an `rgb()` / `hsl()` value gets none: a `<wbr>` would split the value's text and lose
 * its colour swatch (colourSwatches.ts reads whole text nodes).
 */
export function codeWithBreaks(text: string): string {
  if (/(?:rgb|hsl)a?\(/i.test(text)) return escapeAttr(text);
  return escapeAttr(text).replace(/([/_])(?=.)/g, '$1<wbr>').replace(/(?<=.)\./g, '<wbr>.');
}

/**
 * Headings get ids (`slugger`) and tables a box that scrolls sideways (`.oide-md-table`, styled in
 * artifacts.css): the outer box holds a comment pin's badge, which the scrolling one would clip.
 * Inline code gets break points (`codeWithBreaks`).
 */
function docExtension(): MarkedExtension {
  let slug = slugger();
  return {
    hooks: {
      preprocess(src) {
        slug = slugger();
        return src;
      },
    },
    renderer: {
      checkbox,
      heading({ tokens, depth }) {
        return `<h${depth} id="${escapeAttr(slug(plainText(tokens)))}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      codespan({ text }) {
        return `<code>${codeWithBreaks(text)}</code>`;
      },
      table(token) {
        return `<div class="oide-md-table"><div class="oide-md-table-scroll">${Renderer.prototype.table.call(this, token)}</div></div>\n`;
      },
    },
  };
}

// Own instance: the global `marked` (chat messages) keeps its defaults. GFM task items become a
// styled box: DOMPurify drops <input> elements.
const md = new Marked({ gfm: true }, docExtension());

/** The headings of a Markdown doc, in order, with the ids its rendered HTML carries. */
export function docHeadings(source: string): DocHeading[] {
  const slug = slugger();
  const out: DocHeading[] = [];
  md.walkTokens(md.lexer(stripFrontMatter(source)), (t) => {
    if (t.type !== 'heading') return;
    const h = t as Tokens.Heading;
    const text = plainText(h.tokens);
    out.push({ id: slug(text), depth: h.depth, text });
  });
  return out;
}

/**
 * A kanban card's images (kanban-boards.md › Images): `![alt](images/<hash>.png)` shows the file of
 * the board as the data: URL in `images`; one not loaded (yet) is its alt text in a quiet box. Other
 * images render as usual (the CSP blocks remote ones).
 */
function cardImageMarked(images: Readonly<Record<string, string>>): Marked {
  return new Marked({ gfm: true }, docExtension(), {
    renderer: {
      image({ href, title, text }) {
        if (!isCardImagePath(href)) return false;
        const alt = escapeAttr(text || 'Image');
        const src = images[href];
        if (!src) return `<span class="oide-md-image-missing" role="img" aria-label="${alt}">${alt}</span>`;
        return `<img src="${escapeAttr(src)}" alt="${alt}"${title ? ` title="${escapeAttr(title)}"` : ''} loading="lazy" data-card-image="${escapeAttr(href)}">`;
      },
    },
  });
}

/**
 * Markdown documents (doc artifacts, Markdown files in the Files editor): GFM without front matter,
 * sanitised with DOMPurify. The result is safe for `innerHTML`; the CSP still blocks remote content.
 * Headings carry ids (`docHeadings`), tables sit in a scrolling box. Colour values then get a swatch
 * beside them (colourSwatches.ts; its only style is a parsed hex). `images`: a card description's
 * images by path (data: URLs), see `cardImageMarked`.
 */
export function renderMarkdown(source: string, opts: { images?: Readonly<Record<string, string>> } = {}): string {
  const parser = opts.images ? cardImageMarked(opts.images) : md;
  const html = parser.parse(stripFrontMatter(source), { async: false }) as string;
  // DOMPurify keeps data: URLs on <img> (a card image) and nowhere else.
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'iframe'], FORBID_ATTR: ['style'] });
  return addColourSwatches(clean);
}
