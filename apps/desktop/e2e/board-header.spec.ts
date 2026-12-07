import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The open artifact's header (screen-artifacts.md › Header, kanban-boards.md › UI) in the built app at
 * 1280×800 with the Agent panel open: a board's header is exactly two rows, row 1 one line of
 * controls on a shared vertical centre and row 2 the status strip; Autopilot's line coming and going
 * does not change either. A card panel keeps it so, and a doc uses the same shell (same row height,
 * Back and title in the same place).
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;

const BOARD = 'Header board';
const DOC = 'Header doc';
/** Row 1 is 56px (`h-14`); the strip 32px; each has a 1px border. */
const ROW_HEIGHT = 57;
const HEADER_MAX = 57 + 33 + 2;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-header-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  // OIDE_E2E_CONFIRM answers Autopilot's first switch-on (main's native dialog).
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1280, 800));
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

/** The Artifacts library from the left rail, then `title` opened from its grid card. */
async function openArtifact(page: Page, title: string): Promise<Locator> {
  await primaryNav(page)
    .getByRole('link', { name: 'Artifacts' })
    .or(primaryNav(page).getByRole('button', { name: 'Artifacts' }))
    .first()
    .click();
  const open = page.getByRole('region', { name: `${title} (open)` });
  if (!(await open.isVisible())) {
    await page.getByRole('tabpanel', { name: 'Artifacts' }).getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
  }
  await expect(open).toBeVisible();
  // The Agent panel open (it is by default; a collapsed strip is expanded).
  const expand = open.getByRole('button', { name: 'Show the agent panel' });
  if (await expand.isVisible()) await expand.click();
  await expect(open.getByRole('complementary', { name: 'Agent' })).toBeVisible();
  return open;
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, 'element is laid out').not.toBeNull();
  return b!;
}

/** Every row-1 control shares the row's vertical centre (±2px), so none sits below the title. */
async function expectOneLine(row: Locator, controls: Locator[]) {
  const r = await box(row);
  expect(Math.abs(r.height - ROW_HEIGHT)).toBeLessThanOrEqual(1);
  const centre = r.y + r.height / 2;
  for (const c of controls) {
    await expect(c).toBeVisible();
    const b = await box(c);
    expect(Math.abs(b.y + b.height / 2 - centre), await c.evaluate((el) => el.getAttribute('aria-label') ?? el.textContent ?? el.tagName)).toBeLessThanOrEqual(2);
  }
}

test('a board header is two fixed rows at 1280×800, and a doc uses the same shell', async () => {
  test.setTimeout(90_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('artifacts.boardApply', {
    id: board.id,
    ops: [{ op: 'add_card', title: 'A card with a long title that would once have pushed the header onto a third line', column: 'Proposed' }],
  });
  await invoke('artifacts.create', { title: DOC, kind: 'doc', projectId: project.id, location: 'app-data', content: '# Notes\n' });

  const view = await openArtifact(page, BOARD);
  const header = view.getByTestId('artifact-header');
  const row = view.getByTestId('artifact-header-row');
  const strip = view.getByRole('group', { name: 'Board status' });
  const heading = row.getByRole('heading', { name: BOARD, level: 2 });
  // The title block (title over its meta line) is centred as a whole; the controls each are.
  const controls = [
    row.getByRole('button', { name: 'Artifacts', exact: true }),
    row.getByRole('searchbox', { name: 'Search cards' }),
    row.getByRole('button', { name: 'Plan with an agent…' }),
    row.getByRole('button', { name: 'New card' }),
    row.getByRole('button', { name: 'Columns and properties' }),
    row.getByRole('button', { name: `More actions for ${BOARD}` }),
  ];
  await expectOneLine(row, controls);
  // Row 2 is the strip, right under row 1; the header is the two of them.
  await expect(strip).toBeVisible();
  const r = await box(row);
  const s = await box(strip);
  expect(Math.abs(s.y - (r.y + r.height))).toBeLessThanOrEqual(1);
  expect(s.height).toBeLessThanOrEqual(33);
  const before = await box(header);
  expect(before.height).toBeLessThanOrEqual(HEADER_MAX);
  // Columns and properties is the gear: no visible text, its tooltip says its name.
  await expect(controls[4]!).toHaveText('');
  await controls[4]!.hover();
  await expect(row.getByRole('tooltip').filter({ hasText: 'Columns and properties' })).toBeVisible();
  // "/" focuses Search cards.
  await heading.focus();
  await page.keyboard.press('/');
  await expect(controls[1]!).toBeFocused();
  await page.keyboard.press('Escape');

  // Autopilot on: its state line comes into the strip; row 1 and the header's height stay.
  const autopilot = strip.getByRole('switch', { name: 'Autopilot' });
  await autopilot.click();
  await expect(autopilot).toHaveAttribute('aria-checked', 'true');
  await expect(strip.getByTestId('autopilot-line')).toBeVisible();
  await expectOneLine(row, controls);
  expect((await box(header)).height).toBe(before.height);

  // A card panel open: still one line of controls.
  await view.getByRole('button', { name: /^A card with a long title/ }).click();
  await expect(view.getByRole('button', { name: 'Close the card' })).toBeVisible();
  await expectOneLine(row, controls);
  expect((await box(header)).height).toBe(before.height);
  await autopilot.click();
  await expect(autopilot).toHaveAttribute('aria-checked', 'false');
  const back = await box(controls[0]!);
  const title = await box(heading);

  // A doc: the same shell, the same row height, Back and the title in the same place, no strip.
  await controls[0]!.click();
  const doc = await openArtifact(page, DOC);
  const docRow = doc.getByTestId('artifact-header-row');
  await expectOneLine(docRow, [docRow.getByRole('button', { name: 'Artifacts', exact: true }), docRow.getByRole('button', { name: 'Save' }), docRow.getByRole('button', { name: `More actions for ${DOC}` })]);
  expect(await doc.getByRole('group', { name: 'Board status' }).count()).toBe(0);
  const docBack = await box(docRow.getByRole('button', { name: 'Artifacts', exact: true }));
  const docTitle = await box(docRow.getByRole('heading', { name: DOC, level: 2 }));
  expect(Math.abs(docBack.x - back.x) + Math.abs(docBack.y - back.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(docTitle.x - title.x) + Math.abs(docTitle.y - title.y)).toBeLessThanOrEqual(1);
  expect(Math.abs((await box(docRow)).height - r.height)).toBeLessThanOrEqual(1);
});
