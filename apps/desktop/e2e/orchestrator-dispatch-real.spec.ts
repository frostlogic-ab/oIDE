import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * The manual check of "A dispatcher, not a worker" (wiki orchestrator.md), on the person's OWN Claude Code CLI: it
 * runs only when `OIDE_E2E_REAL_CLAUDE` names that CLI, never in CI (it signs in as the person and costs plan usage).
 *
 *   OIDE_E2E_REAL_CLAUDE=claude pnpm --filter @oide/desktop exec playwright test e2e/orchestrator-dispatch-real.spec.ts
 *
 * The person asks three things in a row in the orchestrator's panel: write a feature card, research a question, ask a
 * status. Each must be handed off in one short turn, and the card must come from the board's own agent (its
 * board_update), never from the orchestrator. Prompts any agent raises are allowed and listed. The findings (each
 * turn's length and tool calls, who wrote the card) are printed and recorded by hand in orchestrator.md.
 */

const CLI = process.env.OIDE_E2E_REAL_CLAUDE;
const BOARD = 'Backlog';

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

interface Ev {
  type: string;
  ts: number;
  seq: number;
  name?: string;
  text?: string;
  input?: { command?: string };
  parentToolUseId?: string;
  origin?: string;
  notice?: string;
}
interface Summary {
  id: string;
  title: string;
  kind?: string;
  purpose?: string;
  artifactId?: string;
  status: string;
  pendingPermission?: { requestId: string; toolName: string; summary: string };
}

let ctx: LaunchedApp | undefined;
let repo: string | undefined;

test.afterEach(async () => {
  await ctx?.close();
  if (repo) await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('three requests in a row: each handed off in one short turn; the card comes from the board agent', async () => {
  test.skip(!CLI, 'Set OIDE_E2E_REAL_CLAUDE to your own claude CLI to run this manual check.');
  test.setTimeout(15 * 60_000);
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-dispatch-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  writeFileSync(join(repo, 'README.md'), '# Notes app\n\nA small notes app: write notes, tag them, search them. No offline mode yet.\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchApp({ OIDE_CLAUDE_PATH: CLI!, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background', confirmSeconds: 3 } } });

  // Every prompt any agent raises is allowed (the person says yes), and listed.
  const prompts: string[] = [];
  let watching = true;
  const watch = (async () => {
    while (watching) {
      const list = (await invoke('agents.list').catch(() => [])) as Summary[];
      for (const a of list) {
        const p = a.pendingPermission;
        if (!p) continue;
        prompts.push(`${a.kind === 'orchestrator' ? 'orchestrator' : a.title}: ${p.toolName}`);
        await invoke('agents.answerPermission', { agentId: a.id, answer: { requestId: p.requestId, behavior: 'allow', always: false } }).catch(() => undefined);
      }
      await page.waitForTimeout(500);
    }
  })();

  const panel = page.getByRole('dialog', { name: 'Orchestrator' });
  await page.getByRole('button', { name: /^Orchestrator, / }).click();
  await expect(panel).toBeVisible();
  const box = panel.getByRole('textbox', { name: 'Message the orchestrator' });

  const state = async () => ((await invoke('orchestrator.status')) as { state: string; agentId?: string });
  const idle = async (timeout = 180_000) => {
    await expect.poll(async () => (await state()).state, { timeout, intervals: [500] }).toBe('idle');
  };
  const say = async (text: string) => {
    await box.fill(text);
    await box.press('Enter');
    await expect(box).toHaveValue('');
  };

  const requests = [
    `Write a feature card on the "${BOARD}" board: offline mode for the notes app (notes can be read and edited without a connection, and sync when it is back).`,
    'Also research how other note apps handle offline sync conflicts.',
    `What's the status of the ${BOARD} board?`,
  ];
  const sentAt: number[] = [];
  for (const r of requests) {
    sentAt.push(Date.now());
    await say(r);
    await page.waitForTimeout(1_000);
    await idle();
  }
  await page.screenshot({ path: join(test.info().outputDir, 'orchestrator-panel.png') });

  const { agentId } = await state();
  const orchEvents = (await invoke('agents.events', { agentId, limit: 5000 })) as Ev[];
  // Each request's turn: from the person's words to the next result, with the tools of the main thread.
  const turns: Array<{ request: string; seconds: number; tools: string[]; reply: string }> = [];
  for (const r of requests) {
    const start = orchEvents.findIndex((e) => e.type === 'user-text' && !e.origin && e.text?.includes(r.slice(0, 40)));
    if (start < 0) {
      turns.push({ request: r, seconds: -1, tools: [], reply: '(not found)' });
      continue;
    }
    const end = orchEvents.findIndex((e, i) => i > start && e.type === 'result' && !e.parentToolUseId);
    const slice = orchEvents.slice(start, end < 0 ? undefined : end + 1);
    const tools = slice.filter((e) => e.type === 'tool-use' && !e.parentToolUseId).map((e) => (e.name ?? '').replace(/^mcp__oide__/, '') + (e.input?.command ? ` ${e.input.command}` : ''));
    const reply = slice.filter((e) => e.type === 'assistant-text' && !e.parentToolUseId).map((e) => e.text ?? '').join(' ').trim();
    turns.push({ request: r, seconds: Math.round(((slice.at(-1)?.ts ?? 0) - orchEvents[start]!.ts) / 100) / 10, tools, reply });
  }

  // The card: written on the board by its own agent, never by the orchestrator.
  const agents = (await invoke('agents.list')) as Summary[];
  const boardAgent = agents.find((a) => a.artifactId === board.id && a.kind !== 'orchestrator');
  let cardBy = 'nobody yet';
  if (boardAgent) {
    await expect
      .poll(async () => ((await invoke('artifacts.get', { id: board.id })) as { content: string }).content.includes('ffline'), { timeout: 300_000, intervals: [2_000] })
      .toBe(true);
    const boardEvents = (await invoke('agents.events', { agentId: boardAgent.id, limit: 5000 })) as Ev[];
    if (boardEvents.some((e) => e.type === 'tool-use' && /board_update$/.test(e.name ?? ''))) cardBy = 'the board agent (board_update)';
  }
  const orchWroteBoard = orchEvents.some((e) => e.type === 'tool-use' && (/board_update$/.test(e.name ?? '') || e.input?.command === 'artifacts.boardApply'));
  const research = agents.find((a) => a.purpose === 'research');
  watching = false;
  await watch;

  const report = { cli: execFileSync(CLI!, ['--version'], { encoding: 'utf8' }).trim(), turns, cardBy, orchestratorWroteBoard: orchWroteBoard, boardAgent: boardAgent?.title, researchAgent: research?.title, prompts };
  console.log(`DISPATCH-CHECK ${JSON.stringify(report, null, 2)}`);
  await test.info().attach('dispatch-check.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });

  expect(orchWroteBoard).toBe(false);
  expect(cardBy).toBe('the board agent (board_update)');
  expect(research).toBeTruthy();
  expect(turns.every((t) => t.seconds >= 0)).toBe(true);
});
