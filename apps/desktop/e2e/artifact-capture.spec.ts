import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * A design's agent sees what it made (`artifact_capture`, ADR 0041 amendment 2026-12-08), as the user sees
 * it: real Electron main and renderer, oIDE's real MCP server, tools/fake-claude (its capture-design
 * scenario) as the CLI. The user asks the design's agent to "make the hero two columns and check it on
 * mobile"; the agent edits its design, then captures it at 1280 and 390px. Main renders the new version of
 * its own design in the hidden window (`captureArtifactPage`), and the Agent panel shows each image under
 * its call (`agents.capture`). The hero's halves are blue and green, so the desktop image shows the two
 * columns only if it is a real render of the changed design.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = { id: string; status: string; pendingPermission?: { requestId: string; summary: string } };
type Event = { type: string; name?: string; text?: string; content?: string; isError?: boolean; toolUseId?: string };

const BLUE = [0x7a, 0xa2, 0xf7];
const GREEN = [0x7f, 0xc8, 0xa9];
const DESIGN =
  '<!doctype html><html><head><title>Landing</title><style>body{margin:0;background:#F2C078;font:20px sans-serif}.hero{display:block}' +
  '.hero>div{padding:24px;min-height:320px}.a{background:#7AA2F7}.b{background:#7FC8A9}</style></head>' +
  '<body><section class="hero"><div class="a"><h1>Many agents</h1></div><div class="b"><p>One window</p></div></section></body></html>';

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-artifact-capture-'));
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
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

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

test("a design's agent captures its own design at desktop and phone width; the Agent panel shows the images", async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const meta = (await invoke('artifacts.create', { title: 'E2E landing', kind: 'design', projectId: project.id, content: DESIGN })) as { id: string };
  const agent = (await invoke('artifacts.startAgent', { id: meta.id, projectId: project.id, text: 'Make the hero two columns and check it on mobile [fake-scenario:capture-design]', mode: 'acceptEdits' })) as Agent;

  // Any prompt is answered (and recorded): artifact_capture itself never asks.
  const prompts: string[] = [];
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        const a = ((await invoke('agents.list', undefined)) as Agent[]).find((x) => x.id === agent.id);
        const p = a?.pendingPermission;
        if (a?.status === 'needs-permission' && p && !answered.has(p.requestId)) {
          answered.add(p.requestId);
          prompts.push(p.summary);
          await invoke('agents.answerPermission', { agentId: agent.id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
        return a?.status;
      },
      { timeout: 90_000, intervals: [100] },
    )
    .toBe('ready-for-review');
  expect(prompts.filter((s) => /Capture/.test(s))).toEqual([]);

  // The transcript: two artifact_capture calls, each with an evidence id; the contract asked for them.
  const events = (await invoke('agents.events', { agentId: agent.id, limit: 5000 })) as Event[];
  const calls = events.filter((e) => e.type === 'tool-use' && e.name === 'mcp__oide__artifact_capture');
  expect(calls).toHaveLength(2);
  const said = events.filter((e) => e.type === 'assistant-text').map((e) => e.text ?? '').join('\n');
  expect(said).toContain('The contract asks for artifact_capture.');
  expect(said).toContain('Made the hero two columns.');
  expect(said).toMatch(/desktop: captured 1280x800/);
  expect(said).toMatch(/mobile: captured 390x800/);
  // Stored as the agent's own captures, in app data.
  expect(readdirSync(join(ctx.userData, 'agents', agent.id, 'evidence')).filter((f) => f.endsWith('.png'))).toHaveLength(2);

  // The Agent panel of the open design shows each image under its call.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts' }).click();
  await page.getByRole('heading', { name: 'E2E landing', level: 2 }).click();
  // The details pane's Open (the "ready for review" toast has an Open button too).
  await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  const viewer = page.getByRole('region', { name: 'E2E landing (open)' });
  const desktop = viewer.getByRole('button', { name: 'Open screenshot: Capture the design at 1280px' });
  const mobile = viewer.getByRole('button', { name: 'Open screenshot: Capture the design at 390px' });
  await expect(desktop).toBeVisible({ timeout: 20_000 });
  await mobile.scrollIntoViewIfNeeded();
  await expect(mobile).toBeVisible();
  for (const [shot, width] of [[desktop, 1280], [mobile, 390]] as const) {
    await expect.poll(() => shot.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(width);
  }
  // A real render of the changed design: blue left half and green right half side by side (two columns).
  const img = desktop.locator('img');
  expect(near(await pixelAt(img, 0.1, 0.1), BLUE), 'left column is blue').toBe(true);
  expect(near(await pixelAt(img, 0.9, 0.1), GREEN), 'right column is green').toBe(true);
  await page.screenshot({ path: join(import.meta.dirname, '../test-results/artifact-capture-agent-panel.png') });
});
