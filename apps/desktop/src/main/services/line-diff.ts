/**
 * Line diffs shared by Send the changes (card-changes.ts) and the design change list (design-changes.ts):
 * a longest-common-subsequence diff of two line lists, rendered as `- ` / `+ ` lines with one line of
 * context around each change and `…` for what is left out.
 */

/** One line of a diff: kept (` `), removed (`-`) or added (`+`). */
export interface DiffRow {
  t: ' ' | '-' | '+';
  line: string;
}

/** Lines × lines above which two texts are not diffed. */
export const DIFF_CELLS_MAX = 1_000_000;

/** The diff of two line lists, or undefined when they are too long to diff (`DIFF_CELLS_MAX`). */
export function diffRows(a: readonly string[], b: readonly string[]): DiffRow[] | undefined {
  if (a.length * b.length > DIFF_CELLS_MAX) return undefined;
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: the longest common subsequence of a[i..] and b[j..], one flat array.
  const lcs = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[at(i, j)] = a[i] === b[j] ? lcs[at(i + 1, j + 1)]! + 1 : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ t: ' ', line: a[i]! });
      i++;
      j++;
    } else if (lcs[at(i + 1, j)]! >= lcs[at(i, j + 1)]!) rows.push({ t: '-', line: a[i++]! });
    else rows.push({ t: '+', line: b[j++]! });
  }
  while (i < n) rows.push({ t: '-', line: a[i++]! });
  while (j < m) rows.push({ t: '+', line: b[j++]! });
  return rows;
}

/** The context around a changed span of a long line, and the longest changed span shown whole. */
const EXCERPT_CONTEXT = 40;
const EXCERPT_SPAN = 200;

/**
 * The part of two long lines that differs, with `context` characters on each side and `…` for what is
 * left out (`…color:#1f6feb…` / `…color:#0b5cd5…`). A changed span longer than `span` keeps its two ends.
 */
export function excerptPair(before: string, after: string, context = EXCERPT_CONTEXT, span = EXCERPT_SPAN): [string, string] {
  const max = Math.min(before.length, after.length);
  let p = 0;
  while (p < max && before[p] === after[p]) p++;
  let s = 0;
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const start = Math.max(0, p - context);
  const cut = (x: string): string => {
    const end = x.length - s;
    const stop = Math.min(x.length, end + context);
    const half = Math.floor(span / 2);
    const mid = end - p > span ? `${x.slice(start, p + half)}…${x.slice(end - half, stop)}` : x.slice(start, stop);
    return `${start > 0 ? '…' : ''}${mid}${stop < x.length ? '…' : ''}`;
  };
  return [cut(before), cut(after)];
}

/** A long line cut to its first `limit` characters, saying how long it was. */
function shortLine(line: string, limit: number): string {
  return line.length > limit ? `${line.slice(0, limit)}… (${line.length.toLocaleString('en-US')} characters)` : line;
}

export interface RenderOptions {
  /**
   * Lines longer than this are not shown whole: a removed line paired with an added one shows only the
   * span that differs (`excerptPair`), any other long line its start. None: every line is shown whole.
   */
  longLine?: number;
}

/** Diff rows as `- ` / `+ ` lines with one line of context around each change and `…` for what is left out. */
export function renderRows(rows: readonly DiffRow[], opts: RenderOptions = {}): string {
  const text = rows.map((r) => r.line);
  const limit = opts.longLine;
  if (limit !== undefined) {
    // Pair the k-th removed line of each change block with its k-th added line.
    for (let k = 0; k < rows.length; ) {
      if (rows[k]!.t === ' ') {
        text[k] = shortLine(rows[k]!.line, limit);
        k++;
        continue;
      }
      const removed: number[] = [];
      const added: number[] = [];
      for (; k < rows.length && rows[k]!.t !== ' '; k++) (rows[k]!.t === '-' ? removed : added).push(k);
      removed.forEach((r, x) => {
        const a = added[x];
        const was = rows[r]!.line;
        if (a === undefined) return void (text[r] = shortLine(was, limit));
        const now = rows[a]!.line;
        if (was.length > limit || now.length > limit) [text[r], text[a]] = excerptPair(was, now);
      });
      for (const a of added.slice(removed.length)) text[a] = shortLine(rows[a]!.line, limit);
    }
  }
  const changed = (k: number) => {
    const t = rows[k]?.t;
    return t !== undefined && t !== ' ';
  };
  const near = (k: number) => changed(k) || changed(k - 1) || changed(k + 1);
  const out: string[] = [];
  let skipped = false;
  rows.forEach((r, k) => {
    if (!near(k)) {
      skipped = true;
      return;
    }
    if (skipped) out.push('  …');
    skipped = false;
    out.push(`${r.t} ${text[k]}`);
  });
  if (skipped && out.length) out.push('  …');
  return out.join('\n');
}

/**
 * A line diff (longest common subsequence) of two texts, as `- ` / `+ ` lines with one line of context
 * around each change and `…` for what is left out. Undefined when the texts are too long to diff.
 */
export function lineDiff(before: string, after: string): string | undefined {
  const rows = diffRows(before.split('\n'), after.split('\n'));
  return rows && renderRows(rows);
}
