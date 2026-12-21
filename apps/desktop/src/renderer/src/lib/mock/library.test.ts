import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Commands, parseBoard, type AgentSummary, type CommandName, type CommandOutput } from '@oide/protocol';
import { settings } from './fixtures';
import { libraryHandlers } from './library';

/**
 * The dev mock's artifact retrieval (ADR 0014) behaves like main's contract: a link creates a
 * version-0 artifact and a Wall agent, an /artifact/ link fails with a reason, a claude.ai/design link
 * becomes a multi-file version, and the files commands read and write it.
 */
describe('mock artifacts: retrieval and files', () => {
  let agents: Map<string, AgentSummary>;
  let call: <K extends CommandName>(name: K, input: unknown) => Promise<CommandOutput<K>>;

  beforeEach(() => {
    vi.useFakeTimers();
    agents = new Map();
    const handlers = libraryHandlers({
      emit: () => {},
      getSettings: () => settings,
      setSettings: () => {},
      putAgent: (a) => agents.set(a.id, a),
      getAgent: (id) => agents.get(id),
    }) as Record<string, (i: unknown) => unknown>;
    call = async (name, input) => Commands[name].output.parse(await handlers[name]!(Commands[name].input.parse(input))) as CommandOutput<typeof name>;
  });
  afterEach(() => vi.useRealTimers());

  it("planning from a design (Plan the build…) adds cards whose Designs row shows that design", async () => {
    expect(await call('artifacts.designPlanned', { id: 'art-main-v2' })).toBeNull();
    const planner = await call('artifacts.planBoard', { id: 'art-backlog', goal: 'Build the design Main window v2', context: [{ kind: 'artifact', id: 'art-main-v2', title: 'Main window v2' }], source: 'design' });
    await vi.advanceTimersByTimeAsync(2000);
    const added = parseBoard((await call('artifacts.get', { id: 'art-backlog' })).content).cards.filter((c) => c.createdBy === `agent:${planner.id}`);
    expect(added.length).toBe(2);
    for (const c of added) expect(c.designs).toEqual(['art-main-v2']);
    expect((await call('artifacts.designCards', { id: 'art-main-v2' })).cards.map((c) => c.cardTitle)).toEqual(expect.arrayContaining(added.map((c) => c.title)));
    // As main: the plan records the design's version (Changes since starts there next time), and what changed since an earlier one counts.
    const { meta } = await call('artifacts.get', { id: 'art-main-v2' });
    expect(await call('artifacts.designPlanned', { id: 'art-main-v2' })).toMatchObject({ version: meta.version, boardId: 'art-backlog' });
    expect(await call('artifacts.designChanges', { id: 'art-main-v2', from: meta.version - 2 })).toMatchObject({ from: meta.version - 2, to: meta.version, versions: 2 });
  });

  it('starting a research makes a research record beside its board and a research conversation that writes the report, never cards', async () => {
    const before = (await call('artifacts.get', { id: 'art-backlog' })).meta.version;
    const { meta, agent } = await call('artifacts.startResearch', { projectId: 'oide', question: 'Should we add SSO?\nFor teams.', from: 'art-backlog', source: 'board_header' });
    expect(meta).toMatchObject({ kind: 'doc', title: 'Research: Should we add SSO?', research: { question: 'Should we add SSO?\nFor teams.', from: 'art-backlog' }, location: 'app-data' });
    expect(agent).toMatchObject({ artifactId: meta.id, purpose: 'research', status: 'running' });
    await vi.advanceTimersByTimeAsync(2000);
    const after = await call('artifacts.get', { id: meta.id });
    expect(after.meta.version).toBe(2);
    expect(after.content).toContain('## Summary\n\nA first answer');
    expect(agents.get(agent.id)?.status).toBe('ready-for-review');
    expect((await call('artifacts.get', { id: 'art-backlog' })).meta.version).toBe(before);
  });

  it('fails an /artifact/ link after a short while, with the reason and the agent', async () => {
    const m = await call('artifacts.importLink', { url: 'https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T', projectId: 'oide' });
    expect(m).toMatchObject({ version: 0, fileCount: 0, retrieval: { status: 'retrieving', trigger: 'import' } });
    expect(agents.get(m.retrieval!.agentId!)?.status).toBe('running');
    await expect(call('artifacts.refresh', { id: m.id })).rejects.toThrow(/\[busy\]/);
    await vi.advanceTimersByTimeAsync(5000);
    const { meta } = await call('artifacts.get', { id: m.id });
    expect(meta.retrieval).toMatchObject({ status: 'failed', error: expect.stringMatching(/no tool that can read claude\.ai artifact links/) });
    expect(agents.get(m.retrieval!.agentId!)?.status).toBe('error');
  });

  it('turns a claude.ai/design link into a multi-file version, then reads and writes its files', async () => {
    const m = await call('artifacts.importLink', { url: 'https://claude.ai/design/p/oide-site', projectId: 'oide' });
    await vi.advanceTimersByTimeAsync(5000);
    const { meta } = await call('artifacts.get', { id: m.id });
    expect(meta).toMatchObject({ version: 1, entry: 'index.html', fileCount: 9, title: 'oIDE site', retrieval: { status: 'ready' } });
    const files = await call('artifacts.files', { id: m.id });
    expect(files.find((f) => f.path === 'shots/home.png')).toMatchObject({ text: false });
    expect(await call('artifacts.readFile', { id: m.id, path: 'site.css' })).toMatchObject({ encoding: 'utf8' });

    const next = await call('artifacts.writeFiles', { id: m.id, files: [{ path: 'site.css', encoding: 'utf8', data: 'x' }], entry: 'about.html', baseVersion: 1 });
    expect(next).toMatchObject({ version: 2, entry: 'about.html', fileCount: 9 });
    await expect(call('artifacts.writeFiles', { id: m.id, entry: 'index.html', baseVersion: 1 })).rejects.toThrow(/\[conflict\]/);

    // Restore brings back every file and the entry of that version, as a new version.
    const back = await call('artifacts.restore', { id: m.id, version: 1, baseVersion: 2 });
    expect(back).toMatchObject({ version: 3, entry: 'index.html', fileCount: 9 });
    expect(await call('artifacts.readFile', { id: m.id, path: 'site.css' })).not.toMatchObject({ data: 'x' });
    await expect(call('artifacts.restore', { id: m.id, version: 1, baseVersion: 2 })).rejects.toThrow(/\[conflict\]/);
  });

  it('asks for a project to refresh an artifact that has none, and cancels a running retrieval', async () => {
    const m = await call('artifacts.importFiles', { filePaths: ['/x/index.html', '/x/site.css'], url: 'https://claude.ai/design/p/x', location: 'app-data' });
    expect(m).toMatchObject({ kind: 'design', entry: 'index.html', fileCount: 2, importedFrom: 'https://claude.ai/design/p/x' });
    await expect(call('artifacts.refresh', { id: m.id })).rejects.toThrow(/\[needs_project\]/);
    const r = await call('artifacts.refresh', { id: m.id, projectId: 'oide' });
    expect(r.retrieval).toMatchObject({ status: 'retrieving', trigger: 'update' });
    const c = await call('artifacts.cancelRetrieval', { id: m.id });
    expect(c.retrieval).toMatchObject({ status: 'failed', error: 'Cancelled.' });
    expect(c.version).toBe(1);
  });

  it('starts an artifact agent that writes a new version, starts others alongside up to the cap, and asks for a project when there is none', async () => {
    const doc = await call('artifacts.create', {
      title: 'Notes',
      kind: 'doc',
      projectId: 'oide',
      location: 'app-data',
    });
    const a = await call('artifacts.startAgent', {
      id: doc.id,
      text: 'Add a summary',
      mode: 'acceptEdits',
      model: { model: 'sonnet', effort: 'low' },
    });
    expect(a).toMatchObject({
      artifactId: doc.id,
      workIn: 'artifact-folder',
      projectId: 'oide',
      mode: 'acceptEdits',
      model: 'sonnet',
      effort: 'low',
      status: 'running',
    });
    // Several conversations at once (as main), up to the cap.
    const again = await call('artifacts.startAgent', { id: doc.id, text: 'Again' });
    const third = await call('artifacts.startAgent', { id: doc.id, text: 'Third' });
    await expect(call('artifacts.startAgent', { id: doc.id, text: 'Fourth' })).rejects.toThrow(
      /\[busy\].*3 live conversations/,
    );
    await vi.advanceTimersByTimeAsync(4000);
    const { meta, content } = await call('artifacts.get', { id: doc.id });
    // Each conversation wrote its version.
    expect(meta.version).toBe(4);
    expect(content).toContain('Changed by the artifact agent: Add a summary');
    expect(agents.get(a.id)?.status).toBe('ready-for-review');
    // An app-data artifact is not in a repository: nothing to commit.
    expect(await call('artifacts.repoState', { id: doc.id })).toMatchObject({
      committable: false,
      changes: 0,
    });
    // Archived (gone from the panel): there is room again.
    agents.delete(a.id);
    agents.delete(again.id);
    agents.delete(third.id);
    await expect(call('artifacts.startAgent', { id: doc.id, text: 'Next' })).resolves.toMatchObject({
      artifactId: doc.id,
    });

    const loose = await call('artifacts.create', { title: 'Loose', kind: 'doc', location: 'app-data' });
    await expect(call('artifacts.startAgent', { id: loose.id, text: 'Hi' })).rejects.toThrow(/\[needs_project\]/);
    await expect(call('artifacts.startAgent', { id: loose.id, text: 'Hi', projectId: 'docs-site' })).resolves.toMatchObject({ projectId: 'docs-site' });
  });

  it('starts an artifact agent with other artifacts of its project in the first message, as main', async () => {
    const events: Array<{ type: string; text?: string }> = [];
    const handlers = libraryHandlers({
      emit: () => {},
      getSettings: () => settings,
      setSettings: () => {},
      putAgent: (a) => agents.set(a.id, a),
      getAgent: (id) => agents.get(id),
      addEvents: (_id, list) => events.push(...(list as typeof events)),
    }) as Record<string, (i: unknown) => unknown>;
    const start = async (context: unknown[]) => handlers['artifacts.startAgent']!(Commands['artifacts.startAgent'].input.parse({ id: 'art-main-v2', text: 'Build it', context }));
    await start([
      { kind: 'artifact', id: 'art-manifest-rfc', title: 'From the renderer' },
      { kind: 'artifact', id: 'art-main-v2', title: 'Itself' },
      { kind: 'artifact', id: 'art-backlog', title: 'Backlog' },
    ]);
    const first = events.find((e) => e.type === 'user-text')!.text!;
    expect(first).toMatch(/^Build it\n\nContext for this task:\n/);
    expect(first).toContain('oIDE artifact "Extension manifest RFC" (id art-manifest-rfc): read it with the mcp__oide__artifacts_read tool');
    expect(first).toContain('oIDE kanban board "Product Backlog" (id art-backlog): read it with the mcp__oide__board_read tool');
    expect(first).not.toContain('Itself');
    // Another project's artifact is refused.
    await expect(start([{ kind: 'artifact', id: 'art-webhook', title: 'Webhook retry design' }])).rejects.toThrow(/\[invalid_input\].*another project/);
  });
});

/** artifacts.move as main: repo needs a project, nothing moves while a retrieval or an agent works. */
describe('mock artifacts: move', () => {
  let agents: Map<string, AgentSummary>;
  let call: <K extends CommandName>(name: K, input: unknown) => Promise<CommandOutput<K>>;
  const changes: unknown[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    agents = new Map();
    changes.length = 0;
    const handlers = libraryHandlers({
      emit: (name: string, payload: unknown) => void (name === 'artifacts.changed' && changes.push(payload)),
      getSettings: () => settings,
      setSettings: () => {},
      putAgent: (a) => agents.set(a.id, a),
      getAgent: (id) => agents.get(id),
    } as Parameters<typeof libraryHandlers>[0]) as Record<string, (i: unknown) => unknown>;
    call = async (name, input) => Commands[name].output.parse(await handlers[name]!(Commands[name].input.parse(input))) as CommandOutput<typeof name>;
  });
  afterEach(() => vi.useRealTimers());

  it('moves a Personal artifact into a project repository and back, refusing what main refuses', async () => {
    const m = await call('artifacts.create', { title: 'Notes', kind: 'doc', location: 'app-data' });
    await expect(call('artifacts.move', { id: m.id, location: 'repo' })).rejects.toThrow(/\[invalid_input\].*need a project/);
    await expect(call('artifacts.move', { id: m.id, location: 'repo', projectId: 'nope' })).rejects.toThrow(/\[not_found\]/);
    await expect(call('artifacts.move', { id: m.id, location: 'app-data' })).rejects.toThrow(/\[invalid_input\].*already Personal/);
    expect(() => Commands['artifacts.move'].input.parse({ id: m.id, location: 'cloud' })).toThrow();
    expect(() => Commands['artifacts.move'].input.parse({ id: m.id, location: 'repo', path: '/x' })).toThrow();

    const moved = await call('artifacts.move', { id: m.id, location: 'repo', projectId: 'oide' });
    expect(moved).toMatchObject({ id: m.id, location: 'repo', projectId: 'oide' });
    expect(changes.at(-1)).toMatchObject({ id: m.id, change: 'moved' });
    expect((await call('artifacts.get', { id: m.id })).meta.location).toBe('repo');

    // An agent on a turn: busy, and it stays where it is.
    const agent = await call('artifacts.startAgent', { id: m.id, text: 'Tidy it up' });
    await expect(call('artifacts.move', { id: m.id, location: 'app-data' })).rejects.toThrow(/\[busy\].*once its turn ends/);
    expect((await call('artifacts.get', { id: m.id })).meta.location).toBe('repo');
    agents.set(agent.id, { ...agents.get(agent.id)!, status: 'ready-for-review' });
    expect(await call('artifacts.move', { id: m.id, location: 'app-data' })).toMatchObject({ location: 'app-data', projectId: 'oide' });
  });

  it('refuses to move while a retrieval runs', async () => {
    const m = await call('artifacts.importLink', { url: 'https://claude.ai/design/p/oide-site', projectId: 'oide' });
    await expect(call('artifacts.move', { id: m.id, location: 'repo' })).rejects.toThrow(/\[busy\].*retrieval ends/);
  });
});
