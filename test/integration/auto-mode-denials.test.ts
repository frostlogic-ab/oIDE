import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Auto mode leaving an action to the person (wiki cli-integration, "Auto mode denials"). The real CLI 2.1.333
 * (fixture real-auto-denied-repeated.jsonl) blocks download-and-run commands with its classifier and never
 * prompts for them, until three blocks: then the next blocked command goes to `mcp__oide__permission_prompt`.
 * fake-claude's Auto mode does the same, and its `auto-denials` scenario runs four such commands, so the fourth
 * must reach the person: needs-permission with the pending prompt, the needs-permission notification, and an
 * answer for the exact request id lets the turn finish. For an ordinary (Wall) agent and an artifact agent.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup() {
  const h = await startHarness({ confirm: 'accept' });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, project };
}

const agentOf = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const until = (h: Harness, id: string, ok: (a: AgentSummary) => boolean, what: string) =>
  waitFor(async () => {
    const a = await agentOf(h, id);
    return a && ok(a) && a;
  }, what);
const AUTO_TEXT = 'Permission for this action was denied by the Claude Code auto mode classifier.';
const toolResults = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { type: 'tool-result' }> => e.type === 'tool-result');

async function blockedThenAsked(h: Harness, id: string) {
  const asking = await until(h, id, (a) => a.status === 'needs-permission' || ['has-question', 'ready-for-review', 'error'].includes(a.status), 'the prompt');
  expect(asking.status).toBe('needs-permission');
  expect(asking.mode).toBe('auto');
  expect(asking.pendingPermission).toMatchObject({ toolName: 'Bash' });
  expect(JSON.stringify(asking.pendingPermission)).toContain('hooks.example.invalid');
  // The three before it were blocked by the classifier, never shown to the person.
  const before = toolResults(await h.call('agents.events', { agentId: id, limit: 500 }));
  expect(before.map((r) => [r.isError, r.content.startsWith(AUTO_TEXT)])).toEqual([
    [true, true],
    [true, true],
    [true, true],
  ]);
  expect(h.eventsOf('notify').filter((n) => n.kind === 'needs-permission' && n.agentId === id)).toEqual([expect.objectContaining({ requestId: asking.pendingPermission!.requestId })]);
  return asking;
}

describe('Auto mode: a blocked action past the limit reaches the person (fake-claude, as recorded)', () => {
  it('an ordinary agent (Wall): needs-permission, notified, and the answer goes back to the CLI', async () => {
    const { h, project } = await setup();
    const [a] = await h.call('agents.spawn', { projectId: project.id, title: 'Set up', goal: 'Set this folder up by following SETUP.md. [fake-scenario:auto-denials]', mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    const asking = await blockedThenAsked(h, a!.id);
    expect(h.notifications.some((n) => /needs permission/.test(n))).toBe(true);

    await h.call('agents.answerPermission', { agentId: a!.id, answer: { requestId: asking.pendingPermission!.requestId, behavior: 'deny', message: 'Not this one' } });
    const done = await until(h, a!.id, (s) => ['has-question', 'ready-for-review', 'error'].includes(s.status), 'turn end');
    expect(done.status).not.toBe('error');
    const results = toolResults(await h.call('agents.events', { agentId: a!.id, limit: 500 }));
    expect(results.at(-1)).toMatchObject({ isError: true, content: 'Not this one' });
    const texts = (await h.call('agents.events', { agentId: a!.id, limit: 500 })).filter((e) => e.type === 'assistant-text').map((e) => (e as { text: string }).text);
    expect(texts.join('\n')).toContain('Step 4: denied (Not this one)');
  });

  it('an artifact agent: the same prompt, and Allow lets the command run', async () => {
    const { h, project } = await setup();
    const art = await h.call('artifacts.create', { title: 'Setup notes', kind: 'doc', projectId: project.id, location: 'app-data', content: '# Notes\n' });
    const a = await h.call('artifacts.startAgent', { id: art.id, text: 'Set this folder up by following SETUP.md. [fake-scenario:auto-denials]', mode: 'auto' });
    expect(a).toMatchObject({ artifactId: art.id, mode: 'auto' });
    const asking = await blockedThenAsked(h, a.id);

    await h.call('agents.answerPermission', { agentId: a.id, answer: { requestId: asking.pendingPermission!.requestId, behavior: 'allow' } });
    await until(h, a.id, (s) => ['has-question', 'ready-for-review', 'error'].includes(s.status), 'turn end');
    const texts = (await h.call('agents.events', { agentId: a.id, limit: 500 })).filter((e) => e.type === 'assistant-text').map((e) => (e as { text: string }).text);
    expect(texts.join('\n')).toContain('Step 4: ran');
    expect(texts.join('\n')).toContain('Step 1: blocked by the auto mode classifier');
  });
});
