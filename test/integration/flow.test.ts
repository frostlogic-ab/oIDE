import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cardContentHash, type AgentSummary } from '../../packages/protocol/src/index.js';
import { mcpArtifacts } from '../../apps/desktop/src/main/services/core.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Flow events (Usage › Flow) end to end through the real IPC router and services with tools/fake-claude:
 * the trail of one agent from spawn to merge (start, submit, feedback, submit, merged), the Flow numbers
 * `usage.stats` builds from it, the gate's rounds (first-pass yield, fix rounds), and the events going with
 * the agent on "Delete permanently". Nothing of it reaches telemetry.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function harness(trust = false): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', trust });
  open.push(h);
  dirs.push(h.userData);
  return h;
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

/** Wait until `ok`, allowing every tool call the agent asks for on the way. */
function until(h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, ms = 60_000): Promise<AgentSummary> {
  return waitFor(
    async () => {
      const s = await live(h, id);
      if (s?.status === 'needs-permission' && s.pendingPermission) {
        await h.call('agents.answerPermission', { agentId: id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
        return false;
      }
      return s && ok(s) && s;
    },
    what,
    ms,
  );
}

const kinds = (h: Harness, id: string) => h.services.store.flow.forAgent(id).map((e) => e.kind);

describe('flow events (main services, fake-claude)', () => {
  it('spawn → submit → feedback → submit → merge: the expected trail, and Flow shows one merged change', async () => {
    const h = await harness();
    const repo = makeRepo();
    dirs.push(repo);
    await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario commit-work,address-feedback' }, agents: { cleanup: 'right-away' } } });
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Flow work', goal: 'Add committed.txt', mode: 'acceptEdits', strategy });
    const id = a!.id;

    const first = await until(h, id, (s) => s.status === 'ready-for-review' && !!s.review, 'first submit');
    await h.call('review.addComment', { agentId: id, path: 'pending.txt', line: 1, body: 'Say why this is pending' });
    await h.call('review.sendFeedback', { agentId: id, note: 'Then it is good to merge' });
    await until(h, id, (s) => s.status === 'ready-for-review' && (s.review?.submittedAt ?? 0) > first.review!.submittedAt, 'second submit');
    const merged = await h.call('git.mergeLocal', { agentId: id });
    expect(merged.ok).toBe(true);

    await waitFor(async () => kinds(h, id).includes('merged'), 'merged event');
    expect(kinds(h, id)).toEqual(['started', 'submitted', 'feedback_sent', 'submitted', 'merged']);
    const trail = h.services.store.flow.forAgent(id);
    expect(trail.every((e) => e.projectId === p.id && e.agentId === id)).toBe(true);
    // Times only go forward; the merge carries the agent's tokens.
    expect(trail.map((e) => e.at)).toEqual([...trail.map((e) => e.at)].sort((x, y) => x - y));
    expect(trail.at(-1)!.value).toBeGreaterThan(0);

    const stats = await h.call('usage.stats', { range: '7d' });
    expect(stats.flow).toBeDefined();
    const f = stats.flow!;
    expect(f.shipped).toBe(1);
    expect(f.outcome).toEqual({ merged: 1, discarded: 0, closed: 0, open: 0 });
    expect(f.leadMs).toMatchObject({ n: 1, fromApproval: 0 });
    expect(f.workingMs).toMatchObject({ n: 1 });
    // Two waits for the person: first submit → feedback, second submit → merge.
    expect(f.waitingMs).toMatchObject({ n: 2 });
    expect(f.tokensPerMerge).toMatchObject({ n: 1 });
    expect(f.gated).toBe(0);
    expect(f.projects).toEqual([expect.objectContaining({ projectId: p.id, shipped: 1 })]);

    // Archived (merged): the events stay. Delete permanently: they go with the agent.
    expect((await h.call('agents.listArchived', { projectId: p.id })).total).toBe(1);
    expect(kinds(h, id)).toHaveLength(5);
    expect(await h.call('agents.deletePermanently', { agentId: id })).toEqual({ deleted: true });
    expect(h.services.store.flow.forAgent(id)).toEqual([]);
    expect((await h.call('usage.stats', { range: '7d' })).flow).toBeUndefined();

    // Nothing of the flow reaches telemetry (it is off in tests; no event name or value carries it).
    expect(h.events.some((e) => JSON.stringify(e.payload).includes('flow_events'))).toBe(false);
    expect(h.emitErrors).toEqual([]);
  }, 120_000);

  it('an agent started from a card records card_started, and card_approved only for an approval that still holds', async () => {
    const h = await harness();
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const added = await h.call('artifacts.boardApply', {
      id: board.id,
      ops: [
        { op: 'add_card', title: 'Approved card', column: 'Proposed' },
        { op: 'add_card', title: 'Changed card', column: 'Proposed' },
      ],
    });
    const [approved, changed] = added.results.map((r) => r.cardId!);
    const read = async () => (await h.services.artifacts.readBoard(board.id)).board;
    const seen = async () => Object.fromEntries((await read()).cards.map((c) => [c.id, cardContentHash(c)]));
    // The user moves both into the queue (approved); an agent then edits one: its approval no longer holds.
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'move_card', cardId: approved!, column: 'Approved' }, { op: 'move_card', cardId: changed!, column: 'Approved' }], seen: await seen() });
    const agent = mcpArtifacts(h.services.artifacts, () => true, { agentTitle: () => 'Planner' });
    await agent.updateBoard!({ agentId: 'planner', projectId: p.id }, board.id, [{ op: 'update_card', cardId: changed!, body: 'Now it says something else.' }]);
    const states = (await h.call('artifacts.boardApprovals', { id: board.id })).cards;
    expect(states[approved!]?.state).toBe('approved');
    expect(states[changed!]?.state).toBe('changed');

    const [a1] = await h.call('agents.spawn', { projectId: p.id, title: 'From approved', goal: 'Do it', mode: 'acceptEdits', strategy });
    const [a2] = await h.call('agents.spawn', { projectId: p.id, title: 'From changed', goal: 'Do it', mode: 'acceptEdits', strategy });
    // What Spawn does after starting agents from a card.
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId: approved!, agentId: a1!.id }] });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId: changed!, agentId: a2!.id }] });

    const e1 = h.services.store.flow.forAgent(a1!.id);
    expect(e1.filter((e) => e.kind === 'card_started')).toEqual([expect.objectContaining({ boardId: board.id, cardId: approved })]);
    expect(e1.filter((e) => e.kind === 'card_approved')).toEqual([expect.objectContaining({ boardId: board.id, cardId: approved, at: states[approved!]!.at })]);
    const e2 = h.services.store.flow.forAgent(a2!.id);
    expect(e2.filter((e) => e.kind === 'card_started')).toHaveLength(1);
    expect(e2.filter((e) => e.kind === 'card_approved')).toEqual([]);

    // The board line: nothing shipped yet. Only a board has one.
    expect(await h.call('usage.boardFlow', { id: board.id })).toEqual({ shipped: 0 });
    const doc = await h.call('artifacts.create', { title: 'Notes', kind: 'doc', projectId: p.id, location: 'app-data' });
    expect(await h.fails('usage.boardFlow', { id: doc.id })).toBe('invalid_input');
    expect(await h.fails('usage.boardFlow', { id: 'no-such-board' })).toBe('not_found');
    expect(h.emitErrors).toEqual([]);
  }, 60_000);

  it('with the gate on: a send-back and a pass record gate_verified with one round; yield and rounds match', async () => {
    const h = await harness(true);
    const repo = makeRepo();
    dirs.push(repo);
    mkdirSync(join(repo, '.oide'), { recursive: true });
    const check = {
      id: 'fixed',
      name: 'fixed.txt exists',
      command: `node -e "const fs = require('fs'); process.exit(!fs.existsSync('feature.txt') || fs.existsSync('fixed.txt') ? 0 : 1)"`,
      timeoutSec: 60,
    };
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [check] }, null, 2));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'checks');
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const info = await h.call('checks.forProject', { projectId: p.id });
    await h.call('checks.accept', { projectId: p.id, hash: info.hash });
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Gated work', goal: 'Add feature.txt [fake-scenario:review]', mode: 'acceptEdits', strategy });
    const id = a!.id;

    await until(h, id, (s) => s.verification?.state === 'verified', 'Verified');
    await waitFor(async () => kinds(h, id).includes('gate_verified'), 'gate event');
    // Each gate run that answered (the send-back, then the pass) records its submit → checks done.
    // The send-back is recorded once it is delivered: the failed check sent it (`sent_back` 0 = checks).
    expect(kinds(h, id)).toEqual(['started', 'submitted', 'checks_done', 'sent_back', 'submitted', 'checks_done', 'gate_verified']);
    expect(h.services.store.flow.forAgent(id).filter((e) => e.kind === 'sent_back').map((e) => e.value)).toEqual([0]);
    expect(h.services.store.flow.forAgent(id).find((e) => e.kind === 'gate_verified')!.value).toBe(1);

    const f = (await h.call('usage.stats', { range: '7d' })).flow!;
    expect(f.gated).toBe(1);
    expect(f.firstPass).toBe(0);
    expect(f.rounds).toEqual([0, 1, 0, 0]);
    expect(f.outcome).toEqual({ merged: 0, discarded: 0, closed: 0, open: 1 });
    expect(f.weeks.reduce((n, w) => n + w.gated, 0)).toBe(1);
    expect(h.emitErrors).toEqual([]);
  }, 120_000);
});
