import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolUseOrigins } from '@oide/agent-core';
import { ArtifactWriteConflict } from '@oide/mcp-server';
import { BOARD_OIDE_AUTHOR, cardContentHash, type AgentEvent } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { mcpArtifacts, PLANNER_SUBAGENT_REFUSED } from './core.js';

function setup() {
  const s = openStore(':memory:');
  const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
  const backend = mcpArtifacts(store, () => true, { agentTitle: (id) => (id === 'agent-2' ? 'Tidy the copy' : undefined) });
  return { store, backend };
}

describe('mcpArtifacts: agent whole writes from the version they saw', () => {
  it('passes the seen version to the store and names who wrote since', async () => {
    const { store, backend } = setup();
    const a = await store.create({ title: 'Pricing', kind: 'doc', content: '# v1\n' });
    const ctx = { agentId: 'agent-1' };
    await store.save(a.id, '# person\n', { author: 'user' });
    const byUser = await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 1 }).catch((e: unknown) => e);
    expect(byUser).toBeInstanceOf(ArtifactWriteConflict);
    expect((byUser as Error).message).toBe('Pricing changed since you read it (v2, by the user). Read it again with artifacts_read, then write. Nothing was written.');
    expect((await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 2 })).version).toBe(3);
    await store.write(a.id, '# other agent\n', 'agent-2');
    const byAgent = await backend.writeFiles!(ctx, a.id, { content: '# agent again\n', baseVersion: 3 }).catch((e: unknown) => e);
    expect((byAgent as Error).message).toMatch(/^Pricing changed since you read it \(v4, by agent "Tidy the copy"\)/);
    expect((await store.read(a.id)).content).toBe('# other agent\n');
  });
});

describe('mcpArtifacts: board_update links designs (kanban-boards.md › Designs)', () => {
  it("links a design of the agent's project; refuses a doc, an unknown id and another project's design with a reason", async () => {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const p2 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p2-')), { name: 'p2', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id), trusted: (id) => s.projects.get(id)?.trusted === true });
    const changes: string[][] = [];
    const backend = mcpArtifacts(store, () => true, { onBoardChange: (ops) => void changes.push(ops.map((o) => o.op)) });
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p1.id });
    const cardId = (await store.updateBoard(board.id, [{ op: 'add_card', title: 'Build login' }], { author: 'user' })).results[0]!.cardId!;
    const html = '<!doctype html><html><body>Login</body></html>';
    const design = await store.create({ title: 'Login', kind: 'design', projectId: p1.id, location: 'repo', content: html });
    const doc = await store.create({ title: 'Spec', kind: 'doc', projectId: p1.id });
    const theirs = await store.create({ title: 'Theirs', kind: 'design', projectId: p2.id, content: html });
    const ctx = { agentId: 'agent-1', projectId: p1.id };
    const link = (artifactId: string) => backend.updateBoard!(ctx, board.id, [{ op: 'link_artifact', cardId, artifactId }]);
    await link(design.id);
    expect((await store.readBoard(board.id)).board.cards[0]!.designs).toEqual([design.id]);
    await expect(link(doc.id)).rejects.toThrow(/Spec is a doc: a card links only designs and whiteboards/);
    await expect(link('nope')).rejects.toThrow(/No design with id nope/);
    await expect(link(theirs.id)).rejects.toThrow(/not available to this board/);
    expect(changes).toEqual([['link_artifact']]);
  });
});

describe("mcpArtifacts: a planning agent's subagents read only (kanban-boards.md › Plan with an agent)", () => {
  it("adds the planner's own cards and refuses its subagent's board_update, counting the refusal", async () => {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
    const origins = new ToolUseOrigins();
    const refusals: string[] = [];
    const backend = mcpArtifacts(store, () => true, {
      boardPlanOf: (id) => id === 'planner',
      onBoardPlanRefused: (reason) => void refusals.push(reason),
      fromSubagent: (agentId, toolUseId) => origins.fromSubagent(agentId, toolUseId, 50),
    });
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p1.id });
    // As in the CLI 2.1.333 recording (real-planner-subagent.jsonl): the lead's Agent call, then a board_update
    // the subagent makes (its tool_use carries the Agent call as parent_tool_use_id), and one the lead makes.
    const ev = (e: object, seq: number) => ({ agentId: 'planner', seq, ts: seq, ...e }) as AgentEvent;
    origins.observe(ev({ type: 'tool-use', toolUseId: 'toolu_agent', name: 'Agent', input: { subagent_type: 'Explore' } }, 1));
    origins.observe(ev({ type: 'tool-use', toolUseId: 'toolu_sub', name: 'mcp__oide__board_update', input: {}, parentToolUseId: 'toolu_agent' }, 2));
    origins.observe(ev({ type: 'tool-result', toolUseId: 'toolu_agent', isError: false, content: 'report' }, 3));
    origins.observe(ev({ type: 'tool-use', toolUseId: 'toolu_lead', name: 'mcp__oide__board_update', input: {} }, 4));
    const ctx = { agentId: 'planner', projectId: p1.id };
    const add = (toolUseId?: string) => backend.updateBoard!(ctx, board.id, [{ op: 'add_card', title: 'From a subagent' }], toolUseId ? { toolUseId } : {});
    await expect(add('toolu_sub')).rejects.toThrow(PLANNER_SUBAGENT_REFUSED);
    // An id whose tool_use line never arrives is refused too (after the wait), never trusted.
    await expect(add('toolu_unknown')).rejects.toThrow(PLANNER_SUBAGENT_REFUSED);
    expect((await store.readBoard(board.id)).board.cards).toEqual([]);
    expect(refusals).toEqual(['subagent', 'subagent']);
    await add('toolu_lead');
    expect((await store.readBoard(board.id)).board.cards.map((c) => c.title)).toEqual(['From a subagent']);
  });
});

describe("mcpArtifacts: a triage agent's board rights (ADR 0057)", () => {
  /** A board with two cards a person approved in its queue; `triage` is the triage agent of a round of the first. */
  async function triageSetup() {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id), approvals: s.boardApprovals });
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p1.id });
    // The user's own batch adds both cards to the queue: approved (ADR 0037).
    const added = await store.updateBoard(board.id, [{ op: 'add_card', title: 'Add SSO', column: 'Approved' }, { op: 'add_card', title: 'Fix the redirect', column: 'Approved' }], { author: 'user' }, { approve: { seen: {} } });
    const [inRound, other] = added.results.map((r) => r.cardId!) as [string, string];
    const refusals: string[] = [];
    const rounds: Record<string, string[]> = { triage: [inRound] };
    const backend = mcpArtifacts(store, () => true, {
      artifactOf: (id) => (id === 'triage' || id === 'board-agent' ? board.id : undefined),
      boardTriageOf: (id) => (id === 'triage' ? { scope: 'approved' as const, cardIds: rounds[id] ?? [] } : undefined),
      onBoardTriageRefused: (reason) => void refusals.push(reason),
    });
    return { store, backend, boardId: board.id, inRound, other, refusals, rounds, ctx: (agentId: string) => ({ agentId, projectId: p1.id }) };
  }

  it("keeps the approval of a round card the triage agent edits; the same edit by an ordinary board agent voids it", async () => {
    const t = await triageSetup();
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).toBe('approved');
    await t.backend.updateBoard!(t.ctx('triage'), t.boardId, [{ op: 'update_card', cardId: t.inRound, body: '## Acceptance criteria\n\n- [ ] `pnpm test` passes' }]);
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).toBe('approved');
    // The approval now covers the triaged content, and records where the person's version is.
    const approvals = await t.store.boardApprovals(t.boardId);
    expect(approvals[t.inRound]).toMatchObject({ state: 'approved', triage: { approvedVersion: 2 } });
    expect(approvals[t.inRound]!.triage!.verdict).toBeUndefined();
    // An ordinary board agent's same edit (here: on the other approved card) still voids it.
    expect(await t.store.boardApprovalOf(t.boardId, t.other)).toBe('approved');
    await t.backend.updateBoard!(t.ctx('board-agent'), t.boardId, [{ op: 'update_card', cardId: t.other, body: '## Acceptance criteria\n\n- [ ] `pnpm test` passes' }]);
    expect(await t.store.boardApprovalOf(t.boardId, t.other)).toBe('changed');
    // And the ordinary agent's edit of the triaged card voids it too.
    await t.backend.updateBoard!(t.ctx('board-agent'), t.boardId, [{ op: 'update_card', cardId: t.inRound, title: 'Add SSO now' }]);
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).toBe('changed');
  });

  it('refuses a card outside its round and a move, writing nothing and counting the refusal', async () => {
    const t = await triageSetup();
    const before = (await t.store.readBoard(t.boardId)).meta.version;
    await expect(t.backend.updateBoard!(t.ctx('triage'), t.boardId, [{ op: 'update_card', cardId: t.other, body: 'x' }])).rejects.toThrow(/is not in your triage round/);
    await expect(t.backend.updateBoard!(t.ctx('triage'), t.boardId, [{ op: 'move_card', cardId: t.inRound, column: 'In progress' }])).rejects.toThrow(/move_card is not allowed/);
    expect(t.refusals).toEqual(['not_round', 'op']);
    expect((await t.store.readBoard(t.boardId)).meta.version).toBe(before);
    expect(await t.store.boardApprovalOf(t.boardId, t.other)).toBe('approved');
    // A triage agent with no round yet (restored after a restart) changes nothing.
    t.rounds.triage = [];
    await expect(t.backend.updateBoard!(t.ctx('triage'), t.boardId, [{ op: 'update_card', cardId: t.inRound, body: 'x' }])).rejects.toThrow(/you have none right now/);
  });

  it('triage_card: offered only to a triage agent, refused outside the round or once the approval is gone, recorded otherwise', async () => {
    const t = await triageSetup();
    expect(t.backend.isTriageAgent!('triage')).toBe(true);
    expect(t.backend.isTriageAgent!('board-agent')).toBe(false);
    await expect(t.backend.triageCard!(t.ctx('board-agent'), { cardId: t.inRound, verdict: 'ready' })).rejects.toThrow(/only for the triage agent/);
    await expect(t.backend.triageCard!(t.ctx('triage'), { cardId: t.other, verdict: 'ready' })).rejects.toThrow(/is not in your triage round/);
    expect(await t.store.boardTriageOf(t.boardId, t.other)).toBe('pending');
    // needs_person: the verdict, and an oIDE comment with the note as plain text.
    const out = await t.backend.triageCard!(t.ctx('triage'), { cardId: t.inRound, verdict: 'needs_person', note: 'Duplicates\n"Fix the redirect".' });
    expect(out).toEqual({ boardId: t.boardId, cardId: t.inRound, title: 'Add SSO', verdict: 'needs_person' });
    expect(await t.store.boardTriageOf(t.boardId, t.inRound)).toBe('needs_person');
    const card = (await t.store.readBoard(t.boardId)).board.cards.find((c) => c.id === t.inRound)!;
    expect(card.comments.map((m) => [m.author, m.text])).toEqual([[BOARD_OIDE_AUTHOR, 'Triage: this card needs a person before Autopilot can start it. Duplicates "Fix the redirect".']]);
    // The comment keeps the approval (comments are not what a person approves).
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).toBe('approved');
    await t.backend.triageCard!(t.ctx('triage'), { cardId: t.inRound, verdict: 'ready' });
    expect(await t.store.boardTriageOf(t.boardId, t.inRound)).toBe('ready');
    // A person edits the card: no longer approved, so no verdict.
    await t.store.updateBoard(t.boardId, [{ op: 'update_card', cardId: t.inRound, title: 'Add SSO (later)' }], { author: 'agent:someone' });
    await expect(t.backend.triageCard!(t.ctx('triage'), { cardId: t.inRound, verdict: 'ready' })).rejects.toThrow(/no longer holds a person's approval/);
    // Re-approved by the person: the triage agent may give it a verdict again.
    const now = (await t.store.readBoard(t.boardId)).board.cards.find((c) => c.id === t.inRound)!;
    await t.store.approveBoardCard(t.boardId, t.inRound, cardContentHash(now));
    await expect(t.backend.triageCard!(t.ctx('triage'), { cardId: t.inRound, verdict: 'ready' })).resolves.toMatchObject({ verdict: 'ready' });
  });
});

describe("mcpArtifacts: a proposed-round triage agent's board rights (ADR 0057 amendment 2026-12-21)", () => {
  /** A board with two cards in its plan column (Proposed) and one approved in the queue; `triage`'s proposed round is the first. */
  async function proposedSetup() {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id), approvals: s.boardApprovals });
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p1.id });
    const proposed = await store.updateBoard(board.id, [{ op: 'add_card', title: 'Add SSO', column: 'Proposed' }, { op: 'add_card', title: 'Fix the redirect', column: 'Proposed' }], { author: 'user' });
    const [inRound, other] = proposed.results.map((r) => r.cardId!) as [string, string];
    const approved = (await store.updateBoard(board.id, [{ op: 'add_card', title: 'Ship the docs', column: 'Approved' }], { author: 'user' }, { approve: { seen: {} } })).results[0]!.cardId!;
    const refusals: string[] = [];
    // Main's record (ArtifactAgentService.triageRoundOf): a proposed round of the first card, never the agent's word.
    const backend = mcpArtifacts(store, () => true, {
      artifactOf: (id) => (id === 'triage' ? board.id : undefined),
      boardTriageOf: (id) => (id === 'triage' ? { scope: 'proposed' as const, cardIds: [inRound] } : undefined),
      onBoardTriageRefused: (reason) => void refusals.push(reason),
    });
    const ctx = { agentId: 'triage', projectId: p1.id };
    const card = async (id: string) => (await store.readBoard(board.id)).board.cards.find((c) => c.id === id)!;
    return { store, backend, boardId: board.id, inRound, other, approved, refusals, ctx, card };
  }

  it('edits and comments on a round card in the plan column, and approves nothing', async () => {
    const t = await proposedSetup();
    await t.backend.updateBoard!(t.ctx, t.boardId, [
      { op: 'update_card', cardId: t.inRound, body: '## Acceptance criteria\n\n- [ ] `pnpm test` passes' },
      { op: 'add_comment', cardId: t.inRound, text: 'Triage: needs you — duplicates the redirect card.' },
    ]);
    const c = await t.card(t.inRound);
    expect(c.body).toMatch(/pnpm test/);
    expect(c.comments.map((m) => m.text)).toEqual(['Triage: needs you — duplicates the redirect card.']);
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).not.toBe('approved');
    // The queue's approved card is untouched by the plain prune.
    expect(await t.store.boardApprovalOf(t.boardId, t.approved)).toBe('approved');
    expect(t.refusals).toEqual([]);
  });

  it('refuses a move into the queue and an edit of a card outside the round, writing nothing and counting the refusal', async () => {
    const t = await proposedSetup();
    const before = (await t.store.readBoard(t.boardId)).meta.version;
    await expect(t.backend.updateBoard!(t.ctx, t.boardId, [{ op: 'move_card', cardId: t.inRound, column: 'Approved' }])).rejects.toThrow(/move_card is not allowed\. Never move a card, above all never into "Approved"/);
    await expect(t.backend.updateBoard!(t.ctx, t.boardId, [{ op: 'update_card', cardId: t.other, body: 'x' }])).rejects.toThrow(/is not in your triage round/);
    await expect(t.backend.updateBoard!(t.ctx, t.boardId, [{ op: 'add_comment', cardId: t.approved, text: 'x' }])).rejects.toThrow(/is not in your triage round/);
    expect(t.refusals).toEqual(['op', 'not_round', 'not_round']);
    expect((await t.store.readBoard(t.boardId)).meta.version).toBe(before);
    expect((await t.card(t.inRound)).column).toBe((await t.card(t.other)).column);
    expect(await t.store.boardApprovalOf(t.boardId, t.inRound)).not.toBe('approved');
  });

  it('refuses a round card the person moved out of the plan column (not_plan), and triage_card', async () => {
    const t = await proposedSetup();
    await t.store.updateBoard(t.boardId, [{ op: 'move_card', cardId: t.inRound, column: 'Approved' }], { author: 'user' }, { approve: { seen: {} } });
    await expect(t.backend.updateBoard!(t.ctx, t.boardId, [{ op: 'update_card', cardId: t.inRound, body: 'x' }])).rejects.toThrow(/is no longer in "Proposed"/);
    expect(t.refusals).toEqual(['not_plan']);
    expect(t.backend.triageScopeOf!('triage')).toBe('proposed');
    await expect(t.backend.triageCard!(t.ctx, { cardId: t.inRound, verdict: 'ready' })).rejects.toThrow(/triage_card is for approved cards only/);
    expect(await t.store.boardTriageOf(t.boardId, t.inRound)).toBe('pending');
  });
});

describe('mcpArtifacts: folders for agents (ADR 0053, amendment 2026-12-14)', () => {
  function folderSetup(parentOf: Record<string, string> = {}, ownOf: Record<string, string> = {}) {
    const s = openStore(':memory:');
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-fold-')), projectPath: (id) => s.projects.pathOf(id) });
    const filed: Array<[string, number]> = [];
    const backend = mcpArtifacts(store, () => true, {
      folders: s.artifactFolders,
      parentArtifactOf: (id) => parentOf[id],
      artifactOf: (id) => ownOf[id],
      onAgentFiled: (how, made) => void filed.push([how, made]),
    });
    return { store, folders: s.artifactFolders, backend, filed };
  }

  it('lists folder paths, files a new artifact into a path (made where missing) or its parent artifact\'s folder', async () => {
    const parentOf: Record<string, string> = {};
    const { store, folders, backend, filed } = folderSetup(parentOf);
    const board = await store.create({ title: 'Backlog', kind: 'board' });
    const acme = folders.ensurePath(['Clients', 'Acme']).id;
    folders.place([board.id], acme);
    expect((await backend.list({ agentId: 'a' }, {})).find((m) => m.id === board.id)?.folder).toEqual(['Clients', 'Acme']);
    const named = await backend.create({ agentId: 'a' }, { title: 'Spec', kind: 'doc', content: '# Spec', folder: { path: ['clients', 'Beta'] } });
    expect(named.folder).toEqual(['Clients', 'Beta']);
    parentOf.b = board.id;
    const inherited = await backend.create({ agentId: 'b' }, { title: 'Notes', kind: 'doc', content: '# Notes', folder: { sameAs: board.id } });
    expect(folders.folderOf(inherited.id)).toBe(acme);
    expect(backend.parentArtifactOf!({ agentId: 'b' })).toBe(board.id);
    const root = await backend.create({ agentId: 'a' }, { title: 'Top', kind: 'doc', content: '# Top', folder: { path: [] } });
    expect(root.folder).toBeUndefined();
    expect(folders.folderOf(root.id)).toBeUndefined();
    expect(filed).toEqual([['named', 1], ['inherited', 0]]);
  });

  it('a folder the store refuses creates nothing, and an artifact agent still creates none (ADR 0017)', async () => {
    const { store, folders, backend } = folderSetup({}, { art: 'own' });
    for (let i = 0; i < 500; i++) folders.create(`F${i}`);
    const before = (await store.list({})).length;
    await expect(backend.create({ agentId: 'a' }, { title: 'Spec', kind: 'doc', content: '# Spec', folder: { path: ['New'] } })).rejects.toThrow(/Nothing was created/);
    await expect(backend.create({ agentId: 'art' }, { title: 'Spec', kind: 'doc', content: '# Spec' })).rejects.toThrow(/cannot create others/);
    expect((await store.list({})).length).toBe(before);
  });
});

describe('mcpArtifacts: the orchestrator sees every project (ADR 0059)', () => {
  it("reads another project's artifact only for the agent main says sees all", async () => {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const p2 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p2-')), { name: 'p2', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
    const other = await store.create({ title: 'Elsewhere', kind: 'doc', content: '# hi\n', projectId: p2.id, location: 'app-data' });
    const backend = mcpArtifacts(store, () => true, { seesAll: (id) => id === 'orch' });
    expect((await backend.read({ agentId: 'orch', projectId: p1.id }, other.id)).content).toContain('# hi');
    expect((await backend.list({ agentId: 'orch', projectId: p1.id }, {})).map((a) => a.id)).toContain(other.id);
    await expect(backend.read({ agentId: 'builder', projectId: p1.id }, other.id)).rejects.toThrow(/not available to this agent/);
  });

  it('files what the orchestrator creates under the last opened project, else under Personal, never under its home', async () => {
    const s = openStore(':memory:');
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
    const backend = mcpArtifacts(store, () => true, { seesAll: (id) => id === 'orch', openProject: () => s.projects.list()[0]?.id });
    const ctx = { agentId: 'orch', projectId: s.projects.orchestratorHome('/data/orchestrator').id };
    const create = async (title: string) => store.metaOf((await backend.create(ctx, { title, kind: 'doc', content: '# hi' })).id).projectId;
    expect(await create('First')).toBeUndefined();
    const p = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    expect(await create('Second')).toBe(p.id);
  });
});
