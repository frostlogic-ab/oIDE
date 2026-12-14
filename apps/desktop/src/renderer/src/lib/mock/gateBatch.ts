import type { AgentSummary, ChecksRun } from '@oide/protocol';

/**
 * Gate batches (ADR 0050) in the browser preview: `?checks=batch` (three agents checked together, one submission
 * waiting for more, two whose batch failed) and `?checks=batch-done` (two passed together; of a failed batch, one
 * failed on its own and the others were cleared). Agents of the seed stand in, put in review.
 */
export function applyGateBatchDemo(agents: Map<string, AgentSummary>, kind: string | null): void {
  // `?checks=carried`: the webhook agent's fix round reran only its failed Tests; Typecheck and Lint were carried.
  if (kind === 'carried') {
    const a = agents.get('a-webhook');
    const at = Date.now() - 9 * 60_000;
    if (a?.checksRun) {
      agents.set(a.id, {
        ...a,
        checksRun: {
          ...a.checksRun,
          checks: [
            { id: 'typecheck', name: 'Typecheck', status: 'passed', exitCode: 0, durationMs: 8_400, carried: { round: 1, at } },
            { id: 'lint', name: 'Lint', status: 'passed', exitCode: 0, durationMs: 5_100, carried: { round: 1, at } },
            { id: 'tests', name: 'Tests', status: 'passed', exitCode: 0, durationMs: 23_400 },
          ],
        },
      });
    }
    return;
  }
  if (kind !== 'batch' && kind !== 'batch-done') return;
  const now = Date.now();
  const ids = [...agents.values()].filter((a) => a.branch && !a.artifactId && !a.reviewOf).map((a) => a.id).slice(0, 6);
  const rows = (status: 'running' | 'passed' | 'failed' | 'pending'): ChecksRun['checks'] => [
    { id: 'typecheck', name: 'Typecheck', status: status === 'pending' ? 'pending' : 'passed', ...(status === 'pending' ? {} : { durationMs: 11_300 }) },
    { id: 'test', name: 'Test', status, ...(status === 'passed' || status === 'failed' ? { durationMs: 94_000 } : {}), ...(status === 'failed' ? { exitCode: 1 } : {}) },
  ];
  const put = (id: string | undefined, run: Partial<ChecksRun> & Pick<ChecksRun, 'state' | 'checks'>, fixing = false) => {
    const a = id === undefined ? undefined : agents.get(id);
    if (!a) return;
    const { pendingPermission: _p, interrupted: _i, interruptedPermission: _ip, pr: _pr, ...rest } = a;
    const done = run.state === 'done';
    agents.set(a.id, {
      ...rest,
      status: 'ready-for-review',
      review: a.review ?? { agentId: a.id, summary: `${a.title}: done, ready for the checks.`, checks: [], submittedAt: now - 120_000 },
      checksRun: { trigger: 'submit', startedAt: now - 95_000, ...(done ? { finishedAt: now - 1_000 } : {}), ...run },
      verification: {
        state: fixing ? 'fixing' : done ? 'verified' : 'checking',
        ...(fixing ? { fixing: 'checks' as const } : {}),
        round: fixing ? 1 : 0,
        maxRounds: 3,
        checks: fixing ? 'failed' : done ? 'passed' : 'running',
        reviewer: done && !fixing ? 'pass' : 'pending',
        startedAt: now - 120_000,
        ...(done && !fixing ? { finishedAt: now } : {}),
      },
    });
  };
  const sha = '4f1c9e2ab7d05c3386e1f9a0b2d4c6e8f0a1b3c5';
  if (kind === 'batch') {
    const together = ids.slice(0, 3);
    for (const id of together) put(id, { state: 'running', checks: rows('running'), together });
    put(ids[3], { state: 'queued', checks: rows('pending'), waiting: 'batch', waitingUntil: now + 115_000 });
    const failedBatch = { id: 'demo-failed', members: ids.slice(4, 6), sha, culprits: [] };
    for (const id of ids.slice(4, 6)) put(id, { state: 'queued', checks: rows('pending'), failedBatch });
    return;
  }
  const passed = ids.slice(0, 2);
  for (const id of passed) put(id, { state: 'done', checks: rows('passed'), batch: { id: 'demo-passed', size: 2, members: passed, sha } });
  const members = ids.slice(2, 5);
  const failedBatch = { id: 'demo-failed', members, sha, culprits: members.slice(0, 1) };
  put(members[0], { state: 'done', checks: rows('failed'), failedBatch: { ...failedBatch, failure: 'own' } }, true);
  // Another failed batch: main fails the same check, so nobody's work is to blame.
  const onMain = ids[5] === undefined ? undefined : agents.get(ids[5]);
  if (onMain) {
    put(onMain.id, { state: 'done', checks: rows('failed'), failedBatch: { id: 'demo-main', members: [onMain.id, ...passed], sha, culprits: [], failure: 'main' } });
    const a = agents.get(onMain.id)!;
    agents.set(a.id, { ...a, verification: { ...a.verification!, state: 'base-failing', checks: 'base-failing', reviewer: 'pending', base: { sha: 'b'.repeat(40), failing: ['Test'] }, reason: 'Main fails Test too, so this failure is not this branch’s. Nothing went back to the agent and no round was used.' } });
  }
  const cleared = members.slice(1);
  for (const id of cleared) put(id, { state: 'done', checks: rows('passed'), failedBatch, batch: { id: 'demo-half', size: 2, members: cleared, sha: `b${sha.slice(1)}` } });
}
