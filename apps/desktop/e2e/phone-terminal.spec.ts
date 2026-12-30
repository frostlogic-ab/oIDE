import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE } from './app';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Terminals on a phone (wiki phone.md › Terminals), on the built web server in a real browser with touch: the key bar's
 * bytes as a real program gets them, Ctrl, copy and paste with and without the clipboard, the size with the keyboard open,
 * swipes, the tabs, and a whole sign-in with a fake CLI.
 */

const PHONE = { width: 390, height: 844 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const LANDSCAPE = { width: 844, height: 390 };
const AREA = 'terminal';
const TITLE = 'Phone terminal';
/** A name that is not localhost: over plain HTTP the browser gives this page no clipboard. */
const PLAIN_HOST = 'phone.test';

/** Writes the bytes it gets to argv[2], as hex; `app` as argv[3] asks for application cursor keys, `mouse` for the mouse on the full screen. Ends on `q`. */
const RECORDER = `const { appendFileSync, writeFileSync } = require('node:fs');
const [file, mode] = process.argv.slice(2);
writeFileSync(file, '');
if (mode === 'app') process.stdout.write('\\x1b[?1h');
if (mode === 'mouse') process.stdout.write('\\x1b[?1049h\\x1b[?1000h\\x1b[?1006h');
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  appendFileSync(file, d.toString('hex') + '\\n');
  if (d.toString() !== 'q') return;
  process.stdout.write('\\x1b[?1l' + (mode === 'mouse' ? '\\x1b[?1006l\\x1b[?1000l\\x1b[?1049l' : ''));
  process.exit(0);
});
console.log('recording ' + (mode ?? 'normal'));
`;

const LINK = `https://claude.ai/oauth/authorize?code=true&client_id=fake&state=${'0123456789abcdef'.repeat(7)}`;
/**
 * A CLI that signs in as \`claude\` 2.1 draws it at 49 columns: a list to choose from with the arrows, a link it breaks at the
 * terminal's width itself, and a prompt for the code. With arguments (oIDE's own calls) it is the fake CLI.
 */
const SIGN_IN = `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args.length) process.exit(spawnSync(process.execPath, [${JSON.stringify(FAKE_CLAUDE)}, ...args], { stdio: 'inherit' }).status ?? 1);
const say = (s) => process.stdout.write(s);
const WAYS = ['Claude account with subscription', 'Anthropic Console account', '3rd-party platform'];
let picked = 0;
let code;
const list = () => say('\\x1b[2J\\x1b[H Select login method:\\r\\n\\r\\n' + WAYS.map((w, i) => (i === picked ? ' > ' : '   ') + (i + 1) + '. ' + w).join('\\r\\n') + '\\r\\n');
const link = () => {
  const url = ${JSON.stringify(LINK)};
  say('\\x1b[2J\\x1b[H Method: ' + WAYS[picked] + "\\r\\n Browser didn't open? Use the URL below:\\r\\n\\r\\n");
  for (let i = 0; i < url.length; i += process.stdout.columns) say(url.slice(i, i + process.stdout.columns) + '\\r\\n');
  say('\\r\\n Paste code here if prompted\\r\\n > ');
};
process.stdin.setRawMode(true);
process.stdout.on('resize', () => (code === undefined ? list() : link()));
process.stdin.on('data', (d) => {
  const s = d.toString();
  if (code === undefined) {
    if (s === '\\x1b[B') picked = Math.min(WAYS.length - 1, picked + 1);
    if (s === '\\x1b[A') picked = Math.max(0, picked - 1);
    if (s === '\\r') return (code = ''), link();
    return list();
  }
  if (s !== '\\r') return (code += s), say('*'.repeat(s.length));
  say('\\r\\n ' + (code === 'code-123#fake' ? 'Login successful' : 'Wrong code: ' + JSON.stringify(code)) + '\\r\\n');
});
list();
`;

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
test.skip(process.platform === 'win32', 'the fake CLI is a script with a #! line');

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const bar = (p = page) => p.getByRole('group', { name: 'Terminal keys' });
const key = (name: string, p = page) => bar(p).getByRole('button', { name, exact: true });
const screenOf = (p = page) => p.locator('.oide-term .xterm-screen');
/** The rows a person sees (xterm draws them as elements). */
const rows = (p = page) => p.locator('.oide-term .xterm-rows > div').allTextContents();
const shows = (text: string | RegExp, p = page) => expect.poll(async () => (await rows(p)).join('\n'), { message: `the terminal shows ${text}` }).toMatch(text);
const typing = (p = page) => p.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false);
const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

async function closeToasts(): Promise<void> {
  const close = page.getByRole('button', { name: /^Dismiss/ });
  while (await close.count()) await close.first().tap();
}

/** Types a command into the shell of the terminal on screen. */
async function run(command: string, p = page): Promise<void> {
  await screenOf(p).tap();
  await expect.poll(() => typing(p)).toBe(true);
  await p.keyboard.type(command);
  await p.keyboard.press('Enter');
}

/** Starts the recorder; the function waits until exactly these bytes, as text, reached it since the last call. */
async function record(mode = ''): Promise<(bytes: string | RegExp) => Promise<void>> {
  const file = join(files, `bytes-${Date.now()}.txt`);
  await run(`clear; node ${join(files, 'recorder.cjs')} ${file} ${mode}`);
  await shows(`recording ${mode || 'normal'}`);
  let read = 0;
  return async (bytes) => {
    const fresh = () => Buffer.from(readFileSync(file, 'utf8').replace(/\n/g, ''), 'hex').toString().slice(read);
    if (typeof bytes === 'string') await expect.poll(fresh).toBe(bytes);
    else await expect.poll(fresh).toMatch(bytes);
    read += fresh().length;
  };
}

/** The last row of the terminal lies inside the window, above the bar. */
async function expectLastRowInView(p = page): Promise<void> {
  await expect
    .poll(async () => {
      const last = await p.locator('.oide-term .xterm-rows > div').last().boundingBox();
      const keys = await bar(p).boundingBox();
      return !!last && !!keys && last.height > 0 && last.y + last.height <= keys.y + 1 && keys.y + keys.height <= p.viewportSize()!.height;
    })
    .toBe(true);
  // xterm's focused field has scrolled no box of the app away.
  const moved = () => p.evaluate(() => [...document.querySelectorAll('#root, #root > *, main, aside, aside *')].filter((el) => getComputedStyle(el).overflowY === 'hidden' && el.scrollTop > 0).map((el) => el.className));
  await expect.poll(moved).toEqual([]);
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-terminal-');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-term-'));
  writeFileSync(join(files, 'recorder.cjs'), RECORDER);
  writeFileSync(join(files, 'claude'), SIGN_IN, { mode: 0o755 });
  ctx = await launchWebApp(
    { OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo, OIDE_CLAUDE_PATH: join(files, 'claude') },
    { phone: true, hosts: [PLAIN_HOST], browserArgs: [`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`] },
  );
  page = ctx.page;
  page.context().setDefaultTimeout(10_000);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(ctx.url).origin });
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const project = (await opened) as { id: string };
  const [agent] = (await invoke('agents.spawn', { projectId: project.id, title: TITLE, goal: 'Say hello', mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  await expect
    .poll(async () => ((await invoke('agents.list')) as Array<{ id: string; status: string }>).find((a) => a.id === agent!.id)?.status, { timeout: 30_000 })
    .toBe('turn-ended');
  await openTerminal(page);
  await closeToasts();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test.beforeEach(() => page.setViewportSize(PHONE));

/** Focus › Inspector › Terminal of the agent. */
async function openTerminal(p: Page): Promise<void> {
  await primaryNav(p).getByRole('button', { name: 'Agents', exact: true }).tap();
  await p.getByRole('main').getByRole('button', { name: new RegExp(TITLE) }).first().tap();
  await p.getByRole('main').getByRole('button', { name: /^More/ }).first().tap();
  await p.getByRole('menuitem', { name: 'Raw terminal' }).tap();
  await expect(bar(p)).toBeVisible();
  await expect.poll(async () => (await rows(p)).join('').trim().length).toBeGreaterThan(0);
}

test('the bar is under the terminal, scrolls sideways, and every key is 44px', async () => {
  await run('ls -la');
  for (const b of await bar().getByRole('button').all()) await expectFingerSize(b);
  await expectInReach(bar());
  await bar().evaluate((el) => (el.scrollLeft = 0));
  await phoneShot(page, AREA, 'bar');
});

test('the keys reach the program with the bytes of the real ones, and the keyboard stays open', async () => {
  const got = await record();
  const press = async (names: string[]) => {
    for (const name of names) {
      await key(name).tap();
      expect(await typing(), `the terminal has the focus after ${name}`).toBe(true);
    }
  };
  await press(['Esc', 'Tab', 'Up arrow', 'Down arrow', 'Right arrow', 'Left arrow', 'Enter', 'Ctrl+C']);
  await got('\x1b\t\x1b[A\x1b[B\x1b[C\x1b[D\r\x03');

  // Ctrl: once, for a letter of the phone's keyboard.
  await press(['Ctrl']);
  await expect(key('Ctrl')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('r');
  await expect(key('Ctrl')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('r');
  await got('\x12r');

  // An Android keyboard composes its words.
  const cdp = await page.context().newCDPSession(page);
  await press(['Ctrl']);
  for (const text of ['c', 'ca']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send('Input.insertText', { text: 'ca' });
  await cdp.detach();
  await got('\x03a');
  await page.keyboard.press('q');

  const gotApp = await record('app');
  await press(['Up arrow', 'Down arrow', 'Right arrow', 'Left arrow']);
  await gotApp('\x1bOA\x1bOB\x1bOC\x1bOD');
  await page.keyboard.press('q');
});

test('a bar key opens no keyboard that was closed', async () => {
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await key('Down arrow').tap();
  expect(await typing()).toBe(false);
});

test('Copy and Paste use the clipboard on a localhost page', async () => {
  await run('clear; echo visible-$((40+2))');
  await shows(/visible-42/);
  await key('Copy').tap();
  await expect.poll(clipboard).toContain('visible-42');
  await page.evaluate(() => navigator.clipboard.writeText('echo pasted-$((40+3))'));
  await key('Paste').tap();
  await expect.poll(async () => (await rows()).join('').replace(/\s/g, '')).toContain('echopasted-');
  await key('Enter').tap();
  await shows(/pasted-43/);
  await expect(page.getByRole('dialog', { name: /the terminal$/ })).toHaveCount(0);
});

test('the last line stays in view with the keyboard open and when the phone turns', async () => {
  // A short prompt: with the keyboard open the terminal has a few rows.
  await run('PS1="$ "; clear; for i in $(seq 1 80); do echo line-$i; done; echo the-end');
  for (const size of [KEYBOARD, LANDSCAPE, PHONE, KEYBOARD]) {
    await page.setViewportSize(size);
    await shows(/the-end/);
    await expectLastRowInView();
    // Right above the keyboard.
    if (size === KEYBOARD) await expect.poll(async () => { const b = (await bar().boundingBox())!; return Math.round(b.y + b.height); }).toBe(size.height);
  }
  await phoneShot(page, AREA, 'short-window');
});

/**
 * A finger goes `dy` px down (up when negative) over the terminal, and rests before it lifts. Lifted while it moves it is a flick:
 * Chrome then takes a tap in the next 0.3 seconds or so as the one that stops it, and the page gets no click.
 */
async function swipe(dy: number): Promise<void> {
  const b = (await screenOf().boundingBox())!;
  const from = { x: b.x + 150, y: b.y + b.height / 2 - dy / 2 };
  await touch(page, from, { path: Array.from({ length: 12 }, (_, i) => ({ x: from.x, y: from.y + (dy * (i + 1)) / 12 })), holdMs: 150 });
}
/** The first number of a `line-<n>` row in view. */
const firstLine = async () => Number(/line-(\d+)/.exec((await rows()).join('\n'))?.[1]);

test('a swipe scrolls back through the output and to its end again, and opens no keyboard', async () => {
  await run('PS1="$ "; clear; for i in $(seq 1 120); do echo line-$i; done');
  await shows(/line-120/);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  const before = await firstLine();
  const rowHeight = (await page.locator('.oide-term .xterm-rows > div').first().boundingBox())!.height;
  await swipe(240);
  // With the finger: as many rows as it went.
  await expect.poll(async () => Math.abs(before - (await firstLine()) - 240 / rowHeight)).toBeLessThanOrEqual(1);
  expect((await rows()).join('\n')).not.toContain('line-120');
  expect(await typing()).toBe(false);
  await phoneShot(page, AREA, 'scrolled-back');
  await swipe(-240);
  await shows(/line-120/);
  await expect.poll(firstLine).toBe(before);

  // A tap still opens the keyboard, a long press the menu.
  await screenOf().tap();
  expect(await typing()).toBe(true);
  await touch(page, await middleOf(screenOf()), { holdMs: 700 });
  await expect(page.getByRole('menu', { name: 'Terminal actions' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('in a full-screen program a swipe moves its text: by arrow keys, or by the wheel when it hears the mouse', async () => {
  writeFileSync(join(files, 'long.txt'), Array.from({ length: 300 }, (_, i) => `line-${i + 1}`).join('\n'));
  await run(`less ${join(files, 'long.txt')}`);
  await expect.poll(firstLine).toBe(1);
  await swipe(-240);
  await expect.poll(firstLine).toBeGreaterThan(10);
  await phoneShot(page, AREA, 'less');
  await swipe(240);
  await expect.poll(firstLine).toBe(1);
  await page.keyboard.press('q');
  await shows(/\$ less /);

  const got = await record('mouse');
  // 240px are 12 rows of 20px: a turn for every three. 65 is the wheel down, 64 up.
  await swipe(-240);
  await got(/^(.\[<65;\d+;\d+M){4}$/);
  await swipe(240);
  await got(/^(.\[<64;\d+;\d+M){4}$/);
  await page.keyboard.press('q');
});

test('several tabs: the close button shows on each, 44px', async () => {
  const strip = page.getByRole('tablist', { name: /open terminals/ });
  for (const n of [2, 3]) {
    await page.getByRole('button', { name: 'New terminal' }).tap();
    await expect(strip.getByRole('tab')).toHaveCount(n);
  }
  const close = strip.getByRole('button', { name: /^Close/ });
  for (const b of await close.all()) {
    await expectFingerSize(b);
    expect(await b.evaluate((el) => [getComputedStyle(el).opacity, el.getBoundingClientRect().width])).toEqual(['1', 44]);
  }
  await expect.poll(async () => (await rows()).join('').trim().length).toBeGreaterThan(0);
  await phoneShot(page, AREA, 'tabs');
  await strip.getByRole('button', { name: 'Close Terminal 2' }).tap();
  await expect(strip.getByRole('tab')).toHaveCount(2);
});

test('on a plain HTTP page a box takes the place of the clipboard', async () => {
  const url = new URL(ctx.url);
  url.hostname = PLAIN_HOST;
  const plain = await ctx.openTab(url.href);
  expect(await plain.evaluate(() => [isSecureContext, 'clipboard' in navigator])).toEqual([false, false]);
  await openTerminal(plain);

  await key('Paste', plain).tap();
  const paste = plain.getByRole('dialog', { name: 'Paste into the terminal' });
  await paste.getByRole('textbox', { name: 'Text to paste' }).fill('echo by-hand-$((40+4))');
  await expectFieldText(paste);
  await expectInReach(paste);
  await phoneShot(plain, AREA, 'paste-box');
  await paste.getByRole('button', { name: 'Paste' }).tap();
  await expect(paste).toHaveCount(0);
  await key('Enter', plain).tap();
  await shows(/by-hand-44/, plain);

  await key('Copy', plain).tap();
  const copy = plain.getByRole('dialog', { name: 'Copy from the terminal' });
  const selected = () => copy.getByRole('textbox').evaluate((el: HTMLTextAreaElement) => (document.activeElement === el ? el.value.slice(el.selectionStart, el.selectionEnd) : ''));
  await expect.poll(selected).toContain('by-hand-44');
  await phoneShot(plain, AREA, 'copy-box');
  await copy.getByRole('button', { name: 'Copy' }).tap();
  await expect(copy).toHaveCount(0);
  await plain.close();
  await page.bringToFront();
  expect(await clipboard()).toContain('by-hand-44');
});

test('Files: the bar is in its terminal panel too', async () => {
  await goToScreen(page, 'Files');
  await page.getByRole('button', { name: 'Terminal', exact: true }).tap();
  await expect(bar()).toBeVisible();
  await expect.poll(async () => (await rows()).join('').trim().length).toBeGreaterThan(0);
  await expectLastRowInView();
  await phoneShot(page, AREA, 'files');
});

test('a sign-in from start to end by touch', async () => {
  await openSignIn();
  const dialog = page.getByRole('dialog', { name: /^Sign in to/ });
  await shows(/> 1\. Claude account/);
  await phoneShot(page, AREA, 'sign-in');

  // Choosing with the arrows.
  await key('Down arrow').tap();
  await shows(/> 2\. Anthropic Console/);
  await key('Up arrow').tap();
  await shows(/> 1\. Claude account/);
  await key('Enter').tap();
  await shows(/Paste code here/);
  await phoneShot(page, AREA, 'sign-in-link');

  // The link stands on several rows. A tap on its second opens all of it.
  const second = page.locator('.oide-term .xterm-rows > div').nth(4);
  const popup = page.context().waitForEvent('page');
  await page.context().route('https://claude.ai/**', (r) => r.fulfill({ body: 'the sign-in page' }));
  const at = (await second.boundingBox())!;
  await page.touchscreen.tap(at.x + 40, at.y + at.height / 2);
  const tab = await popup;
  await expect.poll(() => tab.url()).toBe(LINK);
  await tab.close();
  await page.bringToFront();
  // Or copied as one, from the bar and from a long press.
  await key('Copy link').tap();
  await expect.poll(clipboard).toBe(LINK);
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await touch(page, { x: at.x + 40, y: at.y + at.height / 2 }, { holdMs: 700 });
  await page.getByRole('menuitem', { name: /^Copy link/ }).tap();
  await expect.poll(clipboard).toBe(LINK);

  // The keyboard opens: the prompt stays in view.
  await screenOf().tap({ position: { x: 100, y: 5 } });
  await page.setViewportSize(KEYBOARD);
  await expectLastRowInView();
  await shows(/Paste code here/);
  await expectInReach(dialog);
  await phoneShot(page, AREA, 'sign-in-short-window');
  await page.evaluate(() => navigator.clipboard.writeText('code-123#fake'));
  await key('Paste').tap();
  await key('Enter').tap();
  await shows(/Login successful/);
  await page.setViewportSize(PHONE);
  await dialog.getByRole('button', { name: /^(Close|Done)$/ }).tap();
  await expect(dialog).toHaveCount(0);
});

/** Settings › Claude Code › Sign in, on an account's row. */
async function openSignIn(): Promise<void> {
  await goToScreen(page, 'Settings');
  await page.getByRole('button', { name: 'Claude Code', exact: true }).tap();
  await page.getByRole('button', { name: /^Sign in to/ }).first().tap();
}

test('with a mouse there is no bar, and Ctrl+C is still the interrupt', async () => {
  const browser = page.context().browser()!;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const wide = await context.newPage();
  await wide.goto(ctx.url);
  await wide.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Files', exact: true }).click();
  await wide.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect.poll(async () => (await rows(wide)).join('').trim().length).toBeGreaterThan(0);
  await expect(bar(wide)).toHaveCount(0);
  await screenOf(wide).click();
  const file = join(files, 'mouse.txt');
  await wide.keyboard.type(`node ${join(files, 'recorder.cjs')} ${file}\n`);
  await shows(/recording normal/, wide);
  for (const k of ['Escape', 'Tab', 'ArrowUp', 'Control+c']) await wide.keyboard.press(k);
  await expect.poll(() => (existsSync(file) ? readFileSync(file, 'utf8').replace(/\n/g, '') : '')).toBe(Buffer.from('\x1b\t\x1b[A\x03').toString('hex'));
  await context.close();
});

test('nothing of it was an error in the page', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
