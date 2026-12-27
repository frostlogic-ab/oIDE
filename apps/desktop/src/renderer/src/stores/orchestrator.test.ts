import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebConnectionState } from '../lib/web/bridge';
import type { AgentSummary, OideBridge, OrchestratorEvent, OrchestratorStatus } from '@oide/protocol';

/** Web mode's event stream comes back after a drop. */
const resumed = new Set<() => void>();
const connection = new Set<(s: WebConnectionState) => void>();
vi.mock('../lib/web/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/web/bridge')>()),
  onWebResumed: (fn: () => void) => {
    resumed.add(fn);
    return () => resumed.delete(fn);
  },
  onWebConnectionChange: (fn: (s: WebConnectionState) => void) => {
    connection.add(fn);
    return () => connection.delete(fn);
  },
}));

const { installFallbackBridge } = await import('../lib/bridge');
const { agents } = await import('../lib/mock/fixtures');
const { useAgents } = await import('./agents');
const { connectOrchestrator, useOrchestrator } = await import('./orchestrator');

const status = (state: OrchestratorStatus['state']): OrchestratorStatus => ({ state, agentId: 'o1', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } });
const orch: AgentSummary = { ...structuredClone(agents[0]!), id: 'o1', kind: 'orchestrator' };

/** What main would answer now. */
let main: { status: OrchestratorStatus; plans: unknown; agents: AgentSummary[] };
let push: (e: OrchestratorEvent) => void;
let off: () => void;

beforeEach(async () => {
  vi.useFakeTimers();
  main = { status: status('idle'), plans: { activeId: null, plans: [] }, agents: [orch] };
  const answers: Record<string, () => unknown> = { 'orchestrator.status': () => main.status, 'orchestrator.listPlans': () => main.plans, 'agents.list': () => main.agents };
  installFallbackBridge({
    invoke: (async (command: string) => answers[command]!()) as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (p: never) => void) => {
      if (event === 'orchestrator.event') push = fn as unknown as typeof push;
      return () => undefined;
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  useOrchestrator.setState({ status: null, plans: null, confirms: [] });
  useAgents.setState({ byId: { o1: orch }, order: ['o1'], events: {}, loaded: true });
  off = connectOrchestrator();
  await vi.advanceTimersByTimeAsync(0);
});
afterEach(() => {
  off();
  vi.useRealTimers();
});

const back = async () => {
  resumed.forEach((fn) => fn());
  await vi.advanceTimersByTimeAsync(0);
};

describe("connectOrchestrator after web mode's event stream was down", () => {
  it('loads its status, its plans and its own waiting prompt again', async () => {
    expect(useOrchestrator.getState().status?.state).toBe('idle');
    const pendingPermission = { requestId: 'r1', agentId: 'o1', toolName: 'Bash', summary: 'Run ls', createdAt: 1 } as unknown as AgentSummary['pendingPermission'];
    main = { status: status('needs-you'), plans: { activeId: 'p1', plans: [] }, agents: [{ ...orch, updatedAt: orch.updatedAt + 1, pendingPermission }] };
    await back();
    expect(useOrchestrator.getState()).toMatchObject({ status: { state: 'needs-you' }, plans: { activeId: 'p1' } });
    expect(useAgents.getState().byId.o1?.pendingPermission?.requestId).toBe('r1');
    off();
    expect(resumed.size).toBe(0);
  });

  it('a drive of this tab is over as soon as the stream drops: main ended it and can no longer say so', () => {
    push({ kind: 'drive', state: 'driving' });
    connection.forEach((fn) => fn('live'));
    expect(useOrchestrator.getState()).toMatchObject({ drive: 'driving', drove: true });
    connection.forEach((fn) => fn('interrupted'));
    expect(useOrchestrator.getState()).toMatchObject({ drive: 'off', drove: false });
  });

  it('a countdown still running stays; one whose end was missed goes once its time is over', async () => {
    push({ kind: 'confirm', id: 'c1', for: 'command', label: 'Merge work', seconds: 5 });
    await vi.advanceTimersByTimeAsync(1_000);
    await back();
    await vi.advanceTimersByTimeAsync(3_900);
    expect(useOrchestrator.getState().confirms).toEqual(['c1']);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(useOrchestrator.getState().confirms).toEqual([]);
  });
});
