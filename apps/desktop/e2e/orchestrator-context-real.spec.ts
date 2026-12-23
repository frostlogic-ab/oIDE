import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * What a fresh orchestrator starts with, on the person's OWN Claude Code CLI: like orchestrator-dispatch-real.spec.ts
 * it runs only when `OIDE_E2E_REAL_CLAUDE` names that CLI, never in CI.
 *
 *   OIDE_E2E_REAL_CLAUDE=claude pnpm --filter @oide/desktop exec playwright test e2e/orchestrator-context-real.spec.ts
 *
 * It sends the CLI's own `/context` right after the hello turn and prints its categories (names and token counts
 * only), then checks that what the short `--tools` list must keep still works: oIDE's tools through tool search, a
 * permission prompt, and the oide-lookup subagent with Read, Grep and Glob. The table is kept by hand in
 * docs/wiki/pages/orchestrator.md (What it starts with).
 */

const CLI = process.env.OIDE_E2E_REAL_CLAUDE;

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

interface Ev {
  type: string;
  name?: string;
  text?: string;
  content?: unknown;
  isError?: boolean;
  parentToolUseId?: string;
  permissionMode?: string;
  request?: { toolName: string };
  used?: number;
  window?: number;
  model?: string;
  tools?: string[];
  usage?: Record<string, number>;
  categories?: Array<{ name: string; tokens: number; kind?: string }>;
}
interface Summary {
  id: string;
  kind?: string;
  pendingPermission?: { requestId: string; toolName: string };
}

let ctx: LaunchedApp | undefined;
let repo: string | undefined;

test.afterEach(async () => {
  await ctx?.close();
  if (repo) await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('a fresh orchestrator: its /context, and what its tool list must keep', async () => {
  test.skip(!CLI, 'Set OIDE_E2E_REAL_CLAUDE to your own claude CLI to run this manual check.');
  test.setTimeout(10 * 60_000);
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-context-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  writeFileSync(join(repo, 'README.md'), '# Notes app\n\nThe secret word of this file is marzipan.\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchApp({ OIDE_CLAUDE_PATH: CLI!, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const board = (await invoke('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background', confirmSeconds: 3 } } });

  const prompts: string[] = [];
  let watching = true;
  const watch = (async () => {
    while (watching) {
      for (const a of (await invoke('agents.list').catch(() => [])) as Summary[]) {
        if (!a.pendingPermission) continue;
        prompts.push(a.pendingPermission.toolName);
        await invoke('agents.answerPermission', { agentId: a.id, answer: { requestId: a.pendingPermission.requestId, behavior: 'allow', always: false } }).catch(() => undefined);
      }
      await page.waitForTimeout(300);
    }
  })();

  const status = async () => (await invoke('orchestrator.status')) as { state: string; agentId?: string };
  const idle = () => expect.poll(async () => (await status()).state, { timeout: 180_000, intervals: [500] }).toBe('idle');
  await invoke('orchestrator.start');
  await idle();
  const { agentId } = await status();
  const events = async () => (await invoke('agents.events', { agentId, limit: 5000 })) as Ev[];

  await invoke('orchestrator.send', { text: '/context', source: 'text' });
  await expect.poll(async () => (await events()).some((e) => e.type === 'context-usage' && e.categories), { timeout: 60_000 }).toBe(true);
  await idle();
  const start = await events();
  const usage = start.find((e) => e.type === 'context-usage' && e.categories)!;
  const init = start.find((e) => e.type === 'init');
  const report = {
    cli: execFileSync(CLI!, ['--version'], { encoding: 'utf8' }).trim(),
    model: usage.model,
    used: usage.used,
    categories: usage.categories,
    firstCall: start.find((e) => e.type === 'usage')?.usage,
    builtInTools: init?.tools?.filter((t) => !t.startsWith('mcp__')),
    oideTools: init?.tools?.filter((t) => t.startsWith('mcp__oide__')).length,
  };
  console.log(`CONTEXT-CHECK ${JSON.stringify(report, null, 2)}`);

  // Each turn's events, main thread and subagents.
  const ask = async (text: string, done: (evs: Ev[]) => boolean) => {
    const from = (await events()).length;
    await invoke('orchestrator.send', { text, source: 'text' });
    await expect.poll(async () => done((await events()).slice(from)), { timeout: 180_000, intervals: [1_000] }).toBe(true);
    await idle();
    return (await events()).slice(from);
  };
  // Manual mode, so a tool that is not pre-allowed asks (in Auto the CLI's classifier would answer).
  await invoke('agents.setMode', { agentId, mode: 'default' });
  const used = (evs: Ev[], sub: boolean) => [...new Set(evs.filter((e) => e.type === 'tool-use' && !!e.parentToolUseId === sub).map((e) => e.name ?? ''))];
  const board1 = await ask(`Call the oIDE tool board_update yourself on the board with id ${board.id} and add one card titled "Ping". This is a test of your own tools: do not hand it to another agent.`, (evs) => evs.some((e) => e.type === 'result'));
  const lookup = await ask(
    `Use the oide-lookup subagent in the background: have it use Glob to list the files in ${repo}, then Grep there for the word "secret", then Read README.md, and report the secret word. Tell me the word when it reports.`,
    (evs) => evs.some((e) => e.type === 'assistant-text' && !e.parentToolUseId && /marzipan/i.test(e.text ?? '')),
  );
  watching = false;
  await watch;
  const asked = (await events()).filter((e) => e.type === 'permission-request').map((e) => e.request?.toolName);
  const checks = { mode: init?.permissionMode, asked, boardTurn: used(board1, false), prompts, lookupLead: used(lookup, false), lookupSubagent: used(lookup, true) };
  console.log(`TOOLS-CHECK ${JSON.stringify(checks, null, 2)}`);
  await test.info().attach('context-check.json', { body: JSON.stringify({ report, checks }, null, 2), contentType: 'application/json' });

  expect(((await invoke('artifacts.get', { id: board.id })) as { content: string }).content).toContain('Ping');
  expect(prompts).toContain('mcp__oide__board_update');
  expect(checks.lookupSubagent).toEqual(expect.arrayContaining(['Read']));
});
