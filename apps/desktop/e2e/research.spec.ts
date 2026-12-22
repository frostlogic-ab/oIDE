import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Research with an agent (ADR 0056, wiki research.md), as a person sees it: real Electron main + renderer, with
 * tools/fake-claude playing the research agent (its `research` and `research-question` scenarios, named on the
 * question's second line so the record's title leaves them out). No network and no Claude login.
 *
 * Artifacts › Research… › a question › Start research opens the record on its research conversation; when the turn
 * ends the doc shows its Summary, the Files panel lists sources.md and the header reads "Research record · v2"; the
 * grid's Research tab lists it with its badge. Every board keeps its version and its cards. A follow-up message adds
 * a line under Next steps (v3). Plan cards… opens the plan dialog with the record as context and the research goal;
 * Start planning opens the board on a planning conversation. With `research-question` the header strip says the agent
 * has a question, Answer goes to it with the panel open or hidden, and answering lets the turn go on.
 *
 * `window.oide.invoke` is used only for the setup (project, boards) and to read state to wait on or compare.
 */

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Meta = { id: string; title: string; kind: string; version: number; research?: { question: string; from?: string } };
type Agent = { id: string; status: string; title: string; artifactId?: string; purpose?: string; boardPlan?: unknown };

const BOARD = 'Roadmap';
const OTHER_BOARD = 'Ideas';
const QUESTION = 'Should we add single sign-on to the desktop app?';
const TITLE = `Research: ${QUESTION}`;
const ASKING_QUESTION = 'Which identity providers do our users already have?';
const ASKING_TITLE = `Research: ${ASKING_QUESTION}`;
const FOLLOW_UP = 'Also compare SCIM provisioning';
const ASKED = 'Which part of the product should the research cover?';

let ctx: LaunchedApp;
let repo: string;
let projectId: string;
const boardIds: string[] = [];

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const invoker =
  (page: Page): Invoke =>
  (command: string, input: unknown) =>
    page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-research-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n\nA desktop app with a sign-in screen.\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));

  const invoke = invoker(ctx.page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  projectId = project.id;
  // Two boards with cards: the research must leave both exactly as they are.
  for (const [title, cards] of [
    [BOARD, ['Add a settings screen', 'Fix the sign-in error message']],
    [OTHER_BOARD, ['Try a dark theme']],
  ] as const) {
    const board = (await invoke('artifacts.create', { title, kind: 'board', projectId, location: 'app-data' })) as { id: string };
    await invoke('artifacts.boardApply', { id: board.id, ops: cards.map((c) => ({ op: 'add_card', title: c, column: 'Proposed' })) });
    boardIds.push(board.id);
  }
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

async function openArtifacts(page: Page) {
  await primaryNav(page)
    .getByRole('link', { name: 'Artifacts' })
    .or(primaryNav(page).getByRole('button', { name: 'Artifacts' }))
    .first()
    .click();
  await expect(page.getByRole('button', { name: 'Research…', exact: true })).toBeVisible();
}

/** Every board's version and its cards (id, title, column, body and properties), to compare before and after. */
async function boardsState(invoke: Invoke) {
  const out: Array<{ id: string; version: number; content: string }> = [];
  for (const id of boardIds) {
    const got = (await invoke('artifacts.get', { id })) as { meta: Meta; content: string };
    out.push({ id, version: got.meta.version, content: got.content });
  }
  return out;
}

const agents = async (invoke: Invoke) => (await invoke('agents.list', undefined)) as Agent[];
const recordAgents = async (invoke: Invoke, recordId: string) => (await agents(invoke)).filter((a) => a.artifactId === recordId);

/** Artifacts › Research… › the question › Start research: the record opens on its Agent panel. */
async function startResearch(page: Page, question: string, title: string): Promise<{ view: Locator; record: Meta }> {
  const invoke = invoker(page);
  await openArtifacts(page);
  await page.getByRole('button', { name: 'Research…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Research with an agent' });
  await expect(dialog).toBeVisible();
  const project = dialog.getByRole('combobox', { name: 'Project' });
  if (await project.isVisible()) await project.selectOption({ label: await projectName(invoke) });
  await dialog.getByLabel('Question').fill(question);
  await dialog.getByRole('button', { name: 'Start research' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const view = page.getByRole('region', { name: `${title} (open)` });
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view.getByRole('complementary', { name: 'Agent' })).toBeVisible();
  const record = ((await invoke('artifacts.list', { projectId })) as Meta[]).find((m) => m.title === title);
  expect(record, 'the record is in the library').toBeTruthy();
  return { view, record: record! };
}

async function projectName(invoke: Invoke): Promise<string> {
  const list = (await invoke('projects.list', undefined)) as Array<{ id: string; name: string }>;
  return list.find((p) => p.id === projectId)!.name;
}

test('research a question: the record, not a card; a follow-up; Plan cards… hands it to the board', async () => {
  test.setTimeout(180_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const before = await boardsState(invoke);

  const { view, record } = await startResearch(page, `${QUESTION}\n[fake-scenario:research]`, TITLE);
  // A doc with the research marker, its question as typed.
  expect(record.kind).toBe('doc');
  expect(record.research?.question).toContain(QUESTION);
  // The Agent panel is on the research conversation.
  const panel = view.getByRole('complementary', { name: 'Agent' });
  const tabs = panel.getByRole('tablist', { name: 'Conversations' });
  await expect(tabs.getByRole('tab', { selected: true })).toHaveCount(1);
  const [agent] = await recordAgents(invoke, record.id);
  expect(agent).toMatchObject({ purpose: 'research' });

  // The turn ends: the Summary, sources.md, "Research record · v2".
  await expect.poll(async () => (await recordAgents(invoke, record.id))[0]?.status, { timeout: 60_000 }).toBe('ready-for-review');
  await expect(panel.getByText(/^Done: the record has the summary/)).toBeVisible({ timeout: 20_000 });
  await expect(view.getByText('Research record · v2', { exact: true })).toBeVisible({ timeout: 20_000 });
  const preview = view.getByRole('region', { name: `Preview of ${TITLE}` });
  await expect(preview.getByRole('heading', { name: 'Summary', level: 2 })).toBeVisible();
  await expect(preview.getByText(/The short answer: it can be done/)).toBeVisible();
  const files = view.getByRole('navigation', { name: 'Files' });
  await expect(files.getByRole('button', { name: /^doc\.md/ })).toBeVisible();
  await expect(files.getByRole('button', { name: 'sources.md', exact: true })).toBeVisible();
  // Still a doc with the research marker after the agent's write.
  const written = (await invoke('artifacts.get', { id: record.id })) as { meta: Meta };
  expect(written.meta).toMatchObject({ kind: 'doc', version: 2, research: { question: expect.stringContaining(QUESTION) } });

  // No board changed: the same version and the same cards.
  expect(await boardsState(invoke)).toEqual(before);

  // The grid's Research tab lists it, with its badge, and no board.
  await view.getByRole('button', { name: 'Artifacts', exact: true }).first().click();
  await page.getByRole('tablist', { name: 'Type' }).getByRole('tab', { name: /^Research \d+$/ }).click();
  const grid = page.getByRole('tabpanel', { name: 'Artifacts' });
  const card = grid.getByRole('button', { name: new RegExp(escapeRe(TITLE)) }).first();
  await expect(card).toBeVisible();
  await expect(card.getByText('Research', { exact: true })).toBeVisible();
  await expect(grid.getByRole('button', { name: new RegExp(BOARD) })).toHaveCount(0);

  // Back to the record: a follow-up adds a line under Next steps (v3).
  await card.dblclick();
  await expect(view).toBeVisible();
  const followPanel = view.getByRole('complementary', { name: 'Agent' });
  await followPanel.getByLabel('Message this agent', { exact: true }).fill(FOLLOW_UP);
  await followPanel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(view.getByText('Research record · v3', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(preview.getByText(`Follow-up: ${FOLLOW_UP}`)).toBeVisible({ timeout: 20_000 });
  const doc = (await invoke('artifacts.readFile', { id: record.id, path: 'doc.md' })) as { data: string };
  expect(doc.data).toContain(`## Next steps\n\n- Plan cards for the first step on a board.\n- Follow-up: ${FOLLOW_UP}\n`);
  await expect.poll(async () => (await recordAgents(invoke, record.id))[0]?.status, { timeout: 30_000 }).toBe('ready-for-review');
  expect(await boardsState(invoke)).toEqual(before);

  // Plan cards…: the plan dialog with the record as its context chip and the research goal.
  await view.getByRole('button', { name: 'Plan cards…' }).click();
  const plan = page.getByRole('dialog', { name: 'Plan with an agent' });
  await expect(plan).toBeVisible();
  const chips = plan.getByRole('group', { name: 'Context for the agent' });
  await expect(chips.getByRole('button', { name: `Remove ${TITLE}` })).toBeVisible();
  await expect(plan.getByLabel('Goal')).toHaveValue(new RegExp(`^Plan the work that the research "${escapeRe(TITLE)}" recommends\\.`));
  // Two boards: the person picks the one to plan on.
  await plan.getByLabel('Board').selectOption({ label: BOARD });
  await plan.getByRole('button', { name: 'Start planning' }).click();
  await expect(plan).toBeHidden({ timeout: 20_000 });
  // The board opens on its planning conversation, whose context is the record.
  const boardView = page.getByRole('region', { name: `${BOARD} (open)` });
  await expect(boardView).toBeVisible({ timeout: 20_000 });
  const planTab = boardView.getByRole('complementary', { name: 'Agent' }).getByRole('tablist', { name: 'Conversations' }).getByRole('tab', { name: /^Plan: Plan the work that the research/ });
  await expect(planTab).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
  const planners = (await agents(invoke)).filter((a) => a.boardPlan && a.artifactId === boardIds[0]);
  expect(planners).toHaveLength(1);
});

test('research-question: the strip says it has a question, Answer goes to it, answering lets the turn go on', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const before = await boardsState(invoke);

  const { view, record } = await startResearch(page, `${ASKING_QUESTION}\n[fake-scenario:research-question]`, ASKING_TITLE);
  await expect.poll(async () => (await recordAgents(invoke, record.id))[0]?.status, { timeout: 60_000 }).toBe('needs-permission');
  const strip = view.getByRole('group', { name: 'Research' }).getByRole('status').filter({ hasText: 'The research agent has a question for you' });
  await expect(strip).toBeVisible({ timeout: 20_000 });

  // The panel already open on the conversation, Answer puts the focus in the question form and picks nothing.
  const form = view.getByRole('form', { name: 'Question from the agent' });
  await expect(form).toBeVisible();
  const first = form.getByRole('radio').first();
  await expect(first).not.toBeFocused();
  await view.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(first).toBeFocused();
  await expect(form.getByRole('radio', { checked: true })).toHaveCount(0);

  // The panel hidden, Answer opens it on the question.
  await view.getByRole('button', { name: 'Hide the agent panel' }).click();
  await expect(view.getByRole('complementary', { name: 'Agent' })).toBeHidden();
  await view.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(form).toBeVisible();
  await expect(first).toBeFocused();
  await expect(form).toContainText(ASKED);
  await form.getByRole('radio', { name: /^The desktop app/ }).check();
  await form.getByRole('button', { name: 'Send answer' }).click();

  // The turn goes on: the record is written with the answer.
  await expect.poll(async () => (await recordAgents(invoke, record.id))[0]?.status, { timeout: 60_000 }).toBe('ready-for-review');
  await expect(view.getByText('Research record · v2', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(view.getByText(/it can be done within The desktop app/)).toBeVisible();
  await expect(strip).toBeHidden();
  expect(await boardsState(invoke)).toEqual(before);
});
