/**
 * dev:web: the orchestrator (ADR 0059) for the top bar button and its panel. `?orchestrator=idle|working|confirm`
 * seeds its agent with a short transcript in that state (`confirm`: its own permission prompt waits in the panel);
 * without it, it is off with no agent (the first message starts
 * it). `?orchestrator=...&panel=open|pinned` opens its panel. With an orchestrator, two kept plans; the active one
 * ("Todo app") shows as the panel's stepper. `?orchestrator=idle&voice=listening|speaking&level=0.6` puts the button's
 * circle in that voice look, `level` (0..1) being the microphone level while listening (main.tsx).
 * `?shortcut=taken|unusable`: what Settings says of the push-to-talk shortcut in other apps.
 */
import { VoiceShortcutState, type AgentEvent, type AgentSummary, type OrchestratorPlans, type PermissionRequest, type OrchestratorState, type OrchestratorStatus, type VoiceShortcutStatus } from '@oide/protocol';

export const MOCK_ORCHESTRATOR_ID = 'a-orchestrator';

export function orchestratorMockState(search: string): OrchestratorState | null {
  const v = new URLSearchParams(search).get('orchestrator');
  if (v === 'idle' || v === 'working') return v;
  if (v === 'confirm') return 'needs-you';
  return null;
}

export function shortcutMockStatus(search: string, combo: string): { shortcut?: VoiceShortcutStatus } {
  const state = VoiceShortcutState.safeParse(new URLSearchParams(search).get('shortcut'));
  return state.success ? { shortcut: { combo, state: state.data } } : {};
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
  const command = 'gh pr list --state open';
  const pendingPermission: PermissionRequest | undefined =
    state === 'needs-you' ? { requestId: 'perm-orchestrator', agentId: MOCK_ORCHESTRATOR_ID, toolName: 'Bash', input: { command }, summary: `Run ${command}`, createdAt: Date.now() - 20_000 } : undefined;
  const agent: AgentSummary = {
    ...structuredClone(base),
    id: MOCK_ORCHESTRATOR_ID,
    title: 'Orchestrator',
    kind: 'orchestrator',
    status: state === 'working' ? 'running' : pendingPermission ? 'needs-permission' : 'done',
    pendingPermission,
  };
  let seq = 0;
  const t0 = Date.now() - 4 * 60_000;
  const e = (fields: Record<string, unknown>): AgentEvent => ({ agentId: MOCK_ORCHESTRATOR_ID, seq: seq++, ts: t0 + seq * 4000, ...fields }) as unknown as AgentEvent;
  const tool = (id: string, name: string, input: unknown, result: unknown): AgentEvent[] => [
    e({ type: 'tool-use', toolUseId: id, name: `mcp__oide__${name}`, input }),
    e({ type: 'tool-result', toolUseId: id, isError: false, content: JSON.stringify(result) }),
  ];
  const events: AgentEvent[] = [
    e({ type: 'user-text', text: 'Create a design for the landing page brief, move Fix header to Approved and approve it.' }),
    ...tool('t1', 'oide_commands', { filter: 'artifacts' }, []),
    ...tool('t2', 'artifacts_create', { kind: 'design', title: 'Landing page' }, { ok: true, id: 'art-landing', version: 1 }),
    ...tool('t3', 'board_read', { id: 'art-backlog' }, { board: { id: 'art-backlog', title: 'Backlog' }, cards: [{ id: 'c1', title: 'Fix header' }] }),
    ...tool('t4', 'board_update', { id: 'art-backlog', ops: [{ op: 'move_card', cardId: 'c1', column: 'Approved' }] }, { ok: true, id: 'art-backlog', results: [{}] }),
    ...tool('t7', 'cards_approve', { boardId: 'art-backlog', cardIds: ['c1'], version: 3 }, { outcome: 'approved', cards: [{ cardId: 'c1', title: 'Fix header', result: 'approved' }], autopilot: 'on', say: 'Approved "Fix header".' }),
    ...tool('t5', 'ui_open', { target: 'artifact', id: 'art-landing' }, { ok: true }),
    e({ type: 'assistant-text', text: 'I created the Landing page design and opened it, moved Fix header to Approved and approved it.' }),
    e({ type: 'user-text', text: 'Now start an agent to build it.' }),
    ...(pendingPermission ? [e({ type: 'permission-request', request: pendingPermission })] : []),
    ...(state === 'working' ? [e({ type: 'tool-use', toolUseId: 't6', name: 'mcp__oide__oide_invoke', input: { command: 'agents.spawn', input: { title: 'Build the landing page' } } })] : []),
  ];
  return { agent, events };
}

/** Its kept plans (the panel's stepper): the active "Todo app" mid-way, and an older one. None while it is off. */
export function orchestratorMockPlans(state: OrchestratorState | null): OrchestratorPlans {
  if (!state) return { activeId: null, plans: [] };
  const now = Date.now();
  const base = { projectId: 'p-oide', artifacts: [], ended: false, revision: 2, changed: [] };
  return {
    activeId: 'plan-todo',
    plans: [
      {
        ...base,
        id: 'plan-todo',
        title: 'Todo app',
        steps: [
          { name: 'Write the spec', feature: 'doc', state: 'done', note: 'Spec written', produced: { target: 'artifact', id: 'art-landing' } },
          { name: 'Sketch the flow', feature: 'whiteboard', state: 'skipped', note: 'The spec was clear enough' },
          { name: 'Design the screens', feature: 'design', state: 'done', byHand: true, produced: { target: 'artifact', id: 'art-landing' } },
          { name: 'Plan the board', feature: 'plan-the-build', state: 'doing' },
          { name: 'Declare checks', feature: 'verification-gate', state: 'todo' },
          { name: 'Turn on Autopilot', feature: 'autopilot', state: 'todo' },
        ],
        current: 3,
        createdAt: now - 26 * 3_600_000,
        updatedAt: now - 60_000,
      },
      {
        ...base,
        id: 'plan-video',
        title: 'Launch video',
        steps: [
          { name: 'Export the landing page', feature: 'video-export', state: 'todo' },
        ],
        current: 0,
        createdAt: now - 72 * 3_600_000,
        updatedAt: now - 48 * 3_600_000,
      },
    ],
  };
}
