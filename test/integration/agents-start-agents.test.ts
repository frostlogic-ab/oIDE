import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Agents starting agents (ADR 0027) through the real services, with tools/fake-claude as the agents:
 * a board's artifact agent starts an agent linked to a card; the new agent is an ordinary worktree
 * agent of the same project marked `startedBy`; it cannot start agents itself; Spawn cannot forge
 * `startedBy`; Settings › Agents turns it off at once.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

describe('agents start agents (main services, fake-claude)', () => {
  it('a board agent starts a worktree agent linked to a card; one level only; Spawn cannot forge it; the setting turns it off', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Fix the login test' }] });
    const cardId = added.results[0]!.cardId!;

    const boardAgent = await h.call('artifacts.startAgent', { id: board.id, text: 'Start an agent for the login ticket.', mode: 'default' });
    const starter = h.services.agentStarter;
    const ctx = { agentId: boardAgent.id, projectId: p.id };
    expect(starter.canStart(boardAgent.id)).toBe(true);

    // A card that is not on the board, or another board than its own, stops the start.
    await expect(starter.start(ctx, { goal: 'x', card: { boardId: board.id, cardId: 'nope' } })).rejects.toThrow(/not on that board/);
    const other = await h.call('artifacts.create', { title: 'Other board', kind: 'board', projectId: p.id, location: 'app-data' });
    await expect(starter.start(ctx, { goal: 'x', card: { boardId: other.id, cardId } })).rejects.toThrow(/only to cards of that board/);
    // Never looser than the caller's own mode.
    await expect(starter.start(ctx, { goal: 'x', mode: 'auto' })).rejects.toThrow(/stricter/);

    const child = await starter.start(ctx, { goal: 'Fix the login test in src/login.test.ts.', card: { boardId: board.id, cardId } });
    expect(child.linkedCard).toBe(true);
    const summary = (await h.call('agents.list', undefined)).find((a) => a.id === child.id)!;
    expect(summary).toMatchObject({ projectId: p.id, startedBy: boardAgent.id, workIn: 'worktree-from-main', mode: 'default' });
    expect(summary.artifactId).toBeUndefined();
    expect(h.services.agents.supervisor.spec(child.id)).toMatchObject({ startedBy: boardAgent.id, autoTitle: true, goal: 'Fix the login test in src/login.test.ts.' });
    const { board: after } = await h.services.artifacts.readBoard(board.id);
    expect(after.cards.find((c) => c.id === cardId)!.agents).toEqual([child.id]);
    expect(starter.list(ctx).agents.map((a) => a.id)).toEqual([child.id]);

    // The new agent works in its own git worktree, and cannot start agents itself.
    await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.id === child.id)?.branch, 'child worktree');
    expect(starter.canStart(child.id)).toBe(false);
    await expect(starter.start({ agentId: child.id, projectId: p.id }, { goal: 'more' })).rejects.toThrow(/started by another agent/);

    // Spawn (the renderer) cannot mark an agent as started by an agent.
    expect(
      await h.fails('agents.spawn', { projectId: p.id, title: 'x', goal: 'y', mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } }, startedBy: boardAgent.id }),
    ).toBe('forbidden');

    // Off in Settings: refused at once, also for an agent that is already running.
    await h.call('settings.update', { patch: { agents: { agentsCanStartAgents: false } } });
    expect(starter.canStart(boardAgent.id)).toBe(false);
    await expect(starter.start(ctx, { goal: 'x' })).rejects.toThrow(/off in Settings/);
  });
});
