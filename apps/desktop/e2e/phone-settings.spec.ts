import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot, touch } from './phone';
import { DIRTY_LEFTOVER, LEFTOVER, LONG_CHECK, PROJECT, launchFilledSettings, makeSettingsProject, type FilledSettings } from './settings-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Settings on a phone (wiki screen-settings.md › On a phone): the list of sections, then one section at full width with a
 * Back button; search, a link to one setting, the help texts and a saved change, by touch. Then what is inside: every
 * section, tab and project panel with its forms open and long names in them, and those forms edited and saved. And at 1280px
 * the two columns and the forms it always had. The built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const AREA = 'settings';

/** Every section of the list, and the heading its page has. */
const SECTIONS = [
  'Setup', 'Claude Code', 'Antigravity', 'Codex', 'Agents', 'Orchestrator', 'Techniques', 'Permissions', 'Projects', 'Artifacts & claude.ai',
  'Extensions', 'Keyboard shortcuts', 'Appearance', 'Editor', 'Notifications', 'Privacy', 'Updates', 'Diagnostics',
];

let repo: string;

test.describe.configure({ timeout: 120_000 });
test.beforeAll(() => {
  repo = makeLineRepo('oide-e2e-settings-');
});
test.afterAll(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone });
  const opened = invoker(ctx.page)('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  return ctx;
}

const list = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search settings' });
const back = (page: Page) => page.getByRole('button', { name: 'Back to all settings' });
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const steps = (page: Page) => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0);
const box = async (l: Locator) => (await l.boundingBox())!;

/** The list, whatever Settings showed before. */
async function openList(page: Page): Promise<void> {
  await goToScreen(page, 'Agents');
  await goToScreen(page, 'Settings');
  await expect(list(page)).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(0);
}

async function openSection(page: Page, name: string): Promise<void> {
  await list(page).getByRole('button', { name, exact: true }).tap();
  await expect(title(page, name)).toBeInViewport({ ratio: 1 });
  await expect(list(page)).toBeHidden();
}

test.describe('on a phone', () => {
  let ctx: LaunchedWebApp;
  let page: Page;

  test.beforeAll(async () => {
    ctx = await launch(true);
    page = ctx.page;
  });
  test.afterAll(() => ctx?.close());
  test.beforeEach(async () => {
    await page.setViewportSize(PHONE);
    await openList(page);
  });

  for (const size of [PHONE, SMALL_PHONE]) {
    test(`every section opens at full width and Back returns to the list, at ${size.width}px`, async () => {
      await page.setViewportSize(size);
      // The app follows the window's new size a moment later (lib/viewport.ts).
      await expect.poll(async () => (await box(page.locator('body > #root'))).height).toBe(size.height);
      const area = await box(page.locator('[data-screen="settings"]'));
      expect(area.x + area.width).toBe(size.width);
      expect(await box(page.getByRole('complementary', { name: 'Settings sections' }))).toEqual(area);
      await expect(page.getByRole('separator')).toHaveCount(0);
      await expect(list(page).getByRole('button')).toHaveText(SECTIONS.map((name) => (name === 'Setup' ? /^Setup\d of 6$/ : name)));
      await expectFingerSize(search(page));
      await expectFieldText(page);
      await phoneShot(page, AREA, 'list');

      for (const name of SECTIONS) {
        const button = list(page).getByRole('button', { name, exact: true });
        await expectFingerSize(button);
        await openSection(page, name);
        expect(await box(page.getByRole('main')), name).toMatchObject({ x: area.x, width: area.width });
        const close = await box(back(page));
        expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
        // Beside or below its control, a row's text has room to read, and the control ends where the row does.
        const rows = await page.getByRole('main').locator('[data-settings-row]:visible').evaluateAll((all) =>
          all.map((row) => ({
            text: row.firstElementChild!.getBoundingClientRect().width,
            right: Math.max(...[...row.children].map((c) => c.getBoundingClientRect().right)) - row.getBoundingClientRect().right,
          })),
        );
        for (const row of rows) {
          expect(row.text, `a row's text in ${name}`).toBeGreaterThanOrEqual(150);
          expect(row.right, `a row's control in ${name}`).toBeLessThanOrEqual(1);
        }
        await back(page).tap();
        await expect(button).toBeFocused();
        await expect(page.getByRole('main')).toHaveCount(0);
      }
    });
  }

  test("the browser's Back returns to the list, and a search result opens its section on the row it found", async () => {
    await openSection(page, 'Privacy');
    await expect.poll(() => steps(page)).toBe(1);
    await page.goBack();
    await expect(list(page)).toBeVisible();
    await expect.poll(() => steps(page)).toBe(0);

    await search(page).fill('reviewer rounds');
    await expect(list(page).getByRole('button')).toHaveText(['Agents']);
    await openSection(page, 'Agents');
    await back(page).tap();
    await search(page).fill('teaching tips');
    await openSection(page, 'Appearance');
    const row = page.locator('[data-settings-row]').filter({ hasText: 'Teaching tips' });
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport({ ratio: 1 });
    await back(page).tap();
    await expect(search(page)).toHaveValue('teaching tips');
    await search(page).fill('');
  });

  test('a link to one setting shows it below the header, and Back leads to the list', async () => {
    const invoke = invoker(page);
    // "Bypass on" in the orchestrator's panel is such a link, there while the setting is on.
    await invoke('settings.update', { patch: { orchestrator: { bypassApprovals: true } } });
    for (const size of [PHONE, SMALL_PHONE]) {
      await page.setViewportSize(size);
      await goToScreen(page, 'Agents');
      await page.getByRole('button', { name: /^Orchestrator, / }).tap();
      await page.getByRole('dialog', { name: 'Orchestrator' }).getByRole('button', { name: /Bypass/ }).tap();
      await expect(title(page, 'Orchestrator')).toBeInViewport({ ratio: 1 });
      const setting = page.locator('#settings-orchestrator-approvals');
      await expect(setting).toBeFocused();
      const row = page.locator('[data-settings-row]').filter({ hasText: 'Bypass all permissions' });
      // What loads late above it does not push it away.
      await page.waitForTimeout(1000);
      await expect(setting).toBeInViewport({ ratio: 1 });
      await expect(row.first()).toBeInViewport({ ratio: 1 });
      expect((await box(setting)).y).toBeGreaterThanOrEqual((await box(page.getByRole('main'))).y);
      await phoneShot(page, AREA, 'deep-link');
      await page.goBack();
      await expect(list(page)).toBeVisible();
    }
    await invoke('settings.update', { patch: { orchestrator: { bypassApprovals: false } } });
  });

  test('every help text opens with a tap, inside the window, and closes with a second one or one elsewhere', async () => {
    const shown = page.getByRole('tooltip').filter({ visible: true });
    let texts = 0;
    for (const size of [PHONE, SMALL_PHONE]) {
      await page.setViewportSize(size);
      await openList(page);
      for (const name of SECTIONS) {
        await openSection(page, name);
        const marks = page.getByRole('main').getByRole('button', { name: /^About / }).filter({ visible: true });
        // A section can draw its rows after a load.
        if (name === 'Projects') await expect(marks.first()).toBeVisible();
        for (const mark of await marks.all()) {
          // Away from the edges of what scrolls, which cut the area around the mark.
          await mark.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await expectFingerSize(mark);
          await mark.tap();
          await expect(shown).toHaveCount(1);
          const b = await box(shown);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.y).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width).toBeLessThanOrEqual(size.width);
          expect(b.y + b.height).toBeLessThanOrEqual(size.height);
          if (texts++ === 0 || (size === SMALL_PHONE && name === 'Projects')) await phoneShot(page, AREA, 'help-text');
          await mark.tap();
          await expect(shown).toHaveCount(0);
        }
        if (await marks.count()) {
          await marks.first().tap();
          await expect(shown).toHaveCount(1);
          await touch(page, { x: size.width - 6, y: (await box(page.getByRole('main'))).y + 6 });
          await expect(shown).toHaveCount(0);
        }
        await back(page).tap();
      }
    }
    expect(texts).toBeGreaterThan(10);
  });

  test('buttons, pills and tabs are finger-sized, and a changed setting is saved', async () => {
    await openSection(page, 'Claude Code');
    for (const tab of await page.getByRole('tablist').getByRole('tab').all()) await expectFingerSize(tab);
    await expectFingerSize(page.getByRole('main').getByRole('button', { name: '+ Add account' }));
    await page.getByRole('tab', { name: 'Models' }).tap();
    await expect(title(page, 'Claude Code')).toBeVisible();
    await back(page).tap();

    await openSection(page, 'Updates');
    for (const pill of await page.getByRole('radiogroup').getByRole('radio').all()) await expectFingerSize(pill);
    await back(page).tap();

    await openSection(page, 'Agents');
    const max = page.getByRole('spinbutton', { name: 'Max agents running at once' });
    await expectFingerSize(max);
    await phoneShot(page, AREA, 'section');
    await page.setViewportSize(SMALL_PHONE);
    await phoneShot(page, AREA, 'section');
    await page.setViewportSize(PHONE);
    await max.fill('5');
    await expect.poll(async () => ((await invoker(page)('settings.get', undefined)) as { agents: { maxRunning: number } }).agents.maxRunning).toBe(5);
    await page.reload();
    await openList(page);
    await openSection(page, 'Agents');
    await expect(max).toHaveValue('5');
    expect(ctx.consoleErrors).toEqual([]);
  });
});

test.describe('the forms inside the sections, on a phone', () => {
  let project: ReturnType<typeof makeSettingsProject>;
  let ctx: FilledSettings;
  let page: Page;
  const main = () => page.getByRole('main');
  const saved = async <T>() => (await ctx.invoke('settings.get', undefined)) as T;

  test.beforeAll(async () => {
    project = makeSettingsProject();
    ctx = await launchFilledSettings(project.root);
    page = ctx.page;
  });
  test.afterAll(async () => {
    await ctx?.close();
    await rm(project.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  test.beforeEach(async () => {
    await page.setViewportSize(PHONE);
    await openList(page);
  });

  const setupList = () => main().getByRole('region', { name: `Set up ${PROJECT}` });

  /** Nothing lies outside the window, and the section has nothing to scroll to sideways, which nobody would look for. */
  async function expectFits(what: string): Promise<void> {
    await expectInReach(page);
    // A wide box may scroll inside itself; the section must not.
    expect(await main().evaluate((el) => el.scrollWidth - el.clientWidth), `${what} is wider than the phone`).toBeLessThanOrEqual(0);
    // At its end too, only the section has scrolled: hidden text outside its box would let the app itself slide away.
    const top = await main().evaluate((el) => {
      const at = el.scrollTop;
      el.firstElementChild!.lastElementChild!.scrollIntoView({ block: 'end' });
      const y = document.querySelector('header')!.getBoundingClientRect().top;
      el.scrollTop = at;
      return y;
    });
    expect(top, `the top bar in ${what}`).toBe(0);
  }

  /** What a section opens on request: the widest forms are not there before. */
  const FORMS: Record<string, () => Promise<Locator>> = {
    'Claude Code': async () => {
      await main().getByRole('button', { name: '+ Add account' }).tap();
      return main().getByRole('textbox', { name: 'Name', exact: true });
    },
    Orchestrator: async () => {
      await main().getByRole('radio', { name: /OpenAI Realtime/ }).tap();
      await main().getByRole('button', { name: 'Change shortcut for Push to talk' }).tap();
      return main().getByPlaceholder('API key');
    },
    Techniques: async () => {
      await main().getByRole('button', { name: /^Keep it small/ }).tap();
      return main().getByRole('combobox', { name: 'Add it to' });
    },
    Projects: async () => {
      await main().getByRole('button', { name: /^Rerun only the failing test files of Unit/ }).tap();
      const show = main().getByRole('button', { name: 'Show', exact: true });
      if (await show.isVisible()) await show.tap();
      await expect(main().getByText(LEFTOVER)).toBeVisible();
      return main().getByRole('textbox', { name: /^Command of Unit/ });
    },
    'Keyboard shortcuts': async () => {
      await main().getByRole('button', { name: 'Change shortcut for Open the command bar' }).tap();
      return main().getByRole('button', { name: 'New shortcut for Open the command bar' });
    },
  };

  for (const size of [PHONE, SMALL_PHONE]) {
    test(`every section, tab and project panel fits, with its forms open, at ${size.width}px`, async () => {
      await page.setViewportSize(size);
      const shot = async (name: string) => {
        expect((await box(page.getByRole('banner'))).y, `the top bar in ${name}`).toBe(0);
        await phoneShot(page, AREA, `section-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`);
      };
      for (const name of SECTIONS) {
        await openSection(page, name);
        // What a section draws after a load.
        if (name === 'Projects') await expect(main().getByRole('textbox', { name: /^Command of Unit/ })).toBeVisible();
        // The project is the only one, so its panel is open, with the setup list on top.
        if (name === 'Projects') await expect(setupList().getByRole('status')).toHaveText('2 of 5 done');
        if (name === 'Permissions') await expect(main().getByRole('button', { name: /^Remove pnpm/ })).toBeVisible();
        await shot(name);
        await expectFits(name);
        const form = await FORMS[name]?.();
        if (form) {
          await expectFits(`${name}, its form open`);
          if (name !== 'Keyboard shortcuts') await expectFieldText(main());
          await form.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await shot(`${name} form`);
        }
        if (name === 'Projects') {
          await main().getByText(LEFTOVER).evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await shot('Projects leftovers');
        }
        if (name === 'Claude Code') {
          await page.getByRole('tab', { name: 'Models' }).tap();
          await main().getByRole('radio', { name: /^Routed by orchestrator/ }).tap();
          await expect(main().getByRole('group', { name: 'Complex subagent tasks' })).toBeVisible();
          await main().getByRole('radiogroup', { name: 'Orchestrator model' }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await shot('Models preset');
          await main().getByRole('button', { name: '+ Add model' }).tap();
          await expectFits('Models');
          await expectFieldText(main());
          await main().getByRole('textbox', { name: 'Base URL' }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await shot('Models add a model');
        }
        await back(page).tap();
      }
    });
  }

  test('a model preset is edited and saved by touch', async () => {
    await openSection(page, 'Claude Code');
    await page.getByRole('tab', { name: 'Models' }).tap();
    await main().getByRole('tab', { name: /^Cheap/ }).tap();
    await main().getByRole('radio', { name: /^Separate subagent model/ }).tap();
    const pill = main().getByRole('radiogroup', { name: 'Subagents model' }).getByRole('radio', { name: 'Opus' });
    await expectFingerSize(pill);
    await pill.tap();
    await expect(pill).toBeChecked();
    const effort = main().getByRole('combobox', { name: 'Subagents effort' });
    await expectFingerSize(effort);
    // Below its model, as wide as the block they share.
    const [models, field] = [await box(main().getByRole('radiogroup', { name: 'Subagents model' })), await box(effort)];
    expect(field.y).toBeGreaterThanOrEqual(models.y + models.height);
    expect(field.width).toBeGreaterThan(280);
    await effort.selectOption('xhigh');
    const cheap = async () => (await saved<{ models: { presets: Array<{ name: string; strategy: unknown }> } }>()).models.presets.find((p) => p.name === 'Cheap')!.strategy;
    await expect.poll(cheap).toMatchObject({ kind: 'subagent-model', subagents: { model: 'opus', effort: 'xhigh' } });
  });

  test('an API key is typed and saved by touch, and Push to talk names the microphone button', async () => {
    await openSection(page, 'Orchestrator');
    await main().getByRole('radio', { name: /OpenAI Realtime/ }).tap();
    const key = main().getByPlaceholder('API key');
    expect((await box(key)).width).toBeGreaterThan(300);
    await key.fill('sk-e2e-not-a-real-key');
    const save = main().getByRole('button', { name: 'Save key' });
    await expectFingerSize(save);
    await save.tap();
    await expect(main().getByLabel('Key stored')).toBeVisible();
    expect(await ctx.invoke('orchestrator.status', undefined)).toMatchObject({ realtimeKeys: { 'openai-realtime': true } });
    await expect(main().getByText(/tap the microphone button at the top right/)).toBeVisible();
    await expect(page.getByRole('banner').getByRole('button', { name: 'Talk to the orchestrator' })).toBeVisible();
    await main().getByRole('button', { name: 'Remove the OpenAI Realtime API key' }).tap();
    await expect(main().getByRole('radio', { name: /^On the server/ })).toBeChecked();
  });

  test('a project check is changed and saved by touch', async () => {
    await openSection(page, 'Projects');
    const name = main().getByRole('textbox', { name: 'Name of Smoke' });
    const command = main().getByRole('textbox', { name: 'Command of Smoke' });
    const [a, b] = [await box(name), await box(command)];
    expect(b).toMatchObject({ x: a.x, width: a.width });
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
    for (const label of ['Move Smoke up', 'Remove Smoke']) await expectFingerSize(main().getByRole('button', { name: label }));
    await command.fill('node -e "process.exit(1 - 1)"');
    await main().getByRole('spinbutton', { name: 'Timeout of Smoke in seconds' }).fill('90');
    const save = main().getByRole('button', { name: 'Save checks' });
    await expectFingerSize(save);
    await save.tap();
    // oIDE shows the commands before anything may run them.
    const question = page.getByRole('dialog');
    await expect(question).toContainText('process.exit(1 - 1)');
    await expectInReach(question);
    await question.getByRole('button', { name: /^(?!Cancel)/ }).last().tap();
    await expect(save).toBeDisabled();
    const file = JSON.parse(readFileSync(join(project.repo, '.oide', 'checks.json'), 'utf8')) as { checks: unknown[] };
    expect(file.checks).toMatchObject([{ id: 'unit', command: LONG_CHECK }, { id: 'smoke', command: 'node -e "process.exit(1 - 1)"', timeoutSec: 90 }]);
  });

  test("the setup list on top of a project's settings is used by touch, and Hide puts it away", async () => {
    // The checks were accepted when the test before this one saved them.
    await openSection(page, 'Projects');
    const part = (title: string) => setupList().getByRole('listitem').filter({ hasText: title });
    await expect(setupList().getByRole('status')).toHaveText('3 of 5 done');
    for (const size of [SMALL_PHONE, PHONE]) {
      await page.setViewportSize(size);
      for (const button of await setupList().getByRole('button').all()) await expectFingerSize(button);
      await expectFits('the setup list');
      await setupList().evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await phoneShot(page, AREA, 'setup-list');
    }
    await setupList().getByRole('button', { name: 'Keep Manual' }).tap();
    await expect(part('How work lands')).toContainText('Manual.');
    expect((await saved<{ agents: { landing: { mode: Record<string, string> } } }>()).agents.landing.mode).toEqual({ [ctx.projectId]: 'manual' });
    await setupList().getByRole('button', { name: 'Create a board…' }).tap();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: /^Board/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await setupList().getByRole('button', { name: /^Hide/ }).tap();
    await expect(setupList()).toHaveCount(0);
    await expect(main().getByRole('textbox', { name: 'Command of Smoke' })).toBeVisible();
  });

  test('a schedule is changed and saved by touch', async () => {
    await openSection(page, 'Agents');
    const row = main().getByRole('list', { name: 'Schedules' }).getByRole('listitem');
    const edit = row.getByRole('button', { name: 'Edit' });
    await expectFingerSize(edit);
    await edit.scrollIntoViewIfNeeded();
    await phoneShot(page, AREA, 'schedule');
    await edit.tap();
    const dialog = page.getByRole('dialog', { name: 'Edit schedule' });
    await dialog.getByRole('textbox', { name: 'Goal' }).fill('Look for dependency updates in every package');
    await dialog.getByRole('radio', { name: 'Daily' }).tap();
    await dialog.getByLabel('At', { exact: true }).fill('06:30');
    await expectInReach(dialog);
    await expectFieldText(dialog);
    await phoneShot(page, AREA, 'schedule-edit');
    await dialog.getByRole('button', { name: 'Save schedule' }).tap();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText('Look for dependency updates in every package');
    expect(await ctx.invoke('schedules.list', undefined)).toMatchObject([{ spec: { goal: 'Look for dependency updates in every package' }, rule: { kind: 'daily', time: '06:30' } }]);
  });

  test("a leftover worktree's size and Delete are in view, and it still asks first", async () => {
    await openSection(page, 'Projects');
    const show = main().getByRole('button', { name: 'Show', exact: true });
    await show.tap();
    const card = main().getByRole('listitem').filter({ hasText: LEFTOVER });
    for (const size of [SMALL_PHONE, PHONE]) {
      await page.setViewportSize(size);
      await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await expect(card).toBeInViewport({ ratio: 1 });
      await expect(card.getByText(/^Size: [\d.]+ (B|KB|MB)$/)).toBeInViewport({ ratio: 1 });
      await expect(card.getByRole('button', { name: `Delete branch ${LEFTOVER}` })).toBeInViewport({ ratio: 1 });
    }
    const remove = card.getByRole('button', { name: `Delete branch ${LEFTOVER}` });
    await expectFingerSize(remove);
    await remove.tap();
    const question = page.getByRole('dialog', { name: `Delete ${LEFTOVER}?` });
    await expect(question).toContainText('Stack the payment methods in a small window');
    await expectInReach(question);
    await phoneShot(page, AREA, 'leftover-delete');
    await question.getByRole('button', { name: 'Cancel' }).tap();
    await expect(card).toBeVisible();
    await remove.tap();
    await question.getByRole('button', { name: 'Delete branch and 1 commit' }).tap();
    await expect(card).toHaveCount(0);
    await expect(main().getByText(DIRTY_LEFTOVER)).toBeVisible();
  });

  test('a tap on a shortcut recorder explains itself, a tap anywhere leaves it, and Reset works', async () => {
    await ctx.invoke('settings.update', { patch: { keybindings: { 'agent.next': ['L'] } } });
    await openSection(page, 'Keyboard shortcuts');
    const change = (name: string) => main().getByRole('button', { name: `Change shortcut for ${name}` });
    const recorder = (name: string) => main().getByRole('button', { name: `New shortcut for ${name}` });
    await expectFingerSize(change('Next agent'));
    await change('Next agent').tap();
    await expect(recorder('Next agent')).toHaveText('Needs a hardware keyboard');
    await expect(main().getByText('Press the new keys on it. Without one, tap Cancel or anywhere else.')).toBeVisible();
    await phoneShot(page, AREA, 'recorder');
    // A scroll is no tap.
    await touch(page, { x: 200, y: 600 }, { path: [{ x: 200, y: 560 }, { x: 200, y: 520 }], holdMs: 80 });
    await expect(recorder('Next agent')).toHaveCount(1);
    await page.waitForTimeout(400);
    await main().getByText('Previous agent', { exact: true }).tap();
    await expect(recorder('Next agent')).toHaveCount(0);

    await change('Next agent').tap();
    await change('Previous agent').tap();
    await expect(recorder('Next agent')).toHaveCount(0);
    await expect(recorder('Previous agent')).toBeVisible();
    await main().getByRole('button', { name: 'Cancel' }).tap();
    await expect(recorder('Previous agent')).toHaveCount(0);

    await main().getByRole('button', { name: 'Reset shortcut for Next agent' }).tap();
    await expect.poll(async () => (await saved<{ keybindings: Record<string, unknown> }>()).keybindings).toEqual({});
    // With the recorder open, Back leaves the section as ever.
    await change('Next agent').tap();
    await page.goBack();
    await expect(list(page)).toBeVisible();
    expect(ctx.consoleErrors).toEqual([]);
  });
});

test('a field that saves when it loses the focus is saved by leaving with Back, and kept when a wide window gets narrow', async () => {
  const ctx = await launch(true);
  const { page } = ctx;
  const saved = async () => ((await invoker(page)('settings.get', undefined)) as { orchestrator: { confirmSeconds: number } }).orchestrator.confirmSeconds;
  const countdown = page.getByRole('spinbutton', { name: 'Countdown' });
  try {
    for (const [seconds, leave] of [
      [9, () => page.goBack()],
      [11, () => back(page).tap()],
      [13, () => goToScreen(page, 'Agents')],
    ] as const) {
      await openList(page);
      await openSection(page, 'Orchestrator');
      await expect.poll(() => steps(page)).toBe(1);
      await countdown.fill(String(seconds));
      await expect(countdown).toBeFocused();
      await leave();
      await expect(countdown).toHaveCount(0);
      await expect.poll(saved).toBe(seconds);
    }

    await page.setViewportSize({ width: 844, height: 900 });
    await goToScreen(page, 'Settings');
    const flags = page.getByRole('textbox', { name: 'Extra CLI flags' });
    await flags.fill('--verbose');
    await page.setViewportSize(PHONE);
    await expect(title(page, 'Claude Code')).toBeVisible();
    await expect(flags).toHaveValue('--verbose');
    await expect(flags).toBeFocused();
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('with a mouse at 1280px it is the two columns it was, the list at its saved width', async () => {
  const ctx = await launch(false);
  const { page } = ctx;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await goToScreen(page, 'Settings');
    const aside = page.getByRole('complementary', { name: 'Settings sections' });
    const main = page.getByRole('main');
    expect((await box(aside)).width).toBe(230);
    expect(await box(main)).toMatchObject({ x: 56 + 230, width: 1280 - 56 - 230 });
    await expect(main.getByRole('heading', { level: 1, name: 'Claude Code' })).toBeVisible();
    await expect(back(page)).toHaveCount(0);
    const item = list(page).getByRole('button', { name: 'Agents', exact: true });
    expect((await box(item)).height).toBe(32);
    expect((await box(search(page))).height).toBe(34);
    // In a lower window the list is taller than its column: the column scrolls, the field keeps its height.
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(await aside.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect((await box(search(page))).height).toBe(34);
    await page.setViewportSize({ width: 1280, height: 900 });
    await item.click();
    await expect(item).toHaveAttribute('aria-current', 'page');
    expect((await box(page.getByRole('spinbutton', { name: 'Max agents running at once' }))).height).toBe(34);
    expect(await main.evaluate((el) => getComputedStyle(el).padding)).toBe('22px 32px');

    const handle = page.getByRole('separator', { name: 'Resize the settings sections' });
    const at = await box(handle);
    await page.mouse.move(at.x, at.y + 300);
    await page.mouse.down();
    await page.mouse.move(at.x + 70, at.y + 300, { steps: 4 });
    await page.mouse.up();
    expect((await box(aside)).width).toBe(300);
    await page.reload();
    await goToScreen(page, 'Settings');
    await expect.poll(async () => (await box(aside)).width).toBe(300);
    expect(await page.evaluate(() => history.state)).toBeNull();
  } finally {
    await ctx.close();
  }
});

test('with a mouse at 1280px the forms keep their sizes and their places', async () => {
  const project = makeSettingsProject();
  const ctx = await launchFilledSettings(project.root, { phone: false });
  const { page } = ctx;
  const main = page.getByRole('main');
  const open = (name: string) => list(page).getByRole('button', { name, exact: true }).click();
  const size = async (l: Locator) => {
    const { width, height } = await box(l);
    return [Math.round(width), Math.round(height)];
  };
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await goToScreen(page, 'Settings');
    expect(await size(main.getByRole('textbox', { name: 'Extra CLI flags' }))).toEqual([282, 34]);
    await page.getByRole('tab', { name: 'Models' }).click();
    const ways = await Promise.all((await main.getByRole('radiogroup', { name: 'How agents pick models' }).getByRole('radio').all()).map(box));
    expect(new Set(ways.map((b) => b.y)).size).toBe(1);
    const agent = main.getByRole('group', { name: 'Orchestrator' });
    const [models, effort] = [await box(agent.getByRole('radiogroup')), await box(agent.getByRole('combobox'))];
    expect(effort.x).toBeGreaterThan(models.x + models.width);
    expect(effort.height).toBe(32);

    await open('Orchestrator');
    await main.getByRole('radio', { name: /OpenAI Realtime/ }).click();
    const [key, save] = [await box(main.getByPlaceholder('API key')), await box(main.getByRole('button', { name: 'Save key' }))];
    expect([key.width, key.height, save.height]).toEqual([240, 34, 30]);
    expect(save.x).toBe(key.x + key.width + 8);
    await expect(main.getByText(/microphone button/)).toHaveCount(0);

    await open('Projects');
    expect(await size(main.getByRole('textbox', { name: 'Name of Smoke' }))).toEqual([160, 34]);
    expect(await size(main.getByRole('button', { name: 'Remove Smoke' }))).toEqual([30, 30]);
    await main.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(main.getByRole('table').getByRole('columnheader')).toHaveText(['Branch / folder', 'Agent', 'Last commit', 'Merged', 'Size', 'Actions']);

    await open('Keyboard shortcuts');
    await main.getByRole('button', { name: 'Change shortcut for Next agent' }).click();
    const recorder = main.getByRole('button', { name: 'New shortcut for Next agent' });
    await expect(recorder).toHaveText('Press keys…');
    // With a keyboard at hand a click elsewhere leaves it waiting, as before.
    await main.getByRole('heading', { name: 'Shortcuts', exact: true }).click();
    await expect(recorder).toBeVisible();
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
    await rm(project.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
