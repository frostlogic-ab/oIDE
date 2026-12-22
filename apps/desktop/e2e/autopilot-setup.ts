import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The shared setup of the Autopilot line specs (e2e/autopilot-line.spec.ts, e2e/autopilot-screen.spec.ts): a project
 * whose one check fails until the agent fixes it, its Bash calls allowed, the app on tools/fake-claude, and a board
 * with one card added straight into its queue (Approved). `window.oide.invoke` is used only here, for the setup.
 */

export type Invoke = (command: string, input: unknown) => Promise<unknown>;
export type Agent = {
  id: string;
  status: string;
  title: string;
  autopilot?: { boardId: string; cardId: string };
  verification?: { state: string; round: number };
};

export const BOARD = 'Line board';
export const CARD = 'Ship the feature';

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

/** `git` in the fixture repo, its output trimmed. */
export const gitIn =
  (repo: string) =>
  (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A fresh repo with the check and the allow rules committed on main ("init"). */
export function makeLineRepo(prefix: string): string {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const git = gitIn(repo);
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
  return repo;
}

/** The app on the fake CLI, the repo trusted, wide enough for the board's six columns side by side. */
export async function launchLineApp(repo: string): Promise<LaunchedApp> {
  // OIDE_E2E_CONFIRM answers the native confirmations: checks.accept and Autopilot's first switch-on.
  const ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  return ctx;
}

export const invoker =
  (page: Page): Invoke =>
  (command: string, input: unknown) =>
    page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

export const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

/** The Artifacts library, from the left rail, then the board opened from its grid card. */
export async function openBoard(page: Page) {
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
export const column = (page: Page, name: string) => page.getByRole('list', { name: `${name} cards` });

/** The project (its checks accepted on this machine, one agent at a time, no triage) and an empty default board (Approved is its queue). */
export async function setupLineBoard(invoke: Invoke, repo: string): Promise<{ project: { id: string; name: string; trusted: boolean }; boardId: string }> {
  const project = (await invoke('projects.open', { path: repo })) as { id: string; name: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  const info = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: info.hash });
  // Triage before dispatch (ADR 0057, on by default) is off: the approved card starts without a triage agent's verdict.
  await invoke('settings.update', { patch: { agents: { maxRunning: 1, autopilot: { triage: false } } } });
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  return { project, boardId: board.id };
}

/** `setupLineBoard`, and a card the person added straight into Approved, whose fake agent fails the check once and then fixes it. */
export async function setupLine(invoke: Invoke, repo: string): Promise<{ project: { id: string; name: string; trusted: boolean }; boardId: string; cardId: string }> {
  const { project, boardId } = await setupLineBoard(invoke, repo);
  const added = (await invoke('artifacts.boardApply', {
    id: boardId,
    ops: [{ op: 'add_card', title: CARD, column: 'Approved', body: 'Add feature.txt. [fake-scenario:review]' }],
  })) as { approved: string[]; results: Array<{ cardId?: string }> };
  const cardId = added.results[0]!.cardId!;
  expect(added.approved).toEqual([cardId]);
  return { project, boardId, cardId };
}
