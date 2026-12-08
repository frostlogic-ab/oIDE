import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Review › Compare with design (ADR 0041 amendment "Review compares with the design"), as the user sees
 * it: real Electron main and renderer, oIDE's real MCP server, tools/fake-claude (capture-evidence) as the
 * CLI. A board card links a two-page design; the agent working on that card captures the built settings
 * page of its dev server (a tiny loopback server started here) and submits it as evidence, captioned with
 * the design page it matches. In Review, Compare with design shows the screenshot beside the design's
 * settings page, which main renders in the hidden window at the screenshot's width (`review.designShot`).
 * The built page is green and the design's settings page blue (its entry is amber), so each image is
 * checked to be the real render of the right page.
 */

let ctx: LaunchedApp;
let repo: string;
let dev: Server;
let base: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = { id: string; status: string; pendingPermission?: { requestId: string }; review?: { evidence?: Array<{ id: string; caption: string }> } };

const GREEN = [0x7f, 0xc8, 0xa9];
const BLUE = [0x7a, 0xa2, 0xf7];
const AMBER = [0xf2, 0xc0, 0x78];
const page = (bg: string, title: string) => `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;background:${bg};font:32px sans-serif"><h1 style="margin:0;padding:40px">${title}</h1></body></html>`;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  dev = createServer((_req, res) => void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page('#7FC8A9', 'Settings (built)')));
  await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;

  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-design-compare-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
});

test.afterAll(async () => {
  await ctx?.close();
  dev?.closeAllConnections();
  await new Promise<void>((r) => (dev ? dev.close(() => r()) : r()));
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (p: Page) => (command: string, input: unknown) =>
  p.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

/** The RGB of one pixel of an image in the page, at fractions of its natural size. */
const pixelAt = (img: Locator, fx: number, fy: number) =>
  img.evaluate(
    (el, [x, y]) => {
      const i = el as HTMLImageElement;
      const c = document.createElement('canvas');
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(i, 0, 0);
      return [...g.getImageData(Math.floor(i.naturalWidth * x!), Math.floor(i.naturalHeight * y!), 1, 1).data.slice(0, 3)];
    },
    [fx, fy] as const,
  );
const near = (got: number[], want: number[]) => got.every((v, k) => Math.abs(v - want[k]!) <= 6);

test("Review shows the card's linked design beside the agent's screenshot, at the same width, on the page its caption names", async () => {
  test.setTimeout(150_000);
  const { page: win } = ctx;
  const invoke = invoker(win);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };

  // A two-page design: its entry is amber, its settings page blue.
  const design = (await invoke('artifacts.create', { title: 'E2E settings design', kind: 'design', projectId: project.id, content: page('#F2C078', 'Home (design)') })) as { id: string };
  await invoke('artifacts.writeFiles', { id: design.id, files: [{ path: 'pages/settings.html', encoding: 'utf8', data: page('#7AA2F7', 'Settings (design)') }] });
  const other = (await invoke('artifacts.create', { title: 'E2E unlinked design', kind: 'design', projectId: project.id, content: page('#F08A8A', 'Other') })) as { id: string };

  // A card that links the design.
  const board = (await invoke('artifacts.create', { title: 'E2E compare board', kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  const added = (await invoke('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Build the settings page', column: 'Proposed', designs: [design.id] }] })) as { results: Array<{ cardId?: string }> };
  const cardId = added.results[0]!.cardId!;

  // The agent working on the card captures the built page; the fake captions it "The pages/settings.html page".
  const [agent] = (await invoke('agents.spawn', {
    projectId: project.id,
    title: 'Settings page',
    goal: `Build the settings page ${base}/pages/settings.html [fake-scenario:capture-evidence]`,
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as Agent[];
  const id = agent!.id;
  await invoke('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: id }] });

  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        const a = ((await invoke('agents.list', undefined)) as Agent[]).find((x) => x.id === id);
        const p = a?.pendingPermission;
        if (a?.status === 'needs-permission' && p && !answered.has(p.requestId)) {
          answered.add(p.requestId);
          await invoke('agents.answerPermission', { agentId: id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
        return a?.status;
      },
      { timeout: 90_000, intervals: [100] },
    )
    .toBe('ready-for-review');
  const a = ((await invoke('agents.list', undefined)) as Agent[]).find((x) => x.id === id)!;
  expect(a.review?.evidence).toEqual([{ id: expect.stringMatching(/^ev-[a-f0-9]{24}$/), caption: 'The pages/settings.html page' }]);
  const shot = (await invoke('review.evidence', { agentId: id, id: a.review!.evidence![0]!.id })) as { width: number; pageWidth?: number };
  expect(shot.pageWidth).toBe(1280);

  // Main lists the card's design with its pages, and refuses a design the card does not link.
  await expect.poll(async () => invoke('review.designs', { agentId: id }), { timeout: 15_000 }).toEqual([
    { status: 'available', id: design.id, title: 'E2E settings design', version: 2, pages: ['index.html', 'pages/settings.html'] },
  ]);
  await expect(invoke('review.designShot', { agentId: id, artifactId: other.id, width: 1280 })).rejects.toThrow(/not linked on this agent's card/);

  // Review: Compare with design under the screenshot.
  await win.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await win.locator(`article[data-agent-id="${id}"]`).getByText('Review diff').click();
  const block = win.getByRole('region', { name: 'Evidence' });
  await block.getByRole('button', { name: 'Compare with design: The pages/settings.html page' }).click();
  const dialog = win.getByRole('dialog', { name: 'Compare with design' });
  await expect(dialog.getByRole('combobox', { name: 'Page' })).toHaveValue('pages/settings.html');
  const built = dialog.getByRole('img', { name: 'Built: The pages/settings.html page' });
  const designImg = dialog.getByRole('img', { name: 'Design v2' });
  await expect(designImg).toBeVisible({ timeout: 30_000 });
  // The same width: the design was rendered 1280 CSS pixels wide, as the screenshot was captured.
  const naturalWidth = (img: Locator) => img.evaluate((el) => (el as HTMLImageElement).naturalWidth);
  expect(await naturalWidth(designImg)).toBe(await naturalWidth(built));
  const boxes = [await built.boundingBox(), await designImg.boundingBox()];
  expect(Math.abs(boxes[0]!.width - boxes[1]!.width)).toBeLessThanOrEqual(1);
  // The real pages: the built one green, the design's settings page blue (not its amber entry).
  expect(near(await pixelAt(built, 0.9, 0.9), GREEN), 'built page is green').toBe(true);
  expect(near(await pixelAt(designImg, 0.9, 0.9), BLUE), "design's settings page is blue").toBe(true);
  await expect(dialog.getByText('Design v2').first()).toBeVisible();
  await win.screenshot({ path: join(import.meta.dirname, '../test-results/design-compare-side-by-side.png') });

  // Overlay, then the design's entry from the Page picker.
  await dialog.getByRole('radio', { name: 'Overlay' }).click();
  await expect(dialog.getByRole('slider', { name: 'Design shown' })).toBeVisible();
  await win.screenshot({ path: join(import.meta.dirname, '../test-results/design-compare-overlay.png') });
  await dialog.getByRole('radio', { name: 'Side by side' }).click();
  await dialog.getByRole('combobox', { name: 'Page' }).selectOption('index.html');
  await expect.poll(async () => near(await pixelAt(dialog.getByRole('img', { name: 'Design v2' }), 0.9, 0.9), AMBER), { timeout: 30_000 }).toBe(true);
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
