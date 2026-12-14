import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AgentEventDraft } from '@oide/protocol';
import { AcpTranslator, acpTokenUsage, acpToolResultText, agyModeId, agyQuotaNotice, oideModeOf, stepsToTodos, withoutQuotaNotice } from './translate.js';

/** The `session/update` params agy sent in a real recording (tools/agy-fixtures). */
function updates(name: string): unknown[] {
  const file = fileURLToPath(new URL(`../../../../tools/agy-fixtures/fixtures/real-${name}.jsonl`, import.meta.url));
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { dir: string; msg: { method?: string; params?: unknown } })
    .filter((e) => e.dir === 'in' && e.msg.method === 'session/update')
    .map((e) => e.msg.params);
}

function run(name: string): { events: AgentEventDraft[]; commands: string[][] } {
  const t = new AcpTranslator();
  const commands: string[][] = [];
  t.onCommands = (c) => commands.push(c);
  const events = updates(name).flatMap((u) => t.update(u));
  events.push(...t.endTurn({ stopReason: 'end_turn' }));
  return { events, commands };
}

describe('AcpTranslator on real agy 1.5.20 recordings', () => {
  it('turns a tool turn into tool uses, results, todos, text and context', () => {
    const { events, commands } = run('tools');
    const uses = events.filter((e): e is Extract<AgentEventDraft, { type: 'tool-use' }> => e.type === 'tool-use');
    expect(uses.map((u) => u.name)).toEqual(expect.arrayContaining(['update_steps', 'run_command', 'read_file', 'write_file', 'edit_file']));
    // One tool-use per tool call, however many updates it gets.
    expect(new Set(uses.map((u) => u.toolUseId)).size).toBe(uses.length);
    const git = uses.find((u) => u.name === 'run_command' && (u.input as { CommandLine?: string }).CommandLine === 'git status')!;
    const result = events.find((e) => e.type === 'tool-result' && e.toolUseId === git.toolUseId) as Extract<AgentEventDraft, { type: 'tool-result' }>;
    expect(result.isError).toBe(false);
    expect(result.content).toMatch(/nothing to commit, working tree clean/);
    const write = uses.find((u) => u.name === 'write_file')!;
    expect((events.find((e) => e.type === 'tool-result' && e.toolUseId === write.toolUseId) as { content: string }).content).toMatch(/^Wrote .*notes\.txt$/);
    const todos = events.filter((e): e is Extract<AgentEventDraft, { type: 'todos' }> => e.type === 'todos');
    expect(todos[0]!.todos[0]).toEqual({ content: 'List files in current folder', status: 'in_progress' });
    expect(todos.at(-1)!.todos.every((t) => t.status === 'completed')).toBe(true);
    expect(events.some((e) => e.type === 'assistant-text' && /DONE/.test(e.text))).toBe(true);
    expect(events.filter((e) => e.type === 'context-usage').at(-1)).toMatchObject({ window: 1048576 });
    expect(commands[0]).toEqual(expect.arrayContaining(['compact', 'goal', 'plan']));
    // Text is streamed as partial deltas and collected into one assistant-text before the next tool.
    const firstText = events.findIndex((e) => e.type === 'assistant-text');
    expect(events.slice(0, firstText).some((e) => e.type === 'partial' && e.kind === 'text')).toBe(true);
  });

  it('marks a denied command failed with agy’s reason', () => {
    const { events } = run('deny');
    const r = events.find((e) => e.type === 'tool-result') as Extract<AgentEventDraft, { type: 'tool-result' }>;
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/user denied permission/);
  });

  it('collects thought chunks into one thinking event and maps the mode update', () => {
    const { events } = run('modes');
    const thinking = events.filter((e) => e.type === 'thinking');
    expect(thinking).toHaveLength(1);
    expect((thinking[0] as { text: string }).text.length).toBeGreaterThan(100);
    expect(events).toContainEqual({ type: 'mode-changed', mode: 'plan' });
  });

  it('names oIDE’s MCP tools the way agy calls them', () => {
    const { events } = run('mcp');
    expect(events.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name)).toEqual(['mcp_oide_set_title', 'mcp_oide_submit_for_review']);
  });

  it('reports slash commands once until they change, and ignores unknown or malformed updates', () => {
    const t = new AcpTranslator();
    const seen: string[][] = [];
    t.onCommands = (c) => seen.push(c);
    const cmds = { sessionId: 's', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }, { name: 'bad name!' }] } };
    t.update(cmds);
    t.update(cmds);
    expect(seen).toEqual([['compact']]);
    expect(t.update({ sessionId: 's', update: { sessionUpdate: 'something_new', x: 1 } })).toEqual([]);
    expect(t.update({ nope: true })).toEqual([]);
    expect(t.update({ sessionId: 's', update: { sessionUpdate: 'usage_update', used: 5, size: 0 } })).toEqual([]);
  });

  it('ends turns: success, cancelled (like an interrupted Claude turn) and refusal', () => {
    const t = new AcpTranslator();
    t.update({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Shall I go on?' } } });
    const ok = t.endTurn({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, thoughtTokens: 3, cachedReadTokens: 7, cachedWriteTokens: 1 } });
    expect(ok).toEqual([
      { type: 'assistant-text', text: 'Shall I go on?' },
      { type: 'usage', usage: { input: 10, output: 5, cacheRead: 7, cacheCreation: 1 }, totalsOnly: true },
      { type: 'result', subtype: 'success', isError: false, text: 'Shall I go on?', usage: { input: 10, output: 5, cacheRead: 7, cacheCreation: 1 } },
    ]);
    expect(t.endTurn({ stopReason: 'cancelled' }).at(-1)).toEqual({ type: 'result', subtype: 'error_during_execution', isError: true });
    expect(t.endTurn({ stopReason: 'refusal' }).at(-1)).toMatchObject({ subtype: 'refusal', isError: true });
  });
});

describe('ACP helpers', () => {
  it('maps modes both ways; Bypass has no agy mode', () => {
    expect(agyModeId('acceptEdits')).toBe('accept-edits');
    expect(agyModeId('bypassPermissions')).toBeUndefined();
    expect(oideModeOf('auto')).toBe('auto');
    expect(oideModeOf('turbo')).toBeUndefined();
  });

  it('reads update_steps into todos and skips malformed steps', () => {
    expect(stepsToTodos({ steps: [{ title: 'a', status: 'done' }, { title: '', status: 'pending' }, { status: 'x' }, { title: 'b', status: 'weird' }] })).toEqual([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'pending' },
    ]);
    expect(stepsToTodos({})).toBeUndefined();
  });

  it('reads tool results from content blocks, else raw output, and caps them', () => {
    expect(acpToolResultText({ rawOutput: { output: 'out' } })).toBe('out');
    expect(acpToolResultText({ rawOutput: {} })).toBe('');
    expect(acpToolResultText({ content: [{ type: 'diff', path: '/x', oldText: 'a', newText: 'b' }] })).toBe('Edited /x');
    expect(acpToolResultText({ rawOutput: 'x'.repeat(60_000) }).length).toBe(50_001);
    expect(acpTokenUsage(undefined)).toEqual({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
  });
});

describe('agy quota notice (real-quota.jsonl, real-load-subagents.jsonl)', () => {
  const NOTICE = '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 165h17m45s.\n';
  const RESET_MS = ((165 * 60 + 17) * 60 + 45) * 1000;

  it('reads the notice and its reset time', () => {
    expect(agyQuotaNotice(NOTICE)).toEqual({ message: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 165h17m45s.', resetInMs: RESET_MS });
    expect(agyQuotaNotice('⚠ Individual quota reached. Resets in 2m.')?.resetInMs).toBe(120_000);
    expect(agyQuotaNotice('⚠ Individual quota reached. Resets in 1d2h.')?.resetInMs).toBe(26 * 3_600_000);
    expect(agyQuotaNotice('⚠ Individual quota reached. Resets in 1h 5m.')?.resetInMs).toBe(65 * 60_000);
    // No reset time said: the notice still counts, without a time.
    expect(agyQuotaNotice('⚠ Team quota reached.')).toEqual({ message: 'Team quota reached.' });
  });

  it("never takes the model's own prose for the notice", () => {
    expect(agyQuotaNotice('The daily quota reached its limit in the test, so I retried.')).toBeUndefined();
    expect(agyQuotaNotice('Fixed the bug where ⚠ was shown.')).toBeUndefined();
    expect(agyQuotaNotice('')).toBeUndefined();
    // agy puts its notice last: one the model quotes before more of its own text is not agy's.
    expect(agyQuotaNotice(`The CLI printed:${NOTICE}so I parse that line now.`)).toBeUndefined();
  });

  it("removes only the notices that end the agent's text", () => {
    expect(withoutQuotaNotice(`Waiting for the audit results.${NOTICE}`)).toBe('Waiting for the audit results.');
    expect(withoutQuotaNotice(`${NOTICE}${NOTICE}`).trim()).toBe('');
    const quoted = `The CLI printed:${NOTICE}so I parse that line now.`;
    expect(withoutQuotaNotice(quoted)).toBe(quoted);
  });

  it('counts as work only text, thoughts, plans and tool calls not yet finished', () => {
    const t = new AcpTranslator();
    const up = (update: Record<string, unknown>) => ({ sessionId: 's', update });
    expect(t.isWork(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }))).toBe(true);
    expect(t.isWork(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } }))).toBe(false);
    expect(t.isWork(up({ sessionUpdate: 'usage_update', used: 1, size: 2 }))).toBe(false);
    expect(t.isWork(up({ sessionUpdate: 'session_info_update', title: 'T' }))).toBe(false);
    const call = up({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'run_command', status: 'completed', rawInput: {} });
    expect(t.isWork(call)).toBe(true);
    t.update(call);
    // A late update for a call that already finished is not new work.
    expect(t.isWork(up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' }))).toBe(false);
    expect(t.isWork(up({ sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'in_progress' }))).toBe(true);
  });

  it('closeTurn shows what was said and carries nothing into the next turn', () => {
    const t = new AcpTranslator();
    t.update({ sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'run_command', status: 'in_progress', rawInput: {} } });
    t.update({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Checking.${NOTICE}` } } });
    expect(t.closeTurn()).toEqual([{ type: 'assistant-text', text: 'Checking.' }]);
    expect(t.hasOpenTools()).toBe(false);
    expect(t.endTurn({ stopReason: 'end_turn' })).toEqual([{ type: 'result', subtype: 'success', isError: false }]);
  });

  it('a turn agy ended with the notice is a rate limit, not a success', () => {
    const t = new AcpTranslator(undefined, () => 1_000);
    const events = updates('quota').flatMap((u) => t.update(u));
    events.push(...t.endTurn({ stopReason: 'end_turn' }));
    expect(events.filter((e) => e.type === 'assistant-text')).toEqual([]);
    const limit = events.find((e) => e.type === 'rate-limit') as Extract<AgentEventDraft, { type: 'rate-limit' }>;
    // Both prompts' notices fed as one turn: the one that ends the text counts ("Resets in 165h17m44s").
    expect(limit.resetAt).toBe(1_000 + RESET_MS - 1000);
    expect(limit.message).toMatch(/^Antigravity: Individual quota reached/);
    expect(events.at(-1)).toMatchObject({ type: 'result', subtype: 'error', isError: true, apiErrorStatus: 429 });
  });

  it('a cancelled turn is never a rate limit, and the next turn starts clean', () => {
    const t = new AcpTranslator();
    const cancelled = [...updates('quota').flatMap((u) => t.update(u)), ...t.endTurn({ stopReason: 'cancelled' })];
    expect(cancelled.some((e) => e.type === 'rate-limit')).toBe(false);
    t.beginTurn();
    expect(t.endTurn({ stopReason: 'end_turn' }).at(-1)).toMatchObject({ type: 'result', subtype: 'success' });
  });

  it('a session an oIDE agent ran: invoke_subagent calls, its text, and the notice', () => {
    const t = new AcpTranslator();
    const events = updates('load-subagents').flatMap((u) => t.update(u));
    events.push(...t.endTurn({ stopReason: 'end_turn' }));
    const subs = events.filter((e): e is Extract<AgentEventDraft, { type: 'tool-use' }> => e.type === 'tool-use' && e.name === 'invoke_subagent');
    expect(subs).toHaveLength(3);
    expect(subs[0]!.input).toMatchObject({ Role: 'Desktop Main Security Auditor', TypeName: 'research', Prompt: expect.stringMatching(/^Audit /) });
    // It returned at once with no output: the subagent runs in the background.
    expect(events.filter((e) => e.type === 'tool-result' && subs.some((s) => s.toolUseId === e.toolUseId)).map((e) => (e as { content: string }).content)).toEqual(['', '', '']);
    expect(events.some((e) => e.type === 'rate-limit')).toBe(true);
    expect(t.hasOpenTools()).toBe(false);
  });

  it('a tool call still running keeps the turn open until it finishes', () => {
    const t = new AcpTranslator();
    t.update({ sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'npm test' } } });
    expect(t.hasOpenTools()).toBe(true);
    t.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' } });
    expect(t.hasOpenTools()).toBe(false);
  });
});

/**
 * Background commands, recorded with agy 1.5.30 (`record.mjs background`; wiki: antigravity, "Background commands").
 * run_command with WaitMsBeforeAsync goes async and its tool call stays in_progress past the turn; manage_task
 * {Action: status | kill} reads or stops it; the run_command call ends later with rawOutput {output, exit_code}.
 * Each prompt's response ends a turn, as in the driver.
 */
describe('AcpTranslator on the real agy 1.5.30 background recording', () => {
  function runTurns(name: string): AgentEventDraft[] {
    const file = fileURLToPath(new URL(`../../../../tools/agy-fixtures/fixtures/real-${name}.jsonl`, import.meta.url));
    const t = new AcpTranslator();
    const out: AgentEventDraft[] = [];
    for (const l of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const e = JSON.parse(l) as { dir: string; msg: { method?: string; params?: unknown; result?: { stopReason?: string } } };
      if (e.dir !== 'in') continue;
      if (e.msg.method === 'session/update') out.push(...t.update(e.msg.params));
      else if (!e.msg.method && e.msg.result?.stopReason) out.push(...t.endTurn(e.msg.result as { stopReason: string }));
    }
    return out;
  }
  const uses = (ev: AgentEventDraft[]) => ev.filter((e): e is Extract<AgentEventDraft, { type: 'tool-use' }> => e.type === 'tool-use');
  const resultOf = (ev: AgentEventDraft[], id: string) => ev.filter((e): e is Extract<AgentEventDraft, { type: 'tool-result' }> => e.type === 'tool-result' && e.toolUseId === id);

  it('replays without throwing or unknown events; a killed watcher ends failed in the next turn, a finished one with exit 0', () => {
    let ev: AgentEventDraft[] = [];
    expect(() => (ev = runTurns('background'))).not.toThrow();
    expect(ev.filter((e) => e.type === 'unknown')).toEqual([]);
    const tick = uses(ev).find((u) => u.name === 'run_command' && (u.input as { CommandLine?: string }).CommandLine === 'node tick.js')!;
    expect(tick.input).toMatchObject({ WaitMsBeforeAsync: 2000 });
    const tickEnd = resultOf(ev, tick.toolUseId);
    expect(tickEnd).toEqual([expect.objectContaining({ isError: true, content: expect.stringMatching(/^Command was terminated by signal or canceled\./) })]);
    expect(ev.indexOf(tickEnd[0]!)).toBeGreaterThan(ev.findIndex((e) => e.type === 'result'));
    const tasks = uses(ev).filter((u) => u.name === 'manage_task').map((u) => (u.input as { Action: string }).Action);
    expect(tasks).toEqual(['status', 'kill', 'status']);
    const later = uses(ev).find((u) => (u.input as { CommandLine?: string }).CommandLine === 'node later.js')!;
    expect(resultOf(ev, later.toolUseId)).toEqual([expect.objectContaining({ isError: false, content: expect.stringMatching(/Command exited with code 0\./) })]);
  });

  it('a process tree ended from outside agy (ADR 0054) reads as an ordinary exit with code 1, and agy wakes the agent', () => {
    let ev: AgentEventDraft[] = [];
    expect(() => (ev = runTurns('background-kill-tree'))).not.toThrow();
    expect(ev.filter((e) => e.type === 'unknown')).toEqual([]);
    const tick = uses(ev).find((u) => u.name === 'run_command')!;
    // agy says "completed": nothing in the update tells a stop from a crash.
    expect(resultOf(ev, tick.toolUseId)).toEqual([expect.objectContaining({ isError: false, content: expect.stringMatching(/^Duration: \d+s\nCommand exited with code 1\./) })]);
    expect(uses(ev).some((u) => u.name === 'manage_task')).toBe(false);
  });
});
