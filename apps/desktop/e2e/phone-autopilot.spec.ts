import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { AutopilotRuns, LineNode, LineRun, LineRunStep } from '@oide/protocol';
import { gitIn, invoker, primaryNav, type Agent, type Invoke } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Autopilot screen on a phone (wiki screen-autopilot.md › On a phone), by tapping only: the line as one column, each
 * stage's sheet, a setting changed there, runs with their filters, a comparison and an agent opened from its stage. The
 * built web server in a real browser on the fake CLI. Settings, boards, agents and the recorded setting change are real;
 * the past runs are this file's (`answerRuns`), so every arrow has a number, and the drawing at 1280px is asked for the
 * same ones. One card through the whole line is autopilot-screen.spec.ts.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const WIDE = { width: 1280, height: 900 };
const AREA = 'autopilot';
const STAGES = ['Approved', 'Dispatch', 'Setup', 'Build', 'Checks', 'Review', 'Needs you', 'Verified', 'Landing', 'Shipped', 'Closed'];
const AGENT = 'Round the invoice totals the way the tax office wants them';
const BOARD = 'Everything the storefront needs before the spring launch';

const M = 60_000;
const T0 = new Date(2026, 11, 20, 11, 50).getTime();
const step = (node: LineNode, min: number, ms?: number, kind: LineRunStep['kind'] = 'flow'): LineRunStep => ({ node, kind, at: T0 + min * M, ...(ms === undefined ? {} : { ms: ms * M }) });
const run = (n: number, over: Partial<LineRun>): LineRun => ({
  agentId: `run-${n}`,
  projectId: 'p',
  title: `Card ${n}`,
  cardTitle: `Show saved cards at checkout, with every state card ${n} can be in`,
  provider: 'claude',
  startedBy: 'autopilot',
  approvedAt: T0 - n * 90 * M,
  startedAt: T0 - n * 90 * M,
  outcome: 'merged',
  rounds: 0,
  sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 },
  leadMs: 95 * M,
  msByNode: { build: 60 * M, checks: 20 * M, landing: 15 * M },
  steps: [step('build', 0, 60), step('checks', 60, 20), step('verified', 80), step('landing', 80, 15), step('shipped', 95)],
  ...over,
});
/** Every arrow of the line taken, each a different number of times. */
const RUNS: AutopilotRuns = {
  from: 0,
  to: 1,
  nodes: {
    approved: { runs: 31 },
    dispatch: { runs: 31, medianMs: 45 * M, p90Ms: 3600 * M },
    setup: { runs: 30, medianMs: 2 * M, p90Ms: 3 * M },
    build: { runs: 30, medianMs: 40 * M, p90Ms: 70 * M },
    checks: { runs: 29, medianMs: 8 * M, p90Ms: 12 * M },
    review: { runs: 27, medianMs: 9 * M, p90Ms: 12 * M },
    needs_you: { runs: 5, medianMs: 95 * M, p90Ms: 300 * M },
    verified: { runs: 24 },
    landing: { runs: 24, medianMs: 9 * M, p90Ms: 15 * M },
    shipped: { runs: 21 },
    closed: { runs: 6 },
  },
  edges: Object.entries({
    'approved-dispatch': 31, 'dispatch-setup': 30, 'setup-build': 29, 'build-checks': 28, 'checks-review': 27, 'review-verified': 23, 'checks-verified': 14, 'verified-landing': 24,
    'landing-shipped': 21, 'checks-build': 12, 'review-build': 7, 'checks-needs_you': 3, 'review-needs_you': 2, 'needs_you-build': 4, 'landing-build': 9, 'needs_you-closed': 1, 'landing-closed': 5,
  }).map(([id, n]) => ({ id, n })),
  outcomes: { merged: 21, discarded: 4, archived: 2, open: 4 },
  dispatch: { ms: { blocked: 300 * M, paused: 60 * M, no_slot: 30 * M }, runs: { blocked: 3, paused: 2, no_slot: 6 }, groupRuns: { blocked: 3, held: 2, slot: 6 }, unrecordedMs: 0, unrecordedRuns: 0 },
  runs: [
    run(1, {
      rounds: 2,
      sentBack: { checks: 2, review: 0, conflicts: 0, unknown: 0 },
      steps: [
        step('approved', 0), step('dispatch', 0, 2), step('setup', 2, 1), step('build', 3, 12), step('checks', 15, 6), step('build', 21, 10, 'send_back'), step('checks', 31, 6),
        step('build', 37, 12, 'send_back'), step('checks', 49, 6), step('verified', 55), step('landing', 55, 6), step('shipped', 61),
      ],
    }),
    run(2, { outcome: 'archived', rounds: 8, sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 8 } }),
    ...Array.from({ length: 12 }, (_, i) => run(i + 3, {})),
  ],
  more: false,
};
const EMPTY: AutopilotRuns = { from: 0, to: 1, nodes: {}, edges: [], outcomes: { merged: 0, discarded: 0, archived: 0, open: 0 }, runs: [], more: false };
/** The four days before a change: fewer runs, and each arrow a different number again. */
const BEFORE: AutopilotRuns = { ...RUNS, edges: RUNS.edges.map((e) => ({ ...e, n: e.n + 40 })), outcomes: { merged: 3, discarded: 0, archived: 0, open: 0 } };

let repo: string;
let ctx: LaunchedWebApp;
let page: Page;
let invoke: Invoke;
let past: AutopilotRuns = RUNS;
let agentId: string;

test.describe.configure({ mode: 'serial', timeout: 120_000 });

async function answerRuns(p: Page): Promise<void> {
  await p.route('**/_oide/invoke', async (route) => {
    const { command, input } = route.request().postDataJSON() as { command: string; input: { from?: number; to?: number } | null };
    if (command !== 'autopilot.runs') return route.fallback();
    const changes = input?.from === undefined ? [] : ((await invoke('autopilot.lineChanges', {})) as Array<{ at: number }>);
    const value = changes.some((c) => c.at === input!.to) ? BEFORE : past;
    return route.fulfill({ json: { ok: true, value } });
  });
}

test.beforeAll(async () => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-line-')));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  invoke = invoker(page);
  await answerRuns(page);
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const main = () => page.getByRole('main');
const line = () => page.getByTestId('line-column');
const stage = (name: string) => line().getByRole('button', { name: new RegExp(`^${name}, run by`) });
const sheet = (name: string) => page.getByRole('dialog', { name, exact: true });
const close = (s: Locator) => s.getByRole('button', { name: 'Close', exact: true }).tap();
const lists = () => main().getByRole('button', { name: 'Runs and changes' });
const settings = async () => (await invoke('settings.get', undefined)) as { agents: { verification: { maxRounds: number; reviewer: boolean } } };

async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

async function openLine(): Promise<void> {
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();
  await primaryNav(page).getByRole('button', { name: 'Autopilot', exact: true }).tap();
  await expect(line()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Everything in `box` lies between its sides, and no text ends in an ellipsis: a person scrolls down only. */
async function expectNoSideways(box: Locator): Promise<void> {
  const faults = await box.evaluate((el) => {
    const room = el.getBoundingClientRect();
    return [...el.querySelectorAll('*')]
      .filter((e) => {
        // Read by screen readers only, and the pills that scroll inside themselves (phone.md).
        if (e.closest('.sr-only, [role="radiogroup"]') || !e.checkVisibility()) return false;
        const r = e.getBoundingClientRect();
        return r.left < room.left - 1 || r.right > room.right + 1 || (getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth);
      })
      .map((e) => `${e.tagName} "${(e.textContent ?? '').slice(0, 60)}"`);
  });
  expect(faults, 'wider than the screen, or cut short').toEqual([]);
}

test('with no project, then with no runs, it says what to do', async () => {
  past = EMPTY;
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await primaryNav(page).getByRole('button', { name: 'Autopilot', exact: true }).tap();
    await expect(page.getByText('Open a project to see its line')).toBeVisible();
    await expectNoSideways(main());
    await phoneShot(page, AREA, 'no-project');
  }
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const project = (await opened) as { id: string };
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await expect(main().getByRole('button', { name: 'Create a board…' })).toBeVisible();
    await expect(page.getByText('No Autopilot runs in the last 7 days')).toBeVisible();
    await expectNoSideways(main());
    await phoneShot(page, AREA, 'no-runs');
  }
  // For the tests below: a board with Autopilot on, and an agent that waits for the person.
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  const on = invoke('autopilot.setEnabled', { boardId: board.id, enabled: true });
  await page.getByRole('dialog').getByRole('button', { name: /Autopilot|Switch|Turn|Allow|Start/ }).first().tap();
  await on;
  const [agent] = (await invoke('agents.spawn', { projectId: project.id, title: AGENT, goal: 'Say hello', mode: 'plan', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Agent[];
  agentId = agent!.id;
  await expect.poll(async () => ((await invoke('agents.list', undefined)) as Agent[])[0]?.status).toBe('turn-ended');
  for (const toast of await page.getByRole('button', { name: /^Dismiss: / }).all()) await toast.tap();
});

test('the lines that say whether it is on, and why it waits, stand there in full', async () => {
  past = RUNS;
  await openLine();
  const state = page.getByTestId('autopilot-board-state');
  await expect(state).toContainText(BOARD);
  await expect(page.getByTestId('autopilot-board-reason')).toHaveText('No card in the queue is approved, unchanged, unblocked and without a live agent. Autopilot starts one on its own as soon as there is one.');
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await expectNoSideways(main());
    await phoneShot(page, AREA, 'waiting');
  }
  await invoke('autopilot.pause', { paused: true });
  await expect(main()).toContainText('Autopilot is paused on every board');
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await expectNoSideways(main());
    await expectFingerSize(state.getByRole('button', { name: BOARD }));
    await phoneShot(page, AREA, 'paused');
  }
  await main().getByRole('button', { name: 'Resume', exact: true }).tap();
  await expect(main()).toContainText('Autopilot is on');
});

for (const size of [PHONE, SMALL_PHONE]) {
  test(`the whole line and every stage's sheet fit at ${size.width}px`, async () => {
    await resize(size);
    await openLine();
    await expect(line().locator('[data-stat="build"]')).toHaveText('30 runs · median 40m');
    await expect(line().locator('[data-node]')).toHaveCount(STAGES.length);
    await expectNoSideways(main());
    await expectInReach(main());
    // From top to end, a screenful at a time.
    const room = await main().evaluate((el) => ({ page: el.clientHeight, all: el.scrollHeight }));
    for (let at = 0, n = 1; at < room.all; at += room.page - 60, n++) {
      await main().evaluate((el, top) => el.scrollTo(0, top), at);
      await phoneShot(page, AREA, `line-${n}`);
    }
    for (const button of await line().getByRole('button').all()) await expectFingerSize(button);

    // With one project in scope a stage has that project's own settings too.
    const scope = page.getByRole('combobox', { name: 'Project scope' });
    await scope.selectOption({ index: 1 });
    await expect(line().locator('[data-node="landing"]')).toContainText('Manual');
    const top = (await page.locator('[data-screen="autopilot"]').boundingBox())!.y;
    for (const name of STAGES) {
      await stage(name).tap();
      const s = sheet(name);
      await expect(s.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
      expect(await s.boundingBox()).toEqual(await page.locator('[data-screen="autopilot"]').boundingBox());
      // What a stage shows can load.
      await expect(s.getByText(/^Reading the/)).toHaveCount(0);
      await expectNoSideways(s);
      await expectInReach(s);
      // The same controls at every width.
      if (size === PHONE) for (const control of await s.locator('button:visible, select:visible, input:visible').all()) {
        // Away from the edges of what scrolls, which cut the hit area around a small one.
        await control.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await expectFingerSize(control);
      }
      await s.getByRole('tabpanel').evaluate((el) => el.scrollTo(0, 0));
      if (['Approved', 'Dispatch', 'Build', 'Checks', 'Landing', 'Needs you'].includes(name)) await phoneShot(page, AREA, `stage-${name.toLowerCase().replace(' ', '-')}`);
      // Only the sheet's content scrolled, not the app around it.
      expect((await page.locator('[data-screen="autopilot"]').boundingBox())!.y).toBe(top);
      await close(s);
      await expect(s).toBeHidden();
    }
    await scope.selectOption({ index: 0 });
  });
}

test('a setting is changed in a stage, and the send-back line opens what its arrow opens', async () => {
  await resize(SMALL_PHONE);
  await openLine();
  const back = line().getByRole('button', { name: /^Sends back to Build, 12 times/ });
  await expect(back).toHaveText('Sends back to Build, 12 times · at most 3 rounds');
  await back.tap();
  const s = sheet('Checks sends back to Build');
  await expectFieldText(s);
  await s.getByRole('combobox', { name: 'Send back at most' }).selectOption('2');
  await expect.poll(async () => (await settings()).agents.verification.maxRounds).toBe(2);
  await phoneShot(page, AREA, 'send-back');
  await page.goBack();
  await expect(s).toBeHidden();
  await expect(back).toContainText('at most 2 rounds');

  const reviewer = (await settings()).agents.verification.reviewer;
  await stage('Review').tap();
  await sheet('Review').getByRole('switch', { name: /independent reviewer/ }).tap();
  await expect.poll(async () => (await settings()).agents.verification.reviewer).toBe(!reviewer);
  await close(sheet('Review'));
});

test('runs open without a stage, filter, and show one on the line', async () => {
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await openLine();
    await expectFingerSize(lists());
    await lists().tap();
    const runs = sheet('Runs');
    const rows = runs.getByRole('option');
    await expect(rows).toHaveCount(RUNS.runs.length);
    await expectNoSideways(runs);
    await expectFieldText(runs);
    await phoneShot(page, AREA, 'runs');
    await close(runs);

    // By an arrow's number, and by a stage's.
    await line().getByRole('button', { name: /step not recorded/ }).tap();
    await expect(rows).toHaveCount(1);
    await expectFingerSize(runs.getByRole('button', { name: /^Remove the filter/ }));
    await runs.getByRole('button', { name: /^Remove the filter/ }).tap();
    await runs.getByRole('searchbox', { name: 'Search runs' }).fill('card 14 can');
    await expect(rows).toHaveCount(1);
    await runs.getByRole('searchbox', { name: 'Search runs' }).fill('');

    // The last of a long list: its details open above it, and come into view.
    await rows.last().tap();
    await expect(runs.getByRole('region', { name: 'Run' }).getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 });
    await rows.first().tap();
    await expect(runs.getByRole('list', { name: 'Timeline' })).toContainText('sent back');
    await expectNoSideways(runs);
    await phoneShot(page, AREA, 'run');
    await runs.getByRole('button', { name: 'Show on the line' }).tap();
    await expect(line().locator('[data-edge="checks-build"]')).toContainText('2 times by this run');
    await expect(stage('Needs you')).toHaveAttribute('data-traced', 'false');
    await expectNoSideways(main());
    await phoneShot(page, AREA, 'run-on-line');
    await main().getByRole('button', { name: 'Show all runs' }).tap();
    await expect(line().locator('[data-edge="checks-build"]')).toContainText('12 times');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('a change is compared, in the sheet and on the line', async () => {
  for (const size of [PHONE, SMALL_PHONE]) {
    await resize(size);
    await openLine();
    await lists().tap();
    await sheet('Runs').getByRole('tab', { name: 'Changes' }).tap();
    const s = sheet('Changes');
    await s.getByRole('button', { name: /^Send back at most 3 → 2/ }).tap();
    await expect(s.getByTestId('compare-too-few')).toContainText('3 before and 31 after');
    await expectNoSideways(s);
    await expectInReach(s);
    await phoneShot(page, AREA, 'compare-sheet');
    await s.getByRole('button', { name: 'Show on the line' }).tap();
    await expect(line().locator('[data-edge="checks-build"]')).toHaveText('Sends back to Build, 52 → 12 times');
    await expectNoSideways(main());
    await phoneShot(page, AREA, 'compare-line');
    await stage('Checks').scrollIntoViewIfNeeded();
    await phoneShot(page, AREA, 'compare-line-gate');
    await main().getByRole('button', { name: 'Stop comparing' }).tap();
    await expect(line().locator('[data-edge="checks-build"]')).toContainText('12 times');
  }
});

test('an agent is listed in its stage and opens from there', async () => {
  await resize(PHONE);
  await openLine();
  const here = line().getByRole('button', { name: /, 1 agent here$/ });
  await expect(here).toHaveCount(1);
  const agent = page.getByRole('dialog').getByRole('list', { name: /^Agents in / }).getByRole('button');
  await here.tap();
  await expect(agent).toContainText(AGENT);
  await expectFingerSize(agent);
  await phoneShot(page, AREA, 'agents');
  await agent.tap();
  await expect(page.locator('[data-screen="focus"]')).toContainText(AGENT);
  expect(agentId).toBeTruthy();
});

/** What each arrow of the drawing says, by its edge. */
const drawn = () => page.getByTestId('line-graph').locator('[data-edge-label]').evaluateAll((all) => all.map((t) => ({ id: t.getAttribute('data-edge-label')!, text: t.textContent! })));

test('every number and warning on an arrow at 1280px can be read on a phone', async () => {
  const compare = async () => {
    for (const { id, text } of await (async () => {
      await resize(WIDE);
      await expect(page.getByTestId('line-graph')).toBeVisible();
      await expect.poll(async () => (await drawn()).length).toBeGreaterThan(0);
      const labels = await drawn();
      await resize(SMALL_PHONE);
      await expect(line()).toBeVisible();
      return labels;
    })()) {
      const said = (await line().locator(`[data-edge="${id}"]`).innerText()).toLowerCase();
      // The words differ ("Sent back · 12", "Sends back to Build, 12 times"); the numbers and the notes do not.
      for (const n of text.match(/\d+(?: → \d+)?/g) ?? []) expect(said, `${id}: ${text}`).toMatch(new RegExp(`(^|\\D)${n}(\\D|$)`));
      for (const note of ['step not recorded', 'at most', 'conflicts or a failed re-check']) if (text.toLowerCase().includes(note)) expect(said, `${id}: ${text}`).toContain(note);
    }
  };
  for (const reviewer of [true, false]) {
    await invoke('settings.update', { patch: { agents: { verification: { reviewer } } } });
    for (const runs of [RUNS, EMPTY]) {
      past = runs;
      await openLine();
      await expect(main()).toContainText(runs === RUNS ? '21 merged' : 'No Autopilot runs');
      await compare();
    }
  }
  past = RUNS;
  await openLine();
  await lists().tap();
  await sheet('Runs').getByRole('tab', { name: 'Changes' }).tap();
  await sheet('Changes').getByRole('button', { name: /^Send back at most 3 → 2/ }).tap();
  await sheet('Changes').getByRole('button', { name: 'Show on the line' }).tap();
  await expect(line()).toContainText('52 → 12');
  await compare();
});

test('a window made narrow opens no sheet, and nothing went wrong on the way', async () => {
  await resize(WIDE);
  await page.getByTestId('line-graph').getByRole('button', { name: /^Build, / }).click();
  await page.getByRole('complementary', { name: 'Inspector' }).getByRole('tab', { name: 'Overview' }).click();
  await expect(page.getByRole('complementary', { name: 'Inspector' }).getByRole('heading', { name: 'Build' })).toBeVisible();
  await resize(PHONE);
  await expect(line()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(ctx.consoleErrors).toEqual([]);
});
