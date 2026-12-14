import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * Artifact folders by drag and drop (screen-artifacts.md › Folders › Drag and drop): two folders made with New folder,
 * an artifact dragged into one, that folder dragged into the other, the artifact dragged back to the root through the
 * breadcrumb, and all of it still so after oIDE quits and starts again on the same profile.
 */
const profile = mkdtempSync(join(tmpdir(), 'oide-e2e-folders-'));
let ctx: LaunchedApp | undefined;
type Invoke = (command: string, input: unknown) => Promise<unknown>;

test.afterAll(async () => {
  await ctx?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});

async function restart(): Promise<LaunchedApp> {
  await ctx?.close();
  ctx = await launchApp({ OIDE_USER_DATA: profile });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  await expect(ctx.page.getByRole('navigation', { name: 'Primary' })).toBeVisible({ timeout: 15_000 });
  return ctx;
}

async function openArtifacts(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await nav.getByRole('link', { name: 'Artifacts' }).or(nav.getByRole('button', { name: 'Artifacts' })).first().click();
  await expect(page.getByRole('heading', { name: 'Artifacts', level: 1 })).toBeVisible();
}

const grid = (page: Page) => page.getByRole('tabpanel', { name: 'Artifacts' });
const tile = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}, folder`) });
const card = (page: Page) => grid(page).getByRole('button', { name: /E2E filed doc/ });
const crumb = (page: Page, name: string) => page.getByRole('navigation', { name: 'Folder' }).getByRole('button', { name, exact: true });

async function newFolder(page: Page, name: string) {
  await page.getByRole('button', { name: 'New folder' }).click();
  const field = page.getByRole('textbox', { name: 'Folder name' });
  await field.fill(name);
  await field.press('Enter');
  await expect(tile(page, name)).toBeVisible();
}

const library = (page: Page) =>
  page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return (await oide.invoke('artifacts.folders', {})) as { folders: Array<{ id: string; name: string; parentId?: string }>; placement: Record<string, string> };
  });

test('drag an artifact into a folder, that folder into another, and the artifact back to the root; it survives a restart', async () => {
  let { page } = await restart();
  const id = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.create', { title: 'E2E filed doc', kind: 'doc', location: 'app-data', content: '# Filed\n' })) as { id: string };
    return meta.id;
  });
  await openArtifacts(page);
  await expect(card(page)).toBeVisible();
  await newFolder(page, 'Inbox');
  await newFolder(page, 'Archive');

  // The artifact into Inbox.
  await card(page).dragTo(tile(page, 'Inbox'));
  await expect(page.getByText('Moved E2E filed doc to Inbox')).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(tile(page, 'Inbox')).toContainText('1 artifact');

  // Inbox into Archive.
  await tile(page, 'Inbox').dragTo(tile(page, 'Archive'));
  await expect(page.getByText('Moved Inbox to Archive')).toBeVisible();
  await expect(tile(page, 'Inbox')).toHaveCount(0);
  await expect(tile(page, 'Archive')).toContainText('1 artifact');

  // Into Archive › Inbox, then the artifact back to the root through the breadcrumb.
  await tile(page, 'Archive').dblclick();
  await tile(page, 'Inbox').dblclick();
  await expect(card(page)).toBeVisible();
  await card(page).dragTo(crumb(page, 'Artifacts'));
  await expect(page.getByText('Moved E2E filed doc to Artifacts')).toBeVisible();
  await expect(page.getByText('This folder is empty.')).toBeVisible();
  // No file-drop overlay ever showed for these drags.
  await expect(page.getByText(/Drop files to make an artifact/)).toHaveCount(0);

  const check = async () => {
    const lib = await library(page);
    const archive = lib.folders.find((f) => f.name === 'Archive')!;
    const inbox = lib.folders.find((f) => f.name === 'Inbox')!;
    expect(archive.parentId).toBeUndefined();
    expect(inbox.parentId).toBe(archive.id);
    expect(lib.placement[id]).toBeUndefined();
  };
  await check();

  ({ page } = await restart());
  await check();
  await openArtifacts(page);
  // The root again (Back history does not outlive a restart): Archive and the artifact.
  await crumb(page, 'Artifacts').click();
  await expect(tile(page, 'Archive')).toBeVisible();
  await expect(card(page)).toBeVisible();
  await tile(page, 'Archive').dblclick();
  await expect(tile(page, 'Inbox')).toBeVisible();
  await page.screenshot({ path: join(import.meta.dirname, '../test-results', 'artifact-folders-after-restart.png') });
});
