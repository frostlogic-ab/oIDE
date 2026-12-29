import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { systemProcessLister } from '@oide/agent-core';
import { gitIn, invoker } from './autopilot-setup';
import { openTiles } from './app';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The web server while its file watcher process (wiki reliability.md › The file watcher process) is frozen or gone, on
 * the built server: `/_oide/health` answers all the time, another watcher process takes over without a restart of the
 * server, and file changes reach the page again (an agent's diff counts, quick open).
 */

/** The longest a health request may take. A server whose main thread hangs answers none. */
const HEALTH_MS = 2_000;
/** A frozen process counts as lost after 20 s without an answer, seen at the next ping (5 s); then the wait before a new one. */
const REPLACED_MS = 60_000;

let ctx: LaunchedWebApp;
let repo: string;
let agentId: string;
let worktree: string;

const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
const tile = () => ctx.page.locator(`article[data-agent-id="${agentId}"]`);

const listProcesses = systemProcessLister();
/** The watcher processes this server runs now. By parent: another oIDE on this computer has its own. */
async function watchers(): Promise<number[]> {
  const all = await listProcesses();
  return all.filter((p) => p.ppid === ctx.serverPid && p.commandLine.includes('watch-worker.js')).map((p) => p.pid);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Asks for the server's health ten times a second until `stop`, which returns how many answered and what went wrong. */
function pollHealth(): { stop(): Promise<{ answered: number; failures: string[] }> } {
  const url = `${ctx.url}_oide/health`;
  const failures: string[] = [];
  let answered = 0;
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      const from = Date.now();
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(HEALTH_MS) });
        await res.arrayBuffer();
        if (res.status === 200) answered++;
        else failures.push(`status ${res.status}`);
      } catch (err) {
        failures.push(`${String(err)} after ${Date.now() - from} ms`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  return {
    stop: async () => {
      stopped = true;
      await done;
      return { answered, failures };
    },
  };
}

/** Quick open lists `name`, asked again until it does: a list that is being rebuilt answers with the old one first. */
async function quickOpenFinds(name: string): Promise<void> {
  const { page } = ctx;
  const bar = page.getByRole('dialog', { name: 'Command bar' });
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+K');
    try {
      await expect(bar).toBeVisible({ timeout: 2_000 });
      await page.keyboard.type(name);
      await expect(bar.getByRole('group', { name: 'Files', exact: true }).getByRole('option', { name: new RegExp(name.replace('.', '\\.')) })).toBeVisible({ timeout: 2_000 });
    } finally {
      await page.keyboard.press('Escape');
      await expect(bar).toBeHidden();
    }
  }).toPass({ timeout: 20_000 });
}

/** Sends `signal` to the watcher process, and checks what the server and the page do until watching is back. */
async function loseWatcher(signal: 'SIGSTOP' | 'SIGKILL', name: string): Promise<void> {
  // Quick open's list exists before the loss, so what it finds afterwards it learned from the watcher.
  await quickOpenFinds('README.md');
  await expect.poll(async () => (await watchers()).length).toBe(1);
  const [old] = await watchers();

  const health = pollHealth();
  let polled: Awaited<ReturnType<typeof health.stop>>;
  try {
    // Healthy before the signal too.
    await ctx.page.waitForTimeout(500);
    process.kill(old!, signal);
    // Exactly one again, a child of the same server process, and not the old one.
    await expect.poll(async () => (await watchers()).map((pid) => pid !== old), { timeout: REPLACED_MS }).toEqual([true]);
    expect(isAlive(old!)).toBe(false);

    // Two edits: the first may be seen by the one look at every folder after a restart, the second only by the new process.
    const file = join(worktree, `${name}.txt`);
    const before = await changes();
    writeFileSync(file, 'one\n');
    await expect(tile()).toContainText(counts(before.files + 1, before.additions + 1), { timeout: 15_000 });
    writeFileSync(file, 'one\ntwo\n');
    await expect(tile()).toContainText(counts(before.files + 1, before.additions + 2), { timeout: 15_000 });
    writeFileSync(join(repo, `${name}-new.txt`), 'new\n');
    await quickOpenFinds(`${name}-new.txt`);
  } finally {
    polled = await health.stop();
  }
  expect(polled.failures).toEqual([]);
  expect(polled.answered).toBeGreaterThan(10);
}

type Agent = { id: string; worktreePath?: string; diff?: { files: number; additions: number } };
const agent = async () => ((await invoke('agents.list')) as Agent[]).find((a) => a.id === agentId)!;
const changes = async () => (await agent()).diff ?? { files: 0, additions: 0 };
/** As the tile writes them (`DiffStat`). */
const counts = (files: number, additions: number) => `${files} ${files === 1 ? 'file' : 'files'} · +${additions} −0`;

// One server for the file; its second loss comes within a minute of the first, so the wait for a new process is 2 s.
test.describe.configure({ mode: 'serial', timeout: 150_000 });

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-web-watcher-'));
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  // The agent's one command needs no answer.
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify({ version: 1, allow: ['Bash(npm test)'] }));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo });
  const { page } = ctx;
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).click();
  await page.getByRole('button', { name: 'Trust project' }).click();
  const project = (await opened) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  await openTiles(page);
  const [spawned] = (await invoke('agents.spawn', {
    projectId: project.id,
    title: 'Watched worktree',
    goal: 'Add feature.txt [fake-scenario:review]',
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as Agent[];
  agentId = spawned!.id;
  // Submitted, so its tile shows the diff counts and it changes nothing any more: feature.txt is its one line.
  await expect(tile()).toContainText('Ready for review', { timeout: 30_000 });
  await expect(tile()).toContainText(counts(1, 1));
  worktree = (await agent()).worktreePath!;
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('a frozen watcher process: the server keeps answering and replaces it', async () => {
  test.skip(process.platform === 'win32', 'Windows has no SIGSTOP');
  await loseWatcher('SIGSTOP', 'frozen');
});

test('a killed watcher process: the server keeps answering and starts another', async () => {
  await loseWatcher('SIGKILL', 'killed');
});
