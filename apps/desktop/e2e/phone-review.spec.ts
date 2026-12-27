import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Review on a phone (wiki screen-review.md, "On a phone"): Files, Diff and Summary one at a time, by tapping only, on the
 * built web server with tools/fake-claude and a stand-in for `gh`. A person reads a diff with long lines, steps through its
 * changes, adds, rewords and removes comments, sends them, opens a pull request and merges. Pictures at 390 × 844 and 360 × 800.
 */

const PHONE = { width: 390, height: 844 };
const SMALL = { width: 360, height: 800 };
/** The room the keyboard leaves. */
const WITH_KEYBOARD = { width: 390, height: 420 };
const AREA = 'review';
const TITLE = 'Retry webhooks';
const LONG = `export const message = '${'a very long line that a phone has no room for, '.repeat(6)}';`;

type Agent = { id: string; status: string; title: string; worktreePath?: string; pendingPermission?: { requestId: string }; review?: Record<string, unknown> };

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let remote: string;
let bin: string;
let agentId: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

/** `retry.ts`: 120 lines; `changed` has three changes far apart, the last at the very end, and one line that is long. */
const source = (changed: boolean) =>
  Array.from({ length: 120 }, (_, i) => {
    const n = i + 1;
    if (changed && n === 5) return LONG;
    if (changed && (n === 60 || n === 119)) return `export const step${n} = 'changed';`;
    return `export const step${n} = ${n};`;
  }).join('\n') + '\n';

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-review-'));
  remote = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-review-origin-'));
  bin = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-review-bin-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  // A check that prints more than fits, on lines longer than fit.
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'talks', name: 'Talks a lot', command: `node -e "for (let i = 1; i <= 80; i++) console.log('line ' + i + ' ' + 'x'.repeat(200))"`, timeoutSec: 60 }] }));
  writeFileSync(join(repo, 'src', 'retry.ts'), source(false));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', remote);
  git('push', '-q', '-u', 'origin', 'main');
  // `gh`: signed in, and `pr create` is written down. A branch has a pull request once one was created.
  const gh = join(bin, 'gh');
  writeFileSync(
    gh,
    `#!/usr/bin/env node
const { appendFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2);
const made = ${JSON.stringify(join(bin, 'created'))};
const url = 'https://github.example.invalid/acme/app/pull/7';
if (args[0] === '--version') console.log('gh version 2.60.0 (fake)');
else if (args[0] === 'auth') process.exit(0);
else if (args[0] === 'pr' && args[1] === 'create') { appendFileSync(made, JSON.stringify(args) + '\\n'); console.log(url); }
else if (args[0] === 'pr' && args[1] === 'view' && existsSync(made)) console.log(JSON.stringify({ state: 'OPEN', number: 7, url, isDraft: false, mergeCommit: null, statusCheckRollup: [], mergeable: 'MERGEABLE', baseRefName: 'main' }));
else { console.error('no pull requests found'); process.exit(1); }
`,
  );
  chmodSync(gh, 0o755);

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` }, { phone: true });
  page = ctx.page;
  const invoke = invoker(page);
  page.setDefaultTimeout(10_000);
  const flags = invoke('settings.update', { patch: { claude: { extraFlags: '--fake-scenario commit-work,address-feedback' } } });
  await page.getByRole('button', { name: 'Use these flags' }).tap();
  await flags;
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const project = (await opened) as { id: string };
  const [agent] = (await invoke('agents.spawn', {
    projectId: project.id,
    title: TITLE,
    goal: 'Commit one file, leave one',
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as Agent[];
  agentId = agent!.id;
  await settle('ready-for-review');
  // The fake agent writes one-line files: a change worth reading on a phone.
  writeFileSync(join((await agentNow())!.worktreePath!, 'src', 'retry.ts'), source(true));
  await openReview();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, remote, bin]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const agentNow = async () => ((await invoker(page)('agents.list', undefined)) as Agent[]).find((a) => a.id === agentId);

/** Polls until `status`, allowing the agent's tool calls. */
async function settle(status: string): Promise<void> {
  const seen = new Set<string>();
  await expect
    .poll(
      async () => {
        const a = await agentNow();
        const p = a?.pendingPermission;
        if (a?.status === 'needs-permission' && p && !seen.has(p.requestId)) {
          seen.add(p.requestId);
          await invoker(page)('agents.answerPermission', { agentId, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
        return a?.status;
      },
      { timeout: 45_000, intervals: [100] },
    )
    .toBe(status);
}

/** By Source control, in a wide window: how that looks on a phone is not this spec's. */
async function openReview(): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Source control', exact: true }).tap();
  await page.getByRole('main').getByRole('link', { name: /^Review / }).tap();
  await expect(page.getByRole('complementary', { name: 'Changed files' })).toBeVisible();
  await page.setViewportSize(PHONE);
  await expect(part('Files')).toBeVisible();
  await expect(files().getByRole('listitem')).toHaveCount(3);
}

const part = (name: 'Files' | 'Diff' | 'Summary') => page.getByRole('radiogroup', { name: 'Part of the review' }).getByRole('radio', { name: new RegExp(`^${name}`) });
const files = () => page.getByRole('complementary', { name: 'Changed files' }).getByRole('list', { name: 'Files' });
const diff = () => page.getByRole('region', { name: /^Changes in/ });
const box = () => page.getByTestId('comment-box');
const field = () => page.getByLabel('Comment for the agent');
const summary = () => page.getByRole('complementary', { name: 'Review summary' });
const actions = () => page.getByRole('group', { name: 'Decide' });
const change = (dir: 'Next' | 'Previous') => page.getByRole('button', { name: `${dir} change` });
const line = (n: number) => page.getByRole('button', { name: new RegExp(`^Comment on line ${n}( \\(draft\\))?$`) });
const scrollTop = (l: Locator) => l.evaluate((el) => el.scrollTop);

/** Resizes the window and waits until the app is laid out in it (lib/viewport.ts follows a resize a moment later). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  const app = () => page.locator('[data-screen]').evaluate((el) => {
    const frame = el.closest('.h-full')!;
    return { height: frame.getBoundingClientRect().height, sideways: frame.scrollWidth - frame.clientWidth };
  });
  // Nothing wider than the window either: the app would slide sideways under a finger.
  await expect.poll(app).toEqual({ height: size.height, sideways: 0 });
}

/** Takes the picture at both phone sizes, and leaves the window at 390 × 844. */
async function shots(name: string, check?: () => Promise<void>): Promise<void> {
  for (const size of [SMALL, PHONE]) {
    await resize(size);
    await check?.();
    await phoneShot(page, AREA, name);
  }
}

async function openFile(name: string): Promise<void> {
  await part('Files').tap();
  await files().getByTitle(name).tap();
  await expect(part('Diff')).toBeChecked();
  await expect(diff()).toHaveAccessibleName(`Changes in ${name}`);
}

test('Files, and a file that opens in Diff: long lines are read without scrolling sideways', async () => {
  await expect(part('Files')).toHaveAccessibleName(/3 files/);
  await expect(page.getByRole('button', { name: 'Split' })).toHaveCount(0);
  await expect(page.getByRole('separator')).toHaveCount(0);
  await shots('files', () => expectInReach(page.locator('[data-screen="review"]')));
  await expectFingerSize(files().getByTitle('src/retry.ts'));
  await expectFingerSize(part('Diff'));

  // The visible way into the right-click menu.
  await files().getByRole('button', { name: 'More for src/retry.ts' }).tap();
  const menu = page.getByRole('menu', { name: 'Actions for src/retry.ts' });
  await expect(menu.getByRole('menuitem', { name: 'Copy relative path' })).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'file-menu');
  await menu.getByRole('menuitem', { name: 'Mark as viewed' }).tap();
  await expect(files().getByTitle('src/retry.ts').getByRole('img', { name: 'Viewed' })).toBeVisible();

  await openFile('src/retry.ts');
  await expect(diff().getByText('a very long line')).toBeVisible();
  await shots('diff', async () => {
    expect(await diff().evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expectInReach(page.getByRole('main'));
  });
  expect((await diff().locator('[data-kind]').nth(1).boundingBox())!.height).toBeGreaterThanOrEqual(32);

  const viewed = page.getByRole('checkbox', { name: 'Viewed' });
  await expect(viewed).toBeChecked();
  await expectFingerSize(viewed);
  await page.getByText('Viewed', { exact: true }).tap();
  await expect(viewed).not.toBeChecked();
  await expect.poll(() => invoker(page)('review.viewed', { agentId })).toEqual([]);
  await page.getByText('Viewed', { exact: true }).tap();
  await expect.poll(() => invoker(page)('review.viewed', { agentId })).toEqual(['src/retry.ts']);
});

test('next and previous go through the changes of every file', async () => {
  // Files in the order of the list: committed.txt, pending.txt, src/retry.ts.
  await part('Files').tap();
  const names = await files().locator('button[title]').evaluateAll((all) => all.map((b) => b.getAttribute('title')));
  await openFile(names[0]!);
  const at = async () => `${await diff().getAttribute('aria-label')} ${/Change \d+\/\d+/.exec((await page.getByRole('group', { name: 'Go through the changes' }).textContent())!)![0]}`;
  await expectFingerSize(change('Next'));
  await expect(change('Previous')).toBeDisabled();
  const seen = [await at()];
  while (await change('Next').isEnabled()) {
    const before = seen.at(-1);
    await change('Next').tap();
    await expect.poll(at).not.toBe(before);
    seen.push(await at());
    expect(seen.length).toBeLessThan(10);
  }
  const retry = 'Changes in src/retry.ts Change';
  expect(seen).toHaveLength(5);
  expect(seen.filter((s) => s.startsWith(retry))).toEqual([`${retry} 1/3`, `${retry} 2/3`, `${retry} 3/3`]);
  const back = [];
  while (await change('Previous').isEnabled()) {
    const before = await at();
    await change('Previous').tap();
    await expect.poll(at).not.toBe(before);
    back.push(await at());
    expect(back.length).toBeLessThan(10);
  }
  expect(back).toEqual([...seen].reverse().slice(1));
  await page.getByRole('button', { name: 'Next file' }).tap();
  await expect(diff()).toHaveAccessibleName(`Changes in ${names[1]}`);
  await page.getByRole('button', { name: 'Previous file' }).tap();
  await expect(diff()).toHaveAccessibleName(`Changes in ${names[0]}`);
});

test('a comment: written above the keyboard, kept while the parts are switched, reworded and removed', async () => {
  await openFile('src/retry.ts');
  await change('Next').tap();
  // A finger on the line's text, not on its number.
  await touch(page, await middleOf(diff().getByText("+ export const step60 = 'changed';")));
  await expect(box()).toContainText('Your comment on line 60');
  await expect(field()).toBeFocused();
  await field().fill('Name this step');
  await expectFieldText(box());
  await shots('comment');

  await resize(WITH_KEYBOARD);
  for (const l of [field(), box().getByRole('button', { name: 'Cancel' }), box().getByRole('button', { name: 'Add to feedback' })]) await expect(l).toBeInViewport({ ratio: 1 });
  // And the line it is about.
  await expect(diff().getByText("+ export const step60 = 'changed';")).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'comment');
  await resize(PHONE);

  await diff().evaluate((el) => (el.scrollTop = 200));
  const place = await scrollTop(diff());
  expect(place).toBe(200);
  await part('Summary').tap();
  await expect(box()).toBeHidden();
  await part('Files').tap();
  await part('Diff').tap();
  await expect(field()).toHaveValue('Name this step');
  expect(await scrollTop(diff())).toBe(place);

  // Cancel does not lose it by accident.
  await box().getByRole('button', { name: 'Cancel' }).tap();
  const ask = page.getByRole('dialog', { name: 'Throw this comment away?' });
  await expectInReach(ask);
  await ask.getByRole('button', { name: 'Keep writing' }).tap();
  await expect(field()).toHaveValue('Name this step');
  await box().getByRole('button', { name: 'Add to feedback' }).tap();
  await expect(box()).toHaveCount(0);
  const note = page.getByRole('note', { name: 'Your comment on line 60' });
  await expect(note).toContainText('Name this step');
  await expect(part('Summary')).toHaveAccessibleName(/1 comment/);

  await expectFingerSize(note.getByRole('button', { name: 'Edit comment' }));
  await note.getByRole('button', { name: 'Edit comment' }).tap();
  await field().fill('Name this step after what it does');
  await box().getByRole('button', { name: 'Save' }).tap();
  await expect(note).toContainText('Name this step after what it does');

  // A second one, added and removed.
  await line(61).tap();
  await field().fill('Never mind');
  await box().getByRole('button', { name: 'Add to feedback' }).tap();
  const second = page.getByRole('note', { name: 'Your comment on line 61' });
  await second.getByRole('button', { name: 'Delete comment' }).tap();
  await expect(second).toHaveCount(0);
  expect(((await invoker(page)('review.comments', { agentId })) as Array<{ body: string; line: number }>).map((c) => [c.line, c.body])).toEqual([[60, 'Name this step after what it does']]);
});

test('Summary sends the feedback; its actions stay in view', async () => {
  await part('Summary').tap();
  const send = actions().getByRole('button', { name: 'Send 1 comment to agent' });
  await shots('summary', async () => {
    await expectInReach(summary());
    for (const b of [send, actions().getByRole('button', { name: 'Open pull request' }), actions().getByRole('button', { name: 'Merge into main' })]) await expect(b).toBeInViewport({ ratio: 1 });
  });
  // Scrolled to the end, they are still there.
  await summary().evaluate((el) => {
    const body = el.firstElementChild!;
    body.scrollTop = body.scrollHeight;
  });
  await expect(send).toBeInViewport({ ratio: 1 });

  // A comment leads to its line.
  await summary().getByRole('button', { name: /^retry\.ts:60/ }).tap();
  await expect(page.getByRole('note', { name: 'Your comment on line 60' })).toBeInViewport();
  await part('Summary').tap();

  await send.tap();
  await expect(summary().getByText('Feedback sent · agent is revising')).toBeVisible();
  await expect.poll(async () => readFileSync(join((await agentNow())!.worktreePath!, 'pending.txt'), 'utf8'), { timeout: 30_000 }).toContain('addressed: ');
  await settle('ready-for-review');
});

test('the checks fit, and their output scrolls inside itself', async () => {
  const accept = summary().getByRole('region', { name: 'Checks to accept' });
  await accept.getByRole('button', { name: 'Accept' }).tap();
  const ask = page.getByRole('dialog');
  await expectInReach(ask);
  await ask.getByRole('button', { name: /accept/i }).tap();
  const view = summary().getByRole('button', { name: 'View output of Talks a lot' });
  await expect(view).toBeVisible({ timeout: 30_000 });
  await expectFingerSize(view);
  await view.tap();
  const output = summary().getByLabel('Output of Talks a lot', { exact: true });
  await expect(output).toContainText('line 80');
  await output.scrollIntoViewIfNeeded();
  await shots('checks', () => expectInReach(summary()));
  const room = await output.evaluate((el) => ({ down: el.scrollHeight - el.clientHeight, sideways: el.scrollWidth - el.clientWidth, height: el.clientHeight, panel: el.closest('aside')!.scrollWidth - el.closest('aside')!.clientWidth }));
  expect(room.down).toBeGreaterThan(0);
  expect(room.height).toBeLessThan(PHONE.height * 0.45);
  expect(room).toMatchObject({ sideways: 0, panel: 0 });
  await touch(page, await middleOf(output), { path: [30, 60, 90, 120].map((up) => ({ x: 200, y: PHONE.height / 2 - up })) });
  await summary().getByRole('button', { name: 'Hide output of Talks a lot' }).tap();
});

test('a screenshot is compared with the design: one above the other, or over it with a slider', async () => {
  // The web server takes no screenshots (`capturePage` is the desktop app's), so the answers with images are put in here,
  // drawn by this browser. design-compare.spec.ts covers the real ones.
  const drawn = await page.context().newPage();
  await drawn.setViewportSize({ width: 390, height: 700 });
  const draw = async (color: string) => {
    await drawn.setContent(`<body style="margin:0;background:${color};font:28px sans-serif"><h1 style="padding:24px">Settings</h1></body>`);
    return (await drawn.screenshot()).toString('base64');
  };
  const [built, design] = [await draw('#7FC8A9'), await draw('#7AA2F7')];
  await drawn.close();
  const caption = 'Settings: matches index.html';
  const image = (dataBase64: string) => ({ mediaType: 'image/png', dataBase64, width: 390, height: 700 });
  await page.route('**/_oide/invoke', async (route) => {
    const { command } = route.request().postDataJSON() as { command: string };
    const answer = (value: unknown) => route.fulfill({ json: { ok: true, value } });
    if (command === 'review.evidence') return answer({ ...image(built), pageWidth: 390 });
    if (command === 'review.designs') return answer([{ status: 'available', id: 'art-e2e', title: 'Settings', version: 2, pages: ['index.html'] }]);
    if (command === 'review.designShot') return answer({ ...image(design), version: 2 });
    if (command !== 'agents.list') return route.fallback();
    const list = (await (await route.fetch()).json()) as { value: Agent[] };
    return answer(list.value.map((a) => ({ ...a, review: { ...a.review, evidence: [{ id: 'ev-000000000000000000000001', caption }] } })));
  });
  await page.reload();
  await openReview();
  await part('Summary').tap();
  const compare = summary().getByRole('button', { name: `Compare with design: ${caption}` });
  await expectFingerSize(compare);
  await compare.tap();
  const dialog = page.getByRole('dialog', { name: 'Compare with design' });
  const [shot, render] = [dialog.getByRole('img', { name: `Built: ${caption}` }), dialog.getByRole('img', { name: 'Design v2' })];
  await expect(render).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'One above the other' })).toBeChecked();
  await shots('design-compare', () => expectInReach(dialog));
  const [above, below] = [(await shot.boundingBox())!, (await render.boundingBox())!];
  expect(below.y).toBeGreaterThan(above.y + above.height);
  expect(below).toMatchObject({ x: above.x, width: above.width });
  // As wide as the dialog allows, not half of it.
  expect(above.width).toBeGreaterThan(300);

  await dialog.getByRole('radio', { name: 'Overlay' }).tap();
  const slider = dialog.getByRole('slider', { name: 'Design shown' });
  await expect(slider).toBeInViewport({ ratio: 1 });
  await expectFingerSize(slider);
  await shots('design-compare-overlay', () => expectInReach(dialog));
  const track = (await slider.boundingBox())!;
  await touch(page, { x: track.x + track.width * 0.8, y: track.y + track.height / 2 });
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(70);
  await dialog.getByRole('button', { name: 'Close' }).tap();
  await page.unroute('**/_oide/invoke');
});

test('opens a pull request, then merges', async () => {
  // Windows runs no script without an extension as `gh`: there the button is off and says why.
  if (process.platform !== 'win32') {
    await actions().getByRole('button', { name: 'Open pull request' }).tap();
    await expect(actions().getByRole('button', { name: 'View pull request #7' })).toBeVisible();
    expect(readFileSync(join(bin, 'created'), 'utf8').trim().split('\n')).toHaveLength(1);
    await expect(page.getByText('Pull request opened')).toBeHidden({ timeout: 20_000 });
  }

  await actions().getByRole('button', { name: 'Merge into main' }).tap();
  const dialog = page.getByRole('dialog', { name: 'Merge into main?' });
  await expect(dialog).toContainText('It merges cleanly.');
  const merge = dialog.getByRole('button', { name: /^Merge/ });
  await shots('merge-dialog', async () => {
    await expectInReach(dialog);
    await expect(merge).toBeInViewport({ ratio: 1 });
  });
  await resize(WITH_KEYBOARD);
  await expect(merge).toBeInViewport({ ratio: 1 });
  await resize(PHONE);
  await merge.tap();
  await expect.poll(() => gitIn(repo)('log', '--format=%s', '-1', 'main')).toMatch(/^Merge /);
  expect(readFileSync(join(repo, 'src', 'retry.ts'), 'utf8')).toBe(source(true));
  // The agent is archived: Review goes back to Source control.
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  await expect(part('Files')).toHaveCount(0);
  expect(ctx.consoleErrors).toEqual([]);
});
