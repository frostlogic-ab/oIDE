import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * Files quick open and search in the built app (main's git ls-files index and git grep, the real
 * path guard): Ctrl/Cmd+K finds a file by name and opens it in Files, revealed in the tree;
 * Ctrl/Cmd+Shift+F finds text and replaces one match after the preview; the editor's minimap
 * scrolls the file when its slider is dragged.
 */

let ctx: LaunchedApp;
let repo: string;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const shots = join(import.meta.dirname, '../test-results');
type Invoke = (command: string, input: unknown) => Promise<unknown>;

const RETRY = `export const MAX_ATTEMPTS = 5;

export async function webhookRetry(send: () => Promise<void>) {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    try {
      return await send();
    } catch {
      await sleep(2 ** i * 100);
    }
  }
}
`;

function gitIn(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/**
 * A known state before a shortcut: the app is up, no dialog is open (a modal keymap scope would
 * swallow Ctrl+K), no toast is showing, and focus is on the page itself, so the key reaches the
 * app's keymap. Never a click at fixed coordinates: what sits there depends on which screen and
 * which empty state happen to be showing.
 */
async function knownState(page: Page): Promise<void> {
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const toasts = page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: /^Dismiss: / });
  // A toast may close by itself while it is being clicked (the keychain notice on a machine with no keyring): look again.
  await expect(async () => {
    if (await toasts.count()) await toasts.first().click({ timeout: 1_000 });
    await expect(toasts).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 20_000 });
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await expect(page.locator('body')).toBeFocused();
}

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-files-'));
  gitIn(repo, 'init', '-q', '-b', 'main');
  const files: Record<string, string> = {
    'README.md': '# billing\n\nRetries use MAX_ATTEMPTS from the webhooks folder.\n',
    'src/webhooks/webhookRetry.ts': RETRY,
    'src/webhooks/handler.ts': "import { webhookRetry } from './webhookRetry';\n",
    'src/invoices/invoice.ts': 'export const dueDay = 15;\n',
    'build/out.js': 'MAX_ATTEMPTS\n',
    '.gitignore': 'build/\n',
    'src/long.ts': Array.from({ length: 400 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n') + '\n',
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(repo, p, '..'), { recursive: true });
    writeFileSync(join(repo, p), c);
  }
  gitIn(repo, 'add', '-A');
  gitIn(repo, '-c', 'user.name=e2e', '-c', 'user.email=e2e@oide.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  await ctx.page.evaluate((path) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke('projects.open', { path }), repo);
  // The Wall knows the project ("No agents yet", not "Start a project" with its Open folder button) before any test starts.
  await expect(ctx.page.getByRole('main', { name: 'Agents' }).getByText('No agents yet', { exact: true })).toBeVisible({ timeout: 15_000 });
  mkdirSync(shots, { recursive: true });
});

test.afterAll(async () => {
  await ctx?.close();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('Ctrl+K finds a file by name and opens it in Files, revealed in the tree', async () => {
  const { page } = ctx;
  await knownState(page);
  await page.keyboard.press(`${mod}+K`);
  const bar = page.getByRole('dialog', { name: 'Command bar' });
  await expect(bar).toBeVisible();
  await page.keyboard.type('whkretry');
  const option = bar.getByRole('option', { name: /webhookRetry\.ts/ });
  await expect(option).toBeVisible();
  // The result sits under the Files heading: the one group that holds it (never loose "Files" text).
  await expect(bar.getByRole('group', { name: 'Files', exact: true }).getByRole('option', { name: /webhookRetry\.ts/ })).toBeVisible();
  await expect(bar.getByRole('option').first()).toContainText('webhookRetry.ts');
  await page.screenshot({ path: join(shots, 'files-quick-open.png') });
  await page.keyboard.press('Enter');
  await expect(bar).toBeHidden();

  await expect(page.getByRole('tablist', { name: 'Open files' }).getByRole('tab', { name: /webhookRetry\.ts/ })).toHaveAttribute('aria-selected', 'true');
  const tree = page.getByRole('tree', { name: /\(main\)/ });
  await expect(tree.getByRole('treeitem', { name: 'webhookRetry.ts', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('monaco-host').locator('.view-lines')).toContainText('MAX_ATTEMPTS');

  // ":line" opens at a line; ignored files are not indexed.
  await page.keyboard.press(`${mod}+K`);
  await page.keyboard.type('out.js');
  await page.waitForTimeout(300);
  await expect(bar.getByRole('option', { name: /out\.js/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('Ctrl+Shift+F finds text in files and replaces one match after the preview', async () => {
  const { page } = ctx;
  await page.getByRole('tree', { name: /\(main\)/ }).getByRole('treeitem', { name: 'webhookRetry.ts' }).focus();
  await page.keyboard.press(`${mod}+Shift+F`);
  const panel = page.getByRole('complementary', { name: 'Search' });
  await expect(panel).toBeVisible();
  const field = panel.getByRole('textbox', { name: 'Search text' });
  await expect(field).toBeFocused();
  await field.fill('MAX_ATTEMPTS');
  await expect(panel.getByText('3 results in 2 files')).toBeVisible();
  // build/ is ignored by .gitignore, so build/out.js is not searched
  await expect(panel.getByRole('list', { name: 'Matches in build/out.js' })).toHaveCount(0);

  await panel.getByRole('button', { name: 'Toggle replace' }).click();
  await panel.getByRole('textbox', { name: 'Replace with' }).fill('MAX_TRIES');
  await page.screenshot({ path: join(shots, 'files-search.png') });
  const line4 = panel.getByRole('button', { name: /Replace match at line 4, column \d+ of src\/webhooks\/webhookRetry\.ts/ });
  await line4.hover();
  await line4.click();
  const dialog = page.getByRole('dialog', { name: 'Replace 1 match?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-kind="add"]')).toContainText('i < MAX_TRIES; i++');
  await page.screenshot({ path: join(shots, 'files-replace-dialog.png') });
  await dialog.getByRole('button', { name: 'Replace 1 match' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Replaced 1 match in 1 file')).toBeVisible();
  await expect(panel.getByText('2 results in 2 files')).toBeVisible();

  const after = readFileSync(join(repo, 'src/webhooks/webhookRetry.ts'), 'utf8');
  expect(after).toBe(RETRY.replace('i < MAX_ATTEMPTS', 'i < MAX_TRIES'));
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('MAX_ATTEMPTS');

  // Clicking a result opens the file at that line.
  await panel.getByRole('list', { name: 'Matches in README.md' }).getByRole('button', { name: /^Line 3/ }).click();
  await expect(page.getByRole('tab', { name: /README\.md/ })).toHaveAttribute('aria-selected', 'true');
});

test('the minimap shows the file and scrolls the editor when its slider is dragged', async () => {
  const { page } = ctx;
  await knownState(page);
  await page.keyboard.press(`${mod}+K`);
  await page.keyboard.type('long.ts');
  await page.getByRole('dialog', { name: 'Command bar' }).getByRole('option', { name: /long\.ts/ }).click();
  await expect(page.getByRole('tab', { name: /long\.ts/ })).toHaveAttribute('aria-selected', 'true');
  const editor = page.locator('[data-testid="monaco-host"] .monaco-editor');
  await expect(editor.locator('.view-lines')).toContainText('line1 =');

  const minimap = editor.locator('.minimap');
  await expect(minimap).toBeVisible();
  const slider = minimap.locator('.minimap-slider');
  await expect(slider).toBeVisible();
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 5 + 400, { steps: 10 });
  await page.mouse.up();
  await expect(editor.locator('.view-lines')).not.toContainText('line1 =');
  await page.screenshot({ path: join(shots, 'files-minimap.png') });
});

test('no console errors', async () => {
  expect(ctx.consoleErrors).toEqual([]);
});
