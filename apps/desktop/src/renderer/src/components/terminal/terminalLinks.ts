import type { Terminal } from '@xterm/xterm';

/**
 * Web links in a terminal's text, whole also where they go on over several rows. A long link gets there in two ways:
 * xterm wraps it (`isWrapped`), or the program breaks it itself at the terminal's width, as `claude` does with its sign-in link.
 */

/** One row of the terminal: `text` has exactly one character per column. */
export interface TermRow {
  text: string;
  /** The row goes on from the one before it (xterm wrapped it). */
  wrapped: boolean;
}

export interface TermLink {
  url: string;
  /** Where it stands: on `row` (an index of the rows given), from column `from` up to `to`. */
  parts: Array<{ row: number; from: number; to: number }>;
}

const URL_CHARS = "[\\w\\-.~:/?#[\\]@!$&'()*+,;=%]";
const LINK = new RegExp(`https?://${URL_CHARS}+`, 'gi');
const REST = new RegExp(`^${URL_CHARS}+$`);
/** Some programs leave the last column free, where a full row would move the cursor. */
const FREE_COLS = 1;

export function findLinks(rows: readonly TermRow[], cols: number): TermLink[] {
  const links: TermLink[] = [];
  let next = 0;
  while (next < rows.length) {
    const first = next;
    let text = rows[next++]!.text;
    while (rows[next]?.wrapped) text += rows[next++]!.text;
    const written = text.trimEnd().length;
    for (const m of text.matchAll(LINK)) {
      let url = m[0];
      const parts: TermLink['parts'] = [];
      for (let at = m.index, end = at + url.length; at < end; ) {
        const stop = Math.min(end, (Math.floor(at / cols) + 1) * cols);
        parts.push({ row: first + Math.floor(at / cols), from: at % cols, to: ((stop - 1) % cols) + 1 });
        at = stop;
      }
      const edge = parts.at(-1)!.to;
      if (m.index + url.length === written && edge >= cols - FREE_COLS) {
        // Broken by the program: the rows under it are one unbroken piece each, every one but the last as long as the first.
        for (let row = next; rows[row] && !rows[row]!.wrapped && !rows[row + 1]?.wrapped; row++) {
          const line = rows[row]!.text.trimEnd();
          const rest = line.trimStart();
          const from = line.length - rest.length;
          if (!REST.test(rest) || /^https?:/i.test(rest) || from > parts[0]!.from || line.length > edge) break;
          url += rest;
          parts.push({ row, from, to: line.length });
          if (line.length < edge) break;
        }
      }
      url = withoutPunctuation(url);
      if (/^https?:\/\/[^/]/i.test(url)) links.push({ url, parts });
    }
  }
  return links;
}

/** A full stop or a closing bracket after a link belongs to the sentence. */
function withoutPunctuation(url: string): string {
  const cut = url.replace(/[.,;:!?'\]]+$/, '');
  return cut.endsWith(')') && !cut.includes('(') ? withoutPunctuation(cut.slice(0, -1)) : cut;
}

/** So many rows above and below the visible ones are read too: a link can begin or end there. */
const MORE_ROWS = 40;

/** The links that stand, at least in part, in the rows a person sees; `parts` count from the first of these rows. */
export function linksInView(term: Terminal): TermLink[] {
  const { active } = term.buffer;
  const top = Math.max(0, active.viewportY - MORE_ROWS);
  const rows: TermRow[] = [];
  for (let y = top; y < active.viewportY + term.rows + MORE_ROWS; y++) {
    const line = active.getLine(y);
    if (!line) break;
    let text = '';
    for (let x = 0; x < term.cols; x++) {
      const chars = line.getCell(x)?.getChars() ?? '';
      // Wide and combined characters are no part of a link: a stand-in keeps one character per column.
      text += chars === '' ? ' ' : chars.length === 1 ? chars : '\ufffc';
    }
    rows.push({ text, wrapped: line.isWrapped });
  }
  const above = active.viewportY - top;
  return findLinks(rows, term.cols)
    .map((l) => ({ ...l, parts: l.parts.map((p) => ({ ...p, row: p.row - above })) }))
    .filter((l) => l.parts.some((p) => p.row >= 0 && p.row < term.rows));
}

/** The link under a point of the window. */
export function linkAt(term: Terminal, { x, y }: { x: number; y: number }): string | undefined {
  const r = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (!r?.width || !r.height) return undefined;
  const col = Math.floor(((x - r.left) / r.width) * term.cols);
  const row = Math.floor(((y - r.top) / r.height) * term.rows);
  return linksInView(term).find((l) => l.parts.some((p) => p.row === row && col >= p.from && col < p.to))?.url;
}

/** The text of the visible rows; what xterm wrapped is one line. */
export function visibleText(term: Terminal): string {
  const { active } = term.buffer;
  let text = '';
  for (let y = active.viewportY; y < active.viewportY + term.rows; y++) {
    const line = active.getLine(y);
    if (!line) break;
    if (y > active.viewportY && !line.isWrapped) text += '\n';
    text += line.translateToString(!active.getLine(y + 1)?.isWrapped);
  }
  return text.replace(/^(\s*\n)+/, '').trimEnd();
}
