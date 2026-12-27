import { describe, expect, it } from 'vitest';
import { applyBoardOps, BOARD_LIMITS, defaultBoard, latestGateComment, type AgentSummary, type ArtifactMeta, type BoardOp, type BoardOpContext, type KanbanBoard } from '@oide/protocol';
import { BoardFollowService, DISCARDED_TEXT, FOLLOW_SUMMARY_MAX, followOps, followTargets, gateLine, gateProducedBy, mergedComment, mergedInLine, REVIEW_PREFIX, reverifiedLine, reviewComment, type BoardFollowDeps } from './board-follow.js';

/** A review comment as oIDE writes it: the fixed line, then the agent's summary. */
const q = (summary: string) => `${REVIEW_PREFIX}\n\n${summary}`;

function idGen() {
  let n = 0;
  return (p: string) => `${p}_${++n}`;
}

/** The default board (roles set) with one card in Approved. */
function board(): KanbanBoard {
  const newId = idGen();
  return applyBoardOps(defaultBoard(newId), [{ op: 'add_card', title: 'Fix login', column: 'Approved' }], { author: 'user', newId }).board;
}
const col = (b: KanbanBoard, name: string) => b.columns.find((c) => c.name === name)!.id;
const noRoles = (b: KanbanBoard): KanbanBoard => {
  const { roles: _r, ...rest } = b;
  void _r;
  return rest as KanbanBoard;
};
const at = (b: KanbanBoard, column: string): KanbanBoard => applyBoardOps(b, [{ op: 'move_card', cardId: b.cards[0]!.id, column }], { author: 'user' }).board;

describe('the transition table (followOps)', () => {
  it('start → in progress; review → in review with the start of the summary; merged → the first done column; discarded → a comment only', () => {
    const b = board();
    const card = b.cards[0]!;
    expect(followOps(b, card, 'start')).toEqual([{ op: 'move_card', cardId: card.id, column: col(b, 'In progress') }]);
    expect(followOps(b, card, 'review', { summary: 'Added the fix.' })).toEqual([
      { op: 'move_card', cardId: card.id, column: col(b, 'In review') },
      { op: 'add_comment', cardId: card.id, text: q('Added the fix.') },
    ]);
    // Shipped, not Won't do: the first done column named like Shipped.
    expect(followOps(b, card, 'merged', { pr: 12 })).toEqual([
      { op: 'move_card', cardId: card.id, column: col(b, 'Shipped') },
      { op: 'add_comment', cardId: card.id, text: 'Merged (pull request #12)' },
    ]);
    expect(followOps(b, card, 'discarded')).toEqual([{ op: 'add_comment', cardId: card.id, text: DISCARDED_TEXT }]);
  });

  it('never moves a card backwards: a second agent starting on a card in review or done leaves it there', () => {
    const inReview = at(board(), 'In review');
    expect(followOps(inReview, inReview.cards[0]!, 'start')).toEqual([]);
    const shipped = at(board(), 'Shipped');
    expect(followOps(shipped, shipped.cards[0]!, 'start')).toEqual([]);
    // Review on a done card: the comment, no move.
    expect(followOps(shipped, shipped.cards[0]!, 'review', { summary: 'Again' })).toEqual([{ op: 'add_comment', cardId: shipped.cards[0]!.id, text: q('Again') }]);
    // Won't do is a done column too: a merge doesn't pull the card out of it either.
    const wontDo = at(board(), "Won't do");
    expect(followOps(wontDo, wontDo.cards[0]!, 'merged', { mergeCommit: 'abcdef1234567' })).toEqual([{ op: 'add_comment', cardId: wontDo.cards[0]!.id, text: 'Merged (abcdef1)' }]);
    // A card the user moved back by hand goes forward again at the next transition.
    const back = at(board(), 'Proposed');
    expect(followOps(back, back.cards[0]!, 'review', { summary: 's' })[0]).toEqual({ op: 'move_card', cardId: back.cards[0]!.id, column: col(back, 'In review') });
  });

  it('several agents on one card: in review when the first is ready, done when one merges', () => {
    let b = board();
    const card = () => b.cards[0]!;
    const run = (ops: BoardOp[]) => (b = applyBoardOps(b, ops, { author: 'oide', authorName: 'oIDE' }).board);
    run(followOps(b, card(), 'start')); // agent 1 starts
    run(followOps(b, card(), 'start')); // agent 2 starts: nothing to do
    expect(card().column).toBe(col(b, 'In progress'));
    run(followOps(b, card(), 'review', { summary: 'Attempt 1' }));
    expect(card().column).toBe(col(b, 'In review'));
    expect(followOps(b, card(), 'start')).toEqual([]); // a third attempt starting later
    run(followOps(b, card(), 'merged', { pr: 3 }));
    expect(card().column).toBe(col(b, 'Shipped'));
    run(followOps(b, card(), 'discarded')); // the other attempt is discarded
    expect(card().column).toBe(col(b, 'Shipped'));
    expect(card().comments.map((m) => [m.author, m.authorName, m.text])).toEqual([
      ['oide', 'oIDE', q('Attempt 1')],
      ['oide', 'oIDE', 'Merged (pull request #3)'],
      ['oide', 'oIDE', DISCARDED_TEXT],
    ]);
  });

  it('a board without roles uses the column names; without matching names it is left alone', () => {
    const legacy = noRoles(board());
    const t = followTargets(legacy);
    expect([t.inProgress, t.inReview, t.done]).toEqual([col(legacy, 'In progress'), col(legacy, 'In review'), col(legacy, 'Shipped')]);
    const renamed = applyBoardOps(
      noRoles(board()),
      [
        { op: 'update_column', column: 'In progress', name: 'Building' },
        { op: 'update_column', column: 'In review', name: 'Checking' },
        { op: 'update_column', column: 'Shipped', name: 'Live' },
        { op: 'update_column', column: "Won't do", name: 'Dropped' },
      ],
      { author: 'user' },
    ).board;
    for (const step of ['start', 'review', 'merged', 'discarded'] as const) expect(followOps(renamed, renamed.cards[0]!, step, { summary: 's', pr: 1 })).toEqual([]);
    // Names like Doing, QA and Released match too.
    const other = applyBoardOps(renamed, [{ op: 'update_column', column: 'Building', name: 'Doing' }, { op: 'update_column', column: 'Checking', name: 'QA' }, { op: 'update_column', column: 'Live', name: 'Released' }], { author: 'user' }).board;
    expect(followOps(other, other.cards[0]!, 'merged')[0]).toEqual({ op: 'move_card', cardId: other.cards[0]!.id, column: col(other, 'Released') });
  });

  it('roles win over names; a missing column skips only its step; roles.done [] means a merge moves nothing', () => {
    let b = applyBoardOps(board(), [{ op: 'add_column', name: 'Building' }, { op: 'set_roles', inProgress: 'Building', inReview: null }], { author: 'user' }).board;
    b = applyBoardOps(b, [{ op: 'update_column', column: 'In review', name: 'Waiting' }], { author: 'user' }).board;
    expect(followOps(b, b.cards[0]!, 'start')).toEqual([{ op: 'move_card', cardId: b.cards[0]!.id, column: col(b, 'Building') }]);
    // No in-review role and no column named like one: the review step does nothing (no comment either).
    expect(followOps(b, b.cards[0]!, 'review', { summary: 's' })).toEqual([]);
    const noDone = applyBoardOps(board(), [{ op: 'set_roles', done: [] }], { author: 'user' }).board;
    expect(followOps(noDone, noDone.cards[0]!, 'merged', { pr: 1 })).toEqual([]);
    // Done roles in another order: still Shipped first.
    const order = applyBoardOps(board(), [{ op: 'set_roles', done: ["Won't do", 'Shipped'] }], { author: 'user' }).board;
    expect(followTargets(order).done).toBe(col(order, 'Shipped'));
  });

  it('comments: plain text cut to 500 characters; a full card still moves', () => {
    // The agent's words are quoted after a fixed oIDE line: signed oIDE, never passed off as oIDE's own.
    const long = reviewComment('x'.repeat(2000));
    expect(long.startsWith(`${REVIEW_PREFIX}\n\n`)).toBe(true);
    expect(long.slice(REVIEW_PREFIX.length + 2)).toHaveLength(FOLLOW_SUMMARY_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(reviewComment('  ')).toBe('Ready for review.');
    expect(reviewComment('<img src=x onerror=alert(1)>')).toBe(q('<img src=x onerror=alert(1)>'));
    expect(mergedComment({})).toBe('Merged');
    expect(mergedComment({ mergeCommit: 'not a sha' })).toBe('Merged');
    let b = board();
    const id = b.cards[0]!.id;
    b = applyBoardOps(b, Array.from({ length: BOARD_LIMITS.comments }, () => ({ op: 'add_comment' as const, cardId: id, text: 'hi' })), { author: 'user' }).board;
    expect(followOps(b, b.cards[0]!, 'review', { summary: 's' })).toEqual([{ op: 'move_card', cardId: id, column: col(b, 'In review') }]);
  });
});

/* ---------------------------------------------------------------- the service */

function summary(id: string, extra: Partial<AgentSummary> = {}): AgentSummary {
  return { id, projectId: 'p1', title: id, status: 'queued', mode: 'default', model: 'opus', activity: [], contextUsed: 0, contextWindow: 200_000, usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, subagents: [], todos: [], backgroundTasks: 0, createdAt: 1000, updatedAt: 1000, ...extra } as AgentSummary;
}

function setup(opts: { boardMeta?: Partial<ArtifactMeta>; trusted?: boolean; projects?: string[]; link?: string[] } = {}) {
  let b = board();
  if (opts.link?.length) b = applyBoardOps(b, opts.link.map((agentId) => ({ op: 'link_agent' as const, cardId: b.cards[0]!.id, agentId })), { author: 'user' }).board;
  const meta: ArtifactMeta = { id: 'art-b', slug: 'b', title: 'Backlog', kind: 'board', projectId: 'p1', location: 'app-data', version: 1, entry: 'board.json', createdAt: 1, updatedAt: 1, ...opts.boardMeta } as ArtifactMeta;
  const live = new Map<string, AgentSummary>();
  const kv = new Map<string, unknown>();
  const writes: Array<{ ops: BoardOp[]; ctx: BoardOpContext }> = [];
  const tracked: unknown[] = [];
  const gone = new Set<string>();
  /** Agents the verification gate is working on (`VerificationService.active`). */
  const gating = new Set<string>();
  /** What started each agent's last gate that ended (`VerificationService.endTrigger`). */
  const triggers = new Map<string, string>();
  /** The stored records when each board write starts. */
  const kvAtWrite: Array<Record<string, unknown>> = [];
  const deps: BoardFollowDeps = {
    boards: async () => [meta],
    readBoard: async () => ({ meta, board: b }),
    metaOf: () => meta,
    // As ArtifactStore.updateBoardFrom: the batch is decided from the board as it is now.
    updateBoardFrom: async (_id, make, ctx) => {
      kvAtWrite.push(structuredClone(Object.fromEntries(kv)));
      const ops = make(b);
      if (!ops.length) return null;
      writes.push({ ops, ctx });
      b = applyBoardOps(b, ops, ctx).board;
      svc.artifactChanged('art-b', { change: 'saved' });
      return { board: b };
    },
    agent: (id) => live.get(id),
    gateActive: (id) => gating.has(id),
    gateTrigger: (id) => triggers.get(id),
    agentExists: (id) => !gone.has(id),
    hasProject: (id) => (opts.projects ?? ['p1']).includes(id),
    trusted: () => opts.trusted ?? true,
    kv: { get: (k, schema) => (kv.has(k) ? schema.parse(kv.get(k)) : undefined), set: (k, v) => void kv.set(k, structuredClone(v)), delete: (k) => kv.delete(k), keys: () => [...kv.keys()] },
    track: (p) => void tracked.push(p),
    now: () => 500,
  };
  const svc = new BoardFollowService(deps);
  const link = async (agentId: string, to: BoardFollowService = svc) => {
    b = applyBoardOps(b, [{ op: 'link_agent', cardId: b.cards[0]!.id, agentId }], { author: 'user' }).board;
    to.artifactChanged('art-b', { change: 'saved' });
    await to.idle();
  };
  const emit = async (s: AgentSummary) => {
    live.set(s.id, s);
    svc.observe(s);
    await svc.idle();
  };
  const moveTo = (column: string) => (b = applyBoardOps(b, [{ op: 'move_card', cardId: b.cards[0]!.id, column }], { author: 'user' }).board);
  return { svc, deps, kv, kvAtWrite, writes, tracked, live, gone, gating, triggers, link, emit, moveTo, card: () => b.cards[0]!, column: () => b.columns.find((c) => c.id === b.cards[0]!.column)!.name };
}

describe('BoardFollowService', () => {
  it('follows an agent from start to review to merge, one batch per step, as oIDE, and never twice', async () => {
    const t = setup();
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 })); // not linked yet: nothing
    expect(t.writes).toEqual([]);
    // Spawn links the card after the agent started: the service catches up.
    await t.link('a1');
    expect(t.column()).toBe('In progress');
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    expect(t.writes).toHaveLength(1);
    const review = { agentId: 'a1', summary: 'Fixed the login loop.', checks: [], submittedAt: 1234 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review }));
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review }));
    expect(t.column()).toBe('In review');
    expect(t.card().comments.map((m) => m.text)).toEqual([q('Fixed the login loop.')]);
    expect(t.writes.every((w) => w.ctx.author === 'oide' && w.ctx.authorName === 'oIDE')).toBe(true);
    // Sent back, submitted again: a new comment.
    await t.emit(summary('a1', { status: 'running', createdAt: 900, review }));
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: { ...review, summary: 'Added a test.', submittedAt: 2000 } }));
    expect(t.card().comments.map((m) => m.text)).toEqual([q('Fixed the login loop.'), q('Added a test.')]);
    t.live.delete('a1');
    t.svc.archived(summary('a1', { status: 'stopped', createdAt: 900, archived: { at: 3000, reason: 'merged', mergeCommit: '0123456789abcdef', worktreeRemoved: true } }));
    await t.svc.idle();
    expect(t.column()).toBe('Shipped');
    expect(t.card().comments.at(-1)!.text).toBe('Merged (0123456)');
    expect(t.tracked).toEqual([
      { step: 'in_progress', moved: true },
      { step: 'in_review', moved: true },
      { step: 'in_review', moved: false },
      { step: 'done', moved: true },
    ]);
    // Removed later: nothing more on a merged card.
    t.svc.removed('a1');
    await t.svc.idle();
    expect(t.card().comments).toHaveLength(3);
  });

  it('a restart repeats nothing (records in ui_state); an agent from before this build is not replayed', async () => {
    const t = setup({ link: ['a1', 'old'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    expect(t.writes).toHaveLength(1);
    // A new service on the same kv (oIDE restarted), the agent restored as running.
    const again = new BoardFollowService(t.deps);
    await again.start();
    again.observe(summary('a1', { status: 'running', createdAt: 900 }));
    await again.idle();
    expect(t.writes).toHaveLength(1);
    // An agent created before this service started, with no record: baselined, not replayed.
    t.live.set('old', summary('old', { status: 'ready-for-review', createdAt: 100, review: { agentId: 'old', summary: 'Old', checks: [], submittedAt: 50 } }));
    again.observe(t.live.get('old')!);
    await again.idle();
    expect(t.writes).toHaveLength(1);
    // Its next submit is followed.
    again.observe(summary('old', { status: 'ready-for-review', createdAt: 100, review: { agentId: 'old', summary: 'New', checks: [], submittedAt: 60 } }));
    await again.idle();
    expect(t.card().comments.map((m) => m.text)).toEqual([q('New')]);
    // Once restored, an older agent first linked later has no record and is followed from where it is.
    again.afterRestore();
    t.live.set('late', summary('late', { status: 'running', createdAt: 100 }));
    t.moveTo('Proposed'); // the user put the card back
    const before = t.writes.length;
    await t.link('late', again);
    expect(t.writes).toHaveLength(before + 1);
    expect(t.column()).toBe('In progress');
    expect(t.kv.get('boardfollow:late')).toMatchObject({ started: true });
  });

  it('a pull request merged on the forge: Shipped, with its number', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 1 } }));
    t.live.delete('a1');
    t.svc.archived(summary('a1', { createdAt: 900, pr: { number: 42, url: 'https://github.com/o/r/pull/42', state: 'merged', mergeCommit: 'abcdef0123' }, archived: { at: 2, reason: 'merged', mergeCommit: 'abcdef0123', worktreeRemoved: false } }));
    await t.svc.idle();
    expect(t.column()).toBe('Shipped');
    expect(t.card().comments.at(-1)!.text).toBe('Merged (pull request #42)');
  });

  it('decides under the lock: a card the user dragged to Shipped meanwhile is not pulled back to In review', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review: { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 600 } }));
    t.svc.observe(t.live.get('a1')!);
    t.moveTo('Shipped'); // before the queued step runs
    await t.svc.idle();
    expect(t.column()).toBe('Shipped');
    expect(t.writes.map((w) => w.ops.map((o) => o.op))).toEqual([['add_comment']]);
  });

  it('writes a record only once the step is applied; a record of an agent that is gone is pruned at start', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.live.set('a1', summary('a1', { status: 'running', createdAt: 900 }));
    t.svc.observe(t.live.get('a1')!);
    expect(t.kv.get('boardfollow:a1')).toEqual({ projectId: 'p1' });
    await t.svc.idle();
    expect(t.kv.get('boardfollow:a1')).toEqual({ projectId: 'p1', started: true });
    t.kv.set('boardfollow:gone', { started: true });
    t.gone.add('gone');
    await new BoardFollowService(t.deps).start();
    expect(t.kv.has('boardfollow:gone')).toBe(false);
    expect(t.kv.has('boardfollow:a1')).toBe(true);
  });

  it('a step saves only what it did: a start applied before a quick review does not store the review as followed', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.live.set('a1', summary('a1', { status: 'running', createdAt: 900 }));
    t.svc.observe(t.live.get('a1')!);
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review: { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 7 } }));
    t.svc.observe(t.live.get('a1')!);
    await t.svc.idle();
    // When the review's write starts, the start is stored, the review is not (a crash now redoes it).
    expect(t.kvAtWrite[1]!['boardfollow:a1']).toEqual({ projectId: 'p1', started: true });
    expect(t.kv.get('boardfollow:a1')).toEqual({ projectId: 'p1', started: true, reviewed: 7 });
  });

  it('an unarchived older agent with no record: its old review is not replayed', async () => {
    const t = setup({ link: ['u1'] });
    await t.svc.start();
    t.svc.afterRestore();
    await t.emit(summary('u1', { status: 'ready-for-review', createdAt: 100, review: { agentId: 'u1', summary: 'Old', checks: [], submittedAt: 400 } }));
    expect(t.card().comments).toEqual([]);
    expect(t.column()).toBe('In progress'); // started: moved forward, no review comment
  });

  it('an agent removed after a restart (no summary since) still gets its comment: the project is in its record', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    const again = new BoardFollowService(t.deps);
    await again.start();
    again.afterRestore();
    t.live.delete('a1');
    again.removed('a1');
    await again.idle();
    expect(t.card().comments.map((m) => m.text)).toEqual([DISCARDED_TEXT]);
    expect(t.kv.has('boardfollow:a1')).toBe(false);
  });

  it('a rebuild swaps the index in at the end: an archive in between is still followed', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    t.svc.artifactChanged(undefined); // a rescan: queued rebuild
    t.live.delete('a1');
    t.svc.archived(summary('a1', { createdAt: 900, archived: { at: 2, reason: 'merged', worktreeRemoved: false } }));
    await t.svc.idle();
    expect(t.column()).toBe('Shipped');
  });

  it('discarded or removed: a comment, no move; error: nothing', async () => {
    const t = setup({ link: ['a1', 'a2', 'a3'] });
    await t.svc.start();
    await t.emit(summary('a3', { status: 'error', createdAt: 900 }));
    await t.emit(summary('a2', { status: 'queued', createdAt: 900 }));
    expect(t.writes).toEqual([]);
    t.svc.archived(summary('a1', { archived: { at: 1, reason: 'discarded', worktreeRemoved: true } }));
    t.svc.archived(summary('a1', { archived: { at: 1, reason: 'discarded', worktreeRemoved: true } }));
    t.svc.archived(summary('a1', { archived: { at: 1, reason: 'completed', worktreeRemoved: false } }));
    t.svc.removed('a2');
    await t.svc.idle();
    expect(t.column()).toBe('Approved');
    expect(t.card().comments.map((m) => m.text)).toEqual([DISCARDED_TEXT, DISCARDED_TEXT]);
  });

  it('skips boards the agent could not see: another project, a repo board of an untrusted project, a project that is gone', async () => {
    for (const o of [{ boardMeta: { projectId: 'p2' }, projects: ['p1', 'p2'] }, { boardMeta: { location: 'repo' as const }, trusted: false }, { projects: [] as string[] }]) {
      const t = setup({ ...o, link: ['a1'] });
      await t.svc.start();
      await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
      expect(t.writes).toEqual([]);
    }
    // A project-less board is visible to every agent.
    const t = setup({ boardMeta: { projectId: undefined }, link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    expect(t.column()).toBe('In progress');
  });

  it('a deleted board leaves the index; an unlinked agent is no longer followed', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    expect(t.svc.cardsOf('a1')).toHaveLength(1);
    t.svc.artifactChanged('art-b', { change: 'deleted' });
    await t.svc.idle();
    expect(t.svc.cardsOf('a1')).toHaveLength(0);
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    expect(t.writes).toEqual([]);
  });

  it('gate on: stays In progress through checking and fixing, moves to In review once when the gate ends, with its outcome', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    expect(t.column()).toBe('In progress');
    const review = { agentId: 'a1', summary: 'Fixed the login loop.', checks: [], submittedAt: 1000 };
    // The gate took the submit (active before the reducer applies it), then publishes its steps.
    t.gating.add('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review }));
    const v = { round: 0, maxRounds: 3, checks: 'running' as const, reviewer: 'pending' as const, startedAt: 1000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review, verification: { ...v, state: 'checking' } }));
    await t.emit(summary('a1', { status: 'running', createdAt: 900, review, verification: { ...v, state: 'fixing', checks: 'failed', fixing: 'checks', round: 1 } }));
    // The fix is submitted: a new round, still held.
    const again = { ...review, summary: 'Fixed the failing test.', submittedAt: 2000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, verification: { ...v, state: 'reviewing', checks: 'passed', reviewer: 'running', round: 1 } }));
    expect(t.column()).toBe('In progress');
    expect(t.card().comments).toEqual([]);
    expect(t.writes).toHaveLength(1);
    // Verified: the gate is no longer active and its state names this submit.
    t.gating.delete('a1');
    const checksRun = { state: 'done' as const, trigger: 'submit' as const, startedAt: 2001, finishedAt: 2002, checks: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, status: 'passed' as const })) };
    const verified = summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, checksRun, verification: { ...v, state: 'verified', checks: 'passed', reviewer: 'pass', round: 1, fingerprint: 'f', finishedAt: 2500 } });
    await t.emit(verified);
    t.svc.gateEnded('a1');
    await t.svc.idle();
    await t.emit(verified);
    expect(t.column()).toBe('In review');
    expect(t.card().comments.map((m) => m.text)).toEqual([`Verified · checks 4/4 · reviewer pass · after 1 round of fixes\n\n${q('Fixed the failing test.')}`]);
    expect(t.tracked).toEqual([
      { step: 'in_progress', moved: true },
      { step: 'in_review', moved: true },
    ]);
  });

  it('the gate comment ends with what produced the verdict: oIDE version, checks list and its acceptance, reviewer', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    const review = { agentId: 'a1', summary: 'Fixed the login loop.', checks: [], submittedAt: 1000 };
    const producedBy = { oide: '0.42.1', checksList: { hash: 'a1b2c3'.padEnd(64, 'f'), source: 'checkout' as const, accepted: true }, reviewer: { cli: 'codex' as const, version: '1.3' } };
    const verified = summary('a1', { status: 'ready-for-review', createdAt: 900, review, verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', fingerprint: 'f', producedBy, startedAt: 1000, finishedAt: 1500 } });
    await t.emit(verified);
    t.svc.gateEnded('a1');
    await t.svc.idle();
    const text = t.card().comments.at(-1)!.text;
    expect(text.startsWith('Verified · checks passed · reviewer pass')).toBe(true);
    expect(text.endsWith('\n\nVerdict by oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3.')).toBe(true);
  });

  it('gate on and the card not started yet: the submit moves it to In progress, not In review', async () => {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.gating.add('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 1000 } }));
    expect(t.column()).toBe('In progress');
  });

  it('gate failed (a fix turn ended without a submit) or needs a person: In review with the outcome', async () => {
    const review = { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 1000 };
    const v = { round: 3, maxRounds: 3, checks: 'failed' as const, reviewer: 'off' as const, startedAt: 1000, finishedAt: 5000 };
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.gating.add('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review }));
    t.gating.delete('a1');
    await t.emit(summary('a1', { status: 'done', createdAt: 900, review, verification: { ...v, state: 'failed', reason: 'The checks still fail after 3 rounds of fixes.' } }));
    expect(t.column()).toBe('In review');
    expect(t.card().comments[0]!.text.split('\n')[0]).toBe('Gate failed after 3 rounds: The checks still fail after 3 rounds of fixes.');

    const n = setup({ link: ['a1'] });
    await n.svc.start();
    const needsPerson = { count: 7, sample: [{ path: '.github/workflows/ci.yml', pattern: '.github/**', source: 'built-in' as const }], submittedAt: 1000 };
    await n.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review, needsPerson, verification: { ...v, round: 0, checks: 'passed', state: 'needs-person' } }));
    expect(n.card().comments[0]!.text.split('\n')[0]).toBe('Needs a person: touches .github/workflows/ci.yml and 6 more');
  });

  it('gate failed on work that touches a path that needs a person: the comment names both', async () => {
    const review = { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 1000 };
    const needsPerson = { count: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' as const }], submittedAt: 1000 };
    const v = { round: 0, maxRounds: 3, checks: 'pending' as const, reviewer: 'off' as const, startedAt: 1000, finishedAt: 5000 };
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review, needsPerson, verification: { ...v, state: 'failed', reason: 'The checks were cancelled before they finished.' } }));
    expect(t.column()).toBe('In review');
    expect(t.card().comments[0]!.text.split('\n')[0]).toBe('Gate failed · needs a person: .oide/checks.json. The checks were cancelled before they finished.');
  });

  it('gate stepped aside (nothing to verify) or off: the submit moves the card as before, without an outcome line', async () => {
    const review = { agentId: 'a1', summary: 'Done.', checks: [], submittedAt: 1000 };
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.gating.add('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review }));
    expect(t.column()).toBe('In progress');
    // No checks declared, reviewer off: the gate drops itself and publishes nothing; notifyReady does.
    t.gating.delete('a1');
    t.svc.gateEnded('a1');
    await t.svc.idle();
    expect(t.column()).toBe('In review');
    expect(t.card().comments.map((m) => m.text)).toEqual([q('Done.')]);
    // Later the gate is switched off: a Verified state from the earlier submit is not this submit's outcome.
    const old = { state: 'verified' as const, round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'off' as const, startedAt: 1000, finishedAt: 1500 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: { ...review, summary: 'Again.', submittedAt: 2000 }, verification: old }));
    expect(t.card().comments.at(-1)!.text).toBe(q('Again.'));
  });
});

describe('BoardFollowService: re-verifies after a main merge', () => {
  const checksRun = { state: 'done' as const, trigger: 'submit' as const, startedAt: 1, finishedAt: 2, checks: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, status: 'passed' as const })) };
  const verified = { state: 'verified' as const, round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'off' as const, startedAt: 1000, fingerprint: 'f1', finishedAt: 1500 };
  const mergedIn = { commit: '9f5b307aa1c2', merges: 1, conflicts: ['docs/wiki/pages/a.md', 'docs/adr/0001.md'] };

  /** A card In review with the first, full summary on it. */
  async function reviewed() {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    const review = { agentId: 'a1', summary: 'Built the budget per card.', checks: [], submittedAt: 1000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: verified }));
    expect(t.card().comments.map((m) => m.text)).toEqual([`Verified · checks 4/4\n\n${q('Built the budget per card.')}`]);
    return { t, review };
  }

  it('a submit Verified again with only main merged in: one short comment, not the summary', async () => {
    const { t, review } = await reviewed();
    t.gating.add('a1');
    const again = { ...review, summary: 'Merged main, resolved two table rows, still Verified. '.repeat(10), submittedAt: 2000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again }));
    t.gating.delete('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, checksRun, verification: { ...verified, fingerprint: 'f2', finishedAt: 2500, mergedIn } }));
    expect(t.card().comments.map((m) => m.text)).toEqual([expect.stringContaining('Built the budget'), 'Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4']);
    expect(t.tracked.at(-1)).toEqual({ step: 're_verified', moved: false });
  });

  it('a feature change after Verified: the full summary, as before', async () => {
    const { t, review } = await reviewed();
    t.gating.add('a1');
    const again = { ...review, summary: 'Added the timebox.', submittedAt: 2000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again }));
    t.gating.delete('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, checksRun, verification: { ...verified, fingerprint: 'f2', finishedAt: 2500 } }));
    expect(t.card().comments.at(-1)!.text).toBe(`Verified · checks 4/4\n\n${q('Added the timebox.')}`);
  });

  it('a gate failure after a merge keeps the full summary', async () => {
    const { t, review } = await reviewed();
    const again = { ...review, summary: 'Merged main.', submittedAt: 2000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, verification: { ...verified, state: 'failed', checks: 'failed', reason: 'The checks still fail.', finishedAt: 2500 } }));
    expect(t.card().comments.at(-1)!.text).toBe(`Gate failed: The checks still fail.\n\n${q('Merged main.')}`);
  });

  it('a re-verify on its own: one line per gate run, no move, never twice', async () => {
    const { t, review } = await reviewed();
    const s = summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: { ...verified, fingerprint: 'f2', finishedAt: 3000, mergedIn: { ...mergedIn, conflicts: [] } } });
    t.live.set('a1', s);
    t.svc.gateEnded('a1', { outcome: 'verified', again: true });
    t.svc.gateEnded('a1', { outcome: 'verified', again: true });
    await t.svc.idle();
    expect(t.card().comments.at(-1)!.text).toBe('Main merged in (9f5b307) · Verified again · checks 4/4');
    expect(t.card().comments).toHaveLength(2);
    // The next one fails: said in one line too.
    const failed = summary('a1', { status: 'ready-for-review', createdAt: 900, review, verification: { ...verified, state: 'failed', checks: 'failed', reason: 'The checks still fail.', finishedAt: 4000 } });
    t.live.set('a1', failed);
    t.svc.gateEnded('a1', { outcome: 'failed', again: true });
    // A re-verify that found nothing to check says nothing.
    t.svc.gateEnded('a1', { outcome: 'skipped', again: true });
    // Verified again after a person's edit (no main merge): the pin says Gate failed, so the new answer is said.
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: { ...verified, fingerprint: 'f3', finishedAt: 5000 } }));
    t.svc.gateEnded('a1', { outcome: 'verified', again: true });
    await t.svc.idle();
    // And once more, the pin now Verified: nothing.
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: { ...verified, fingerprint: 'f4', finishedAt: 6000 } }));
    t.svc.gateEnded('a1', { outcome: 'verified', again: true });
    await t.svc.idle();
    expect(t.card().comments.map((m) => m.text).slice(1)).toEqual(['Main merged in (9f5b307) · Verified again · checks 4/4', 'Checked again after the work changed · Gate failed: The checks still fail.', 'Checked again after the work changed · Verified · checks 4/4']);
    expect(t.column()).toBe('In review');
  });

  it('the card pins the latest of these lines (latestGateComment)', async () => {
    const { t, review } = await reviewed();
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: { ...verified, finishedAt: 3000, mergedIn } }));
    t.svc.gateEnded('a1', { outcome: 'verified', again: true });
    await t.svc.idle();
    expect(latestGateComment(t.card())?.line).toBe('Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4');
  });
});

describe('BoardFollowService: re-verify lines, round 2 of the review', () => {
  const checksRun = { state: 'done' as const, trigger: 'submit' as const, startedAt: 1, finishedAt: 2, checks: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, status: 'passed' as const })) };
  const verified = { state: 'verified' as const, round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'off' as const, startedAt: 1000, fingerprint: 'f1', finishedAt: 1500 };
  const review = { agentId: 'a1', summary: 'Built it.', checks: [], submittedAt: 1000 };

  async function onCard(v: AgentSummary['verification']) {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: v }));
    return t;
  }
  const end = async (t: Awaited<ReturnType<typeof onCard>>, v: AgentSummary['verification'], outcome: string, opts: { again?: boolean; trigger?: string } = {}) => {
    t.live.set('a1', summary('a1', { status: 'ready-for-review', createdAt: 900, review, checksRun, verification: v }));
    if (opts.trigger) t.triggers.set('a1', opts.trigger);
    t.svc.gateEnded('a1', { outcome, ...(opts.again ? { again: true } : {}) });
    await t.svc.idle();
  };

  it('a conflict round resolved merge-only: no "after 1 round of fixes" on the line', async () => {
    const t = await onCard(verified);
    t.gating.add('a1');
    const again = { ...review, summary: 'Resolved the conflicts.', submittedAt: 2000 };
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again }));
    t.gating.delete('a1');
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, review: again, checksRun, verification: { ...verified, round: 1, finishedAt: 2500, mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: ['docs/a.md'] } } }));
    expect(t.card().comments.at(-1)!.text).toBe('Main merged in (abcdef0), 1 conflict in docs resolved · Verified again · checks 4/4');
  });

  it('merge lines one after another: the new one replaces the last, so the card does not fill up', async () => {
    const t = await onCard(verified);
    const merged = (commit: string, at: number) => ({ ...verified, finishedAt: at, mergedIn: { commit, merges: 1, conflicts: [] } });
    await end(t, merged('1111111aaa', 2000), 'verified', { again: true });
    await end(t, merged('2222222bbb', 3000), 'verified', { again: true });
    await end(t, merged('3333333ccc', 4000), 'verified', { again: true });
    expect(t.card().comments.map((m) => m.text)).toEqual([expect.stringContaining('Built it.'), 'Main merged in (3333333) · Verified again · checks 4/4']);
    // A person's comment in between keeps the earlier line: only consecutive oIDE merge lines collapse.
    const t2 = await onCard(verified);
    await end(t2, merged('1111111aaa', 2000), 'verified', { again: true });
    t2.deps.updateBoardFrom('art-b', (b) => [{ op: 'add_comment', cardId: b.cards[0]!.id, text: 'Looks good' }], { author: 'user' });
    await end(t2, merged('2222222bbb', 3000), 'verified', { again: true });
    expect(t2.card().comments.map((m) => m.text).slice(1)).toEqual(['Main merged in (1111111) · Verified again · checks 4/4', 'Looks good', 'Main merged in (2222222) · Verified again · checks 4/4']);
  });

  it('gate failed work Verified after main moved: a line, so the pin no longer says Gate failed', async () => {
    const failed = { ...verified, state: 'failed' as const, checks: 'failed' as const, reason: 'The checks still fail.' };
    const t = await onCard(failed);
    expect(latestGateComment(t.card())?.line).toBe('Gate failed: The checks still fail.');
    await end(t, { ...verified, finishedAt: 3000 }, 'verified', { trigger: 'main_moved' });
    expect(t.card().comments.at(-1)!.text).toBe('Checked again after main moved · Verified · checks 4/4');
    expect(latestGateComment(t.card())?.line).toBe('Checked again after main moved · Verified · checks 4/4');
    // A retry after main moved that still fails says nothing new: the card already says Gate failed.
    const n = t.card().comments.length;
    await end(t, { ...failed, finishedAt: 4000 }, 'failed', { trigger: 'main_moved' });
    expect(t.card().comments).toHaveLength(n);
  });

  it('held work Verified after "Run their checks again": a line, so the pin no longer says Gate failed', async () => {
    const t = await onCard({ ...verified, state: 'failed' as const, checks: 'failed' as const, reason: 'Held.' });
    await end(t, { ...verified, finishedAt: 3000 }, 'verified', { trigger: 'line_rerun' });
    expect(latestGateComment(t.card())?.line).toBe('Checked again on request · Verified · checks 4/4');
  });

  it('checks-missing work Verified on its own: a line, so the pin no longer says Checks did not run', async () => {
    const missing = { ...verified, state: 'checks-missing' as const, checks: 'skipped' as const, reason: 'The checks list changed: accept it in Review.' };
    const t = await onCard(missing);
    await end(t, { ...verified, finishedAt: 3000 }, 'verified', { again: true });
    expect(t.card().comments.at(-1)!.text).toBe('Checked again after the work changed · Verified · checks 4/4');
    // Verified again after a person's edit, the pin already Verified: nothing.
    const n = t.card().comments.length;
    await end(t, { ...verified, finishedAt: 4000 }, 'verified', { again: true });
    expect(t.card().comments).toHaveLength(n);
  });

  it('a gate that started from a submit or a restart adds no re-verify line', async () => {
    const t = await onCard(verified);
    const n = t.card().comments.length;
    await end(t, { ...verified, finishedAt: 3000 }, 'verified', { trigger: 'submit' });
    await end(t, { ...verified, finishedAt: 4000 }, 'verified', { trigger: 'restart' });
    expect(t.card().comments).toHaveLength(n);
  });
});

describe('BoardFollowService: gate batches (ADR 0050)', () => {
  const rows = (status: 'passed' | 'failed') => [{ id: 'a', name: 'a', status }];
  const run = (over: Partial<NonNullable<AgentSummary['checksRun']>>): NonNullable<AgentSummary['checksRun']> => ({ state: 'done', trigger: 'submit', startedAt: 600, finishedAt: 700, checks: rows('passed'), ...over });
  const batch = (id: string, members = ['a1', 'a2', 'a3']) => ({ id, size: members.length, members, sha: 'abc1234' });
  const texts = (t: ReturnType<typeof setup>) => t.card().comments.map((m) => m.text);

  async function started() {
    const t = setup({ link: ['a1'] });
    await t.svc.start();
    t.gating.add('a1');
    await t.emit(summary('a1', { status: 'running', createdAt: 900 }));
    return t;
  }

  it('one line per batch that passed, however often the summary changes after it; the card does not move', async () => {
    const t = await started();
    const s = (checksRun: AgentSummary['checksRun'], extra: Partial<AgentSummary> = {}) => summary('a1', { status: 'ready-for-review', createdAt: 900, ...(checksRun ? { checksRun } : {}), ...extra });
    await t.emit(s(run({ state: 'running', finishedAt: undefined, together: ['a1', 'a2', 'a3'] })));
    expect(texts(t)).toEqual([]);
    await t.emit(s(run({ batch: batch('b1') })));
    await t.emit(s(run({ batch: batch('b1') }), { updatedAt: 2000 }));
    expect(texts(t)).toEqual(['Checks passed together with 2 others']);
    expect(t.column()).toBe('In progress');
    // After a restart the same run says nothing again; the next batch does.
    const again = new BoardFollowService(t.deps);
    await again.start();
    again.observe(s(run({ batch: batch('b1') })));
    again.observe(s(run({ batch: batch('b2', ['a1', 'a4']) })));
    await again.idle();
    expect(texts(t)).toEqual(['Checks passed together with 2 others', 'Checks passed together with 1 other']);
  });

  it('a failed batch: one line once this member has its answer, with whose failure it was', async () => {
    const t = await started();
    t.live.set('a2', summary('a2', { title: 'Add search' }));
    const failedBatch = { id: 'b1', members: ['a1', 'a2', 'a3'], sha: 'abc1234', culprits: [] as string[] };
    const s = (checksRun: AgentSummary['checksRun']) => summary('a1', { status: 'ready-for-review', createdAt: 900, ...(checksRun ? { checksRun } : {}) });
    // Still looking for the culprit: nothing yet. Failures that look like the machine are no answer.
    await t.emit(s(run({ state: 'queued', finishedAt: undefined, failedBatch })));
    await t.emit(s(run({ failedBatch, checks: rows('failed'), environment: 'timeout' })));
    expect(texts(t)).toEqual([]);
    await t.emit(s(run({ batch: batch('b2', ['a1', 'a3']), failedBatch: { ...failedBatch, culprits: ['a2'] } })));
    // The culprit list growing later is the same batch.
    await t.emit(s(run({ batch: batch('b2', ['a1', 'a3']), failedBatch: { ...failedBatch, culprits: ['a2', 'a9'] } })));
    expect(texts(t)).toEqual(["Checks passed with 1 other, after the batch it was in failed; the failure was Add search's"]);
    // The next batch failed and so did this work alone: nothing until the gate compared with main.
    const b3 = { ...failedBatch, id: 'b3' };
    await t.emit(s(run({ checks: rows('failed'), failedBatch: b3 })));
    expect(texts(t)).toHaveLength(1);
    await t.emit(s(run({ checks: rows('failed'), failedBatch: { ...b3, culprits: ['a1'], failure: 'own' } })));
    expect(texts(t).slice(1)).toEqual(['Checks failed on this work alone, after the batch it was in failed; the failure is its own']);
    // Main's failure is never called this work's.
    await t.emit(s(run({ checks: rows('failed'), failedBatch: { ...failedBatch, id: 'b4', failure: 'main' } })));
    expect(texts(t).slice(2)).toEqual(["Checks failed on this work alone, after the batch it was in failed; main fails them too, so the failure is main's"]);
  });

  it('a run in no batch, and one that ended before oIDE started, add nothing', async () => {
    const t = await started();
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, checksRun: run({}) }));
    await t.emit(summary('a1', { status: 'ready-for-review', createdAt: 900, checksRun: run({ finishedAt: 400, batch: batch('old') }) }));
    expect(texts(t)).toEqual([]);
  });

  it('a re-verify line that replaces the last one takes that round’s batch line with it', () => {
    let b = board();
    const id = b.cards[0]!.id;
    const add = (text: string) => (b = applyBoardOps(b, followOps(b, b.cards[0]!, 're-verified', { line: text }), { author: 'oide', authorName: 'oIDE' }).board);
    for (const text of ['Ready for review.', 'Checks passed together with 1 other', 'Main merged in (1111111) · Verified again', 'Checks passed together with 2 others', 'Main merged in (2222222) · Verified again']) add(text);
    expect(b.cards.find((c) => c.id === id)!.comments.map((m) => m.text)).toEqual(['Ready for review.', 'Checks passed together with 2 others', 'Main merged in (2222222) · Verified again']);
  });
});

describe('mergedInLine and reverifiedLine', () => {
  const v = { state: 'verified' as const, round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'pass' as const, startedAt: 1, finishedAt: 2 };
  it('names the merge, the conflicts and where they were, then the outcome', () => {
    expect(mergedInLine({ verification: v })).toBeUndefined();
    expect(mergedInLine({ verification: { ...v, mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: [] } } })).toBe('Main merged in (abcdef0) · Verified again · checks passed · reviewer pass');
    expect(mergedInLine({ verification: { ...v, mergedIn: { commit: 'abcdef0123', merges: 2, conflicts: ['README.md'] } } })).toBe('Main merged in 2 times (abcdef0), 1 conflict in README.md resolved · Verified again · checks passed · reviewer pass');
    expect(mergedInLine({ verification: { ...v, mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: ['docs/a.md', 'src/b.ts'] } } })).toBe('Main merged in (abcdef0), 2 conflicts resolved · Verified again · checks passed · reviewer pass');
    // The landing recheck ran Test on its related tests only: the card says so.
    const checksRun = {
      state: 'done' as const,
      trigger: 'submit' as const,
      startedAt: 1,
      finishedAt: 2,
      checks: [
        { id: 'typecheck', name: 'Typecheck', status: 'passed' as const },
        { id: 'test', name: 'Test', status: 'passed' as const, related: { files: 14, why: 'merged-in' as const } },
      ],
    };
    expect(mergedInLine({ verification: { ...v, mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: [] } }, checksRun })).toBe('Main merged in (abcdef0) · Verified again · checks 2/2 · Test: 14 related files (main merged in) · reviewer pass');
    // Not Verified: no merge-only line.
    expect(mergedInLine({ verification: { ...v, state: 'failed', reason: 'x', mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: [] } } })).toBeUndefined();
    // Verified again after a change that is not a main merge (a person's edit): nothing to add.
    expect(reverifiedLine({ verification: v })).toBeUndefined();
    expect(reverifiedLine({ verification: { ...v, state: 'needs-person' } })).toBe('Checked again after the work changed · Needs a person: it touches paths that always need one.');
    expect(reverifiedLine({ verification: { ...v, state: 'checking' } })).toBeUndefined();
  });

  it('every gate outcome line is one the card can pin', () => {
    const lines = [
      gateLine({ verification: v })!,
      gateLine({ verification: { ...v, state: 'failed', reason: 'x' } })!,
      gateLine({ verification: { ...v, state: 'needs-person' } })!,
      gateLine({ verification: { ...v, state: 'checks-missing', reason: 'x' } })!,
      mergedInLine({ verification: { ...v, mergedIn: { commit: 'abcdef0123', merges: 1, conflicts: [] } } })!,
      reverifiedLine({ verification: { ...v, state: 'failed', reason: 'x' } })!,
    ];
    for (const line of lines) {
      const card = { comments: [{ id: 'm1', author: 'oide', ts: 1, text: `${line}\n\nmore` }, { id: 'm2', author: 'user', ts: 2, text: 'Verified by hand' }] };
      expect(latestGateComment(card)?.comment.id).toBe('m1');
    }
    // Not oIDE's, or not a gate line: nothing pinned.
    expect(latestGateComment({ comments: [{ id: 'm1', author: 'agent:a1', ts: 1, text: 'Verified · checks 4/4' }, { id: 'm2', author: 'oide', ts: 2, text: 'Merged (pull request #4)' }] })).toBeUndefined();
  });
});

describe('reviewComment and gateProducedBy', () => {
  const producedBy = { oide: '0.42.1', checksList: { hash: 'a1b2c3'.padEnd(64, '0'), source: 'default-branch' as const, accepted: false } };
  it('ends the comment with what produced the verdict, after the quoted summary', () => {
    expect(reviewComment('Done.', 'Gate failed: x', 'oIDE 0.42.1 · no checks list read · no reviewer')).toBe(`Gate failed: x\n\n${q('Done.')}\n\nVerdict by oIDE 0.42.1 · no checks list read · no reviewer.`);
    expect(reviewComment('Done.')).toBe(q('Done.'));
  });
  it('only once the gate ended, and only when it was recorded', () => {
    const v = { round: 0, maxRounds: 3, checks: 'skipped' as const, reviewer: 'off' as const, startedAt: 1, producedBy };
    expect(gateProducedBy({ verification: { ...v, state: 'checks-missing' } })).toBe('oIDE 0.42.1 · checks list a1b2c3 (not accepted, from the default branch) · no reviewer');
    expect(gateProducedBy({ verification: { ...v, state: 'checking' } })).toBeUndefined();
    const { producedBy: _p, ...old } = v;
    expect(gateProducedBy({ verification: { ...old, state: 'verified' } })).toBeUndefined();
  });
});

describe('gateLine', () => {
  const v = { round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'off' as const, startedAt: 1, finishedAt: 2 };
  it('says the outcome in oIDE words; nothing while the gate works', () => {
    expect(gateLine({ verification: { ...v, state: 'checking' } })).toBeUndefined();
    expect(gateLine({ verification: { ...v, state: 'fixing' } })).toBeUndefined();
    expect(gateLine({})).toBeUndefined();
    expect(gateLine({ verification: { ...v, state: 'verified' } })).toBe('Verified · checks passed');
    expect(gateLine({ verification: { ...v, state: 'verified', checks: 'skipped', reviewer: 'pass' } })).toBe('Verified · checks skipped · reviewer pass');
    expect(gateLine({ verification: { ...v, state: 'failed', reason: 'The reviewer ended without a verdict.' } })).toBe('Gate failed: The reviewer ended without a verdict.');
    expect(gateLine({ verification: { ...v, state: 'failed', round: 1, reason: 'x'.repeat(600) } })!.length).toBeLessThan(330);
    expect(gateLine({ verification: { ...v, state: 'needs-person' } })).toBe('Needs a person: it touches paths that always need one.');
    // Declared checks that did not run: never "Verified · checks skipped".
    const missing = gateLine({ verification: { ...v, state: 'checks-missing', checks: 'skipped', reviewer: 'pass', missing: 'not-run', reason: 'The project declares checks, but none ran on this work, so it is not Verified.' } })!;
    expect(missing).toBe('Checks did not run: The project declares checks, but none ran on this work, so it is not Verified.');
    expect(missing).not.toContain('Verified ·');
  });

  it('names the paths that need a person with every gate end, not only a pass', () => {
    const np = { count: 3, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' as const }, { path: 'package.json', pattern: 'package.json "scripts"', source: 'package-json' as const }], submittedAt: 1 };
    expect(gateLine({ needsPerson: np, verification: { ...v, state: 'failed', round: 2, reason: 'The checks still fail after 2 rounds of fixes.' } })).toBe('Gate failed after 2 rounds · needs a person: .oide/checks.json, package.json and 1 more. The checks still fail after 2 rounds of fixes.');
    expect(gateLine({ needsPerson: np, verification: { ...v, state: 'failed' } })).toBe('Gate failed · needs a person: .oide/checks.json, package.json and 1 more. Over to you.');
    expect(gateLine({ needsPerson: np, verification: { ...v, state: 'checks-missing', missing: 'not-accepted', reason: 'Nobody accepted the checks.' } })).toBe('Checks did not run · needs a person: .oide/checks.json, package.json and 1 more. Nobody accepted the checks.');
    expect(gateLine({ needsPerson: np, verification: { ...v, state: 'needs-person' } })).toBe('Needs a person: touches .oide/checks.json, package.json and 1 more');
    const unreadable = { count: 1, sample: [{ path: '', pattern: 'unusual path', source: 'unreadable' as const }], submittedAt: 1 };
    expect(gateLine({ needsPerson: unreadable, verification: { ...v, state: 'failed', reason: 'x.' } })).toBe('Gate failed · needs a person: paths oIDE could not check. X.');
  });
});
