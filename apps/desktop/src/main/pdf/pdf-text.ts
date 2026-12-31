import { visible } from '../services/visible.js';

/** From the pieces of text pdf.js finds on a page to its lines. */

/** Of pdf.js's `TextItem`, what is used here. */
export interface PdfTextItem {
  str: string;
  /** `[a, b, c, d, x, y]`; y grows upwards. */
  transform: number[];
  width: number;
  height: number;
  /** The line ends after it. */
  hasEOL: boolean;
}

/** A gap this wide, in letter heights, is one between columns. */
const COLUMN_GAP = 1.5;
/** Lines further apart than this, in letter heights, are separate paragraphs. */
const PARAGRAPH_GAP = 1.75;

/**
 * The page's words in the order the file has them. A tab stands between columns, an empty line between paragraphs. A raised
 * number after a digit gets a `^` (10^20, not 1020), as in the Markdown of a web page; `marks` says where, for `find`.
 */
export function linesOf(items: readonly PdfTextItem[]): { text: string; marks: number[] } {
  let text = '';
  const marks: number[] = [];
  /** The last piece with words. */
  let last: { y: number; size: number } | undefined;
  let newLine = true;
  for (const item of items) {
    const y = item.transform[5] ?? 0;
    const size = item.height || last?.size || 0;
    if (item.str.trim()) {
      // A soft hyphen shows only where a line breaks after it; anywhere else `visible` drops it.
      const str = visible(item.hasEOL ? item.str.replace(/\u00ad$/, '-') : item.str).replace(/\s+/g, ' ');
      if (newLine && last && text && Math.abs(last.y - y) > PARAGRAPH_GAP * Math.max(size, last.size)) text += '\n';
      const raised = !newLine && !!last && size < last.size * 0.85 && y > last.y + last.size * 0.15;
      if (raised && /\d$/.test(text) && /^[-−–+]?\d/.test(str)) {
        marks.push(text.length, text.length + 1);
        text += '^';
      }
      text += str;
      // What follows a raised number is measured against the line, not against the number.
      if (!raised) last = { y, size };
      newLine = false;
    } else if (item.str && !newLine && !text.endsWith('\t')) {
      // One of the two, never a run of them.
      if (last && item.width > COLUMN_GAP * last.size) text = `${text.trimEnd()}\t`;
      else if (!text.endsWith(' ')) text += ' ';
    }
    if (item.hasEOL && !newLine) {
      text = `${text.trimEnd()}\n`;
      newLine = true;
    }
  }
  return { text: text.trimEnd(), marks };
}

/** `2026-12-31` from a PDF's `D:20261231…`. Digits only, so nothing else of the file gets out this way. */
export function pdfDay(raw: unknown): string | undefined {
  const m = typeof raw === 'string' ? /^(?:D:)?(\d{4})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.exec(raw) : null;
  return m && Number(m[1]) >= 1990 && Number(m[1]) <= 2100 ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}
