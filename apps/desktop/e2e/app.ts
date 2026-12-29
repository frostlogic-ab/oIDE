import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

const appDir = resolve(import.meta.dirname, '..');

export interface LaunchedApp {
  app: ElectronApplication;
  userData: string;
  page: Page;
  consoleErrors: string[];
  close(): Promise<void>;
}

/** tools/fake-claude, so agent tests never need a real CLI or a login. */
export const FAKE_CLAUDE = resolve(appDir, '../../tools/fake-claude/bin', process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');
/** Replays real Antigravity `agy` recordings (tools/agy-fixtures, ADR 0030). */
export const AGY_REPLAY = resolve(appDir, '../../tools/agy-fixtures/bin', process.platform === 'win32' ? 'agy-replay.cmd' : 'agy-replay.mjs');
/** Replays real Codex `codex` recordings (tools/codex-fixtures, ADR 0040). */
export const CODEX_REPLAY = resolve(appDir, '../../tools/codex-fixtures/bin', process.platform === 'win32' ? 'codex-replay.cmd' : 'codex-replay.mjs');

/**
 * Launches the built app (out/main/index.js) with a throwaway userData folder. `env` adds variables,
 * e.g. `OIDE_CLAUDE_PATH` (CLI override) and `OIDE_E2E_TRUST=trust` (answers the trust dialog).
 * `OIDE_E2E_SETUP: ''` is a first start, which opens setup (it starts as left otherwise, without its tab), and a step's name opens setup there.
 * `OIDE_E2E_TIPS: ''` shows the one-time teaching tips (they start as seen otherwise).
 * `userData` runs on a folder the test made and removes itself (a restart on the same data); `args` go to Electron.
 */
export async function launchApp(extraEnv: Record<string, string> = {}, opts: { userDataPrefix?: string; userData?: string; args?: string[] } = {}): Promise<LaunchedApp> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), opts.userDataPrefix ?? 'oide-e2e-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v;
  env.OIDE_USER_DATA = userData;
  // Telemetry is always off in e2e (no first-run question, no network) unless a test opts in with a file sink.
  env.OIDE_TELEMETRY = '0';
  // No npm registry lookups from an open package.json (tests never reach the network).
  env.OIDE_NPM_REGISTRY = 'off';
  // One-time teaching tips start as seen, so they never cover what a test looks for (e2e/tips.spec.ts opts in).
  env.OIDE_E2E_TIPS = 'off';
  // Setup starts as left and its tab as hidden, so a fresh profile opens on Agents and nothing is added to it (e2e/setup.spec.ts asks for a first start).
  env.OIDE_E2E_SETUP = 'left';
  // Never the agy installed on this machine (ADR 0030): a path that does not exist, unless a test sets one.
  env.OIDE_AGY_PATH = join(appDir, 'e2e', 'no-agy');
  // Never the Codex CLI installed on this machine either (ADR 0040).
  env.OIDE_CODEX_PATH = join(appDir, 'e2e', 'no-codex');
  // Gate check runs never wait on the runner's CPU ("waiting for the machine"; checks.test.ts covers the wait).
  env.OIDE_E2E_CPU_LOAD = '0';
  // Windows stay off the desktop (no pop-ups, no stolen focus; main/hidden-windows.ts). OIDE_E2E_HEADED=1 shows them.
  if (process.env.OIDE_E2E_HEADED !== '1') env.OIDE_E2E_HIDDEN = '1';
  Object.assign(env, extraEnv);
  // A server with no X or Wayland display: Chromium's own headless display, so no Xvfb is needed. Headed keeps the error.
  // It has no mouse, so `(hover: hover)` is false and no `hover:` class applies: say there is one, as Xvfb does.
  const noDisplay = process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY && process.env.OIDE_E2E_HEADED !== '1';
  const app = await electron.launch({
    args: [join(appDir, 'out/main/index.js'), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...(noDisplay ? ['--ozone-platform=headless', '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'] : []), ...(opts.args ?? [])],
    cwd: appDir,
    env,
  });
  const page = await app.firstWindow();
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));
  await page.waitForLoadState('domcontentloaded');
  return {
    app,
    userData,
    page,
    consoleErrors,
    close: async () => {
      await app.close();
      if (opts.userData) return;
      // fs.promises.rm: some Node builds' rmSync silently skips non-ASCII paths on Windows.
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    },
  };
}

/**
 * A closed profile as an oIDE from before setup existed leaves it: the next start decides again whether it is new. With
 * `lastVersion: false` it has no last version either.
 */
export function forgetSetup(userData: string, { lastVersion = true }: { lastVersion?: boolean } = {}): void {
  const db = new DatabaseSync(join(userData, 'oide.db'));
  db.prepare(`DELETE FROM ui_state WHERE key = 'setup' OR key = ?`).run(lastVersion ? 'setup' : 'whats-new.last-version');
  db.close();
}

/**
 * Agents, on Tiles: for what only a tile shows (its prompt, badges and buttons). Agents opens on the Line. The
 * Projects sidebar is beside both. Needs an open project: without one there is no switch. The app keeps the choice, also over a reload.
 */
export async function openTiles(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  const tiles = page.getByRole('radiogroup', { name: 'Show agents' }).getByRole('radio', { name: 'Tiles' });
  await tiles.click();
  await expect(tiles).toBeChecked();
}

/**
 * In Focus: opens Review from the Inspector's Changes. In a narrow window the Inspector is hidden behind the header's
 * Inspector button, which opens it over the session; in a wide one it is already beside it, and there is no button.
 */
export async function reviewAllChanges(page: Page): Promise<void> {
  const changes = page.getByRole('tab', { name: 'Changes' });
  const inspector = page.getByRole('button', { name: 'Inspector', exact: true });
  // Focus is on screen once either shows.
  await expect(changes.or(inspector).first()).toBeVisible();
  if (!(await changes.isVisible())) await inspector.click();
  await changes.click();
  await page.getByRole('button', { name: 'Review all changes' }).click();
}
