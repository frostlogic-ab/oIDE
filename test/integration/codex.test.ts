import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Codex agents through main's real services and IPC router (ADR 0040): the `codex` is the replayer of REAL codex
 * 0.172.0 recordings (tools/codex-fixtures), picked with Settings › Codex › Extra flags (`--enable=replay-fixture:<name>`,
 * a flag oIDE passes on to Codex). oIDE's real MCP server answers the recorded tool calls.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup(fixture: string, opts: { userData?: string; repo?: string } = {}) {
  const h = await startHarness({ confirm: 'accept', codex: true, ...(opts.userData ? { userData: opts.userData } : {}) });
  open.push(h);
  if (!opts.userData) dirs.push(h.userData);
  const repo = opts.repo ?? makeRepo();
  if (!opts.repo) dirs.push(repo);
  await useFixture(h, fixture);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, repo, project };
}

const useFixture = (h: Harness, fixture: string) => h.call('settings.update', { patch: { codex: { extraFlags: `--enable=replay-fixture:${fixture}` } } });

const spec = (projectId: string, over: Record<string, unknown> = {}) => ({
  provider: 'codex' as const,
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

describe('Codex agents (main services, replayed real Codex)', () => {
  it('detects codex, its version, its models and that it is signed in', async () => {
    const { h } = await setup('basic');
    const info = await h.call('providers.detect', { provider: 'codex', refresh: true });
    expect(info).toMatchObject({ provider: 'codex', found: true, version: '0.172.0', inTestedRange: true, signedIn: 'yes' });
    expect(info.models?.map((m) => m.id)).toContain('gpt-6-luna');
  });

  it('runs an agent in its worktree whose oIDE tool calls name it and submit it for review', async () => {
    const { h, project, repo } = await setup('mcp');
    const [a] = await h.call('agents.spawn', spec(project.id));
    expect(a!.provider).toBe('codex');
    const done = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s?.status === 'ready-for-review' && s;
    }, 'ready for review');
    expect(done.title).toBe('Recording test');
    expect(done.review?.summary).toBe('test');
    expect(done.worktreePath?.toLowerCase()).not.toBe(repo.toLowerCase());
    // Its sign-in is learned from the session; Claude Code's state is untouched, and no Claude account counts its tokens.
    expect((await h.call('providers.detect', { provider: 'codex' })).signedIn).toBe('yes');
    expect((await h.call('cli.detect', undefined)).signedIn).toBe('unknown');
    expect((await h.call('accounts.usage', undefined)).every((u) => u.tokensToday === 0)).toBe(true);
    // Its plan reaches Settings › Codex.
    expect(await waitFor(async () => (await h.call('providers.detect', { provider: 'codex' })).planName, 'the plan name')).toBe('free');
  });

  it('shows Codex’s approval request as an oIDE prompt and passes the answer back', async () => {
    const { h, project } = await setup('deny');
    const [a] = await h.call('agents.spawn', spec(project.id, { goal: 'Run git log --oneline -1.' }));
    const asking = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s?.status === 'needs-permission' && s.pendingPermission && s;
    }, 'a permission prompt');
    expect(asking.pendingPermission).toMatchObject({ toolName: 'Bash', summary: 'Run git log --oneline -1', suggestedRule: 'Bash(git log --oneline -1)' });
    await h.call('agents.answerPermission', { agentId: a!.id, answer: { requestId: asking.pendingPermission!.requestId, behavior: 'deny', message: 'no' } });
    const after = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s && s.status !== 'needs-permission' && s.status !== 'running' && s.status !== 'starting' && s;
    }, 'the turn to end');
    expect(after.status).toBe('turn-ended');
  });

  it('Stop ends the turn while a prompt is open, and the prompt goes away', async () => {
    const { h, project } = await setup('cancel');
    const [a] = await h.call('agents.spawn', spec(project.id, { goal: 'Run git status, then write an essay.' }));
    await waitFor(async () => (await agent(h, a!.id))?.status === 'needs-permission', 'a permission prompt');
    await h.call('agents.stop', { agentId: a!.id });
    const stopped = await waitFor(async () => {
      const s = await agent(h, a!.id);
      return s && s.status !== 'needs-permission' && s.status !== 'running' && s;
    }, 'stopped');
    expect(stopped.pendingPermission).toBeUndefined();
  });

  it('resumes the same Codex thread after oIDE restarts (thread/resume) and keeps the conversation', async () => {
    const first = await setup('resume-first');
    const [a] = await first.h.call('agents.spawn', spec(first.project.id, { goal: 'Remember the word "pelican". Reply with just: OK' }));
    const idle = await waitFor(async () => {
      const s = await agent(first.h, a!.id);
      // The recorded turn submits for review before it says "OK".
      return s?.status === 'ready-for-review' && s;
    }, 'the first turn');
    expect(idle.sessionId).toBe('01a233e2-5680-7ed3-a230-148764dc2740');
    open.splice(open.indexOf(first.h), 1);
    await first.h.close();

    const second = await startHarness({ confirm: 'accept', codex: true, userData: first.h.userData });
    open.push(second);
    await useFixture(second, 'resume');
    await second.call('agents.send', { agentId: a!.id, message: { kind: 'text', text: 'Which word did I ask you to remember? Reply with just the word.' } });
    const back = await waitFor(async () => {
      const s = await agent(second, a!.id);
      // The reply asks nothing: the earlier review stands (ADR 0016).
      return s?.status === 'ready-for-review' && s.lastMessage?.includes('pelican') && s;
    }, 'the resumed turn');
    expect(back.sessionId).toBe('01a233e2-5680-7ed3-a230-148764dc2740');
  });

  it('refuses the project folder, and Bypass unless Settings › Codex allows it', async () => {
    const { h, project } = await setup('basic');
    expect(await h.fails('agents.spawn', spec(project.id, { workIn: 'project-folder' }))).toBe('forbidden');
    expect(await h.fails('agents.spawn', spec(project.id, { mode: 'bypassPermissions' }))).toBe('forbidden');
    // Claude Code's and Antigravity's Allow Bypass do not open it for Codex.
    await h.call('settings.update', { patch: { claude: { allowBypass: true }, antigravity: { allowBypass: true } } });
    expect(await h.fails('agents.spawn', spec(project.id, { mode: 'bypassPermissions' }))).toBe('forbidden');
  });

  it('applies Max running to the whole computer: a running Claude Code agent holds a Codex agent in the queue', async () => {
    const { h, project } = await setup('mcp');
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { extraFlags: '--fake-scenario slow' } } });
    const [c] = await h.call('agents.spawn', { projectId: project.id, title: 'claude', goal: 'slow work', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await waitFor(async () => (await agent(h, c!.id))?.status === 'running', 'the Claude Code agent running');
    const [a] = await h.call('agents.spawn', spec(project.id));
    await new Promise((r) => setTimeout(r, 300));
    expect((await agent(h, a!.id))?.status).toBe('queued');
    expect((await agent(h, c!.id))?.status).toBe('running');
    // The Claude Code agent stops: the one slot goes to the Codex agent, which runs to the end.
    await h.call('agents.stop', { agentId: c!.id });
    await waitFor(async () => (await agent(h, a!.id))?.status === 'ready-for-review', 'the Codex agent done once the slot is free');
  });

  it('Max running holds Codex agents too: a second Codex agent waits for the first', async () => {
    const { h, project } = await setup('cancel');
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 } } });
    const [a] = await h.call('agents.spawn', spec(project.id, { goal: 'Run git status.' }));
    await waitFor(async () => (await agent(h, a!.id))?.status === 'needs-permission', 'the first Codex agent holding its slot');
    const [b] = await h.call('agents.spawn', spec(project.id, { goal: 'Second.' }));
    await new Promise((r) => setTimeout(r, 300));
    expect((await agent(h, b!.id))?.status).toBe('queued');
    await h.call('agents.stop', { agentId: a!.id });
    await h.call('agents.stop', { agentId: b!.id });
  });
});
