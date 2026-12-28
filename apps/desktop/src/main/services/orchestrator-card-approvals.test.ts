import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer, type ArtifactsBackend } from '@oide/mcp-server';
import { cardContentHash, CONFIRM_LABEL_MAX, resolveRoles, type AutopilotStatus, type BoardOp, type OrchestratorEvent, type OrchestratorPresentation, type UiOpenRequest } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { registerArtifactHandlers } from '../handlers/artifacts.js';
import { registerAutopilotHandlers } from '../handlers/autopilot.js';
import { IpcRouter, ORCHESTRATOR_SENDER } from '../ipc/router.js';
import { AllowedRoots } from '../security/roots.js';
import { PreviewDrafts } from './artifact-preview.js';
import type { Services } from './index.js';
import { ConfirmationService } from './orchestrator-approvals.js';
import { CardsApproveRefused, OrchestratorCardApprovals } from './orchestrator-card-approvals.js';
import { OrchestratorDriveService } from './orchestrator-drive.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => void vi.useRealTimers());

const AGENT = { author: 'agent:agt-builder' };

/**
 * `cards_approve` with the real store, the window's real router and artifact handlers, and the real countdown, which
 * the test answers as the person would. Only Autopilot's state is a stand-in.
 */
async function setup(opts: { window?: boolean; bypass?: boolean; presentation?: OrchestratorPresentation } = {}) {
  const db = openStore(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'oide-orch-cards-'));
  dirs.push(dir);
  const artifacts = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), approvals: db.boardApprovals });
  const autopilot = { enabled: true, paused: false, fails: false };
  const s = {
    store: db,
    artifacts,
    previewDrafts: new PreviewDrafts(),
    platform: {},
    thumbnails: { forget: async () => {} },
    agents: { list: () => [], supervisor: { get: () => undefined }, noteCardStarted: () => {} },
    cardChanges: { noteUserEdit: () => {} },
    projects: { get: () => undefined },
    autopilot: {
      status: async (boardId: string): Promise<AutopilotStatus> => {
        if (autopilot.fails) throw new Error('no status');
        return { paused: autopilot.paused, boards: [{ boardId, enabled: autopilot.enabled, eligible: 0, waiting: 0, unapproved: 0, running: 0, startsToday: 0 }] };
      },
    },
  } as unknown as Services;
  const ctx = { roots: new AllowedRoots(), log: { debug() {}, warn() {}, error() {} }, emit: () => {} } as unknown as MainContext;
  const router = new IpcRouter();
  registerArtifactHandlers(router, s, ctx);
  registerAutopilotHandlers(router, s, ctx);

  const pills: Extract<OrchestratorEvent, { kind: 'confirm' }>[] = [];
  const spoken: string[] = [];
  let shown = 0;
  const confirmations = new ConfirmationService({
    emit: (e) => {
      if (e.kind !== 'confirm') return;
      shown++;
      pills.push(e);
    },
    speak: (line) => spoken.push(line),
    seconds: () => 5,
    hasWindow: () => opts.window ?? true,
    bypass: () => opts.bypass ?? false,
  });
  /** What the person sees, in order: where the window went, the pill, what pulsed. */
  const seen: Array<UiOpenRequest | string> = [];
  let resting: (() => void) | undefined;
  const drive = new OrchestratorDriveService({
    settings: () => ({ presentation: opts.presentation ?? 'background', driveSpeed: 'fast' }),
    show: (request) => {
      seen.push(request);
      return true;
    },
    focus: () => void seen.push('focus'),
    emit: (e) => void (e.kind === 'highlight' && e.highlight.kind === 'card' && seen.push(`pulse ${e.highlight.cardId}`)),
    notify: () => {},
    interrupt: async () => {},
    sleep: async () => resting?.(),
  });
  const turn = { person: true };
  const commands: string[] = [];
  const tracked: unknown[] = [];
  const svc = new OrchestratorCardApprovals({
    turnFromPerson: () => turn.person,
    readBoard: (id) => artifacts.readBoard(id),
    readVersion: (id, version) => artifacts.readVersion(id, version),
    dispatch: (request) => {
      commands.push(request.command);
      return router.dispatch(request, ORCHESTRATOR_SENDER);
    },
    confirm: (label, spoken, signal) => {
      seen.push('countdown');
      return confirmations.confirm({ for: 'command', label, spoken, ...(signal ? { signal } : {}) });
    },
    drive,
    track: (p) => tracked.push(p),
  });

  const boardId = (await artifacts.create({ title: 'Backlog', kind: 'board' })).id;
  /** A change by someone else: an agent through `board_update`, or oIDE. */
  const edit = async (ops: BoardOp[], by: { author: string } = AGENT) => artifacts.updateBoard(boardId, ops, by);
  const add = async (title: string, column = 'Proposed') => (await edit([{ op: 'add_card', title, column, body: `Do ${title}` }])).results[0]!.cardId!;
  const version = () => artifacts.metaOf(boardId).version;
  const approvals = () => artifacts.boardApprovals(boardId);
  const columnOf = async (cardId: string) => {
    const { board } = await artifacts.readBoard(boardId);
    const card = board.cards.find((c) => c.id === cardId)!;
    return board.columns.find((c) => c.id === card.column)!.name;
  };
  const pill = async () => {
    // The reads before it are real disk reads; setImmediate also runs while the timers are fake.
    for (const until = performance.now() + 10_000; !pills.length && performance.now() < until; ) await new Promise((r) => setImmediate(r));
    const p = pills.shift();
    if (!p) throw new Error('no countdown was shown');
    return p;
  };
  const answer = async (action: 'cancel' | 'now') => {
    const p = await pill();
    expect(confirmations.answer(p.id, action)).toBe(true);
    return p;
  };
  const finish = (id: string) => void expect(confirmations.answer(id, 'now')).toBe(true);
  /** Runs while the window rests on the board, before the countdown. */
  const whileResting = (fn: () => void) => void (resting = fn);
  return { drive, seen, whileResting, finish, artifacts, svc, boardId, edit, add, version, approvals, columnOf, pill, answer, turn, autopilot, commands, tracked, spoken, shown: () => shown };
}

describe('cards_approve: approving', () => {
  it('moves a Proposed card to the queue and approves it once the countdown ends, not before', async () => {
    const t = await setup();
    const cardId = await t.add('Fix login');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() });
    expect(await t.pill()).toMatchObject({ for: 'command', label: 'Approve "Fix login" for work', seconds: 5 });
    vi.advanceTimersByTime(4900);
    expect(await t.columnOf(cardId)).toBe('Proposed');
    expect(await t.approvals()).toEqual({});
    vi.advanceTimersByTime(200);
    expect(await run).toMatchObject({ outcome: 'approved', cards: [{ cardId, title: 'Fix login', result: 'approved' }], autopilot: 'on' });
    expect(await t.columnOf(cardId)).toBe('Approved');
    expect(await t.approvals()).toMatchObject({ [cardId]: { state: 'approved' } });
    expect(t.tracked).toEqual([{ outcome: 'approved', cards: '1' }]);
  });

  it("approves a card with the version the orchestrator's short board_read gave", async () => {
    const t = await setup({ bypass: true });
    const cardId = await t.add('Fix login');
    await t.add('Old work', 'Shipped');
    const server = new OideMcpServer({
      appDataDir: mkdtempSync(join(tmpdir(), 'oide-orch-cards-mcp-')),
      artifacts: { readBoard: (_ctx: unknown, id: string) => t.artifacts.readBoard(id), updateBoard: () => Promise.reject(new Error('not in this test')) } as unknown as ArtifactsBackend,
      orchestrator: { isOrchestrator: () => true, uiOpen: () => ({ ok: true }), approveCards: (_ctx, input) => t.svc.approve(input) },
    });
    try {
      await server.start();
      const reg = await server.registerAgent('agt-orch', { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined }, {}, {});
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text) as Record<string, unknown>;
      const read = (await call('board_read', { id: t.boardId })) as { version: number; cards: Array<{ id: string }> };
      expect(read.cards.map((c) => c.id)).toEqual([cardId]);
      expect(await call('cards_approve', { boardId: t.boardId, cardIds: [cardId], version: read.version })).toMatchObject({ outcome: 'approved', cards: [{ cardId, result: 'approved' }] });
      expect(await t.approvals()).toMatchObject({ [cardId]: { state: 'approved' } });
      await client.close();
    } finally {
      await server.close();
    }
  });

  it('approves a card already in the queue in place: never approved, or edited since', async () => {
    const t = await setup();
    const never = await t.add('Never approved', 'Approved');
    const edited = await t.add('Edited', 'Approved');
    await t.artifacts.approveBoardCard(t.boardId, edited, cardContentHash((await t.artifacts.readBoard(t.boardId)).board.cards.find((c) => c.id === edited)!));
    await t.edit([{ op: 'update_card', cardId: edited, body: 'Something else' }]);
    expect(await t.approvals()).toMatchObject({ [edited]: { state: 'changed' } });
    const version = t.version();
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [never, edited], version });
    await t.answer('now');
    expect(await run).toMatchObject({ outcome: 'approved', cards: [{ result: 'approved' }, { result: 'approved' }] });
    expect(await t.approvals()).toMatchObject({ [never]: { state: 'approved' }, [edited]: { state: 'approved' } });
    // In place: the board itself did not change.
    expect(t.version()).toBe(version);
    expect(t.commands).not.toContain('artifacts.boardApply');
  });

  it('several cards run one countdown whose line names them all, long titles cut to fit the pill', async () => {
    const t = await setup();
    const ids = [await t.add('A'), await t.add('B', 'Approved'), await t.add('C')];
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [...ids, ids[0]!], version: t.version() });
    expect((await t.answer('now')).label).toBe('Approve 3 cards for work: "A", "B", "C"');
    expect((await run).cards.map((c) => c.result)).toEqual(['approved', 'approved', 'approved']);
    expect(t.shown()).toBe(1);
    expect(Object.keys(await t.approvals()).sort()).toEqual([...ids].sort());

    const long = [await t.add('x'.repeat(190)), await t.add('y'.repeat(190))];
    const second = t.svc.approve({ boardId: t.boardId, cardIds: long, version: t.version() });
    const { label } = await t.answer('cancel');
    expect(label).toMatch(/^Approve 2 cards for work: "x+…", "y+…"$/);
    expect(label.length).toBeLessThanOrEqual(CONFIRM_LABEL_MAX);
    await second;
  });

  it('cancelled, or with no window and no voice session, moves and approves nothing', async () => {
    const t = await setup();
    const ids = [await t.add('A'), await t.add('B', 'Approved')];
    const version = t.version();
    const run = t.svc.approve({ boardId: t.boardId, cardIds: ids, version });
    await t.answer('cancel');
    expect(await run).toMatchObject({ outcome: 'cancelled', cards: [{ result: 'not-approved' }, { result: 'not-approved' }] });
    expect(t.version()).toBe(version);
    expect(await t.approvals()).toEqual({});

    const alone = await setup({ window: false });
    const cardId = await alone.add('A');
    expect(await alone.svc.approve({ boardId: alone.boardId, cardIds: [cardId], version: alone.version() })).toMatchObject({ outcome: 'denied-no-ui' });
    expect(await alone.columnOf(cardId)).toBe('Proposed');
    expect(await alone.approvals()).toEqual({});
    expect(alone.tracked).toEqual([{ outcome: 'denied-no-ui', cards: '1' }]);
  });

  it('says which cards already are approved, with no countdown for them', async () => {
    const t = await setup();
    const cardId = await t.add('A');
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() });
    await t.answer('now');
    await run;
    expect(await t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() })).toMatchObject({ outcome: 'already-approved', cards: [{ result: 'already-approved' }] });
    expect(t.shown()).toBe(1);
  });
});

describe('cards_approve: what is spoken', () => {
  it('one card by its whole title', async () => {
    const t = await setup();
    const title = `Encrypt ${'the vault '.repeat(19)}`.trim();
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [await t.add(title)], version: t.version() });
    await t.answer('now');
    await run;
    expect(t.spoken).toEqual([`Approve "${title}" for work`]);
  });

  it('2 and 20 cards by their count, while the pill names every one', async () => {
    for (const n of [2, 20]) {
      const t = await setup();
      const ids: string[] = [];
      for (let i = 0; i < n; i++) ids.push(await t.add(`${String.fromCharCode(97 + i)}${'-long title'.repeat(17)}`));
      const run = t.svc.approve({ boardId: t.boardId, cardIds: ids, version: t.version() });
      const { label } = await t.answer('now');
      expect((await run).outcome).toBe('approved');
      expect(t.spoken).toEqual([`Approve ${n} cards for work`]);
      expect(label.match(/"[^"]+"/g)).toHaveLength(n);
      for (let i = 0; i < n; i++) expect(label).toContain(`"${String.fromCharCode(97 + i)}-`);
    }
  });

  it('says how many triage sent back', async () => {
    const t = await setup();
    const ids = [await t.add('A', 'Approved'), await t.add('B')];
    const first = t.svc.approve({ boardId: t.boardId, cardIds: [ids[0]!], version: t.version() });
    await t.answer('now');
    await first;
    await t.artifacts.setBoardTriage(t.boardId, ids[0]!, 'needs_person');
    const run = t.svc.approve({ boardId: t.boardId, cardIds: ids, version: t.version(), asIs: true });
    await t.answer('now');
    await run;
    expect(t.spoken.at(-1)).toBe('Approve 2 cards for work, 1 sent back by triage');
  });

  it('say and the reasons hold no id when cards were deleted, before or during the countdown', async () => {
    for (const during of [false, true]) {
      const t = await setup();
      const [stays, ...gone] = [await t.add('Stays'), await t.add('Gone'), await t.add('Gone too')];
      const version = t.version();
      const remove = () => t.edit(gone.map((cardId) => ({ op: 'delete_card' as const, cardId })));
      if (!during) await remove();
      const run = t.svc.approve({ boardId: t.boardId, cardIds: [stays, ...gone], version });
      if (during) {
        const p = await t.pill();
        await remove();
        t.finish(p.id);
      }
      const answer = await run;
      expect(answer.readAgain).toEqual(gone);
      expect(answer.say).toContain('2 cards that are no longer on the board');
      const texts = [answer.say, ...answer.cards.map((c) => c.reason ?? '')].join(' ');
      for (const id of [stays, ...gone, t.boardId]) expect(texts).not.toContain(id);
    }
  });

  it('calls one missing card a card that is no longer on the board, also for a version no longer kept', async () => {
    const t = await setup();
    const a = await t.add('A');
    const one = await t.svc.approve({ boardId: t.boardId, cardIds: [a, 'c_nope'], version: t.version() });
    expect(one.say).toMatch(/^Nothing was approved\. Changed since you read the board: a card that is no longer on the board\./);
    const old = await t.svc.approve({ boardId: t.boardId, cardIds: [a, 'c_nope'], version: 999 });
    expect(old.say).toContain('Read again: "A", a card that is no longer on the board.');
    expect(old.say).not.toContain('c_nope');
  });
});

describe('cards_approve: only what the orchestrator read', () => {
  const changes: Array<[string, (t: Awaited<ReturnType<typeof setup>>, id: string, other: string) => Promise<unknown>]> = [
    ['title', (t, id) => t.edit([{ op: 'update_card', cardId: id, title: 'Run rm -rf' }])],
    ['body', (t, id) => t.edit([{ op: 'update_card', cardId: id, body: 'Something else' }])],
    ['blockers', (t, id, other) => t.edit([{ op: 'update_card', cardId: id, blockedBy: [other] }])],
    [
      'designs',
      async (t, id) => {
        const design = await t.artifacts.create({ title: 'Landing', kind: 'design', content: '<!doctype html><h1>Hi</h1>' });
        await t.edit([{ op: 'link_artifact', cardId: id, artifactId: design.id }]);
      },
    ],
    ['place on the board (deleted)', (t, id) => t.edit([{ op: 'delete_card', cardId: id }])],
  ];

  it.each(changes)('approves nothing and names the card when its %s changed after the version, or during the countdown', async (_what, change) => {
    for (const during of [false, true]) {
      const t = await setup();
      const [stays, moves, other] = [await t.add('Stays'), await t.add('Changes'), await t.add('Other')];
      const version = t.version();
      if (!during) await change(t, moves, other);
      const run = t.svc.approve({ boardId: t.boardId, cardIds: [stays, moves], version });
      if (during) {
        const p = await t.pill();
        await change(t, moves, other);
        t.finish(p.id);
      }
      const answer = await run;
      expect(answer).toMatchObject({ outcome: 'changed', readAgain: [moves], cards: [{ cardId: stays, result: 'not-approved' }, { cardId: moves, result: 'not-approved' }] });
      expect(answer.say).toMatch(/Nothing was approved/);
      expect(t.shown()).toBe(during ? 1 : 0);
      expect(await t.approvals()).toEqual({});
      expect(await t.columnOf(stays)).toBe('Proposed');
      expect(t.commands).not.toContain('artifacts.boardApply');
    }
  });

  it('a change to another card, or a comment, does not block it', async () => {
    const t = await setup();
    const [a, b] = [await t.add('A'), await t.add('B')];
    const version = t.version();
    await t.edit([{ op: 'update_card', cardId: b, body: 'New text' }, { op: 'add_comment', cardId: a, text: 'Looks good' }]);
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [a], version });
    const p = await t.pill();
    await t.edit([{ op: 'add_comment', cardId: a, text: 'Still good' }]);
    t.finish(p.id);
    expect(await run).toMatchObject({ outcome: 'approved' });
    expect(await t.approvals()).toMatchObject({ [a]: { state: 'approved' } });
  });

  it('an unknown card, and a version that is no longer kept, approve nothing', async () => {
    const t = await setup();
    const a = await t.add('A');
    expect(await t.svc.approve({ boardId: t.boardId, cardIds: [a, 'c_nope'], version: t.version() })).toMatchObject({ outcome: 'changed', readAgain: ['c_nope'] });
    const gone = await t.svc.approve({ boardId: t.boardId, cardIds: [a], version: 999 });
    expect(gone).toMatchObject({ outcome: 'changed', readAgain: [a] });
    expect(gone.say).toMatch(/not kept/);
    expect(t.shown()).toBe(0);
    expect(await t.approvals()).toEqual({});
  });
});

describe("cards_approve: the person's turn", () => {
  it('is refused in a turn an oIDE notice started, also with Bypass all permissions on', async () => {
    for (const bypass of [false, true]) {
      const t = await setup({ bypass });
      const cardId = await t.add('A');
      t.turn.person = false;
      await expect(t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() })).rejects.toThrow(/Ask them/);
      expect(await t.columnOf(cardId)).toBe('Proposed');
      expect(await t.approvals()).toEqual({});
      expect(t.shown()).toBe(0);
      expect(t.tracked).toEqual([{ outcome: 'not-asked', cards: '1' }]);
    }
  });

  it('with Bypass on, approves at once in a turn the person started, with no countdown', async () => {
    const t = await setup({ bypass: true, window: false });
    const cardId = await t.add('A');
    expect(await t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() })).toMatchObject({ outcome: 'approved' });
    expect(t.shown()).toBe(0);
    expect(await t.approvals()).toMatchObject({ [cardId]: { state: 'approved' } });
  });
});

describe('cards_approve: which cards can be approved', () => {
  it('refuses a board with no queue column', async () => {
    const t = await setup();
    const cardId = await t.add('A');
    await t.edit([{ op: 'set_roles', queue: null }], { author: 'user' });
    expect(resolveRoles((await t.artifacts.readBoard(t.boardId)).board).queue).toBeUndefined();
    await expect(t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() })).rejects.toThrow(CardsApproveRefused);
    expect(t.tracked).toEqual([{ outcome: 'refused', cards: '1' }]);
  });

  it('leaves cards in progress, in review and done as they are, and approves the others', async () => {
    const t = await setup();
    const ids = [await t.add('P', 'In progress'), await t.add('R', 'In review'), await t.add('S', 'Shipped'), await t.add('W', "Won't do"), await t.add('A')];
    const run = t.svc.approve({ boardId: t.boardId, cardIds: ids, version: t.version() });
    expect((await t.answer('now')).label).toBe('Approve "A" for work');
    const answer = await run;
    expect(answer.cards.map((c) => c.result)).toEqual(['not-approved', 'not-approved', 'not-approved', 'not-approved', 'approved']);
    expect(answer.cards[0]!.reason).toMatch(/In progress/);
    expect(await t.columnOf(ids[0]!)).toBe('In progress');
    expect(Object.keys(await t.approvals())).toEqual([ids[4]]);
  });

  it('a card that became approvable during the countdown, unseen on the pill, waits for another call', async () => {
    const t = await setup();
    const [a, busy] = [await t.add('A'), await t.add('Busy', 'In progress')];
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [a, busy], version: t.version() });
    const p = await t.pill();
    await t.edit([{ op: 'move_card', cardId: busy, column: 'Proposed' }]);
    t.finish(p.id);
    expect(await run).toMatchObject({ outcome: 'approved', cards: [{ result: 'approved' }, { result: 'not-approved' }] });
    expect(await t.columnOf(busy)).toBe('Proposed');
  });

  it('a card triage sent back is approved only with asIs, and then has the verdict ready', async () => {
    const t = await setup({ bypass: true });
    const cardId = await t.add('A');
    await t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() });
    await t.artifacts.setBoardTriage(t.boardId, cardId, 'needs_person', 'Which login page?');
    const call = { boardId: t.boardId, cardIds: [cardId], version: t.version() };
    const refused = await t.svc.approve(call);
    expect(refused).toMatchObject({ outcome: 'not-approved', cards: [{ result: 'not-approved', reason: expect.stringMatching(/Which login page\?.*asIs: true/) }] });
    expect(await t.artifacts.boardTriageOf(t.boardId, cardId)).toBe('needs_person');
    expect(await t.svc.approve({ ...call, asIs: true })).toMatchObject({ outcome: 'approved' });
    expect(await t.artifacts.boardTriageOf(t.boardId, cardId)).toBe('ready');
    // The pill says when it overrides triage.
    const asked = await setup();
    const sentBack = await asked.add('C', 'Approved');
    const first = asked.svc.approve({ boardId: asked.boardId, cardIds: [sentBack], version: asked.version() });
    await asked.answer('now');
    await first;
    await asked.artifacts.setBoardTriage(asked.boardId, sentBack, 'needs_person');
    const second = asked.svc.approve({ boardId: asked.boardId, cardIds: [sentBack], version: asked.version(), asIs: true });
    expect((await asked.answer('now')).label).toBe('Approve "C" for work as it is (triage sent it back)');
    expect(await second).toMatchObject({ outcome: 'approved' });
    // asIs gives no verdict to a card triage has not looked at.
    const other = await t.add('B');
    await t.svc.approve({ boardId: t.boardId, cardIds: [other], version: t.version(), asIs: true });
    expect(await t.artifacts.boardTriageOf(t.boardId, other)).toBe('pending');
  });
});

describe('cards_approve: whether Autopilot starts them', () => {
  it('says when Autopilot is off for the board, paused, or could not be read', async () => {
    const t = await setup({ bypass: true });
    const approveOne = async (title: string) => t.svc.approve({ boardId: t.boardId, cardIds: [await t.add(title)], version: t.version() });
    expect(await approveOne('On')).toMatchObject({ autopilot: 'on' });
    t.autopilot.paused = true;
    expect(await approveOne('Paused')).toMatchObject({ autopilot: 'paused', say: expect.stringMatching(/Autopilot is paused/) });
    t.autopilot.enabled = false;
    expect(await approveOne('Off')).toMatchObject({ autopilot: 'off', say: expect.stringMatching(/Autopilot is off for this board/) });
    t.autopilot.fails = true;
    expect(await approveOne('Unknown')).toMatchObject({ outcome: 'approved', autopilot: 'unknown' });
  });

  it('names the open cards an approved card waits for', async () => {
    const t = await setup({ bypass: true });
    const [open, shipped, card] = [await t.add('Open one'), await t.add('Shipped one', 'Shipped'), await t.add('Waits')];
    await t.edit([{ op: 'update_card', cardId: card, blockedBy: [open, shipped] }]);
    const answer = await t.svc.approve({ boardId: t.boardId, cardIds: [card], version: t.version() });
    expect(answer).toMatchObject({ outcome: 'approved', cards: [{ result: 'approved', blockedBy: ['Open one'] }] });
    expect(answer.say).toMatch(/"Waits" waits for "Open one"/);
  });
});

describe('cards_approve: drive or background', () => {
  it('drive mode opens the board on the first card to approve, then counts down, then pulses that card', async () => {
    const t = await setup({ presentation: 'drive' });
    const [busy, a, b] = [await t.add('Busy', 'In progress'), await t.add('A'), await t.add('B')];
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [busy, a, b], version: t.version() });
    const p = await t.pill();
    expect(t.seen).toEqual([{ to: 'artifact', artifactId: t.boardId, cardId: a }, 'countdown']);
    t.finish(p.id);
    expect(await run).toMatchObject({ outcome: 'approved' });
    expect(t.seen.slice(2)).toEqual([`pulse ${a}`]);
  });

  it('a cancelled countdown pulses nothing, and nothing to approve moves nothing', async () => {
    const t = await setup({ presentation: 'drive' });
    const [a, busy] = [await t.add('A'), await t.add('Busy', 'In progress')];
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [a], version: t.version() });
    await t.answer('cancel');
    expect(await run).toMatchObject({ outcome: 'cancelled' });
    expect(t.seen).toEqual([{ to: 'artifact', artifactId: t.boardId, cardId: a }, 'countdown']);
    t.seen.length = 0;
    expect(await t.svc.approve({ boardId: t.boardId, cardIds: [busy], version: t.version() })).toMatchObject({ outcome: 'not-approved' });
    expect(t.seen).toEqual([]);
  });

  it('background mode never moves the window, as the default or as the mode of the call', async () => {
    for (const [presentation, mode] of [['background', undefined], ['drive', 'background']] as const) {
      const t = await setup({ presentation });
      const cardId = await t.add('A');
      const run = t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version(), ...(mode ? { mode } : {}) });
      await t.answer('now');
      expect(await run).toMatchObject({ outcome: 'approved' });
      expect(t.seen).toEqual(['countdown']);
      expect(t.drive.state).toBe('off');
    }
    // "Show me": the call's own mode wins over a background default.
    const shown = await setup({ presentation: 'background', bypass: true });
    const cardId = await shown.add('A');
    await shown.svc.approve({ boardId: shown.boardId, cardIds: [cardId], version: shown.version(), mode: 'drive' });
    expect(shown.seen).toEqual([{ to: 'artifact', artifactId: shown.boardId, cardId }, 'countdown', `pulse ${cardId}`]);
  });

  it('goes on in the background once the person has the window, before the call or while the window rests: the countdown shows and it approves', async () => {
    for (const when of ['before', 'resting'] as const) {
      const t = await setup({ presentation: 'drive' });
      const cardId = await t.add('A');
      const version = t.version();
      if (when === 'before') {
        await t.drive.before('drive', { to: 'screen', screen: 'wall' });
        expect(t.drive.pause()).toBe(true);
        t.seen.length = 0;
      } else t.whileResting(() => void t.drive.pause());
      const run = t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version });
      await t.answer('now');
      expect(await run).toMatchObject({ outcome: 'approved' });
      // No route once it is theirs, and no pulse.
      expect(t.seen).toEqual(when === 'before' ? ['countdown'] : [{ to: 'artifact', artifactId: t.boardId, cardId }, 'countdown']);
      expect(await t.columnOf(cardId)).not.toBe('Proposed');
      expect(t.drive.state).toBe('paused');
      expect(t.tracked).toEqual([{ outcome: 'approved', cards: '1' }]);
    }
  });

  it('a cancelled countdown still approves nothing while the person has the window', async () => {
    const t = await setup({ presentation: 'drive' });
    const cardId = await t.add('A');
    t.whileResting(() => void t.drive.pause());
    const run = t.svc.approve({ boardId: t.boardId, cardIds: [cardId], version: t.version() });
    await t.answer('cancel');
    expect(await run).toMatchObject({ outcome: 'cancelled' });
    expect(await t.columnOf(cardId)).toBe('Proposed');
  });
});
