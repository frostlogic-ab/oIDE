import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Export a design as a video (ADR 0052, wiki video-export.md), as the user does it: real Electron main and
 * renderer, oIDE's real MCP server and Wall, tools/fake-claude as the agent (its video-export scenario, named in the
 * goal: it writes the deliverables, copies a checked-in real MP4 as its "render" and calls
 * `video_export_finish`; no network, no login). The folder dialog is answered in main with a temp folder.
 *
 * The happy path: More actions › Export video…, the dialog (goal, 15 s, 9:16, a voice with one sample played,
 * Faster), the tile on the Wall, take 1 on disk and in a toast, a reply for take 2 (take 1 untouched), the tile
 * staying on the Wall until Archive, and Archive leaving both takes on disk. The failure path: the agent's reason on
 * the tile and in a toast, and no takes folder.
 */

let ctx: LaunchedApp;
let repo: string;
let projectId: string;
const shots = join(import.meta.dirname, '../test-results');

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Take = { n: number; path: string; note?: string };
type Agent = { id: string; title: string; status: string; purpose?: string; videoExport?: { folder?: string; picked?: string; takes: Take[]; lastFailure?: { reason: string } } };

const JSX = [
  "import React from 'react';",
  '',
  'export default function Landing() {',
  '  return (',
  "    <div style={{ margin: 0, fontFamily: 'sans-serif' }}>",
  "      <header style={{ background: '#7AA2F7', padding: 24 }}><h1>Many agents</h1></header>",
  "      <main style={{ background: '#7FC8A9', padding: 24 }}><p>One window</p></main>",
  '    </div>',
  '  );',
  '}',
  '',
].join('\n');

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-video-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  projectId = ((await invoker(ctx.page)('projects.open', { path: repo })) as { id: string }).id;
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

/** Main's folder dialog answers with `path`, as if the user chose it. */
async function folderDialogAnswers(path: string): Promise<void> {
  await ctx.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as Record<string, unknown>).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, path);
}

/** Every file under `dir` (relative, forward slashes) with its SHA-256: a take's exact content. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p).split('\\').join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

async function videoAgent(title: string): Promise<Agent | undefined> {
  return ((await invoker(ctx.page)('agents.list', undefined)) as Agent[]).find((a) => a.title === title && a.purpose === 'video-export');
}

/** Open design `title` in the Artifacts Viewer and fill the Export video dialog; Make video is left to the caller. */
async function openExportVideo(page: Page, title: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts' }).click();
  await page.getByRole('button', { name: new RegExp(title) }).first().dblclick();
  const viewer = page.getByRole('region', { name: `${title} (open)` });
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Many agents' })).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: `More actions for ${title}` }).click();
  await page.getByRole('menuitem', { name: /Export video…/ }).click();
  await expect(page.getByRole('dialog', { name: 'Export video' })).toBeVisible();
}

test('Export video: the tile on the Wall, take 1 on disk, a reply makes take 2, Archive keeps both takes', async () => {
  test.setTimeout(180_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const out = mkdtempSync(join(tmpdir(), 'oide-e2e-video-out-'));
  try {
    const meta = (await invoke('artifacts.import', { content: JSX, title: 'E2E video landing', projectId })) as { id: string; slug: string; entry: string };
    expect(meta.entry).toBe('App.jsx');
    const title = `Video of E2E video landing`;

    await openExportVideo(page, 'E2E video landing');
    const dialog = page.getByRole('dialog', { name: 'Export video' });
    // The goal's marker picks the fake agent's scenario for the session (tools/fake-claude video-export).
    await dialog.getByLabel('Goal').fill('Give a rundown of all the features the app has [fake-scenario:video-export]');
    await dialog.getByRole('radiogroup', { name: 'Length' }).getByRole('radio', { name: '15 s' }).click();
    await dialog.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: '9:16 vertical' }).click();
    await dialog.getByRole('switch', { name: 'Voice-over' }).click();
    // Play one sample: the bundled clip of that voice starts (recorded at play(), so a machine with no sound card passes too).
    await page.evaluate(() => {
      const w = window as unknown as { __played: string[] };
      w.__played = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        w.__played.push(this.currentSrc || this.src);
        return play.call(this);
      };
    });
    await dialog.getByRole('button', { name: 'Play a sample of Bella' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __played: string[] }).__played)).toEqual([expect.stringMatching(/af_bella[^/]*\.ogg$/)]);
    await dialog.getByRole('radio', { name: /Bella/ }).first().check();
    await dialog.getByRole('radiogroup', { name: 'Pace' }).getByRole('radio', { name: 'Faster' }).click();
    await folderDialogAnswers(out);
    await page.screenshot({ path: join(shots, 'artifact-video-export-dialog.png') });
    await dialog.getByRole('button', { name: 'Make video' }).click();
    await expect(page.getByText(`${title} started on the Wall`)).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toHaveCount(0);

    // The tile on the Wall; its brief names the voice id and speed (and the fake agent read them from it).
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents', exact: true }).click();
    const agent = (await videoAgent(title))!;
    expect(agent).toBeDefined();
    const tile = page.locator(`article[data-agent-id="${agent.id}"]`);
    await expect(tile.getByRole('heading', { name: title })).toBeVisible({ timeout: 20_000 });
    const { goal } = (await invoke('agents.goal', { agentId: agent.id })) as { goal: string };
    expect(goal).toContain('--voice af_bella --speed 1.1');
    expect(goal).toContain('- Length: 15 seconds.');
    expect(goal).toContain('- Aspect: 9:16, rendered at 1080×1920 pixels');

    // Take 1: its toast, and the folder on disk with every deliverable.
    await expect(page.getByText('Take 1 of E2E video landing saved')).toBeVisible({ timeout: 60_000 });
    const folder = join(out, `${meta.slug}-video`);
    expect((await videoAgent(title))!.videoExport?.folder).toBe(folder);
    const take1 = join(folder, 'take-1');
    expect(readFileSync(join(take1, 'video.mp4')).subarray(4, 8).toString('latin1')).toBe('ftyp');
    for (const f of ['storyboard.md', 'README.md', 'project/src/content.ts']) expect(existsSync(join(take1, f)), `take-1/${f}`).toBe(true);
    expect(readFileSync(join(take1, 'project/public/voice/intro.wav')).subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(readFileSync(join(take1, 'storyboard.md'), 'utf8')).toContain('af_bella at speed 1.1');
    const content1 = readFileSync(join(take1, 'project/src/content.ts'), 'utf8');
    expect(content1).toContain("id: 'intro', seconds: 4,");
    expect(content1).toContain('width: 1080, height: 1920');
    const take1Files = snapshot(take1);
    await expect(tile.getByTestId('video-latest-take')).toContainText('Take 1');
    await expect(tile.getByTestId('video-latest-take')).toContainText('First cut');
    const said = ((await invoke('agents.events', { agentId: agent.id, limit: 5000 })) as Array<{ type: string; text?: string }>)
      .filter((e) => e.type === 'assistant-text')
      .map((e) => e.text ?? '')
      .join('\n');
    expect(said).toContain('Brief: 15 s, 9:16 at 1080×1920, voice af_bella at speed 1.1.');
    expect(said).toContain('tools/speak.mjs is in my folder');

    // A reply from the tile: take 2 with the changed content.ts; take 1 exactly as it was.
    await tile.getByLabel(`Reply to ${title}`).fill('Make the intro shorter');
    await tile.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Take 2 of E2E video landing saved')).toBeVisible({ timeout: 60_000 });
    const take2 = join(folder, 'take-2');
    const content2 = readFileSync(join(take2, 'project/src/content.ts'), 'utf8');
    expect(content2).not.toBe(content1);
    expect(content2).toContain("id: 'intro', seconds: 3,");
    expect(readFileSync(join(take2, 'video.mp4')).subarray(4, 8).toString('latin1')).toBe('ftyp');
    expect(snapshot(take1)).toEqual(take1Files);
    await expect(tile.getByTestId('video-latest-take')).toContainText('Take 2');
    await expect(tile.getByTestId('video-latest-take')).toContainText('Shorter intro');
    await tile.getByText('1 earlier take').click();
    const earlier = tile.getByRole('list', { name: 'Earlier takes' });
    await expect(earlier).toContainText('Take 1');
    await expect(earlier).toContainText('First cut');
    await page.screenshot({ path: join(shots, 'artifact-video-export-tile.png') });

    // The turn ended; the session stays on the Wall (only Archive closes it).
    await expect.poll(async () => (await videoAgent(title))?.status, { timeout: 30_000 }).toMatch(/^(ready-for-review|has-question)$/);
    await page.waitForTimeout(1500);
    await expect(tile).toBeVisible();
    expect(await videoAgent(title)).toBeDefined();

    // Focus: a player under each delivered take, streaming the take's MP4 from main on oide-video:// (metadata loads).
    await tile.getByRole('heading', { name: title }).click();
    const players = page.getByTestId('take-player');
    await expect(players).toHaveCount(2, { timeout: 20_000 });
    for (const n of [1, 2]) {
      const player = page.getByRole('group', { name: `Take ${n} player` });
      await expect(page.getByText(`Deliver take ${n}`)).toBeVisible();
      const video = player.locator('video');
      await expect(video).toHaveAttribute('src', `oide-video://${agent.id}/take-${n}.mp4`);
      await video.scrollIntoViewIfNeeded();
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
      await expect(player).toContainText(n === 1 ? 'First cut' : 'Shorter intro');
      await expect(player.getByRole('button', { name: `Show take ${n} in folder` })).toBeVisible();
    }
    await page.screenshot({ path: join(shots, 'artifact-video-export-focus-players.png') });

    // Comment here on take 2 as streamed on oide-video:// to the app's own origin (file:// here, as packaged): the
    // player loaded it with CORS (no reload without it), the frame is drawn, and the thumbnail matches the screen.
    const player2 = page.getByRole('group', { name: 'Take 2 player' });
    const video2 = player2.locator('video');
    await video2.scrollIntoViewIfNeeded();
    await expect.poll(() => video2.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    await video2.evaluate(async (v: HTMLVideoElement) => {
      const seeked = new Promise((r) => v.addEventListener('seeked', r, { once: true }));
      v.currentTime = Math.min(0.5, v.duration / 2);
      await seeked;
    });
    await player2.getByRole('button', { name: 'Comment on take 2 here' }).click();
    await expect(video2).toHaveAttribute('crossorigin', 'anonymous');
    const editor = player2.getByRole('group', { name: 'Comment at 0:00 in scene Intro', exact: true });
    const thumb = editor.getByRole('img', { name: 'Frame at 0:00' });
    await expect(thumb).toBeVisible();
    expect(await thumb.getAttribute('src')).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    // The video drawn into a canvas of the thumbnail's size reads back (a tainted canvas would throw), and its
    // colours match the thumbnail's, cell by cell on a 4×4 grid (JPEG and scaling leave a small difference).
    const diff = await page.evaluate(async () => {
      const v = document.querySelector<HTMLVideoElement>('[aria-label="Take 2 player"] video')!;
      const img = document.querySelector<HTMLImageElement>('img[alt="Frame at 0:00"]')!;
      await img.decode();
      const cells = (src: CanvasImageSource, w: number, h: number) => {
        const c = document.createElement('canvas');
        c.width = 4;
        c.height = 4;
        const g = c.getContext('2d')!;
        g.drawImage(src, 0, 0, w, h, 0, 0, 4, 4);
        return Array.from(g.getImageData(0, 0, 4, 4).data);
      };
      const a = cells(v, v.videoWidth, v.videoHeight);
      const b = cells(img, img.naturalWidth, img.naturalHeight);
      return { max: Math.max(...a.map((x, i) => Math.abs(x - b[i]!))), size: [img.naturalWidth, img.naturalHeight, v.videoWidth, v.videoHeight] };
    });
    expect(diff.size[0]).toBeLessThanOrEqual(1280);
    expect(diff.size[0]! / diff.size[1]!).toBeCloseTo(diff.size[2]! / diff.size[3]!, 1);
    expect(diff.max).toBeLessThan(24);
    await editor.getByRole('textbox').fill('The logo is clipped on the left.');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    const list = player2.getByRole('region', { name: 'Your comments on take 2' });
    await expect(list.getByRole('img', { name: 'Frame at 0:00' })).toBeVisible();
    await expect(player2.getByRole('button', { name: 'Go to comment 1 at 0:00' })).toBeVisible();
    await page.screenshot({ path: join(shots, 'artifact-video-export-take-comment.png') });
    // Not sent here (that would make take 3); Discard leaves the take as it was.
    await player2.getByRole('button', { name: 'Discard' }).click();
    await expect(list).toHaveCount(0);
    // Open large: the same take in a dialog, loading too.
    await page.getByRole('button', { name: 'Open take 2 large' }).click();
    const large = page.getByRole('dialog', { name: 'Take 2' });
    await expect.poll(() => large.locator('video').evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(large).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents', exact: true }).click();
    // The tile's Play opens the same player.
    await tile.getByRole('button', { name: 'Play take 2' }).click();
    const fromWall = page.getByRole('dialog', { name: 'Take 2' });
    await expect.poll(() => fromWall.locator('video').evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(fromWall).toHaveCount(0);

    // Archive (asked first, naming the folder): off the Wall, both takes still on disk, take 1 untouched.
    await tile.getByRole('button', { name: `Archive ${title}` }).click();
    const ask = page.getByRole('dialog', { name: `Archive ${title}?` });
    await expect(ask).toContainText(`Your takes stay in ${folder}.`);
    await ask.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(tile).toHaveCount(0);
    expect(await videoAgent(title)).toBeUndefined();
    expect(readdirSync(folder).sort()).toEqual(['take-1', 'take-2']);
    expect(snapshot(take1)).toEqual(take1Files);
    expect(Object.keys(snapshot(take2)).sort()).toEqual(Object.keys(take1Files).sort());
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test("Export video that fails: the agent's reason on the tile and in a toast, no takes folder", async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const out = mkdtempSync(join(tmpdir(), 'oide-e2e-video-fail-'));
  try {
    await invoke('artifacts.import', { content: JSX, title: 'E2E video offline', projectId });
    const title = 'Video of E2E video offline';
    const reason = "Couldn't download the voice model: no network.";

    await openExportVideo(page, 'E2E video offline');
    const dialog = page.getByRole('dialog', { name: 'Export video' });
    // The goal's marker picks the fake agent's failing fixture (tools/fake-claude video-export-fail).
    await dialog.getByLabel('Goal').fill('Show the features [fake-scenario:video-export-fail]');
    await dialog.getByRole('switch', { name: 'Voice-over' }).click();
    await folderDialogAnswers(out);
    await dialog.getByRole('button', { name: 'Make video' }).click();
    await expect(page.getByText(`${title} started on the Wall`)).toBeVisible({ timeout: 30_000 });

    await expect(page.getByText(`The video of E2E video offline failed: ${reason}`)).toBeVisible({ timeout: 60_000 });
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents', exact: true }).click();
    const agent = (await videoAgent(title))!;
    const tile = page.locator(`article[data-agent-id="${agent.id}"]`);
    await expect(tile.getByRole('note', { name: 'Last attempt failed' })).toHaveText(reason, { timeout: 20_000 });
    await expect(tile.getByText('No take yet.')).toBeVisible();
    expect((await videoAgent(title))!.videoExport).toMatchObject({ takes: [], lastFailure: { reason } });
    expect((await videoAgent(title))!.videoExport?.folder).toBeUndefined();
    expect(readdirSync(out)).toEqual([]);
    await page.screenshot({ path: join(shots, 'artifact-video-export-failed.png') });
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
