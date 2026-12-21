import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { waitsAfterAutoBlock, type AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * The artifact agent (Artifacts › open view) through the real IPC router and services, with
 * tools/fake-claude as the agent: artifacts.startAgent starts an agent bound to the artifact in an
 * empty folder under app data; Spawn cannot make one; the MCP backend lets it write only its own
 * artifact; agents.setModel switches its model from the next turn. A turn that asks nothing ends
 * Ready for review (it never submits); a repo artifact's changes are committed only on request.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function harness(userData?: string): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', ...(userData ? { userData } : {}) });
  open.push(h);
  if (!userData) dirs.push(h.userData);
  return h;
}

async function project(h: Harness) {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  return (await h.call('projects.open', { path: repo }))!;
}

const agentOf = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

describe('artifact agent (main services, fake-claude)', () => {
  it('starts in its own empty folder, bound to the artifact; up to three at a time; Spawn cannot make one', async () => {
    const h = await harness();
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Landing page', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Hi</h1>' });

    expect(
      await h.fails('agents.spawn', { projectId: p.id, title: 'x', goal: 'y', workIn: 'artifact-folder', artifactId: art.id, mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
    ).toBe('forbidden');
    expect(await h.fails('artifacts.startAgent', { id: 'nope', text: 'Hi' })).toBe('not_found');

    const a = await h.call('artifacts.startAgent', { id: art.id, text: 'Make the heading bigger.', mode: 'acceptEdits' });
    expect(a).toMatchObject({ artifactId: art.id, workIn: 'artifact-folder', title: 'Make the heading bigger.', projectId: p.id, mode: 'acceptEdits' });
    // Several conversations at once (ADR 0017, amendment 2026-12-07): two more start alongside, a fourth is busy.
    const second = await h.call('artifacts.startAgent', { id: art.id, text: 'Also a subtitle.', mode: 'acceptEdits' });
    const third = await h.call('artifacts.startAgent', { id: art.id, text: 'And a footer.', mode: 'acceptEdits' });
    expect([second.artifactId, third.artifactId]).toEqual([art.id, art.id]);
    expect(await h.fails('artifacts.startAgent', { id: art.id, text: 'Again' })).toBe('busy');
    for (const extra of [second, third]) {
      await waitFor(async () => {
        const s = await agentOf(h, extra.id);
        return s && s.status === 'ready-for-review' && s;
      }, 'extra conversation idle');
      await h.call('agents.archive', { agentId: extra.id });
    }
    // One ended: there is room again for Continue (agents.unarchive applies the same cap).
    expect((await h.call('agents.unarchive', { agentId: third.id })).artifactId).toBe(art.id);
    await h.call('agents.archive', { agentId: third.id });

    const idle = await waitFor(async () => {
      const s = await agentOf(h, a.id);
      return s && s.status === 'ready-for-review' && s;
    }, 'artifact agent idle');
    // Its folder sits under app data, never in the repo, and is not a git checkout.
    const root = resolve(h.userData, 'artifact-agents');
    expect(resolve(idle.worktreePath!).startsWith(root)).toBe(true);
    expect(existsSync(join(idle.worktreePath!, '.git'))).toBe(false);
    expect(idle.branch).toBeUndefined();
    // Its first message is the user's direction, as typed.
    const events = await h.call('agents.events', { agentId: a.id, limit: 500 });
    expect(events.find((e) => e.type === 'user-text')).toMatchObject({ text: 'Make the heading bigger.' });

    // The MCP backend main gives the server: it writes only its own artifact and creates none.
    const { mcpArtifacts } = await import('../../apps/desktop/src/main/services/core.js');
    const other = await h.call('artifacts.create', { title: 'Other', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Other' });
    const backend = mcpArtifacts(h.services.artifacts, () => true, { artifactOf: (id) => h.services.agents.supervisor.spec(id)?.artifactId });
    const ctx = { agentId: a.id, projectId: p.id };
    await backend.writeFiles!(ctx, art.id, { files: [{ path: 'index.html', content: '<h1 class="big">Hi</h1>' }], note: 'Bigger heading' });
    expect((await h.call('artifacts.get', { id: art.id })).content).toBe('<h1 class="big">Hi</h1>');
    await expect(backend.writeFiles!(ctx, other.id, { content: '# Changed' })).rejects.toThrow(/only that artifact/);
    await expect(backend.write(ctx, other.id, '# Changed')).rejects.toThrow(/only that artifact/);
    await expect(backend.create(ctx, { title: 'New', kind: 'doc', content: '# New', location: 'app-data' })).rejects.toThrow(/cannot create/);
    // Reading other artifacts is fine.
    expect((await backend.read(ctx, other.id)).content).toContain('# Other');

    // Another model and effort, from the next turn; stored with the spec.
    await h.call('agents.setModel', { agentId: a.id, model: 'opus', effort: 'high' });
    expect(await agentOf(h, a.id)).toMatchObject({ model: 'opus', effort: 'high' });
    expect(h.services.store.agents.get(a.id)?.spec.strategy.lead).toEqual({ model: 'opus', effort: 'high' });
    // One folder per conversation (an ended one keeps its folder, so Continue resumes there).
    expect(readdirSync(root).sort()).toEqual([a.id, second.id, third.id].sort());

    // Deleting the artifact archives its agent and deletes the agent's folder.
    await h.call('artifacts.delete', { id: art.id });
    await waitFor(async () => !(await agentOf(h, a.id)), 'agent archived');
    await waitFor(() => !existsSync(idle.worktreePath!), 'folder deleted');
  }, 60_000);

  it("History: ended conversations are listed for their artifact only, titled from their first message; Continue resumes the same CLI session", async () => {
    const h = await harness();
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Notes', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Notes' });
    const idleOf = (id: string) =>
      waitFor(async () => {
        const s = await agentOf(h, id);
        return s && s.status === 'ready-for-review' && s;
      }, 'artifact agent idle');
    const first = await h.call('artifacts.startAgent', { id: art.id, text: 'Add a summary\nat the top' });
    expect(first.title).toBe('Add a summary');
    const idle = await idleOf(first.id);
    expect(idle.sessionId).toBeTruthy();

    // New conversation: the first one ends; the Wall's Archived view never lists it, its artifact's History does.
    await h.call('agents.archive', { agentId: first.id });
    const second = await h.call('artifacts.startAgent', { id: art.id, text: 'Shorten it' });
    await idleOf(second.id);
    expect((await h.call('agents.listArchived', {})).items.map((x) => x.id)).not.toContain(first.id);
    expect((await h.call('agents.listArchived', { artifactId: art.id })).items.map((x) => x.id)).toEqual([first.id]);

    // Continue the first: the current one ends first, then the first is back and resumes its own session in its own folder.
    await h.call('agents.archive', { agentId: second.id });
    expect((await h.call('agents.listArchived', { artifactId: art.id })).items.map((x) => x.id)).toEqual([second.id, first.id]);
    const back = await h.call('agents.unarchive', { agentId: first.id });
    expect(back.resumeBlocked).toBeUndefined();
    expect(back.worktreePath).toBe(idle.worktreePath);
    await h.call('agents.send', { agentId: first.id, message: { kind: 'text', text: 'Where were we?' } });
    await waitFor(async () => (await agentOf(h, first.id))?.lastMessage === `Resumed session ${idle.sessionId}.`, 'resumed the same session');
    expect((await h.call('agents.listArchived', { artifactId: art.id })).items.map((x) => x.id)).toEqual([second.id]);
  }, 60_000);

  it('its folder never becomes a worktree root, also after a restart', async () => {
    const h1 = await harness();
    const p = await project(h1);
    const art = await h1.call('artifacts.create', { title: 'Page', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Hi</h1>' });
    const a = await h1.call('artifacts.startAgent', { id: art.id, text: 'Hello.' });
    const idle = await waitFor(async () => {
      const s = await agentOf(h1, a.id);
      return s && s.status === 'ready-for-review' && s;
    }, 'artifact agent idle');
    const folder = resolve(idle.worktreePath!);
    const isRoot = (h: Harness) => h.ctx.roots.list('worktree').some((r) => resolve(r) === folder);
    expect(isRoot(h1)).toBe(false);
    open.splice(open.indexOf(h1), 1);
    await h1.close();

    const h2 = await harness(h1.userData);
    await waitFor(async () => (await agentOf(h2, a.id)) !== undefined, 'restored');
    expect(isRoot(h2)).toBe(false);
  }, 60_000);

  it('ends a turn that asks nothing as ready for review, and commits a repo artifact (only its folder) on request', async () => {
    const h = await harness();
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Site', kind: 'design', projectId: p.id, location: 'repo', content: '<h1>Hi</h1>' });
    // Another change in the project folder that the artifact commit must leave alone.
    writeFileSync(join(p.path, 'notes.txt'), 'mine\n');

    const asked = await h.call('artifacts.startAgent', { id: art.id, text: 'Which colour should the heading be?' });
    await waitFor(async () => (await agentOf(h, asked.id))?.status === 'has-question', 'a question stays a question');
    await h.call('agents.send', { agentId: asked.id, message: { kind: 'text', text: 'Blue.' } });
    const done = await waitFor(async () => {
      const s = await agentOf(h, asked.id);
      return s && s.status === 'ready-for-review' && s;
    }, 'ready for review');
    expect(done.lastMessage).toContain('Blue.');

    const state = await h.call('artifacts.repoState', { id: art.id });
    expect(state).toMatchObject({ committable: true, folder: '.oide/artifacts/site', branch: 'main' });
    expect(state.changes).toBeGreaterThan(0);
    expect(await h.fails('artifacts.commit', { id: art.id, agentId: 'not-its-agent' })).toBe('invalid_input');

    const out = await h.call('artifacts.commit', { id: art.id, agentId: asked.id });
    expect(out.commit).toMatchObject({ message: 'Update the Site artifact', agent: 'Which colour should the heading be?' });
    expect(out.state).toMatchObject({ committable: true, changes: 0 });
    const files = git(p.path, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n');
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => f.startsWith('.oide/artifacts/site/'))).toBe(true);
    expect(git(p.path, 'status', '--porcelain')).toContain('?? notes.txt');
    // Nothing left to commit.
    expect(await h.fails('artifacts.commit', { id: art.id })).toBe('conflict');

    // Files the project's .gitignore ignores would be left out of the commit silently: refused instead.
    writeFileSync(join(p.path, '.gitignore'), '*.png\n');
    await h.call('artifacts.writeFiles', { id: art.id, files: [{ path: 'logo.png', encoding: 'base64', data: 'iVBORw0KGgo=' }] });
    expect(await h.call('artifacts.repoState', { id: art.id })).toMatchObject({ committable: false, reason: expect.stringMatching(/Git ignores \d+ files? in \.oide\/artifacts\/site/) });
    expect(await h.fails('artifacts.commit', { id: art.id })).toBe('conflict');

    // A personal (app-data) artifact is never in a repository.
    const mine = await h.call('artifacts.create', { title: 'Mine', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Mine' });
    expect(await h.call('artifacts.repoState', { id: mine.id })).toMatchObject({ committable: false, changes: 0 });
    expect(await h.fails('artifacts.commit', { id: mine.id })).toBe('conflict');
  }, 60_000);

  it("a design's agent is asked to check its pages with artifact_capture where captures are offered; a doc's agent is not (ADR 0041, amendment 2026-12-08)", async () => {
    const h = await harness();
    const p = await project(h);
    // Plain Node has no renderer: say captures are offered, as the desktop app does.
    h.services.agents.capturePages = () => true;
    const record = join(h.userData, 'fake-claude-record.jsonl');
    await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-scenario basic --fake-record ${JSON.stringify(record)}` } } });
    const promptOf = (agentId: string) =>
      waitFor(() => {
        if (!existsSync(record)) return undefined;
        for (const line of readFileSync(record, 'utf8').split(/\r?\n/).filter(Boolean)) {
          const r = JSON.parse(line) as { argv?: string[] };
          const i = r.argv?.indexOf('--append-system-prompt') ?? -1;
          const prompt = i >= 0 ? r.argv![i + 1] : undefined;
          if (prompt?.includes(`oIDE agent id ${agentId}`)) return prompt;
        }
        return undefined;
      }, `the launch of ${agentId}`);
    const design = await h.call('artifacts.create', { title: 'Landing', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Hi</h1>' });
    const doc = await h.call('artifacts.create', { title: 'Notes', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Notes' });
    const d = await h.call('artifacts.startAgent', { id: design.id, text: 'Make the hero two columns and check it on mobile.' });
    const n = await h.call('artifacts.startAgent', { id: doc.id, text: 'Tidy it up.' });
    expect(await promptOf(d.id)).toContain('capture each changed page with mcp__oide__artifact_capture at desktop width and at a narrow width (width 390)');
    expect(await promptOf(n.id)).not.toMatch(/artifact_capture/);
  }, 60_000);

  it("keeps the project's routed preset (Balanced, the default) when the Agent panel sends a lead model: --agents and the delegate line", async () => {
    const h = await harness();
    const p = await project(h);
    const record = join(h.userData, 'fake-claude-record.jsonl');
    await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-scenario basic --fake-record ${JSON.stringify(record)}` } } });
    const argvOf = (agentId: string) =>
      waitFor(() => {
        if (!existsSync(record)) return undefined;
        for (const line of readFileSync(record, 'utf8').split(/\r?\n/).filter(Boolean)) {
          const r = JSON.parse(line) as { argv?: string[] };
          const i = r.argv?.indexOf('--append-system-prompt') ?? -1;
          if (i >= 0 && r.argv![i + 1]?.includes(`oIDE agent id ${agentId}`)) return r.argv!;
        }
        return undefined;
      }, `the launch of ${agentId}`);
    const design = await h.call('artifacts.create', { title: 'Landing', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Hi</h1>' });
    // The panel always sends the model in its picker, touched or not.
    const a = await h.call('artifacts.startAgent', { id: design.id, text: 'Make the hero two columns.', model: { model: 'sonnet', effort: 'medium' } });
    const strategy = h.services.store.agents.get(a.id)?.spec.strategy;
    expect(strategy).toMatchObject({ kind: 'routed', lead: { model: 'sonnet', effort: 'medium' } });
    const argv = await argvOf(a.id);
    const i = argv.indexOf('--agents');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(Object.keys(JSON.parse(argv[i + 1]!) as Record<string, unknown>).sort()).toEqual(['complex-task', 'simple-task', 'standard-task']);
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain('Delegate with the Agent tool by task size');
  }, 60_000);

  it("its permission prompt reaches a person who is not on the Artifacts screen: toast event, desktop notification that opens the artifact, badge; the exact id resumes the turn", async () => {
    // Off the Wall (ADR 0017, amendment 2026-12-07): main's notify event (the toast), the desktop
    // notification and the icon badge with a taskbar flash are how the person learns it waits.
    const desktop: Array<{ title: string; body: string; onClick?: () => void }> = [];
    const attention: Array<{ count: number; flash: boolean }> = [];
    const h = await startHarness({
      confirm: 'accept',
      platform: {
        notify: (title, body, onClick) => void desktop.push({ title, body, ...(onClick ? { onClick } : {}) }),
        setAttention: (count, flash) => void attention.push({ count, flash }),
      },
    });
    open.push(h);
    dirs.push(h.userData);
    // A window to bring forward when the notification is clicked (plain Node has none).
    const focused: string[] = [];
    h.ctx.getWindow = () => ({ isDestroyed: () => false, isMinimized: () => false, restore: () => undefined, focus: () => void focused.push('focus') }) as unknown as ReturnType<typeof h.ctx.getWindow>;
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Landing page', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Hi</h1>' });

    // The fake asks the prompt tool for the tool and input the real CLI asked for (fixtures/real-mcp-permission-calls.jsonl).
    const a = await h.call('artifacts.startAgent', { id: art.id, text: 'Make a folder for the assets.\n[fake-scenario:mcp-permission-call]', mode: 'default' });
    expect(a).toMatchObject({ artifactId: art.id, mode: 'default' });
    const asking = await waitFor(async () => {
      const s = await agentOf(h, a.id);
      return s?.status === 'needs-permission' && s.pendingPermission && s;
    }, 'a permission prompt');
    expect(asking.pendingPermission).toMatchObject({ toolName: 'Bash', input: { command: 'mkdir deny-me-dir' } });
    const requestId = asking.pendingPermission!.requestId;

    // The toast: a warning notify event for this agent and this exact prompt.
    expect(h.eventsOf('notify').filter((n) => n.agentId === a.id && n.kind === 'needs-permission')).toEqual([
      expect.objectContaining({ level: 'warning', agentId: a.id, kind: 'needs-permission', requestId, message: expect.stringMatching(/^Make a folder for the assets\. needs permission: /) }),
    ]);
    // The badge counts it and the taskbar flashes as it starts to wait.
    expect(attention.at(-1)).toEqual({ count: 1, flash: true });
    // The desktop notification; its click opens the artifact with this conversation, never Focus.
    const note = desktop.find((d) => d.title === 'Make a folder for the assets. needs permission');
    expect(note?.onClick).toBeDefined();
    const opened = h.eventsOf('artifacts.openRequested').length;
    note!.onClick!();
    expect(focused).toEqual(['focus']);
    expect(h.eventsOf('artifacts.openRequested').slice(opened)).toEqual([{ id: art.id, agentId: a.id }]);

    // Only the exact pending id is accepted; Allow lets the turn go on and end ready for review.
    expect(await h.fails('agents.answerPermission', { agentId: a.id, answer: { requestId: 'perm-bogus', behavior: 'allow' } })).toBe('not_found');
    await h.call('agents.answerPermission', { agentId: a.id, answer: { requestId, behavior: 'allow' } });
    const done = await waitFor(async () => {
      const s = await agentOf(h, a.id);
      return s && s.status === 'ready-for-review' && s;
    }, 'the turn goes on');
    expect(done.pendingPermission).toBeUndefined();
    expect(done.lastMessage).toBe('Ran mkdir deny-me-dir: done');
    // Nothing waits any more: the badge clears.
    await waitFor(() => attention.at(-1)?.count === 0, 'badge cleared');
    expect(h.emitErrors).toEqual([]);
  }, 60_000);

  it('a turn Auto mode stopped (real-auto-denied.jsonl) tells the person: warning toast, desktop notice that opens the panel, the badge, until they write', async () => {
    const desktop: Array<{ title: string; body: string; onClick?: () => void }> = [];
    const attention: Array<{ count: number; flash: boolean }> = [];
    const h = await startHarness({
      confirm: 'accept',
      platform: {
        notify: (title, body, onClick) => void desktop.push({ title, body, ...(onClick ? { onClick } : {}) }),
        setAttention: (count, flash) => void attention.push({ count, flash }),
      },
    });
    open.push(h);
    dirs.push(h.userData);
    const focused: string[] = [];
    h.ctx.getWindow = () => ({ isDestroyed: () => false, isMinimized: () => false, restore: () => undefined, focus: () => void focused.push('focus') }) as unknown as ReturnType<typeof h.ctx.getWindow>;
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Setup notes', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Notes' });

    // The real CLI's turn: Auto mode blocked a command and the model ended its turn explaining why.
    const a = await h.call('artifacts.startAgent', { id: art.id, text: 'Set this folder up.\n[fake-scenario:replay:real-auto-denied.jsonl]', mode: 'auto' });
    const stopped = await waitFor(async () => {
      const s = await agentOf(h, a.id);
      return s && (s.status === 'ready-for-review' || s.status === 'has-question') && s;
    }, 'the turn ends');
    expect(stopped.autoBlocked).toMatchObject({ count: 1 });
    expect(waitsAfterAutoBlock(stopped)).toBe(true);

    // The toast: a warning that opens the agent (kind needs-permission), in place of "ready for review".
    const notices = h.eventsOf('notify').filter((n) => n.agentId === a.id);
    expect(notices).toEqual([expect.objectContaining({ level: 'warning', kind: 'needs-permission', message: expect.stringMatching(/^Set this folder up\. stopped: Auto mode blocked /) })]);
    expect(notices.some((n) => /ready for review/.test(n.message))).toBe(false);
    // The badge counts it and the taskbar flashes.
    expect(attention.at(-1)).toEqual({ count: 1, flash: true });
    // The desktop notification; its click opens the artifact with this conversation.
    expect(desktop.map((d) => d.title)).toEqual(['Set this folder up. stopped']);
    expect(desktop[0]!.body).toMatch(/^Auto mode blocked /);
    const opened = h.eventsOf('artifacts.openRequested').length;
    desktop[0]!.onClick!();
    expect(focused).toEqual(['focus']);
    expect(h.eventsOf('artifacts.openRequested').slice(opened)).toEqual([{ id: art.id, agentId: a.id }]);

    // The person writes: the block is answered, nothing waits any more.
    await h.call('agents.send', { agentId: a.id, message: { kind: 'text', text: 'Leave that step out.' } });
    const after = await waitFor(async () => {
      const s = await agentOf(h, a.id);
      return s && s.status === 'ready-for-review' && !s.autoBlocked && s;
    }, 'the next turn ends');
    expect(waitsAfterAutoBlock(after)).toBe(false);
    await waitFor(() => attention.at(-1)?.count === 0, 'badge cleared');
    // That turn blocked nothing: it ends with the ordinary notice.
    expect(desktop.map((d) => d.title)).toEqual(['Set this folder up. stopped', 'Set this folder up. is ready for review']);
    expect(h.emitErrors).toEqual([]);
  }, 60_000);

  it('a personal artifact needs a project to run under', async () => {
    const h = await harness();
    const p = await project(h);
    const art = await h.call('artifacts.create', { title: 'Notes', kind: 'doc', location: 'app-data', content: '# Notes' });
    expect(await h.fails('artifacts.startAgent', { id: art.id, text: 'Tidy it up.' })).toBe('needs_project');
    const a = await h.call('artifacts.startAgent', { id: art.id, text: 'Tidy it up.', projectId: p.id });
    expect(a).toMatchObject({ artifactId: art.id, projectId: p.id });
  }, 60_000);

  it('hands other artifacts of the project to the first message (context): a doc and a board, with how to read them', async () => {
    const h = await harness();
    const p = await project(h);
    const other = await project(h);
    const design = await h.call('artifacts.create', { title: 'Pricing page', kind: 'design', projectId: p.id, location: 'app-data', content: '<h1>Pricing</h1>' });
    const doc = await h.call('artifacts.create', { title: 'Pricing brief', kind: 'doc', projectId: p.id, location: 'app-data', content: '# Brief' });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const theirs = await h.call('artifacts.create', { title: 'Their spec', kind: 'doc', projectId: other.id, location: 'app-data', content: '# Spec' });

    expect(await h.fails('artifacts.startAgent', { id: design.id, text: 'Build it.', context: [{ kind: 'artifact', id: theirs.id, title: 'Their spec' }] })).toBe('invalid_input');
    expect(await h.fails('artifacts.startAgent', { id: design.id, text: 'Build it.', context: [{ kind: 'url', url: 'https://example.com' }] })).toBe('invalid_input');

    const a = await h.call('artifacts.startAgent', {
      id: design.id,
      text: 'Build the page from the brief.',
      context: [
        { kind: 'artifact', id: doc.id, title: 'A title from the renderer' },
        { kind: 'artifact', id: design.id, title: 'Pricing page' },
        { kind: 'artifact', id: board.id, title: 'Backlog' },
      ],
    });
    const events = await waitFor(async () => {
      const e = await h.call('agents.events', { agentId: a.id, limit: 500 });
      return e.some((x) => x.type === 'user-text') && e;
    }, 'first message');
    const first = events.find((e) => e.type === 'user-text') as { text: string };
    expect(first.text).toMatch(/^Build the page from the brief\.\n\nContext for this task:\n/);
    expect(first.text).toContain(`oIDE artifact "Pricing brief" (id ${doc.id}): read it with the mcp__oide__artifacts_read tool`);
    expect(first.text).toContain(`oIDE kanban board "Backlog" (id ${board.id}): read it with the mcp__oide__board_read tool`);
    expect(first.text).not.toContain('A title from the renderer');
    expect(first.text.match(/- oIDE /g)).toHaveLength(2);
  }, 60_000);
});
