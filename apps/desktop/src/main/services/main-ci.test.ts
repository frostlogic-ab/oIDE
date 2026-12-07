import { describe, expect, it } from 'vitest';
import type { GhWorkflowRun, RunJob } from '@oide/git';
import { applyBoardOps, BOARD_OIDE_AUTHOR, defaultBoard, resolveRoles, type ArtifactMeta, type BoardOp, type BoardOpContext, type KanbanBoard } from '@oide/protocol';
import { commitLine, failedOnlyWithoutRunner, latestPerWorkflow, MAIN_CI_MAX_JOB_LOOKS, mainCiCardBody, MAIN_CI_MAX_COMMITS, MAIN_CI_STALE_MS, MainCiWatcher, pickBoard, type MainCiCommit, type MainCiDeps, type MainCiFailure } from './main-ci.js';

const sha = (n: number) => String(n).padStart(40, '0');
let runSeq = 0;
const run = (over: Partial<GhWorkflowRun> & { n?: number } = {}): GhWorkflowRun => {
  const id = over.id ?? ++runSeq;
  return { id, workflow: 'CI', status: 'completed', conclusion: 'success', url: `https://github.com/o/r/actions/runs/${id}`, headSha: sha(over.n ?? id), event: 'push', createdAt: `2026-12-01T10:${String(id % 60).padStart(2, '0')}:00Z`, ...over };
};

function setup(opts: { trusted?: boolean; boards?: number; autopilotOn?: string; hold?: boolean; fixer?: MainCiDeps['fixer'] } = {}) {
  let n = 0;
  const newId = (p: string) => `${p}_${++n}`;
  const boards = new Map<string, KanbanBoard>();
  const metas: ArtifactMeta[] = [];
  for (let i = 0; i < (opts.boards ?? 1); i++) {
    const id = `b${i + 1}`;
    boards.set(id, defaultBoard(newId));
    metas.push({ id, kind: 'board', title: `Board ${i + 1}`, projectId: 'p1', createdAt: i, updatedAt: i } as ArtifactMeta);
  }
  let t = 1_000_000;
  const kv = new Map<string, unknown>();
  const gh = { available: true, runs: [] as GhWorkflowRun[], fail: undefined as string | undefined, jobs: [{ name: 'test', url: 'https://github.com/o/r/actions/runs/1/job/2' }], calls: [] as string[] };
  /** Every job of a run, by run id (`runJobs`); a run not listed: one job that ran and failed. */
  const runJobs = new Map<number, RunJob[] | undefined>();
  const writes: Array<{ board: string; ops: BoardOp[]; ctx: BoardOpContext }> = [];
  const tracked: string[] = [];
  const changed: string[] = [];
  let commits: MainCiCommit[] | undefined = [
    { sha: sha(901), subject: 'feat: rename the parser (#41)' },
    { sha: sha(902), subject: 'Merge pull request #40 from o/caller' },
    { sha: sha(903), subject: 'Merge oide/x (Fix the thing)' },
  ];
  const commitCalls: string[] = [];
  let online = true;
  let interval = 10;
  const deps: MainCiDeps = {
    projects: () => [{ id: 'p1', path: '/repo', trusted: opts.trusted ?? true }],
    hasRemote: async () => true,
    defaultBranch: async () => 'main',
    gh: {
      available: async () => gh.available,
      runList: async (_cwd, branch) => {
        gh.calls.push(`list ${branch}`);
        if (gh.fail) return { error: gh.fail };
        return { runs: gh.runs };
      },
      runFailedJobs: async (_cwd, id) => {
        gh.calls.push(`jobs ${id}`);
        return { jobs: gh.jobs };
      },
      runJobs: async (_cwd, id) => {
        gh.calls.push(`all jobs ${id}`);
        return { jobs: runJobs.has(id) ? runJobs.get(id) : [{ name: 'test', conclusion: 'failure', steps: 4 }] };
      },
    },
    commits: async (_cwd, from, to) => {
      commitCalls.push(`${from.slice(-3)}..${to.slice(-3)}`);
      return commits;
    },
    boards: async () => metas,
    readBoard: async (id) => ({ board: boards.get(id)! }),
    updateBoardFrom: async (id, make, ctx) => {
      const b = boards.get(id)!;
      const ops = make(b);
      if (!ops.length) return null;
      const out = applyBoardOps(b, ops, { ...ctx, newId, now: () => t });
      boards.set(id, out.board);
      writes.push({ board: id, ops, ctx });
      return { board: out.board, results: out.results };
    },
    autopilotOn: (id) => id === opts.autopilotOn,
    holdOn: () => opts.hold ?? true,
    ...(opts.fixer ? { fixer: opts.fixer } : {}),
    isOnline: () => online,
    intervalMinutes: () => interval,
    kv: {
      get: (key, schema) => {
        const v = kv.get(key);
        if (v === undefined) return undefined;
        const r = schema.safeParse(JSON.parse(JSON.stringify(v)));
        return r.success ? r.data : undefined;
      },
      set: (key, value) => void kv.set(key, JSON.parse(JSON.stringify(value))),
    },
    track: (o) => void tracked.push(o),
    changed: (id) => void changed.push(id),
    now: () => t,
  };
  const w = new MainCiWatcher(deps);
  return {
    w,
    gh,
    runJobs,
    writes,
    tracked,
    changed,
    commitCalls,
    board: (id = 'b1') => boards.get(id)!,
    setBoard: (id: string, b: KanbanBoard) => boards.set(id, b),
    setCommits: (c: MainCiCommit[] | undefined) => (commits = c),
    setOnline: (v: boolean) => (online = v),
    setInterval: (m: number) => (interval = m),
    advance: (ms: number) => (t += ms),
  };
}

describe('latestPerWorkflow', () => {
  it('takes each workflow’s latest finished decisive run, skipping pull requests, running, cancelled and skipped runs', () => {
    const runs = [
      run({ id: 10, conclusion: '', status: 'in_progress' }),
      run({ id: 9, conclusion: 'cancelled' }),
      run({ id: 8, conclusion: 'failure', event: 'pull_request' }),
      run({ id: 7, conclusion: 'failure' }),
      run({ id: 6, conclusion: 'success', n: 600 }),
      run({ id: 5, workflow: 'Docs', conclusion: 'skipped' }),
      run({ id: 4, workflow: 'Docs', conclusion: 'success' }),
    ];
    const m = latestPerWorkflow(runs);
    expect(m.get('CI')).toMatchObject({ state: 'red', run: { id: 7 }, greenSha: sha(600) });
    expect(m.get('Docs')).toMatchObject({ state: 'green', run: { id: 4 } });
    // A run passed over (it failed only on jobs no runner took): the run before decides.
    expect(latestPerWorkflow(runs, new Set([7])).get('CI')).toMatchObject({ state: 'green', run: { id: 6 }, greenSha: sha(600) });
  });
});

describe('failedOnlyWithoutRunner', () => {
  const job = (conclusion: string, steps: number): RunJob => ({ name: 'j', conclusion, steps });
  it('is true only when every job that did not pass has no steps (no runner took it)', () => {
    expect(failedOnlyWithoutRunner([job('success', 5), job('cancelled', 0)])).toBe(true);
    expect(failedOnlyWithoutRunner([job('failure', 0), job('skipped', 0), job('cancelled', 0)])).toBe(true);
    // A job that ran and failed, or timed out: the code.
    expect(failedOnlyWithoutRunner([job('failure', 3), job('cancelled', 0)])).toBe(false);
    expect(failedOnlyWithoutRunner([job('timed_out', 2)])).toBe(false);
    // Nothing failed, no jobs, or jobs gh could not read: not passed over.
    expect(failedOnlyWithoutRunner([job('success', 5)])).toBe(false);
    expect(failedOnlyWithoutRunner([])).toBe(false);
    expect(failedOnlyWithoutRunner(undefined)).toBe(false);
  });
});

describe('commitLine', () => {
  it('names the pull request of a squash merge or a GitHub merge commit, else the short sha', () => {
    expect(commitLine({ sha: sha(1), subject: 'feat: rename (#41)' })).toBe('#41 feat: rename');
    expect(commitLine({ sha: sha(1), subject: 'Merge pull request #40 from o/caller' })).toBe('#40');
    expect(commitLine({ sha: 'abcdef1234', subject: 'Merge oide/x (Fix\nit)' })).toBe('`abcdef1` Merge oide/x (Fix it)');
  });
});

describe('pickBoard', () => {
  const m = (id: string, createdAt: number, projectId = 'p1') => ({ id, kind: 'board', projectId, createdAt }) as ArtifactMeta;
  it('prefers the project board with Autopilot on, else its first board', () => {
    const metas = [m('x', 5), m('y', 1), m('z', 0, 'p2')];
    expect(pickBoard(metas, 'p1', () => false)?.id).toBe('y');
    expect(pickBoard(metas, 'p1', (id) => id === 'x')?.id).toBe('x');
    expect(pickBoard(metas, 'p3', () => true)).toBeUndefined();
  });
});

describe('MainCiWatcher (main stays green)', () => {
  it('a failing run on main adds exactly one card (author oide, never the queue) with the run, the failing jobs and the merges since green', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 2, conclusion: 'success', n: 100 })];
    await s.w.poll('p1');
    expect(s.writes).toHaveLength(0);
    expect(s.tracked).toEqual([]);
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, conclusion: 'success', n: 100 })];
    const st = await s.w.poll('p1');
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]!.ctx.author).toBe(BOARD_OIDE_AUTHOR);
    const b = s.board();
    expect(b.cards).toHaveLength(1);
    const card = b.cards[0]!;
    expect(card.title).toBe('main is failing: CI');
    expect(card.column).not.toBe(resolveRoles(b).queue);
    expect(b.columns.find((c) => c.id === card.column)?.name).toBe('Proposed');
    expect(card.body).toContain('https://github.com/o/r/actions/runs/3');
    expect(card.body).toContain('- [test](https://github.com/o/r/actions/runs/1/job/2)');
    expect(card.body).toContain('- #41 feat: rename the parser');
    expect(card.body).toContain('- #40');
    expect(card.body).toContain('Merge oide/x (Fix the thing)');
    expect(card.body).toContain('## Acceptance criteria');
    expect(s.commitCalls).toEqual(['100..200']);
    expect(s.tracked).toEqual(['red']);
    expect(st).toMatchObject({ state: 'red', branch: 'main', holding: true, workflows: [{ name: 'CI', state: 'red', card: { boardId: 'b1', cardId: card.id } }] });
    expect(s.changed).toEqual(['p1', 'p1']);

    // Still red, a newer failing run, the card still open: no second card, no second event.
    s.gh.runs = [run({ id: 4, conclusion: 'failure', n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    expect(s.tracked).toEqual(['red']);
  });

  it('green again: one oIDE comment on the card; red after that is a new card', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await s.w.poll('p1');
    const cardId = s.board().cards[0]!.id;
    s.gh.runs = [run({ id: 5, n: 400 }), ...s.gh.runs];
    const st = await s.w.poll('p1');
    expect(st).toMatchObject({ state: 'green', holding: false });
    expect(s.board().cards[0]!.comments.map((c) => [c.author, c.text])).toEqual([[BOARD_OIDE_AUTHOR, 'main is green again.']]);
    expect(s.tracked).toEqual(['red', 'green']);
    await s.w.poll('p1');
    expect(s.board().cards[0]!.comments).toHaveLength(1);
    // The fixed card is closed; main breaks again later: a new card, since the last green commit.
    s.setBoard('b1', applyBoardOps(s.board(), [{ op: 'move_card', cardId, column: 'Shipped' }], { author: 'user' }).board);
    s.gh.runs = [run({ id: 6, conclusion: 'failure', n: 500 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(2);
    expect(s.commitCalls.at(-1)).toBe('400..500');
  });

  it('a card closed while main is still red: no new card for the same run; a newer failing run gets one', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await s.w.poll('p1');
    const cardId = s.board().cards[0]!.id;
    // A newer failing run while the card is open: followed, no card.
    s.gh.runs = [run({ id: 4, conclusion: 'failure', n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    s.setBoard('b1', applyBoardOps(s.board(), [{ op: 'delete_card', cardId }], { author: 'user' }).board);
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(0);
    s.gh.runs = [run({ id: 7, conclusion: 'failure', n: 600 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    expect(s.tracked).toEqual(['red']);
  });

  it('an open card with the same title (made on another computer) is kept, not doubled', async () => {
    const s = setup();
    s.setBoard('b1', applyBoardOps(s.board(), [{ op: 'add_card', title: 'main is failing: CI', column: 'In progress' }], { author: 'user' }).board);
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    const st = await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    expect(st.workflows[0]!.card?.cardId).toBe(s.board().cards[0]!.id);
  });

  it('goes on the board with Autopilot on; says when it has not seen a green run', async () => {
    const s = setup({ boards: 2, autopilotOn: 'b2' });
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    expect(s.board('b1').cards).toHaveLength(0);
    expect(s.board('b2').cards[0]!.body).toContain('oIDE has not seen a green run of CI');
    expect(s.commitCalls).toEqual([]);
  });

  it('lists at most MAIN_CI_MAX_COMMITS commits and says when git cannot tell', async () => {
    const s = setup();
    s.setCommits(Array.from({ length: MAIN_CI_MAX_COMMITS + 1 }, (_, i) => ({ sha: sha(1000 + i), subject: `c${i}` })));
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await s.w.poll('p1');
    const body = s.board().cards[0]!.body!;
    expect(body.match(/^- `/gm)).toHaveLength(MAIN_CI_MAX_COMMITS);
    expect(body).toContain('… and more');
    const t = setup();
    t.setCommits(undefined);
    t.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await t.w.poll('p1');
    expect(t.board().cards[0]!.body).toContain('oIDE could not read them from git');
  });

  it('untrusted, offline or without gh: no gh call, no card, and the status says why', async () => {
    const u = setup({ trusted: false });
    u.gh.runs = [run({ conclusion: 'failure' })];
    expect(await u.w.poll('p1')).toMatchObject({ reason: 'untrusted' });
    expect(u.gh.calls).toEqual([]);
    const o = setup();
    o.setOnline(false);
    o.gh.runs = [run({ conclusion: 'failure' })];
    expect(await o.w.poll('p1')).toMatchObject({ reason: 'offline' });
    expect(await o.w.status('p1')).toMatchObject({ reason: 'offline', state: 'unknown' });
    expect(o.gh.calls).toEqual([]);
    const g = setup();
    g.gh.available = false;
    g.gh.runs = [run({ conclusion: 'failure' })];
    expect(await g.w.poll('p1')).toMatchObject({ reason: 'gh-missing' });
    expect(g.gh.calls).toEqual([]);
    for (const x of [u, o, g]) expect(x.writes).toEqual([]);
  });

  it('backs off after a gh error, and pollAll never throws', async () => {
    const s = setup();
    s.gh.fail = 'HTTP 502';
    expect(await s.w.poll('p1')).toMatchObject({ error: 'HTTP 502', state: 'unknown' });
    expect(s.gh.calls).toEqual(['list main']);
    await s.w.pollAll();
    expect(s.gh.calls).toEqual(['list main']);
    s.advance(s.w.backoffMs(1) + 1);
    s.gh.fail = undefined;
    s.gh.runs = [run({ n: 100 })];
    const st = await s.w.poll('p1');
    expect(st.error).toBeUndefined();
    expect(st.state).toBe('green');
    expect(s.w.backoffMs(20)).toBe(2 * 60 * 60_000);
  });

  it('holds the auto-merge only while red, only into the watched branch, and only with the hold on', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    expect(s.w.holding('p1', 'main')).toBe(true);
    expect(s.w.holding('p1', 'release')).toBe(false);
    expect(s.w.holding('p2', 'main')).toBe(false);
    const off = setup({ hold: false });
    off.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await off.w.poll('p1');
    expect(off.w.isRed('p1')).toBe(true);
    expect(off.w.holding('p1', 'main')).toBe(false);
  });

  it('no board for the project: nothing written; the next newer failing run tries again', async () => {
    const s = setup({ boards: 0 });
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    expect(s.writes).toEqual([]);
    expect(s.tracked).toEqual(['red']);
    expect(await s.w.status('p1')).toMatchObject({ state: 'red', holding: true });
  });

  it('a red workflow that leaves the run window (renamed, deleted, rarely run) is forgotten: no hold, not failing', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, workflow: 'Release', conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    expect(s.w.holding('p1', 'main')).toBe(true);
    // Later looks only see CI (Release ran long ago, or its `name:` changed).
    s.gh.runs = Array.from({ length: 30 }, (_, i) => run({ id: 100 + i, n: 1000 + i }));
    const st = await s.w.poll('p1');
    expect(st).toMatchObject({ state: 'green', holding: false, workflows: [{ name: 'CI', state: 'green' }] });
    expect(s.w.isRed('p1')).toBe(false);
    expect(s.w.holding('p1', 'main')).toBe(false);
  });

  it('with the background fetch off: says so, looks at nothing, and an old red never holds', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    expect(s.w.holding('p1', 'main')).toBe(true);
    s.setInterval(0);
    s.gh.calls.length = 0;
    expect(await s.w.poll('p1')).toMatchObject({ reason: 'fetch-off', holding: false });
    expect(await s.w.status('p1')).toMatchObject({ reason: 'fetch-off' });
    expect(s.gh.calls).toEqual([]);
    expect(s.w.holding('p1', 'main')).toBe(false);
  });

  it('a look older than a day never holds (fail open on stale memory, not on a current red)', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 })];
    await s.w.poll('p1');
    s.advance(MAIN_CI_STALE_MS - 1);
    expect(s.w.holding('p1', 'main')).toBe(true);
    s.advance(2);
    expect(s.w.holding('p1', 'main')).toBe(false);
  });

  it('a run that failed only on jobs no runner took: no card, no hold, and the run before decides; its re-run failing on the code adds the card', async () => {
    const s = setup();
    s.runJobs.set(3, [
      { name: 'Unit tests (ubuntu-latest)', conclusion: 'success', steps: 9 },
      { name: 'Unit tests (macos-latest)', conclusion: 'cancelled', steps: 0 },
    ]);
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    const st = await s.w.poll('p1');
    expect(s.writes).toEqual([]);
    expect(s.tracked).toEqual([]);
    expect(st).toMatchObject({ state: 'green', holding: false, workflows: [{ name: 'CI', state: 'green' }] });
    expect(s.w.holding('p1', 'main')).toBe(false);
    // Already green and the same run passed over: asked again (a re-run keeps the run id), still nothing.
    await s.w.poll('p1');
    expect(s.gh.calls.filter((c) => c.startsWith('all jobs '))).toEqual(['all jobs 3', 'all jobs 3']);
    expect(s.writes).toEqual([]);
    // The re-run took a runner and failed on the code: red, one card, held.
    s.runJobs.set(3, [{ name: 'Unit tests (macos-latest)', conclusion: 'failure', steps: 7 }]);
    await s.w.poll('p1');
    expect(s.board().cards.map((c) => c.title)).toEqual(['main is failing: CI']);
    expect(s.w.holding('p1', 'main')).toBe(true);
    expect(s.tracked).toEqual(['red']);
    // The same red run on the next look: not asked again.
    s.gh.calls.length = 0;
    await s.w.poll('p1');
    expect(s.gh.calls.filter((c) => c.startsWith('all jobs '))).toEqual([]);
  });

  it('while main is red, a newer run without a runner keeps it red on the run before (the card stays, the fixer still hears it)', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    s.runJobs.set(4, [{ name: 'Unit tests (macos-latest)', conclusion: 'cancelled', steps: 0 }]);
    s.gh.runs = [run({ id: 4, conclusion: 'failure', n: 300 }), ...s.gh.runs];
    const st = await s.w.poll('p1');
    expect(st).toMatchObject({ state: 'red', holding: true });
    expect(s.board().cards).toHaveLength(1);
    expect(s.board().cards[0]!.comments).toEqual([]);
    // A startup failure (the workflow file itself) is the code's: its jobs are never asked.
    const t = setup();
    t.gh.runs = [run({ id: 9, conclusion: 'startup_failure', n: 900 })];
    await t.w.poll('p1');
    expect(t.gh.calls.filter((c) => c.startsWith('all jobs '))).toEqual([]);
    expect(t.board().cards).toHaveLength(1);
  });

  it('reads the jobs of at most MAIN_CI_MAX_JOB_LOOKS runs a look', async () => {
    const s = setup();
    const runs: GhWorkflowRun[] = [];
    for (let i = 1; i <= MAIN_CI_MAX_JOB_LOOKS + 5; i++) {
      s.runJobs.set(100 + i, [{ name: 'macos', conclusion: 'cancelled', steps: 0 }]);
      runs.push(run({ id: 100 + i, conclusion: 'failure', createdAt: `2026-12-01T09:${String(i).padStart(2, '0')}:00Z` }));
    }
    s.gh.runs = runs;
    await s.w.poll('p1');
    expect(s.gh.calls.filter((c) => c.startsWith('all jobs '))).toHaveLength(MAIN_CI_MAX_JOB_LOOKS);
    // The runs it could not ask about count as red, as before.
    expect(s.w.isRed('p1')).toBe(true);
  });

  it('one card per failure: two workflows broken together share one card; green again once both pass', async () => {
    const s = setup();
    s.gh.runs = [
      run({ id: 11, workflow: 'Docs', conclusion: 'failure', n: 200 }),
      run({ id: 10, conclusion: 'failure', n: 200 }),
      run({ id: 2, n: 100 }),
      run({ id: 1, workflow: 'Docs', n: 100 }),
    ];
    const st = await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    const card = s.board().cards[0]!;
    expect(card.title).toBe('main is failing: Docs');
    expect(card.comments.map((c) => c.text)).toEqual(['CI is failing too: https://github.com/o/r/actions/runs/10']);
    expect(st.workflows.map((w) => w.card?.cardId)).toEqual([card.id, card.id]);
    expect(s.tracked).toEqual(['red', 'red']);
    // CI passes, Docs still fails: no "green again" yet.
    s.gh.runs = [run({ id: 12, n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards[0]!.comments).toHaveLength(1);
    // Docs passes too: once.
    s.gh.runs = [run({ id: 13, workflow: 'Docs', n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards[0]!.comments.map((c) => c.text).at(-1)).toBe('main is green again.');
    expect(s.board().cards).toHaveLength(1);
  });

  it('a second workflow failing later while the card is open joins it', async () => {
    const s = setup();
    s.gh.runs = [run({ id: 10, conclusion: 'failure', n: 200 }), run({ id: 1, workflow: 'Docs', n: 100 })];
    await s.w.poll('p1');
    s.gh.runs = [run({ id: 11, workflow: 'Docs', conclusion: 'failure', n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(s.board().cards).toHaveLength(1);
    expect(s.board().cards[0]!.comments.map((c) => c.text)).toEqual(['Docs is failing too: https://github.com/o/r/actions/runs/11']);
  });
});

describe('MainCiWatcher and the fixer (Fix main on its own, red CI on main)', () => {
  /** A fixer that takes failures while `take` is set (as MainFixService does with the setting on), and records what it heard. */
  function withFixer() {
    const heard: { failing: MainCiFailure[]; looked: string[][] } = { failing: [], looked: [] };
    const state = { take: undefined as { boardId: string; cardId: string } | undefined };
    const fixer: NonNullable<MainCiDeps['fixer']> = {
      failing: async (_p, _cwd, f) => {
        heard.failing.push(f);
        return state.take;
      },
      looked: async (_p, _cwd, red) => void heard.looked.push(red.map((r) => r.workflow)),
    };
    return { s: setup({ fixer }), heard, state };
  }

  it('a workflow turning red goes to the fixer first, with the run, its failing jobs and the merges since green; no card of its own', async () => {
    const { s, heard, state } = withFixer();
    // The fixer's card, in the queue (MainFixService adds it there).
    const added = applyBoardOps(s.board(), [{ op: 'add_card', title: 'Fix main: CI fails on 0000200', column: resolveRoles(s.board()).queue! }], { author: BOARD_OIDE_AUTHOR, newId: () => 'c_fix' });
    s.setBoard('b1', added.board);
    state.take = { boardId: 'b1', cardId: 'c_fix' };
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    const st = await s.w.poll('p1');
    expect(heard.failing).toHaveLength(1);
    expect(heard.failing[0]).toMatchObject({ branch: 'main', workflow: 'CI', run: { id: 3 }, jobs: [{ name: 'test' }], greenSha: sha(100), more: false });
    expect(heard.failing[0]!.commits).toHaveLength(3);
    expect(s.board().cards.map((c) => c.id)).toEqual(['c_fix']);
    expect(st.workflows).toEqual([expect.objectContaining({ name: 'CI', state: 'red', card: { boardId: 'b1', cardId: 'c_fix' } })]);
    expect(heard.looked).toEqual([['CI']]);
    // Still red on a newer run: the fixer's card follows it; nothing asked again.
    s.gh.runs = [run({ id: 4, conclusion: 'failure', n: 300 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(heard.failing).toHaveLength(1);
    expect(heard.looked.at(-1)).toEqual(['CI']);
    // Green again: "main is green again" on the fixer's card, and the fixer hears it (no red workflow).
    s.gh.runs = [run({ id: 5, n: 400 }), ...s.gh.runs];
    await s.w.poll('p1');
    expect(heard.looked.at(-1)).toEqual([]);
    expect(s.board().cards[0]!.comments.map((c) => c.text)).toEqual(['main is green again.']);
  });

  it('the fixer declines (setting off, no Autopilot board, a startup failure): the card in Proposed, as before, gh asked once', async () => {
    const { s, heard } = withFixer();
    s.gh.runs = [run({ id: 3, conclusion: 'failure', n: 200 }), run({ id: 2, n: 100 })];
    await s.w.poll('p1');
    expect(heard.failing).toHaveLength(1);
    const card = s.board().cards[0]!;
    expect(card.title).toBe('main is failing: CI');
    expect(s.board().columns.find((c) => c.id === card.column)?.name).toBe('Proposed');
    expect(card.body).toContain('- [test](https://github.com/o/r/actions/runs/1/job/2)');
    expect(s.gh.calls.filter((c) => c.startsWith('jobs '))).toEqual(['jobs 3']);
    expect(s.commitCalls).toEqual(['100..200']);
  });

  it('mainCiCardBody quotes the log in a fence the log cannot end', () => {
    const log = 'FAIL ```\nexpected 1';
    const body = mainCiCardBody({ branch: 'main', workflow: 'CI', run: { url: 'https://github.com/o/r/actions/runs/3', headSha: sha(200) }, jobs: [], commits: [], greenSha: undefined, log });
    expect(body).toContain(`## Log of the failing jobs (the first 4 KB)\n\n\`\`\`\`text\n${log}\n\`\`\`\``);
    expect(body.indexOf('## Log of the failing jobs')).toBeLessThan(body.indexOf('## Acceptance criteria'));
  });
});
