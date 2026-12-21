import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * "Create a design for this brief" through the orchestrator (wiki orchestrator.md › End to end), on the fake CLI: the
 * orchestrator's `design-brief` scenario and its design agent's `design-two-prompts` (tools/fake-claude).
 *
 * - Text: the person types the request in the orchestrator's panel; it asks one question and the test answers; it
 *   creates a design (`artifacts_create`), starts its agent with the brief (`artifact_agent_start`) and shows the
 *   design (`ui_open`). The design's Agent panel shows the brief as the person's message. The design agent's first
 *   permission prompt is allowed through the countdown; its second is cancelled with "stop". A notice tells the
 *   orchestrator the design agent finished, and it says so.
 * - Voice: a WAV fixture plays through the window's microphone path (push-to-talk held), main's voice service hears it
 *   and sends the transcript (`OIDE_E2E_STT`: a scripted transcriber stands in for the Whisper model, which tests never
 *   download) to the orchestrator, which asks what the design is for and starts the design agent with that brief.
 */

/** Recorded speech: "Create a design for this brief." (main/voice/fixtures, also replayed by voice-in.test.ts). */
const WAV = resolve(import.meta.dirname, '../src/main/voice/fixtures/create-a-design.wav');
const WAV_SAYS = 'Create a design for this brief.';

/**
 * The person's own Settings for this run: the orchestrator on, in drive mode, with the shortest countdown; Claude Code
 * agents "Edit automatically", so a shell command asks (Auto would let the fake's commands through); and Always allow
 * for the three oIDE tools the orchestrator uses here, which its CLI would otherwise ask the person about.
 */
const SETTINGS = {
  claude: { defaultMode: 'acceptEdits' },
  permissions: { alwaysAllowed: ['mcp__oide__artifacts_create', 'mcp__oide__artifact_agent_start', 'mcp__oide__ui_open'] },
  orchestrator: { enabled: true, presentation: 'drive', driveSpeed: 'fast', confirmSeconds: 3 },
};

type Invoke = (command: string, input: unknown) => Promise<unknown>;
const invoker = (page: Page) => (command: string, input?: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

interface Run {
  ctx: LaunchedApp;
  repo: string;
  invoke: ReturnType<typeof invoker>;
}

async function start(env: Record<string, string> = {}): Promise<Run> {
  const repo = mkdtempSync(join(tmpdir(), 'oide-e2e-orch-design-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# Bike shop\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, ...env });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  const invoke = invoker(ctx.page);
  await invoke('projects.open', { path: repo });
  await invoke('settings.update', { patch: SETTINGS });
  return { ctx, repo, invoke };
}

async function finish(run: Run | undefined): Promise<void> {
  await run?.ctx.close();
  if (run) await rm(run.repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

/** The orchestrator's panel (its top bar button), with its transcript and message box. */
async function openPanel(page: Page) {
  const panel = page.getByRole('dialog', { name: 'Orchestrator' }).or(page.getByRole('complementary', { name: 'Orchestrator' }));
  if (!(await panel.isVisible())) await page.getByRole('button', { name: /^Orchestrator, / }).click();
  await expect(panel).toBeVisible();
  const transcript = panel.getByRole('list', { name: 'Orchestrator transcript' });
  /** `heard: false`: words that only cancel a countdown stop there, so they never reach its transcript. */
  const say = async (text: string, o: { heard?: boolean } = {}) => {
    const box = panel.getByRole('textbox', { name: 'Message the orchestrator' });
    await box.fill(text);
    await box.press('Enter');
    if (o.heard !== false) await expect(transcript.getByRole('listitem').filter({ hasText: `You: ${text}` }).last()).toBeVisible();
    else await expect(box).toHaveValue('');
  };
  return { panel, transcript, say };
}

/** The design's Agent panel. */
const agentPanel = (page: Page) => page.locator('[data-screen="artifacts"]').getByRole('complementary', { name: /agent/i }).first();

/** The brief shows in the design's Agent panel as the person's message: a chat bubble, not a note oIDE sent. */
async function expectBriefFromPerson(page: Page, brief: string) {
  const panel = agentPanel(page);
  await expect(panel).toBeVisible({ timeout: 20_000 });
  // Not the conversation's tab, which is titled with it too.
  await expect(panel.getByText(brief).locator('xpath=self::*[not(ancestor::*[@role="tab"])]')).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByRole('note').filter({ hasText: brief })).toHaveCount(0);
}

let run: Run | undefined;

test.afterEach(async () => {
  await finish(run);
  run = undefined;
});

test('text: one question, the design and its agent with the brief, two prompts through the countdown, and the finished notice', async () => {
  test.setTimeout(240_000);
  run = await start();
  const { page } = run.ctx;
  const { transcript, say } = await openPanel(page);
  const replies = transcript.getByRole('listitem').filter({ hasText: /^Orchestrator: / });

  // The request, then its one question.
  await say('Create a design for a landing page for a bike shop');
  await expect(replies.filter({ hasText: 'How should it feel, and what should a visitor do first?' })).toBeVisible({ timeout: 60_000 });

  // The answer: the design is created, its agent starts with the brief, and the window shows the design.
  await say('Warm and friendly; book a repair');
  await expect(replies.filter({ hasText: 'I started a design agent on the Bike shop landing page and opened it for you.' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible();
  const designs = (await run.invoke('artifacts.list', {})) as Array<{ id: string; title: string; kind: string }>;
  const design = designs.find((a) => a.title === 'Bike shop landing page');
  expect(design?.kind).toBe('design');

  // The design's Agent panel: the brief is the person's message.
  const brief = 'Design a landing page for a bike shop. Warm and friendly; book a repair.';
  await expectBriefFromPerson(page, brief);

  // The design agent's first prompt: the orchestrator asks, the person says yes, the countdown runs out: allowed.
  const asks = replies.filter({ hasText: /design agent wants to .*Shall I allow it\?/ });
  await expect(asks).toHaveCount(1, { timeout: 60_000 });
  await say('Yes, allow it');
  const pill = page.getByRole('group', { name: /^Confirm: Allow/ });
  await expect(pill).toBeVisible({ timeout: 30_000 });
  await expect(pill.getByRole('progressbar', { name: 'Seconds left' })).toBeVisible();
  await expect(pill).toBeHidden({ timeout: 15_000 });
  await expect(replies.filter({ hasText: 'Done: allowed.' })).toBeVisible({ timeout: 30_000 });

  // The second: the person says yes, then "stop" while the countdown runs: cancelled, and the prompt is denied.
  await expect(asks).toHaveCount(2, { timeout: 60_000 });
  await say('Yes');
  await expect(pill).toBeVisible({ timeout: 30_000 });
  await say('stop', { heard: false });
  await expect(pill).toBeHidden({ timeout: 5_000 });
  await expect(transcript.getByRole('listitem').filter({ hasText: 'You: stop' })).toHaveCount(0);
  await expect(replies.filter({ hasText: /^Orchestrator: Cancelled/ })).toBeVisible({ timeout: 30_000 });

  // The design agent ran the first command, not the second, and finished.
  await expect(agentPanel(page)).toContainText('The formatting check ran.', { timeout: 60_000 });
  await expect(agentPanel(page)).toContainText('I left the old drafts');

  // A notice tells the orchestrator the design agent finished, and it says so.
  await expect(replies.filter({ hasText: 'The Bike shop landing page design is ready. Want me to open it?' })).toBeVisible({ timeout: 60_000 });
  const { agentId } = (await run.invoke('orchestrator.status')) as { agentId?: string };
  const events = (await run.invoke('agents.events', { agentId, limit: 5000 })) as Array<{ kind?: string; type?: string; payload?: unknown }>;
  expect(JSON.stringify(events)).toMatch(/finished its turn/);
});

test('voice: a WAV through push-to-talk reaches the orchestrator, which asks one question and starts the design agent with the brief', async () => {
  test.setTimeout(180_000);
  run = await start({ OIDE_E2E_STT: WAV_SAYS });
  const { page } = run.ctx;

  // The microphone plays the fixture: the window's real getUserMedia, swapped for a stream of the WAV (once, from the
  // moment the microphone opens). Everything after it is oIDE's own: 16 kHz chunks, voice.audio, the activity detector.
  const wav = readFileSync(WAV).toString('base64');
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ctx = new AudioContext({ sampleRate: 16_000 });
    const audio = await ctx.decodeAudioData(bytes.buffer);
    navigator.mediaDevices.getUserMedia = async () => {
      await ctx.resume();
      const out = ctx.createMediaStreamDestination();
      const src = ctx.createBufferSource();
      src.buffer = audio;
      src.connect(out);
      src.start(ctx.currentTime + 0.1);
      return out.stream;
    };
  }, wav);

  const { transcript, say } = await openPanel(page);
  const replies = transcript.getByRole('listitem').filter({ hasText: /^Orchestrator: / });

  // Hold to talk on the orchestrator's top bar button while the fixture plays, then let go: the utterance is sent once.
  // (The button, not the Ctrl+Space shortcut: its window handler throws on a real KeyboardEvent, card c_rw9eiidmcq.)
  const button = page.getByRole('button', { name: /^Orchestrator, / });
  await button.hover();
  await page.mouse.down();
  const pill = page.getByRole('status', { name: 'Voice' });
  await expect(pill).toContainText(WAV_SAYS, { timeout: 20_000 });
  // The fixture is about 4.2 s long; its last 1.5 s are quiet.
  await page.waitForTimeout(4_500);
  await page.mouse.up();

  await expect(transcript.getByRole('listitem').filter({ hasText: `You: ${WAV_SAYS}` })).toHaveCount(1, { timeout: 30_000 });
  await expect(replies.filter({ hasText: 'What is the design for?' })).toBeVisible({ timeout: 60_000 });

  await say('A landing page for a bike shop');
  await expect(replies.filter({ hasText: 'I started a design agent on the Bike shop landing page and opened it for you.' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible();
  await expectBriefFromPerson(page, 'Design a landing page for a bike shop.');
});
