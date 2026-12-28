import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Writing to an agent and answering it from a phone (wiki screen-focus.md › On a phone), on the built web server in a
 * real browser with touch: the message box, a photo from the device, Sketch, the slash menu, the artifact picker, a
 * permission and a question. The fake CLI's `script` scenario asks; its record shows what reached the agent.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'focus';
const TITLE = 'Phone agent';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

const COMMAND = Array.from({ length: 40 }, (_, i) => `echo "step ${i + 1} of a long command"`).join(' &&\n');
const QUESTION = 'Which colour should the button have?';
const OPTIONS = [
  { label: 'Green', description: 'As the running mark' },
  { label: 'Amber', description: 'As whatever waits for you, with a longer line that has to wrap on a phone' },
  { label: 'Blue', description: 'As a review' },
  { label: 'Red', description: 'As an error' },
];

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;
let record: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const box = () => page.getByRole('combobox', { name: 'Message this agent' });
const tools = () => page.getByRole('group', { name: 'Message tools' });
const send = () => page.getByRole('button', { name: 'Send', exact: true });
const tray = () => page.getByRole('list', { name: 'Attachments' });
const prompt = () => page.getByRole('group', { name: 'Permission request' });

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-focus-');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-files-'));
  record = join(files, 'stdin.jsonl');
  const script = join(files, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({
      turns: [
        { has: 'run the long one', calls: [{ tool: 'Bash', input: { command: COMMAND, description: 'Many steps' } }], say: 'It ran.' },
        { has: 'ask me', calls: [{ tool: 'AskUserQuestion', input: { questions: [{ question: QUESTION, header: 'Colour', multiSelect: false, options: OPTIONS }] } }], say: 'Thanks.' },
      ],
      otherwise: 'Noted.',
    }),
  );
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const project = (await opened) as { id: string };
  // Extra CLI flags ask the person first (SEC-07).
  const flags = ['--fake-scenario script', `--fake-script ${script}`, `--fake-record ${record}`].join(' ').split('\\').join('/');
  const saved = invoke('settings.update', { patch: { claude: { extraFlags: flags } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await saved;
  for (const title of ['Main window', 'Manifest RFC']) await invoke('artifacts.create', { title, kind: 'doc', projectId: project.id, location: 'app-data' });
  const [agent] = (await invoke('agents.spawn', { projectId: project.id, title: TITLE, goal: 'Say hello', mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  await expect
    .poll(async () => ((await invoke('agents.list')) as Array<{ id: string; status: string }>).find((a) => a.id === agent!.id)?.status, { timeout: 30_000 })
    .toBe('turn-ended');
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();
  await page.getByRole('main').getByRole('button', { name: new RegExp(TITLE) }).first().tap();
  await expect(box()).toBeEnabled();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** The messages that reached the CLI, as it read them. */
const received = (): string[] =>
  !existsSync(record)
    ? []
    : readFileSync(record, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { stdin?: { type?: string; message?: { content?: unknown } } })
        .filter((r) => r.stdin?.type === 'user')
        .map((r) => JSON.stringify(r.stdin!.message?.content));

/** Lies wholly inside the window, and nothing (a toast, the message box) lies on its middle. */
async function expectTappable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  const uncovered = () =>
    control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
  // Polled: the page takes a moment to follow a new window size.
  await expect.poll(uncovered, { message: `${control} is not covered` }).toBe(true);
}

/** Taps Photo from this device and picks these in the browser's own file dialog. */
async function pickPhotos(...picked: Array<{ name: string; mimeType: string; buffer: Buffer }>): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await tools().getByRole('button', { name: 'Photo from this device' }).tap();
  const dialog = await chooser;
  expect(dialog.isMultiple()).toBe(true);
  await dialog.setFiles(picked);
}

test.beforeEach(() => page.setViewportSize(PHONE));

test('the message box has a row of its own, and Send is in view, also with the keyboard open', async () => {
  for (const size of [PHONE, SMALL_PHONE, KEYBOARD, { ...KEYBOARD, width: 360 }]) {
    await page.setViewportSize(size);
    const width = await box().evaluate((el) => el.getBoundingClientRect().width);
    expect(width, `message box at ${size.width}px`).toBeGreaterThanOrEqual(300);
    // The page takes a moment to follow the window.
    await expect.poll(async () => {
      const [field, row] = [(await box().boundingBox())!, (await tools().boundingBox())!];
      return row.y >= field.y + field.height && row.y + row.height <= size.height;
    }).toBe(true);
    // The whole placeholder shows, also where it wraps.
    await expect.poll(() => box().evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    for (const b of await tools().getByRole('button').all()) {
      await expectTappable(b);
      await expectFingerSize(b);
    }
    await expectInReach(tools());
    await expectFieldText(page);
    await phoneShot(page, AREA, 'empty');
  }
});

test('Enter adds a line and sends nothing; the Send button sends', async () => {
  const before = received().length;
  await box().tap();
  const one = (await box().boundingBox())!.height;
  await page.keyboard.type('First line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Third line');
  await expect(box()).toHaveValue('First line\nSecond line\nThird line');
  expect((await box().boundingBox())!.height).toBeGreaterThan(one + 30);
  expect(received()).toHaveLength(before);
  await phoneShot(page, AREA, 'three-lines');
  // The keyboard opens: a long text scrolls in the box, and Send stays.
  await page.setViewportSize(KEYBOARD);
  await expectTappable(send());
  await phoneShot(page, AREA, 'three-lines');
  await box().fill(Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n'));
  await expectTappable(send());
  expect((await box().boundingBox())!.height).toBeLessThanOrEqual(KEYBOARD.height * 0.3 + 1);
  await box().fill('First line\nSecond line\nThird line');
  await send().tap();
  await expect(box()).toHaveValue('');
  await expect.poll(() => received().length).toBe(before + 1);
  expect(received().at(-1)).toContain('First line\\nSecond line\\nThird line');
});

test('a photo from the device is attached and reaches the agent; what cannot be attached says why', async () => {
  await pickPhotos({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(page.getByRole('alert').filter({ hasText: 'notes.txt: only PNG, JPEG, GIF and WebP images can be attached.' })).toBeVisible();
  await pickPhotos({ name: 'holiday.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
  await expect(page.getByRole('alert').filter({ hasText: 'holiday.png: images can be at most 5.0 MB (this one is 5.0 MB).' })).toBeVisible();
  await phoneShot(page, AREA, 'attachment-refused');
  await expect(tray()).toHaveCount(0);

  const png = Buffer.from(PNG_B64, 'base64');
  await pickPhotos({ name: 'desk.png', mimeType: 'image/png', buffer: png });
  await expect(tray()).toContainText('desk.png');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectFingerSize(tray().getByRole('button', { name: 'Remove desk.png' }));
  await phoneShot(page, AREA, 'attachments');
  await box().fill('What is on my desk?');
  await send().tap();
  await expect(tray()).toHaveCount(0);
  await expect.poll(() => received().at(-1)).toContain('What is on my desk?');
  expect(JSON.parse(received().at(-1)!)).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } },
    { type: 'text', text: 'What is on my desk?' },
  ]);
  await expect(page.getByRole('button', { name: 'Open desk.png' })).toBeVisible();
});

test('a sketch is drawn with a finger, attached and closed at 360px', async () => {
  await page.setViewportSize(SMALL_PHONE);
  const sketch = page.getByRole('dialog', { name: 'Sketch', exact: true });
  await tools().getByRole('button', { name: 'Sketch' }).tap();
  await expect(sketch.locator('canvas').first()).toBeVisible({ timeout: 20_000 });
  for (const size of [KEYBOARD, PHONE, SMALL_PHONE]) {
    await page.setViewportSize(size);
    await expect.poll(() => sketch.boundingBox()).toEqual({ x: 0, y: 0, ...size });
    for (const name of [/^Close$/, /^Cancel$/, /^Attach sketch/]) {
      await expect(sketch.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
      await expectFingerSize(sketch.getByRole('button', { name }));
    }
    // Excalidraw's toolbar: ten tools and the menu of more.
    const toolbar = sketch.locator('.App-toolbar--mobile').locator('.ToolIcon__icon, .App-toolbar__extra-tools-trigger');
    await expect(toolbar).toHaveCount(11);
    for (const tool of await toolbar.all()) await expect(tool).toBeInViewport({ ratio: 1 });
  }
  // Nothing drawn: Close closes at once.
  await sketch.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(sketch).toHaveCount(0);

  await tools().getByRole('button', { name: 'Sketch' }).tap();
  await expect(sketch.locator('canvas').first()).toBeVisible();
  // No tool is picked first: a new sketch opens with the pen.
  await expect(sketch.getByTestId('toolbar-freedraw')).toBeChecked();
  const middle = await middleOf(sketch.locator('canvas').first());
  const from = { x: middle.x - 80, y: middle.y - 60 };
  await touch(page, from, { path: Array.from({ length: 10 }, (_, i) => ({ x: from.x + (i + 1) * 15, y: from.y + (i + 1) * 11 })) });
  const attach = sketch.getByRole('button', { name: /^Attach sketch/ });
  await expect(attach).toBeEnabled();
  await phoneShot(page, AREA, 'sketch');
  // Esc on a tablet's keyboard: the pen it opened with is nothing to cancel, so it asks at once.
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Discard this sketch?' }).getByRole('button', { name: 'Keep drawing' }).tap();
  await page.setViewportSize(PHONE);
  await phoneShot(page, AREA, 'sketch');
  await attach.tap();
  await expect(sketch).toHaveCount(0);
  await expect(tray()).toContainText('sketch.png');
  // The picture is the stroke: a dark line on white, from corner to corner, so through the middle.
  const picture = tray().getByRole('button', { name: 'Edit sketch.png' }).locator('img');
  await expect(picture).toHaveAttribute('src', /^data:image\/png;base64,/);
  const pixels = await picture.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const near = 20;
    const d = g.getImageData(c.width / 2 - near, c.height / 2 - near, near * 2, near * 2).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 80 && d[i + 1]! < 80 && d[i + 2]! < 80) dark++;
    return { width: c.width, height: c.height, corner: [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)], dark };
  });
  expect(pixels.width).toBeGreaterThan(150);
  expect(pixels.height).toBeGreaterThan(110);
  expect(pixels.corner).toEqual([255, 255, 255]);
  expect(pixels.dark).toBeGreaterThan(20);
  await tray().getByRole('button', { name: 'Remove sketch.png' }).tap();
});

test('a slash command and artifacts are picked by tapping, above the keyboard', async () => {
  for (const size of [PHONE, KEYBOARD]) {
    await page.setViewportSize(size);
    await box().tap();
    await page.keyboard.type('/');
    const list = page.getByRole('listbox', { name: 'Commands' });
    const rows = list.getByRole('option');
    await expectFingerSize(rows.first());
    await expectInReach(page.getByRole('main'));
    const wide = (await list.boundingBox())!;
    expect(wide.width).toBeGreaterThanOrEqual(300);
    // Under the top bar, and over the message box.
    expect(wide.y).toBeGreaterThanOrEqual(44);
    expect(wide.y + wide.height).toBeLessThanOrEqual((await box().boundingBox())!.y);
    await phoneShot(page, AREA, 'slash-menu');
    const row = rows.last();
    const name = /^\/\S+/.exec((await row.getAttribute('title'))!)![0];
    await row.tap();
    await expect(box()).toHaveValue(`${name} `);
    await expect(list).toHaveCount(0);
    await box().fill('');

    await tools().getByRole('button', { name: 'Attach artifact' }).tap();
    const picker = page.getByRole('dialog', { name: 'Attach artifacts' });
    await expect(picker.getByRole('option')).toHaveCount(2);
    // No field takes the focus: it would open the keyboard over the list.
    await expect(picker).toBeFocused();
    await expectInReach(picker);
    expect((await picker.boundingBox())!.width).toBeGreaterThanOrEqual(300);
    await expect(picker).toBeInViewport({ ratio: 1 });
    for (const c of [picker.getByRole('option').first(), ...(await picker.getByRole('button').all())]) await expectFingerSize(c);
    await picker.getByRole('option', { name: /Main window/ }).tap();
    await phoneShot(page, AREA, 'artifact-picker');
    await picker.getByRole('button', { name: 'Attach 1' }).tap();
    await page.getByRole('button', { name: 'Remove Main window' }).tap();
    await expect(page.getByRole('list', { name: 'Attached artifacts' })).toHaveCount(0);
  }
});

test('a permission: the buttons stay in view while the long command scrolls, and a tap answers', async () => {
  await box().fill('run the long one');
  await send().tap();
  const command = prompt().getByLabel('What it asks for');
  const buttons = [/^Allow once/, /^Deny/, /^Always in/].map((name) => prompt().getByRole('button', { name }));
  for (const size of [PHONE, SMALL_PHONE, KEYBOARD]) {
    await page.setViewportSize(size);
    for (const b of buttons) {
      await expect(b).toBeInViewport({ ratio: 1 });
      await expectFingerSize(b);
    }
    await expectInReach(prompt());
    const at = await middleOf(command);
    await touch(page, at, { path: [10, 20, 30, 40, 50, 60].map((d) => ({ x: at.x, y: at.y - d })) });
    await expect.poll(() => command.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    for (const b of buttons) await expect(b).toBeInViewport({ ratio: 1 });
    await expectTappable(send());
    await phoneShot(page, AREA, 'permission');
    await command.evaluate((el) => el.scrollTo(0, 0));
  }
  await expectTappable(buttons[0]!);
  await buttons[0]!.tap();
  await expect(prompt()).toHaveCount(0);
  await expect(page.getByText('It ran.').first()).toBeVisible();
});

test('a question is answered by tapping an option, and with an answer of one\'s own', async () => {
  const form = page.getByRole('form', { name: 'Question from the agent' });
  const sendAnswer = form.getByRole('button', { name: 'Send answer' });
  /** Taps Send answer and returns the answer the page sent. */
  const answer = async () => {
    const sent = page.waitForRequest((q) => q.url().endsWith('/_oide/invoke') && (q.postData() ?? '').includes('agents.answerPermission'));
    await sendAnswer.tap();
    const body = (await sent).postDataJSON() as { input: { answer: { behavior: string; updatedInput?: { answers: Record<string, string> } } } };
    await expect(form).toHaveCount(0);
    return body.input.answer;
  };
  await box().fill('ask me');
  await send().tap();
  await expect(form.getByRole('radio')).toHaveCount(4);
  for (const o of OPTIONS) expect((await form.locator('label').filter({ hasText: o.label }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectFingerSize(form.getByLabel('Other'));
  await expectFieldText(form);
  await expectInReach(form);
  await form.getByText('Amber').tap();
  await expect(form.getByRole('radio', { name: /Amber/ })).toBeChecked();
  await expectTappable(sendAnswer);
  await phoneShot(page, AREA, 'question');
  expect(await answer()).toMatchObject({ behavior: 'allow', updatedInput: { answers: { [QUESTION]: 'Amber' } } });
  await expect(page.getByRole('region', { name: 'Transcript' }).getByText('Thanks.')).toBeVisible();

  await box().fill('ask me again');
  await send().tap();
  await form.getByLabel('Other').tap();
  await page.setViewportSize(KEYBOARD);
  await page.keyboard.type('Purple');
  await expectTappable(form.getByLabel('Other'));
  await expectTappable(sendAnswer);
  await phoneShot(page, AREA, 'question-other');
  expect(await answer()).toMatchObject({ behavior: 'allow', updatedInput: { answers: { [QUESTION]: 'Purple' } } });
});

test('no console errors', () => {
  // Excalidraw listens to `unload` whenever it opens (Sketch), which Chrome refuses.
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy|unload is not allowed/.test(m))).toEqual([]);
});
