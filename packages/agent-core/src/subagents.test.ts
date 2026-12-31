import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentEventDraft, ModelStrategy } from '@oide/protocol';
import { fixture, fixtureEvents } from '../test/helpers.js';
import { RESEARCH_AGENT_NAMES, subagentTiers } from './args.js';
import { SubagentTracker } from './subagents.js';

let seq = 0;
const ev = (d: AgentEventDraft): AgentEvent => ({ ...d, agentId: 'a1', seq: seq++, ts: 100 + seq }) as AgentEvent;

describe('SubagentTracker', () => {
  it('real async subagent: queued → running → done, transcript, usage, report from task_notification', () => {
    const t = new SubagentTracker('agent-1', { tiers: { 'simple-task': { tier: 'simple', model: 'haiku', effort: 'low' } } });
    const statuses: string[] = [];
    for (const e of fixtureEvents('real-subagent.jsonl')) for (const s of t.onEvent(e)) if (statuses.at(-1) !== s.status) statuses.push(s.status);
    expect(statuses).toEqual(['queued', 'running', 'done']);
    const [sub] = t.list();
    expect(sub!.subagentType).toBe('simple-task');
    expect(sub!.tier).toBe('simple');
    expect(sub!.model).toBe('haiku');
    expect(sub!.effort).toBe('low');
    expect(sub!.name).toBe('Read README first line and mkdir');
    expect(sub!.report).toContain('oide-fixture first line');
    expect(sub!.usage!.cacheCreation).toBeGreaterThan(0);
    expect(sub!.contextUsed).toBeGreaterThan(0);
    expect(sub!.startedAt).toBeDefined();
    expect(sub!.endedAt).toBeDefined();
    const transcript = t.transcript(sub!.id);
    expect(transcript.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name)).toEqual(['Read', 'Bash']);
    // The denied Bash call inside the subagent is attributed to it (permission prompt carries this tool_use_id).
    const bash = transcript.find((e) => e.type === 'tool-use' && e.name === 'Bash') as { toolUseId: string };
    expect(t.ownerOfToolUse(bash.toolUseId)).toBe(sub!.id);
    expect(t.ownerOfToolUse('toolu_unknown')).toBeUndefined();
  });

  describe("a research agent's subagents (real-research-subagents.jsonl, CLI 2.1.333)", () => {
    const routed: ModelStrategy = { kind: 'routed', lead: { model: 'opus' }, simple: { model: 'haiku' }, standard: { model: 'sonnet', effort: 'medium' }, complex: { model: 'opus', effort: 'high' } };
    const replay = (strategy: ModelStrategy) => {
      const t = new SubagentTracker('agent-1', { tiers: subagentTiers(strategy) });
      for (const e of fixtureEvents('real-research-subagents.jsonl')) t.onEvent(e);
      const byType = (type: string) => t.list().find((s) => s.subagentType === type)!;
      return { t, code: byType(RESEARCH_AGENT_NAMES.code), web: byType(RESEARCH_AGENT_NAMES.web), probe: byType('general-purpose') };
    };

    it('the lead started code-researcher and web-researcher by subagent_type; both finished with a report', () => {
      const { t, code, web } = replay({ kind: 'single', lead: { model: 'haiku' } });
      expect(t.list().map((s) => s.subagentType).sort()).toEqual(['code-researcher', 'general-purpose', 'web-researcher']);
      expect(code).toMatchObject({ name: 'How answer is defined', status: 'done' });
      expect(web).toMatchObject({ name: 'Why 42 is well known', status: 'done' });
      expect(code.report).toContain('index.js:1');
      expect(web.report).toContain('wikipedia.org/wiki/42');
      // On `single` no tier is offered: the chip takes the model from the subagent's own usage. code-researcher
      // had `model` in its definition and web-researcher none (it inherited the lead's).
      expect(code.model).toBe('claude-haiku-5-5');
      expect(web.model).toBe('claude-haiku-5-5');
    });

    it('on a routed strategy each research subagent shows the tier and model of its slot', () => {
      const { code, web } = replay(routed);
      expect(code).toMatchObject({ tier: 'standard', model: 'sonnet', effort: 'medium' });
      expect(web).toMatchObject({ tier: 'standard', model: 'sonnet', effort: 'medium' });
      expect(subagentTiers(routed)[RESEARCH_AGENT_NAMES.check]).toEqual({ tier: 'complex', model: 'opus', effort: 'high' });
    });

    it("a subagent's web calls and its refused Edit are attributed to it", () => {
      const { t, code, web, probe } = replay({ kind: 'single', lead: { model: 'haiku' } });
      const tools = (id: string) => t.transcript(id).filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name);
      expect(tools(code.id)).toEqual(['Read']);
      expect(tools(web.id)).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch']));
      // The web asks reach the prompt tool with the subagent's own tool_use id: oIDE maps them to it.
      const webUse = t.transcript(web.id).find((e) => e.type === 'tool-use' && e.name === 'WebFetch') as { toolUseId: string };
      expect(t.ownerOfToolUse(webUse.toolUseId)).toBe(web.id);
      // The project path deny rule refused the probe's Edit (it never reached the prompt tool).
      const edit = t.transcript(probe.id).find((e) => e.type === 'tool-use' && e.name === 'Edit') as { toolUseId: string };
      const result = t.transcript(probe.id).find((e) => e.type === 'tool-result' && e.toolUseId === edit.toolUseId) as { isError: boolean; content: unknown };
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('denied by your permission settings');
    });
  });

  it("a page read without WebFetch (real-research-web-fetch.jsonl, CLI 2.1.358): the lead's call fails, the web-fetch subagent reads the page", () => {
    const events = fixtureEvents('real-research-web-fetch.jsonl');
    const init = JSON.parse(fixture('real-research-web-fetch.jsonl').split('\n')[0]!) as { tools: string[]; agents: string[] };
    expect(init.tools).toContain('WebSearch');
    expect(init.tools).not.toContain('WebFetch');
    expect(init.agents).toEqual(expect.arrayContaining(['web-fetch', RESEARCH_AGENT_NAMES.web]));
    const t = new SubagentTracker('agent-1');
    for (const e of events) t.onEvent(e);
    const fetches = events.filter((e) => e.type === 'tool-use' && e.name === 'WebFetch') as { toolUseId: string; parentToolUseId?: string }[];
    expect(fetches).toHaveLength(2);
    const [lead, inside] = fetches;
    const failed = events.find((e) => e.type === 'tool-result' && e.toolUseId === lead!.toolUseId) as { isError: boolean; content: unknown };
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain('No such tool available: WebFetch');
    expect(t.ownerOfToolUse(lead!.toolUseId)).toBeUndefined();
    const [sub] = t.list();
    expect(sub).toMatchObject({ subagentType: 'web-fetch', name: 'Read example.com', status: 'done' });
    expect(t.ownerOfToolUse(inside!.toolUseId)).toBe(sub!.id);
    expect(sub!.report).toContain('documentation examples');
  });

  it('foreground subagent: report is the Task tool_result; permission and stop', () => {
    const t = new SubagentTracker('a1');
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'task1', name: 'Task', input: { subagent_type: 'general-purpose', description: 'Explore', prompt: 'Look around' } }));
    expect(t.get('task1')!.status).toBe('queued');
    expect(t.get('task1')!.tier).toBe('custom');
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'r1', name: 'Read', input: {}, parentToolUseId: 'task1' }));
    expect(t.get('task1')!.status).toBe('running');
    expect(t.setNeedsPermission('task1', true)!.status).toBe('needs-permission');
    expect(t.counts()).toEqual({ total: 1, running: 0, needsYou: 1, done: 0 });
    expect(t.setNeedsPermission('task1', false)!.status).toBe('running');
    t.onEvent(ev({ type: 'usage', messageId: 'm1', usage: { input: 10, output: 10, cacheRead: 0, cacheCreation: 0 }, parentToolUseId: 'task1' }));
    t.onEvent(ev({ type: 'usage', messageId: 'm1', usage: { input: 10, output: 10, cacheRead: 0, cacheCreation: 0 }, parentToolUseId: 'task1' }));
    expect(t.tokenShare({ input: 40, output: 20, cacheRead: 0, cacheCreation: 0 })).toBeCloseTo(0.25);
    expect(t.requestStop('task1')).toBe(true);
    expect(t.isStopRequested('task1')).toBe(true);
    t.onEvent(ev({ type: 'tool-result', toolUseId: 'task1', isError: false, content: 'Found 3 files' }));
    expect(t.get('task1')).toMatchObject({ status: 'stopped', report: 'Found 3 files' });
  });

  it('exit stops anything still running', () => {
    const t = new SubagentTracker('a1');
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'x', name: 'Agent', input: { description: 'd' } }));
    t.onEvent(ev({ type: 'exit', code: 1, signal: null }));
    expect(t.get('x')!.status).toBe('stopped');
  });

  it('Antigravity invoke_subagent: named by its Role, running in the background until agy wakes the lead', () => {
    const t = new SubagentTracker('a1');
    // The shape of agy 1.5.20's call (real-load-subagents.jsonl).
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'call_1', name: 'invoke_subagent', input: { Prompt: 'Audit packages/store', Role: 'Store Auditor', TypeName: 'research' } }));
    expect(t.get('call_1')).toMatchObject({ name: 'Store Auditor', task: 'Audit packages/store', subagentType: 'research', status: 'queued' });
    // agy's own kind, not a subagent oIDE defined: no "custom" tier.
    expect(t.get('call_1')!.tier).toBeUndefined();
    // It returns at once with no output: started, not finished.
    t.onEvent(ev({ type: 'tool-result', toolUseId: 'call_1', isError: false, content: '' }));
    expect(t.get('call_1')!.status).toBe('running');
    expect(t.counts()).toMatchObject({ running: 1, done: 0 });
    // The AcpDriver reports it done when agy wakes the lead.
    t.onEvent(ev({ type: 'subagent-task', phase: 'notification', toolUseId: 'call_1', taskId: 'call_1', status: 'completed' }));
    expect(t.get('call_1')).toMatchObject({ status: 'done' });
    expect(t.get('call_1')!.endedAt).toBeDefined();
  });

  it('Antigravity invoke_subagent that failed at once is an error, and exit stops a running one', () => {
    const t = new SubagentTracker('a1');
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'c1', name: 'invoke_subagent', input: { Prompt: 'x', Role: 'A' } }));
    t.onEvent(ev({ type: 'tool-result', toolUseId: 'c1', isError: true, content: 'subagent limit reached' }));
    expect(t.get('c1')).toMatchObject({ status: 'error', report: 'subagent limit reached' });
    t.onEvent(ev({ type: 'tool-use', toolUseId: 'c2', name: 'invoke_subagent', input: { Prompt: 'y' } }));
    expect(t.get('c2')!.name).toBe('Subagent');
    t.onEvent(ev({ type: 'tool-result', toolUseId: 'c2', isError: false, content: '' }));
    t.onEvent(ev({ type: 'exit', code: 0, signal: null }));
    expect(t.get('c2')!.status).toBe('stopped');
  });
});
