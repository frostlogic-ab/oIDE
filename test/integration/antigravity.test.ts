import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Antigravity agents through main's real services and IPC router (ADR 0030): the `agy` is the
 * replayer of REAL agy 1.5.20 recordings (tools/agy-fixtures), picked with Settings › Antigravity ›
 * Extra flags (`--replay-fixture=<name>`). oIDE's real MCP server answers the recorded tool calls.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup(fixture: string, patch: Record<string, unknown> = {}) {
  const h = await startHarness({ confirm: 'accept', agy: true });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  await h.call('settings.update', { patch: { antigravity: { extraFlags: `--replay-fixture=${fixture}`, ...patch } } });
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, repo, project };
}

const spec = (projectId: string, over: Record<string, unknown> = {}) => ({
  provider: 'antigravity' as const,
  projectId,
  title: 'Recording',
  autoTitle: true,
  goal: 'Call the oide MCP tool set_title, then submit_for_review.',
  mode: 'default' as const,
  strategy: { kind: 'single' as const, lead: { model: 'default' } },
  ...over,
});

async function agent(h: Harness, id: string): Promise<AgentSummary | undefined> {
  return (await h.call('agents.list', undefined)).find((a) => a.id === id);
}

describe('Antigravity agents (main services, replayed real agy)', () => {
  it('detects agy, its version and its models', async () => {
    const { h } = await setup('basic');
    const info = await h.call('providers.detect', { provider: 'antigravity', refresh: true });
    expect(info).toMatchObject({ provider: 'antigravity', found: true, version: '1.5.20', inTestedRange: true });
    expect(info.models?.map((m) => m.id)).toContain('gemini-3.8-flash-low');
    // Claude Code is answered from its own detection.
    expect((await h.call('providers.detect', { provider: 'claude' })).provider).toBeUndefined();
  });

  it('runs an agent whose oIDE tool calls name it and submit it for review', async () => {
    const { h, project } = await setup('mcp');
    const [a] = await h.call('agents.spawn', spec(project.id));
    expect(a!.provider).toBe('antigravity');
    const done = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s?.status === 'ready-for-review' && s;
    }, 'ready for review');
    expect(done.title).toBe('Recording test');
    expect(done.review?.summary).toBe('test');
    expect(done.sessionId).toBe('9069c132-f60a-482c-8999-6604ae3d698c');
    // Its sign-in is learned from the session; Claude Code's state is untouched.
    expect((await h.call('providers.detect', { provider: 'antigravity' })).signedIn).toBe('yes');
    expect((await h.call('cli.detect', undefined)).signedIn).toBe('unknown');
    // Antigravity tokens are not counted on a Claude Code account.
    const usage = await h.call('accounts.usage', undefined);
    expect(usage.every((u) => u.tokensToday === 0)).toBe(true);
  });

  it('a used-up quota rate-limits the agent and reaches Antigravity’s status, not Claude Code’s', async () => {
    const { h, project } = await setup('quota');
    const before = Date.now();
    const [a] = await h.call('agents.spawn', spec(project.id, { goal: '/credits' }));
    const limited = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s?.status === 'rate-limited' && s;
    }, 'rate-limited');
    // real-quota.jsonl: "Resets in 165h17m45s".
    const ms = ((165 * 60 + 17) * 60 + 45) * 1000;
    expect(limited.rateLimitResetAt).toBeGreaterThanOrEqual(before + ms);
    const info = await waitFor(async () => {
      const i = await h.call('providers.detect', { provider: 'antigravity' });
      return i.rateLimitedUntil !== undefined && i;
    }, 'the quota on agy’s status');
    expect(info).toMatchObject({ planName: 'Antigravity Starter Quota', rateLimitedUntil: limited.rateLimitResetAt, signedIn: 'yes' });
    // Claude Code's rate-limit notice and accounts stay clear.
    expect((await h.call('usage.summary', undefined)).rateLimitResetAt).toBeUndefined();
    expect((await h.call('accounts.usage', undefined)).every((u) => u.rateLimitedUntil === undefined)).toBe(true);
  });

  it('shows agy’s permission request as an oIDE prompt and passes the answer back', async () => {
    const { h, project } = await setup('deny');
    const [a] = await h.call('agents.spawn', spec(project.id, { goal: 'Run git log --oneline -1.' }));
    const asking = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s?.status === 'needs-permission' && s.pendingPermission && s;
    }, 'a permission prompt');
    expect(asking.pendingPermission).toMatchObject({ toolName: 'run_command', summary: 'Run git log --oneline -1', suggestedRule: 'run_command(git log --oneline -1)' });
    await h.call('agents.answerPermission', { agentId: a!.id, answer: { requestId: asking.pendingPermission!.requestId, behavior: 'deny', message: 'no' } });
    const after = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s && s.status !== 'needs-permission' && s.status !== 'running' && s.status !== 'starting' && s;
    }, 'the turn to end');
    expect(after.status).toBe('has-question');
  });

  it('refuses the project folder, and Bypass unless Settings › Antigravity allows it', async () => {
    const { h, project } = await setup('basic');
    expect(await h.fails('agents.spawn', spec(project.id, { workIn: 'project-folder' }))).toBe('forbidden');
    expect(await h.fails('agents.spawn', spec(project.id, { mode: 'bypassPermissions' }))).toBe('forbidden');
    // Claude Code's Allow Bypass does not open it for Antigravity.
    await h.call('settings.update', { patch: { claude: { allowBypass: true } } });
    expect(await h.fails('agents.spawn', spec(project.id, { mode: 'bypassPermissions' }))).toBe('forbidden');
  });

  it('applies Max running to the whole computer: a running Claude Code agent holds an Antigravity agent in the queue', async () => {
    const { h, project } = await setup('mcp');
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { extraFlags: '--fake-scenario slow' } } });
    const [c] = await h.call('agents.spawn', { projectId: project.id, title: 'claude', goal: 'slow work', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await waitFor(async () => (await agent(h, c!.id))?.status === 'running', 'the Claude Code agent running');
    const [a] = await h.call('agents.spawn', spec(project.id));
    await new Promise((r) => setTimeout(r, 300));
    expect((await agent(h, a!.id))?.status).toBe('queued');
    expect((await agent(h, c!.id))?.status).toBe('running');
    // The Claude Code agent stops: the one slot goes to the Antigravity agent, which runs to the end.
    await h.call('agents.stop', { agentId: c!.id });
    await waitFor(async () => (await agent(h, a!.id))?.status === 'ready-for-review', 'the Antigravity agent done once the slot is free');
  });
});
