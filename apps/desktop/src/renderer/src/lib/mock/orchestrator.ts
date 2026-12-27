/**
 * dev:web: the orchestrator (ADR 0059) for the top bar button and its panel. `?orchestrator=idle|working|confirm|stopped|limit|signed-out`
 * seeds its agent with a transcript in that state (`confirm`: its own permission prompt waits in the panel;
 * `stopped`, `limit` and `signed-out`: it stopped after a crash, at the plan's limit or signed out), the end of
 * a thread over several days that an earlier, archived orchestrator agent began (`orchestrator.thread`, in pages);
 * without it, it is off with no agent (the first message starts
 * it). `?orchestrator=...&panel=open|pinned` opens its panel. With an orchestrator, two kept plans; the active one
 * ("Todo app") shows as the panel's stepper. `?orchestrator=idle&voice=listening|speaking&level=0.6` puts the button's
 * circle in that voice look, `level` (0..1) being the microphone level while listening (main.tsx).
 * `?shortcut=taken|unusable`: what Settings says of the push-to-talk shortcut in other apps.
 */
import { VoiceShortcutState, type AgentEvent, type AgentSummary, type OrchestratorPlans, type PermissionRequest, type OrchestratorState, type OrchestratorStatus, type OrchestratorThreadInput, type OrchestratorThreadPage, type VoiceShortcutStatus } from '@oide/protocol';

export const MOCK_ORCHESTRATOR_ID = 'a-orchestrator';

/** The orchestrator agent before it, whose session could not come back: no summary, only its events in the thread. */
export const MOCK_EARLIER_ORCHESTRATOR_ID = 'a-orchestrator-earlier';

/** Why it stopped, for the message above the panel's text box. */
const STOPS: Record<string, Pick<OrchestratorStatus, 'error' | 'stopKind' | 'limitResetAt'>> = {
  stopped: { stopKind: 'error', error: `The orchestrator's CLI exited 3 times in a few minutes: Claude Code CLI exited with code 1: Error: Cannot find module 'node:sqlite'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)\n    at node:internal/main/run_main_module:28:49. Start it again when the problem is fixed.` },
  limit: { stopKind: 'plan-limit', error: "You've hit your limit · resets in 1 hour", limitResetAt: Date.now() + 61 * 60_000 },
  'signed-out': { stopKind: 'signed-out', error: 'Not logged in · Please run /login' },
};

export function orchestratorMockState(search: string): OrchestratorState | null {
  const v = new URLSearchParams(search).get('orchestrator');
  if (v === 'idle' || v === 'working') return v;
  if (v === 'confirm') return 'needs-you';
  if (v && v in STOPS) return 'error';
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
    ...(state === 'error' ? STOPS[new URLSearchParams(location.search).get('orchestrator') ?? ''] : {}),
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
  const earlier = seedDays(MOCK_ORCHESTRATOR_ID, [1], 0);
  let seq = earlier.length;
  const t0 = Date.now() - 4 * 60_000 - seq * 4000;
  const e = (fields: Record<string, unknown>): AgentEvent => ({ agentId: MOCK_ORCHESTRATOR_ID, seq: seq++, ts: t0 + seq * 4000, ...fields }) as unknown as AgentEvent;
  const tool = (id: string, name: string, input: unknown, result: unknown): AgentEvent[] => [
    e({ type: 'tool-use', toolUseId: id, name: `mcp__oide__${name}`, input }),
    e({ type: 'tool-result', toolUseId: id, isError: false, content: JSON.stringify(result) }),
  ];
  const events: AgentEvent[] = [
    ...earlier,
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

/** What the person and the orchestrator said on earlier days, by day; a day is as long as it takes to scroll. */
const TALKS: ReadonlyArray<readonly [string, string]> = [
  ['What is still open on the Backlog board?', 'Seven cards. Two wait for your approval: Fix header and Dark mode.'],
  ['Which of the two is smaller?', 'Fix header: one component and its test. Dark mode touches every screen.'],
  ['Start with the small one, and tell me when it is ready.', 'I will tell you when Fix header is ready for review.'],
  ['How is it going?', 'The agent has the header fixed and is running the tests now.'],
  ['Did the checks pass?', 'Yes, typecheck, lint and tests passed. It waits for your review.'],
  ['Merge it.', 'Merged Fix header into main.'],
  ['Write down what we decided about the landing page.', 'I added it to the brief: one page, no sign-up form, and the launch video at the top.'],
  ['Thanks, that is all for today.', 'Good. Two agents are still working; I will tell you if one needs you.'],
];

/** An agent's events on each of the days (how many days ago, oldest first), with hidden notices and quiet replies between. */
function seedDays(agentId: string, daysAgo: readonly number[], firstSeq: number): AgentEvent[] {
  let seq = firstSeq;
  const out: AgentEvent[] = [];
  for (const days of daysAgo) {
    let ts = new Date(new Date().setHours(9, 0, 0, 0)).setDate(new Date().getDate() - days);
    const e = (fields: Record<string, unknown>) => out.push({ agentId, seq: seq++, ts: (ts += 60_000), ...fields } as unknown as AgentEvent);
    if (agentId === MOCK_EARLIER_ORCHESTRATOR_ID && seq === 0) {
      e({ type: 'user-text', text: 'Hello! Help me plan the launch of our landing page.' });
      e({ type: 'assistant-text', text: 'Gladly. Shall I start with a brief, or do you have one already?' });
    }
    for (const [asked, answer] of TALKS) {
      e({ type: 'user-text', text: asked });
      e({ type: 'assistant-text', text: answer });
      for (let i = 0; i < 12; i++) {
        e({ type: 'user-text', text: 'An agent finished its turn.', origin: 'oide' });
        e({ type: 'assistant-text', text: 'NOTHING_TO_SAY' });
      }
    }
  }
  return out;
}

/** The archived orchestrator agent's events: the first days of the thread. */
export function seedEarlierOrchestrator(): AgentEvent[] {
  return seedDays(MOCK_EARLIER_ORCHESTRATOR_ID, [5, 3, 2], 0);
}

/** `orchestrator.thread` over both agents. The cursor counts the older events left, so new ones do not move it. */
export function orchestratorMockThread(events: ReadonlyMap<string, AgentEvent[]>, { before, limit }: OrchestratorThreadInput): OrchestratorThreadPage {
  const all = [MOCK_EARLIER_ORCHESTRATOR_ID, MOCK_ORCHESTRATOR_ID].flatMap((id) => events.get(id) ?? []);
  const end = before === undefined ? all.length : Number(before);
  const start = Math.max(0, end - limit);
  return { events: all.slice(start, end).reverse(), ...(start > 0 ? { next: String(start) } : {}) };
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
