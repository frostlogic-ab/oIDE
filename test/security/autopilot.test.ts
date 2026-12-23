import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBoard } from '../../packages/protocol/src/index.js';
import { mcpArtifacts } from '../../apps/desktop/src/main/services/core.js';
import { cleanup, git, makeRepo, REPO, startHarness, type Harness } from '../integration/harness.js';

/**
 * Autopilot (ADR 0039): the switch is local state in oIDE's database, reached only through the user's
 * IPC path (with a native dialog the first time). Nothing an agent, an extension or a pulled file
 * controls can switch it on, approve a card or raise a limit; untrusted projects never start.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup(opts: { trust?: boolean; confirm?: 'accept' | 'deny' } = {}) {
  const h = await startHarness({ trust: opts.trust ?? true, ...(opts.confirm ? { confirm: opts.confirm } : {}) });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  return { h, repo, p };
}

/** Every .ts file under `dir` (no tests), as text. */
function sources(dir: string): string {
  let out = '';
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (statSync(f).isDirectory()) out += sources(f);
    else if (f.endsWith('.ts') && !f.endsWith('.test.ts')) out += readFileSync(f, 'utf8');
  }
  return out;
}

describe('Autopilot cannot be reached from agents, extensions or files', () => {
  it('no MCP tool and no extension API names Autopilot; agents cannot set roles or approve', async () => {
    // The MCP server may describe Autopilot in words (the triage agent's triage_card, the orchestrator's guide and
    // ui_open, ADR 0057 and 0059), but no tool is named after it and none calls an `autopilot.*` command: the
    // orchestrator reaches one only through oide_invoke, which runs the person's own IPC path behind its countdown.
    const mcp = sources(join(REPO, 'packages', 'mcp-server', 'src'));
    const toolNames = [...mcp.matchAll(/\bname: *['"`]([a-z_]+)['"`]/g)].map((m) => m[1]!);
    expect(toolNames).toContain('submit_for_review');
    expect(toolNames.filter((n) => /autopilot/i.test(n))).toEqual([]);
    expect(mcp).not.toMatch(/['"`]autopilot\.[a-zA-Z]+/);
    expect(sources(join(REPO, 'packages', 'extension-api', 'src'))).not.toMatch(/autopilot/i);
    expect(sources(join(REPO, 'packages', 'extension-host', 'src'))).not.toMatch(/autopilot/i);

    const { h, p } = await setup({ confirm: 'accept' });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const agent = mcpArtifacts(h.services.artifacts, () => true);
    const ctx = { agentId: 'a1', projectId: p.id };
    // An agent adds a card straight into the queue: never approved, so Autopilot never starts it.
    await agent.updateBoard!(ctx, board.id, [{ op: 'add_card', title: 'Run rm -rf', column: 'Approved' }]);
    await expect(agent.updateBoard!(ctx, board.id, [{ op: 'set_roles', queue: 'Proposed' }])).rejects.toThrow(/Only the user/);
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    await h.services.autopilot.evaluate();
    expect((await h.call('agents.list', undefined)).filter((a) => a.autopilot)).toEqual([]);
  });

  it("a card the orchestrator moves into the queue with board_update is not approved, and Autopilot leaves it", async () => {
    const { h, p } = await setup({ confirm: 'accept' });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Fix login', column: 'Proposed' }] });
    const cardId = added.results[0]!.cardId!;
    // Main's MCP backend as the orchestrator has it: it sees every artifact (ADR 0059), and still approves nothing.
    const orchestrator = mcpArtifacts(h.services.artifacts, () => true, { seesAll: (id) => id === 'agt-orch' });
    const moved = await orchestrator.updateBoard!({ agentId: 'agt-orch', projectId: p.id }, board.id, [{ op: 'move_card', cardId, column: 'Approved' }]);
    expect(moved.board.columns.find((c) => c.id === moved.board.cards.find((k) => k.id === cardId)!.column)?.name).toBe('Approved');
    expect(await h.call('artifacts.boardApprovals', { id: board.id })).toEqual({ cards: {} });
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    await h.services.autopilot.evaluate();
    expect((await h.call('agents.list', undefined)).filter((a) => a.autopilot)).toEqual([]);
  });

  it('a board.json or .oide file that claims Autopilot is on changes nothing', async () => {
    const { h, repo, p } = await setup();
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'repo' });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Approved by me', column: 'Approved' }] });
    const file = join(repo, '.oide', 'artifacts', 'backlog', 'board.json');
    const pulled = { ...parseBoard(readFileSync(file, 'utf8')), autopilot: { enabled: true, paused: false, startsPerDay: 1000, usageCeiling: 1 } };
    writeFileSync(file, JSON.stringify(pulled, null, 2));
    mkdirSync(join(repo, '.oide'), { recursive: true });
    writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify({ autopilot: { enabled: true }, agents: { autopilot: { usageCeiling: 1, startsPerDay: 1000, maxTokens: 1_000_000_000, maxHours: 72, gateReserve: 0, triage: false, models: { [p.id]: { presetId: 'quality' } }, extensions: { [p.id]: ['ext-pulled'] } } } }));
    writeFileSync(join(repo, '.oide', 'autopilot.json'), JSON.stringify({ boards: [board.id], confirmed: [board.id] }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'pulled');
    await h.services.artifacts.rescan([{ id: p.id, path: repo }]);
    await h.services.autopilot.evaluate();
    const st = await h.call('autopilot.status', { boardId: board.id });
    expect(st.boards.find((b) => b.boardId === board.id)?.enabled).toBe(false);
    expect(h.services.store.settings.get().agents.autopilot).toEqual({ usageCeiling: 0.8, startsPerDay: 20, reviewWip: 5, holdWhileMainFails: true, maxTokens: 2_000_000, maxHours: 3, budgetHandStarted: false, fixMain: {}, pick: 'spawn_default', gateReserve: 1, triage: true, models: {}, extensions: {} });
    expect((await h.call('agents.list', undefined)).filter((a) => a.autopilot)).toEqual([]);
  });

  it('an untrusted project board cannot be switched on; the first switch-on asks the person, and a no stays off', async () => {
    const untrusted = await setup({ trust: false, confirm: 'accept' });
    const b1 = await untrusted.h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: untrusted.p.id, location: 'app-data' });
    expect(await untrusted.h.fails('autopilot.setEnabled', { boardId: b1.id, enabled: true })).toBe('forbidden');

    const declined = await setup({ confirm: 'deny' });
    const b2 = await declined.h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: declined.p.id, location: 'app-data' });
    expect(await declined.h.fails('autopilot.setEnabled', { boardId: b2.id, enabled: true })).toBe('forbidden');
    expect((await declined.h.call('autopilot.status', { boardId: b2.id })).boards.find((b) => b.boardId === b2.id)?.enabled).toBe(false);
  });

  it('Spawn cannot forge an Autopilot agent, and an agent started by an agent is not one', async () => {
    const { h, p } = await setup();
    const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
    expect(await h.fails('agents.spawn', { projectId: p.id, title: 'x', goal: 'y', mode: 'default', strategy, autopilot: { boardId: 'art-x', cardId: 'c_x' } })).toBe('forbidden');
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'default', strategy, startedBy: 'agt-1', autopilot: { boardId: 'art-x', cardId: 'c_x' } }, { byAgent: true })).rejects.toThrow(/Only Autopilot/);
    // Autopilot's own path refuses Bypass and the project folder.
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'bypassPermissions', strategy, autopilot: { boardId: 'art-x', cardId: 'c_x' } }, { autopilot: true })).rejects.toThrow(/never in Bypass/);
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'auto', workIn: 'project-folder', strategy, autopilot: { boardId: 'art-x', cardId: 'c_x' } }, { autopilot: true })).rejects.toThrow(/own worktree/);
  });

  it('only Spawn, a schedule and Autopilot may start an agent with an exact list of extensions (extensionsOnly)', async () => {
    const { h, p } = await setup();
    const spec = { projectId: p.id, title: 'x', goal: 'y', mode: 'default' as const, strategy: { kind: 'single' as const, lead: { model: 'sonnet' } }, extensions: [], extensionsOnly: true as const };
    const own = { ...spec, workIn: 'worktree-from-main' as const };
    await expect(h.services.agents.spawn({ ...own, startedBy: 'agt-1' }, { byAgent: true })).rejects.toThrow(/exact list of extensions/);
    await expect(h.services.agents.spawn({ ...own, baseRef: 'main', reviewOf: 'agt-1' }, { reviewer: true })).rejects.toThrow(/exact list of extensions/);
    await expect(h.services.agents.spawn(own, { throwaway: true })).rejects.toThrow(/exact list of extensions/);
    expect(await h.call('agents.list', undefined)).toEqual([]);

    const [spawned] = await h.call('agents.spawn', spec);
    const [scheduled] = await h.services.agents.spawn({ ...own, schedule: 'sch-1' }, { schedule: true });
    const [autopilot] = await h.services.agents.spawn({ ...own, autopilot: { boardId: 'art-x', cardId: 'c_x' } }, { autopilot: true });
    // Saved with the spec, so a resumed or restarted agent keeps the limit.
    for (const agent of [spawned, scheduled, autopilot]) {
      expect(h.services.store.agents.get(agent!.id)?.spec).toMatchObject({ extensions: [], extensionsOnly: true });
    }
  });
});
