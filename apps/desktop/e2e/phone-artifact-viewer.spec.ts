import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ArtifactMeta } from '@oide/protocol';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { PHONE as DEVICE, launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * An open artifact on a phone (wiki screen-artifacts.md › An open artifact on a phone), by finger only on the built web
 * server: the artifact or its agent, one at a time, a doc edited, compared and restored, a shape drawn on a whiteboard.
 * The fake CLI's `script` scenario plays the agent. The last test looks at a wide window.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const TURNED = { width: 844, height: 390 };
const AREA = 'artifact-viewer';
const QUESTION = 'How do phones show a document and a chat?';
const ASKED = 'Which phones matter most?';

const DOC = `# Release notes

What changed in this release, for the people who use it.

## Table

| Setting | Default | What it does when it is on | Since version | Who can change it |
| --- | --- | --- | --- | --- |
| \`agents.maxRunning\` | 3 | Limits how many agents work at once | 1.0.0 | Administrators |
| \`artifacts.keepVersions\` | 50 | Keeps the newest versions of an artifact | 1.9.0 | Administrators |

## Code

\`\`\`ts
export const aLongLineOfCodeThatDoesNotFitOnAPhone = (settings: Settings) => settings.agents.maxRunning ?? DEFAULT_MAX_RUNNING;
\`\`\`

## The last section

${'Some text to scroll through. '.repeat(120)}
`;
const design = (title: string, colour: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px sans-serif;background:${colour};color:#fff}main{padding:24px}</style></head><body><main><h1>${title}</h1><p>Three plans for every team.</p><button>Choose a plan</button></main></body></html>`;

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;
let projectId: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const view = (title: string) => page.getByRole('region', { name: `${title} (open)` });
const grid = () => page.getByRole('tabpanel', { name: 'Artifacts' });
const part = (name: RegExp) => page.getByRole('radiogroup', { name: 'Part of the artifact' }).getByRole('radio', { name });
const agentPanel = () => page.getByRole('complementary', { name: 'Agent' });
const firstBox = () => agentPanel().getByRole('textbox', { name: 'Message a new agent for this artifact' });
const box = () => agentPanel().getByRole('combobox', { name: 'Message this agent' });
const prompt = () => agentPanel().getByRole('group', { name: 'Permission request' });
const mode = (name: string) => page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name, exact: true });
const save = () => page.getByRole('button', { name: 'Save', exact: true });
const back = () => page.getByRole('button', { name: 'Artifacts', exact: true }).and(page.locator('[data-testid="artifact-header"] button'));
const meta = async (title: string) => ((await invoke('artifacts.list', {})) as ArtifactMeta[]).find((a) => a.title === title)!;

async function open(title: string): Promise<void> {
  if (await back().isVisible()) await back().tap();
  else await primaryNav(page).getByRole('button', { name: 'Artifacts' }).or(primaryNav(page).getByRole('link', { name: 'Artifacts' })).first().tap();
  await grid().locator('button[aria-pressed]').filter({ hasText: title }).tap();
  await expect(view(title)).toBeVisible();
}

/** The window's width: on a phone nothing lies beside a screen. */
const room = async () => page.viewportSize()!.width;

/** Notices cover part of the pictures. */
async function clearToasts(): Promise<void> {
  await page.getByRole('button', { name: /^Dismiss: / }).evaluateAll((buttons) => buttons.forEach((b) => (b as HTMLElement).click()));
}

/** At both phone sizes: the box fills the screen from edge to edge, everything is in reach, and a picture. */
async function atBothSizes(title: string, name: string, content: Locator): Promise<void> {
  await clearToasts();
  for (const size of [SMALL_PHONE, PHONE]) {
    await page.setViewportSize(size);
    await expect.poll(async () => ((await content.boundingBox())?.width ?? 0) - (await room()), { message: `${name} at ${size.width}px` }).toBeGreaterThanOrEqual(-2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    await expect(back()).toBeInViewport({ ratio: 1 });
    await expectFingerSize(back());
    await expect(page.getByRole('button', { name: `More actions for ${title}` })).toBeInViewport({ ratio: 1 });
    await expectInReach(view(title));
    await phoneShot(page, AREA, name);
  }
}

/** The rows of controls over `content`, from the top of the open artifact: the names of what stands in each. */
async function rowsOver(title: string, content: Locator): Promise<string[][]> {
  const top = (await content.boundingBox())!.y;
  return view(title).evaluate((el, edge) => {
    const rows: Array<{ bottom: number; names: string[] }> = [];
    const seen = [...el.querySelectorAll('h2, button, select, input, a')]
      .filter((c) => c.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .map((c) => ({ r: c.getBoundingClientRect(), name: c.getAttribute('aria-label') ?? c.textContent ?? '' }))
      .filter(({ r }) => r.width > 1 && r.height > 1 && r.bottom <= edge + 1)
      .sort((a, b) => a.r.top - b.r.top);
    for (const { r, name } of seen) {
      const last = rows.at(-1);
      if (last && r.top < last.bottom - 1) {
        last.names.push(name);
        last.bottom = Math.max(last.bottom, r.bottom);
      } else rows.push({ bottom: r.bottom, names: [name] });
    }
    return rows.map((row) => row.names);
  }, top);
}

/** Lies wholly inside the window, and nothing lies on its middle. */
async function expectTappable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    )
    .toBe(true);
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-viewer-');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-viewer-files-'));
  const script = join(files, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({
      turns: [
        { has: 'check the links', calls: [{ tool: 'Bash', input: { command: 'npx linkcheck notes.md', description: 'Check the links' } }], say: 'The links work.' },
        { has: QUESTION, calls: [{ tool: 'AskUserQuestion', input: { questions: [{ question: ASKED, header: 'Phones', multiSelect: false, options: [{ label: 'Small ones', description: '360px' }, { label: 'All', description: 'Up to 430px' }] }] } }], say: 'Noted.' },
      ],
      otherwise: 'Done.',
    }),
  );
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(20_000);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  projectId = ((await opened) as { id: string }).id;
  // Extra CLI flags ask the person first (SEC-07).
  const saved = invoke('settings.update', { patch: { claude: { defaultMode: 'default', extraFlags: `--fake-scenario script --fake-script ${script}`.split('\\').join('/') } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await saved;
  const make = (title: string, kind: string, content?: string) => invoke('artifacts.create', { title, kind, projectId, location: 'app-data', ...(content ? { content } : {}) }) as Promise<ArtifactMeta>;
  await make('Release notes', 'doc', DOC);
  const pricing = await make('Pricing page', 'design', design('Pricing', '#1b3a57'));
  await invoke('artifacts.writeFiles', { id: pricing.id, files: [{ path: 'index.html', encoding: 'utf8', data: design('Plans and pricing', '#4a2f5e') }, { path: 'css/site.css', encoding: 'utf8', data: 'h1 { margin: 0 }' }], note: 'New title', baseVersion: 1 });
  await make('Whiteboard sketch', 'whiteboard');
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test.beforeEach(() => page.setViewportSize(PHONE));

test('a doc opens at the full width; its outline is a sheet, and tables and code scroll in themselves', async () => {
  await open('Release notes');
  const preview = page.getByRole('region', { name: 'Preview of Release notes' });
  await expect(part(/^Doc$/)).toBeChecked();
  await expect(agentPanel()).toBeHidden();
  await expect(save()).toHaveCount(0);
  await atBothSizes('Release notes', 'doc', preview);
  // At most three rows over the text: the title, the switches, the tools. With all of the views in the second.
  const rows = await rowsOver('Release notes', preview);
  expect(rows.length, JSON.stringify(rows)).toBeLessThanOrEqual(3);
  expect(rows[1]).toEqual(['Doc', 'Agent', 'Preview', 'Code', 'History', 'Compare']);
  const header = (await page.getByTestId('artifact-header').boundingBox())!;
  expect((await preview.boundingBox())!.y - header.y, 'height of the rows').toBeLessThanOrEqual(170);
  for (const name of ['Preview', 'Code', 'History', 'Compare']) await expectFingerSize(mode(name));
  // A low window keeps a third of its height for the text.
  await page.setViewportSize(KEYBOARD);
  await expect.poll(async () => (await preview.boundingBox())!.height).toBeGreaterThanOrEqual(KEYBOARD.height / 3);
  await phoneShot(page, AREA, 'doc');
  await page.setViewportSize(PHONE);
  expect(await preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  for (const wide of ['.oide-md-table-scroll', 'pre']) expect(await preview.locator(wide).evaluate((el) => el.scrollWidth - el.clientWidth), wide).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Outline' }).tap();
  const outline = page.getByRole('dialog', { name: 'Outline' });
  for (const b of await outline.getByRole('button').all()) await expectFingerSize(b);
  await phoneShot(page, AREA, 'outline');
  // The browser's Back closes the sheet, not the artifact.
  await page.goBack();
  await expect(outline).toHaveCount(0);
  await page.getByRole('button', { name: 'Outline' }).tap();
  await outline.getByRole('button', { name: 'The last section' }).tap();
  await expect(outline).toHaveCount(0);
  await expect(preview.getByRole('heading', { name: 'The last section' })).toBeInViewport();
});

test('a doc is edited and saved; an older version is viewed, compared and restored', async () => {
  await mode('Code').tap();
  const editor = page.getByTestId('artifact-source-editor');
  await expect(editor.locator('.view-line').first()).toBeVisible();
  // An iPhone zooms the page for a field with text under 16px, and Monaco's field has the size of its text.
  const field = editor.locator('.native-edit-context, textarea.inputarea');
  for (const size of [TURNED, PHONE]) {
    await page.setViewportSize(size);
    for (const text of [editor.locator('.view-line').first(), field]) await expect(text).toHaveCSS('font-size', '16px');
    // Its long lines wrap.
    await expect.poll(() => editor.locator('.view-lines').evaluate((el) => el.scrollWidth - el.closest('.monaco-editor')!.clientWidth)).toBeLessThanOrEqual(0);
  }
  await expect(save()).toHaveCount(0);
  await editor.locator('.view-line').first().tap();
  await page.setViewportSize(KEYBOARD);
  await page.keyboard.press('End');
  await page.keyboard.type(' for phones');
  await expectTappable(save());
  await expectFingerSize(save());
  await phoneShot(page, AREA, 'doc-edit');
  await page.setViewportSize(PHONE);
  await expectInReach(page.getByTestId('artifact-header'));
  await save().tap();
  await expect.poll(async () => (await meta('Release notes')).version).toBe(2);
  await expect(save()).toHaveCount(0);

  await mode('History').tap();
  const versions = page.getByRole('combobox', { name: 'Version', exact: true });
  await expect(versions).toHaveValue('1');
  await expect(page.getByTestId('history-version').getByRole('heading', { name: 'Release notes', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Versions' })).toHaveCount(0);
  await expectFieldText(page.getByRole('main'));
  await atBothSizes('Release notes', 'history', page.getByTestId('history-version'));

  await page.getByRole('button', { name: 'Compare with current' }).tap();
  await expect(page.getByRole('radio', { name: 'Inline' })).toBeChecked();
  const diff = page.getByTestId('artifact-version-diff');
  await expect(diff.locator('.line-insert').first()).toBeVisible();
  // Its text and Monaco's field are 16px, as in the source editor, though it is read-only.
  const changed = diff.locator('.editor.modified');
  for (const text of [changed.locator('.view-line').first(), changed.locator('.native-edit-context, textarea.inputarea')]) {
    await expect(text).toHaveCSS('font-size', '16px');
    await expect(text).toHaveCSS('line-height', '24px');
  }
  await atBothSizes('Release notes', 'compare-doc', diff);
  expect((await diff.boundingBox())!.height).toBeGreaterThan(300);

  await page.getByRole('button', { name: 'Restore v1' }).tap();
  await expect.poll(async () => (await meta('Release notes')).version).toBe(3);
  expect(((await invoke('artifacts.get', { id: (await meta('Release notes')).id })) as { content: string }).content).toContain('# Release notes\n');
  await mode('Preview').tap();
});

test('the agent is one tap away: a message, its permission, and what was typed is kept', async () => {
  await part(/^Agent/).tap();
  await firstBox().tap();
  await page.keyboard.type('Please check the links');
  await page.keyboard.press('Enter');
  await page.keyboard.type('and the table');
  await expect(firstBox()).toHaveValue('Please check the links\nand the table');
  await atBothSizes('Release notes', 'agent-new', agentPanel());
  await expectFieldText(agentPanel());
  for (const size of [KEYBOARD, PHONE]) {
    await page.setViewportSize(size);
    await expectTappable(firstBox());
    await expectTappable(agentPanel().getByRole('button', { name: 'Start the agent' }));
    await phoneShot(page, AREA, 'agent-new');
  }
  await part(/^Doc/).tap();
  await expect(page.getByRole('region', { name: 'Preview of Release notes' })).toBeVisible();
  await part(/^Agent/).tap();
  await expect(firstBox()).toHaveValue('Please check the links\nand the table');
  await agentPanel().getByRole('button', { name: 'Start the agent' }).tap();

  const allow = prompt().getByRole('button', { name: /^Allow once/ });
  await expect(allow).toBeVisible();
  await box().tap();
  await page.keyboard.type('Then tell me');
  await part(/^Doc/).tap();
  await expect(page.getByTestId('agent-needs-you')).toBeVisible();
  await expect(part(/needs you/)).toHaveCount(1);
  await phoneShot(page, AREA, 'doc-agent-waits');
  await part(/^Agent/).tap();
  await expect(box()).toHaveValue('Then tell me');
  await atBothSizes('Release notes', 'agent-permission', agentPanel());
  // The keyboard opens for a field; the bottom bar makes room for it.
  await box().tap();
  for (const size of [KEYBOARD, PHONE]) {
    await page.setViewportSize(size);
    await expectTappable(allow);
    await expectTappable(agentPanel().getByRole('button', { name: 'Send', exact: true }));
    await expectTappable(box());
    await phoneShot(page, AREA, 'agent-permission');
  }

  // From the grid: an artifact whose agent waits opens on the question.
  await back().tap();
  await grid().locator('button[aria-pressed]').filter({ hasText: 'Release notes' }).tap();
  await expectTappable(allow);
  await expect(box()).toHaveValue('Then tell me');
  await allow.tap();
  await expect(prompt()).toHaveCount(0);
  await expect(agentPanel().getByText('The links work.').first()).toBeVisible();
  await expect(page.getByTestId('agent-needs-you')).toHaveCount(0);
  await agentPanel().getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(box()).toHaveValue('');
  await expect(agentPanel().getByText('Done.').first()).toBeVisible();
  await atBothSizes('Release notes', 'agent', agentPanel());
  await part(/^Doc/).tap();
  await expect(page.getByRole('region', { name: 'Preview of Release notes' })).toBeVisible();
});

test('conversations are closed without hovering', async () => {
  await part(/^Agent/).tap();
  const tabs = agentPanel().getByRole('tablist', { name: 'Conversations' });
  await agentPanel().getByRole('button', { name: 'New conversation' }).tap();
  const end = agentPanel().getByRole('button', { name: /^End / });
  await expect(end).toHaveCSS('opacity', '1');
  await expectFingerSize(end);
  await phoneShot(page, AREA, 'conversations');
  await end.tap();
  await expect(end).toHaveCount(0);
  await expect(tabs).toHaveCount(0);
});

test('a design opens at the full width, its files are a sheet, and versions are compared as an overlay', async () => {
  // A page of its own with one device pixel per CSS pixel: Chromium's emulation of a denser screen lays a frame from
  // another origin out at half its size, which a real phone does not.
  const dense = page;
  const context = await page.context().browser()!.newContext({ ...DEVICE, deviceScaleFactor: 1 });
  page = await context.newPage();
  await page.goto(ctx.url);
  await open('Pricing page');
  await expect(part(/^Design$/)).toBeChecked();
  const frame = page.locator('main iframe').first();
  await expect.poll(() => frame.contentFrame().locator('body').evaluate(() => window.innerWidth)).toBe(await room());
  await expect(frame.contentFrame().getByRole('heading', { name: 'Plans and pricing' })).toBeVisible();
  await atBothSizes('Pricing page', 'design', frame);

  await page.getByRole('main').getByRole('button', { name: 'Files', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Files' });
  await phoneShot(page, AREA, 'files');
  await expectFingerSize(sheet.getByRole('button', { name: /site\.css/ }));
  await sheet.getByRole('button', { name: /site\.css/ }).tap();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('artifact-source-editor')).toContainText('margin');
  await expectInReach(view('Pricing page'));
  await phoneShot(page, AREA, 'file');
  await page.getByRole('main').getByRole('button', { name: 'Files', exact: true }).tap();
  await sheet.getByRole('button', { name: /index\.html/ }).tap();

  await mode('Compare').tap();
  await expect(page.getByRole('radio', { name: 'Overlay' })).toBeChecked();
  const divider = page.getByRole('slider', { name: 'Overlay divider' });
  const stage = page.locator('[data-layout="overlay"]');
  await atBothSizes('Pricing page', 'compare-design', stage);
  expect((await stage.boundingBox())!.height).toBeGreaterThan(300);
  const at = await middleOf(divider);
  // Held at the end: Chromium gives the next tap to a drag that ends at speed.
  await touch(page, at, { path: [30, 60, 90].map((d) => ({ x: at.x + d, y: at.y })), holdMs: 300 });
  expect(Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(60);
  await context.close();
  page = dense;
});

test('a shape is drawn on a whiteboard with a finger and saved', async () => {
  await open('Whiteboard sketch');
  await expect(part(/^Whiteboard$/)).toBeChecked();
  const canvas = page.locator('.oide-whiteboard canvas').last();
  await expect(canvas).toBeVisible();
  await page.getByTestId('toolbar-rectangle').locator('..').tap();
  const middle = await middleOf(canvas);
  await touch(page, { x: middle.x - 80, y: middle.y - 60 }, { path: Array.from({ length: 10 }, (_, i) => ({ x: middle.x - 80 + (i + 1) * 15, y: middle.y - 60 + (i + 1) * 11 })) });
  await expectTappable(save());
  for (const size of [SMALL_PHONE, PHONE]) {
    await page.setViewportSize(size);
    await expect.poll(async () => (await page.locator('.oide-whiteboard').boundingBox())!.width - (await room())).toBeGreaterThanOrEqual(-2);
    await expectTappable(save());
    await expectInReach(page.getByTestId('artifact-header'));
    await phoneShot(page, AREA, 'whiteboard');
  }
  await save().tap();
  await expect.poll(async () => (await meta('Whiteboard sketch')).version).toBe(2);
  const saved = JSON.parse(((await invoke('artifacts.get', { id: (await meta('Whiteboard sketch')).id })) as { content: string }).content) as { elements: Array<{ type: string }> };
  expect(saved.elements.map((e) => e.type)).toEqual(['rectangle']);
});

test('a research record: a link to its waiting agent shows the question first; its buttons are in More', async () => {
  await back().tap();
  await invoke('artifacts.startResearch', { question: QUESTION, projectId, title: 'Phone research', source: 'artifacts' });
  const mark = primaryNav(page).getByRole('button', { name: /needs? you/i });
  await mark.tap();
  await expect(view('Phone research')).toBeVisible();
  const form = agentPanel().getByRole('form', { name: 'Question from the agent' });
  await expect(form.getByText(ASKED)).toBeInViewport();
  await expect(part(/^Agent/)).toBeChecked();
  await atBothSizes('Phone research', 'research-question', agentPanel());

  await part(/^Record$/).tap();
  const strip = page.getByRole('group', { name: 'Research', exact: true });
  await expect(strip).toContainText('The research agent has a question for you');
  await atBothSizes('Phone research', 'research', page.getByRole('region', { name: 'Preview of Phone research' }));
  await expect(page.getByRole('button', { name: /^Plan cards/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Phone research' }).tap();
  for (const name of [/^Plan cards/, /^Create design/, /^Write doc/, /^Rename/, /^Delete/]) await expect(page.getByRole('menuitem', { name })).toBeVisible();
  await phoneShot(page, AREA, 'research-more');
  await page.keyboard.press('Escape');
  await strip.getByRole('button', { name: 'Answer' }).tap();
  await expect(form.getByRole('radio').first()).toBeFocused();
  await form.getByText('Small ones').tap();
  await form.getByRole('button', { name: 'Send answer' }).tap();
  await expect(form).toHaveCount(0);
});

test('a wide window keeps the panel beside the artifact as it was left', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open('Release notes');
  await expect(agentPanel()).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Part of the artifact' })).toHaveCount(0);
  await expect(save()).toBeDisabled();
  await agentPanel().getByRole('button', { name: 'Hide the agent panel' }).tap();
  await page.setViewportSize(PHONE);
  await part(/^Agent/).tap();
  await expect(agentPanel()).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('button', { name: 'Show the agent panel' })).toBeVisible();
  await expect(agentPanel()).toHaveCount(0);
});

test('no console errors', () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy|unload is not allowed/.test(m))).toEqual([]);
});
