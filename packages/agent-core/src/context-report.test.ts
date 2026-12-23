import { ORCHESTRATOR_HELLO, ORCHESTRATOR_QUIET_REPLY, ORCHESTRATOR_RESTART_NOTE, orchestratorChangesBlock, type AgentEvent, type AgentEventDraft } from '@oide/protocol';
import { describe, expect, it } from 'vitest';
import { contextReport } from './context-report.js';

const MINUTE = 60_000;

/** A hand-made event list: each entry is one event a minute after the one before, or `at` minutes from the start. */
function timeline(drafts: Array<AgentEventDraft & { at?: number }>): AgentEvent[] {
  let minute = -1;
  return drafts.map(({ at, ...d }, seq) => {
    minute = at ?? minute + 1;
    return { ...d, agentId: 'o1', seq, ts: minute * MINUTE } as AgentEvent;
  });
}

const person = (text: string): AgentEventDraft => ({ type: 'user-text', text });
const notice = (text: string): AgentEventDraft => ({ type: 'user-text', text, origin: 'oide', notice: 'An agent finished' });
const say = (messageId: string, text: string): AgentEventDraft => ({ type: 'assistant-text', messageId, text });
const usage = (messageId: string, cacheRead: number, cacheCreation: number, output = 1): AgentEventDraft => ({ type: 'usage', messageId, usage: { input: 0, output, cacheRead, cacheCreation } });
const tool = (toolUseId: string, name: string, input: unknown): AgentEventDraft => ({ type: 'tool-use', toolUseId, name, input });
const toolResult = (toolUseId: string, content: string): AgentEventDraft => ({ type: 'tool-result', toolUseId, isError: false, content });
const end: AgentEventDraft = { type: 'result', subtype: 'success', isError: false };

describe('contextReport', () => {
  it('counts context, tokens, turns per starter and quiet replies, and a messageId seen twice once', () => {
    const r = contextReport(
      timeline([
        person(ORCHESTRATOR_HELLO),
        say('m1', 'Ready.'),
        usage('m1', 0, 40_000),
        end,
        { type: 'usage', usage: { input: 0, output: 9, cacheRead: 0, cacheCreation: 0 }, totalsOnly: true },
        person('What runs?'),
        say('m2', 'Two agents.'),
        usage('m2', 40_000, 1_000),
        // The CLI repeats a message's usage on each of its blocks.
        usage('m2', 40_000, 1_000),
        end,
        notice('Agent A finished.'),
        say('m3', ORCHESTRATOR_QUIET_REPLY),
        usage('m3', 41_000, 300),
        end,
        notice('Agent B failed.'),
        say('m4', 'Agent B failed. Want me to look?'),
        usage('m4', 41_300, 200),
        end,
        // A subagent's own context is not the lead's.
        { ...usage('s1', 0, 900_000), parentToolUseId: 'task-1' } as AgentEventDraft,
      ]),
    );
    expect(r.calls).toBe(4);
    expect(r.context).toEqual({ start: 40_000, end: 41_500, peak: 41_500 });
    expect(r.tokens).toEqual({ cacheRead: 122_300, cacheWritten: 41_500, input: 0, output: 13 });
    expect(r.messages).toEqual({ person: 1, notice: 2, other: 1 });
    expect(r.turns).toEqual({ person: 1, notice: 2, other: 1 });
    expect(r.quietNoticeTurns).toBe(1);
    expect(r.compactions).toBe(0);
    expect(r.cacheRewrites).toEqual([]);
    expect([r.from, r.to]).toEqual([0, 17 * MINUTE]);
  });

  it('shares the growth between two calls over what came in between, by text length', () => {
    const r = contextReport(
      timeline([
        person('x'),
        // The first call's block comes before its usage; its other blocks after it. The next call reads them all.
        say('m1', 'a'.repeat(100)),
        usage('m1', 0, 40_000),
        tool('t1', 'Bash', 'b'.repeat(50)),
        tool('t2', 'mcp__oide__oide_invoke', { command: 'agents.list' }),
        toolResult('t1', 'c'.repeat(250)),
        toolResult('t2', 'd'.repeat(600 - JSON.stringify({ command: 'agents.list' }).length)),
        // This call starts with a tool call, which has no message id: it is its own, not growth it read.
        tool('t3', 'Read', 'e'.repeat(5_000)),
        usage('m2', 40_000, 2_000),
        toolResult('t3', 'f'.repeat(5_000)),
        say('m3', 'Done'),
        usage('m3', 42_000, 500),
        end,
      ]),
    );
    expect(r.growth.estimate).toBe(true);
    expect(r.growth.note).toContain('estimate');
    expect(r.growth.total).toBe(2_500);
    expect(r.growth.replies).toEqual({ count: 2, tokens: 200 });
    expect(r.growth.tools).toEqual({
      'mcp__oide__oide_invoke': { count: 1, tokens: 1_200 },
      Bash: { count: 1, tokens: 600 },
      Read: { count: 1, tokens: 500 },
    });
    expect(r.growth.commands).toEqual({ 'agents.list': { count: 1, tokens: 1_200 } });
    expect(r.growth.person).toEqual({ count: 1, tokens: 0 });
    expect(r.largestSteps).toEqual([
      { call: 2, tokens: 2_000, sources: [{ source: 'command:agents.list', tokens: 1_200 }, { source: 'tool:Bash', tokens: 600 }, { source: 'replies', tokens: 200 }] },
      { call: 3, tokens: 500, sources: [{ source: 'tool:Read', tokens: 500 }] },
    ]);
  });

  it("keeps the person's words apart from what oIDE put before them", () => {
    const words = 'Start the next card.';
    const text = [ORCHESTRATOR_RESTART_NOTE, orchestratorChangesBlock('Max running is now 5 (was 3).'), words].join('\n\n');
    const r = contextReport(timeline([person('x'), usage('m1', 0, 1_000), end, person(text), usage('m2', 1_000, text.length), end]));
    expect(r.turns).toEqual({ person: 2, notice: 0, other: 0 });
    expect(r.growth.person.tokens).toBe(words.length);
    expect(r.growth.other.tokens).toBe(text.length - words.length);
  });

  it('a notice during a turn does not start it; one that came after its last call starts the next', () => {
    const r = contextReport(
      timeline([
        person('Go'),
        usage('m1', 0, 1_000),
        notice('during'),
        usage('m2', 1_000, 10),
        notice('after the last call'),
        end,
        say('m3', ORCHESTRATOR_QUIET_REPLY),
        usage('m3', 1_010, 10),
        end,
        // Woken by nothing oIDE sent: a background task's report.
        usage('m4', 1_020, 10),
        end,
        // A held notice rides with the person's words: their turn.
        notice('held'),
        person('And now?'),
        usage('m5', 1_030, 10),
        end,
        // Interrupted: no result, only the CLI's exit.
        person('Wait'),
        usage('m6', 1_040, 10),
        { type: 'exit', code: 0, signal: null },
      ]),
    );
    expect(r.turns).toEqual({ person: 3, notice: 1, other: 1 });
    expect(r.quietNoticeTurns).toBe(1);
  });

  it('finds compactions and cold cache rewrites, and counts neither as growth', () => {
    const r = contextReport(
      timeline([
        person('x'),
        usage('m1', 0, 50_000),
        end,
        { ...person('Good morning'), at: 500 },
        // Part of it (the tools) can still be cached for another conversation.
        { ...usage('m2', 5_000, 45_100), at: 501 },
        end,
        { type: 'compact', phase: 'started' },
        { type: 'compact', phase: 'done', preTokens: 50_100, postTokens: 9_000 },
        { ...end, localCommand: 'compact' } as AgentEventDraft,
        person('Go on'),
        usage('m3', 0, 12_000),
        end,
      ]),
    );
    expect(r.cacheRewrites).toEqual([{ call: 2, written: 45_100, idleMs: 500 * MINUTE }]);
    expect(r.compactions).toBe(1);
    expect(r.context).toEqual({ start: 50_000, end: 12_000, peak: 50_100 });
    expect(r.growth.total).toBe(100);
    expect(r.turns.person).toBe(3);
  });

  it('counts a renewed session, and its first call as neither growth nor a cold cache rewrite', () => {
    const r = contextReport(
      timeline([person('x'), usage('m1', 0, 30_000), usage('m2', 30_000, 80_000), end, { type: 'session-renewed', sessionId: 's2', previousSessionId: 's1' }, person('Go on'), usage('m3', 0, 32_000), usage('m4', 32_000, 500), end]),
    );
    expect(r.renewals).toBe(1);
    expect(r.cacheRewrites).toEqual([]);
    expect(r.context).toEqual({ start: 30_000, end: 32_500, peak: 110_000 });
    expect(r.growth.total).toBe(80_500);
    expect(r.turns.person).toBe(2);
  });

  it('keeps the ten largest steps, and never a command name oIDE does not have', () => {
    const events: AgentEventDraft[] = [tool('t0', 'oide_invoke', { command: 'my secret plan' }), usage('m0', 0, 1_000)];
    let context = 1_000;
    for (let grown = 1; grown <= 12; grown++) {
      events.push(toolResult('t0', 'x'), usage(`m${grown}`, context, grown));
      context += grown;
    }
    const r = contextReport(timeline(events));
    expect(r.largestSteps.map((s) => s.tokens)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(Object.keys(r.growth.commands)).toEqual(['unknown']);
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  it('reads the context from context-usage when the CLI gives only totals per turn, and an empty list is all zeros', () => {
    const totals: AgentEventDraft = { type: 'usage', usage: { input: 10, output: 5, cacheRead: 100, cacheCreation: 0 }, totalsOnly: true };
    const r = contextReport(timeline([person('Hi'), { type: 'context-usage', used: 20_000, window: 200_000 }, totals, end, person('More'), { type: 'context-usage', used: 21_000, window: 200_000 }, totals, end]));
    expect(r.context).toEqual({ start: 20_000, end: 21_000, peak: 21_000 });
    expect(r.tokens).toEqual({ cacheRead: 200, cacheWritten: 0, input: 20, output: 10 });
    expect(r.growth.person.tokens).toBe(1_000);
    expect(contextReport([])).toMatchObject({ calls: 0, context: { start: 0, end: 0, peak: 0 }, largestSteps: [] });
  });
});
