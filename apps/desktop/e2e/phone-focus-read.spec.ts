import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { invoker, makeLineRepo } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Reading and steering an agent on a phone (wiki screen-focus.md › Reading and steering on a phone), on the built web
 * server in a real browser with touch: the header's one action and More for each state, Find in transcript, a message's
 * "…", a comment on the plan, the agent list, the inspector, and wide content that scrolls inside itself.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const SIZES = [PHONE, SMALL_PHONE];
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'focus-read';

const LONG = 'packages/agent-core/src/supervisor/transcript/very-long-folder-name/another-very-long-folder-name/file-with-a-long-name.test.ts';
const WIDE = [
  'The **parser** is done. The needle is here.',
  '',
  '| File | What changed | Tests | Owner |',
  '| --- | --- | --- | --- |',
  `| \`${LONG}\` | Reads the new header and keeps the old one | Passed | Parser team |`,
  '| README.md | A line on the header | None | Docs |',
  '',
  '```ts',
  `import { readTranscript, writeTranscript, type TranscriptOptions } from '../../../${LONG}';`,
  '```',
  '',
  `See ${LONG} and \`${LONG}\`.`,
].join('\n');
const PLAN = ['# Plan', '', 'Add the parser first.', '', ...Array.from({ length: 24 }, (_, i) => `${i + 1}. Step ${i + 1}: move one more reader to the new header and run its tests`), '', 'Ship it behind a setting.'].join('\n');

type Agent = { id: string; status: string; title: string; planText?: string; branch?: string };

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;
let projectId: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const agents = async () => (await invoke('agents.list')) as Agent[];
const main = () => page.getByRole('main');
const more = () => main().getByRole('button', { name: 'More actions' });
const menu = () => page.getByRole('menu', { name: 'More actions' });
const item = (name: string | RegExp) => menu().getByRole('menuitem', { name });
const transcript = () => page.getByRole('region', { name: 'Transcript' });
const inspector = () => page.getByRole('complementary', { name: 'Inspector' });

async function spawn(title: string, goal: string, until: string, mode = 'default'): Promise<string> {
  const [agent] = (await invoke('agents.spawn', { projectId, title, goal, mode, strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Agent[];
  await waitFor(agent!.id, until);
  return agent!.id;
}
const waitFor = (id: string, status: string) => expect.poll(async () => (await agents()).find((a) => a.id === id)?.status, { timeout: 30_000 }).toBe(status);

/** Opens an agent through the agent list, as a person goes from one to the next. */
async function openAgent(title: string): Promise<void> {
  const row = page.locator('[data-agent-id]').filter({ hasText: title }).first();
  // In Focus its own Agents button opens the list; the bar's goes to the Agents screen.
  const back = main().getByRole('button', { name: 'Agents', exact: true });
  await ((await back.count()) ? back : page.getByRole('navigation').first().getByRole('button', { name: 'Agents', exact: true })).tap();
  await row.tap();
  await expect(main().getByRole('heading', { level: 1, name: title })).toBeVisible();
}

/** The page does not scroll sideways, and neither do the session nor the transcript. */
async function expectNoSideways(): Promise<void> {
  const wide = await page.evaluate(() =>
    [document.documentElement, document.querySelector('main')!, document.querySelector('[role="region"][aria-label^="Transcript"]')!]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName} ${el.scrollWidth} > ${el.clientWidth}`),
  );
  expect(wide, 'boxes that scroll sideways').toEqual([]);
}

/** Closes what the app said meanwhile, for a picture of the screen under it. */
async function closeToasts(): Promise<void> {
  const close = page.getByRole('button', { name: /^Dismiss/ });
  while (await close.count()) await close.first().tap();
}

async function shot(name: string): Promise<void> {
  await closeToasts();
  await phoneShot(page, AREA, name);
}

/** The header at both sizes: `action` (or none) beside More, and More with exactly these items, each in reach of a finger. */
async function expectHeader(name: string, action: string | null, items: string[]): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    // The page takes a moment to follow the window.
    await expect(() => expectInReach(main())).toPass({ timeout: 5_000 });
    if (action) {
      const button = main().getByRole('button', { name: action, exact: true }).first();
      await expect(button).toBeInViewport({ ratio: 1 });
      await expectFingerSize(button);
    }
    await expect(more()).toBeInViewport({ ratio: 1 });
    await expectFingerSize(more());
    await shot(name);
    await more().tap();
    const labels = menu().getByRole('menuitem').locator('span:nth-of-type(1)');
    await expect(labels).toHaveText(items);
    for (const i of await menu().getByRole('menuitem').all()) await expectFingerSize(i);
    await expectInReach(menu());
    await menu().evaluate((el) => el.scrollTo(0, 0));
    await shot(`${name}-more`);
    await page.keyboard.press('Escape');
    await expect(menu()).toHaveCount(0);
  }
}

test.beforeAll(async () => {
  // Its folder's name is the project's: 40 letters, with the six that are added.
  repo = makeLineRepo('oide-e2e-phone-read-a-long-project');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-read-files-'));
  const script = join(files, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({
      turns: [
        { has: 'make it wide', calls: [{ tool: 'Bash', input: { command: `cat ${LONG}`, description: 'Read a file' } }], say: WIDE },
        { has: 'plan it', calls: [{ tool: 'ExitPlanMode', input: { plan: PLAN } }], say: 'Thanks for the comments.' },
      ],
      otherwise: 'Another needle.',
    }),
  );
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(15_000);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  projectId = ((await opened) as { id: string }).id;
  // Extra CLI flags ask the person first (SEC-07).
  const flags = ['--fake-scenario script', `--fake-script ${script}`].join(' ').split('\\').join('/');
  const saved = invoke('settings.update', { patch: { claude: { extraFlags: flags } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await saved;
  const wide = await spawn('Reads the new header everywhere and keeps the old one for a while', 'make it wide', 'needs-permission');
  const ask = ((await agents()).find((a) => a.id === wide) as unknown as { pendingPermission: { requestId: string } }).pendingPermission;
  await invoke('agents.answerPermission', { agentId: wide, answer: { requestId: ask.requestId, behavior: 'allow' } });
  await waitFor(wide, 'turn-ended');
  await page.getByRole('navigation').first().getByRole('button', { name: 'Agents', exact: true }).tap();
  await main().getByRole('button', { name: /^Reads the new header/ }).first().tap();
  await expect(transcript()).toBeVisible();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const COPIES = ['Copy transcript as Markdown', 'Copy branch name', 'Copy worktree path', 'Reveal worktree folder', 'Open worktree in Files'];

test('wide code and tables scroll inside themselves', async () => {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(transcript().getByRole('table')).toBeVisible();
    await expectNoSideways();
    for (const box of [transcript().getByRole('table'), transcript().locator('.oide-md pre')]) {
      expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
    }
    await shot('wide-content');
  }
});

test('beside a long project name the branch is not in the header but in Inspector › Details, in full', async () => {
  const project = basename(repo);
  expect(project).toHaveLength(40);
  const { branch } = (await agents())[0]!;
  expect(branch).toBeTruthy();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(main().getByTitle(project, { exact: true })).toBeVisible();
    await expect(main().getByTitle(/^worktree /)).toBeHidden();
    await shot('long-project');
    await more().tap();
    await item('Inspector').tap();
    const row = inspector().getByText(branch!, { exact: true });
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await row.evaluate((el) => el.closest('dl')!.scrollWidth <= el.closest('dl')!.clientWidth)).toBe(true);
    await shot('inspector-branch');
    await inspector().getByRole('button', { name: 'Close the inspector' }).tap();
  }
});

test('Find in transcript opens from More and goes to the next hit by tapping', async () => {
  await invoke('agents.send', { agentId: (await agents())[0]!.id, message: { kind: 'text', text: 'And the needle again' } });
  await expect(transcript().getByText('Another needle.')).toBeVisible();
  const bar = page.getByRole('search', { name: 'Find in transcript' });
  const box = page.getByRole('combobox', { name: 'Message this agent' });
  const latest = main().getByRole('button', { name: 'Jump to latest' });
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await box.fill(`Not sent yet (${size.width})`);
    await more().tap();
    await item('Find in transcript').tap();
    await expect(bar.getByRole('textbox')).toBeFocused();
    await page.keyboard.type('needle');
    await expect(bar).toContainText(/\d of 3/);
    const before = await bar.locator('[aria-live]').textContent();
    await bar.getByRole('button', { name: 'Next match' }).tap();
    await expect(bar.locator('[aria-live]')).not.toHaveText(before!);
    await bar.getByRole('button', { name: 'Previous match' }).tap();
    await expect(bar.locator('[aria-live]')).toHaveText(before!);
    for (const b of await bar.getByRole('button').all()) await expectFingerSize(b);
    await expectFieldText(bar);
    await expectInReach(bar);
    await shot('find');
    // With the keyboard open the bar and the match under it have the window: no message box and no "Jump to latest".
    await page.setViewportSize({ ...KEYBOARD, width: size.width });
    const room = async () => {
      const { y, height } = (await transcript().boundingBox())!;
      return Math.min(y + height, KEYBOARD.height) - y;
    };
    await expect.poll(room, { message: 'transcript in view under the bar' }).toBeGreaterThan(200);
    await bar.getByRole('button', { name: 'Next match' }).tap();
    await expect(bar.getByRole('textbox')).toBeInViewport({ ratio: 1 });
    expect(await room()).toBeGreaterThan(200);
    await expect(box).toBeHidden();
    await expect(latest).toBeHidden();
    await shot('find-keyboard');
    await bar.getByRole('button', { name: 'Close find' }).tap();
    await expect(bar).toHaveCount(0);
    await expect(box).toBeInViewport({ ratio: 1 });
    await expect(box).toHaveValue(`Not sent yet (${size.width})`);
    await expect(latest).toBeVisible();
    await box.fill('');
  }
});

test('the "…" of a message copies its text and puts it in the composer', async () => {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await transcript().evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const mine = transcript().getByRole('button', { name: 'Actions for your message' }).last();
    await expectFingerSize(mine);
    await mine.tap();
    const actions = page.getByRole('menu', { name: 'Actions for your message' });
    await expect(actions.getByRole('menuitem')).toHaveText(['Copy text', 'Copy as Markdown', 'Put in composer']);
    await expectInReach(actions);
    await shot('message-menu');
    await actions.getByRole('menuitem', { name: 'Copy text' }).tap();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('And the needle again');
  }
  await transcript().getByRole('button', { name: 'Actions for this message' }).last().tap();
  await page.getByRole('menuitem', { name: 'Copy text' }).tap();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Another needle.');
  await transcript().getByRole('button', { name: 'Actions for your message' }).last().tap();
  await page.getByRole('menuitem', { name: 'Put in composer' }).tap();
  const box = page.getByRole('combobox', { name: 'Message this agent' });
  await expect(box).toHaveValue('And the needle again');
  await box.fill('');
});

test('text selected in the plan by touch offers Comment, and the comment is sent', async () => {
  const id = await spawn('Plans the parser', 'plan it', 'needs-permission', 'plan');
  await openAgent('Plans the parser');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await more().tap();
    await item('Inspector').tap();
    await expect(inspector()).toBeVisible();
    // Headless Chromium has no selection handles: the selection grows here as they grow it, without a mouse.
    const line = inspector().getByText('Add the parser first.');
    await line.scrollIntoViewIfNeeded();
    const word = await line.evaluate(async (el) => {
      const text = el.firstChild!;
      for (const end of [10, 12, 14]) {
        window.getSelection()!.setBaseAndExtent(text, 8, text, end);
        await new Promise((r) => setTimeout(r, 60));
      }
      const b = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    });
    const comment = inspector().getByRole('button', { name: 'Comment', exact: true });
    await expect(comment).toBeInViewport({ ratio: 1 });
    await expectFingerSize(comment);
    // Away from the selection, where the phone draws its own menu.
    expect((await middleOf(comment)).y - word.y).toBeGreaterThan(150);
    await shot('plan-selected');
    await comment.tap();
    const form = page.getByRole('dialog', { name: 'Comment on the plan' });
    await expect(form.getByRole('textbox')).toBeFocused();
    await form.getByRole('textbox').fill(`Reuse the tokenizer (${size.width})`);
    await expectFieldText(form);
    await expectInReach(form);
    await shot('plan-comment');
    await form.getByRole('button', { name: 'Add comment' }).tap();
    await expect(form).toHaveCount(0);
    await inspector().getByRole('button', { name: 'Close the inspector' }).tap();
  }
  await more().tap();
  await item('Inspector').tap();
  const send = inspector().getByRole('button', { name: 'Send 2 comments' });
  await send.scrollIntoViewIfNeeded();
  await shot('plan-comments-send');
  const sent = page.waitForRequest((q) => q.url().endsWith('/_oide/invoke') && (q.postData() ?? '').includes('plan-feedback'));
  await send.tap();
  expect(((await sent).postDataJSON() as { input: unknown }).input).toEqual({
    agentId: id,
    message: { kind: 'plan-feedback', comments: [PHONE, SMALL_PHONE].map((s) => ({ quote: 'parser', body: `Reuse the tokenizer (${s.width})` })) },
  });
  await expect(page.getByText('Sent 2 comments on the plan to the agent')).toBeVisible();
  await inspector().getByRole('button', { name: 'Close the inspector' }).tap();
});

test('the inspector and the agent list fill the phone, with rows for a finger and no key hints', async () => {
  await spawn('Helped by subagents', '[fake-scenario:subagents] go', 'turn-ended');
  await openAgent('Helped by subagents');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await more().tap();
    await item('Inspector').tap();
    await expect.poll(async () => (await inspector().boundingBox())!.width).toBe((await page.locator('main').boundingBox())!.width);
    // Its title and Close are one row of 44px, right above the tabs.
    const title = inspector().getByRole('heading', { name: 'Inspector', exact: true });
    const close = inspector().getByRole('button', { name: 'Close the inspector' });
    const head = title.locator('..');
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(head.getByRole('button', { name: 'Close the inspector' })).toBeInViewport({ ratio: 1 });
    const row = (await head.boundingBox())!;
    expect(row.height).toBeCloseTo(44, 0);
    expect((await middleOf(title)).y).toBeCloseTo((await middleOf(close)).y, 0);
    expect((await inspector().getByRole('tablist').boundingBox())!.y).toBeCloseTo(row.y + row.height, 0);
    for (const tab of ['Details', /^Subagents/, 'Changes', 'Artifacts']) {
      await inspector().getByRole('tab', { name: tab }).tap();
      await expectInReach(inspector());
      for (const b of await inspector().getByRole('button').all()) await expectFingerSize(b);
      await shot(`inspector-${String(tab).replace(/\W/g, '').toLowerCase()}`);
    }
    await expect(inspector().locator('kbd:visible')).toHaveCount(0);
    await inspector().getByRole('button', { name: 'Close the inspector' }).tap();

    await main().getByRole('button', { name: 'Agents', exact: true }).tap();
    const list = page.getByRole('complementary', { name: 'Other agents' });
    await expect(list).toBeVisible();
    for (const b of await list.getByRole('button').all()) await expectFingerSize(b);
    await expectInReach(list);
    await expect(list.locator('kbd:visible')).toHaveCount(0);
    await shot('agent-list');
    await list.getByRole('button', { name: 'Close the agent list' }).tap();
  }
});

test('a running agent: Stop, and everything else in More', async () => {
  const id = await spawn('Counts slowly', '[fake-scenario:slow] go', 'running');
  // About 10 s a turn: the second one starts when the first ends.
  await invoke('agents.send', { agentId: id, message: { kind: 'text', text: '[fake-scenario:slow] and again' } });
  await openAgent('Counts slowly');
  await expectHeader('running', 'Stop', ['Find in transcript', 'Inspector', 'Raw terminal', 'Pause', 'Compact…', 'Rename…', ...COPIES]);
  await main().getByRole('button', { name: 'Stop', exact: true }).tap();
  await waitFor(id, 'stopped');
});

test('a stopped agent: Resume', async () => {
  await expect(main().getByRole('button', { name: 'Resume', exact: true }).first()).toBeVisible();
  await expectHeader('stopped', 'Resume', ['Find in transcript', 'Inspector', 'Raw terminal', 'Compact…', 'Run again', 'Rename…', 'Archive', ...COPIES]);
});

test('a failed agent: Resume, and rename from More', async () => {
  await spawn('Crashes', '[fake-scenario:crash] go', 'error');
  // From the stopped agent on screen.
  await more().tap();
  await item('Next that needs you · 1').tap();
  await expect(main().getByRole('heading', { level: 1, name: 'Crashes' })).toBeVisible();
  await expectHeader('failed', 'Resume', ['Find in transcript', 'Inspector', 'Raw terminal', 'Compact…', 'Run again', 'Rename…', 'Archive', ...COPIES]);
  await more().tap();
  await item('Rename…').tap();
  await expect(main().getByRole('textbox', { name: 'Agent title' })).toBeFocused();
  await main().getByRole('textbox', { name: 'Agent title' }).fill('Crashed once');
  await page.keyboard.press('Enter');
  await expect(main().getByRole('heading', { level: 1, name: 'Crashed once' })).toBeVisible();
});

test('an archived agent: Unarchive, with Delete in More', async () => {
  await more().tap();
  await item('Archive').tap();
  await expect.poll(async () => (await agents()).some((a) => a.title === 'Crashed once')).toBe(false);
  await openArchived('Crashed once');
  await expectHeader('archived', 'Unarchive', ['Find in transcript', 'Inspector', 'Run again', 'Rename…', ...COPIES, 'Delete permanently…']);
});

async function openArchived(title: string): Promise<void> {
  await page.getByRole('navigation').first().getByRole('button', { name: 'Agents', exact: true }).tap();
  await page.getByText(/^Archived/).first().tap();
  // The archived rows of the Wall are not laid out for a phone yet: their Open link can lie outside the window.
  await page.getByRole('link', { name: `Open ${title}` }).dispatchEvent('click');
  await expect(main().getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test('no console errors', () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
