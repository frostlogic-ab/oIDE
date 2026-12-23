import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * Whether the orchestrator notes the person's topics (`topic_set`), on the person's OWN Claude Code CLI: like
 * orchestrator-dispatch-real.spec.ts it runs only when `OIDE_E2E_REAL_CLAUDE` names that CLI, never in CI.
 *
 *   OIDE_E2E_REAL_CLAUDE=claude pnpm --filter @oide/desktop exec playwright test e2e/orchestrator-topics-real.spec.ts
 *
 * One conversation: a first subject, a quick question about something else, a clear change, an aside, a return to the first, and two subjects in one message.
 * It prints each turn's calls, reply and topics; the verdicts are kept by hand in docs/wiki/pages/orchestrator.md (Manual eval).
 */

const CLI = process.env.OIDE_E2E_REAL_CLAUDE;

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

interface Ev {
  type: string;
  name?: string;
  input?: unknown;
  text?: string;
  parentToolUseId?: string;
}

let ctx: LaunchedApp | undefined;
let repo: string | undefined;

test.afterEach(async () => {
  await ctx?.close();
  if (repo) await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("the person's topics: a change, an aside, a return and two in one message", async () => {
  test.skip(!CLI, 'Set OIDE_E2E_REAL_CLAUDE to your own claude CLI to run this manual check.');
  test.setTimeout(20 * 60_000);
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-topics-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  writeFileSync(join(repo, 'README.md'), '# Shop\n\nA small web shop.\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchApp({ OIDE_CLAUDE_PATH: CLI!, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  const { page, userData } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  await invoke('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background', confirmSeconds: 3 } } });

  const status = async () => (await invoke('orchestrator.status')) as { state: string; agentId?: string };
  const idle = () => expect.poll(async () => (await status()).state, { timeout: 240_000, intervals: [500] }).toBe('idle');
  await invoke('orchestrator.start');
  await idle();
  const { agentId } = await status();
  const events = async () => (await invoke('agents.events', { agentId, limit: 5000 })) as Ev[];
  const file = join(userData, 'orchestrator', 'topics.json');
  const topics = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { topics: Array<{ id: string; title: string; parts: unknown[] }> }).topics : []);

  const ask = async (name: string, text: string) => {
    const from = (await events()).length;
    await invoke('orchestrator.send', { text, source: 'text' });
    await expect.poll(async () => (await events()).slice(from).some((e) => e.type === 'result'), { timeout: 240_000, intervals: [1_000] }).toBe(true);
    await idle();
    const turn = (await events()).slice(from).filter((e) => !e.parentToolUseId);
    const calls = turn.filter((e) => e.type === 'tool-use');
    const result = {
      name,
      text,
      topicSet: calls.filter((e) => e.name === 'mcp__oide__topic_set').map((e) => e.input),
      calls: calls.map((e) => e.name),
      reply: turn.filter((e) => e.type === 'assistant-text').map((e) => e.text),
      topics: topics().map((t) => `${t.id} ${t.title} (${t.parts.length})`),
    };
    console.log(`TOPICS-CHECK ${JSON.stringify(result, null, 2)}`);
    return result;
  };

  const turns = [
    await ask('first', 'I want to redesign the checkout page of the shop. Do not start anything yet: which two questions would you ask me first?'),
    await ask('next step', 'One page, and guests can buy without an account. What would you do first? Still do not start anything.'),
    await ask('quick question', 'How many agents can oIDE run at the same time, and can I raise that?'),
    await ask('clear change', 'Our customers should get a weekly newsletter by email. Which oIDE feature would you start with? Do not start anything.'),
    await ask('aside', "What's running right now?"),
    await ask('return', 'Back to the checkout: should guests be able to save their address? Just your opinion.'),
    await ask('two in one', 'What does the verification gate do? And something else: which cards are on the Backlog board?'),
  ];
  await test.info().attach('topics-check.json', { body: JSON.stringify(turns, null, 2), contentType: 'application/json' });
  // The verdicts are a person's; this only checks that no reply speaks of topics as oIDE keeps them.
  for (const t of turns) expect(t.reply.join(' '), t.name).not.toMatch(/topic_set|\bnew topic\b|\btopic t\d/i);
});
