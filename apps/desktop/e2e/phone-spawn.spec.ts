import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { AGY_REPLAY, CODEX_REPLAY } from './app';
import { gitIn, invoker, type Invoke } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Spawn and Save as schedule on a phone (wiki screen-spawn.md#on-a-phone), by tapping only: every option for each CLI,
 * the draft that survives Minimize and the browser's Back, a schedule made and changed, and agents started, also with the
 * keyboard open, and the new agent's row in view after it. The built web server in a real browser, on the fake Claude CLI and the agy and Codex replayers.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** The phone with the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'spawn';

const SHOP = 'storefront';
const CONTEXT = 'src/checkout/payment-methods/saved-cards/SavedCardsList.tsx';

let root: string;
let ctx: LaunchedWebApp;
let page: Page;
let invoke: Invoke;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-spawn-')));
  const repo = join(root, SHOP);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(repo, CONTEXT, '..'), { recursive: true });
  writeFileSync(join(repo, CONTEXT), 'export {};\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root, OIDE_AGY_PATH: AGY_REPLAY, OIDE_CODEX_PATH: CODEX_REPLAY }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  invoke = invoker(page);
  const opened = invoke('projects.open', {});
  await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name: SHOP }).tap();
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const project = (await opened) as { id: string };
  await invoke('artifacts.create', { title: 'Saved cards at checkout, with every state a card can be in', kind: 'doc', projectId: project.id, location: 'app-data' });
  const updated = invoke('settings.update', {
    patch: {
      claude: { allowBypass: true },
      antigravity: { allowBypass: true },
      codex: { allowBypass: true },
      models: { custom: [{ id: 'local', name: 'Local Qwen 3 Coder', provider: 'local', baseUrl: 'http://127.0.0.1:9', model: 'qwen' }] },
    },
  });
  await page.getByRole('button', { name: 'Use this model' }).tap();
  await updated;
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const spawn = () => page.getByRole('dialog', { name: 'Spawn an agent' });
const goal = () => spawn().getByLabel('Goal');
const spawnAgent = () => spawn().getByRole('button', { name: /^Spawn (agent|\d agents)/ });
const schedule = () => page.getByRole('dialog', { name: 'Save as schedule' });
const agents = async () => (await invoke('agents.list', undefined)) as Array<{ goal?: string; title: string; mode: string }>;

async function openSpawn(): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: /^Spawn agent/ }).first().tap();
  await expect(goal()).toBeVisible();
}

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

/** Taps a choice and waits until it is the one picked. */
async function choose(option: Locator): Promise<void> {
  await option.tap();
  await expect(option).toBeChecked();
}

/** Spawn from top to end, a picture per screenful, at both phone sizes; every control can be reached and hit. */
async function topToEnd(name: string): Promise<void> {
  const body = goal().locator('xpath=ancestor::form/..');
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    const box = (await spawn().boundingBox())!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, size.width, size.height]);
    await expectInReach(spawn());
    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing is wider than the page').toBe(0);
    await expect(spawnAgent()).toBeInViewport({ ratio: 1 });
    await body.evaluate((el) => el.scrollTo(0, 0));
    for (let n = 1; ; n++) {
      await phoneShot(page, AREA, `${name}-${n}`);
      const more = await body.evaluate((el) => {
        const before = el.scrollTop;
        el.scrollBy(0, el.clientHeight - 60);
        return el.scrollTop > before;
      });
      if (!more) break;
    }
    for (const control of await spawn().locator('button:visible, select:visible, textarea:visible, a:visible, input[type="checkbox"]:visible').all()) await expectFingerSize(control);
  }
}

test('the task comes first and Spawn agent stays in view, with no key hints', async () => {
  await openSpawn();
  await goal().fill('Remember the cards people saved at checkout.');
  await goal().press('End');
  await goal().press('Enter');
  await goal().pressSequentially('Keep the last four digits only.');
  await expect(goal()).toHaveValue('Remember the cards people saved at checkout.\nKeep the last four digits only.');
  expect(await agents()).toEqual([]);

  await expectFieldText(spawn());
  await expect(spawn().getByText(/Ctrl|Shift \+ Tab/).locator('visible=true')).toHaveCount(0);
  const [first, save, cancel] = [(await spawnAgent().boundingBox())!, (await spawn().getByRole('button', { name: 'Save as schedule…' }).boundingBox())!, (await spawn().getByRole('button', { name: 'Cancel' }).boundingBox())!];
  expect(first.width).toBe(PHONE.width - 40);
  expect(save.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(cancel.y).toBe(save.y);
  for (const size of [{ width: 360, height: 420 }, KEYBOARD]) {
    await resize(size);
    await goal().tap();
    await expect(goal()).toBeInViewport({ ratio: 0.9 });
    await expect(spawnAgent()).toBeInViewport({ ratio: 1 });
    await phoneShot(page, AREA, 'short-window');
  }
  await resize(PHONE);
});

test('context is added by touch: a file, a link and an artifact', async () => {
  const add = spawn().getByRole('button', { name: '+ Artifact, file or URL' });
  const panel = spawn().getByRole('group', { name: 'Add context' });
  await add.tap();
  await panel.getByRole('option', { name: /Saved cards at checkout/ }).tap();
  await expectInReach(spawn());
  await phoneShot(page, AREA, 'context-artifact');
  await panel.getByRole('button', { name: 'Add 1' }).tap();
  for (const [kind, field, value] of [['File', 'File path in the project', CONTEXT], ['URL', 'URL', 'https://example.com/checkout/guidelines/saved-cards?version=2027']] as const) {
    await add.tap();
    await choose(panel.getByRole('radio', { name: kind }));
    await panel.getByRole('textbox', { name: field }).fill(value);
    await expectInReach(spawn());
    await phoneShot(page, AREA, `context-${kind.toLowerCase()}`);
    await panel.getByRole('button', { name: 'Add', exact: true }).tap();
  }
  const chips = spawn().getByRole('group', { name: 'Context for the agent' });
  await expect(chips.getByRole('button', { name: /^Remove / })).toHaveCount(3);
  await chips.getByRole('button', { name: /^Remove example\.com/ }).tap();
  await expect(chips.getByRole('button', { name: /^Remove / })).toHaveCount(2);
});

test('every option for Claude Code can be seen and changed', async () => {
  for (const mode of ['Manual', 'Edit automatically', 'Plan', 'Auto', 'Bypass permissions']) await choose(spawn().getByRole('radio', { name: new RegExp(`^${mode}`) }));
  const warning = spawn().getByText(/will not ask before running potentially dangerous commands\. It works in its own worktree\. Avoid it on projects with production credentials\./);
  await warning.scrollIntoViewIfNeeded();
  await expect(warning).toBeInViewport({ ratio: 0.99 });
  await spawn().getByLabel('Work in').selectOption('project-folder');
  await expect(spawn().getByText(/It edits your checkout directly, uncommitted work included\./)).toBeVisible();
  await spawn().getByLabel('Work in').selectOption('worktree-from-main');

  for (const preset of ['Cheap', 'Balanced', 'Quality', 'Custom']) await choose(spawn().getByRole('radio', { name: new RegExp(`^${preset}`) }));
  for (const strategy of ['One model', 'Separate subagent model', 'Routed by orchestrator']) await choose(spawn().getByRole('radio', { name: new RegExp(`^${strategy}`) }));
  // Name, models and effort stand under each other, and every model shows without scrolling sideways.
  const lead = spawn().getByRole('group', { name: 'Orchestrator', exact: true });
  const models = lead.getByRole('radiogroup');
  expect(await models.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await choose(models.getByRole('radio', { name: 'Local Qwen 3 Coder' }));
  await choose(models.getByRole('radio', { name: 'Sonnet' }));
  const [picks, effort] = [(await models.boundingBox())!, (await lead.getByRole('combobox').boundingBox())!];
  expect(effort.y).toBeGreaterThanOrEqual(picks.y + picks.height);
  await lead.getByRole('combobox').selectOption({ label: 'Effort: Low' });

  await spawn().getByRole('button', { name: /^Advanced techniques/ }).tap();
  await spawn().locator('#spawn-tech').getByRole('checkbox').first().tap();
  await spawn().getByRole('button', { name: 'More attempts' }).tap();
  await expect(spawnAgent()).toHaveAccessibleName('Spawn 2 agents');
  await topToEnd('claude');
  await spawn().getByRole('button', { name: 'Fewer attempts' }).tap();
});

test('minimizing keeps the text and the choices, and Back never loses them silently', async () => {
  await spawn().getByRole('button', { name: 'Minimize' }).tap();
  await expect(spawn()).toHaveCount(0);
  await openSpawn();
  const kept = async () => {
    await expect(goal()).toHaveValue(/^Remember the cards .*\n?/);
    await expect(spawn().getByRole('radio', { name: /^Bypass permissions/ })).toBeChecked();
    await expect(spawn().getByRole('combobox', { name: 'Orchestrator effort' })).toHaveValue('low');
    await expect(spawn().getByRole('button', { name: `Remove ${CONTEXT}` })).toHaveCount(1);
  };
  await kept();

  const discard = page.getByRole('dialog', { name: 'Discard this agent?' });
  await page.evaluate(() => history.back());
  await expect(discard).toBeVisible();
  await phoneShot(page, AREA, 'discard');
  // Back closes what is on top: the question, not Spawn.
  await page.evaluate(() => history.back());
  await expect(discard).toHaveCount(0);
  await kept();
  await spawn().getByRole('button', { name: 'Close' }).tap();
  await discard.getByRole('button', { name: 'Keep editing' }).tap();
  await kept();
});

test('every option for Antigravity and Codex can be seen and changed', async () => {
  for (const [cli, field] of [['Antigravity', 'Antigravity model'], ['Codex', 'Codex model']] as const) {
    await choose(spawn().getByRole('radio', { name: cli, exact: true }));
    for (const mode of ['Manual', 'Edit automatically', 'Plan', 'Auto', 'Bypass permissions']) await choose(spawn().getByRole('radio', { name: new RegExp(`^${mode}`) }));
    await expect(spawn().getByText(`${cli} will not ask before running potentially dangerous commands.`)).toBeVisible();
    const model = spawn().getByLabel(field);
    const listed = await model.locator('option').evaluateAll((all) => (all as HTMLOptionElement[]).map((o) => o.value));
    expect(listed.length).toBeGreaterThan(1);
    await model.selectOption(listed[1]!);
    await topToEnd(cli.toLowerCase());
  }
  await choose(spawn().getByRole('radio', { name: 'Claude Code', exact: true }));
  await choose(spawn().getByRole('radio', { name: /^Auto/ }));
});

test('a schedule is made and saved, then changed in Settings', async () => {
  await spawn().getByRole('button', { name: 'Save as schedule…' }).tap();
  const rule = (name: string) => schedule().getByRole('radio', { name });
  const save = schedule().getByRole('button', { name: 'Save schedule' });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    for (const name of ['Daily', 'Every N hours', 'On chosen days']) {
      await choose(rule(name));
      await expectInReach(schedule());
      await expectFieldText(schedule());
      await phoneShot(page, AREA, `schedule-${name.toLowerCase().replaceAll(' ', '-')}`);
    }
    const switcher = schedule().getByRole('radiogroup', { name: 'When it runs' });
    expect(await switcher.evaluate((el) => el.scrollWidth - el.clientWidth), 'the three rules fit').toBe(0);
    for (const pill of await switcher.getByRole('radio').all()) expect(await pill.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    for (const control of await schedule().locator('button:visible, input:visible').all()) await expectFingerSize(control);
  }
  await schedule().getByRole('button', { name: 'Friday' }).tap();
  await resize(KEYBOARD);
  await schedule().getByRole('textbox', { name: 'At' }).fill('06:30');
  await expect(save).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'schedule-short-window');
  await resize(PHONE);
  await save.tap();
  // The first schedule asks once, as a native dialog does on the desktop.
  const first = page.getByRole('dialog').filter({ hasText: /schedule/i }).filter({ hasNot: page.getByRole('radio') });
  await expect(first.or(page.getByText(/^Schedule saved/)).first()).toBeVisible();
  if (await first.isVisible()) await first.getByRole('button').last().tap();
  await expect(schedule()).toHaveCount(0);
  await expect(spawn()).toHaveCount(0);
  const saved = async () => ((await invoke('schedules.list', undefined)) as Array<{ rule: unknown; spec: { goal: string; mode: string } }>)[0];
  expect(await saved()).toMatchObject({ rule: { kind: 'weekdays', days: [1, 2, 3, 4], time: '06:30' }, spec: { mode: 'auto' } });

  await goToScreen(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Agents' }).tap();
  await page.getByRole('button', { name: 'Edit', exact: true }).tap();
  const edit = page.getByRole('dialog', { name: 'Edit schedule' });
  await edit.getByLabel('Goal').fill('Look for expired cards');
  await edit.getByLabel('Mode').selectOption('plan');
  await edit.getByRole('radio', { name: 'Every N hours' }).tap();
  await edit.getByLabel('Every', { exact: true }).fill('12');
  await expectInReach(edit);
  await phoneShot(page, AREA, 'schedule-edit');
  await edit.getByRole('button', { name: /^Save/ }).tap();
  await expect(edit).toHaveCount(0);
  expect(await saved()).toMatchObject({ rule: { kind: 'hours', every: 12 }, spec: { goal: 'Look for expired cards', mode: 'plan' } });
});

test('Spawn agent starts the agent by a tap, also with the keyboard open', async () => {
  for (const [n, size] of [SMALL_PHONE, KEYBOARD, PHONE].entries()) {
    await resize(PHONE);
    await goToScreen(page, 'Agents');
    await openSpawn();
    await goal().tap();
    await resize(size);
    await goal().fill(`Try size ${n} [fake-scenario:basic]`);
    await expect(spawnAgent()).toBeInViewport({ ratio: 1 });
    await spawnAgent().tap();
    await expect(spawn()).toHaveCount(0);
    expect((await agents()).filter((a) => a.title.startsWith(`Try size ${n}`))).toHaveLength(1);
  }
  await resize(PHONE);
  expect(ctx.consoleErrors).toEqual([]);
});

test('the new agent is in view after Spawn agent, among 14 others', async () => {
  await invoke('settings.update', { patch: { agents: { maxRunning: 20 } } });
  const projectId = ((await invoke('projects.list', undefined)) as Array<{ id: string }>)[0]!.id;
  const spec = { projectId, mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } };
  while ((await agents()).length < 14) await invoke('agents.spawn', { ...spec, title: `Agent ${(await agents()).length + 1}`, goal: 'Work on it [fake-scenario:slow]' });
  await goToScreen(page, 'Agents');
  const line = page.getByRole('main');
  const row = (title: string) => line.locator('button[data-agent-id]', { hasText: title });
  await expect(row('Agent 14')).toHaveAttribute('data-status', 'running');

  /** Starts it with the Line behind Spawn at its top or its end, where a person left it. */
  const start = async (title: string, from: 'top' | 'end') => {
    await openSpawn();
    await goal().fill(`${title} [fake-scenario:slow]`);
    await line.evaluate((el, end) => el.scrollTo(0, end ? el.scrollHeight : 0), from === 'end');
    await spawnAgent().tap();
    await expect(spawn()).toHaveCount(0);
  };

  // It starts at once: its row leaves Queued for the end of Working, below the window.
  await start('Started from the top', 'top');
  const started = row('Started from the top');
  await expect(started).toHaveAttribute('data-status', 'running');
  await expect(started).toBeInViewport({ ratio: 0.95 });
  await expect(started).toHaveAttribute('data-highlighted', 'true');
  await phoneShot(page, AREA, 'started');

  // It waits in the queue: its row is above the window.
  await invoke('settings.update', { patch: { agents: { maxRunning: 1 } } });
  await start('Waits in the queue', 'end');
  const queued = row('Waits in the queue');
  await expect(queued).toHaveAttribute('data-status', 'queued');
  await expect(queued).toBeInViewport({ ratio: 0.95 });
  await expect(queued).toHaveAttribute('data-highlighted', 'true');
  await phoneShot(page, AREA, 'started-queued');
  expect(ctx.consoleErrors).toEqual([]);
});
