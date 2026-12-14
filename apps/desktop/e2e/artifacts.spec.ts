import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Artifact editors in the built app (production CSP, file:// renderer, lazy chunks): edit a doc in
 * Monaco and save version 2; open a whiteboard in the embedded Excalidraw with its bundled fonts;
 * draw a Sketch from a design's Agent panel and attach it as an image.
 */

let ctx: LaunchedApp;
type Invoke = (command: string, input: unknown) => Promise<unknown>;

test.beforeAll(async () => {
  ctx = await launchApp();
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
});

test.afterAll(async () => {
  await ctx?.close();
});

const shots = join(import.meta.dirname, '../test-results');

/**
 * Monaco's own keys: "end of document" is Cmd+Down on macOS (Ctrl+End elsewhere), and the save
 * command is bound to CtrlCmd+S (Cmd+S on macOS). Ctrl+End / Ctrl+S do nothing in Monaco on a Mac.
 */
const MAC = process.platform === 'darwin';
const DOC_END = MAC ? 'Meta+ArrowDown' : 'Control+End';
const SAVE = 'ControlOrMeta+s';

/** The Artifacts library, from the left rail (each test gets there itself, so a retry can run alone). */
async function openArtifacts(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Artifacts' })
    .or(page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts' }))
    .first()
    .click();
}

/**
 * Opens a design's Layers panel. Its open state is app-wide (it stays open when another design
 * opens), so an earlier test may have left it open: click the toggle only when it is not pressed.
 */
async function openLayers(viewer: Locator): Promise<void> {
  const toggle = viewer.getByRole('button', { name: 'Layers', exact: true });
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

test('edit a doc artifact in Monaco and save it as version 2', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  await page.getByRole('button', { name: '+ New artifact' }).click();
  const dialog = page.getByRole('dialog', { name: 'New artifact' });
  // It opens on creating a new artifact; importing from a link or files is the secondary path.
  await expect(dialog.getByLabel('Title', { exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'A claude.ai or Figma link' }).click();
  await expect(dialog.getByRole('radio', { name: 'A claude.ai or Figma link' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('textbox', { name: 'Link' }).fill('https://claude.ai/chat/0f8fad5b-d9cb-469f-a165-70867728950e');
  await expect(dialog.getByRole('alert')).toContainText('chat link, not an artifact link');
  await expect(dialog.getByRole('button', { name: 'Retrieve' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Create a new one instead' }).click();
  await dialog.getByLabel('Title', { exact: true }).fill('E2E retry notes');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'E2E retry notes', level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Open', exact: true }).click();
  const viewer = page.getByRole('region', { name: 'E2E retry notes (open)' });
  await expect(viewer.getByText('Doc · Personal · v1')).toBeVisible();
  // The agent lives on the left; the content pane switches between Preview and Code.
  await expect(viewer.getByRole('complementary', { name: /agent/i }).first()).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-agent-panel.png') });
  await viewer.getByRole('radio', { name: 'Code' }).click();
  const editor = viewer.locator('.monaco-editor .view-lines');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('# Retry policy\n\nBack off with **jitter**.\n');
  // Every key is in the editor before the view switches (SourceEditor once wrote a render's stale
  // value back over keys typed meanwhile, which lost the end of this line on the macOS runner).
  await expect(editor).toContainText('jitter');
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();
  // The preview shows the unsaved draft.
  await viewer.getByRole('radio', { name: 'Preview' }).click();
  await expect(
    viewer.getByRole('region', { name: 'Preview of E2E retry notes' }).locator('strong'),
  ).toHaveText('jitter');

  await page.keyboard.press(SAVE);
  await expect(viewer.getByText('Doc · Personal · v2')).toBeVisible();
  await expect(viewer.getByText('Unsaved changes')).toHaveCount(0);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, 'artifact-doc-editor.png') });

  // The store has version 2 with the edit, saved by the user.
  const id = await page.evaluate(async () => {
    const list = (await (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(
      'artifacts.list',
      {},
    )) as Array<{ id: string; title: string }>;
    return list.find((a) => a.title === 'E2E retry notes')!.id;
  });
  const detail = (await page.evaluate(
    (i) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke('artifacts.get', { id: i }),
    id,
  )) as {
    meta: { version: number };
    content: string;
    versions: Array<{ version: number; author: string }>;
  };
  expect(detail.meta.version).toBe(2);
  expect(detail.content).toContain('Back off with **jitter**.');
  expect(detail.versions.map((v) => `${v.version}:${v.author}`)).toEqual(['2:user', '1:user']);

  // Back in the library, History lists v2.
  await viewer.getByRole('button', { name: 'Artifacts' }).click();
  await expect(page.getByRole('region', { name: 'History' }).getByText(/^v2 · edited by you/)).toBeVisible();
});

test('a whiteboard opens in Excalidraw with bundled fonts and no CSP violations', async () => {
  const { page } = ctx;
  const violations: string[] = [];
  page.on('console', (m) => /Content Security Policy|esm\.sh/.test(m.text()) && violations.push(m.text()));
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));

  await openArtifacts(page);
  await page.getByRole('button', { name: '+ New artifact' }).click();
  const dialog = page.getByRole('dialog', { name: 'New artifact' });
  // The dialog always opens on creating a new artifact.
  await dialog.getByLabel('Title', { exact: true }).fill('E2E board');
  await dialog
    .getByRole('radio', { name: 'Whiteboard' })
    .or(dialog.getByRole('button', { name: 'Whiteboard' }))
    .first()
    .click();
  await dialog.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  const viewer = page.getByRole('region', { name: 'E2E board (open)' });
  await expect(viewer.locator('.excalidraw canvas').first()).toBeVisible({ timeout: 20_000 });

  // Draw a rectangle with the keyboard tool shortcut and save it as v2.
  const box = (await viewer.locator('.excalidraw').boundingBox())!;
  await page.keyboard.press('r');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 90, { steps: 6 });
  await page.mouse.up();
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();
  await viewer.getByRole('button', { name: 'Save' }).click();
  await expect(viewer.getByText('Whiteboard · Personal · v2')).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-whiteboard-editor.png') });

  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    const faces = [...document.fonts].filter((f) => f.family === 'Excalifont' || f.family === 'Assistant');
    return {
      loaded: faces.filter((f) => f.status === 'loaded').length,
      error: faces.filter((f) => f.status === 'error').length,
      asset: (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH,
    };
  });
  expect(fonts.asset).toMatch(/^file:\/\/.*\/excalidraw-assets\/$/);
  expect(fonts.loaded).toBeGreaterThan(0);
  expect(fonts.error).toBe(0);
  expect(violations).toEqual([]);
  expect(failed.filter((f) => /woff2|esm\.sh/.test(f))).toEqual([]);
});

test('a claude.ai link alone is refused and creates nothing', async () => {
  const { page } = ctx;
  const out = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const before = ((await oide.invoke('artifacts.list', {})) as unknown[]).length;
    let error = '';
    try {
      await oide.invoke('artifacts.import', { url: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm' });
    } catch (e) {
      error = (e as Error).message;
    }
    let chat = '';
    try {
      await oide.invoke('artifacts.import', { url: 'https://claude.ai/chat/0f8fad5b-d9cb-469f-a165-70867728950e', content: '<p>x</p>' });
    } catch (e) {
      chat = (e as Error).message;
    }
    const after = ((await oide.invoke('artifacts.list', {})) as unknown[]).length;
    return { before, after, error, chat };
  });
  expect(out.error).toMatch(/invalid_input.*Paste the artifact's code/);
  expect(out.chat).toMatch(/chat link/);
  expect(out.after).toBe(out.before);
});

test('a pasted claude.ai React design renders offline in the preview frame', async () => {
  const { page } = ctx;
  const violations: string[] = [];
  page.on('console', (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  const jsx = [
    "import React, { useState } from 'react';",
    "import { Camera } from 'lucide-react';",
    '',
    'export default function Pricing() {',
    '  const [n] = useState(3);',
    '  return (',
    '    <div className="p-4">',
    '      <Camera size={20} />',
    '      <h1 className="text-red-500">Plans {n}</h1>',
    '    </div>',
    '  );',
    '}',
    '',
  ].join('\n');
  const { url, entry } = await page.evaluate(async (content) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.import', { url: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm', content })) as { id: string; entry: string };
    const { url } = (await oide.invoke('artifacts.previewUrl', { id: meta.id })) as { url: string };
    return { url, entry: meta.entry };
  }, jsx);
  expect(entry).toBe('App.jsx');
  // The same frame the Artifacts screen uses: sandboxed, opaque origin.
  await page.evaluate((src) => {
    const f = document.createElement('iframe');
    f.id = 'e2e-react-preview';
    f.setAttribute('sandbox', 'allow-scripts');
    f.src = src;
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:480px;height:320px;background:#fff;z-index:99999';
    document.body.appendChild(f);
  }, url);
  const frame = page.frameLocator('#e2e-react-preview');
  await expect(frame.getByRole('heading', { name: 'Plans 3' })).toBeVisible({ timeout: 20_000 });
  await expect(frame.locator('svg.lucide-camera')).toHaveCount(1);
  // Tailwind's browser build styled the utility class offline.
  await expect(frame.getByRole('heading', { name: 'Plans 3' })).not.toHaveCSS('color', 'rgb(0, 0, 0)');
  await page.screenshot({ path: join(shots, 'artifact-react-preview.png') });
  await page.evaluate(() => document.getElementById('e2e-react-preview')?.remove());
  expect(violations).toEqual([]);
});

test('History shows a past version as it looked: a multi-file version with its CSS and image, a React version rendered (ADR 0048)', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  // A 1x1 PNG, so the image really decodes in the frame.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await page.evaluate(async (png) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const site = (await oide.invoke('artifacts.create', {
      title: 'E2E history site',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><head><link rel="stylesheet" href="css/site.css"></head><body><h1>Old look</h1><img alt="Shot" src="shots/a.png" width="40" height="40"></body></html>',
    })) as { id: string };
    // v2: the CSS (red) and the image; v3: the CSS turns blue and the heading changes.
    await oide.invoke('artifacts.writeFiles', { id: site.id, files: [{ path: 'css/site.css', encoding: 'utf8', data: 'h1{color:rgb(200, 0, 0)}' }, { path: 'shots/a.png', encoding: 'base64', data: png }] });
    await oide.invoke('artifacts.writeFiles', {
      id: site.id,
      files: [
        { path: 'css/site.css', encoding: 'utf8', data: 'h1{color:rgb(0, 0, 200)}' },
        { path: 'index.html', encoding: 'utf8', data: '<!doctype html><html><head><link rel="stylesheet" href="css/site.css"></head><body><h1>New look</h1></body></html>' },
      ],
    });
    const jsx = (text: string) => `export default function App() {\n  return <h1>${text}</h1>;\n}\n`;
    const app = (await oide.invoke('artifacts.create', { title: 'E2E history react', kind: 'design', location: 'app-data', content: jsx('React one') })) as { id: string; entry: string };
    if (!/\.jsx$/.test(app.entry)) throw new Error(`expected a React entry, got ${app.entry}`);
    await oide.invoke('artifacts.save', { id: app.id, content: jsx('React two') });
  }, png);

  const pane = page.getByRole('complementary', { name: 'Artifact details' });
  await page.getByRole('button', { name: /E2E history site/ }).first().click();
  await expect(pane.frameLocator('iframe').getByRole('heading', { name: 'New look' })).toBeVisible({ timeout: 20_000 });
  await pane.getByRole('button', { name: /^v2 ·/ }).click();
  await expect(pane.getByRole('status')).toContainText('Viewing v2 (current is v3)');
  await expect(pane.locator('iframe')).toHaveAttribute('src', /__oide\/v\/2\/index\.html$/);
  const old = pane.frameLocator('iframe');
  await expect(old.getByRole('heading', { name: 'Old look' })).toHaveCSS('color', 'rgb(200, 0, 0)', { timeout: 20_000 });
  await expect.poll(() => old.getByRole('img', { name: 'Shot' }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1);
  await page.screenshot({ path: join(shots, 'artifact-history-multi-file.png') });
  await pane.getByRole('button', { name: 'Back to latest' }).click();
  await expect(pane.frameLocator('iframe').getByRole('heading', { name: 'New look' })).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: /E2E history react/ }).first().click();
  await expect(pane.frameLocator('iframe').getByRole('heading', { name: 'React two' })).toBeVisible({ timeout: 20_000 });
  await pane.getByRole('button', { name: /^v1 ·/ }).click();
  await expect(pane.locator('iframe')).toHaveAttribute('src', /__oide\/v\/1\/index\.html$/);
  await expect(pane.frameLocator('iframe').getByRole('heading', { name: 'React one' })).toBeVisible({ timeout: 20_000 });
  await expect(pane.getByText("can't be previewed here")).toHaveCount(0);
  await page.screenshot({ path: join(shots, 'artifact-history-react.png') });
});

test("Compare › Visual renders two versions of a React design side by side and overlaid, with synced scroll", async () => {
  const { page } = ctx;
  await openArtifacts(page);
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const jsx = (text: string, bg: string, pad: number) =>
      `export default function App() {
  return (
    <main style={{ background: '${bg}', padding: ${pad}, minHeight: 2400, fontFamily: 'sans-serif' }}>
      <h1>${text}</h1>
      <p>Plans for every team.</p>
    </main>
  );
}
`;
    const app = (await oide.invoke('artifacts.create', { title: 'E2E compare react', kind: 'design', location: 'app-data', content: jsx('Pricing, tight', 'rgb(240, 240, 255)', 8) })) as { id: string; entry: string };
    if (!/\.jsx$/.test(app.entry)) throw new Error(`expected a React entry, got ${app.entry}`);
    await oide.invoke('artifacts.save', { id: app.id, content: jsx('Pricing, roomy', 'rgb(255, 244, 230)', 48) });
  });

  await page.getByRole('button', { name: /E2E compare react/ }).first().click();
  await page.getByRole('complementary', { name: 'Artifact details' }).getByRole('button', { name: 'Compare versions' }).click();
  const viewer = page.getByRole('region', { name: /E2E compare react \(open\)/ });
  await expect(viewer.getByRole('radiogroup', { name: 'Compare as' }).getByRole('radio', { name: 'Visual' })).toHaveAttribute('aria-checked', 'true');
  const from = viewer.getByTitle('Preview of E2E compare react, v1');
  const to = viewer.getByTitle('Preview of E2E compare react, v2');
  await expect(from).toHaveAttribute('src', /__oide\/v\/1\/index\.html$/);
  await expect(to).toHaveAttribute('src', /__oide\/v\/2\/index\.html$/);
  await expect(viewer.frameLocator('iframe[title$=", v1"]').getByRole('heading', { name: 'Pricing, tight' })).toBeVisible({ timeout: 20_000 });
  await expect(viewer.frameLocator('iframe[title$=", v2"]').getByRole('heading', { name: 'Pricing, roomy' })).toBeVisible({ timeout: 20_000 });
  await expect(viewer.getByText("can't be previewed here")).toHaveCount(0);

  // Synced scroll: scrolling v1 scrolls v2 to the same offset, also on pages with smooth scrolling
  // (the follower jumps; it does not animate and pull the page the person scrolls back).
  const frameOf = (path: string) => page.frames().find((f) => f.url().includes(path))!;
  const scrollOf = (path: string) => frameOf(path).evaluate(() => window.scrollY);
  for (const path of ['/__oide/v/1/', '/__oide/v/2/']) await frameOf(path).evaluate(() => void (document.documentElement.style.scrollBehavior = 'smooth'));
  await from.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => scrollOf('/__oide/v/1/')).toBeGreaterThan(100);
  await expect.poll(async () => Math.abs((await scrollOf('/__oide/v/2/')) - (await scrollOf('/__oide/v/1/')))).toBeLessThan(2);
  const scrolled = await scrollOf('/__oide/v/1/');
  await page.waitForTimeout(1000);
  expect(await scrollOf('/__oide/v/1/')).toBe(scrolled);
  expect(await scrollOf('/__oide/v/2/')).toBe(scrolled);
  await page.mouse.wheel(0, -600);
  await expect.poll(() => scrollOf('/__oide/v/2/')).toBe(0);
  await page.screenshot({ path: join(shots, 'artifact-compare-visual-side.png') });

  await viewer.getByRole('radio', { name: 'Overlay' }).click();
  const divider = viewer.getByRole('slider', { name: 'Overlay divider' });
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '40');
  await page.screenshot({ path: join(shots, 'artifact-compare-visual-overlay.png') });

  await viewer.getByRole('radiogroup', { name: 'Compare as' }).getByRole('radio', { name: 'Code' }).click();
  await expect(viewer.getByTestId('artifact-version-diff')).toBeVisible();
});

test('point and comment: pick an element in the design preview and queue the comment for the agent', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    await oide.invoke('artifacts.create', { title: 'E2E landing', kind: 'design', location: 'app-data', content: '<!doctype html><html><body><main><h1 class="hero">Pricing that scales</h1><p>Plans</p></main></body></html>' });
  });
  await page.getByRole('button', { name: /E2E landing/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E landing (open)' });
  await expect(viewer.getByRole('radio', { name: 'Preview' })).toHaveAttribute('aria-checked', 'true');
  const frame = viewer.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: 'Pricing that scales' })).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Comment' }).click();
  await expect(viewer.getByRole('button', { name: 'Comment' })).toHaveAttribute('aria-pressed', 'true');
  // The served picker (oide-artifact://…/__oide/picker.js) reports the clicked element to the screen.
  // Its two steps are waited for apart, so a failure says which one broke. 1: the frame's page is in
  // pick mode (the picker shows a crosshair).
  const heading = frame.getByRole('heading', { name: 'Pricing that scales' });
  await expect(frame.locator('html')).toHaveCSS('cursor', 'crosshair');
  // 2: the pointer reaches that page: hovering the heading draws the picker's outline. On the ubuntu
  // and windows runners, a pointer sent into a design frame just opened after the earlier tests
  // sometimes never reached its page (no outline, so no pick); the retry, in a fresh app, passed. So
  // the hover is tried again until the outline shows. The click then has to pick.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await heading.hover();
    await expect(frame.locator('[data-oide-picker]').first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await heading.click();
  const box = page.getByLabel('What should change here?');
  await expect(box).toBeVisible();
  await expect(page.getByText('Pricing that scales', { exact: false }).first()).toBeVisible();
  await box.fill('Make the heading smaller and left-aligned.');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send 1 to agent' })).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-point-and-comment.png') });
});

test('Sketch from the Agent panel of a design: draw a rectangle and attach it as an image, with no CSP violations', async () => {
  const { page } = ctx;
  const violations: string[] = [];
  page.on('console', (m) => /Content Security Policy|esm\.sh/.test(m.text()) && violations.push(m.text()));
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));

  await openArtifacts(page);
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    await oide.invoke('artifacts.create', { title: 'E2E sketch target', kind: 'design', location: 'app-data', content: '<!doctype html><html><body><h1>Settings</h1></body></html>' });
  });
  await page.getByRole('button', { name: /E2E sketch target/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E sketch target (open)' });
  const panel = viewer.getByRole('complementary', { name: /agent/i }).first();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Sketch' }).click();

  // The lazy chunk loads Excalidraw in a large dialog.
  const dialog = page.getByRole('dialog', { name: 'Sketch' });
  await expect(dialog.locator('.excalidraw canvas').first()).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole('button', { name: /Attach sketch/ })).toBeDisabled();
  await expect(dialog.getByText('Draw something first.')).toBeVisible();

  const box = (await dialog.locator('.excalidraw').boundingBox())!;
  await page.keyboard.press('r');
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(dialog.getByRole('button', { name: /Attach sketch/ })).toBeEnabled();
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, 'sketch-dialog.png') });
  await dialog.getByRole('button', { name: /Attach sketch/ }).click();
  await expect(dialog).toHaveCount(0);

  // The tray shows the sketch with its thumbnail (a real PNG) and Edit sketch.
  const tray = panel.getByRole('list', { name: 'Attachments' });
  await expect(tray).toContainText('sketch.png');
  const thumb = tray.getByRole('button', { name: 'Edit sketch.png' }).locator('img');
  await expect(thumb).toHaveAttribute('src', /^data:image\/png;base64,/);
  // Dark lines on white (the model reads them best on light), whatever the canvas theme.
  const pixels = await thumb.evaluate((img: HTMLImageElement) => {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 80 && d[i + 1]! < 80 && d[i + 2]! < 80) dark++;
    return { width: c.width, corner: [d[0], d[1], d[2]], dark };
  });
  expect(pixels.width).toBeGreaterThan(100);
  expect(pixels.corner).toEqual([255, 255, 255]);
  expect(pixels.dark).toBeGreaterThan(100);
  await expect(tray.getByRole('button', { name: 'Edit sketch', exact: true })).toBeVisible();
  await page.screenshot({ path: join(shots, 'sketch-attached.png') });

  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((f) => (f.family === 'Excalifont' || f.family === 'Assistant') && f.status === 'error').length;
  });
  expect(fonts).toBe(0);
  expect(violations).toEqual([]);
  expect(failed.filter((f) => /woff2|esm\.sh/.test(f))).toEqual([]);

  // Leave the panel empty for the tests after this one.
  await tray.getByRole('button', { name: 'Remove sketch.png' }).click();
  await expect(tray).toHaveCount(0);
});

test('Styles: changing --accent recolours every page of a multi-page design after Save', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.create', {
      title: 'E2E styled site',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><h1>Home page</h1><a href="about.html">About</a></body></html>',
    })) as { id: string; version: number };
    await oide.invoke('artifacts.writeFiles', {
      id: meta.id,
      baseVersion: meta.version,
      files: [
        { path: 'styles.css', encoding: 'utf8', data: ':root {\n  --accent: #7AA2F7;\n}\nh1 { color: var(--accent); }\n' },
        { path: 'about.html', encoding: 'utf8', data: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><h1>About page</h1></body></html>' },
      ],
    });
  });
  await page.getByRole('button', { name: /E2E styled site/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E styled site (open)' });
  const frame = viewer.frameLocator('iframe');
  const colour = (name: string) => frame.getByRole('heading', { name }).evaluate((el) => getComputedStyle(el).color);
  await expect(frame.getByRole('heading', { name: 'Home page' })).toBeVisible({ timeout: 20_000 });
  expect(await colour('Home page')).toBe('rgb(122, 162, 247)');

  await viewer.getByRole('button', { name: 'Select' }).click();
  const styles = page.getByRole('region', { name: 'Styles' });
  const field = styles.getByRole('textbox', { name: 'Value of --accent' });
  await expect(field).toHaveValue('#7AA2F7', { timeout: 20_000 });
  await field.fill('#F2C078');
  // Live in the frame before anything is saved.
  await expect.poll(() => colour('Home page')).toBe('rgb(242, 192, 120)');
  await page.screenshot({ path: join(shots, 'artifact-styles-edit.png') });
  // The variable changes' strip (Discard / Save) sits at the foot of the Design panel, whatever is selected.
  const saveVars = page.getByRole('complementary', { name: 'Design' }).getByRole('button', { name: 'Save variable changes' });
  await saveVars.click();
  await expect(saveVars).toBeHidden();
  await expect(page.getByText(/Saved E2E styled site as v3/)).toBeVisible();

  // After Save the frame reloads from the saved files: both pages read the new value.
  await viewer.getByRole('button', { name: 'Select' }).click();
  await expect(viewer.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => colour('Home page'), { timeout: 20_000 }).toBe('rgb(242, 192, 120)');
  await frame.getByRole('link', { name: 'About' }).click();
  await expect(frame.getByRole('heading', { name: 'About page' })).toBeVisible({ timeout: 20_000 });
  expect(await colour('About page')).toBe('rgb(242, 192, 120)');
});

test("Design panel: a heading's size and colour, changed by hand and saved with Ctrl+S, make one version that Compare and the next read show", async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const made = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return (await oide.invoke('artifacts.create', {
      title: 'E2E direct edits',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><body><main><h1 style="margin: 0">Pricing that scales</h1><p>Plans</p></main></body></html>',
    })) as { id: string; entry: string };
  });
  await page.getByRole('button', { name: /E2E direct edits/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E direct edits (open)' });
  const frame = viewer.frameLocator('iframe');
  const heading = frame.getByRole('heading', { name: 'Pricing that scales' });
  await expect(heading).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Select' }).click();
  await heading.click();
  const panel = page.getByRole('complementary', { name: 'Design' });
  const size = panel.getByLabel('Font size', { exact: true });
  await expect(size).toBeVisible();
  // An h1 is 32px already (2em): 40 is a change.
  await size.fill('40');
  await size.press('Enter');
  // Live in the frame before anything is saved.
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).fontSize)).toBe('40px');
  const hex = panel.getByLabel('Text colour: hex', { exact: true });
  await hex.fill('#1E2430');
  await hex.press('Enter');
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(30, 36, 48)');
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-design-direct-edits.png') });

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E direct edits as v2/)).toBeVisible();
  await expect(viewer.getByText('Unsaved changes')).toBeHidden();
  // What an agent's next artifacts_read gets: the merged style attribute, other declarations kept.
  const saved = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      const file = (await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string };
      const got = (await oide.invoke('artifacts.get', { id })) as { meta: { version: number }; versions: Array<{ version: number; note?: string }> };
      return { text: file.data, version: got.meta.version, note: got.versions.find((v) => v.version === got.meta.version)?.note };
    },
    { id: made.id, entry: made.entry },
  );
  expect(saved.version).toBe(2);
  expect(saved.note).toBe('Edited in the Design panel: 2 changes');
  expect(saved.text).toContain('<h1 style="margin: 0; font-size: 40px; color: #1E2430;">Pricing that scales</h1>');
  // The preview reloads on v2 with the saved style.
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).fontSize), { timeout: 20_000 }).toBe('40px');

  // Compare (v1 › v2) shows the change on that tag: a design opens on Visual, its Code shows the tag.
  await viewer.getByRole('radio', { name: 'Compare' }).click();
  await expect(viewer.getByText(/Comparing v1 with v2/)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: join(shots, 'artifact-design-direct-edits-compare-visual.png') });
  await viewer.getByRole('radiogroup', { name: 'Compare as' }).getByRole('radio', { name: 'Code' }).click();
  await expect(viewer.getByRole('combobox', { name: 'To' })).toContainText('edited in the Design panel: 2 changes');
  // The changed line, on the modified side (Monaco writes spaces as U+00A0 and adds a colour swatch: whitespace normalised).
  await expect
    .poll(async () => ((await viewer.locator('.editor.modified .view-lines:not(.line-delete)').first().textContent()) ?? '').replace(/\s+/g, ' '), { timeout: 20_000 })
    .toContain('<h1 style="margin: 0; font-size: 40px; color: #1E2430;">');
  await page.screenshot({ path: join(shots, 'artifact-design-direct-edits-compare.png') });
});

test('Layers: dragging a section above another and pressing Ctrl+S reorders it in index.html', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const hero = '  <section id="hero">\n    <h1>Hero</h1>\n  </section>\n';
  const pricingBlock = '  <section id="pricing">\n    <h2>Pricing</h2>\n  </section>\n';
  const html = `<!doctype html>\n<html>\n<body>\n${hero}${pricingBlock}</body>\n</html>\n`;
  const made = await page.evaluate(async (content) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return (await oide.invoke('artifacts.create', { title: 'E2E layers', kind: 'design', location: 'app-data', content })) as { id: string; entry: string };
  }, html);
  await page.getByRole('button', { name: /E2E layers/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E layers (open)' });
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Hero' })).toBeVisible({ timeout: 20_000 });
  await openLayers(viewer);
  const layers = page.getByRole('complementary', { name: 'Layers' });
  const heroRow = layers.getByRole('treeitem', { name: /^hero, frame/ });
  const pricingRow = layers.getByRole('treeitem', { name: /^pricing, frame/ });
  await expect(pricingRow).toBeVisible({ timeout: 20_000 });
  // Onto the top edge of the hero row: before it.
  await pricingRow.dragTo(heroRow, { targetPosition: { x: 40, y: 2 } });
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();
  // Live in the frame, and in the tree, before anything is saved.
  await expect(layers.getByRole('treeitem').first()).toHaveAccessibleName(/^pricing, frame/);
  await page.screenshot({ path: join(shots, 'artifact-design-layers.png') });
  // A right-click selects the row (Select turns on, the Design panel shows it) and opens its actions.
  await layers.getByRole('treeitem', { name: /^Hero, text/ }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Actions for Hero' });
  await expect(menu.getByRole('menuitem', { name: /Group into a frame/ })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Design' })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: join(shots, 'artifact-design-layers-menu.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E layers as v2/)).toBeVisible();
  const text = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      return ((await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string }).data;
    },
    { id: made.id, entry: made.entry },
  );
  expect(text).toBe(html.replace(hero + pricingBlock, pricingBlock + hero));
});

test('Insert: a block from another page and a new text, inserted from Assets and the toolbar, saved, show in the preview', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const home = `<!doctype html>
<html>
<body>
  <main>
    <h1>Home</h1>
  </main>
</body>
</html>
`;
  const about = `<!doctype html>
<html>
<body>
  <article data-oide-block="Card" style="padding: 8px">
    <h3>Card title</h3>
  </article>
</body>
</html>
`;
  const made = await page.evaluate(
    async ({ home, about }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      const meta = (await oide.invoke('artifacts.create', { title: 'E2E insert', kind: 'design', location: 'app-data', content: home })) as { id: string; entry: string; version: number };
      await oide.invoke('artifacts.writeFiles', { id: meta.id, baseVersion: meta.version, files: [{ path: 'about.html', encoding: 'utf8', data: about }] });
      return meta;
    },
    { home, about },
  );
  await page.getByRole('button', { name: /E2E insert/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E insert (open)' });
  const frame = viewer.frameLocator('iframe[title="Preview of E2E insert"]');
  await expect(frame.getByRole('heading', { name: 'Home' })).toBeVisible({ timeout: 20_000 });

  // Assets › Blocks lists the block of about.html; Enter on it inserts a copy at the end of this page, live.
  await openLayers(viewer);
  await page.getByRole('complementary', { name: 'Layers' }).getByRole('tab', { name: 'Assets' }).click();
  const assets = page.getByRole('complementary', { name: 'Assets' });
  const block = assets.getByRole('button', { name: 'Card, block from about.html' });
  await expect(block).toBeVisible({ timeout: 20_000 });
  await block.focus();
  await page.keyboard.press('Enter');
  await expect(frame.getByRole('heading', { name: 'Card title' })).toBeVisible({ timeout: 20_000 });
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-design-insert-block.png') });

  // Insert › Text with the copy selected (it holds elements): a paragraph inside it, last, edited in place.
  await viewer.getByRole('group', { name: 'Insert' }).getByRole('button', { name: 'Insert Text' }).click();
  await expect(frame.locator('p[contenteditable]')).toBeFocused();
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await expect(frame.getByText('Welcome', { exact: true })).toBeVisible();

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E insert as v3/)).toBeVisible({ timeout: 20_000 });
  const text = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      return ((await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string }).data;
    },
    { id: made.id, entry: made.entry },
  );
  expect(text).toContain(`  <article data-name="Card" style="padding: 8px">
    <h3>Card title</h3>
    <p>Welcome</p>
  </article>
</body>`);
  expect(text).not.toContain('data-oide');
  // The preview reloads on v3 from the saved file and shows both.
  await expect(frame.getByRole('heading', { name: 'Card title' })).toBeVisible({ timeout: 20_000 });
  await expect(frame.getByText('Welcome', { exact: true })).toBeVisible();
  await page.screenshot({ path: join(shots, 'artifact-design-insert-saved.png') });
});

test("Design panel on a Tailwind React design: a button's fill becomes its bg-* class in App.jsx, and a class chip adds one", async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const jsx = [
    'export default function Hero() {',
    '  const plans = ["Starter", "Pro"];',
    '  return (',
    '    <main className="min-h-screen bg-slate-950 p-8">',
    '      <h1 className="text-xl font-bold text-white">Pricing</h1>',
    '      <button className="mt-4 px-4 py-2 rounded-lg bg-slate-800 text-white">Get started</button>',
    '      {plans.map((p) => (',
    '        <p key={p} className="text-slate-400">{p}</p>',
    '      ))}',
    '    </main>',
    '  );',
    '}',
    '',
  ].join('\n');
  const made = await page.evaluate(async (content) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.import', { url: 'https://claude.ai/artifact/3cMbHkQyT2vSWjXo7pLuRn', content })) as { id: string; entry: string };
    await oide.invoke('artifacts.rename', { id: meta.id, title: 'E2E React direct edits' });
    return meta;
  }, jsx);
  expect(made.entry).toBe('App.jsx');
  // The grid reloads on `created` and again on `renamed`: wait for the card to carry the new title.
  const card = page.getByRole('button', { name: /E2E React direct edits/ }).first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.dblclick();
  const viewer = page.getByRole('region', { name: 'E2E React direct edits (open)' });
  const frame = viewer.frameLocator('iframe');
  const button = frame.getByRole('button', { name: 'Get started' });
  await expect(button).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Select' }).click();
  const panel = page.getByRole('complementary', { name: 'Design' });

  // An element made in a loop says so before anything changes.
  await frame.getByText('Starter').click();
  await expect(panel.getByText('Edits all 2')).toBeVisible();

  await button.click();
  const chips = panel.getByRole('list', { name: 'Classes' });
  await expect(chips.getByText('bg-slate-800', { exact: true })).toBeVisible();
  // indigo-600 of Tailwind v4's palette, as sRGB hex.
  const hex = panel.getByLabel('Fill: hex', { exact: true });
  await hex.fill('4F39F6');
  await hex.press('Enter');
  await expect.poll(() => button.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('');
  // The chips show the class Save will write.
  await expect(chips.getByText('bg-indigo-600', { exact: true })).toBeVisible();
  await expect(chips.getByText('bg-slate-800', { exact: true })).toBeHidden();
  const add = panel.getByLabel('Add a class', { exact: true });
  await add.fill('rounded-full');
  await add.press('Enter');
  await expect(chips.getByText('rounded-full', { exact: true })).toBeVisible();
  await expect(chips.getByText('rounded-lg', { exact: true })).toBeHidden();
  // Live: the preview's Tailwind build styles the new class at once.
  await expect.poll(() => button.evaluate((el) => el.classList.contains('rounded-full'))).toBe(true);
  await expect.poll(() => button.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius))).toBeGreaterThan(8);
  await chips.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, 'artifact-react-direct-edits.png') });

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E React direct edits as v2/)).toBeVisible();
  const saved = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      return ((await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string }).data;
    },
    { id: made.id, entry: made.entry },
  );
  // rounded-full took the place of rounded-lg (one class per utility group).
  expect(saved).toContain('<button className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-full">Get started</button>');
  expect(saved).not.toContain('style=');
  // The preview reloads on v2 with the class from the file.
  await expect.poll(() => button.evaluate((el) => el.className), { timeout: 20_000 }).toContain('bg-indigo-600');
});

test('Canvas: resizing a card by its corner and dragging the gap of a flex row, then Ctrl+S, writes width and gap into index.html', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const html = [
    '<!doctype html>',
    '<html>',
    '<body style="margin: 0">',
    '  <main style="padding: 40px">',
    '    <div class="card" style="padding: 16px; background: #E6E8EB">Card</div>',
    '    <div class="row" style="display: flex; gap: 8px; margin-top: 40px">',
    '      <span>One</span>',
    '      <span>Two</span>',
    '    </div>',
    '  </main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  const made = await page.evaluate(async (content) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return (await oide.invoke('artifacts.create', { title: 'E2E canvas', kind: 'design', location: 'app-data', content })) as { id: string; entry: string };
  }, html);
  await page.getByRole('button', { name: /E2E canvas/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E canvas (open)' });
  const frame = viewer.frameLocator('iframe');
  const card = frame.locator('.card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Select' }).click();
  await card.click();
  await expect(page.getByRole('complementary', { name: 'Design' })).toBeVisible();
  /** Drag from the centre of `from` by (dx, dy) page pixels, in steps, as a person would. */
  const dragBy = async (from: ReturnType<typeof frame.locator>, dx: number, dy: number) => {
    const b = (await from.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  // The bottom-right corner, pulled 160px left: a narrower card, shown at once.
  await dragBy(frame.locator('[data-oide-handle="se"]'), -160, 0);
  await expect.poll(() => card.evaluate((el) => (el as HTMLElement).style.width)).toMatch(/^\d+px$/);
  const width = await card.evaluate((el) => (el as HTMLElement).style.width);
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();

  // The row: its gap handle sits between One and Two.
  const row = frame.locator('.row');
  const rb = (await row.boundingBox())!;
  await row.click({ position: { x: rb.width - 8, y: rb.height / 2 } });
  await expect(frame.locator('[data-oide-handle="gap-0"]')).toBeVisible();
  await dragBy(frame.locator('[data-oide-handle="gap-0"]'), 40, 0);
  await expect.poll(() => row.evaluate((el) => (el as HTMLElement).style.gap)).not.toBe('8px');
  const gap = await row.evaluate((el) => (el as HTMLElement).style.gap);
  await page.screenshot({ path: join(shots, 'artifact-design-canvas.png') });

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E canvas as v2/)).toBeVisible();
  const text = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      return ((await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string }).data;
    },
    { id: made.id, entry: made.entry },
  );
  // Merged into each style attribute, the rest kept; a corner pulled sideways sets the width alone.
  expect(text).toContain(`<div class="card" style="padding: 16px; background: #E6E8EB; width: ${width};">Card</div>`);
  expect(text).toContain(`<div class="row" style="display: flex; gap: ${gap}; margin-top: 40px;">`);
  expect(Number.parseFloat(width)).toBeLessThan(900);
  expect(Number.parseFloat(gap)).toBeGreaterThan(8);
});

test('Canvas: dragging a button to reorder it in a flex row, and dragging an absolute badge held by right, then Ctrl+S, writes the move and right into index.html', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  await openArtifacts(page);
  const html = [
    '<!doctype html>',
    '<html>',
    '<body style="margin: 0">',
    '  <main style="padding: 40px; position: relative">',
    '    <div class="row" style="display: flex; gap: 16px">',
    '      <button class="a">Alpha</button>',
    '      <button class="b">Beta</button>',
    '      <button class="c">Gamma</button>',
    '    </div>',
    '    <div class="badge" style="position: absolute; top: 8px; right: 16px; padding: 4px">New</div>',
    '  </main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  const made = await page.evaluate(async (content) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return (await oide.invoke('artifacts.create', { title: 'E2E canvas drag', kind: 'design', location: 'app-data', content })) as { id: string; entry: string };
  }, html);
  await page.getByRole('button', { name: /E2E canvas drag/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E canvas drag (open)' });
  const frame = viewer.frameLocator('iframe');
  const alpha = frame.locator('button.a');
  await expect(alpha).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Select' }).click();
  await alpha.click();
  await expect(page.getByRole('complementary', { name: 'Design' })).toBeVisible();
  const centre = async (l: ReturnType<typeof frame.locator>) => {
    const b = (await l.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  /** A press on `from`, moved in steps to (x, y), and let go: as a person drags. */
  const dragTo = async (from: { x: number; y: number }, x: number, y: number, during?: () => Promise<void>) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + (x - from.x) / 3, from.y + (y - from.y) / 3, { steps: 4 });
    await page.mouse.move(x, y, { steps: 6 });
    await during?.();
    await page.mouse.up();
  };
  // Alpha past Beta's centre, before Gamma's: between them. A ghost and an insertion line follow.
  const a = await centre(alpha);
  const b = await centre(frame.locator('button.b'));
  const c = await centre(frame.locator('button.c'));
  await dragTo(a, (b.x + c.x) / 2, a.y, async () => {
    await expect(frame.locator('[data-oide-ghost]')).toBeVisible();
    await expect(frame.locator('[data-oide-drop-line]')).toBeVisible();
  });
  // Live in the frame before anything is saved.
  await expect.poll(() => frame.locator('.row button').allTextContents()).toEqual(['Beta', 'Alpha', 'Gamma']);
  await expect(viewer.getByText('Unsaved changes')).toBeVisible();

  // The badge is held by right: 16px; dragged 60px left, it moves (right grows), never stretches.
  const badge = frame.locator('.badge');
  await badge.click();
  const before = (await badge.boundingBox())!;
  const start = await centre(badge);
  await dragTo(start, start.x - 60, start.y);
  await expect.poll(async () => (await badge.boundingBox())!.x).toBeLessThan(before.x - 20);
  expect(Math.abs((await badge.boundingBox())!.width - before.width)).toBeLessThan(1);
  const right = await badge.evaluate((el) => (el as HTMLElement).style.right);
  expect(right).not.toBe('16px');
  expect(await badge.evaluate((el) => (el as HTMLElement).style.left)).toBe('');
  await page.screenshot({ path: join(shots, 'artifact-design-canvas-drag.png') });

  await page.keyboard.press(SAVE);
  await expect(page.getByText(/Saved E2E canvas drag as v2/)).toBeVisible();
  const text = await page.evaluate(
    async ({ id, entry }) => {
      const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
      return ((await oide.invoke('artifacts.readFile', { id, path: entry })) as { data: string }).data;
    },
    { id: made.id, entry: made.entry },
  );
  expect(text.indexOf('>Beta<')).toBeLessThan(text.indexOf('>Alpha<'));
  expect(text.indexOf('>Alpha<')).toBeLessThan(text.indexOf('>Gamma<'));
  expect(text).toContain(`<div class="badge" style="position: absolute; top: 8px; right: ${right}; padding: 4px;">New</div>`);
});

test('the preview asks before loading from a site: Allow once, Always allow, and the CSP that follows (ADR 0032)', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  // Loopback hosts only: an allowed request is refused on this machine, nothing reaches the network.
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    await oide.invoke('artifacts.create', {
      title: 'E2E web assets',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><head><link rel="stylesheet" href="https://localhost/e2e.css"></head><body><h1>Uses web assets</h1><img alt="" src="https://127.0.0.1/e2e.png"></body></html>',
    });
  });
  await page.getByRole('button', { name: /E2E web assets/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E web assets (open)' });
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Uses web assets' })).toBeVisible({ timeout: 20_000 });
  const bar = viewer.getByRole('alertdialog');
  await expect(bar).toContainText('localhost');
  await expect(bar).toContainText('1 more site is waiting');
  await page.screenshot({ path: join(shots, 'artifact-allow-site.png') });

  await bar.getByRole('button', { name: 'Allow once' }).click();
  await expect(bar).toContainText('127.0.0.1');
  await bar.getByRole('button', { name: 'Always allow' }).click();
  await expect(bar).toHaveCount(0);
  // The frame reloaded with both hosts in its CSP: nothing is reported again.
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Uses web assets' })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await expect(bar).toHaveCount(0);
  const allowed = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    return ((await oide.invoke('settings.get', undefined)) as { artifacts: { allowedHosts: string[] } }).artifacts.allowedHosts;
  });
  expect(allowed).toEqual(['127.0.0.1']);
  await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    await oide.invoke('settings.update', { patch: { artifacts: { allowedHosts: [] } } });
  });
});

test('grid cards show a design as a snapshot main took once, not a live frame', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  const thumb = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.create', {
      title: 'E2E snapshot',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><body style="margin:0;background:rgb(220,30,30)"><h1>Snapshot me</h1></body></html>',
    })) as { id: string };
    const t0 = performance.now();
    const first = (await oide.invoke('artifacts.thumbnail', { id: meta.id })) as { type: string; url?: string };
    const took = performance.now() - t0;
    const t1 = performance.now();
    await oide.invoke('artifacts.thumbnail', { id: meta.id });
    const cached = performance.now() - t1;
    // A pixel near the bottom-right corner: the page's red background, so the page really rendered.
    let pixel: number[] = [];
    let width = 0;
    if (first.url) {
      const img = new Image();
      img.src = first.url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      width = img.naturalWidth;
      pixel = [...g.getImageData(c.width - 4, c.height - 4, 1, 1).data.slice(0, 3)];
    }
    return { type: first.type, width, pixel, took, cached };
  });
  expect(thumb.type).toBe('image');
  expect(thumb.width).toBe(640);
  expect(thumb.pixel[0]).toBeGreaterThan(180);
  expect(thumb.pixel[1]).toBeLessThan(80);
  expect(thumb.cached).toBeLessThan(thumb.took);
  const card = page.getByRole('button', { name: /E2E snapshot/ }).first();
  await expect(card.locator('img')).toHaveCount(1);
  await expect(card.locator('iframe')).toHaveCount(0);
  await page.screenshot({ path: join(shots, 'artifact-grid-snapshots.png') });
});

test('a design that navigates while it is snapshotted opens nothing in the system browser', async () => {
  const { app, page } = ctx;
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    shell.openExternal = async (url: string) => {
      g.__opened.push(url);
    };
  });
  const thumb = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.create', {
      title: 'E2E navigator',
      kind: 'design',
      location: 'app-data',
      content: '<!doctype html><html><body style="background:#fff"><h1>Bye</h1><script>location.href = "https://github.com/"; window.open("https://github.com/");</script></body></html>',
    })) as { id: string };
    return (await oide.invoke('artifacts.thumbnail', { id: meta.id })) as { type: string };
  });
  expect(thumb.type).toBe('image');
  expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([]);
});

/**
 * Variations (artifacts.md › Variations): a landing page with three variants (two HTML pages, one with its own
 * site.css next to the shared one, and a React one). `OIDE_E2E_VARIATIONS_FROM=<folder>` seeds the files a real
 * agent wrote instead (test/conformance/real-variations.test.ts keeps them in $OIDE_REAL_CLI_OUT/variations).
 */
type Seed = Record<string, { encoding: 'utf8' | 'base64'; data: string }>;
function variationsSeed(): Seed {
  const from = process.env.OIDE_E2E_VARIATIONS_FROM;
  if (from) {
    const out: Seed = {};
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else {
          const path = relative(from, abs).split('\\').join('/');
          const bytes = readFileSync(abs);
          out[path] = /\.(html?|css|jsx|tsx|js|md|svg|json|txt)$/i.test(path) ? { encoding: 'utf8', data: bytes.toString('utf8') } : { encoding: 'base64', data: bytes.toString('base64') };
        }
      }
    };
    walk(from);
    return out;
  }
  const page = (title: string, body: string, css = '') => ({ encoding: 'utf8' as const, data: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="../../site.css">${css}</head><body>${body}</body></html>` });
  return {
    'index.html': { encoding: 'utf8', data: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Relay</title><link rel="stylesheet" href="site.css"></head><body><main class="hero"><h1>Webhooks that never drop</h1><p>Retries, signing and a dead-letter queue.</p></main></body></html>' },
    'site.css': { encoding: 'utf8', data: 'body{margin:0;font-family:system-ui,sans-serif}.hero{padding:64px}h1{color:rgb(20, 20, 20)}' },
    'variants/bold/index.html': page('Relay, bold', '<main class="hero" style="background:#111;color:#fff;min-height:100vh"><h1 style="color:#F2C078;font-size:72px">Never drop a webhook.</h1></main>'),
    'variants/bold/README.md': { encoding: 'utf8', data: '# Bold\n\nHuge type on black, one loud amber headline.\n' },
    // Its own site.css: the shared one stays, this one is renamed when it is used.
    'variants/calm/index.html': page('Relay, calm', '<main class="hero" style="background:#F4F1EA;min-height:100vh"><h1>Deliver every webhook, quietly.</h1></main>', '<link rel="stylesheet" href="site.css">'),
    'variants/calm/site.css': { encoding: 'utf8', data: 'h1{color:rgb(59, 110, 90);font-family:Georgia,serif}' },
    'variants/calm/README.md': { encoding: 'utf8', data: 'Warm paper tones and a serif headline.\n' },
    'variants/dark.jsx': { encoding: 'utf8', data: 'export default function App() {\n  return <main style={{ background: "#0E1013", color: "#7AA2F7", minHeight: "100vh", padding: 64 }}><h1>Webhooks, handled.</h1></main>;\n}\n' },
    'variants/dark/README.md': { encoding: 'utf8', data: 'A React take: dark ground, accent headline.\n' },
  };
}

/** The first <h1>'s text of a page (or of JSX), for checking which page a frame shows. */
function headingOf(source: string): string {
  const h = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(source)?.[1] ?? /<title>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? '';
  return h.replace(/<[^>]+>|\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

test('Variations: Explore variations… fills the composer, a grid of three live previews, Use this one makes the chosen one the page Preview opens on', async () => {
  const { page } = ctx;
  await openArtifacts(page);
  const seed = variationsSeed();
  const id = await page.evaluate(async (files) => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const d = (await oide.invoke('artifacts.create', { title: 'E2E variations', kind: 'design', location: 'app-data', content: files['index.html']!.data })) as { id: string };
    const rest = Object.entries(files).filter(([p]) => p !== 'index.html').map(([path, c]) => ({ path, ...c }));
    await oide.invoke('artifacts.writeFiles', { id: d.id, files: rest, note: 'Added 3 variations' });
    return d.id;
  }, seed);
  await page.getByRole('button', { name: /E2E variations/ }).first().dblclick();
  const viewer = page.getByRole('region', { name: 'E2E variations (open)' });

  // Agent panel › Explore variations…: the template in the composer, nothing sent.
  const box = viewer.getByLabel('Message a new agent for this artifact');
  await viewer.getByRole('button', { name: 'Explore variations…' }).click();
  await expect(box).toHaveValue('Make 3 distinct variations of index.html exploring <what to explore>. Keep index.html as it is.');
  await expect(box).toBeFocused();
  await box.fill('');

  await viewer.getByRole('radio', { name: 'Variations' }).click();
  const grid = viewer.getByRole('list', { name: 'Variations' });
  const items = grid.getByRole('listitem');
  await expect(items).toHaveCount(3);
  const names = (await grid.getByRole('heading', { level: 3 }).allTextContents()).map((s) => s.trim());
  // Each card is a live frame main serves on the variant's own page, and it renders.
  for (const name of names) {
    const card = grid.getByRole('listitem', { name: `Variant ${name}` });
    await expect(card.locator('iframe')).toHaveAttribute('src', new RegExp(`^oide-artifact://${id}/variants/`), { timeout: 20_000 });
    await expect(card.frameLocator('iframe').locator('body')).toHaveText(/\S/, { timeout: 20_000 });
  }
  await page.screenshot({ path: join(shots, 'artifact-variations-grid.png') });

  // Use this one on the second.
  const chosen = names[1]!;
  const source = Object.entries(seed).find(([p]) => p === `variants/${chosen}/index.html` || p === `variants/${chosen}.html` || p === `variants/${chosen}.jsx`)![1].data;
  await grid.getByRole('button', { name: `Use variant ${chosen}` }).click();
  await expect(viewer.getByText(`E2E variations now opens on variant ${chosen}.`, { exact: false })).toBeVisible();
  await expect(items).toHaveCount(2);
  await page.screenshot({ path: join(shots, 'artifact-variations-used.png') });

  await viewer.getByRole('radio', { name: 'Preview' }).click();
  const preview = viewer.locator('iframe');
  await expect(preview).toHaveAttribute('src', new RegExp(`^oide-artifact://${id}/index\\.html$`), { timeout: 20_000 });
  await expect(viewer.frameLocator('iframe').getByRole('heading', { level: 1 })).toContainText(headingOf(source), { timeout: 20_000 });
  if (!process.env.OIDE_E2E_VARIATIONS_FROM) {
    // calm's own stylesheet came along under a free name; the shared site.css is untouched.
    await expect(viewer.frameLocator('iframe').getByRole('heading', { level: 1 })).toHaveCSS('color', 'rgb(59, 110, 90)');
    const shared = await page.evaluate(async (id) => ((await (window as unknown as { oide: { invoke: Invoke } }).oide.invoke('artifacts.readFile', { id, path: 'site.css' })) as { data: string }).data, id);
    expect(shared).toContain('rgb(20, 20, 20)');
  }
  await page.screenshot({ path: join(shots, 'artifact-variations-preview.png') });
});

/**
 * An artifact agent is off the Wall (ADR 0017, amendment 2026-12-07): when it asks for permission while
 * the person is on the Wall, a toast with Open, the Artifacts rail item's needs-you mark and its
 * conversation tab's mark are how they see it. Its own app, on tools/fake-claude replaying the real
 * CLI's recorded prompt-tool call (fixtures/real-mcp-permission-calls.jsonl).
 */
test.describe('an artifact agent that needs permission while the person is on the Wall', () => {
  let agentCtx: LaunchedApp;
  let repo: string;

  test.beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'oide-e2e-artifact-perm-'));
    const gitIn = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    gitIn('init', '-q', '-b', 'main');
    gitIn('config', 'user.name', 'oIDE E2E');
    gitIn('config', 'user.email', 'e2e@oide.invalid');
    gitIn('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'README.md'), '# fixture\n');
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'init');
    // Test-only stand-ins for the folder pick (SEC-08) and the trust dialog.
    agentCtx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
    const win = await agentCtx.app.browserWindow(agentCtx.page);
    await win.evaluate((w) => w.setContentSize(1440, 900));
  });

  test.afterAll(async () => {
    await agentCtx?.close();
    if (repo) rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  test("the toast's Open shows its prompt in the Agent panel, the rail and its tab carry the needs-you mark, Allow lets it finish", async () => {
    const { page } = agentCtx;
    const invoke = (command: string, input: unknown) =>
      page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);
    type Summary = { id: string; status: string };
    const statusOf = async (id: string) => ((await invoke('agents.list', undefined)) as Summary[]).find((a) => a.id === id)?.status;

    const project = (await invoke('projects.open', { path: repo })) as { id: string };
    const art = (await invoke('artifacts.create', { title: 'E2E asset notes', kind: 'doc', projectId: project.id, location: 'app-data', content: '# Assets' })) as { id: string };
    // A first conversation that asks nothing: the one the panel would otherwise show.
    const first = (await invoke('artifacts.startAgent', { id: art.id, text: 'Say hello.' })) as { id: string };
    await expect.poll(() => statusOf(first.id), { timeout: 30_000 }).toBe('ready-for-review');

    // The person is on the Wall when the second conversation asks for permission.
    const rail = page.getByRole('navigation', { name: 'Primary' });
    await rail.getByRole('button', { name: 'Agents', exact: true }).click();
    const asking = (await invoke('artifacts.startAgent', { id: art.id, text: 'Make a folder for the assets.\n[fake-scenario:mcp-permission-call]', mode: 'default' })) as { id: string };
    await expect.poll(() => statusOf(asking.id), { timeout: 30_000 }).toBe('needs-permission');

    // The toast, with Open (an artifact agent has no tile on the Wall).
    const toast = page.getByTestId('toasts').getByRole('status').filter({ hasText: /Make a folder for the assets\. needs permission/ });
    await expect(toast).toBeVisible({ timeout: 20_000 });
    // The Artifacts rail item carries its needs-you mark.
    await expect(rail.getByRole('button', { name: 'Artifacts: an artifact agent needs you' })).toBeVisible();
    await expect(rail.getByTestId('rail-artifacts-needs')).toHaveText('1');
    await page.screenshot({ path: join(shots, 'artifact-agent-permission-wall.png') });

    // Open: the artifact, with this conversation selected and its prompt in the Agent panel.
    await toast.getByRole('button', { name: 'Open', exact: true }).click();
    const viewer = page.getByRole('region', { name: 'E2E asset notes (open)' });
    await expect(viewer).toBeVisible({ timeout: 20_000 });
    const tabs = viewer.getByRole('tablist', { name: 'Conversations' });
    const askingTab = tabs.getByRole('tab', { name: /^Make a folder for the assets\./ });
    const firstTab = tabs.getByRole('tab', { name: /^Say hello\./ });
    await expect(askingTab).toHaveAttribute('aria-selected', 'true');
    const prompt = viewer.getByRole('group', { name: 'Permission request' });
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('mkdir deny-me-dir');
    // Every answer fits the Agent panel (its buttons wrap; Deny was cut off at the panel's width).
    const panel = (await viewer.getByRole('complementary', { name: 'Agent' }).boundingBox())!;
    for (const name of [/^Allow once/, /^Always in /, /^Deny/]) {
      const box = (await prompt.getByRole('button', { name }).boundingBox())!;
      expect(box.x + box.width, String(name)).toBeLessThanOrEqual(panel.x + panel.width);
    }
    await page.screenshot({ path: join(shots, 'artifact-agent-permission-panel.png') });

    // Another conversation selected: the waiting one's tab still says it needs you.
    await firstTab.click();
    await expect(firstTab).toHaveAttribute('aria-selected', 'true');
    await expect(askingTab.getByTestId('conversation-needs-you')).toBeVisible();
    await expect(askingTab).toHaveAttribute('title', /needs you/);

    // Back to it; Allow once lets the turn go on and end.
    await askingTab.click();
    await prompt.getByRole('button', { name: /Allow once/ }).click();
    await expect.poll(() => statusOf(asking.id), { timeout: 30_000 }).toBe('ready-for-review');
    await expect(viewer.getByText('Ran mkdir deny-me-dir: done')).toBeVisible({ timeout: 20_000 });
    // Nothing waits any more: the toast, the rail mark and the tab mark are gone.
    await expect(page.getByTestId('toasts').getByText(/needs permission/)).toHaveCount(0, { timeout: 10_000 });
    await expect(rail.getByTestId('rail-artifacts-needs')).toHaveCount(0);
    await expect(rail.getByRole('button', { name: 'Artifacts', exact: true })).toBeVisible();
    await firstTab.click();
    await expect(askingTab.getByTestId('conversation-needs-you')).toHaveCount(0);
  });
});
