import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBoard, type AgentSummary, type KanbanBoard } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Cards follow their agents (kanban-boards.md), through the real IPC router against tools/fake-claude
 * (scenario `review`): an agent started from a card moves it to In progress when it starts, to In
 * review with an oIDE comment when it submits, and to Shipped when its branch merges, without a single
 * board_update call by the agent. A second agent never pulls the card back; a board without roles and
 * without matching column names is left alone.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function agent(h: Harness, id: string): Promise<AgentSummary | undefined> {
  return (await h.call('agents.list', undefined)).find((a) => a.id === id);
}
const status = (h: Harness, id: string, s: AgentSummary['status']) =>
  waitFor(async () => {
    const a = await agent(h, id);
    return a?.status === s && a;
  }, `${id} → ${s}`, 30_000);

async function boardOf(h: Harness, id: string): Promise<KanbanBoard> {
  return (await h.services.artifacts.readBoard(id)).board;
}
const columnOf = (b: KanbanBoard, cardId: string) => b.columns.find((c) => c.id === b.cards.find((x) => x.id === cardId)?.column)?.name;

describe('cards follow their agents (main services, fake-claude)', () => {
  it('start → In progress, submit → In review with the summary, merge → Shipped; a second agent never pulls it back', async () => {
    const repo = makeRepo();
    dirs.push(repo);
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario review' }, agents: { cleanup: 'right-away' } } });
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;

    // The default board has column roles (Approved is the queue; In progress, In review, Shipped).
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add feature', column: 'Approved' }] });
    const cardId = added.results[0]!.cardId!;
    // A board without roles and without columns named like the roles: never touched.
    const plain = await h.call('artifacts.create', { title: 'Plain', kind: 'board', projectId: p.id, location: 'app-data' });
    const plainAdded = await h.call('artifacts.boardApply', {
      id: plain.id,
      ops: [
        { op: 'set_roles', queue: null, inProgress: null, inReview: null, done: null },
        { op: 'update_column', column: 'In progress', name: 'Building' },
        { op: 'update_column', column: 'In review', name: 'Checking' },
        { op: 'update_column', column: 'Shipped', name: 'Live' },
        { op: 'update_column', column: "Won't do", name: 'Dropped' },
        { op: 'add_card', title: 'Elsewhere', column: 'Approved' },
      ],
    });
    const plainCard = plainAdded.results.at(-1)!.cardId!;
    const plainBefore = await boardOf(h, plain.id);
    expect(plainBefore.roles).toEqual({});

    // Spawn starts the agent, then links it to the card (as the Spawn screen does).
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Add feature', goal: 'Add feature.txt', mode: 'acceptEdits', strategy });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: a!.id }] });
    const asking = await status(h, a!.id, 'needs-permission');
    await waitFor(async () => columnOf(await boardOf(h, board.id), cardId) === 'In progress', 'card in In progress');
    // oIDE moved it: the version is oIDE's, and the agent never wrote to the board (no board_update).
    const detail = await h.call('artifacts.get', { id: board.id });
    expect(detail.versions[0]!.author).toBe('oide');
    expect(detail.uses.filter((u) => u.op === 'write')).toEqual([]);

    await h.call('agents.answerPermission', { agentId: a!.id, answer: { requestId: asking.pendingPermission!.requestId, behavior: 'allow' } });
    await status(h, a!.id, 'ready-for-review');
    const reviewed = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'In review' && b.cards.find((c) => c.id === cardId)!.comments.length > 0 && b;
    }, 'card in In review with a comment');
    expect(reviewed.cards.find((c) => c.id === cardId)!.comments).toEqual([expect.objectContaining({ author: 'oide', authorName: 'oIDE', text: "Ready for review. The agent's summary:\n\nAdded feature.txt." })]);

    // A second attempt on the same card (and on the plain board's card): the card stays In review.
    const [b2] = await h.call('agents.spawn', { projectId: p.id, title: 'Add feature (2)', goal: 'Add feature.txt', mode: 'acceptEdits', strategy });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: b2!.id }] });
    await h.call('artifacts.boardApply', { id: plain.id, ops: [{ op: 'link_agent', cardId: plainCard, agentId: b2!.id }] });
    await status(h, b2!.id, 'needs-permission');
    await h.services.boardFollow.idle();
    expect(columnOf(await boardOf(h, board.id), cardId)).toBe('In review');

    // Merge locally: Shipped, with a "Merged" comment naming the short merge commit.
    expect(await h.call('git.mergeLocal', { agentId: a!.id })).toMatchObject({ ok: true });
    const head = git(repo, 'rev-parse', 'HEAD');
    const shipped = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'Shipped' && b;
    }, 'card in Shipped');
    expect(shipped.cards.find((c) => c.id === cardId)!.comments.at(-1)).toMatchObject({ author: 'oide', text: `Merged (${head.slice(0, 7)})` });

    // The plain board: still as the user left it (the second agent started on it, nothing moved, no comment).
    await h.services.boardFollow.idle();
    const plainAfter = await boardOf(h, plain.id);
    expect(columnOf(plainAfter, plainCard)).toBe('Approved');
    expect(plainAfter.cards.find((c) => c.id === plainCard)!.comments).toEqual([]);
  }, 120_000);

  it('gate on: the card stays In progress while the gate checks and the agent fixes, then moves to In review once, with the outcome', async () => {
    // A trusted repo whose accepted check passes only once fixed.txt exists: round 1 fails and goes back.
    const repo = makeRepo();
    dirs.push(repo);
    mkdirSync(join(repo, '.oide'), { recursive: true });
    const check = { id: 'fixed', name: 'fixed.txt exists', command: `node -e "const fs = require('fs'); process.exit(!fs.existsSync('feature.txt') || fs.existsSync('fixed.txt') ? 0 : 1)"`, timeoutSec: 60 };
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [check] }, null, 2));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'checks');
    const h = await startHarness({ confirm: 'accept', trust: true });
    open.push(h);
    dirs.push(h.userData);
    await h.call('settings.update', { patch: { agents: { verification: { checks: true, reviewer: false } } } });
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const info = await h.call('checks.forProject', { projectId: p.id });
    await h.call('checks.accept', { projectId: p.id, hash: info.hash });

    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const cardId = (await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add feature', column: 'Approved' }] })).results[0]!.cardId!;
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Gated', goal: 'Add feature.txt [fake-scenario:review]', mode: 'acceptEdits', strategy });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: a!.id }] });

    // While the gate works, the card is In progress every time it is looked at. The card is linked after
    // the agent started, so its prompt (before `npm test`) is answered only once the card has caught up:
    // otherwise a fast agent submits, and the gate publishes `checking`, before the card moved.
    const seen = new Map<string, string | undefined>();
    const done = await waitFor(
      async () => {
        const s = await agent(h, a!.id);
        if (s?.status === 'needs-permission' && s.pendingPermission) {
          if (columnOf(await boardOf(h, board.id), cardId) !== 'In progress') return false;
          await h.call('agents.answerPermission', { agentId: a!.id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
          return false;
        }
        const st = s?.verification?.state;
        if (st === 'checking' || st === 'fixing' || st === 'reviewing') seen.set(st, columnOf(await boardOf(h, board.id), cardId));
        return st === 'verified' && s;
      },
      'Verified',
      90_000,
    );
    expect(done.verification).toMatchObject({ state: 'verified', round: 1, checks: 'passed' });
    expect([...seen.values()].every((c) => c === 'In progress')).toBe(true);
    // Every gate state as it was published, with the board version saved last before it: `fixing` ends the
    // moment the agent submits its fix (the gate says `checking` at once), often too soon for a poll to see it.
    let version: number | undefined;
    const states: Array<{ state: string; version: number | undefined }> = [];
    for (const e of h.events) {
      const p = e.payload as { id?: string; version?: number; verification?: { state?: string } };
      if (e.event === 'artifacts.changed' && p.id === board.id && p.version !== undefined) version = p.version;
      const st = e.event === 'agents.summary' && p.id === a!.id ? p.verification?.state : undefined;
      if (st === 'checking' || st === 'fixing' || st === 'reviewing') states.push({ state: st, version });
    }
    expect(states.map((s) => s.state)).toContain('fixing');
    for (const v of new Set(states.map((s) => s.version))) {
      const { content } = await h.call('artifacts.readVersion', { id: board.id, version: v! });
      expect(columnOf(parseBoard(content), cardId)).toBe('In progress');
    }
    const reviewed = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'In review' && b;
    }, 'card in In review');
    await h.services.boardFollow.idle();
    const comments = (await boardOf(h, board.id)).cards.find((c) => c.id === cardId)!.comments;
    expect(reviewed && comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ author: 'oide' });
    expect(comments[0]!.text.split('\n')[0]).toBe('Verified · checks 1/1 · after 1 round of fixes');
  }, 120_000);

  it('an agent a board agent started for a card (agents_start { card }), merged locally: its card moves to Shipped', async () => {
    const repo = makeRepo();
    dirs.push(repo);
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario review' } } });
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const cardId = (await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add feature', column: 'Approved' }] })).results[0]!.cardId!;

    // The board's artifact agent starts the builder through agents_start, linked to the card.
    const boardAgent = await h.call('artifacts.startAgent', { id: board.id, text: 'Start an agent for the feature ticket.', mode: 'default' });
    const child = await h.services.agentStarter.start({ agentId: boardAgent.id, projectId: p.id }, { goal: 'Add feature.txt', card: { boardId: board.id, cardId } });
    expect(child.linkedCard).toBe(true);
    await waitFor(
      async () => {
        const s = await agent(h, child.id);
        if (s?.status === 'needs-permission' && s.pendingPermission) {
          await h.call('agents.answerPermission', { agentId: child.id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
          return false;
        }
        return s?.status === 'ready-for-review' && columnOf(await boardOf(h, board.id), cardId) === 'In review';
      },
      'builder ready, card in In review',
      60_000,
    );

    expect(await h.call('git.mergeLocal', { agentId: child.id })).toMatchObject({ ok: true });
    const head = git(repo, 'rev-parse', 'HEAD');
    const shipped = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'Shipped' && b;
    }, 'card in Shipped');
    expect(shipped.cards.find((c) => c.id === cardId)!.comments.at(-1)).toMatchObject({ author: 'oide', text: `Merged (${head.slice(0, 7)})` });
  }, 120_000);
});
