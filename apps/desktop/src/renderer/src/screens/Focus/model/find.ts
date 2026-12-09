/**
 * Find in transcript (Focus, Ctrl/Cmd+F): pure, case-insensitive plain-text matching over the row
 * model, not the DOM, so rows the virtualizer has not rendered are found too. Only the rows built
 * from the history loaded so far are searched (older pages load on demand).
 *
 * A match is one occurrence of the query in a row's searchable text. It is identified by the row
 * key and its occurrence number within that row, so the current match stays put when rows are
 * appended (live events) or prepended (an older page).
 */
import type { ViewRow } from '../components/rows';
import { toolLineLabel, toolMeta } from './transcript';

export interface FindMatch {
  /** Index into the rows that were searched. */
  rowIndex: number;
  /** Row key (stable across rebuilds). */
  key: string;
  /** Row seq (rows are in seq order); used to re-anchor when a row disappears. */
  seq: number;
  /** 0-based occurrence of the query within this row. */
  occurrence: number;
}

/** What identifies the current match across row rebuilds. */
export type FindAnchor = Pick<FindMatch, 'key' | 'seq' | 'occurrence'>;

/**
 * The text a row shows, roughly as on screen: user text, assistant Markdown source, tool labels and
 * their right-hand meta, notices, callout titles and messages, review summaries and checks. Collapsed
 * content (tool output, thinking) is not searched, since a match there would not be visible.
 */
export function rowText(row: ViewRow): string {
  switch (row.kind) {
    case 'user':
      return [row.origin === 'oide' ? 'Sent by oIDE' : '', row.text, ...(row.attachments ?? []).map((a) => a.name)].filter(Boolean).join('\n');
    case 'assistant':
      return row.text;
    case 'thinking':
      return 'Thinking';
    case 'tools':
      return row.lines
        .map((l) => {
          const meta = toolMeta(l).text;
          return meta ? `${toolLineLabel(l)}  ${meta}` : toolLineLabel(l);
        })
        .join('\n');
    case 'subagent':
      return ['Subagent', row.description, row.subagentType ?? ''].filter(Boolean).join('\n');
    case 'notice':
      return row.text;
    case 'oide-notice':
      return row.line;
    case 'result':
      if (row.localCommand) return `/${row.localCommand} finished`;
      if (!row.isError) return 'Turn finished';
      return row.subtype === 'error_during_execution' ? 'Turn stopped' : `Turn ended with an error (${row.subtype})`;
    case 'error':
      return `${row.code === 'auth' ? 'Signed out of Claude Code CLI' : 'The agent hit an error'}\n${row.message}`;
    case 'rate-limit':
      return `Paused by plan limit\n${row.message}`;
    case 'review':
      return ['Submitted for review', row.summary, ...row.checks.map((c) => (c.detail ? `${c.name} · ${c.detail}` : c.name))].join('\n');
    case 'sub-intro':
      return `Task from the lead agent\n${row.task}`;
    case 'sub-outro':
      return row.done && row.report ? `Report to the lead agent\n${row.report}` : '';
  }
}

// Rows are rebuilt as new objects when their events change, so caching on the object is exact.
const lowered = new WeakMap<object, string>();
function haystack(row: ViewRow): string {
  let s = lowered.get(row);
  if (s === undefined) {
    s = rowText(row).toLowerCase();
    lowered.set(row, s);
  }
  return s;
}

/**
 * Every non-overlapping occurrence of `query` in `rows`, in row order. Case-insensitive plain text
 * (no regex, no trimming: "foo " finds "foo " only); a blank query matches nothing.
 */
export function findMatches(rows: readonly ViewRow[], query: string): FindMatch[] {
  const q = query.toLowerCase();
  if (!q.trim()) return [];
  const out: FindMatch[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const text = haystack(row);
    let at = text.indexOf(q);
    let occurrence = 0;
    while (at !== -1) {
      out.push({ rowIndex: i, key: row.key, seq: row.seq, occurrence: occurrence++ });
      at = text.indexOf(q, at + q.length);
    }
  }
  return out;
}

/**
 * Where the current match went after the rows changed: the same row and occurrence if it is still
 * there, else the first match at or after its place, else the last match. -1 when nothing matches.
 */
export function relocate(matches: readonly FindMatch[], anchor: FindAnchor | null): number {
  if (!matches.length) return -1;
  if (!anchor) return 0;
  const same = matches.findIndex((m) => m.key === anchor.key && m.occurrence === anchor.occurrence);
  if (same !== -1) return same;
  const sameRow = matches.findLastIndex((m) => m.key === anchor.key);
  if (sameRow !== -1) return sameRow;
  const after = matches.findIndex((m) => m.seq >= anchor.seq);
  return after === -1 ? matches.length - 1 : after;
}

/** Where a new query starts: the first match at or after `fromRow`, else the closest one before it. */
export function startIndex(matches: readonly FindMatch[], fromRow: number): number {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.rowIndex >= fromRow);
  return i === -1 ? matches.length - 1 : i;
}

/** Next (+1) or previous (-1) match, wrapping around. */
export function stepIndex(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}

/** "3 of 12", "No results", or "" before anything is typed. */
export function countLabel(current: number, count: number, query: string): string {
  if (!query.trim()) return '';
  if (!count) return 'No results';
  return `${current + 1} of ${count}`;
}
