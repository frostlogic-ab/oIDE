import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Evidence in the gate (ADR 0039), as the user sees it: real Electron main + renderer with
 * tools/fake-claude (its capture-evidence scenario). The "dev server" is a tiny HTTP server on
 * 127.0.0.1 started by the test: the agent captures its home page (oIDE renders it in a hidden,
 * sandboxed window), and a page that redirects off loopback, which is cut off. The agent submits
 * the capture as evidence and Review shows it with its caption; a click opens it large.
 */

let ctx: LaunchedApp;
let repo: string;
let dev: Server;
let base: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = {
  id: string;
  status: string;
  worktreePath?: string;
  pendingPermission?: { requestId: string; summary: string };
  review?: { evidence?: Array<{ id: string; caption: string }> };
};

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  dev = createServer((req, res) => {
    if (req.url === '/away') return void res.writeHead(302, { location: 'http://example.com/' }).end();
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end('<!doctype html><title>Fixture</title><body style="margin:0;background:#7FC8A9"><h1 style="font:48px sans-serif;padding:40px">Settings</h1></body>');
  });
  await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;

  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-evidence-'));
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

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

test('an agent captures its dev server page; Review shows the screenshot with its caption', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const [agent] = (await invoke('agents.spawn', {
    projectId: project.id,
    title: 'Settings screen',
    goal: `Show the settings page ${base}/ and ${base}/away [fake-scenario:capture-evidence]`,
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as Agent[];
  const id = agent!.id;

  // Each capture asks in acceptEdits: the prompt names the page. Allowed over IPC (the Wall's own prompt is covered by agents.spec).
  const prompts: string[] = [];
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        const a = ((await invoke('agents.list', undefined)) as Agent[]).find((x) => x.id === id);
        const p = a?.pendingPermission;
        if (a?.status === 'needs-permission' && p && !answered.has(p.requestId)) {
          answered.add(p.requestId);
          prompts.push(p.summary);
          await invoke('agents.answerPermission', { agentId: id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
        return a?.status;
      },
      { timeout: 90_000, intervals: [100] },
    )
    .toBe('ready-for-review');
  expect(prompts).toEqual([`Capture ${base}/`, `Capture ${base}/away`]);

  const a = ((await invoke('agents.list', undefined)) as Agent[]).find((x) => x.id === id)!;
  expect(a.review?.evidence).toEqual([{ id: expect.stringMatching(/^ev-[a-f0-9]{24}$/), caption: 'The home page' }]);
  const shotId = a.review!.evidence![0]!.id;

  // The redirect to another site was cut off and reported to the agent.
  const events = (await invoke('agents.events', { agentId: id, limit: 5000 })) as Array<{ type: string; text?: string }>;
  const said = events.filter((e) => e.type === 'assistant-text' || e.type === 'text').map((e) => e.text ?? '').join('\n');
  expect(said).toMatch(/\/away: refused \((?:Error: )?The page tried to leave http:\/\/127\.0\.0\.1:\d+/);
  expect(said).toMatch(/\/: captured \d+x\d+/);

  // The PNG is under the agent's own folder in app data, never in the worktree.
  expect(readdirSync(join(ctx.userData, 'agents', id, 'evidence'))).toContain(`${shotId}.png`);
  expect(readdirSync(a.worktreePath!).some((f) => f.endsWith('.png'))).toBe(false);
  expect(existsSync(join(a.worktreePath!, '.oide', 'evidence'))).toBe(false);
  const img = (await invoke('review.evidence', { agentId: id, id: shotId })) as { mediaType: string; width: number; height: number };
  expect(img.mediaType).toBe('image/png');
  expect(img.width).toBeGreaterThanOrEqual(1280);
  expect(img.height).toBeGreaterThanOrEqual(800);
  // Another agent's id is refused.
  await expect(invoke('review.evidence', { agentId: id, id: 'ev-000000000000000000000000' })).rejects.toThrow();

  // Review shows it under the checks, with its caption; a click opens it large.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  const tile = page.locator(`article[data-agent-id="${id}"]`);
  await expect(tile.getByText('1 screenshot')).toBeVisible();
  await tile.getByText('Review diff').click();
  const block = page.getByRole('region', { name: 'Evidence' });
  await expect(block.getByRole('heading', { name: 'Evidence · 1 screenshot' })).toBeVisible();
  await expect(block.getByText('The home page')).toBeVisible();
  const thumb = block.getByRole('button', { name: 'Open screenshot: The home page' });
  await expect(thumb).toBeVisible();
  await expect.poll(() => thumb.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  // It is the page itself: the fixture's green background (#7FC8A9) near the bottom-right corner.
  const pixel = await thumb.locator('img').evaluate((el) => {
    const img = el as HTMLImageElement;
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    return [...g.getImageData(img.naturalWidth - 10, img.naturalHeight - 10, 1, 1).data.slice(0, 3)];
  });
  expect(pixel).toEqual([0x7f, 0xc8, 0xa9]);
  await thumb.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: 'The home page' })).toBeVisible();
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
