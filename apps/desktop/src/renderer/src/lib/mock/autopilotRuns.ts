import { LINE_EDGES, LINE_NODES, USAGE_RANGE_DAYS, dispatchTotals, type AutopilotRuns, type LineChange, type LineEdgeKind, type LineNode, type LineRun, type UsageRange } from '@oide/protocol';

const M = 60_000;
const MILESTONES: ReadonlySet<LineNode> = new Set(['approved', 'verified', 'shipped', 'closed']);

type Leg = [LineNode, LineEdgeKind, number];

/** A run from its legs (stage, how it got there, minutes in it); steps, times per stage and edges follow from them. */
function run(base: Omit<LineRun, 'steps' | 'msByNode' | 'leadMs' | 'rounds' | 'endedAt' | 'startedAt' | 'approvedAt'> & { approved: boolean }, start: number, legs: Leg[], now: number): { run: LineRun; edges: string[] } {
  const steps: LineRun['steps'] = [];
  const msByNode: LineRun['msByNode'] = {};
  const edges: string[] = [];
  let at = start;
  let startedAt: number | undefined;
  let prev: LineNode | undefined;
  for (const [node, kind, minutes] of legs) {
    const ms = MILESTONES.has(node) ? undefined : minutes * M;
    steps.push({ node, kind, at, ...(ms !== undefined ? { ms } : {}) });
    if (prev && LINE_EDGES.some((e) => e.id === `${prev}-${node}`)) edges.push(`${prev}-${node}`);
    if (node === 'build' && startedAt === undefined) startedAt = at;
    if (ms) msByNode[node] = (msByNode[node] ?? 0) + ms;
    at += ms ?? 0;
    prev = node;
  }
  const leadMs = Object.values(msByNode).reduce((a, b) => a + b, 0);
  const { approved, ...rest } = base;
  const sb = rest.sentBack;
  return {
    run: {
      ...rest,
      ...(approved ? { approvedAt: start } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(rest.outcome !== 'open' ? { endedAt: Math.min(at, now) } : {}),
      rounds: sb.checks + sb.review + sb.conflicts + sb.unknown,
      leadMs,
      msByNode,
      steps,
    },
    edges,
  };
}

const none = { checks: 0, review: 0, conflicts: 0, unknown: 0 };

/**
 * Plausible, deterministic `autopilot.runs` for the browser mock (`pnpm dev:web`): a handful of runs, some with loops;
 * one waited days on Dispatch, and one is from before the reasons were recorded.
 */
export function mockAutopilotRuns(
  input: { range?: UsageRange | undefined; from?: number | undefined; to?: number | undefined; projectId?: string | undefined; startedBy?: 'autopilot' | 'any' | undefined },
  now = Date.now(),
): AutopilotRuns {
  // A window (Before and after) keeps the runs that began in it; a range those since its start.
  const from = input.from ?? now - USAGE_RANGE_DAYS[input.range ?? '7d'] * 86_400_000;
  const to = Math.min(input.to ?? now, now);
  // The Product Backlog board of the mock library; the invoice card's board was deleted since (Runs › Open card off).
  const card = (cardId: string, cardTitle: string, boardId = 'art-backlog') => ({ boardId, cardId, cardTitle });
  const built = [
    run({ agentId: 'run-1', projectId: 'oide', ...card('c-flaky', 'Retry flaky e2e tests on CI'), title: 'Retry flaky e2e tests', provider: 'claude', startedBy: 'autopilot', approved: true, outcome: 'merged', gate: 'verified', sentBack: { ...none, checks: 1, review: 1 }, dispatch: { no_slot: 9 * M, gate_reserve: 5 * M } }, now - 26 * 60 * M, [
      ['approved', 'flow', 0], ['dispatch', 'flow', 14], ['setup', 'flow', 3], ['build', 'flow', 42], ['checks', 'flow', 9], ['build', 'send_back', 12], ['checks', 'flow', 8], ['review', 'flow', 7], ['build', 'send_back', 10], ['checks', 'flow', 8], ['review', 'flow', 6], ['verified', 'flow', 0], ['landing', 'flow', 18], ['shipped', 'flow', 0],
    ], now),
    run({ agentId: 'run-2', projectId: 'oide', ...card('c-tokens', 'Show tokens per card on the board'), title: 'Tokens per card', provider: 'claude', startedBy: 'autopilot', approved: true, outcome: 'merged', gate: 'verified', sentBack: none }, now - 50 * 60 * M, [
      ['approved', 'flow', 0], ['dispatch', 'flow', 6], ['setup', 'flow', 2], ['build', 'flow', 55], ['checks', 'flow', 11], ['review', 'flow', 8], ['verified', 'flow', 0], ['landing', 'flow', 9], ['shipped', 'flow', 0],
    ], now),
    run({ agentId: 'run-3', projectId: 'billing-api', ...card('c-invoice', 'Round invoice totals per line', 'board-deleted'), title: 'Invoice rounding', provider: 'codex', startedBy: 'autopilot', approved: true, outcome: 'discarded', gate: 'needs_person', sentBack: { ...none, review: 2 }, dispatch: { triaging: 4 * M, usage_ceiling: 20 * M, no_slot: 6 * M } }, now - 3 * 24 * 60 * M, [
      ['approved', 'flow', 0], ['dispatch', 'flow', 30], ['setup', 'flow', 4], ['build', 'flow', 38], ['checks', 'flow', 7], ['review', 'flow', 9], ['build', 'send_back', 14], ['checks', 'flow', 6], ['review', 'flow', 8], ['build', 'send_back', 9], ['checks', 'flow', 6], ['review', 'flow', 7], ['needs_you', 'hand_over', 180], ['closed', 'close', 0],
    ], now),
    run({ agentId: 'run-4', projectId: 'oide', ...card('c-landing', 'Hold the landing queue on a red main'), title: 'Hold landing on red main', provider: 'antigravity', startedBy: 'autopilot', approved: true, outcome: 'merged', gate: 'verified', sentBack: { ...none, conflicts: 1 }, dispatch: { blocked: 40 * 60 * M, closed: 14 * 60 * M, paused: 5.5 * 60 * M, no_slot: 30 * M } }, now - 5 * 24 * 60 * M, [
      ['approved', 'flow', 0], ['dispatch', 'flow', 60 * 60], ['setup', 'flow', 3], ['build', 'flow', 64], ['checks', 'flow', 10], ['review', 'flow', 8], ['verified', 'flow', 0], ['landing', 'flow', 15], ['build', 'retry', 11], ['checks', 'flow', 9], ['review', 'flow', 5], ['verified', 'flow', 0], ['landing', 'flow', 7], ['shipped', 'flow', 0],
    ], now),
    run({ agentId: 'run-5', projectId: 'oide', ...card('c-docs', 'Document the merge queue holds'), title: 'Merge queue docs', provider: 'claude', startedBy: 'autopilot', approved: true, outcome: 'open', gate: 'failed', sentBack: { ...none, checks: 2 }, dispatch: { blocked: 5 * M, no_slot: 3 * M } }, now - 4 * 60 * M, [
      ['approved', 'flow', 0], ['dispatch', 'flow', 8], ['setup', 'flow', 2], ['build', 'flow', 40], ['checks', 'flow', 6], ['build', 'send_back', 9], ['checks', 'flow', 6], ['build', 'send_back', 7], ['checks', 'flow', 6], ['needs_you', 'hand_over', 25], ['build', 'feedback', 31],
    ], now),
    run({ agentId: 'run-6', projectId: 'oide', title: 'Nightly dependency bump', provider: 'claude', startedBy: 'schedule', approved: false, outcome: 'merged', gate: 'verified', sentBack: none }, now - 2 * 24 * 60 * M, [
      ['setup', 'flow', 3], ['build', 'flow', 21], ['checks', 'flow', 9], ['review', 'flow', 4], ['verified', 'flow', 0], ['landing', 'flow', 6], ['shipped', 'flow', 0],
    ], now),
  ];
  const kept = built.filter(({ run: r }) => (!input.projectId || r.projectId === input.projectId) && (input.startedBy === 'any' || r.startedBy === 'autopilot') && (r.approvedAt ?? r.startedAt ?? 0) >= from && (input.to === undefined || (r.approvedAt ?? r.startedAt ?? 0) < to));
  const outcomes = { merged: 0, discarded: 0, archived: 0, open: 0 };
  const edgeCount = new Map<string, number>();
  const reached = new Map<LineNode, number[]>();
  for (const { run: r, edges } of kept) {
    outcomes[r.outcome]++;
    // Flow edges once per run, loops every time they were taken.
    const flowSeen = new Set<string>();
    for (const id of edges) {
      if (LINE_EDGES.find((e) => e.id === id)?.kind === 'flow') {
        if (flowSeen.has(id)) continue;
        flowSeen.add(id);
      }
      edgeCount.set(id, (edgeCount.get(id) ?? 0) + 1);
    }
    for (const n of new Set(r.steps.map((s) => s.node))) {
      let l = reached.get(n);
      if (!l) reached.set(n, (l = []));
      // -1: reached, no time in it (a milestone).
      l.push(r.msByNode[n] ?? -1);
    }
  }
  const nodes: AutopilotRuns['nodes'] = {};
  for (const n of LINE_NODES) {
    const l = reached.get(n);
    if (!l) continue;
    const ms = l.filter((x) => x >= 0).sort((a, b) => a - b);
    const at = (p: number) => ms[Math.max(0, Math.ceil(p * ms.length) - 1)]!;
    nodes[n] = { runs: l.length, ...(ms.length ? { medianMs: at(0.5), p90Ms: at(0.9) } : {}) };
  }
  const runs = kept.map((k) => k.run).sort((a, b) => (b.approvedAt ?? b.startedAt ?? 0) - (a.approvedAt ?? a.startedAt ?? 0));
  const dispatch = dispatchTotals(runs);
  return { from, to, nodes, ...(dispatch ? { dispatch } : {}), edges: LINE_EDGES.flatMap((e) => (edgeCount.get(e.id) ? [{ id: e.id, n: edgeCount.get(e.id)! }] : [])), outcomes, runs, more: false };
}

/** Plausible `autopilot.lineChanges` for the browser mock: a few changes of the last days, newest first. */
export function mockLineChanges(input: { projectId?: string | undefined } | undefined, at = Date.now()): LineChange[] {
  // On the hour, so a change's key stays the same between two calls.
  const now = Math.floor(at / 3_600_000) * 3_600_000;
  const list: LineChange[] = [
    { at: now - 2 * 24 * 60 * M, setting: 'max_rounds', from: 3, to: 2 },
    { at: now - 4 * 24 * 60 * M, setting: 'reviewer', from: false, to: true },
    { at: now - 6 * 24 * 60 * M, setting: 'landing_mode', from: 'manual', to: 'merge_main', projectId: 'oide' },
    { at: now - 9 * 24 * 60 * M, setting: 'max_running', from: 3, to: 4 },
  ];
  return list.filter((c) => !input?.projectId || !c.projectId || c.projectId === input.projectId);
}
