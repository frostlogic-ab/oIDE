import DOMPurify from 'dompurify';
import { Marked, type Tokens } from 'marked';
import { isCardImagePath } from '@oide/protocol';
import { addColourSwatches } from './colourSwatches';

/** Removes a leading `---` front-matter block (and a BOM) from Markdown. */
export function stripFrontMatter(md: string): string {
  const BOM = String.fromCharCode(0xfeff);
  return (md.startsWith(BOM) ? md.slice(1) : md).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

const checkbox = ({ checked }: Tokens.Checkbox) => `<span class="oide-md-task${checked ? ' oide-md-task-done' : ''}" role="img" aria-label="${checked ? 'Done' : 'Not done'}"></span>`;

// Own instance: the global `marked` (chat messages) keeps its defaults. GFM task items become a
// styled box: DOMPurify drops <input> elements.
const md = new Marked({ gfm: true, renderer: { checkbox } });

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A kanban card's images (kanban-boards.md › Images): `![alt](images/<hash>.png)` shows the file of
 * the board as the data: URL in `images`; one not loaded (yet) is its alt text in a quiet box. Other
 * images render as usual (the CSP blocks remote ones).
 */
function cardImageMarked(images: Readonly<Record<string, string>>): Marked {
  return new Marked({
    gfm: true,
    renderer: {
      checkbox,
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
 * Colour values then get a swatch beside them (colourSwatches.ts; its only style is a parsed hex).
 * `images`: a card description's images by path (data: URLs), see `cardImageMarked`.
 */
export function renderMarkdown(source: string, opts: { images?: Readonly<Record<string, string>> } = {}): string {
  const parser = opts.images ? cardImageMarked(opts.images) : md;
  const html = parser.parse(stripFrontMatter(source), { async: false }) as string;
  // DOMPurify keeps data: URLs on <img> (a card image) and nowhere else.
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'iframe'], FORBID_ATTR: ['style'] });
  return addColourSwatches(clean);
}
