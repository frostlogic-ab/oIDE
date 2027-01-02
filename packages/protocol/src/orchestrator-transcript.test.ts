import { describe, expect, it } from 'vitest';
import type { AgentEvent } from './events.js';
import { ORCHESTRATOR_QUIET_REPLY } from './orchestrator.js';
import { ACTION_REASON_MAX, actionVerbText, transcriptEntries, transcriptLines, transcriptLineText } from './orchestrator-transcript.js';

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

  it("leaves out the CLI's own line about an interruption, not a message that mentions one", () => {
    const mentions = 'Why does it say "[Request interrupted by user]" here?';
    const lines = transcriptLines([
      ev('user-text', { text: 'Plan the shop' }),
      ev('user-text', { text: '[Request interrupted by user]' }),
      ev('user-text', { text: '[Request interrupted by user for tool use]' }),
      ev('user-text', { text: mentions }),
    ]);
    expect(lines.map((l) => [l.kind, transcriptLineText(l)])).toEqual([
      ['person', 'Plan the shop'],
      ['person', mentions],
    ]);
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
      [0, 10, 'Opened the Agents screen'],
      [2, 30, 'Thanks'],
      [3, 40, 'Could not open the Agents screen'],
      [5, 60, 'Opened the Agents screen…'],
    ]);
    expect(entries.map((e) => e.line)).toEqual(transcriptLines(events));
  });
});

describe('a step that failed', () => {
  const invoke = (command: string, input: unknown, result: unknown, isError = true) => transcriptLines(call('i', 'mcp__oide__oide_invoke', { command, input }, result, isError))[0]!;
  const refused = (message: string) => ({ ok: false, error: { code: 'forbidden', message } });
  const update = (patch: unknown) => invoke('settings.update', { patch }, refused('No.'));
  const block = (anchor: string, projectId = 'p1') => ({ to: 'settings', section: 'projects', anchor, projectId });

  it('a refused landing change says why and links to How work lands of that project', () => {
    const line = invoke('settings.update', { patch: { agents: { landing: { mode: { p1: 'merge_main' } } } } }, refused('How work lands was not changed.'));
    expect(line).toMatchObject({ state: 'failed', reason: 'How work lands was not changed.', open: block('landing') });
    expect(transcriptLineText(line)).toBe('Could not change Landing on the Autopilot line: how work lands: merge into main');
  });

  it('a refused settings change links to the block that holds the setting', () => {
    const open = (patch: unknown) => (update(patch) as { open?: unknown }).open;
    expect(open({ agents: { landing: { localMerge: { p1: { push: true } } } } })).toEqual(block('landing'));
    // Settings on two stages of the line: the line says "Settings", and still opens the block.
    expect(open({ ui: { accent: '#7FC8A9' }, agents: { landing: { mode: { p1: 'merge_main' } } } })).toEqual(block('landing'));
    expect(open({ agents: { verification: { gateBatch: { p1: 2 } } } })).toEqual(block('checks'));
    expect(open({ agents: { landing: { keepBoth: { p1: false } } } })).toEqual(block('keep-both'));
    expect(open({ agents: { landing: { mode: null } } })).toEqual({ to: 'settings', section: 'projects' });
    expect(open({ agents: { verification: { reviewer: true } } })).toEqual({ to: 'settings', section: 'agents', anchor: 'verify' });
    expect(open({ agents: { maxRunning: 5 } })).toEqual({ to: 'settings', section: 'agents', anchor: 'max-running' });
    expect(open({ orchestrator: { bypassApprovals: true } })).toEqual({ to: 'settings', section: 'orchestrator', anchor: 'orchestrator-approvals' });
    expect(open({ ui: { accent: '#7FC8A9' } })).toEqual({ to: 'settings', section: 'look' });
    expect(open({})).toEqual({ to: 'settings' });
    expect(invoke('checks.save', { projectId: 'p1', checks: [] }, refused('No.'))).toMatchObject({ open: block('checks') });
    expect(invoke('projects.trust', { projectId: 'p1', trusted: true }, refused('No.'))).toMatchObject({ open: block('project') });
  });

  it('keeps the link to a board or an agent', () => {
    const [moved] = transcriptLines(call('m', 'mcp__oide__board_update', { id: 'b1', ops: [{ op: 'move_card', cardId: 'c_1', column: 'Done' }] }, 'The board changed.', true));
    expect(moved).toMatchObject({ open: { to: 'artifact', artifactId: 'b1', cardId: 'c_1' }, reason: 'The board changed.' });
    expect(invoke('git.mergeLocal', { agentId: 'ag1' }, refused('Conflicts.'))).toMatchObject({ open: { to: 'agent', agentId: 'ag1' }, reason: 'Conflicts.' });
  });

  it('without a place to open: its reason and no link', () => {
    const lines = transcriptLines([
      ...call('n', 'mcp__oide__oide_invoke', { command: 'notifications.pause', input: {} }, refused('Only the person pauses notifications.'), true),
      ...call('u', 'mcp__oide__ui_open', { target: 'agent', id: 'gone' }, { ok: false, reason: 'No live agent with that id.' }, true),
      ...call('w', 'mcp__oide__artifacts_write', { id: 'd1' }, 'Not saved.', true),
    ]);
    expect(lines.map((l) => [transcriptLineText(l), (l as { reason?: string }).reason])).toEqual([
      ['Could not pause Notifications', 'Only the person pauses notifications.'],
      ['Could not open an agent', 'No live agent with that id.'],
      ['Could not change an artifact', 'Not saved.'],
    ]);
    for (const l of lines) expect(l).not.toHaveProperty('open');
  });

  it('cuts a long reason, and makes it one line of plain text', () => {
    const raw = (content: string) => {
      const line = transcriptLines([ev('tool-use', { toolUseId: 'r', name: 'mcp__oide__ui_open', input: { target: 'screen', id: 'wall' } }), ev('tool-result', { toolUseId: 'r', isError: true, content })])[0]!;
      return (line as { reason?: string }).reason;
    };
    expect(raw('<tool_use_error>First\n\n  \u001b[31msecond\u001b[0m\tthird\u202e</tool_use_error>')).toBe('First second third');
    expect(raw('<b>Bold</b> stays text')).toBe('<b>Bold</b> stays text');
    const long = raw('line\n'.repeat(5000))!;
    expect(long.length).toBeLessThanOrEqual(ACTION_REASON_MAX);
    expect(long).toMatch(/^line line .*…$/);
    // An answer without a message shows none, never its JSON.
    expect(raw('{"ok":false}')).toBeUndefined();
    expect(raw('')).toBeUndefined();
  });

  it('a step that worked has no reason and keeps its verb and link', () => {
    expect(invoke('settings.update', { patch: { agents: { landing: { mode: { p1: 'merge_main' } } } } }, { message: 'x' }, false)).toEqual({
      key: 'o:ti', at: expect.any(Number), kind: 'action', verb: 'Changed', name: 'Landing', rest: 'on the Autopilot line: how work lands: merge into main', open: { to: 'autopilot', node: 'landing', projectId: 'p1' }, state: 'done',
    });
  });

  it.each([
    ['Paused', 'pause'],
    ['Resumed', 'resume'],
    ['Changed', 'change'],
    ['Merged', 'merge'],
    ['Noted', 'note'],
    ['Forgot', 'forget'],
    ['Ran', 'run'],
    ['Wrote to', 'write to'],
    ['Added', 'add'],
    ['Followed', 'follow'],
    ['Stopped following', 'stop following'],
    ['Commented on', 'comment on'],
    ['Made 3 changes to', 'make 3 changes to'],
    ['Created design', 'create design'],
    ['Started a conversation on', 'start a conversation on'],
  ])('%s reads "Could not %s"', (verb, asked) => {
    expect(actionVerbText({ verb, state: 'failed' })).toBe(`Could not ${asked}`);
    expect(actionVerbText({ verb, state: 'done' })).toBe(verb);
  });
});
