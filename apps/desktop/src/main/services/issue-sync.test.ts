import { describe, expect, it } from 'vitest';
import type { GhIssue, IssueListResult } from '@oide/git';
import {
  applyBoardOps,
  BOARD_LIMITS,
  BOARD_OIDE_AUTHOR,
  defaultBoard,
  ISSUE_CHANGED_COMMENT,
  ISSUE_CHANGED_PLAIN_COMMENT,
  ISSUE_CLOSED_COMMENT,
  ISSUE_SYNC_MIN_MS,
  issueProperty,
  type ArtifactMeta,
  type BoardOp,
  type BoardOpContext,
  type KanbanBoard,
} from '@oide/protocol';
import { issueCardBody, IssueSyncService, type IssueSyncDeps } from './issue-sync.js';

const BOARD = 'b1';
const issue = (n: number, extra: Partial<GhIssue> = {}): GhIssue => ({ number: n, title: `Issue ${n}`, body: `Body of ${n}`, url: `https://github.com/o/r/issues/${n}`, author: 'octo', updatedAt: '2026-11-30T10:00:00Z', ...extra });

function setup(opts: { sources?: KanbanBoard['sources']; trusted?: boolean; projectId?: string | null } = {}) {
  let n = 0;
  const newId = (p: string) => `${p}_${++n}`;
  let board: KanbanBoard = { ...defaultBoard(newId), sources: opts.sources ?? [{ kind: 'github-issues', label: 'oide' }] };
  let t = 1_000_000;
  const kv = new Map<string, unknown>();
  const gh = {
    available: true,
    open: [] as GhIssue[],
    closed: [] as GhIssue[],
    view: undefined as GhIssue | undefined,
    fail: undefined as string | undefined,
    calls: [] as string[],
  };
  const writes: Array<{ ops: BoardOp[]; ctx: BoardOpContext }> = [];
  const tracked: unknown[] = [];
  let online = true;
  const meta = { id: BOARD, kind: 'board', title: 'Backlog', ...(opts.projectId === null ? {} : { projectId: opts.projectId ?? 'p1' }) } as ArtifactMeta;
  const deps: IssueSyncDeps = {
    boards: async () => [meta],
    metaOf: (id) => (id === BOARD ? meta : undefined),
    readBoard: async () => ({ board }),
    updateBoardFrom: async (_id, make, ctx) => {
      const ops = make(board);
      if (!ops.length) return null;
      const out = applyBoardOps(board, ops, { ...ctx, newId, now: () => t });
      board = out.board;
      writes.push({ ops, ctx });
      return { board, results: out.results };
    },
    project: (id) => (id === 'p1' ? { path: '/repo', trusted: opts.trusted ?? true } : undefined),
    gh: {
      available: async () => gh.available,
      issueList: async (_cwd, o): Promise<IssueListResult> => {
        gh.calls.push(`list ${o.state} ${o.label}`);
        if (gh.fail) return { error: gh.fail };
        return { issues: o.state === 'closed' ? gh.closed : gh.open };
      },
      issueView: async (_cwd, url) => {
        gh.calls.push(`view ${url}`);
        return gh.view ? { issue: gh.view } : { error: 'not found' };
      },
    },
    isOnline: () => online,
    intervalMinutes: () => 5,
    kv: {
      get: (key, schema) => {
        const v = kv.get(key);
        if (v === undefined) return undefined;
        const r = schema.safeParse(JSON.parse(JSON.stringify(v)));
        return r.success ? r.data : undefined;
      },
      set: (key, value) => void kv.set(key, JSON.parse(JSON.stringify(value))),
      delete: (key) => kv.delete(key),
      keys: () => [...kv.keys()],
    },
    track: (p) => void tracked.push(p),
    now: () => t,
  };
  const svc = new IssueSyncService(deps);
  return {
    svc,
    gh,
    writes,
    tracked,
    kv,
    board: () => board,
    setBoard: (b: KanbanBoard) => (board = b),
    advance: (ms = ISSUE_SYNC_MIN_MS) => (t += ms),
    offline: () => (online = false),
    col: (name: string) => board.columns.find((c) => c.name === name)!.id,
    issueOf: (cardTitle: string) => {
      const c = board.cards.find((x) => x.title === cardTitle)!;
      return c.props[issueProperty(board)!.id];
    },
  };
}

describe('IssueSyncService: GitHub issues as cards (kanban-boards.md › Sources)', () => {
  it('a new issue becomes one card in Proposed with its Issue link, written by oIDE in one batch', async () => {
    const t = setup();
    t.gh.open = [issue(1), issue(2, { author: undefined, body: '' })];
    const st = await t.svc.sync(BOARD, 'manual');
    const cards = t.board().cards;
    expect(cards.map((c) => c.title)).toEqual(['Issue 1', 'Issue 2']);
    expect(cards.every((c) => c.column === t.col('Proposed') && c.createdBy === BOARD_OIDE_AUTHOR)).toBe(true);
    expect(cards[0]!.body).toBe('Imported from https://github.com/o/r/issues/1 · opened by @octo\n\nBody of 1');
    expect(cards[1]!.body).toBe('Imported from https://github.com/o/r/issues/2');
    expect(issueProperty(t.board())).toMatchObject({ name: 'Issue', type: 'url', showOnCard: true });
    expect(t.issueOf('Issue 1')).toBe('https://github.com/o/r/issues/1');
    expect(t.writes).toHaveLength(1);
    expect(t.writes[0]!.ctx.author).toBe(BOARD_OIDE_AUTHOR);
    expect(st).toMatchObject({ sources: 1, issues: 2, last: { outcome: 'ok', added: 2, open: 2 }, importedCards: cards.map((c) => c.id) });
    expect(t.tracked).toEqual([{ outcome: 'ok', added: '2-5' }]);
  });

  it('never imports into the queue column, even when the queue is the column a source would use', async () => {
    const t = setup();
    // Proposed becomes the queue: the cards go to the first column that is not.
    t.setBoard(applyBoardOps(t.board(), [{ op: 'set_roles', queue: 'Proposed' }], { author: 'user' }).board);
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards[0]!.column).toBe(t.col('Approved'));
    expect(t.board().cards[0]!.column).not.toBe(t.board().roles!.queue);
  });

  it('a source column is used when set', async () => {
    const t = setup();
    t.setBoard(applyBoardOps(t.board(), [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide', column: 'In review' }] }], { author: 'user' }).board);
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards[0]!.column).toBe(t.col('In review'));
  });

  it('a second sync adds nothing twice, and a card the user deleted does not come back', async () => {
    const t = setup();
    t.gh.open = [issue(1), issue(2)];
    await t.svc.sync(BOARD, 'manual');
    t.advance();
    await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards).toHaveLength(2);
    expect(t.writes).toHaveLength(1);
    const gone = t.board().cards[0]!.id;
    t.setBoard(applyBoardOps(t.board(), [{ op: 'delete_card', cardId: gone }], { author: 'user' }).board);
    t.advance();
    const st = await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards.map((c) => c.title)).toEqual(['Issue 2']);
    expect(st.last).toMatchObject({ added: 0 });
  });

  it('an issue that changed gets one oIDE comment per change; the body changes only on Refresh from issue', async () => {
    const t = setup();
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    const id = t.board().cards[0]!.id;
    const body = t.board().cards[0]!.body;
    // updatedAt alone (a comment on the issue, a label) is no change.
    t.gh.open = [issue(1, { updatedAt: '2026-12-01T00:00:00Z' })];
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards[0]!.comments).toHaveLength(0);
    t.gh.open = [issue(1, { body: 'New body' })];
    t.advance();
    let st = await t.svc.sync(BOARD, 'timer');
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    const card = t.board().cards[0]!;
    expect(card.comments.map((m) => [m.author, m.text])).toEqual([[BOARD_OIDE_AUTHOR, ISSUE_CHANGED_COMMENT]]);
    expect(card.body).toBe(body);
    expect(st.changedCards).toEqual([id]);
    expect(st.last).toMatchObject({ changed: 1 });
    // A second change: a second comment.
    t.gh.open = [issue(1, { title: 'Renamed', body: 'New body' })];
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards[0]!.comments).toHaveLength(2);
    expect(t.board().cards[0]!.title).toBe('Issue 1');
    // Refresh from issue: the body is the issue's text now; the card is no longer "changed".
    t.gh.view = issue(1, { title: 'Renamed', body: 'Newest body', state: 'open' });
    st = await t.svc.refreshCard(BOARD, id);
    expect(t.board().cards[0]!.body).toBe(issueCardBody(t.gh.view));
    expect(st.changedCards).toEqual([]);
    expect(t.writes.at(-1)!.ctx.author).toBe(BOARD_OIDE_AUTHOR);
  });

  it('a closed issue gets one comment, "Closed on GitHub", and the card does not move', async () => {
    const t = setup();
    t.gh.open = [issue(1), issue(2)];
    await t.svc.sync(BOARD, 'manual');
    const column = t.board().cards[0]!.column;
    t.gh.open = [issue(2)];
    t.gh.closed = [issue(1), issue(99)];
    t.advance();
    const st = await t.svc.sync(BOARD, 'timer');
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    const card = t.board().cards.find((c) => c.title === 'Issue 1')!;
    expect(card.comments.map((m) => m.text)).toEqual([ISSUE_CLOSED_COMMENT]);
    expect(card.column).toBe(column);
    // An issue never imported (99) adds nothing.
    expect(t.board().cards).toHaveLength(2);
    expect(st.last).toMatchObject({ closed: 1, added: 0 });
  });

  it('at most one sync every 2 minutes per board, Sync now included', async () => {
    const t = setup();
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    t.gh.open = [issue(1), issue(2)];
    t.advance(ISSUE_SYNC_MIN_MS - 1);
    const st = await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards).toHaveLength(1);
    expect(st.nextAt).toBeGreaterThan(0);
    t.advance(1);
    await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards).toHaveLength(2);
  });

  it('backs off after gh errors (the timer), and says what failed', async () => {
    const t = setup();
    t.gh.fail = 'HTTP 502';
    let st = await t.svc.sync(BOARD, 'timer');
    expect(st.last).toMatchObject({ outcome: 'error', error: 'HTTP 502' });
    expect(t.tracked).toEqual([{ outcome: 'error', added: '0' }]);
    t.gh.fail = undefined;
    t.gh.open = [issue(1)];
    // Base: the fetch interval (5 min). After 2 minutes the timer still waits.
    t.advance(ISSUE_SYNC_MIN_MS);
    await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards).toHaveLength(0);
    // Sync now is a person's click: not held by the back-off.
    st = await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards).toHaveLength(1);
    expect(st.last?.outcome).toBe('ok');
    // The back-off doubles with each failure.
    expect(t.svc.backoffMs(1)).toBe(5 * 60_000);
    expect(t.svc.backoffMs(2)).toBe(10 * 60_000);
    expect(t.svc.backoffMs(50)).toBe(2 * 60 * 60_000);
    // The board's next allowed sync is only the 2-minute limit, never the back-off (Sync now stays usable).
    t.gh.fail = 'HTTP 502';
    t.advance();
    st = await t.svc.sync(BOARD, 'manual');
    expect(st.last?.outcome).toBe('error');
    expect((st.nextAt ?? 0) - (st.last?.at ?? 0)).toBeLessThanOrEqual(ISSUE_SYNC_MIN_MS);
  });

  it('a project without a git remote is not an error and does not back off', async () => {
    const t = setup();
    t.gh.fail = 'no git remotes found';
    const st = await t.svc.sync(BOARD, 'manual');
    expect(st.reason).toBe('no-remote');
    expect(st.last?.outcome).toBe('unavailable');
  });

  it('without gh, offline, in an untrusted project or a board outside a project: no sync, and the board says why', async () => {
    const cases: Array<[ReturnType<typeof setup>, string]> = [];
    const noGh = setup();
    noGh.gh.available = false;
    cases.push([noGh, 'gh-missing']);
    const off = setup();
    off.offline();
    cases.push([off, 'offline']);
    cases.push([setup({ trusted: false }), 'untrusted']);
    cases.push([setup({ projectId: null }), 'no-project']);
    cases.push([setup({ sources: [] }), 'no-source']);
    for (const [t, reason] of cases) {
      t.gh.open = [issue(1)];
      const st = await t.svc.sync(BOARD, 'manual');
      expect(st.reason).toBe(reason);
      expect(t.gh.calls.filter((c) => c.startsWith('list'))).toEqual([]);
      expect(t.board().cards).toHaveLength(0);
      expect((await t.svc.status(BOARD)).reason).toBe(reason);
    }
    // A click that cannot run is counted as unavailable; a board without a source sends nothing.
    expect(noGh.tracked).toEqual([{ outcome: 'unavailable', added: '0' }]);
    expect(cases[4]![0].tracked).toEqual([]);
  });

  it('keeps every batch within the board limits: more issues than one batch holds arrive over two syncs', async () => {
    const t = setup();
    t.gh.open = Array.from({ length: 150 }, (_, i) => issue(i + 1));
    t.setBoard({ ...t.board(), sources: [{ kind: 'github-issues', label: 'oide' }, { kind: 'github-issues', label: 'more' }] });
    // Two labels, the same issues: deduplicated, and 150 cards + 1 property fit in one batch of 200.
    await t.svc.sync(BOARD, 'manual');
    expect(t.board().cards).toHaveLength(150);
    t.gh.open = Array.from({ length: 400 }, (_, i) => issue(i + 1));
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    expect(t.writes.at(-1)!.ops.length).toBeLessThanOrEqual(BOARD_LIMITS.ops);
    expect(t.board().cards).toHaveLength(350);
    t.advance();
    await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards).toHaveLength(400);
    expect(new Set(t.board().cards.map((c) => c.title)).size).toBe(400);
  });

  it('a long issue body is cut to the board limit', async () => {
    const t = setup();
    t.gh.open = [issue(1, { body: 'x'.repeat(BOARD_LIMITS.body + 10) })];
    await t.svc.sync(BOARD, 'manual');
    const body = t.board().cards[0]!.body;
    expect(body.length).toBeLessThanOrEqual(BOARD_LIMITS.body);
    expect(body.endsWith('[…the issue is longer on GitHub]')).toBe(true);
  });

  it('only the card oIDE made for an issue closes it or refreshes from it: an agent moving the link chooses nothing', async () => {
    const t = setup();
    t.gh.open = [issue(1), issue(2)];
    await t.svc.sync(BOARD, 'manual');
    const [one, two] = t.board().cards;
    expect(t.svc.importedIssue(BOARD, t.board(), one!)).toBe('https://github.com/o/r/issues/1');
    // An agent points card 2 at issue 1, and adds a card of its own linked to issue 1.
    const prop = issueProperty(t.board())!.id;
    t.setBoard(
      applyBoardOps(t.board(), [{ op: 'update_card', cardId: two!.id, props: { [prop]: 'https://github.com/o/r/issues/1' } }, { op: 'add_card', title: 'Mine', props: { [prop]: 'https://github.com/o/r/issues/1' } }], { author: 'agent:a1' }).board,
    );
    const mine = t.board().cards.find((c) => c.title === 'Mine')!;
    expect(t.svc.importedIssue(BOARD, t.board(), t.board().cards.find((c) => c.id === two!.id)!)).toBeUndefined();
    expect(t.svc.importedIssue(BOARD, t.board(), mine)).toBeUndefined();
    await expect(t.svc.refreshCard(BOARD, mine.id)).rejects.toThrow(/did not import/);
    // A card linked by hand to a labelled issue is matched (nothing is added twice) but not bound.
    t.gh.open = [issue(1), issue(2), issue(3)];
    t.setBoard(applyBoardOps(t.board(), [{ op: 'add_card', title: 'By hand', props: { [prop]: 'https://github.com/o/r/issues/3' } }], { author: 'user' }).board);
    t.advance();
    const st = await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards.filter((c) => c.title === 'Issue 3')).toHaveLength(0);
    expect(st.importedCards).toEqual([one!.id]);
  });

  it('refuses a board property named Issue that is not a link', async () => {
    const t = setup();
    t.setBoard(applyBoardOps(t.board(), [{ op: 'add_property', name: 'Issue', type: 'number' }], { author: 'user' }).board);
    t.gh.open = [issue(1)];
    const st = await t.svc.sync(BOARD, 'manual');
    expect(st.last).toMatchObject({ outcome: 'error', error: expect.stringMatching(/not a link/) });
    expect(t.board().cards).toHaveLength(0);
  });

  it('forgets a board that is gone', async () => {
    const t = setup();
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    expect(t.kv.size).toBe(1);
    t.svc.forget(BOARD);
    expect(t.kv.size).toBe(0);
  });

  it('Sources can say why a board would not sync before its first source is added', async () => {
    const t = setup({ sources: [], trusted: false });
    expect((await t.svc.status(BOARD)).reason).toBe('untrusted');
    const noGh = setup({ sources: [] });
    noGh.gh.available = false;
    expect((await noGh.svc.status(BOARD)).reason).toBe('gh-missing');
    expect((await setup({ sources: [] }).svc.status(BOARD)).reason).toBe('no-source');
  });

  it('a card linked another way hears of a change without being pointed at a Refresh it does not have', async () => {
    const t = setup();
    t.gh.open = [issue(1)];
    await t.svc.sync(BOARD, 'manual');
    // Another computer: oIDE did not make the card here, so it has no binding.
    const url = 'https://github.com/o/r/issues/1';
    const key = [...t.kv.keys()][0]!;
    const st = t.kv.get(key) as { issues: Record<string, { hash: string; cardId?: string }> };
    delete st.issues[url]!.cardId;
    t.kv.set(key, st);
    t.gh.open = [issue(1, { body: 'Changed' })];
    t.advance();
    const out = await t.svc.sync(BOARD, 'timer');
    expect(t.board().cards[0]!.comments.map((m) => m.text)).toEqual([ISSUE_CHANGED_PLAIN_COMMENT]);
    expect(out.changedCards).toEqual([]);
  });

  it('writes nothing for a board deleted while it synced', async () => {
    const t = setup();
    t.gh.open = [issue(1)];
    const deps = (t.svc as unknown as { d: IssueSyncDeps }).d;
    const metaOf = deps.metaOf;
    const list = deps.gh.issueList;
    deps.gh.issueList = async (cwd, o) => {
      const r = await list(cwd, o);
      // The board is deleted between the read and the write.
      t.svc.forget(BOARD);
      deps.metaOf = () => undefined;
      return r;
    };
    await t.svc.sync(BOARD, 'manual');
    expect(t.kv.size).toBe(0);
    deps.metaOf = metaOf;
  });
});
