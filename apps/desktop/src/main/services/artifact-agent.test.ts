import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BOARD_PLAN_DESIGN_CHANGES_INLINE, defaultBoard, designPlannedKey, MAX_LIVE_ARTIFACT_CONVERSATIONS, type AgentSpecInput, type AgentSummary, type ArtifactMeta, type KanbanBoard, type ModelStrategy, type PermissionMode } from '@oide/protocol';
import { ArtifactAgentService, artifactAgentTitle, artifactCommitMessage, liveArtifactAgents, type ArtifactAgentDeps } from './artifact-agent.js';
import type { DesignChangesStore } from './design-changes.js';

const PROJECT = join('/work', 'site');
const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta =>
  ({ id: 'art-1', slug: 'landing', title: 'Landing', kind: 'design', projectId: 'p1', location: 'repo', version: 3, entry: 'index.html', createdAt: 0, updatedAt: 0, ...over }) as ArtifactMeta;
const agent = (over: Partial<AgentSummary> = {}): AgentSummary =>
  ({ id: 'a1', projectId: 'p1', title: 'Edit Landing', status: 'ready-for-review', artifactId: 'art-1', ...over }) as AgentSummary;

function service(opts: { meta?: ArtifactMeta; agents?: AgentSummary[]; dir?: string; changes?: number; ignored?: number; statusFails?: boolean } = {}) {
  const order: string[] = [];
  const git = {
    status: vi.fn(async () => {
      if (opts.statusFails) throw new Error('fatal: not a git repository');
      return { branch: 'main', detached: false, entries: Array.from({ length: opts.changes ?? 2 }, () => ({ kind: 'untracked' })) };
    }),
    commit: vi.fn(async (_cwd: string, o: { message: string }) => {
      order.push('commit');
      return { sha: 'abc1234', message: o.message, author: 'Me', ts: 1 };
    }),
    ignoredFiles: vi.fn(async () => opts.ignored ?? 0),
  };
  const track = vi.fn();
  const changed = vi.fn();
  const deps: ArtifactAgentDeps = {
    metaOf: () => opts.meta ?? meta(),
    agents: () => opts.agents ?? [agent()],
    spawn: async () => [],
    hasProject: (id) => id === 'p1',
    defaults: async () => ({ mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
    track,
    repo: {
      projectPath: () => PROJECT,
      dirOf: () => opts.dir ?? join(PROJECT, '.oide', 'artifacts', 'landing'),
      git,
      lock: async (_id, fn) => {
        order.push('lock');
        const out = await fn();
        order.push('unlock');
        return out;
      },
      changed,
    },
  };
  return { svc: new ArtifactAgentService(deps), git, track, changed, order };
}

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

describe('ArtifactAgentService repo state and commit', () => {
  it('reports a repo artifact folder (relative, forward slashes) with its uncommitted files', async () => {
    const { svc, git } = service({ changes: 3 });
    expect(await svc.repoState('art-1')).toEqual({ committable: true, changes: 3, folder: '.oide/artifacts/landing', branch: 'main' });
    expect(git.status).toHaveBeenCalledWith(PROJECT, ['.oide/artifacts/landing']);
    expect(git.ignoredFiles).toHaveBeenCalledWith(PROJECT, '.oide/artifacts/landing');
  });

  it('is never committable for an app-data artifact, a folder outside the project, a gitignored folder or no repository', async () => {
    expect(await service({ meta: meta({ location: 'app-data' }) }).svc.repoState('art-1')).toMatchObject({ committable: false, changes: 0 });
    const outside = service({ dir: join('/elsewhere', 'landing') });
    expect(await outside.svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/not inside its project folder/) });
    expect(outside.git.status).not.toHaveBeenCalled();
    expect(await service({ dir: PROJECT }).svc.repoState('art-1')).toMatchObject({ committable: false });
    expect(await service({ ignored: 2 }).svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/ignores 2 files/) });
    expect(await service({ statusFails: true }).svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/not a git repository/) });
    expect(await service({ meta: meta({ projectId: 'gone' }) }).svc.repoState('art-1')).toMatchObject({ committable: false });
  });

  it('commits only the folder, under the artifact lock, with the agent trailer', async () => {
    const { svc, git, track, changed, order } = service({ changes: 2 });
    const out = await svc.commit({ id: 'art-1', agentId: 'a1' });
    expect(git.commit).toHaveBeenCalledWith(PROJECT, { message: 'Update the Landing artifact', files: ['.oide/artifacts/landing'], agent: 'Edit Landing' });
    expect(order).toEqual(['lock', 'commit', 'unlock']);
    expect(out.commit.sha).toBe('abc1234');
    expect(changed).toHaveBeenCalledWith('p1');
    expect(track).toHaveBeenCalledWith('artifact_committed', { kind: 'design', files: '2-5', with_agent: true });
  });

  it('takes a message of the user, else the default one line', async () => {
    const { svc, git } = service();
    await svc.commit({ id: 'art-1', message: '  Ship the landing page  ' });
    expect(git.commit.mock.calls[0]![1]).toMatchObject({ message: 'Ship the landing page' });
    expect(git.commit.mock.calls[0]![1]).not.toHaveProperty('agent');
    expect(artifactCommitMessage({ title: 'Big\n  site' })).toBe('Update the Big site artifact');
  });

  it('refuses while an agent of the artifact works, with nothing to commit, outside a repo, and for another artifact’s agent', async () => {
    for (const status of ['running', 'queued', 'starting', 'needs-permission'] as const) {
      const { svc, git } = service({ agents: [agent({ status })] });
      expect(await code(svc.commit({ id: 'art-1' }))).toBe('busy');
      expect(git.commit).not.toHaveBeenCalled();
    }
    expect(await code(service({ changes: 0 }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ meta: meta({ location: 'app-data' }) }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ ignored: 1 }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ agents: [agent({ artifactId: 'other' })] }).svc.commit({ id: 'art-1', agentId: 'a1' }))).toBe('invalid_input');
    // An archived agent of the artifact does not hold the commit back.
    expect(await code(service({ agents: [agent({ status: 'running', archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } })] }).svc.commit({ id: 'art-1' }))).toBe('ok');
  });

  it('reports a failing git commit as git_failed and still tells Source control', async () => {
    const { svc, git, changed, track } = service();
    git.commit.mockRejectedValueOnce(new Error('pre-commit hook failed'));
    expect(await code(svc.commit({ id: 'art-1' }))).toBe('git_failed');
    expect(changed).toHaveBeenCalledWith('p1');
    expect(track).not.toHaveBeenCalled();
  });
});

describe('ArtifactAgentService.plan (Plan with an agent)', () => {
  const boardMeta = meta({ id: 'board-1', title: 'Backlog', kind: 'board', location: 'app-data', entry: 'board.json' });
  /** The design Checkout (design-1): `index.html` per version, v1 to `pages.length` (the current one). */
  const designStore = (pages: string[]): DesignChangesStore => ({
    metaOf: (id) => meta({ id, title: 'Checkout', kind: 'design', version: pages.length }),
    versions: async () => pages.map((_, i) => ({ version: i + 1, ts: Date.UTC(2026, 11, 1 + i), author: 'user', note: `Edit ${i + 1}` })),
    files: async (_id, v) => [{ path: 'index.html', size: pages[(v ?? pages.length) - 1]!.length, text: true }],
    readFile: async (_id, _path, v) => ({ encoding: 'utf8', data: pages[(v ?? pages.length) - 1]! }),
  });
  const PAGES = ['<button>Pay</button>\n<p>Total</p>\n', '<button>Pay now</button>\n<p>Total</p>\n', '<button>Pay now</button>\n<p>Total due</p>\n'];

  function planner(opts: { coveredTotal?: number; agents?: AgentSummary[]; board?: KanbanBoard; mode?: 'default' | 'bypassPermissions'; pages?: string[]; accountId?: string } = {}) {
    const project = mkdtempSync(join(tmpdir(), 'oide-plan-svc-'));
    const order: string[] = [];
    const spawn = vi.fn(async (spec: AgentSpecInput) => {
      order.push('spawn');
      return [agent({ id: 'planner', title: spec.title, artifactId: 'board-1', boardPlan: true })];
    });
    const track = vi.fn();
    const kv = new Map<string, unknown>();
    const writeScratch = vi.fn(async (_agentId: string, _name: string, _text: string) => void order.push('write'));
    const pages = opts.pages ?? PAGES;
    const svc = new ArtifactAgentService({
      metaOf: (id) =>
        id === 'doc-1' ? meta({ id: 'doc-1', title: 'SSO notes', kind: 'doc' }) : id === 'design-1' ? meta({ id: 'design-1', title: 'Checkout', kind: 'design', version: pages.length }) : boardMeta,
      agents: () => opts.agents ?? [],
      spawn,
      hasProject: (id) => id === 'p1',
      defaults: async () => ({ mode: opts.mode ?? 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...(opts.accountId ? { accountId: opts.accountId } : {}) }),
      track,
      plan: {
        readBoard: async () => ({ board: opts.board ?? defaultBoard() }),
        projectPath: () => project,
        designCards: async (id) =>
          id === 'design-1'
            ? { cards: [{ boardId: 'board-1', boardTitle: 'Backlog', cardId: 'c_cart', cardTitle: 'Build the cart', column: 'Shipped', done: true }], total: opts.coveredTotal ?? 1, done: 1 }
            : { cards: [], total: 0, done: 0 },
        designs: designStore(pages),
        kv: { get: (k) => kv.get(k), set: (k, v) => void kv.set(k, v) },
        writeScratch,
      },
    });
    return { svc, spawn, order, track, project, kv, writeScratch };
  }

  it('starts the board agent in planning mode with the brief, the context inside the project, never in Bypass', async () => {
    const { svc, spawn, track, project } = planner({ mode: 'bypassPermissions' });
    await svc.plan({ id: 'board-1', goal: 'Add SSO', context: [{ kind: 'file', path: 'src/auth.ts' }, { kind: 'artifact', id: 'doc-1', title: 'x' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec).toMatchObject({ projectId: 'p1', title: 'Plan: Add SSO', workIn: 'artifact-folder', artifactId: 'board-1', boardPlan: true, mode: 'auto' });
    expect(spec.goal).toMatch(/Plan this goal into cards on the oIDE kanban board "Backlog" \(board id board-1\)/);
    expect(spec.goal).toMatch(/## The goal\n\nAdd SSO/);
    expect(spec.goal).toMatch(/into "Proposed"/);
    expect(spec.goal).toMatch(/never into "Approved"/);
    expect(spec.goal).toContain('## Acceptance criteria');
    expect(spec.goal).toMatch(/Priority \(P0, P1, P2, P3\) and Effort \(S, M, L\)/);
    expect(spec.context).toEqual([
      { kind: 'file', path: join(realpathSync(project), 'src', 'auth.ts'), title: 'src/auth.ts' },
      { kind: 'artifact', id: 'doc-1', title: 'SSO notes' },
    ]);
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '2-5', source: 'header', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' });
    // No images: no attachments and no line about screenshots.
    expect(spec).not.toHaveProperty('attachments');
    expect(spec.goal).not.toMatch(/screenshot/);
  });

  it('starts on the "Default for new agents" account the defaults give, and on none without one', async () => {
    const work = planner({ accountId: 'acc-work01' });
    await work.svc.plan({ id: 'board-1', goal: 'Add SSO' });
    expect(work.spawn.mock.calls[0]![0].accountId).toBe('acc-work01');
    const own = planner();
    await own.svc.plan({ id: 'board-1', goal: 'Add SSO' });
    expect(own.spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
    // A "Your models" model picked for the planner has no Claude plan: no account.
    const custom = planner({ accountId: 'acc-work01' });
    await custom.svc.plan({ id: 'board-1', goal: 'Add SSO', model: { model: 'custom:local1' } });
    expect(custom.spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
  });

  it("runs the planner on the model picked in Plan with an agent instead of the project's strategy, and says which family", async () => {
    const { svc, spawn, track } = planner();
    await svc.plan({ id: 'board-1', goal: 'Add SSO', context: [], model: { model: 'claude-haiku-5-5', effort: 'low' } });
    expect(spawn.mock.calls[0]![0].strategy).toEqual({ kind: 'single', lead: { model: 'claude-haiku-5-5', effort: 'low' } });
    expect(track).toHaveBeenCalledWith('board_plan_started', expect.objectContaining({ model: 'haiku' }));
  });

  it("from a design's Plan the build…: the brief asks to link the design on the cards that build it", async () => {
    const { svc, spawn, track } = planner();
    await svc.plan({ id: 'board-1', goal: 'Build the design Checkout', source: 'design', context: [{ kind: 'artifact', id: 'design-1', title: 'old title' }, { kind: 'artifact', id: 'doc-1', title: 'x' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec.context).toEqual([
      { kind: 'artifact', id: 'design-1', title: 'Checkout' },
      { kind: 'artifact', id: 'doc-1', title: 'SSO notes' },
    ]);
    // Only the design, under its current title; the doc is context but not a design to link.
    expect(spec.goal).toContain(`The goal's context has a design: "Checkout" (artifact id design-1). Set designs on every card`);
    expect(spec.goal).not.toContain('doc-1');
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '2-5', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' });
  });

  it("Plan only what's not covered: the brief lists the cards that already link the design", async () => {
    const { svc, spawn, track } = planner();
    await svc.plan({ id: 'board-1', goal: 'Build what Checkout still needs', source: 'design', covered: 'missing', context: [{ kind: 'artifact', id: 'design-1', title: 'Checkout' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec.goal).toContain('## Already on cards');
    expect(spec.goal).toContain('The design "Checkout" is already on this card (1 of 1 done):');
    expect(spec.goal).toContain('- "Build the cart" (card id c_cart on the board "Backlog", board id board-1; in Shipped, done)');
    expect(spec.goal).toContain('Plan only what these cards do not cover');
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'missing', model: 'default' });
  });

  it("Plan only what's not covered past the 50-card list: the brief gives the real count and says where the rest are", async () => {
    const { svc, spawn } = planner({ coveredTotal: 60 });
    await svc.plan({ id: 'board-1', goal: 'Build what Checkout still needs', source: 'design', covered: 'missing', context: [{ kind: 'artifact', id: 'design-1', title: 'Checkout' }] });
    const goal = spawn.mock.calls[0]![0].goal;
    expect(goal).toContain('The design "Checkout" is already on 60 cards (1 of 60 done); the first 1:');
    expect(goal).toContain('- and 59 more: find them with board_read');
  });

  it('Plan the whole design again: no Already on cards section', async () => {
    const { svc, spawn, track } = planner();
    await svc.plan({ id: 'board-1', goal: 'Build the design Checkout', source: 'design', covered: 'all', context: [{ kind: 'artifact', id: 'design-1', title: 'Checkout' }] });
    expect(spawn.mock.calls[0]![0].goal).not.toContain('Already on cards');
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '0', design_since: 'none', covered: 'all', model: 'default' });
  });

  describe('planning a design again (designSince)', () => {
    const designCtx = [{ kind: 'artifact' as const, id: 'design-1', title: 'Checkout' }];

    it('puts the change list since that version in the brief and records the version planned', async () => {
      const { svc, spawn, track, kv, writeScratch } = planner();
      const before = Date.now();
      await svc.plan({ id: 'board-1', goal: 'Build the design Checkout', source: 'design', context: designCtx, designSince: [{ id: 'design-1', version: 1 }], designSinceChoice: 'last_planned' });
      const goal = spawn.mock.calls[0]![0].goal;
      expect(goal).toContain('## What changed in the design');
      expect(goal).toContain('The design "Checkout" changed from v1 to v3 since it was last planned. Every change below must end up in a card');
      // The list itself: the summary, the notes and the line diff.
      expect(goal).toContain('v1 → v3: 2 versions, 1 file changed');
      expect(goal).toContain('Edit 2');
      expect(goal).toContain('+ <button>Pay now</button>');
      expect(goal).toContain('+ <p>Total due</p>');
      expect(goal).toContain('Then a "Design changes" list');
      expect(writeScratch).not.toHaveBeenCalled();
      expect(track).toHaveBeenCalledWith('board_plan_started', { context: '1', source: 'design', images: '0', alongside: '0', design_changes: '1', design_since: 'last_planned', covered: 'none', model: 'default' });
      const rec = kv.get(designPlannedKey('design-1')) as { version: number; boardId: string; at: number };
      expect(rec).toMatchObject({ version: 3, boardId: 'board-1' });
      expect(rec.at).toBeGreaterThanOrEqual(before);
      expect(svc.designPlanned('design-1')).toEqual(rec);
    });

    it('records the version planned whenever a design is in the context, and none before', async () => {
      const { svc, kv } = planner();
      expect(svc.designPlanned('design-1')).toBeNull();
      await svc.plan({ id: 'board-1', goal: 'Build it', context: designCtx });
      expect(kv.get(designPlannedKey('design-1'))).toMatchObject({ version: 3, boardId: 'board-1' });
      // A plan without a design records nothing.
      const other = planner();
      await other.svc.plan({ id: 'board-1', goal: 'Add SSO' });
      expect(other.kv.size).toBe(0);
    });

    it('writes the full list to the planning agent folder over the cap, and gives only its outline inline', async () => {
      const long = Array.from({ length: 2000 }, (_, i) => `<li class="row-${i}">Item ${i} of the long list</li>`).join('\n');
      const { svc, spawn, writeScratch, order, track } = planner({ pages: ['<ul></ul>\n', `<ul>\n${long}\n</ul>\n`] });
      await svc.plan({ id: 'board-1', goal: 'Build it', context: designCtx, designSince: [{ id: 'design-1', version: 1 }] });
      const goal = spawn.mock.calls[0]![0].goal;
      expect(writeScratch).toHaveBeenCalledTimes(1);
      const [agentId, name, text] = writeScratch.mock.calls[0]!;
      expect(agentId).toBe('planner');
      expect(name).toBe('design-changes-design-1.md');
      expect(text.length).toBeGreaterThan(BOARD_PLAN_DESIGN_CHANGES_INLINE);
      expect(text).toContain('+ <li class="row-1999">Item 1999 of the long list</li>');
      // Written once the agent exists (its folder is named after it), before plan() returns.
      expect(order).toEqual(['spawn', 'write']);
      expect(goal).toContain('oIDE wrote it to `design-changes-design-1.md` in your working folder');
      expect(goal).toContain('v1 → v2: 1 version, 1 file changed');
      expect(goal).toContain('`index.html`: changed');
      expect(goal).not.toContain('row-1999');
      expect(goal.length).toBeLessThan(BOARD_PLAN_DESIGN_CHANGES_INLINE);
      expect(track).toHaveBeenCalledWith('board_plan_started', expect.objectContaining({ design_changes: '1', design_since: 'none' }));
    });

    it('refuses a design that is not in the context, or an unknown version, before starting anything', async () => {
      const { svc, spawn, kv } = planner();
      await expect(code(svc.plan({ id: 'board-1', goal: 'x', designSince: [{ id: 'design-1', version: 1 }] }))).resolves.toBe('invalid_input');
      await expect(code(svc.plan({ id: 'board-1', goal: 'x', context: designCtx, designSince: [{ id: 'design-1', version: 9 }] }))).resolves.toBe('invalid_input');
      await expect(
        code(svc.plan({ id: 'board-1', goal: 'x', context: designCtx, designSince: [{ id: 'design-1', version: 1 }, { id: 'design-1', version: 2 }] })),
      ).resolves.toBe('invalid_input');
      expect(spawn).not.toHaveBeenCalled();
      expect(kv.size).toBe(0);
    });

    it('lists nothing for a design already at that version', async () => {
      const { svc, spawn, track } = planner();
      await svc.plan({ id: 'board-1', goal: 'x', context: designCtx, designSince: [{ id: 'design-1', version: 3 }] });
      expect(spawn.mock.calls[0]![0].goal).not.toContain('What changed in the design');
      expect(track).toHaveBeenCalledWith('board_plan_started', expect.objectContaining({ design_changes: '0', design_since: 'none' }));
    });
  });

  it('sends screenshots attached to the goal with the first message, and tells the planner to use them', async () => {
    const { svc, spawn, track } = planner();
    const image = { kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'iVBORw0KGgoAAAAN', name: 'layout.png' };
    await svc.plan({ id: 'board-1', goal: 'Fix the layout', attachments: [image, { ...image, name: 'error.png' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec.attachments).toEqual([image, { ...image, name: 'error.png' }]);
    expect(spec.goal).toContain('The person attached 2 screenshots with the goal');
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '0', source: 'header', images: '2-5', alongside: '0', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' });
  });

  it('refuses files outside the project, a board with no plan column and other kinds', async () => {
    const outside = planner();
    await expect(code(outside.svc.plan({ id: 'board-1', goal: 'x', context: [{ kind: 'file', path: '../secrets.txt' }] }))).resolves.toBe('invalid_input');
    await expect(code(outside.svc.plan({ id: 'board-1', goal: 'x', context: [{ kind: 'file', path: join(outside.project, 'a.ts') }] }))).resolves.toBe('invalid_input');
    expect(outside.spawn).not.toHaveBeenCalled();
    const b = defaultBoard();
    const allRoles = { ...b, columns: b.columns.filter((c) => c.name === 'Approved' || c.name === 'Shipped') };
    allRoles.roles = { queue: allRoles.columns[0]!.id, done: [allRoles.columns[1]!.id] };
    const noColumn = planner({ board: allRoles, agents: [agent({ artifactId: 'board-1', status: 'ready-for-review' })] });
    await expect(code(noColumn.svc.plan({ id: 'board-1', goal: 'x' }))).resolves.toBe('conflict');
    expect(noColumn.spawn).not.toHaveBeenCalled();
  });

  it('starts alongside an idle or a working conversation: nothing is stopped or ended, no busy', async () => {
    for (const status of ['ready-for-review', 'running', 'needs-permission'] as const) {
      const { svc, spawn, order, track } = planner({ agents: [agent({ id: 'chat', artifactId: 'board-1', title: 'Add a Shipped column', status })] });
      const out = await svc.plan({ id: 'board-1', goal: 'Add SSO' });
      expect(out.id).toBe('planner');
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['spawn']);
      expect(track).toHaveBeenCalledWith('board_plan_started', { context: '0', source: 'header', images: '0', alongside: '1', design_changes: '0', design_since: 'none', covered: 'none', model: 'default' });
    }
  });

  it(`refuses a plan with busy at ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations, naming the cap and one to end`, async () => {
    const live = [
      agent({ id: 'c1', artifactId: 'board-1', title: 'Oldest chat', status: 'running', createdAt: 1 }),
      agent({ id: 'c2', artifactId: 'board-1', title: 'Idle chat', status: 'ready-for-review', createdAt: 2 }),
      agent({ id: 'c3', artifactId: 'board-1', title: 'Plan: SSO', status: 'running', createdAt: 3 }),
      // Ended ones and other artifacts' do not count.
      agent({ id: 'old', artifactId: 'board-1', archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } }),
      agent({ id: 'x', artifactId: 'other' }),
    ];
    const { svc, spawn } = planner({ agents: live });
    const err = await svc.plan({ id: 'board-1', goal: 'Add SSO' }).then(
      () => undefined,
      (e: Error & { code?: string }) => e,
    );
    expect(err?.code).toBe('busy');
    expect(err?.message).toMatch(/already has 3 live conversations/);
    expect(err?.message).toMatch(/"Idle chat"/);
    expect(err?.message).toMatch(/the × on its tab/);
    expect(spawn).not.toHaveBeenCalled();
    // Two live: a third plan starts.
    await expect(code(planner({ agents: live.slice(1) }).svc.plan({ id: 'board-1', goal: 'Add SSO' }))).resolves.toBe('ok');
  });
});

describe('ArtifactAgentService.triage (Autopilot triage, ADR 0057)', () => {
  const boardMeta = meta({ id: 'board-1', title: 'Backlog', kind: 'board', location: 'app-data', entry: 'board.json' });

  function triager(opts: { agents?: AgentSummary[]; mode?: PermissionMode; board?: KanbanBoard; strategy?: ModelStrategy; accountId?: string } = {}) {
    const board = opts.board ?? defaultBoard();
    const spawn = vi.fn(async (spec: AgentSpecInput) => [agent({ id: 'triage-1', title: spec.title, artifactId: 'board-1', boardTriage: true })]);
    const send = vi.fn(async (_agentId: string, _text: string) => undefined);
    const plainSpawn = vi.fn(async () => []);
    const track = vi.fn();
    const svc = new ArtifactAgentService({
      metaOf: () => boardMeta,
      agents: () => opts.agents ?? [],
      spawn: plainSpawn,
      hasProject: (id) => id === 'p1',
      defaults: async () => ({ mode: opts.mode ?? 'acceptEdits', strategy: opts.strategy ?? { kind: 'single', lead: { model: 'sonnet' } }, ...(opts.accountId ? { accountId: opts.accountId } : {}) }),
      track,
      plan: { readBoard: async () => ({ board }), projectPath: () => PROJECT },
      triage: { spawn, send },
    });
    return { svc, spawn, send, plainSpawn, track };
  }

  it("starts the board's artifact agent in triage mode with the brief, the project's strategy and default mode", async () => {
    const strategy: ModelStrategy = { kind: 'subagent-model', lead: { model: 'opus' }, subagents: { model: 'haiku' } };
    const { svc, spawn, plainSpawn, track } = triager({ strategy });
    const out = await svc.triage({ boardId: 'board-1', cardIds: ['c_a', 'c_b', 'c_a', 'c_c'] });
    expect(out).toMatchObject({ status: 'started', agent: { id: 'triage-1' } });
    // Only through the triage spawn (`boardTriage: true` in AgentsService.spawn), never the Agent panel's.
    expect(plainSpawn).not.toHaveBeenCalled();
    const spec = spawn.mock.calls[0]![0];
    expect(spec).toMatchObject({ projectId: 'p1', title: 'Triage: 3 approved cards', workIn: 'artifact-folder', artifactId: 'board-1', boardTriage: true, mode: 'acceptEdits', strategy, techniques: [], extensions: [], context: [] });
    expect(spec).not.toHaveProperty('provider');
    expect(spec).not.toHaveProperty('boardPlan');
    for (const id of ['c_a', 'c_b', 'c_c']) expect(spec.goal).toContain(`card id ${id}`);
    expect(spec.goal).toContain(PROJECT);
    expect(spec.goal).toContain('triage_card');
    expect(track).toHaveBeenCalledWith('board_triage_started', { scope: 'approved', cards: '2-5', round: 'first', outcome: 'started', alongside: '0' });
    // Main's own record of the round: the board rights and triage_card reach only these cards.
    expect(svc.triageRoundOf('triage-1')).toEqual({ scope: 'approved', cardIds: ['c_a', 'c_b', 'c_c'] });
    expect(svc.triageRoundOf('other')).toBeUndefined();
  });

  it('starts on the given account, on the default for new agents without one, and on none with a custom: lead', async () => {
    const accountFor = async (input: { accountId?: string }, opts: Parameters<typeof triager>[0] = {}) => {
      const { svc, spawn } = triager({ accountId: 'acc-work01', ...opts });
      await svc.triage({ boardId: 'board-1', cardIds: ['c_a'], ...input });
      const spec = spawn.mock.calls[0]![0];
      return 'accountId' in spec ? spec.accountId : 'none';
    };
    expect(await accountFor({ accountId: 'acc-other1' })).toBe('acc-other1');
    expect(await accountFor({})).toBe('acc-work01');
    // `default` is the default account itself, also when another one is the default for new agents.
    expect(await accountFor({ accountId: 'default' })).toBe('none');
    const strategy: ModelStrategy = { kind: 'single', lead: { model: 'custom:local1' } };
    expect(await accountFor({ accountId: 'acc-other1' }, { strategy })).toBe('none');
  });

  it("takes over the round of the board's earlier approved conversation, which may then change no card", async () => {
    const agents = [agent({ id: 'triage-0', artifactId: 'board-1', boardTriage: true, status: 'done' })];
    const { svc } = triager({ agents });
    await svc.sendTriageRound('triage-0', ['c_a', 'c_b']);
    agents[0]!.status = 'rate-limited';
    await svc.triage({ boardId: 'board-1', cardIds: ['c_b'] });
    expect(svc.triageRoundOf('triage-0')).toEqual({ scope: 'approved', cardIds: [] });
    expect(svc.triageRoundOf('triage-1')).toEqual({ scope: 'approved', cardIds: ['c_b'] });
  });

  it('caps the mode at Auto: never Bypass', async () => {
    const { svc, spawn } = triager({ mode: 'bypassPermissions' });
    await svc.triage({ boardId: 'board-1', cardIds: ['c_a'] });
    expect(spawn.mock.calls[0]![0]).toMatchObject({ mode: 'auto', title: 'Triage: 1 approved card' });
    const auto = triager({ mode: 'auto' });
    await auto.svc.triage({ boardId: 'board-1', cardIds: ['c_a'] });
    expect(auto.spawn.mock.calls[0]![0].mode).toBe('auto');
  });

  it("returns busy at the board's live-conversation cap, and starts nothing", async () => {
    const live = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS }, (_, i) => agent({ id: `c${i}`, artifactId: 'board-1', createdAt: i, status: 'running' }));
    const { svc, spawn, track } = triager({ agents: live });
    await expect(svc.triage({ boardId: 'board-1', cardIds: ['c_a'] })).resolves.toEqual({ status: 'busy' });
    expect(spawn).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('board_triage_started', { scope: 'approved', cards: '1', round: 'first', outcome: 'busy', alongside: '2-5' });
    // One below the cap (an archived one does not count): it starts.
    const room = triager({ agents: [...live.slice(1), agent({ id: 'old', artifactId: 'board-1', archived: { reason: 'completed', at: 1 } as never })] });
    await expect(room.svc.triage({ boardId: 'board-1', cardIds: ['c_a'] })).resolves.toMatchObject({ status: 'started' });
  });

  it('refuses an empty round and an artifact that is not a board', async () => {
    const { svc } = triager();
    await expect(code(svc.triage({ boardId: 'board-1', cardIds: [] }))).resolves.toBe('invalid_input');
    const design = new ArtifactAgentService({
      metaOf: () => meta(),
      agents: () => [],
      spawn: async () => [],
      hasProject: () => true,
      defaults: async () => ({ mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
      plan: { readBoard: async () => ({ board: defaultBoard() }), projectPath: () => PROJECT },
      triage: { spawn: async () => [], send: async () => undefined },
    });
    await expect(code(design.triage({ boardId: 'art-1', cardIds: ['c_a'] }))).resolves.toBe('invalid_input');
  });

  it('sendTriageRound sends the next round to the live triage agent', async () => {
    const triage = agent({ id: 'triage-1', artifactId: 'board-1', boardTriage: true, status: 'done' });
    const { svc, send, spawn, track } = triager({ agents: [triage] });
    await svc.sendTriageRound('triage-1', ['c_d', 'c_e']);
    expect(spawn).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    const [to, text] = send.mock.calls[0]!;
    expect(to).toBe('triage-1');
    expect(text).toMatch(/^Next triage round: 2 more approved cards/);
    expect(text).toContain('card id c_d');
    expect(text).toContain('card id c_e');
    expect(track).toHaveBeenCalledWith('board_triage_started', { scope: 'approved', cards: '2-5', round: 'next', outcome: 'started', alongside: '0' });
    // The next round replaces the last one in main's record.
    expect(svc.triageRoundOf('triage-1')).toEqual({ scope: 'approved', cardIds: ['c_d', 'c_e'] });
  });

  it('sendTriageRound refuses an agent that is gone, archived or not a triage agent', async () => {
    const { svc, send } = triager({
      agents: [
        agent({ id: 'gone', artifactId: 'board-1', boardTriage: true, archived: { reason: 'completed', at: 1 } as never }),
        agent({ id: 'chat', artifactId: 'board-1' }),
      ],
    });
    await expect(code(svc.sendTriageRound('nope', ['c_a']))).resolves.toBe('not_found');
    await expect(code(svc.sendTriageRound('gone', ['c_a']))).resolves.toBe('not_found');
    await expect(code(svc.sendTriageRound('chat', ['c_a']))).resolves.toBe('invalid_input');
    expect(send).not.toHaveBeenCalled();
    for (const id of ['nope', 'gone', 'chat']) expect(svc.triageRoundOf(id)).toBeUndefined();
  });
});

describe('ArtifactAgentService.triageProposed (Start triage, ADR 0057 amendment 2026-12-21)', () => {
  const boardMeta = meta({ id: 'board-1', title: 'Backlog', kind: 'board', location: 'app-data', entry: 'board.json' });

  /**
   * A board whose plan column is renamed ("Ideas") and not first: the queue comes first. Two cards wait in Ideas
   * (with an approved and an in-progress card around them).
   */
  function ideasBoard(cards: 'some' | 'none' = 'some'): KanbanBoard {
    const b = defaultBoard();
    const [proposed, approved, ...rest] = b.columns as [KanbanBoard['columns'][number], KanbanBoard['columns'][number], ...KanbanBoard['columns']];
    const ideas = { ...proposed, name: 'Ideas' };
    const card = (id: string, column: string) => ({ id, title: `Card ${id}`, body: '', column, props: {}, comments: [], createdAt: 0, updatedAt: 0 }) as unknown as KanbanBoard['cards'][number];
    return {
      ...b,
      columns: [approved, ideas, ...rest],
      cards: cards === 'none' ? [card('c_q', approved.id)] : [card('c_q', approved.id), card('c_i1', ideas.id), card('c_w', rest[0]!.id), card('c_i2', ideas.id)],
    };
  }

  function proposer(opts: { agents?: AgentSummary[]; mode?: PermissionMode; board?: KanbanBoard; hasProject?: boolean; projectPath?: string; metaOf?: ArtifactMeta } = {}) {
    const board = opts.board ?? ideasBoard();
    const spawn = vi.fn(async (spec: AgentSpecInput) => [agent({ id: 'triage-p', title: spec.title, artifactId: 'board-1', boardTriage: true })]);
    const plainSpawn = vi.fn(async () => []);
    const track = vi.fn();
    const svc = new ArtifactAgentService({
      metaOf: () => opts.metaOf ?? boardMeta,
      agents: () => opts.agents ?? [],
      spawn: plainSpawn,
      hasProject: (id) => opts.hasProject !== false && id === 'p1',
      defaults: async () => ({ mode: opts.mode ?? 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
      track,
      plan: { readBoard: async () => ({ board }), projectPath: () => ('projectPath' in opts ? opts.projectPath : PROJECT) },
      triage: { spawn, send: async () => undefined },
    });
    return { svc, spawn, plainSpawn, track };
  }

  it("starts the board's triage agent on exactly the plan column's cards, in the artifact folder, with the proposed brief", async () => {
    const { svc, spawn, plainSpawn, track } = proposer();
    const out = await svc.triageProposed({ id: 'board-1' });
    expect(out).toMatchObject({ id: 'triage-p' });
    expect(plainSpawn).not.toHaveBeenCalled();
    const spec = spawn.mock.calls[0]![0];
    expect(spec).toMatchObject({ projectId: 'p1', title: 'Triage: 2 proposed cards', workIn: 'artifact-folder', artifactId: 'board-1', boardTriage: true, mode: 'acceptEdits', techniques: [], extensions: [], context: [] });
    expect(spec).not.toHaveProperty('provider');
    expect(spec).not.toHaveProperty('boardPlan');
    expect(spec.goal).toMatch(/^Triage these 2 proposed cards waiting in "Ideas"/);
    expect(spec.goal).toContain('card id c_i1');
    expect(spec.goal).toContain('card id c_i2');
    for (const id of ['c_q', 'c_w']) expect(spec.goal).not.toContain(`card id ${id}`);
    // Main's own record of the round: the plan column's cards, in board order, as a proposed round.
    expect(svc.triageRoundOf('triage-p')).toEqual({ scope: 'proposed', cardIds: ['c_i1', 'c_i2'] });
    expect(track).toHaveBeenCalledWith('board_triage_started', { scope: 'proposed', cards: '2-5', round: 'first', outcome: 'started', alongside: '0' });
  });

  it('caps the mode at Auto: never Bypass; one card is "Triage: 1 proposed card"', async () => {
    const board = ideasBoard();
    board.cards = board.cards.filter((c) => c.id !== 'c_i2');
    const { svc, spawn } = proposer({ mode: 'bypassPermissions', board });
    await svc.triageProposed({ id: 'board-1' });
    expect(spawn.mock.calls[0]![0]).toMatchObject({ mode: 'auto', title: 'Triage: 1 proposed card' });
  });

  it('refuses an empty plan column or none with conflict, naming the column, and starts nothing', async () => {
    const empty = proposer({ board: ideasBoard('none') });
    await expect(empty.svc.triageProposed({ id: 'board-1' })).rejects.toMatchObject({ code: 'conflict', message: 'Nothing to triage in Ideas.' });
    const b = defaultBoard();
    const noPlan = proposer({ board: { ...b, columns: b.columns.filter((c) => c.id === b.roles!.queue || b.roles!.done!.includes(c.id)) } });
    await expect(code(noPlan.svc.triageProposed({ id: 'board-1' }))).resolves.toBe('conflict');
    expect(empty.spawn).not.toHaveBeenCalled();
    expect(noPlan.spawn).not.toHaveBeenCalled();
  });

  it('refuses without an open project (needs_project), and a non-board (invalid_input)', async () => {
    await expect(code(proposer({ hasProject: false }).svc.triageProposed({ id: 'board-1' }))).resolves.toBe('needs_project');
    await expect(code(proposer({ projectPath: undefined }).svc.triageProposed({ id: 'board-1' }))).resolves.toBe('needs_project');
    await expect(code(proposer({ metaOf: meta() }).svc.triageProposed({ id: 'art-1' }))).resolves.toBe('invalid_input');
  });

  it('refuses with busy while a proposed triage is live on the board, naming it; an approved triage alongside does not block', async () => {
    const live: AgentSummary[] = [];
    const p = proposer({ agents: live });
    const first = await p.svc.triageProposed({ id: 'board-1' });
    live.push({ ...first, createdAt: 1 });
    await expect(p.svc.triageProposed({ id: 'board-1' })).rejects.toMatchObject({ code: 'busy', message: expect.stringMatching(/^"Triage: 2 proposed cards" is already triaging the proposed cards of Backlog/) });
    expect(p.spawn).toHaveBeenCalledTimes(1);
    // Autopilot never hands approved cards to it.
    await expect(code(p.svc.sendTriageRound(first.id, ['c_q']))).resolves.toBe('conflict');
    // Archived: it no longer blocks.
    live[0] = { ...live[0]!, archived: { reason: 'completed', at: 2 } as never };
    await expect(p.svc.triageProposed({ id: 'board-1' })).resolves.toMatchObject({ id: 'triage-p' });
  });

  it(`refuses with busy at ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations`, async () => {
    const live = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS }, (_, i) => agent({ id: `c${i}`, artifactId: 'board-1', createdAt: i, status: 'running' }));
    const p = proposer({ agents: live });
    await expect(code(p.svc.triageProposed({ id: 'board-1' }))).resolves.toBe('busy');
    expect(p.spawn).not.toHaveBeenCalled();
  });
});

describe('ArtifactAgentService.start (the Agent panel)', () => {
  function starter(agents: AgentSummary[], accountId?: string, strategy: ModelStrategy = { kind: 'single', lead: { model: 'sonnet' } }) {
    const spawn = vi.fn(async (spec: AgentSpecInput) => [agent({ id: 'new', title: spec.title })]);
    const track = vi.fn();
    const svc = new ArtifactAgentService({
      metaOf: () => meta(),
      agents: () => agents,
      spawn,
      hasProject: (id) => id === 'p1',
      defaults: async () => ({ mode: 'auto', strategy, ...(accountId ? { accountId } : {}) }),
      track,
    });
    return { svc, spawn, track };
  }

  it('starts a new conversation alongside a live one (idle or working)', async () => {
    for (const status of ['ready-for-review', 'running'] as const) {
      const { svc, spawn, track } = starter([agent({ id: 'chat', status })]);
      const out = await svc.start({ id: 'art-1', text: 'Make the header blue' });
      expect(out.id).toBe('new');
      expect(spawn.mock.calls[0]![0]).toMatchObject({ title: 'Make the header blue', artifactId: 'art-1', workIn: 'artifact-folder' });
      expect(track).toHaveBeenCalledWith('artifact_agent_started', { kind: 'design', mode: 'auto', alongside: '1' });
    }
  });

  it('starts on the "Default for new agents" account the defaults give; none without one, nor on another CLI or a custom model', async () => {
    const work = starter([], 'acc-work01');
    await work.svc.start({ id: 'art-1', text: 'Make the header blue' });
    expect(work.spawn.mock.calls[0]![0].accountId).toBe('acc-work01');
    const own = starter([]);
    await own.svc.start({ id: 'art-1', text: 'Make the header blue' });
    expect(own.spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
    const codex = starter([], 'acc-work01');
    await codex.svc.start({ id: 'art-1', text: 'Make the header blue', provider: 'codex' });
    expect(codex.spawn.mock.calls[0]![0]).toMatchObject({ provider: 'codex' });
    expect(codex.spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
    const custom = starter([], 'acc-work01');
    await custom.svc.start({ id: 'art-1', text: 'Make the header blue', model: { model: 'custom:local1' } });
    expect(custom.spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
  });

  describe("the project's model strategy, with the panel's model as its lead", () => {
    const ROUTED: ModelStrategy = { kind: 'routed', lead: { model: 'claude-opus-5-5' }, simple: { model: 'claude-haiku-5-5' }, standard: { model: 'claude-sonnet-5-5' }, complex: { model: 'claude-opus-5-5' } };
    const SUBAGENT: ModelStrategy = { kind: 'subagent-model', lead: { model: 'claude-opus-5-5' }, subagents: { model: 'claude-sonnet-5-5' } };
    const picked = { model: 'claude-sonnet-5-5', effort: 'high' } as const;
    const strategyOf = async (strategy: ModelStrategy, input: Partial<Parameters<ArtifactAgentService['start']>[0]>) => {
      const { svc, spawn } = starter([], undefined, strategy);
      await svc.start({ id: 'art-1', text: 'Make the header blue', ...input });
      return spawn.mock.calls[0]![0].strategy;
    };

    it('keeps a routed preset (its three subagents) and replaces only the lead', async () => {
      expect(await strategyOf(ROUTED, { model: picked })).toEqual({ ...ROUTED, lead: picked });
    });

    it('keeps a subagent-model preset and replaces only the lead', async () => {
      expect(await strategyOf(SUBAGENT, { model: picked })).toEqual({ kind: 'subagent-model', lead: picked, subagents: { model: 'claude-sonnet-5-5' } });
    });

    it("runs on the project's strategy as it is when no model is given", async () => {
      expect(await strategyOf(ROUTED, {})).toEqual(ROUTED);
    });

    it('uses one model on Codex and Antigravity (their launches take no other strategy)', async () => {
      for (const provider of ['codex', 'antigravity'] as const) {
        expect(await strategyOf(ROUTED, { provider, model: { model: 'gpt-5' } })).toEqual({ kind: 'single', lead: { model: 'gpt-5' } });
      }
    });

    it('uses one model for a custom lead ("Your models": Claude subagent models would not resolve at its endpoint)', async () => {
      expect(await strategyOf(ROUTED, { model: { model: 'custom:local1' } })).toEqual({ kind: 'single', lead: { model: 'custom:local1' } });
    });

    it("runs on the preset the panel picked (strategy), over the project's strategy and the model", async () => {
      expect(await strategyOf(ROUTED, { strategy: SUBAGENT, model: picked })).toEqual(SUBAGENT);
      const quality: ModelStrategy = { kind: 'single', lead: { model: 'claude-opus-5-5', effort: 'high' } };
      expect(await strategyOf(ROUTED, { strategy: quality })).toEqual(quality);
      expect(await strategyOf(SUBAGENT, { strategy: ROUTED })).toEqual(ROUTED);
    });

    it('runs a picked preset under a custom lead on that one model', async () => {
      expect(await strategyOf(ROUTED, { strategy: { ...SUBAGENT, lead: { model: 'custom:local1' } } })).toEqual({ kind: 'single', lead: { model: 'custom:local1' } });
    });

    it('refuses a preset with subagents on Codex and Antigravity (invalid_input), and takes a single one', async () => {
      for (const provider of ['codex', 'antigravity'] as const) {
        for (const strategy of [ROUTED, SUBAGENT]) {
          const { svc, spawn } = starter([], undefined, ROUTED);
          await expect(svc.start({ id: 'art-1', text: 'Make the header blue', provider, strategy })).rejects.toMatchObject({ code: 'invalid_input' });
          expect(spawn).not.toHaveBeenCalled();
        }
        expect(await strategyOf(ROUTED, { provider, strategy: { kind: 'single', lead: { model: 'gpt-5' } } })).toEqual({ kind: 'single', lead: { model: 'gpt-5' } });
      }
    });
  });

  it(`is refused with busy at ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations`, async () => {
    const live = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS }, (_, i) => agent({ id: `c${i}`, title: `Chat ${i}`, status: 'running', createdAt: i }));
    const { svc, spawn } = starter(live);
    await expect(svc.start({ id: 'art-1', text: 'x' })).rejects.toMatchObject({ code: 'busy', message: expect.stringMatching(/already has 3 live conversations.*"Chat 0"/) });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a video export session of the design does not use up one of its live conversations (ADR 0052)', async () => {
    const chats = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS - 1 }, (_, i) => agent({ id: `c${i}`, title: `Chat ${i}`, status: 'running', createdAt: i }));
    const video = agent({ id: 'v1', title: 'Video of Landing', status: 'running', purpose: 'video-export', workIn: 'artifact-folder', createdAt: 9 });
    expect(liveArtifactAgents([...chats, video], 'art-1').map((a) => a.id)).toEqual(['c1', 'c0']);
    const { svc, spawn } = starter([...chats, video]);
    await expect(svc.start({ id: 'art-1', text: 'One more' })).resolves.toMatchObject({ id: 'new' });
    expect(spawn).toHaveBeenCalledTimes(1);
    // With the cap reached by real conversations, the video session is not the one named to end.
    const full = [...chats, agent({ id: 'c9', title: 'Chat 9', status: 'running', createdAt: 5 }), video];
    await expect(starter(full).svc.start({ id: 'art-1', text: 'x' })).rejects.toMatchObject({ code: 'busy', message: expect.not.stringContaining('Video of Landing') });
  });

  describe('other artifacts in the first message (context)', () => {
    const store: Record<string, ArtifactMeta> = {
      'art-1': meta(),
      'doc-1': meta({ id: 'doc-1', title: 'Pricing brief', kind: 'doc', location: 'app-data', entry: 'doc.md' }),
      'board-1': meta({ id: 'board-1', title: 'Backlog', kind: 'board', location: 'repo', entry: 'board.json' }),
      'loose-1': meta({ id: 'loose-1', title: 'Moodboard', kind: 'design', projectId: undefined, location: 'app-data' }),
      'other-1': meta({ id: 'other-1', title: 'Their spec', kind: 'doc', projectId: 'p2', location: 'app-data' }),
      'untrusted-1': meta({ id: 'untrusted-1', title: 'Repo notes', kind: 'doc', projectId: 'p1', location: 'repo' }),
    };
    function withStore(trusted: boolean) {
      const spawn = vi.fn(async (spec: AgentSpecInput) => [agent({ id: 'new', title: spec.title })]);
      const track = vi.fn();
      const svc = new ArtifactAgentService({
        metaOf: (id) => {
          const m = store[id];
          if (!m) throw new Error('missing');
          return m;
        },
        agents: () => [],
        spawn,
        hasProject: (id) => id === 'p1' || id === 'p2',
        defaults: async () => ({ mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
        trusted: () => trusted,
        track,
      });
      return { svc, spawn, track };
    }

    it('spawns with both artifacts in context, titles from the store, its own artifact dropped', async () => {
      const { svc, spawn, track } = withStore(true);
      await svc.start({
        id: 'art-1',
        text: 'Build the pricing page',
        context: [
          { kind: 'artifact', id: 'doc-1', title: 'Renamed by the renderer' },
          { kind: 'artifact', id: 'art-1', title: 'Landing' },
          { kind: 'artifact', id: 'board-1', title: 'x' },
          { kind: 'artifact', id: 'doc-1', title: 'again' },
        ],
      });
      expect(spawn.mock.calls[0]![0].context).toEqual([
        { kind: 'artifact', id: 'doc-1', title: 'Pricing brief' },
        { kind: 'artifact', id: 'board-1', title: 'Backlog' },
      ]);
      expect(track).toHaveBeenCalledWith('artifacts_attached', { where: 'artifact_start', count: '2-5' });
    });

    it('starts with no context and no artifacts_attached event when none are attached', async () => {
      const { svc, spawn, track } = withStore(true);
      await svc.start({ id: 'art-1', text: 'Tidy it up', context: [{ kind: 'artifact', id: 'art-1', title: 'Landing' }] });
      expect(spawn.mock.calls[0]![0].context).toEqual([]);
      expect(track).not.toHaveBeenCalledWith('artifacts_attached', expect.anything());
    });

    it('takes an artifact without a project', async () => {
      const { svc, spawn } = withStore(true);
      await svc.start({ id: 'art-1', text: 'Use it', context: [{ kind: 'artifact', id: 'loose-1', title: 'Moodboard' }] });
      expect(spawn.mock.calls[0]![0].context).toEqual([{ kind: 'artifact', id: 'loose-1', title: 'Moodboard' }]);
    });

    it('refuses an artifact of another project, a repo artifact of an untrusted project, a file or URL chip, and an unknown id', async () => {
      const refused = async (trusted: boolean, chip: Parameters<ArtifactAgentService['start']>[0]['context']) => {
        const { svc, spawn } = withStore(trusted);
        const c = await code(svc.start({ id: 'art-1', text: 'x', context: chip! }));
        expect(spawn).not.toHaveBeenCalled();
        return c;
      };
      expect(await refused(true, [{ kind: 'artifact', id: 'other-1', title: 'Their spec' }])).toBe('invalid_input');
      expect(await refused(false, [{ kind: 'artifact', id: 'untrusted-1', title: 'Repo notes' }])).toBe('invalid_input');
      expect(await refused(true, [{ kind: 'artifact', id: 'doc-1', title: 'Pricing brief' }, { kind: 'file', path: 'src/app.ts' }])).toBe('invalid_input');
      expect(await refused(true, [{ kind: 'url', url: 'https://example.com' }])).toBe('invalid_input');
      expect(await refused(true, [{ kind: 'artifact', id: 'nope', title: 'Nope' }])).toBe('not_found');
    });
  });
});

describe('artifactAgentTitle (History rows)', () => {
  it('is the first line of the first message, at most 60 characters', () => {
    expect(artifactAgentTitle({ title: 'Backlog' }, 'Add a Shipped column\nafter Done, please')).toBe('Add a Shipped column');
    expect(artifactAgentTitle({ title: 'Backlog' }, '\r\n\n  Sort   the   cards  \n')).toBe('Sort the cards');
    const long = artifactAgentTitle({ title: 'Backlog' }, 'Rewrite every card in the Proposed column so that each one has acceptance criteria');
    expect([...long].length).toBeLessThanOrEqual(60);
    expect(long.endsWith('…')).toBe(true);
    expect(long.startsWith('Rewrite every card in the Proposed column')).toBe(true);
  });

  it('falls back to "Edit <artifact>" when the message has no words', () => {
    expect(artifactAgentTitle({ title: 'Landing' }, '   ')).toBe('Edit Landing');
    expect(artifactAgentTitle({ title: 'Landing' })).toBe('Edit Landing');
  });
});
