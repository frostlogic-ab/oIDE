import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@oide/protocol';
import { fixtureEvents, stamp } from '../test/helpers.js';
import { ToolUseOrigins } from './tool-use-origins.js';

/**
 * Replays the real CLI 2.1.333 planner recording (tools/fake-claude/fixtures/real-planner-subagent.jsonl,
 * cli-integration.md › A planner's subagents): the lead's two Agent calls start a general-purpose and an
 * Explore subagent, each of which calls mcp__oide__board_update (toolu_0004, toolu_0009; the ids its
 * `_meta["claudecode/toolUseId"]` names in real-planner-subagent-prompt-calls.jsonl).
 */
describe('ToolUseOrigins', () => {
  const events = fixtureEvents('real-planner-subagent.jsonl');
  const feed = (o: ToolUseOrigins, es: AgentEvent[] = events) => {
    for (const e of es) o.observe(e);
  };

  it("tells the subagents' board_update calls from the lead's own calls", async () => {
    const o = new ToolUseOrigins();
    feed(o);
    const boardCalls = events.filter((e) => e.type === 'tool-use' && e.name === 'mcp__oide__board_update').map((e) => (e as { toolUseId: string }).toolUseId);
    expect(boardCalls).toEqual(['toolu_0004', 'toolu_0009']);
    for (const id of boardCalls) expect(await o.fromSubagent('agent-1', id, 0)).toBe(true);
    // The lead's Agent calls are its own.
    expect(await o.fromSubagent('agent-1', 'toolu_0001', 0)).toBe(false);
    expect(await o.fromSubagent('agent-1', 'toolu_0006', 0)).toBe(false);
  });

  it('waits for a tool_use line that comes after the call, and counts an id that never comes as a subagent', async () => {
    const o = new ToolUseOrigins();
    const lead = o.fromSubagent('a', 'toolu_lead', 1000);
    const sub = o.fromSubagent('a', 'toolu_sub', 1000);
    feed(o, stamp([{ type: 'tool-use', toolUseId: 'toolu_lead', name: 'mcp__oide__board_update', input: {} }, { type: 'tool-use', toolUseId: 'toolu_sub', name: 'mcp__oide__board_update', input: {}, parentToolUseId: 'toolu_agent' }], 'a'));
    expect(await lead).toBe(false);
    expect(await sub).toBe(true);
    expect(await o.fromSubagent('a', 'toolu_never', 20)).toBe(true);
  });

  it('without a tool_use id, counts the call as a subagent\'s while the lead has one in the foreground', async () => {
    const o = new ToolUseOrigins();
    expect(await o.fromSubagent('a', undefined)).toBe(false);
    feed(o, stamp([{ type: 'tool-use', toolUseId: 'toolu_agent', name: 'Agent', input: { subagent_type: 'Explore' } }], 'a'));
    expect(await o.fromSubagent('a', undefined)).toBe(true);
    feed(o, stamp([{ type: 'tool-result', toolUseId: 'toolu_agent', isError: false, content: 'done' }], 'a', 1));
    expect(await o.fromSubagent('a', undefined)).toBe(false);
  });

  it('originOf keeps a call nobody can place apart from a subagent\'s', async () => {
    const o = new ToolUseOrigins();
    feed(o);
    expect(await o.originOf('agent-1', 'toolu_0004', 0)).toBe('subagent');
    expect(await o.originOf('agent-1', 'toolu_0001', 0)).toBe('lead');
    expect(await o.originOf('agent-1', 'toolu_never', 20)).toBe('unknown');
    expect(await o.originOf('agent-1', undefined)).toBe('unknown');
    const late = o.originOf('agent-1', 'toolu_late', 1000);
    feed(o, stamp([{ type: 'tool-use', toolUseId: 'toolu_late', name: 'mcp__oide__web_capture', input: {}, parentToolUseId: 'toolu_agent' }], 'agent-1', events.length));
    expect(await late).toBe('subagent');
  });

  it('forgets an agent when its process exits (a later call is refused, not trusted)', async () => {
    const o = new ToolUseOrigins();
    feed(o, events);
    expect(await o.fromSubagent('agent-1', 'toolu_0001', 0)).toBe(false);
    feed(o, stamp([{ type: 'exit', code: 0, signal: null }], 'agent-1', events.length));
    expect(await o.fromSubagent('agent-1', 'toolu_0001', 0)).toBe(true);
  });
});
