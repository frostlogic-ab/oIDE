import { describe, expect, it, vi } from 'vitest';
import { MAX_LIVE_ARTIFACT_CONVERSATIONS, ORCHESTRATOR_AGENT_LIMITS, type AgentEvent, type AgentSpec, type AgentSpecInput, type AgentSummary, type ArtifactMeta, type UserMessage } from '@oide/protocol';
import { openStore } from '@oide/store';
import { ArtifactAgentService } from './artifact-agent.js';
import { conversationMessages, OrchestratorAgentsService } from './orchestrator-agents.js';
import { OrchestratorHandedOff } from './orchestrator-handed-off.js';

const summary = (over: Partial<AgentSummary>): AgentSummary => ({ projectId: 'p1', title: 'Agent', status: 'ready-for-review', createdAt: 0, ...over }) as AgentSummary;
const meta = { id: 'art-1', slug: 'login', title: 'Login', kind: 'design', projectId: 'p1', location: 'app-data', version: 2, entry: 'index.html', createdAt: 0, updatedAt: 0 } as ArtifactMeta;

function setup(opts: { live?: number; defaultMode?: AgentSpec['mode']; events?: AgentEvent[]; builder?: Partial<AgentSummary> } = {}) {
  const agents: AgentSummary[] = [
    summary({ id: 'orch', title: 'Orchestrator', status: 'running' }),
    summary({ id: 'builder', title: 'Retry loop', status: 'running', branch: 'oide/retry', ...opts.builder }),
    summary({ id: 'design', title: 'Login design', status: 'has-question', artifactId: 'art-1', createdAt: 1 }),
    ...Array.from({ length: Math.max(0, (opts.live ?? 1) - 1) }, (_, i) => summary({ id: `c${i}`, title: `Chat ${i}`, status: 'ready-for-review', artifactId: 'art-1', createdAt: 2 + i })),
  ];
  const specs: Record<string, Partial<AgentSpec>> = {
    orch: { kind: 'orchestrator', workIn: 'artifact-folder' },
    builder: { workIn: 'worktree-from-main' },
    design: { workIn: 'artifact-folder', artifactId: 'art-1' },
  };
  const state = { artifactProject: 'p1' as string | undefined, openProject: 'p1' as string | undefined, announces: 'needed' as 'needed' | 'all' | 'off', boardsOf: {} as Record<string, string[]> };
  const spawned: AgentSpecInput[] = [];
  const artifactAgents = new ArtifactAgentService({
    metaOf: () => ({ ...meta, projectId: state.artifactProject }) as ArtifactMeta,
    agents: () => agents,
    spawn: async (spec) => {
      spawned.push(spec);
      return [summary({ id: 'new', title: spec.title, status: 'starting', artifactId: spec.artifactId })];
    },
    hasProject: (id) => id === 'p1',
    defaults: async () => ({ mode: opts.defaultMode ?? 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
  } as ConstructorParameters<typeof ArtifactAgentService>[0]);
  const sent: Array<{ id: string; msg: UserMessage }> = [];
  const track = vi.fn();
  const handedOff: string[] = [];
  const followed = new OrchestratorHandedOff({ kv: openStore(':memory:').ui.kv });
  const boards = new Map(Array.from({ length: 25 }, (_, i) => [`b${i}`, `Board ${i}`]));
  const svc = new OrchestratorAgentsService({
    agent: (id) => agents.find((a) => a.id === id),
    spec: (id) => specs[id] as AgentSpec | undefined,
    openProject: () => state.openProject,
    startArtifactAgent: (input) => artifactAgents.start(input),
    send: (id, msg) => {
      sent.push({ id, msg });
      const a = agents.find((x) => x.id === id);
      if (a && a.status === 'has-question') a.status = 'running';
    },
    events: () => opts.events ?? [],
    handedOff: (id) => void handedOff.push(id),
    followed,
    board: (id) => (boards.has(id) ? { title: boards.get(id)! } : undefined),
    boardsOf: (id) => state.boardsOf[id] ?? [],
    announces: () => state.announces,
    track,
  });
  return { svc, spawned, sent, track, handedOff, followed, boards, agents, specs, state };
}

const ORCH = { agentId: 'orch', projectId: 'p1' };
const BUILDER = { agentId: 'builder', projectId: 'p1' };
const err = (p: () => unknown) => {
  try {
    const r = p();
    return r instanceof Promise ? r.then(() => undefined, (e: { code?: string; message: string }) => e) : undefined;
  } catch (e) {
    return e as { code?: string; message: string };
  }
};

describe('OrchestratorAgentsService (ADR 0059)', () => {
  it('knows the orchestrator by its spec, and refuses every tool to any other agent', async () => {
    const { svc, spawned, sent, track } = setup();
    expect(svc.isOrchestrator('orch')).toBe(true);
    expect(svc.isOrchestrator('builder')).toBe(false);
    expect(svc.isOrchestrator('design')).toBe(false);
    expect(await err(() => svc.startArtifactAgent(BUILDER, { artifactId: 'art-1', text: 'Build it' }))).toMatchObject({ code: 'forbidden' });
    expect(await err(() => svc.send(BUILDER, { agentId: 'design', text: 'Hi' }))).toMatchObject({ code: 'forbidden' });
    expect(err(() => svc.read(BUILDER, { agentId: 'design', last: 3 }))).toMatchObject({ code: 'forbidden' });
    expect(spawned).toEqual([]);
    expect(sent).toEqual([]);
    expect(track).toHaveBeenCalledWith({ tool: 'artifact_agent_start', outcome: 'refused' });
  });

  it('starts a conversation on the artifact as from its Agent panel, with the text as its first message', async () => {
    const { svc, spawned, track } = setup();
    const out = await svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: ' Build the hero. ', mode: 'acceptEdits', model: 'opus' });
    expect(out).toEqual({ agentId: 'new', title: expect.any(String), status: 'starting' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ projectId: 'p1', goal: 'Build the hero.', workIn: 'artifact-folder', artifactId: 'art-1', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'opus' } } });
    // The person's conversation: not marked as started by an agent.
    expect(spawned[0]!.startedBy).toBeUndefined();
    expect(track).toHaveBeenCalledWith({ tool: 'artifact_agent_start', outcome: 'ok', target: 'artifact' });
  });

  it('an artifact without a project gets its agent in the last opened one, and none while no project is open', async () => {
    const h = setup();
    h.state.artifactProject = undefined;
    await h.svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' });
    expect(h.spawned[0]!.projectId).toBe('p1');
    h.state.openProject = undefined;
    expect(await err(() => h.svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' }))).toMatchObject({ code: 'needs_project' });
    expect(h.spawned).toHaveLength(1);
  });

  it(`respects the cap of ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations per artifact`, async () => {
    const { svc, spawned, track } = setup({ live: MAX_LIVE_ARTIFACT_CONVERSATIONS });
    const e = await err(() => svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' }));
    expect(e).toMatchObject({ code: 'busy' });
    expect(spawned).toEqual([]);
    expect(track).toHaveBeenCalledWith({ tool: 'artifact_agent_start', outcome: 'busy', target: 'artifact' });
    // One fewer: it starts.
    await expect(setup({ live: MAX_LIVE_ARTIFACT_CONVERSATIONS - 1 }).svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' })).resolves.toMatchObject({ agentId: 'new' });
  });

  it("never starts a conversation in Bypass, even when it is the project's default", async () => {
    const { svc, spawned } = setup({ defaultMode: 'bypassPermissions' });
    await svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' });
    expect(spawned[0]!.mode).toBe('auto');
  });

  it("sends the text to an artifact agent as the person's own message, not a peer note, and wakes it", async () => {
    const { svc, sent, track } = setup();
    const out = await svc.send(ORCH, { agentId: 'design', text: '  Yes, add pricing.  ' });
    expect(sent).toEqual([{ id: 'design', msg: { kind: 'text', text: 'Yes, add pricing.' } }]);
    expect(sent[0]!.msg.kind).not.toBe('oide-notice');
    expect(out).toEqual({ agentId: 'design', title: 'Login design', delivered: 'woken' });
    expect(track).toHaveBeenCalledWith({ tool: 'agent_send', outcome: 'ok', target: 'artifact' });
    expect(await svc.send(ORCH, { agentId: 'builder', text: 'Also log it.' })).toMatchObject({ delivered: 'now' });
  });

  it('records what it started or wrote to as handed off, and nothing that was refused', async () => {
    const { svc, handedOff } = setup();
    await svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' });
    await svc.send(ORCH, { agentId: 'builder', text: 'Also log it.' });
    expect(handedOff).toEqual(['new', 'builder']);
    const full = setup({ live: MAX_LIVE_ARTIFACT_CONVERSATIONS });
    await err(() => full.svc.startArtifactAgent(ORCH, { artifactId: 'art-1', text: 'Build it' }));
    await err(() => full.svc.send(ORCH, { agentId: 'nope', text: 'Hi' }));
    expect(full.handedOff).toEqual([]);
  });

  it('work_follow follows an agent or a board and answers everything followed now, by title', () => {
    const { svc, followed, track } = setup();
    expect(svc.follow(ORCH, { agentId: 'builder', on: true })).toEqual({ following: [{ agentId: 'builder', title: 'Retry loop' }] });
    const both = [{ agentId: 'builder', title: 'Retry loop' }, { boardId: 'b1', title: 'Board 1' }];
    expect(svc.follow(ORCH, { boardId: 'b1', on: true })).toEqual({ following: both });
    // Again changes nothing.
    expect(svc.follow(ORCH, { boardId: 'b1', on: true })).toEqual({ following: both });
    expect(followed.has('builder')).toBe(true);
    expect(svc.follow(ORCH, { agentId: 'builder', on: false })).toEqual({ following: [{ boardId: 'b1', title: 'Board 1' }] });
    expect(svc.follow(ORCH, { boardId: 'b1', on: false })).toEqual({ following: [] });
    expect(track).toHaveBeenCalledWith({ tool: 'work_follow', outcome: 'ok', target: 'branch' });
    expect(track).toHaveBeenCalledWith({ tool: 'work_follow', outcome: 'ok', target: 'board' });
  });

  it('work_follow off also lets go of an agent the orchestrator handed off', () => {
    const { svc, followed } = setup();
    followed.add('builder');
    svc.follow(ORCH, { agentId: 'builder', on: false });
    expect(followed.has('builder')).toBe(false);
  });

  it('work_follow refuses another agent, an unknown id, itself, a reviewer, and both ids or none', () => {
    const { svc, followed, track, specs } = setup();
    expect(err(() => svc.follow(BUILDER, { boardId: 'b1', on: true }))).toMatchObject({ code: 'forbidden' });
    expect(err(() => svc.follow(ORCH, { agentId: 'nope', on: true }))).toMatchObject({ code: 'not_found', message: 'No live agent has that id: agents_list lists them.' });
    expect(err(() => svc.follow(ORCH, { boardId: 'nope', on: true }))).toMatchObject({ code: 'not_found', message: 'No board has that id: artifacts_list lists them.' });
    expect(err(() => svc.follow(ORCH, { agentId: 'orch', on: true }))).toMatchObject({ code: 'invalid_input' });
    specs.design!.reviewOf = 'builder';
    expect(err(() => svc.follow(ORCH, { agentId: 'design', on: true }))).toMatchObject({ code: 'invalid_input' });
    expect(err(() => svc.follow(ORCH, { agentId: 'builder', boardId: 'b1', on: true }))).toMatchObject({ code: 'invalid_input' });
    expect(err(() => svc.follow(ORCH, { on: true }))).toMatchObject({ code: 'invalid_input' });
    expect(followed.followed()).toEqual([]);
    expect(track.mock.calls.every(([p]) => p.outcome === 'refused')).toBe(true);
  });

  it(`work_follow refuses item ${ORCHESTRATOR_AGENT_LIMITS.followed + 1}; one already followed still answers, and a deleted board makes room`, () => {
    const { svc, followed, boards } = setup();
    for (let i = 0; i < ORCHESTRATOR_AGENT_LIMITS.followed; i++) svc.follow(ORCH, { boardId: `b${i}`, on: true });
    expect(err(() => svc.follow(ORCH, { agentId: 'builder', on: true }))).toMatchObject({ code: 'busy', message: expect.stringContaining('stop following one first') });
    expect(followed.has('builder')).toBe(false);
    expect(svc.follow(ORCH, { boardId: 'b0', on: true }).following).toHaveLength(ORCHESTRATOR_AGENT_LIMITS.followed);
    boards.delete('b3');
    const { following } = svc.follow(ORCH, { agentId: 'builder', on: true });
    expect(following).toHaveLength(ORCHESTRATOR_AGENT_LIMITS.followed);
    expect(following).not.toContainEqual(expect.objectContaining({ boardId: 'b3' }));
  });

  it('work_follow says when a setting or a followed board makes the answer untrue', () => {
    const { svc, state } = setup();
    state.boardsOf = { builder: ['b1'] };
    svc.follow(ORCH, { boardId: 'b1', on: true });
    expect(svc.follow(ORCH, { agentId: 'builder', on: false }).note).toContain('on the board "Board 1", which you still follow');
    state.announces = 'off';
    expect(svc.follow(ORCH, { agentId: 'builder', on: true }).note).toContain('is off, so nothing is told');
    state.announces = 'all';
    expect(svc.follow(ORCH, { boardId: 'b1', on: false }).note).toContain('still told');
  });

  it('refuses an unknown agent, itself, and a text that is empty or over the limit', async () => {
    const { svc, sent } = setup();
    expect(await err(() => svc.send(ORCH, { agentId: 'nope', text: 'Hi' }))).toMatchObject({ code: 'not_found' });
    expect(await err(() => svc.send(ORCH, { agentId: 'orch', text: 'Hi' }))).toMatchObject({ code: 'invalid_input' });
    expect(await err(() => svc.send(ORCH, { agentId: 'design', text: '  ' }))).toMatchObject({ code: 'invalid_input' });
    expect(await err(() => svc.send(ORCH, { agentId: 'design', text: 'a'.repeat(ORCHESTRATOR_AGENT_LIMITS.text + 1) }))).toMatchObject({ code: 'invalid_input' });
    expect(sent).toEqual([]);
  });

  it('reads an agent: its status, kind and last messages, oldest first', () => {
    const ev = (seq: number, e: Record<string, unknown>) => ({ agentId: 'design', seq, ts: seq, ...e }) as AgentEvent;
    const events = [
      ev(1, { type: 'user-text', text: 'Make a login page' }),
      ev(2, { type: 'assistant-text', messageId: 'm1', text: 'Done with the form.' }),
      ev(3, { type: 'tool-use', id: 't', name: 'Write', input: {} }),
      ev(4, { type: 'user-text', text: 'long notice body', origin: 'oide', notice: 'Checks changed' }),
      ev(5, { type: 'assistant-text', messageId: 'm2', text: 'Hero is in.' }),
      ev(6, { type: 'assistant-text', messageId: 'm2', text: 'Add pricing?' }),
    ];
    const { svc } = setup({ events });
    const out = svc.read(ORCH, { agentId: 'design', last: 3 });
    expect(out).toMatchObject({ agentId: 'design', title: 'Login design', status: 'has-question', kind: 'artifact', artifactId: 'art-1' });
    expect(out.messages).toEqual([
      { from: 'agent', text: 'Done with the form.' },
      { from: 'oide', text: 'Checks changed' },
      { from: 'agent', text: 'Hero is in.\n\nAdd pricing?' },
    ]);
    expect(svc.read(ORCH, { agentId: 'builder', last: 99 }).kind).toBe('branch');
  });

  it('reads what a waiting-on-job agent waits on: its running commands only, with bounded one-line labels', () => {
    const command = (id: string, over: Partial<AgentSummary['backgroundCommands'][number]> = {}) => ({ id, agentId: 'builder', toolUseId: id, command: 'pnpm dev', status: 'running' as const, startedAt: 1_000, ...over });
    const max = ORCHESTRATOR_AGENT_LIMITS.commandLabel;
    const list = [
      command('done', { status: 'done', endedAt: 2_000 }),
      command('pub', { description: 'Publish\nthe image' }),
      command('long', { description: 'x'.repeat(5_000) }),
      ...Array.from({ length: 6 }, (_, i) => command(`c${i}`)),
    ];
    const read = (builder: Partial<AgentSummary>) => setup({ builder }).svc.read(ORCH, { agentId: 'builder', last: 1 }).runningCommands;
    const out = read({ status: 'waiting-on-job', backgroundCommands: list })!;
    expect(out).toHaveLength(ORCHESTRATOR_AGENT_LIMITS.commands);
    expect(out[0]).toEqual({ label: 'Publish the image', startedAt: new Date(1_000).toISOString() });
    expect(out[1]!.label).toHaveLength(max);
    expect(out[2]!.label).toBe('pnpm dev');
    // Finished commands only, or an agent that is not waiting on a job: none.
    expect(read({ status: 'waiting-on-job', backgroundCommands: list.slice(0, 1) })).toBeUndefined();
    expect(read({ status: 'running', backgroundCommands: list })).toBeUndefined();
  });

  it('conversationMessages keeps at most `last`', () => {
    const events = Array.from({ length: 30 }, (_, i) => ({ agentId: 'a', seq: i, ts: i, type: 'user-text', text: `m${i}` }) as AgentEvent);
    const out = conversationMessages(events, 5);
    expect(out.map((m) => m.text)).toEqual(['m25', 'm26', 'm27', 'm28', 'm29']);
  });

  describe("conversationMessages and the CLI's own interruption line", () => {
    const said = (...texts: string[]) => texts.map((text, i) => ({ agentId: 'a', seq: i, ts: i, type: 'user-text', text }) as AgentEvent);

    it('is not a message of the person', () => {
      const out = conversationMessages(said('Make a login page', '[Request interrupted by user]', '[Request interrupted by user for tool use]', 'Use blue'), 10);
      expect(out).toEqual([{ from: 'person', text: 'Make a login page' }, { from: 'person', text: 'Use blue' }]);
    });

    it('does not use up one of the newest messages', () => {
      const out = conversationMessages(said('m0', 'm1', 'm2', '[Request interrupted by user]', 'm3'), 3);
      expect(out.map((m) => m.text)).toEqual(['m1', 'm2', 'm3']);
    });

    it('stays when the person only mentions it further on', () => {
      const text = 'why does it say [Request interrupted by user]?';
      expect(conversationMessages(said(text), 5)).toEqual([{ from: 'person', text }]);
    });
  });
});
