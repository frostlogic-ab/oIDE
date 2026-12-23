import { rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';
import { invoker, makeLineRepo } from './autopilot-setup';

/**
 * One thread over a renewed session, in the built app (wiki orchestrator.md › Renewing the session): the person asks about
 * one subject, main renews the orchestrator's session behind it, and they go on with another. `OIDE_E2E_RENEW_AT` (unpackaged
 * builds) puts the limit just above what the fake CLI reports in a session's first turn, so its second turn renews it.
 * The panel shows one thread, says nothing about a new session, and scrolls back to the first message.
 */

/** The fake CLI reports 13,403 tokens in a session's first turn and 14,403 in its second. */
const RENEW_AT = '14000';
const LOGIN = ['How far is the login page?', ...Array.from({ length: 34 }, (_, i) => `Login page, point ${i + 1}: keep the old layout on small screens.`)];
const EXPORT = ['Now the billing export.', 'Who works on the billing export?', 'Show me the billing export.'];
const ASKED = [...LOGIN, ...EXPORT];

let ctx: LaunchedApp;
let repo: string;

const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);

type Event = { type: string; text?: string };
/** The orchestrator's stored events, oldest first. */
async function events(): Promise<Event[]> {
  const all: Event[] = [];
  let before: string | undefined;
  do {
    const page = (await invoke('orchestrator.thread', { limit: 1_000, ...(before ? { before } : {}) })) as { events: Event[]; next?: string };
    all.push(...page.events);
    before = page.next;
  } while (before);
  // Pages come newest first.
  return all.reverse();
}
/** The person's requests as its CLI got them: without the note, and each apart when two waited and went out together. */
const requests = async () =>
  (await events()).flatMap((e) => (e.type === 'user-text' ? e.text!.split('\n\n').filter((t) => ASKED.includes(t)) : []));
const renewals = async () => (await events()).filter((e) => e.type === 'session-renewed').length;

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-orch-long-');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_RENEW_AT: RENEW_AT });
  await (await ctx.app.browserWindow(ctx.page)).evaluate((w) => w.setContentSize(1440, 900));
  await invoke('projects.open', { path: repo });
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background' } } });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('two subjects with renewals between them are one thread, back to the first message', async () => {
  test.setTimeout(180_000);
  const { page } = ctx;
  await page.getByRole('button', { name: /^Orchestrator, / }).click();
  const panel = page.getByRole('dialog', { name: 'Orchestrator' });
  const lines = panel.getByRole('list', { name: 'Orchestrator transcript' });
  const box = panel.getByRole('textbox', { name: 'Message the orchestrator' });
  const ask = async (words: string) => {
    await box.fill(words);
    await box.press('Enter');
    await expect(lines.getByRole('listitem').filter({ hasText: `You: ${words}` })).toHaveCount(1, { timeout: 30_000 });
    // Its CLI got them (they wait while the session is renewed), and the turn is over.
    await expect.poll(async () => (await requests()).includes(words), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => ((await invoke('orchestrator.status')) as { state: string }).state, { timeout: 30_000 }).toBe('idle');
  };

  for (const words of LOGIN) await ask(words);
  await expect.poll(renewals, { timeout: 30_000 }).toBeGreaterThan(0);
  const before = await renewals();
  for (const words of EXPORT) await ask(words);
  await expect.poll(renewals, { timeout: 30_000 }).toBeGreaterThan(before);

  // Its CLI did get the note, once per new session, and each request once and in order.
  const stored = await events();
  const got = stored.filter((e) => e.type === 'user-text').map((e) => e.text!);
  expect(await requests()).toEqual(ASKED);
  expect(got.filter((t) => t.startsWith('[Sent by oIDE] Where you are')).length).toBeGreaterThan(1);

  // More than the panel loads at once (THREAD_PAGE, 300 events), so the way back to the first message reads older pages.
  expect(stored.length).toBeGreaterThan(300);

  // The same agent throughout, idle, with nothing said about it.
  expect(((await invoke('agents.list')) as Array<{ kind?: string }>).filter((a) => a.kind === 'orchestrator')).toHaveLength(1);
  // (The fake CLI's reply repeats the start of what it got, the note's too; a real one is told not to mention it.)
  const silent = async () => {
    await expect(panel).not.toContainText(/new session|new chat|renew/i);
    await expect(lines.getByRole('listitem').filter({ hasText: /^You: .*Sent by oIDE/ })).toHaveCount(0);
  };
  await silent();

  // Opened again, the panel holds the newest part; scrolling up brings back the first message, then every one in order.
  await page.getByRole('button', { name: 'Close the orchestrator panel' }).click();
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: /^Orchestrator, / }).click();
  await expect(lines.getByRole('listitem').filter({ hasText: `You: ${EXPORT.at(-1)!}` })).toBeVisible();
  const first = lines.getByRole('listitem').filter({ hasText: `You: ${LOGIN[0]!}` });
  await expect(async () => {
    await lines.hover();
    await page.mouse.wheel(0, -5_000);
    await expect(first).toBeInViewport({ timeout: 500 });
  }).toPass({ timeout: 30_000 });
  const own = (await lines.getByRole('listitem').allTextContents()).flatMap((t) => ASKED.filter((words) => t.includes(`You: ${words}`) || t.trim() === words));
  expect(own).toEqual(ASKED);
  await silent();
});
