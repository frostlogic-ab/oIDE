import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { AGY_REPLAY, CODEX_REPLAY } from './app';
import { gitIn, invoker, type Invoke } from './autopilot-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Settings with something in every list and long names in all of them (e2e/phone-settings-forms.spec.ts): two agent CLIs more, a
 * second account, two models of one's own, rules, a technique, a schedule, and a trusted project with checks and worktrees no
 * agent uses any more.
 */

export const PROJECT = 'storefront-checkout-and-payments';
/** Unmerged, with a worktree folder. */
export const LEFTOVER = 'oide/fit-the-payment-methods-list-and-its-dialogs-to-a-small-window';
/** Merged, with a worktree folder that has a file nobody committed. */
export const DIRTY_LEFTOVER = 'oide/remember-saved-cards';
export const LONG_CHECK = 'pnpm --filter @storefront/checkout-and-payments exec vitest run --reporter=default --reporter=json --outputFile=test-report.json';

export interface FilledSettings extends LaunchedWebApp {
  invoke: Invoke;
  projectId: string;
}

/** The folder the spec deletes, with the project in it. */
export function makeSettingsProject(): { root: string; repo: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-settings-forms-')));
  const repo = join(root, PROJECT);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'storefront', scripts: { typecheck: 'tsc --noEmit -p tsconfig.json', lint: 'eslint .', test: 'vitest run', build: 'vite build' } }, null, 2));
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  writeFileSync(
    join(repo, '.oide', 'checks.json'),
    JSON.stringify({
      version: 1,
      checks: [
        { id: 'unit', name: 'Unit and component tests', command: LONG_CHECK, timeoutSec: 900, rerunFiles: { command: 'pnpm vitest run {files}', report: 'test-report.json' } },
        { id: 'smoke', name: 'Smoke', command: 'node -e "process.exit(0)"', timeoutSec: 60 },
      ],
    }),
  );
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify({ version: 1, allow: ['Bash(pnpm --filter @storefront/checkout-and-payments exec vitest run:*)'], deny: ['Bash(git push:*)'] }));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('worktree', 'add', '-q', '-b', LEFTOVER, join(root, `${PROJECT}.worktrees`, 'payment-methods'));
  const there = gitIn(join(root, `${PROJECT}.worktrees`, 'payment-methods'));
  writeFileSync(join(root, `${PROJECT}.worktrees`, 'payment-methods', 'list.txt'), 'narrow\n');
  there('add', '-A');
  there('commit', '-q', '-m', 'Stack the payment methods in a small window');
  git('worktree', 'add', '-q', '-b', DIRTY_LEFTOVER, join(root, `${PROJECT}.worktrees`, 'saved-cards'));
  writeFileSync(join(root, `${PROJECT}.worktrees`, 'saved-cards', 'notes.txt'), 'not committed\n');
  return { root, repo };
}

/** Runs a command that asks in a dialog of the page, and says yes. */
export async function confirmed(page: Page, command: Promise<unknown>, answer: string): Promise<unknown> {
  await page.getByRole('button', { name: answer }).click();
  return command;
}

export async function launchFilledSettings(root: string, { phone = true }: { phone?: boolean } = {}): Promise<FilledSettings> {
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root, OIDE_AGY_PATH: AGY_REPLAY, OIDE_CODEX_PATH: CODEX_REPLAY }, { phone });
  const { page } = ctx;
  page.setDefaultTimeout(10_000);
  const invoke = invoker(page);
  const opened = invoke('projects.open', {});
  await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name: PROJECT, exact: true }).click();
  await page.getByRole('button', { name: 'Select this folder' }).click();
  await page.getByRole('button', { name: 'Trust project' }).click();
  const project = (await opened) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);

  const custom = [
    { id: 'local', name: 'Local Qwen 3 Coder', provider: 'local', baseUrl: 'http://127.0.0.1:9', model: 'qwen3-coder:30b-a3b-q4_K_M' },
    { id: 'gateway', name: 'Company gateway', provider: 'compatible-api', baseUrl: 'https://models.internal.storefront.example/anthropic/v1/production', model: 'claude-opus-via-the-company-gateway' },
  ];
  await confirmed(page, invoke('settings.update', { patch: { models: { custom: [custom[0]] } } }), 'Use this model');
  await confirmed(page, invoke('settings.update', { patch: { models: { custom } } }), 'Use this model');
  await invoke('accounts.add', { label: 'Second account for the evening work' });
  await invoke('settings.update', { patch: { claude: { allowBypass: true }, permissions: { humanPaths: ['packages/payments/src/providers/**/credentials/*.ts'] } } });
  await invoke('settings.saveTechnique', {
    technique: { id: 'tech-mine', name: 'Keep it small', description: 'Asks for the smallest change that does it.', text: 'Make the smallest change.', placement: 'first-message', builtIn: false, enabledByDefault: true, scope: 'global' },
  });
  await confirmed(
    page,
    invoke('schedules.save', {
      spec: { projectId: project.id, title: 'Look for updates', goal: 'Look for dependency updates in the checkout package and open one pull request for each', mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } },
      rule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '02:00' },
      enabled: true,
    }),
    'Switch on',
  );
  return Object.assign(ctx, { invoke, projectId: project.id });
}
