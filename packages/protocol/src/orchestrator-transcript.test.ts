import { describe, expect, it } from 'vitest';
import type { AgentEvent } from './events.js';
import { ORCHESTRATOR_QUIET_REPLY } from './orchestrator.js';
import { transcriptEntries, transcriptLines, transcriptLineText } from './orchestrator-transcript.js';

/** What main's thread tools add to the panel's line builder; its lines are tested with the panel (transcript.test.ts). */

let seq = 0;
const ev = (type: AgentEvent['type'], fields: object): AgentEvent => ({ agentId: 'o', seq: seq++, ts: seq * 10, type, ...fields }) as unknown as AgentEvent;
const call = (id: string, name: string, input: unknown, result?: unknown, isError = false): AgentEvent[] => [
  ev('tool-use', { toolUseId: id, name, input }),
  ...(result === undefined ? [] : [ev('tool-result', { toolUseId: id, isError, content: JSON.stringify(result) })]),
];

describe('orchestrator transcript entries', () => {
  it('leaves out its quiet reply, its thread look-ups and the topics it notes', () => {
    expect(
      transcriptLines([
        ev('assistant-text', { text: ` ${ORCHESTRATOR_QUIET_REPLY}. ` }),
        ...call('a', 'mcp__oide__thread_search', { words: 'x' }, { lines: [] }),
        ...call('b', 'mcp__oide__thread_read', { ref: 'o:1' }, { lines: [] }),
        ...call('c', 'mcp__oide__topic_set', { title: 'Checkout page' }, { ok: true, topic: { id: 't1', title: 'Checkout page' } }),
      ]),
    ).toEqual([]);
  });

  it('gives each line the event it began with, also when its result replaced it, and its text as the panel shows it', () => {
    seq = 0;
    const wall = { target: 'screen', id: 'wall' };
    const events = [
      ...call('a', 'mcp__oide__ui_open', wall, { ok: true }),
      ev('user-text', { text: 'Thanks' }),
      ...call('b', 'mcp__oide__ui_open', wall, 'denied', true),
      ...call('c', 'mcp__oide__ui_open', wall),
    ];
    const entries = transcriptEntries(events);
    expect(entries.map((e) => [e.seq, e.line.at, transcriptLineText(e.line)])).toEqual([
      [0, 10, 'Opened the Wall'],
      [2, 30, 'Thanks'],
      [3, 40, 'Could not: Opened the Wall'],
      [5, 60, 'Opened the Wall…'],
    ]);
    expect(entries.map((e) => e.line)).toEqual(transcriptLines(events));
  });
});
