import { describe, expect, it } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';
import type { ViewRow } from '../components/rows';
import { countLabel, findMatches, relocate, rowText, startIndex, stepIndex } from './find';
import { buildRows } from './transcript';

const mk = (drafts: AgentEventDraft[], from = 0): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: from + i, ts: 1000 + from + i }));

const events = mk([
  { type: 'user-text', text: 'Please fix the Parser bug' },
  { type: 'assistant-text', text: 'Looking at the **parser** now. The parser is in `src/parser.ts`.' },
  { type: 'tool-use', toolUseId: 'r1', name: 'Read', input: { file_path: 'src/parser.ts' } },
  { type: 'tool-use', toolUseId: 'b1', name: 'Bash', input: { command: 'pnpm test' } },
  { type: 'tool-result', toolUseId: 'r1', isError: false, content: 'export {}' },
  { type: 'tool-result', toolUseId: 'b1', isError: true, content: 'FAIL parser.test.ts\nmore' },
  { type: 'thinking', text: 'the parser secret plan' },
  { type: 'assistant-text', text: 'Done.' },
], 20);
const rows: ViewRow[] = buildRows(events);

describe('rowText', () => {
  it('uses what each row shows: user text, Markdown source, tool labels and meta', () => {
    expect(rowText(rows[0]!)).toBe('Please fix the Parser bug');
    expect(rowText(rows[1]!)).toContain('**parser**');
    const tools = rows.find((r) => r.kind === 'tools')!;
    expect(rowText(tools)).toBe('Read src/parser.ts\nBash pnpm test  FAIL parser.test.ts');
  });

  it('does not search collapsed thinking text', () => {
    const thinking = rows.find((r) => r.kind === 'thinking')!;
    expect(rowText(thinking)).toBe('Thinking');
  });

  it('covers notices, errors, results and the subagent rows', () => {
    expect(rowText({ kind: 'notice', key: 'n', seq: 1, v: 1, tone: 'info', text: 'Interrupted by you' })).toBe('Interrupted by you');
    expect(rowText({ kind: 'error', key: 'e', seq: 1, v: 1, message: 'boom' })).toBe('The agent hit an error\nboom');
    expect(rowText({ kind: 'result', key: 'r', seq: 1, v: 1, isError: false, subtype: 'success' })).toBe('Turn finished');
    expect(rowText({ kind: 'sub-intro', key: 'i', seq: -1, v: 0, task: 'Write tests' })).toContain('Write tests');
    expect(rowText({ kind: 'sub-outro', key: 'o', seq: 9, v: 0, done: false })).toBe('');
  });
});

describe('findMatches', () => {
  it('finds every occurrence, case-insensitively, with its row and occurrence number', () => {
    const m = findMatches(rows, 'PARSER');
    expect(m.map((x) => [x.rowIndex, x.occurrence])).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
      [2, 1],
    ]);
    expect(m[0]).toMatchObject({ key: rows[0]!.key, seq: rows[0]!.seq });
  });

  it('is plain text, not a regex, and a blank query matches nothing', () => {
    expect(findMatches(rows, '**parser**')).toHaveLength(1);
    expect(findMatches(rows, '.*')).toHaveLength(0);
    expect(findMatches(rows, '')).toEqual([]);
    expect(findMatches(rows, '   ')).toEqual([]);
  });

  it('finds rows that were never rendered (5,000 rows, fast)', () => {
    const many = buildRows(mk(Array.from({ length: 5000 }, (_, i) => ({ type: 'user-text', text: i === 4321 ? 'the needle' : `message ${i}` }) as AgentEventDraft)));
    const t = performance.now();
    const m = findMatches(many, 'needle');
    expect(performance.now() - t).toBeLessThan(200);
    expect(m).toHaveLength(1);
    expect(m[0]!.rowIndex).toBe(4321);
  });
});

describe('relocate: the current match stays put when rows change', () => {
  it('keeps the same match when rows are appended or prepended', () => {
    const before = findMatches(rows, 'parser');
    const anchor = before[3]!; // the tools row
    const appended = buildRows([...events, ...mk([{ type: 'assistant-text', text: 'parser again' }], 100)]);
    const after = findMatches(appended, 'parser');
    expect(after).toHaveLength(before.length + 1);
    expect(after[relocate(after, anchor)]).toEqual(anchor);

    const older = mk([{ type: 'user-text', text: 'old parser note' }], 0);
    const prepended = buildRows([...older, ...events]);
    const shifted = findMatches(prepended, 'parser');
    const i = relocate(shifted, anchor);
    expect(shifted[i]).toMatchObject({ key: anchor.key, occurrence: anchor.occurrence, rowIndex: anchor.rowIndex + 1 });
  });

  it('falls back to the next match by seq, then the last, and -1 without matches', () => {
    const m = findMatches(rows, 'parser');
    expect(relocate(m, { key: 'gone', seq: rows[1]!.seq, occurrence: 0 })).toBe(1);
    expect(relocate(m, { key: 'gone', seq: 10_000, occurrence: 0 })).toBe(m.length - 1);
    expect(relocate(m, null)).toBe(0);
    expect(relocate([], null)).toBe(-1);
  });
});

describe('navigation helpers', () => {
  it('startIndex: first match at or after the row, else the closest before', () => {
    const m = findMatches(rows, 'parser');
    expect(startIndex(m, 0)).toBe(0);
    expect(startIndex(m, 2)).toBe(4);
    expect(startIndex(m, 50)).toBe(m.length - 1);
    expect(startIndex([], 0)).toBe(-1);
  });

  it('stepIndex wraps both ways', () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });

  it('countLabel', () => {
    expect(countLabel(2, 12, 'x')).toBe('3 of 12');
    expect(countLabel(-1, 0, 'x')).toBe('No results');
    expect(countLabel(-1, 0, '')).toBe('');
  });
});
