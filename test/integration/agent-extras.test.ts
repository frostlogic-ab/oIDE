import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Rename, Run again's goal lookup, question notifications, Do not disturb and the app icon badge,
 * through the real IPC router against tools/fake-claude (plain Node, no Electron).
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function harness(opts: Parameters<typeof startHarness>[0] = {}): Promise<Harness> {
  const h = await startHarness(opts);
  open.push(h);
  dirs.push(h.userData);
  return h;
}

async function agent(h: Harness, id: string): Promise<AgentSummary | undefined> {
  return (await h.call('agents.list', undefined)).find((a) => a.id === id);
}

/** fake-claude answers with the goal it was given: a goal with a question mark ends its turn as a question. */
const ASKS = 'Say hello. Which file should you start with?';

async function spawnIdle(h: Harness, goal = 'Say hello and ask me something') {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  const [a] = await h.call('agents.spawn', { projectId: project.id, title: 'Say hello', goal, autoTitle: true, mode: 'acceptEdits', strategy });
  await waitFor(async () => (await agent(h, a!.id))?.status === (goal === ASKS ? 'has-question' : 'turn-ended'), 'its turn ended');
  return { project, agent: a! };
}

describe('agent extras (rename, goal, notifications, badge)', () => {
  it('renames a Wall agent and an archived one; the name survives a restart; the goal is returned for Run again', async () => {
    const h1 = await harness();
    const { project, agent: a } = await spawnIdle(h1);

    expect(await h1.fails('agents.rename', { agentId: a.id, title: '   ' })).toBe('invalid_input');
    const renamed = await h1.call('agents.rename', { agentId: a.id, title: '  Greet\nthe user  ' });
    expect(renamed.title).toBe('Greet the user');
    expect((await agent(h1, a.id))?.title).toBe('Greet the user');
    expect(await h1.call('agents.goal', { agentId: a.id })).toEqual({ projectId: project.id, goal: 'Say hello and ask me something' });
    expect(await h1.fails('agents.goal', { agentId: 'no-such-agent' })).toBe('not_found');

    await h1.call('agents.archive', { agentId: a.id });
    const archived = await h1.call('agents.rename', { agentId: a.id, title: 'Archived greeting' });
    expect(archived.title).toBe('Archived greeting');
    expect(archived.archived).toBeDefined();
    expect(h1.eventsOf('agents.archived').some((s) => s.id === a.id && s.title === 'Archived greeting')).toBe(true);
    expect((await h1.call('agents.getArchived', { agentId: a.id })).title).toBe('Archived greeting');
    expect((await h1.call('agents.goal', { agentId: a.id })).goal).toBe('Say hello and ask me something');

    const wt = archived.worktreePath!;
    open.splice(open.indexOf(h1), 1);
    await h1.close();
    const h2 = await harness({ userData: h1.userData });
    // Restore registers only the Wall's worktrees; opening the archived agent makes its kept worktree reachable again.
    const samePath = (x: string) => x.toLowerCase() === wt.toLowerCase();
    expect(h2.ctx.roots.list('worktree').some(samePath)).toBe(false);
    // Wall › Archived lists it (Focus then opens it from the list without asking again).
    expect((await h2.call('agents.listArchived', { limit: 50 })).items.map((x) => x.title)).toContain('Archived greeting');
    expect(h2.ctx.roots.list('worktree').some(samePath)).toBe(true);
    expect((await h2.call('agents.getArchived', { agentId: a.id })).title).toBe('Archived greeting');
  });

  it('edits the goal of a queued agent through IPC; the edit survives a restart; refused once it started', async () => {
    const repo = makeRepo();
    dirs.push(repo);
    // Setting --fake-scenario extra flags is confirmed natively (SEC-07): accept.
    const h1 = await harness({ confirm: 'accept' });
    await h1.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario permission' }, agents: { maxRunning: 1 } } });
    h1.allowOpen(repo);
    const project = (await h1.call('projects.open', { path: repo }))!;
    const [a] = await h1.call('agents.spawn', { projectId: project.id, title: 'First', goal: 'Run tests', mode: 'default', strategy });
    await waitFor(async () => (await agent(h1, a!.id))?.status === 'needs-permission', 'a holds the only slot');
    const [b] = await h1.call('agents.spawn', { projectId: project.id, title: 'Old stand-in', autoTitle: true, goal: 'Old stand-in', mode: 'default', strategy });
    expect((await agent(h1, b!.id))?.status).toBe('queued');

    expect(await h1.fails('agents.setGoal', { agentId: a!.id, goal: 'Too late' })).toBe('conflict');
    expect(await h1.fails('agents.setGoal', { agentId: b!.id, goal: '   ' })).toBe('invalid_input');
    expect(await h1.fails('agents.setGoal', { agentId: 'no-such-agent', goal: 'x' })).toBe('not_found');
    const goal = 'Update the README\nMention the new flag.';
    const edited = await h1.call('agents.setGoal', { agentId: b!.id, goal: `  ${goal}  ` });
    expect(edited.title).toBe('Update the README');
    expect(await h1.call('agents.goal', { agentId: b!.id })).toEqual({ projectId: project.id, goal });

    open.splice(open.indexOf(h1), 1);
    await h1.close();
    const h2 = await harness({ userData: h1.userData, confirm: 'accept' });
    expect((await h2.call('agents.goal', { agentId: b!.id })).goal).toBe(goal);
    expect((await agent(h2, b!.id))?.title).toBe('Update the README');
  });

  it('badges agents restored waiting on you right after a restart', async () => {
    const h1 = await harness();
    await spawnIdle(h1, ASKS);
    open.splice(open.indexOf(h1), 1);
    await h1.close();
    const badges: number[] = [];
    await harness({ userData: h1.userData, platform: { setAttention: (count) => void badges.push(count) } });
    await waitFor(() => badges.at(-1) === 1, 'badge after restore');
  });

  it('notifies when an agent has a question, not while Do not disturb is on, and badges the agents that need you', async () => {
    const badges: Array<{ count: number; flash: boolean }> = [];
    const h = await harness({ platform: { setAttention: (count, flash) => void badges.push({ count, flash }) } });
    const { agent: a } = await spawnIdle(h, ASKS);
    await waitFor(() => h.notifications.some((n) => n.endsWith('has a question')), 'question notification');
    expect(h.eventsOf('notify').some((n) => n.kind === 'has-question' && n.agentId === a.id)).toBe(true);
    expect(badges.at(-1)).toEqual({ count: 1, flash: true });

    // Badge off clears it at once.
    await h.call('settings.update', { patch: { agents: { notifications: { badge: false } } } });
    await waitFor(() => badges.at(-1)?.count === 0, 'badge cleared');
    await h.call('settings.update', { patch: { agents: { notifications: { badge: true, snoozedUntil: Date.now() + 60 * 60_000 } } } });

    const before = h.notifications.length;
    const toastsBefore = h.eventsOf('notify').filter((n) => n.kind === 'has-question').length;
    await h.call('agents.send', { agentId: a.id, message: { kind: 'text', text: 'again please?' } });
    // The fake answers fast: wait for the second question's toast rather than for "running".
    await waitFor(() => h.eventsOf('notify').filter((n) => n.kind === 'has-question').length > toastsBefore, 'in-app toast still sent');
    expect(h.notifications.length).toBe(before);
    expect(badges.at(-1)).toEqual({ count: 1, flash: false });

    // Archiving the agent takes it off the badge.
    await h.call('agents.archive', { agentId: a.id });
    await waitFor(() => badges.at(-1)?.count === 0, 'badge cleared after archive');
  });

  it('a turn that asked nothing: "ended its turn" under the ready-for-review switch, never a question, no badge and no flash (ADR 0064)', async () => {
    const badges: Array<{ count: number; flash: boolean }> = [];
    const desktop: Array<[string, string]> = [];
    const h = await harness({ platform: { setAttention: (count, flash) => void badges.push({ count, flash }), notify: (title, body) => void desktop.push([title, body]) } });
    const { agent: a } = await spawnIdle(h);
    const told = () => h.eventsOf('notify').filter((n) => n.agentId === a.id);
    await waitFor(() => told().length > 0, 'the notice');
    expect(told()).toEqual([expect.objectContaining({ level: 'info', kind: 'turn-ended', message: 'Say hello ended its turn' })]);
    expect(desktop).toEqual([['Say hello ended its turn', 'Hello from fake-claude. You said: Say hello and ask me something']]);
    expect(badges.some((b) => b.count > 0 || b.flash)).toBe(false);

    // The ready-for-review switch turns it off; the question switch has no say.
    await h.call('settings.update', { patch: { agents: { notifications: { readyForReview: false } } } });
    await h.call('agents.send', { agentId: a.id, message: { kind: 'text', text: 'again please' } });
    await waitFor(async () => { const s = await agent(h, a.id); return s?.status === 'turn-ended' && s.lastMessage?.includes('again please'); }, 'the second turn');
    expect(told()).toHaveLength(1);
    expect(desktop).toHaveLength(1);
  });
});
