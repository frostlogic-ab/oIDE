import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Autopilot dispatch (ADR 0039) end to end in plain Node: the real IPC router and services, with
 * tools/fake-claude as every agent (`review` scenario: it works, submits for review and stops). A
 * board with Autopilot on starts an agent for each card the user approved into its queue column,
 * within Max running and the pace, with no click; cards an agent put there, blocked cards and cards
 * that already have an agent never start; a restart starts nothing twice.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const BODY = 'Write the file. [fake-scenario:review]';

/** A harness with Autopilot's clock under the test's control, a trusted project and a default board. */
async function setup(opts: { userData?: string; repo?: string } = {}) {
  const clock = { now: Date.now() };
  const h = await startHarness({ confirm: 'accept', autopilotNow: () => clock.now, ...(opts.userData ? { userData: opts.userData } : {}) });
  open.push(h);
  const repo = opts.repo ?? makeRepo();
  if (!opts.repo) dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, clock, repo, project };
}

const autopilotAgents = async (h: Harness): Promise<AgentSummary[]> => (await h.call('agents.list', undefined)).filter((a) => a.autopilot);

/** Answer the agent's permission prompts as the person would (allow) until it submits for review. */
async function finish(h: Harness, id: string) {
  await waitFor(async () => {
    const a = (await h.call('agents.list', undefined)).find((x) => x.id === id);
    if (a?.status === 'needs-permission' && a.pendingPermission) {
      await h.call('agents.answerPermission', { agentId: id, answer: { requestId: a.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
    }
    return a?.status === 'ready-for-review';
  }, 'the agent submits for review');
}

/** Let the clock pass the one-minute pace and evaluate. */
async function nextMinute(h: Harness, clock: { now: number }) {
  clock.now += 61_000;
  await h.services.autopilot.evaluate();
}

describe('Autopilot dispatch (main services, fake-claude)', () => {
  it('two approved cards, Max running 1: the first starts at once, the second when the first stops working; never Bypass, never agents_start', async () => {
    const { h, clock, project } = await setup();
    dirs.push(h.userData);
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { allowBypass: true, defaultMode: 'bypassPermissions' } } });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
    // Added straight into the queue by the user: approved (ADR 0037).
    const added = await h.call('artifacts.boardApply', {
      id: board.id,
      ops: [
        { op: 'add_card', title: 'First card', column: 'Approved', body: BODY },
        { op: 'add_card', title: 'Second card', column: 'Approved', body: BODY },
      ],
    });
    expect(added.approved).toHaveLength(2);
    const [first, second] = added.results.map((r) => r.cardId!);

    const status = await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    expect(status.boards.find((b) => b.boardId === board.id)?.enabled).toBe(true);
    const started = await waitFor(async () => (await autopilotAgents(h))[0], 'the first Autopilot agent');
    await waitFor(async () => (await h.services.artifacts.readBoard(board.id)).board.cards.find((c) => c.id === first)!.agents.length > 0, 'the first card links its agent');
    expect(started.autopilot).toMatchObject({ boardId: board.id, cardId: first });
    expect(started.mode).toBe('auto');
    expect(started.workIn).toBe('worktree-from-main');
    expect(h.services.agentStarter.canStart(started.id)).toBe(false);
    const { board: after } = await h.services.artifacts.readBoard(board.id);
    expect(after.cards.find((c) => c.id === first)!.agents).toEqual([started.id]);
    expect(after.columns.find((c) => c.id === after.cards.find((x) => x.id === first)!.column)!.name).toBe('In progress');

    // While the first one works (or waits for the person), the second waits: no free slot.
    expect((await h.call('autopilot.status', undefined)).boards.find((b) => b.boardId === board.id)).toMatchObject({ holding: 'no_slot', next: second });
    // Autopilot answers no prompt: the person allows the agent's edits, and it submits.
    await nextMinute(h, clock);
    expect((await autopilotAgents(h)).length).toBe(1);
    await finish(h, started.id);
    await nextMinute(h, clock);
    const second2 = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === second), 'the second Autopilot agent');
    expect(second2.id).not.toBe(started.id);
    // Linked in the batch that follows the spawn.
    await waitFor(async () => (await h.services.artifacts.readBoard(board.id)).board.cards.find((c) => c.id === second)!.agents.includes(second2.id), 'the second card links its agent');

    // Spawn (the renderer) cannot mark an agent as started by Autopilot.
    expect(
      await h.fails('agents.spawn', { projectId: project.id, title: 'x', goal: 'y', mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } }, autopilot: { boardId: board.id, cardId: first } }),
    ).toBe('forbidden');
    expect(h.emitErrors).toEqual([]);
  });

  it('a card an agent moved into the queue, or changed after approval, never starts; a blocked card starts once its blocker is done', async () => {
    const { h, clock, project } = await setup();
    dirs.push(h.userData);
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
    const added = await h.call('artifacts.boardApply', {
      id: board.id,
      ops: [
        { op: 'add_card', title: 'Agent moved', column: 'Proposed', body: BODY },
        { op: 'add_card', title: 'Agent edited', column: 'Approved', body: BODY },
        { op: 'add_card', title: 'Blocker', column: 'Proposed', body: BODY },
        { op: 'add_card', title: 'Blocked', column: 'Proposed', body: BODY },
      ],
    });
    const [moved, edited, blocker, blocked] = added.results.map((r) => r.cardId!) as [string, string, string, string];
    // An agent's board_update (no approval), and an agent's edit of an approved card.
    await h.services.artifacts.updateBoard(board.id, [{ op: 'move_card', cardId: moved, column: 'Approved' }], { author: 'agent:agt-x' });
    await h.services.artifacts.updateBoard(board.id, [{ op: 'update_card', cardId: edited, body: 'Do something else entirely.' }], { author: 'agent:agt-x' });
    // The user blocks a card and approves it into the queue.
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'update_card', cardId: blocked, blockedBy: [blocker] }] });
    const { board: now } = await h.services.artifacts.readBoard(board.id);
    const { cardContentHash } = await import('../../packages/protocol/src/index.js');
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'move_card', cardId: blocked, column: 'Approved' }], seen: { [blocked]: cardContentHash(now.cards.find((c) => c.id === blocked)!) } });

    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    await nextMinute(h, clock);
    expect(await autopilotAgents(h)).toEqual([]);
    const st = (await h.call('autopilot.status', { boardId: board.id })).boards.find((b) => b.boardId === board.id)!;
    expect(st).toMatchObject({ holding: 'nothing_eligible', eligible: 0, unapproved: 2 });

    // The blocker reaches a done column: the blocked card starts, and only it.
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'move_card', cardId: blocker, column: 'Shipped' }] });
    await nextMinute(h, clock);
    const started = await waitFor(async () => (await autopilotAgents(h))[0], 'the unblocked card starts');
    expect(started.autopilot?.cardId).toBe(blocked);
    await nextMinute(h, clock);
    expect((await autopilotAgents(h)).map((a) => a.autopilot?.cardId)).toEqual([blocked]);
  });

  it('restarting oIDE never starts a second agent for a card that already has one', async () => {
    const first = await setup();
    const userData = first.h.userData;
    dirs.push(userData);
    const board = await first.h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: first.project.id, location: 'app-data' });
    await first.h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Only once', column: 'Approved', body: BODY }] });
    await first.h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const started = await waitFor(async () => (await autopilotAgents(first.h))[0], 'the Autopilot agent');
    await first.h.close();
    open.splice(open.indexOf(first.h), 1);

    const again = await setup({ userData, repo: first.repo });
    // Still on (local state), and the agent is back on the Wall, still linked to its card.
    expect((await again.h.call('autopilot.status', undefined)).boards.find((b) => b.boardId === board.id)?.enabled).toBe(true);
    await nextMinute(again.h, again.clock);
    await nextMinute(again.h, again.clock);
    const agents = await autopilotAgents(again.h);
    expect(agents.map((a) => a.id)).toEqual([started.id]);
  });
});
