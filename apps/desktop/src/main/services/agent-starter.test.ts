import { describe, expect, it } from 'vitest';
import { AGENT_START_LIMITS, ORCHESTRATOR_HOME_ID, type AgentSpec, type AgentSpecInput, type AgentSummary, type PermissionMode } from '@oide/protocol';
import { AgentStarterService, titleFromGoal, type AgentStarterDeps } from './agent-starter.js';

const STRATEGY = { kind: 'single', lead: { model: 'opus' } } as const;

function summary(id: string, extra: Partial<AgentSummary> = {}): AgentSummary {
  return { id, projectId: 'p1', title: id, status: 'running', mode: 'default', model: 'opus', activity: [], contextUsed: 0, contextWindow: 200_000, usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, subagents: [], todos: [], backgroundTasks: 0, createdAt: 1, updatedAt: 1, ...extra } as AgentSummary;
}

function harness(opts: { mode?: PermissionMode; defaultMode?: PermissionMode; spec?: Partial<AgentSpec>; branch?: string; on?: boolean; kind?: 'board' | 'design'; slowSpawn?: boolean; retrieval?: boolean; projects?: string[] } = {}) {
  const live: AgentSummary[] = [summary('caller', { mode: opts.mode ?? 'default', ...(opts.branch ? { branch: opts.branch } : {}) })];
  const specs: Record<string, AgentSpec> = {
    caller: { projectId: 'p1', title: 'caller', goal: 'g', context: [], workIn: 'worktree-from-main', mode: opts.mode ?? 'default', strategy: STRATEGY, techniques: [], extensions: [], attempts: 1, ...opts.spec } as AgentSpec,
  };
  const spawned: AgentSpecInput[] = [];
  const events: Array<{ name: string; props: unknown }> = [];
  const links: string[] = [];
  const handedOff: string[] = [];
  const defaultsFor: string[] = [];
  let n = 0;
  const deps: AgentStarterDeps = {
    settings: () => ({ agents: { agentsCanStartAgents: opts.on ?? true } }) as never,
    agent: (id) => live.find((a) => a.id === id),
    spec: (id) => specs[id],
    agents: () => live,
    spawn: async (spec) => {
      if (opts.slowSpawn) await new Promise((r) => setTimeout(r, 5));
      spawned.push(spec);
      const s = summary(`child-${++n}`, { status: 'queued', mode: spec.mode!, title: spec.title, ...(spec.startedBy ? { startedBy: spec.startedBy } : {}), createdAt: n });
      live.push(s);
      return [s];
    },
    hasProject: (id) => (opts.projects ?? ['p1']).includes(id),
    orchestratorProject: (boardId) => (boardId === 'board-2' ? 'p2' : (opts.projects ?? ['p1'])[0]),
    defaults: async (_p, provider) => (defaultsFor.push(provider ?? 'claude'), { mode: opts.defaultMode ?? 'acceptEdits', strategy: STRATEGY }),
    agyModels: () => ['gemini-3.8-flash-low', 'gemini-4-hydrogen-high'],
    // `codex debug models` as recorded on codex 0.172.0 (tools/codex-fixtures/fixtures/debug-models.json).
    codexModels: () => ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-5.6-luna'],
    pinModel: async (_p, model) => (model === 'sonnet' ? 'claude-sonnet-5-5' : model),
    defaultTechniques: async () => ['review'],
    isRetrievalAgent: () => opts.retrieval === true,
    artifactKind: () => opts.kind,
    cards: {
      check: async (_c, boardId, cardId) => {
        if (cardId !== 'card-1') throw new Error(`Card ${cardId} is not on that board.`);
        links.push(`check:${boardId}`);
      },
      link: async (_c, boardId, cardId, agentId) => void links.push(`${boardId}/${cardId}->${agentId}`),
    },
    handedOff: (id) => void handedOff.push(id),
    track: (name, props) => void events.push({ name, props }),
  };
  return { svc: new AgentStarterService(deps), spawned, events, links, handedOff, live, specs, defaultsFor };
}

const CTX = { agentId: 'caller', projectId: 'p1' };

describe('AgentStarterService (ADR 0027)', () => {
  it('starts an ordinary worktree agent in the caller project, marked as started by it', async () => {
    const h = harness({ spec: { accountId: 'acc-abcdef' } });
    const out = await h.svc.start(CTX, { goal: 'Fix the login test\nmore detail' });
    expect(out).toMatchObject({ id: 'child-1', status: 'queued', title: 'Fix the login test' });
    expect(h.spawned[0]).toMatchObject({ projectId: 'p1', goal: 'Fix the login test\nmore detail', autoTitle: true, workIn: 'worktree-from-main', startedBy: 'caller', accountId: 'acc-abcdef', strategy: STRATEGY, context: [], techniques: ['review'], extensions: [] });
    // The project default (acceptEdits) is looser than the caller (default): capped to the caller's mode.
    expect(h.spawned[0]!.mode).toBe('default');
    expect(h.spawned[0]!.artifactId).toBeUndefined();
    expect(h.events).toEqual([{ name: 'agent_started_by_agent', props: { by: 'agent', outcome: 'started', mode: 'default', card: false } }]);
    expect(h.svc.list(CTX).agents.map((a) => a.id)).toEqual(['child-1']);
  });

  it('starts agents of an Antigravity agent on Antigravity, on its model or a given agy model, never on a Claude Code account', async () => {
    const lead = { model: 'gemini-3.8-flash-low' };
    const h = harness({ spec: { provider: 'antigravity', strategy: { kind: 'single', lead }, accountId: 'acc-abcdef' } });
    await h.svc.start(CTX, { goal: 'Fix it' });
    expect(h.spawned[0]).toMatchObject({ provider: 'antigravity', strategy: { kind: 'single', lead } });
    expect(h.spawned[0]!.accountId).toBeUndefined();
    await h.svc.start(CTX, { goal: 'Fix more', model: 'gemini-4-hydrogen-high' });
    // Its defaults are Antigravity's (the starter asks for them by CLI).
    expect(h.defaultsFor).toContain('antigravity');
    // An agy slug is used as given (no Claude Code alias pinning).
    expect(h.spawned[1]!.strategy).toEqual({ kind: 'single', lead: { model: 'gemini-4-hydrogen-high' } });
  });

  it('refuses a model agy does not list for an agent started by an Antigravity agent', async () => {
    const h = harness({ spec: { provider: 'antigravity', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } } } });
    await expect(h.svc.start(CTX, { goal: 'x', model: 'opus' })).rejects.toThrow(/Antigravity has no model opus/);
    expect(h.spawned).toHaveLength(0);
  });

  it('a Codex agent starts Codex agents, on a model Codex lists (ADR 0040)', async () => {
    const h = harness({ spec: { provider: 'codex', strategy: { kind: 'single', lead: { model: 'gpt-6-luna' } } } });
    await expect(h.svc.start(CTX, { goal: 'x', model: 'opus' })).rejects.toThrow(/Codex has no model opus/);
    expect(h.spawned).toHaveLength(0);
    await h.svc.start(CTX, { goal: 'x', model: 'gpt-5.6-terra' });
    expect(h.spawned[0]).toMatchObject({ provider: 'codex', strategy: { kind: 'single', lead: { model: 'gpt-5.6-terra' } } });
    expect(h.spawned[0]!.accountId).toBeUndefined();
  });

  it('uses a given title, model and mode, and never more permissive than the caller or Bypass', async () => {
    const h = harness({ mode: 'bypassPermissions', defaultMode: 'bypassPermissions' });
    await h.svc.start(CTX, { goal: 'x', title: 'Do x', model: 'sonnet', mode: 'auto' });
    // A bare alias is pinned like Spawn does (Settings › Models › Model versions).
    expect(h.spawned[0]).toMatchObject({ title: 'Do x', mode: 'auto', strategy: { kind: 'single', lead: { model: 'claude-sonnet-5-5' } } });
    expect(h.spawned[0]!.autoTitle).toBeUndefined();
    await h.svc.start(CTX, { goal: 'y' });
    expect(h.spawned[1]!.mode).toBe('auto');
    const strict = harness({ mode: 'plan' });
    await expect(strict.svc.start(CTX, { goal: 'x', mode: 'default' })).rejects.toThrow(/plan mode or a stricter one/);
    await strict.svc.start(CTX, { goal: 'x' });
    expect(strict.spawned[0]!.mode).toBe('plan');
  });

  it('refuses when the setting is off, for an agent started by an agent, and over the live limit', async () => {
    const off = harness({ on: false });
    expect(off.svc.canStart('caller')).toBe(false);
    await expect(off.svc.start(CTX, { goal: 'x' })).rejects.toThrow(/off in Settings/);
    const nested = harness({ spec: { startedBy: 'grandparent' } });
    expect(nested.svc.canStart('caller')).toBe(false);
    await expect(nested.svc.start(CTX, { goal: 'x' })).rejects.toThrow(/started by another agent/);
    const h = harness();
    for (let i = 0; i < AGENT_START_LIMITS.live; i++) await h.svc.start(CTX, { goal: `task ${i}` });
    await expect(h.svc.start(CTX, { goal: 'one more' })).rejects.toThrow(/at most 8 at once/);
    // Archived children free their slot.
    h.live[1] = { ...h.live[1]!, archived: { reason: 'completed', at: 1 } as never };
    await expect(h.svc.start(CTX, { goal: 'one more' })).resolves.toMatchObject({ id: `child-${AGENT_START_LIMITS.live + 1}` });
    expect(off.events[0]).toEqual({ name: 'agent_started_by_agent', props: { by: 'agent', outcome: 'off', card: false } });
    expect(nested.events[0]!.props).toMatchObject({ outcome: 'nested' });
    expect(h.events.at(-2)!.props).toMatchObject({ outcome: 'limit' });
    expect(off.spawned).toEqual([]);
    expect(nested.spawned).toEqual([]);
  });

  it('stays in the caller project: a foreign or removed project is refused', async () => {
    const h = harness();
    await expect(h.svc.start({ agentId: 'caller', projectId: 'p2' }, { goal: 'x' })).rejects.toThrow(/project/);
    h.live[0] = { ...h.live[0]!, projectId: 'gone' };
    await expect(h.svc.start({ agentId: 'caller' }, { goal: 'x' })).rejects.toThrow(/project/);
    await expect(h.svc.start({ agentId: 'nobody' }, { goal: 'x' })).rejects.toThrow(/does not know/);
    expect(h.spawned).toEqual([]);
  });

  it('base mine starts from the caller branch, and only for a worktree agent with one', async () => {
    const h = harness({ branch: 'oide/login' });
    await h.svc.start(CTX, { goal: 'x', base: 'mine' });
    expect(h.spawned[0]).toMatchObject({ workIn: 'worktree-from-main', baseRef: 'oide/login' });
    const art = harness({ spec: { workIn: 'artifact-folder', artifactId: 'art-1' } });
    await expect(art.svc.start(CTX, { goal: 'x', base: 'mine' })).rejects.toThrow(/branch of your own/);
  });

  it('a board agent links the new agent to a card it may see; a bad card stops the start', async () => {
    const h = harness({ spec: { workIn: 'artifact-folder', artifactId: 'board-1' }, kind: 'board' });
    const out = await h.svc.start(CTX, { goal: 'x', card: { boardId: 'board-1', cardId: 'card-1' } });
    expect(out.linkedCard).toBe(true);
    expect(h.links).toEqual(['check:board-1', 'board-1/card-1->child-1']);
    expect(h.events[0]!.props).toEqual({ by: 'board', outcome: 'started', mode: 'default', card: true });
    await expect(h.svc.start(CTX, { goal: 'x', card: { boardId: 'board-1', cardId: 'nope' } })).rejects.toThrow(/not on that board/);
    expect(h.spawned).toHaveLength(1);
  });

  it('check resolves what would start without starting it; refusals are counted', async () => {
    const h = harness();
    await expect(h.svc.check(CTX, { goal: 'Fix it', mode: 'plan' })).resolves.toEqual({ title: 'Fix it', mode: 'plan' });
    expect(h.spawned).toEqual([]);
    await expect(h.svc.check(CTX, { goal: 'x', mode: 'auto' })).rejects.toThrow(/stricter/);
    h.svc.release(CTX, { goal: 'x', card: { boardId: 'b', cardId: 'c' } }, 'denied');
    h.svc.release(CTX, { goal: 'x' }, 'abandoned');
    expect(h.events.map((e) => e.props)).toEqual([
      { by: 'agent', outcome: 'refused', card: false },
      { by: 'agent', outcome: 'denied', card: true },
      { by: 'agent', outcome: 'abandoned', card: false },
    ]);
  });

  it('a passed check holds a slot until start or release, so open prompts count against the limit', async () => {
    const h = harness();
    for (let i = 0; i < AGENT_START_LIMITS.live - 2; i++) await h.svc.start(CTX, { goal: `task ${i}` });
    const a = await h.svc.check(CTX, { goal: 'a' });
    const b = await h.svc.check(CTX, { goal: 'b' });
    await expect(h.svc.check(CTX, { goal: 'c' })).rejects.toThrow(/waiting for the user/);
    h.svc.release(CTX, { goal: 'b' }, 'denied');
    await h.svc.start(CTX, { goal: 'a' }, a);
    expect(h.live.filter((x) => x.startedBy === 'caller')).toHaveLength(AGENT_START_LIMITS.live - 1);
    // The released slot and the started one are free again: exactly one more fits.
    await expect(h.svc.check(CTX, { goal: 'd' })).resolves.toBeDefined();
    await expect(h.svc.check(CTX, { goal: 'e' })).rejects.toThrow(/at most 8/);
    expect(b.title).toBe('b');
  });

  it('starts with the approved mode at most, even if the caller became looser while the user was asked', async () => {
    const h = harness({ mode: 'default', defaultMode: 'auto' });
    const approved = await h.svc.check(CTX, { goal: 'x' });
    expect(approved.mode).toBe('default');
    h.live[0] = { ...h.live[0]!, mode: 'auto' };
    await h.svc.start(CTX, { goal: 'x' }, approved);
    expect(h.spawned[0]!.mode).toBe('default');
    // Stricter meanwhile: the stricter mode wins.
    const again = await h.svc.check(CTX, { goal: 'y' });
    expect(again.mode).toBe('auto');
    h.live[0] = { ...h.live[0]!, mode: 'plan' };
    await h.svc.start(CTX, { goal: 'y' }, again);
    expect(h.spawned[1]!.mode).toBe('plan');
  });

  it('concurrent starts cannot pass the live limit together (parallel subagents of one agent)', async () => {
    const h = harness({ slowSpawn: true });
    for (let i = 0; i < AGENT_START_LIMITS.live - 1; i++) await h.svc.start(CTX, { goal: `task ${i}` });
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => h.svc.start(CTX, { goal: `burst ${i}` })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(h.live.filter((a) => a.startedBy === 'caller')).toHaveLength(AGENT_START_LIMITS.live);
    // The reservations are released: once one is archived, there is room again.
    h.live[1] = { ...h.live[1]!, archived: { reason: 'completed', at: 1 } as never };
    await expect(h.svc.start(CTX, { goal: 'after' })).resolves.toBeDefined();
  });

  it('a retrieval agent cannot start agents', async () => {
    const h = harness({ retrieval: true });
    expect(h.svc.canStart('caller')).toBe(false);
    await expect(h.svc.start(CTX, { goal: 'x' })).rejects.toThrow(/retrieval agent/);
    expect(h.spawned).toEqual([]);
  });

  it('a board triage agent (ADR 0057) cannot start agents', async () => {
    const h = harness({ spec: { workIn: 'artifact-folder', artifactId: 'board-1', boardTriage: true }, kind: 'board' });
    expect(h.svc.canStart('caller')).toBe(false);
    await expect(h.svc.start(CTX, { goal: 'x' })).rejects.toThrow(/triage agent does not start agents/);
    expect(h.spawned).toEqual([]);
    // The same board agent without the flag may.
    expect(harness({ spec: { workIn: 'artifact-folder', artifactId: 'board-1' }, kind: 'board' }).svc.canStart('caller')).toBe(true);
  });

  it('titleFromGoal takes the first non-empty line, cut to 60 characters', () => {
    expect(titleFromGoal('\n\n  Fix   the test  \nrest')).toBe('Fix the test');
    expect([...titleFromGoal('a'.repeat(100))]).toHaveLength(60);
    expect(titleFromGoal('   ')).toBe('Agent task');
    // Cleaned like a set_title title: no bidi or zero-width characters from card text.
    expect(titleFromGoal('Fix\u202e login\u200b test')).toBe('Fix login test');
  });
});

describe('AgentStarterService for the orchestrator (ADR 0059: no caller limits beyond the person’s own)', () => {
  const orchestrator = { kind: 'orchestrator' as const, workIn: 'artifact-folder' as const };

  it('may start with the setting off, past the live limit, up to Auto whatever its own mode, never Bypass', async () => {
    const h = harness({ on: false, mode: 'default', defaultMode: 'bypassPermissions', spec: orchestrator });
    expect(h.svc.canStart('caller')).toBe(true);
    for (let i = 0; i <= AGENT_START_LIMITS.live; i++) await h.svc.start(CTX, { goal: `Task ${i}` });
    expect(h.spawned).toHaveLength(AGENT_START_LIMITS.live + 1);
    // The project's Bypass default falls back to Auto; it is still marked as started by an agent.
    expect(h.spawned[0]).toMatchObject({ mode: 'auto', startedBy: 'caller', workIn: 'worktree-from-main' });
    await h.svc.start(CTX, { goal: 'Edits', mode: 'acceptEdits' });
    expect(h.spawned.at(-1)!.mode).toBe('acceptEdits');
  });

  it('what it starts is work it handed off; what another agent starts is not', async () => {
    const h = harness({ spec: orchestrator });
    await h.svc.start(CTX, { goal: 'Fix it' });
    expect(h.handedOff).toEqual(['child-1']);
    const other = harness();
    await other.svc.start(CTX, { goal: 'Fix it' });
    expect(other.handedOff).toEqual([]);
  });

  it('belongs to no project: its agent starts in the board’s project, else in the last opened one', async () => {
    const home = { agentId: 'caller', projectId: ORCHESTRATOR_HOME_ID };
    const h = harness({ spec: { ...orchestrator, projectId: ORCHESTRATOR_HOME_ID }, projects: ['p1', 'p2'] });
    h.live[0]!.projectId = ORCHESTRATOR_HOME_ID;
    await h.svc.start(home, { goal: 'Fix it' });
    await h.svc.start(home, { goal: 'The card', card: { boardId: 'board-2', cardId: 'card-1' } });
    expect(h.spawned.map((s) => s.projectId)).toEqual(['p1', 'p2']);
  });

  it('starts in the project that was resolved when the person was asked, whatever is opened meanwhile', async () => {
    const projects = ['p1', 'p2'];
    const h = harness({ spec: orchestrator, projects });
    const approved = await h.svc.check(CTX, { goal: 'Fix it' });
    expect(approved.projectId).toBe('p1');
    projects.reverse();
    await h.svc.start(CTX, { goal: 'Fix it' }, approved);
    expect(h.spawned[0]!.projectId).toBe('p1');
    const again = await h.svc.check(CTX, { goal: 'Fix it' });
    projects.splice(projects.indexOf(again.projectId!), 1);
    await expect(h.svc.start(CTX, { goal: 'Fix it' }, again)).rejects.toThrow('not open any more');
  });

  it('with no project open it starts nothing and is told to offer to add one', async () => {
    const h = harness({ spec: orchestrator, projects: [] });
    await expect(h.svc.check(CTX, { goal: 'Fix it' })).rejects.toThrow(/No project is open in oIDE yet.*add one/);
    await expect(h.svc.start(CTX, { goal: 'Fix it' })).rejects.toThrow(/No project is open/);
    expect(h.spawned).toEqual([]);
  });

  it('lists every live agent, not only the ones it started; another agent still sees only its own', async () => {
    const h = harness({ spec: orchestrator });
    h.live.push(summary('person-agent', { createdAt: 5 }), summary('gone', { archived: {} } as unknown as Partial<AgentSummary>));
    await h.svc.start(CTX, { goal: 'Fix it' });
    expect(h.svc.list(CTX).agents.map((a) => a.id).sort()).toEqual(['child-1', 'person-agent']);
    const other = harness();
    other.live.push(summary('person-agent'));
    expect(other.svc.list(CTX)).toEqual({ agents: [] });
  });

  it('lists agents that need the person first, then working ones, and only counts idle ones unless asked', () => {
    const h = harness({ spec: orchestrator });
    const long = 'x'.repeat(3000);
    h.live.push(
      summary('idle', { status: 'turn-ended', createdAt: 90 }),
      summary('works', { status: 'running', createdAt: 80, lastMessage: long }),
      summary('submitted', { status: 'ready-for-review', createdAt: 70, review: { agentId: 'submitted', summary: long, checks: [], submittedAt: 1 } }),
      summary('stopped-elsewhere', { status: 'stopped', projectId: 'p2', createdAt: 60 }),
      summary('queued', { status: 'queued', createdAt: 50 }),
      summary('asks', { status: 'needs-permission', projectId: 'p2', createdAt: 40, pendingPermission: { requestId: 'r', agentId: 'asks', toolName: 'Bash', input: {}, summary: 'Run npm test', createdAt: 1 } }),
      summary('failed', { status: 'error', createdAt: 30 }),
    );
    const ids = (r: ReturnType<typeof h.svc.list>) => r.agents.map((a) => a.id);
    const short = h.svc.list(CTX);
    expect(ids(short)).toEqual(['asks', 'failed', 'submitted', 'works', 'queued']);
    expect(short.idle).toBe(2);
    expect(short.short).toMatch(/all: true.*projectId/);
    expect(short.agents[0]).toMatchObject({ projectId: 'p2', pendingPermission: 'Run npm test' });
    // agent_read has the rest of what an agent said.
    expect(short.agents[2]!.review).toHaveLength(300);
    expect(short.agents[3]!.lastMessage).toHaveLength(200);

    const all = h.svc.list(CTX, { all: true });
    expect(ids(all)).toEqual(['asks', 'failed', 'submitted', 'works', 'queued', 'idle', 'stopped-elsewhere']);
    expect(all).not.toHaveProperty('idle');
    expect(all).not.toHaveProperty('short');
    expect(ids(h.svc.list(CTX, { projectId: 'p1' }))).toEqual(['failed', 'submitted', 'works', 'queued', 'idle']);
    expect(h.svc.list(CTX, { projectId: 'nope' })).toEqual({ agents: [], short: 'No open project has that id.' });
  });

  it('answers an ordinary agent as before: its own agents, newest first, idle ones too, with their longer texts', () => {
    const h = harness();
    h.live.push(summary('asks', { status: 'needs-permission', startedBy: 'caller', createdAt: 1 }), summary('idle', { status: 'turn-ended', startedBy: 'caller', createdAt: 2, lastMessage: 'x'.repeat(3000) }), summary('other', { createdAt: 3 }));
    const listed = h.svc.list(CTX, { projectId: 'nope' });
    expect(listed).toEqual({
      agents: [
        { id: 'idle', title: 'idle', status: 'turn-ended', mode: 'default', lastMessage: `${'x'.repeat(599)}…` },
        { id: 'asks', title: 'asks', status: 'needs-permission', mode: 'default' },
      ],
    });
  });

  it('lists the running commands of an agent that waits on a job', () => {
    const h = harness({ spec: orchestrator });
    const command = { id: 'c', agentId: 'waits', toolUseId: 't', command: 'pnpm publish', status: 'running' as const, startedAt: 1_000 };
    h.live.push(summary('waits', { status: 'waiting-on-job', backgroundCommands: [command, { ...command, id: 'd', status: 'done' }] }), summary('works', { status: 'running', backgroundCommands: [command] }));
    const byId = Object.fromEntries(h.svc.list(CTX).agents.map((a) => [a.id, a.runningCommands]));
    expect(byId).toEqual({ waits: [{ label: 'pnpm publish', startedAt: new Date(1_000).toISOString() }], works: undefined });
  });
});
