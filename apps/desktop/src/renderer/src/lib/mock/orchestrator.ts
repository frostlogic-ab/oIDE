/**
 * dev:web: the orchestrator (ADR 0059) for the top bar button and its panel. `?orchestrator=idle|working|confirm`
 * seeds its agent with a short transcript in that state; without it, it is off with no agent (the first message starts
 * it). `?orchestrator=...&panel=open|pinned` opens its panel.
 */
import type { AgentEvent, AgentSummary, OrchestratorState, OrchestratorStatus } from '@oide/protocol';

export const MOCK_ORCHESTRATOR_ID = 'a-orchestrator';

export function orchestratorMockState(search: string): OrchestratorState | null {
  const v = new URLSearchParams(search).get('orchestrator');
  if (v === 'idle' || v === 'working') return v;
  if (v === 'confirm') return 'needs-you';
  return null;
}

export function orchestratorMockStatus(state: OrchestratorState | null): OrchestratorStatus {
  return {
    state: state ?? 'off',
    ...(state ? { agentId: MOCK_ORCHESTRATOR_ID } : {}),
    voiceMode: 'local',
    presentation: 'drive',
    realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  };
}

/** Its agent (cloned from a fixture agent so every field is filled), and its transcript. */
export function seedOrchestrator(base: AgentSummary, state: OrchestratorState | null): { agent: AgentSummary; events: AgentEvent[] } | null {
  if (!state) return null;
  const agent: AgentSummary = { ...structuredClone(base), id: MOCK_ORCHESTRATOR_ID, title: 'Orchestrator', kind: 'orchestrator', status: state === 'working' ? 'running' : 'done' };
  let seq = 0;
  const t0 = Date.now() - 4 * 60_000;
  const e = (fields: Record<string, unknown>): AgentEvent => ({ agentId: MOCK_ORCHESTRATOR_ID, seq: seq++, ts: t0 + seq * 4000, ...fields }) as unknown as AgentEvent;
  const tool = (id: string, name: string, input: unknown, result: unknown): AgentEvent[] => [
    e({ type: 'tool-use', toolUseId: id, name: `mcp__oide__${name}`, input }),
    e({ type: 'tool-result', toolUseId: id, isError: false, content: JSON.stringify(result) }),
  ];
  const events: AgentEvent[] = [
    e({ type: 'user-text', text: 'Create a design for the landing page brief, and move Fix header to Approved.' }),
    ...tool('t1', 'oide_commands', { filter: 'artifacts' }, []),
    ...tool('t2', 'artifacts_create', { kind: 'design', title: 'Landing page' }, { ok: true, id: 'art-landing', version: 1 }),
    ...tool('t3', 'board_read', { id: 'art-backlog' }, { board: { id: 'art-backlog', title: 'Backlog' }, cards: [{ id: 'c1', title: 'Fix header' }] }),
    ...tool('t4', 'board_update', { id: 'art-backlog', ops: [{ op: 'move_card', cardId: 'c1', column: 'Approved' }] }, { ok: true, id: 'art-backlog', results: [{}] }),
    ...tool('t5', 'ui_open', { target: 'artifact', id: 'art-landing' }, { ok: true }),
    e({ type: 'assistant-text', text: 'I created the Landing page design and opened it, and moved Fix header to Approved.' }),
    e({ type: 'user-text', text: 'Now start an agent to build it.' }),
    ...(state === 'working' ? [e({ type: 'tool-use', toolUseId: 't6', name: 'mcp__oide__oide_invoke', input: { command: 'agents.spawn', input: { title: 'Build the landing page' } } })] : []),
  ];
  return { agent, events };
}
