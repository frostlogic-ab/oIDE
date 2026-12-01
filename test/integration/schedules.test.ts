import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Schedules (ADR 0039, Schedules) end to end in plain Node: the real IPC router and services, with
 * tools/fake-claude as the agent. Run now starts an agent with the saved spec and the schedule mark;
 * the timed run starts at its time; the agent cannot start agents; Spawn cannot forge the mark.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const GOAL = 'Write the file. [fake-scenario:review]';
const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function setup() {
  const clock = { now: Date.now() };
  const h = await startHarness({ confirm: 'accept', schedulesNow: () => clock.now });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, clock, project };
}

const scheduled = async (h: Harness): Promise<AgentSummary[]> => (await h.call('agents.list', undefined)).filter((a) => a.schedule);

describe('Schedules (main services, fake-claude)', () => {
  it('Run now starts an agent with the saved spec, marked as started by the schedule, that cannot start agents', async () => {
    const { h, project } = await setup();
    const saved = await h.call('schedules.save', { spec: { projectId: project.id, title: 'Nightly', goal: GOAL, mode: 'acceptEdits', strategy }, rule: { kind: 'daily', time: '02:00' } });
    expect(saved).toMatchObject({ enabled: true, rule: { kind: 'daily', time: '02:00' } });
    expect(saved.nextRunAt).toBeGreaterThan(Date.now());
    expect(await h.call('schedules.list', undefined)).toHaveLength(1);

    const { agentId } = await h.call('schedules.runNow', { id: saved.id });
    const agent = await waitFor(async () => (await scheduled(h)).find((a) => a.id === agentId), 'the scheduled agent');
    expect(agent).toMatchObject({ schedule: saved.id, mode: 'acceptEdits', workIn: 'worktree-from-main', projectId: project.id });
    expect(h.services.agents.supervisor.spec(agentId)).toMatchObject({ goal: GOAL, schedule: saved.id, attempts: 1 });
    expect(h.services.agentStarter.canStart(agentId)).toBe(false);
    const after = (await h.call('schedules.list', undefined))[0]!;
    expect(after.lastRun).toMatchObject({ outcome: 'started', agentId, manual: true });
    expect(after.nextRunAt).toBe(saved.nextRunAt);
    // One live run: a second Run now is refused while the first is on the Wall.
    expect(await h.fails('schedules.runNow', { id: saved.id })).toBe('conflict');
    expect(h.events.some((e) => e.event === 'schedules.changed')).toBe(true);
  });

  it('the timed run starts at its time', async () => {
    const { h, clock, project } = await setup();
    const saved = await h.call('schedules.save', { spec: { projectId: project.id, title: 'Hourly', goal: GOAL, mode: 'auto', strategy }, rule: { kind: 'hours', every: 1 } });
    // Its time comes (the service's clock), and the service looks.
    clock.now = saved.nextRunAt! + 1_000;
    await h.services.schedules.evaluate();
    const agent = await waitFor(async () => (await scheduled(h))[0], 'the scheduled agent');
    expect(agent.schedule).toBe(saved.id);
    const after = (await h.call('schedules.list', undefined))[0]!;
    expect(after.lastRun).toMatchObject({ outcome: 'started', at: saved.nextRunAt, agentId: agent.id });
    expect(after.nextRunAt).toBe(saved.nextRunAt! + 60 * 60_000);
  });

  it('Spawn cannot forge the schedule mark; schedules cannot be saved with Bypass or for an untrusted project', async () => {
    const { h, project } = await setup();
    expect(await h.fails('agents.spawn', { projectId: project.id, title: 'x', goal: 'y', mode: 'auto', strategy, schedule: 'sch-x' })).toBe('forbidden');
    expect(await h.fails('schedules.save', { spec: { projectId: project.id, title: 'x', goal: 'y', mode: 'bypassPermissions', strategy }, rule: { kind: 'daily', time: '02:00' } })).toBe('invalid_input');
    await h.call('projects.trust', { projectId: project.id, trusted: false });
    expect(await h.fails('schedules.save', { spec: { projectId: project.id, title: 'x', goal: 'y', mode: 'auto', strategy }, rule: { kind: 'daily', time: '02:00' } })).toBe('forbidden');
    expect(await h.call('schedules.list', undefined)).toEqual([]);
  });
});
