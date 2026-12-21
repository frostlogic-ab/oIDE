import { afterEach, describe, expect, it } from 'vitest';
import { isOverBudget, type AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Budget per card for unattended work (ADR 0039, autopilot.md › Budget per card) end to end in plain
 * Node: the real IPC router and services, tools/fake-claude as every agent (`review` scenario: it
 * writes a file, runs a command, submits for review). Tokens are added to `usage_samples` during the
 * turn, as a long turn would add them: while a hand-started agent waits on its first permission prompt, and
 * for an Autopilot agent (Auto, which runs `npm test` without asking, as recorded in
 * real-auto-denied*.jsonl) as soon as its turn is running. The check runs when the turn ends. The agent is
 * paused after its turn, never in it, and waits under Needs you.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const BODY = 'Write the file. [fake-scenario:review]';
const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function setup(onEvent?: (h: Harness, event: string, payload: unknown) => void) {
  const clock = { now: Date.now() };
  const self: { h?: Harness } = {};
  const h = await startHarness({ confirm: 'accept', autopilotNow: () => clock.now, ...(onEvent ? { onEvent: (e, p) => self.h && onEvent(self.h, e, p) } : {}) });
  self.h = h;
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  // The smallest token cap, so one injected sample takes the card over it. No triage (ADR 0057): the card starts at once.
  await h.call('settings.update', { patch: { agents: { autopilot: { maxTokens: 100_000, triage: false } } } });
  return { h, clock, project };
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

/**
 * Allow every prompt until `ok`. At the first prompt (mid-turn) the card's tokens jump by `tokens`,
 * spent by `spender` (the agent itself, or a reviewer row of it).
 */
function drive(h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, inject?: { tokens: number }): Promise<AgentSummary> {
  let injected = !inject;
  return waitFor(
    async () => {
      const s = await live(h, id);
      if (s?.status === 'needs-permission' && s.pendingPermission) {
        if (!injected) {
          h.services.store.usage.add({ agentId: id, ts: Date.now(), usage: { input: inject!.tokens, output: 1_000 } });
          injected = true;
        }
        await h.call('agents.answerPermission', { agentId: id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
        return false;
      }
      return s && ok(s) && s;
    },
    what,
    60_000,
  );
}

describe('budget per card (main services, fake-claude)', () => {
  it('an Autopilot agent past its token cap is paused after its turn, shows under Needs you with the reason, and continues only on the person\'s word', async () => {
    // Mid-turn spend for the Autopilot agent: Auto asks nothing for this turn, so add it once the turn runs.
    let spent = false;
    const { h, project } = await setup((hh, event, payload) => {
      const s = payload as AgentSummary;
      if (spent || event !== 'agents.summary' || !s.autopilot || s.status !== 'running') return;
      spent = true;
      hh.services.store.usage.add({ agentId: s.id, ts: Date.now(), usage: { input: 150_000, output: 1_000 } });
    });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Runaway card', column: 'Approved', body: BODY }] });
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const started = await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.autopilot), 'the Autopilot agent');

    const paused = await drive(h, started.id, (s) => s.status === 'paused', 'paused over its budget');
    expect(spent).toBe(true);
    // The turn finished first: it submitted its work before the pause.
    expect(paused.review?.summary).toBe('Added feature.txt.');
    expect(paused.budget).toMatchObject({ maxTokens: 100_000, budgets: 1, over: { kind: 'tokens' } });
    expect(paused.budget!.tokens).toBeGreaterThan(150_000);
    // Needs you on the Wall (renderer `isNeedsYou` reads this) and waiting for the person for Autopilot's back pressure.
    expect(isOverBudget(paused)).toBe(true);
    // The gate does not run on over-budget work.
    expect(paused.verification).toBeUndefined();
    // The notice names the reason, and the flow records the hit.
    expect(h.eventsOf('notify').some((n) => n.agentId === started.id && n.level === 'warning' && /Over its budget: 15\dk tokens \/ \d+ min/.test(n.message))).toBe(true);
    expect(h.services.store.flow.forAgent(started.id).filter((e) => e.kind === 'budget_hit')).toEqual([expect.objectContaining({ value: 0 })]);

    // oIDE's own senders (a PR fix, an extension, the gate) cannot spend past the cap.
    expect(() => h.services.agents.send(started.id, { kind: 'text', text: 'carry on' })).toThrow(/over its budget/);
    await expect(h.services.agents.resume(started.id)).rejects.toThrow(/over its budget/);
    expect((await live(h, started.id))!.status).toBe('paused');

    // The person's Continue (Resume from the window): one more budget.
    await h.call('agents.resume', { agentId: started.id });
    const after = await waitFor(async () => {
      const s = await live(h, started.id);
      return s && s.status !== 'paused' && s;
    }, 'resumed');
    // One more whole budget from its spend at the hit: 100k more than it had used.
    expect(after.budget).toMatchObject({ budgets: 2, maxTokens: paused.budget!.tokens + 100_000 });
    expect(after.budget?.over).toBeUndefined();
    expect(isOverBudget(after)).toBe(false);
    expect(h.emitErrors).toEqual([]);
  });

  it("a reviewer's tokens count towards its builder's card", async () => {
    const { h, project } = await setup();
    await h.call('settings.update', { patch: { agents: { autopilot: { budgetHandStarted: true } } } });
    const [a] = await h.call('agents.spawn', { projectId: project.id, title: 'Builder', goal: BODY, mode: 'acceptEdits', strategy });
    // A reviewer of this builder (as ReviewerService records one) spent most of the card already.
    const p = h.services.store.agents.get(a!.id)!;
    h.services.store.agents.insert({ id: 'agt-reviewer-1', projectId: p.projectId, spec: { projectId: p.projectId, title: 'Review', goal: 'Review it', strategy, reviewOf: a!.id }, status: 'done' });
    h.services.store.usage.add({ agentId: 'agt-reviewer-1', ts: Date.now(), usage: { input: 90_000 } });
    const paused = await drive(h, a!.id, (s) => s.status === 'paused', 'paused over its budget', { tokens: 20_000 });
    expect(paused.budget?.over?.kind).toBe('tokens');
    expect(paused.budget!.tokens).toBeGreaterThanOrEqual(110_000);
  });

  it('a hand-started agent is not affected unless the option is on', async () => {
    const { h, project } = await setup();
    const [a] = await h.call('agents.spawn', { projectId: project.id, title: 'By hand', goal: BODY, mode: 'acceptEdits', strategy });
    const done = await drive(h, a!.id, (s) => s.status === 'ready-for-review', 'submitted', { tokens: 500_000 });
    expect(done.budget).toBeUndefined();
    expect(isOverBudget(done)).toBe(false);

    await h.call('settings.update', { patch: { agents: { autopilot: { budgetHandStarted: true } } } });
    const [b] = await h.call('agents.spawn', { projectId: project.id, title: 'By hand, budgeted', goal: BODY, mode: 'acceptEdits', strategy });
    const paused = await drive(h, b!.id, (s) => s.status === 'paused', 'paused over its budget', { tokens: 500_000 });
    expect(paused.budget?.over?.kind).toBe('tokens');
    expect(isOverBudget(paused)).toBe(true);
  });
});
