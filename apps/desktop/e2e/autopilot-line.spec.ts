import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The Autopilot line's happy path, as a person sees it (ADR 0039, ADR 0036, ADR 0037): real Electron
 * main + renderer with tools/fake-claude. A card the person added straight into the board's queue
 * (Approved) starts an agent once they switch Autopilot on in the board header, with no other click;
 * the card follows the agent to In progress. On the Wall the tile says "Started by Autopilot"; the
 * project's check fails on the first submit, the gate sends it back, the fake agent fixes it, and the
 * tile shows "Verified". Review shows the Verification block as Verified; the person merges locally
 * from Review; back on the board the card is in Shipped with oIDE's "Merged (<short sha>)" comment.
 *
 * `window.oide.invoke` is used only for the setup (project, checks, board, card) and to read state to
 * wait on. The project's `.oide/permissions.json` allows the agent's Bash calls, so it never asks:
 * Autopilot answers no prompt, and nobody else does here either.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = {
  id: string;
  status: string;
  title: string;
  autopilot?: { boardId: string; cardId: string };
  verification?: { state: string; round: number };
};

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Passes once fixed.txt is in the worktree (where checks run), and on main (no feature.txt): the gate's base
 * comparison finds the failure to be the branch's. Same as e2e/verification-gate.spec.ts.
 */
const CHECKS = {
  version: 1,
  checks: [
    {
      id: 'fixed',
      name: 'fixed.txt exists',
      command: `node -e "const fs = require('fs'); const ok = !fs.existsSync('feature.txt') || fs.existsSync('fixed.txt'); console.log(ok ? 'fixed.txt is there' : 'fixed.txt is missing'); process.exit(ok ? 0 : 1)"`,
      timeoutSec: 60,
    },
  ],
};

/** The fake agent's Bash calls (`npm test`, and the fix's `git add … && git commit …`) are allowed by the project. */
const PERMISSIONS = { version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] };

const BOARD = 'Line board';
const CARD = 'Ship the feature';

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-line-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify(CHECKS, null, 2));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify(PERMISSIONS, null, 2));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  // OIDE_E2E_CONFIRM answers the native confirmations: checks.accept and Autopilot's first switch-on.
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
  // Wide enough for the board's six columns side by side.
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

/** The Artifacts library, from the left rail, then the board opened from its grid card. */
async function openBoard(page: Page) {
  await primaryNav(page)
    .getByRole('link', { name: 'Artifacts' })
    .or(primaryNav(page).getByRole('button', { name: 'Artifacts' }))
    .first()
    .click();
  const board = page.getByRole('region', { name: `${BOARD} (open)` });
  // The library may still have the board open from the last visit.
  if (!(await board.isVisible())) {
    await page.getByRole('tabpanel', { name: 'Artifacts' }).getByRole('button', { name: new RegExp(BOARD) }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
  }
  await expect(board).toBeVisible();
  return board;
}

/** A board column's card list ("In progress cards"). */
const column = (page: Page, name: string) => page.getByRole('list', { name: `${name} cards` });

test('an approved card goes board → Wall → Review → board with Autopilot on and no other click', async () => {
  test.setTimeout(150_000);
  const { page } = ctx;
  const invoke = invoker(page);

  // 1. The project, its checks accepted on this machine, one agent at a time.
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  const info = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: info.hash });
  await invoke('settings.update', { patch: { agents: { maxRunning: 1 } } });

  // 2. A default board (Approved is its queue) and a card the person added straight into Approved.
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  const added = (await invoke('artifacts.boardApply', {
    id: board.id,
    ops: [{ op: 'add_card', title: CARD, column: 'Approved', body: 'Add feature.txt. [fake-scenario:review]' }],
  })) as { approved: string[]; results: Array<{ cardId?: string }> };
  const cardId = added.results[0]!.cardId!;
  expect(added.approved).toEqual([cardId]);

  // 3. The board in the UI: the card waits in Approved until the person switches Autopilot on.
  const boardView = await openBoard(page);
  await expect(column(page, 'Approved').getByRole('button', { name: CARD, exact: true })).toBeVisible();
  const autopilot = boardView.getByRole('switch', { name: 'Autopilot' });
  await expect(autopilot).toHaveAttribute('aria-checked', 'false');
  await autopilot.click();
  await expect(autopilot).toHaveAttribute('aria-checked', 'true');
  // The card moves to In progress on its own: Autopilot started an agent and oIDE moved the card.
  await expect(column(page, 'In progress').getByRole('button', { name: CARD, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(column(page, 'Approved').getByRole('button', { name: CARD, exact: true })).toHaveCount(0);

  const agentOfCard = async () => ((await invoke('agents.list', undefined)) as Agent[]).find((a) => a.autopilot?.cardId === cardId);
  await expect.poll(async () => (await agentOfCard())?.id, { timeout: 10_000 }).toBeTruthy();
  const agent = (await agentOfCard())!;
  expect(agent.autopilot).toMatchObject({ boardId: board.id, cardId });
  expect(agent.title).toBe(CARD);

  // 4. The Wall: the tile says who started it, then the gate's Verified (the check failed once, the agent fixed it).
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).click();
  const tile = page.locator(`article[data-agent-id="${agent.id}"]`);
  await expect(tile).toBeVisible();
  await expect(tile.getByTestId('autopilot-badge')).toHaveText('Started by Autopilot');
  // Never a permission prompt: the project's allow rules cover the agent's Bash calls.
  const statuses = new Set<string>();
  await expect
    .poll(
      async () => {
        const a = (await invoke('agents.list', undefined)) as Agent[];
        const me = a.find((x) => x.id === agent.id);
        if (me) statuses.add(me.status);
        return me?.verification?.state;
      },
      { timeout: 90_000, intervals: [250] },
    )
    .toBe('verified');
  expect(statuses.has('needs-permission')).toBe(false);
  await expect(tile.getByTestId('verification-badge')).toHaveText('Verified');
  expect((await agentOfCard())?.verification).toMatchObject({ state: 'verified', round: 1 });
  // Nothing reached main on its own.
  expect(git('log', '--format=%s')).toBe('init');

  // 5. Review: Verified, then the person merges the worktree into main locally.
  await tile.getByRole('link', { name: 'Review diff' }).click();
  const summary = page.getByRole('complementary', { name: 'Review summary' });
  await expect(summary.getByRole('heading', { name: CARD, level: 1 })).toBeVisible();
  const verification = summary.getByRole('group', { name: 'Verification' });
  await expect(verification.getByTestId('verification')).toContainText('Verified');
  await summary.getByRole('button', { name: /Merge worktree into main locally/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Merge into main?' });
  await expect(dialog.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  // The agent's work is on main (its pending feature.txt committed first, then the fix), and the agent left the Wall.
  await expect.poll(() => git('ls-files'), { timeout: 15_000 }).toContain('feature.txt');
  expect(git('ls-files')).toContain('fixed.txt');
  const head = git('rev-parse', 'HEAD');
  await expect.poll(async () => (await agentOfCard())?.id, { timeout: 15_000 }).toBeUndefined();

  // 6. Back on the board: the card is in Shipped, with oIDE's "Merged (<short sha>)" comment.
  const again = await openBoard(page);
  const shipped = column(page, 'Shipped').getByRole('button', { name: CARD, exact: true });
  await expect(shipped).toBeVisible({ timeout: 20_000 });
  await expect(column(page, 'In progress').getByRole('button', { name: CARD, exact: true })).toHaveCount(0);
  await expect(column(page, 'In review').getByRole('button', { name: CARD, exact: true })).toHaveCount(0);
  await shipped.click();
  const comments = page.getByRole('region', { name: 'Comments' });
  // It went to In review once, when the gate ended (oIDE's comment leads with the outcome), then Merged.
  const list = comments.getByRole('list');
  await expect(list.getByText(/Verified · checks 1\/1 · after 1 round of fixes/)).toHaveCount(1);
  await expect(list.getByText(/Ready for review\./)).toHaveCount(1);
  await expect(list.getByText(`Merged (${head.slice(0, 7)})`, { exact: true })).toBeVisible();
  // The latest gate state is pinned above the comments.
  await expect(comments.getByRole('note', { name: 'Latest gate state' })).toContainText('Verified · checks 1/1 · after 1 round of fixes');
  // The board says Autopilot is still on and has nothing left to start.
  await expect(again.getByRole('switch', { name: 'Autopilot' })).toHaveAttribute('aria-checked', 'true');
  await expect(again.getByTestId('autopilot-line')).toHaveText('Nothing to start: approve cards into Approved');
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
