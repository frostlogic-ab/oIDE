import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Flow events (Usage › Flow) end to end through the real IPC router and services with tools/fake-claude:
 * the trail of one agent from spawn to merge (start, submit, feedback, submit, merged), the Flow numbers
 * `usage.stats` builds from it, the gate's rounds (first-pass yield, fix rounds), and the events going with
 * the agent on "Delete permanently". Nothing of it reaches telemetry.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function harness(trust = false): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', trust });
  open.push(h);
  dirs.push(h.userData);
  return h;
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

/** Wait until `ok`, allowing every tool call the agent asks for on the way. */
function until(h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, ms = 60_000): Promise<AgentSummary> {
  return waitFor(
    async () => {
      const s = await live(h, id);
      if (s?.status === 'needs-permission' && s.pendingPermission) {
        await h.call('agents.answerPermission', { agentId: id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
        return false;
      }
      return s && ok(s) && s;
    },
    what,
    ms,
  );
}

const kinds = (h: Harness, id: string) => h.services.store.flow.forAgent(id).map((e) => e.kind);

describe('flow events (main services, fake-claude)', () => {
  it('spawn → submit → feedback → submit → merge: the expected trail, and Flow shows one merged change', async () => {
    const h = await harness();
    const repo = makeRepo();
    dirs.push(repo);
    await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario commit-work,address-feedback' }, agents: { cleanup: 'right-away' } } });
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Flow work', goal: 'Add committed.txt', mode: 'acceptEdits', strategy });
    const id = a!.id;

    const first = await until(h, id, (s) => s.status === 'ready-for-review' && !!s.review, 'first submit');
    await h.call('review.addComment', { agentId: id, path: 'pending.txt', line: 1, body: 'Say why this is pending' });
    await h.call('review.sendFeedback', { agentId: id, note: 'Then it is good to merge' });
    await until(h, id, (s) => s.status === 'ready-for-review' && (s.review?.submittedAt ?? 0) > first.review!.submittedAt, 'second submit');
    const merged = await h.call('git.mergeLocal', { agentId: id });
    expect(merged.ok).toBe(true);

    await waitFor(async () => kinds(h, id).includes('merged'), 'merged event');
    expect(kinds(h, id)).toEqual(['started', 'submitted', 'feedback_sent', 'submitted', 'merged']);
    const trail = h.services.store.flow.forAgent(id);
    expect(trail.every((e) => e.projectId === p.id && e.agentId === id)).toBe(true);
    // Times only go forward; the merge carries the agent's tokens.
    expect(trail.map((e) => e.at)).toEqual([...trail.map((e) => e.at)].sort((x, y) => x - y));
    expect(trail.at(-1)!.value).toBeGreaterThan(0);

    const stats = await h.call('usage.stats', { range: '7d' });
    expect(stats.flow).toBeDefined();
    const f = stats.flow!;
    expect(f.shipped).toBe(1);
    expect(f.outcome).toEqual({ merged: 1, discarded: 0, open: 0 });
    expect(f.leadMs).toMatchObject({ n: 1, fromApproval: 0 });
    expect(f.workingMs).toMatchObject({ n: 1 });
    // Two waits for the person: first submit → feedback, second submit → merge.
    expect(f.waitingMs).toMatchObject({ n: 2 });
    expect(f.tokensPerMerge).toMatchObject({ n: 1 });
    expect(f.gated).toBe(0);
    expect(f.projects).toEqual([expect.objectContaining({ projectId: p.id, shipped: 1 })]);

    // Archived (merged): the events stay. Delete permanently: they go with the agent.
    expect((await h.call('agents.listArchived', { projectId: p.id })).total).toBe(1);
    expect(kinds(h, id)).toHaveLength(5);
    expect(await h.call('agents.deletePermanently', { agentId: id })).toEqual({ deleted: true });
    expect(h.services.store.flow.forAgent(id)).toEqual([]);
    expect((await h.call('usage.stats', { range: '7d' })).flow).toBeUndefined();

    // Nothing of the flow reaches telemetry (it is off in tests; no event name or value carries it).
    expect(h.events.some((e) => JSON.stringify(e.payload).includes('flow_events'))).toBe(false);
    expect(h.emitErrors).toEqual([]);
  }, 120_000);

  it('with the gate on: a send-back and a pass record gate_verified with one round; yield and rounds match', async () => {
    const h = await harness(true);
    const repo = makeRepo();
    dirs.push(repo);
    mkdirSync(join(repo, '.oide'), { recursive: true });
    const check = {
      id: 'fixed',
      name: 'fixed.txt exists',
      command: `node -e "process.exit(require('fs').existsSync('fixed.txt') ? 0 : 1)"`,
      timeoutSec: 60,
    };
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [check] }, null, 2));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'checks');
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const info = await h.call('checks.forProject', { projectId: p.id });
    await h.call('checks.accept', { projectId: p.id, hash: info.hash });
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Gated work', goal: 'Add feature.txt [fake-scenario:review]', mode: 'acceptEdits', strategy });
    const id = a!.id;

    await until(h, id, (s) => s.verification?.state === 'verified', 'Verified');
    await waitFor(async () => kinds(h, id).includes('gate_verified'), 'gate event');
    expect(kinds(h, id)).toEqual(['started', 'submitted', 'submitted', 'gate_verified']);
    expect(h.services.store.flow.forAgent(id).find((e) => e.kind === 'gate_verified')!.value).toBe(1);

    const f = (await h.call('usage.stats', { range: '7d' })).flow!;
    expect(f.gated).toBe(1);
    expect(f.firstPass).toBe(0);
    expect(f.rounds).toEqual([0, 1, 0, 0]);
    expect(f.outcome).toEqual({ merged: 0, discarded: 0, open: 1 });
    expect(f.weeks.reduce((n, w) => n + w.gated, 0)).toBe(1);
    expect(h.emitErrors).toEqual([]);
  }, 120_000);
});
