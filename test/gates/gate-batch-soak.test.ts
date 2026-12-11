import { appendFileSync } from 'node:fs';
import { constants, getPriority, setPriority } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { culpritRate, InvariantBroken, makePlan, World, type Invariant, type Sabotage, type Shape } from './gate-batch-world.js';

/**
 * Gate batches soak (wiki testing.md › Gate batches soak): many agents submit at random times to the real gate, checks and
 * gate batch services; some work breaks a check, some pairs break one only together; members are sent a message, stopped
 * or edited in the middle of a batch, main moves once, and oIDE restarts once in the middle of a batch. The invariants
 * (gate-batch-world.ts) are checked after every event and at the end.
 *
 * - CI runs `CI_SEEDS`, chosen to cover between them, within the time a 4-CPU Windows runner has: few and many culprits
 *   (the run-count invariant applies to 48), pairs, a conflict, load, messages, stops and an edit in the middle of
 *   batches, main moving, and culprits that fix, give up or keep working. Each restarts in the middle of a batch.
 * - `GATE_BATCH_SEEDS=n` runs seeds 1..n; `GATE_BATCH_SEED=7` (or `7,9`) replays those. A broken invariant names its
 *   seed and how to replay it. `GATE_BATCH_LOG=<file>` appends a summary line per seed (and with
 *   `GATE_BATCH_LOG_EVENTS=1` every event).
 * - The soak notices: each guarantee broken on purpose (`Sabotage`) fails it, naming the seed and the invariant.
 */

const CI_SEEDS = [48, 18];
const env = process.env;
const seeds = env.GATE_BATCH_SEED ? env.GATE_BATCH_SEED.split(',').map(Number) : env.GATE_BATCH_SEEDS ? Array.from({ length: Number(env.GATE_BATCH_SEEDS) }, (_, i) => i + 1) : CI_SEEDS;

const count = (list: string[]) =>
  Object.entries(list.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {}))
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');

// Like the M2 soak: this worker and the git processes it starts (children inherit it) give way to the test files beside
// it on a small CI runner. Put back for the files this worker runs next.
let priority: number | undefined;
beforeAll(() => {
  try {
    priority = getPriority();
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    priority = undefined;
  }
});
afterAll(() => {
  try {
    if (priority !== undefined) setPriority(priority);
  } catch {
    // Nothing to put back.
  }
});

describe('gate batches soak', { timeout: 240_000 }, () => {
  it.concurrent.each(seeds)('seed %i: every invariant holds', async (seed) => {
    const w = new World(makePlan(seed));
    const began = Date.now();
    let broken: unknown;
    await w.play().catch((err: unknown) => (broken = err));
    const line = [
      `seed ${seed}: ${Date.now() - began} ms, ${w.plan.agents.length} agents, ${Math.round(culpritRate(w.plan) * 100)} % culprits, load ${w.plan.load}${w.plan.known ? ', known' : ''}`,
      `${w.submissions} submissions, ${w.cost.runs} runs (${w.cost.perSubmission.toFixed(2)})`,
      `ends: ${count([...w.live.values()].map((a) => a.verification?.state ?? a.status))}`,
      `mid-batch: ${count(w.disturbed)}; restarts mid-batch ${w.restartedMidBatch}`,
    ].join(' | ');
    if (env.GATE_BATCH_LOG) appendFileSync(env.GATE_BATCH_LOG, `${line}\n${env.GATE_BATCH_LOG_EVENTS ? `${w.log.join('\n')}\n` : ''}`);
    if (broken) throw broken;
    // The fixed seeds are chosen so that oIDE restarts while a batch of several is being checked.
    if (CI_SEEDS.includes(seed)) expect(w.restartedMidBatch, `seed ${seed} restarted in the middle of a batch`).toBe(1);
  });
});

describe('the gate batches soak notices a broken guarantee', { timeout: 120_000 }, () => {
  const cases: Array<{ sabotage: Sabotage; invariant: Invariant; shape: Shape }> = [
    // A failed batch's output goes to every member.
    // Half of them culprits and no fast checks first: a batch fails, whichever runs alone beside it.
    { sabotage: 'batch-output-to-all', invariant: 'one-member-per-send-back', shape: { agents: 8, culprits: 0.5, pairs: 0, conflict: false, load: 0, known: false, disturbances: [] } },
    // A failure the machine caused is sent back as the builder's.
    { sabotage: 'load-counts', invariant: 'no-round-without-failure', shape: { agents: 4, culprits: 0, pairs: 0, conflict: false, load: 0.6, known: false, disturbances: [] } },
    // After a restart nobody picks up the gates that were checking.
    { sabotage: 'no-recovery', invariant: 'restart-requeues', shape: { agents: 6, culprits: 0, pairs: 0, conflict: false, load: 0, known: true, disturbances: ['restart'] } },
    // The batch worktree a quit left is never swept.
    { sabotage: 'no-sweep', invariant: 'no-leftover-worktree', shape: { agents: 4, culprits: 0, pairs: 0, conflict: false, load: 0, known: true, disturbances: [] } },
  ];
  it.concurrent.each(cases)('$sabotage breaks "$invariant"', async ({ sabotage, invariant, shape }) => {
    const w = new World(makePlan(1000, shape), { sabotage, stuckMs: 10_000 });
    const err = await w.play().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err, `no invariant broken; the last events:\n${w.log.slice(-80).join('\n')}`).toBeInstanceOf(InvariantBroken);
    expect((err as InvariantBroken).invariant).toBe(invariant);
    expect((err as Error).message).toContain(`seed 1000: invariant "${invariant}" broken`);
    expect((err as Error).message).toContain('GATE_BATCH_SEED=1000');
  });
});
