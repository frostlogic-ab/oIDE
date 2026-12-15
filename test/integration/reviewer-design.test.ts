import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CaptureRequest } from '../../apps/desktop/src/main/services/page-capture.js';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * The reviewer checks the built screens against the design linked on the card (ADR 0034, amendment "The reviewer
 * checks the built screens against the design"), through the real IPC router, services and MCP server, with
 * tools/fake-claude as builder and reviewer. Plain Node has no hidden window, so the two renderers (the builder's
 * capture_page and the design render) are stand-ins that return real PNGs; everything between them is oIDE's.
 * The builder (`build-with-evidence`) writes feature.txt, captures its page and submits it as evidence; the reviewer
 * (`reviewer-design`) counts the images on its first message and the design renders listed, and answers a design
 * mismatch until review-fixed.txt is on the branch.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const PAGE = 'http://localhost:5173/pages/settings.html';

/** A real PNG of the given size (oIDE reads its IHDR). */
function png(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(1))), chunk('IEND', Buffer.alloc(0))]);
}

async function setup(opts: { gate?: boolean } = {}) {
  const pages: CaptureRequest[] = [];
  const designs: CaptureRequest[] = [];
  const h = await startHarness({
    confirm: 'accept',
    trust: true,
    platform: {
      capturePage: async (req) => (pages.push(req), { ok: true, png: png(req.width, 900), width: req.width, height: 900 }),
      captureArtifactPage: async (req) => (designs.push(req), { ok: true, png: png(req.width, 1000), width: req.width, height: 1000 }),
    },
  });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  if (opts.gate) {
    mkdirSync(join(repo, '.oide'), { recursive: true });
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'ok', name: 'Passes', command: 'node -e "process.exit(0)"', timeoutSec: 60 }] }));
    await h.call('settings.update', { patch: { agents: { verification: { reviewer: true } } } });
  }
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  if (opts.gate) {
    const info = await h.call('checks.forProject', { projectId: project.id });
    await h.call('checks.accept', { projectId: project.id, hash: info.hash });
  }
  const record = join(h.userData, 'fake-claude-record.jsonl');
  await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-record ${JSON.stringify(record)}` } } });
  return { h, project, pages, designs, record };
}

/** A board card for the work, linking a two-page design (or none), and the builder started for it and linked to it. */
async function builderOnCard(h: Harness, projectId: string, goal: string, opts: { design: boolean }) {
  const ids: string[] = [];
  if (opts.design) {
    const design = await h.call('artifacts.create', { title: 'Settings design', kind: 'design', projectId, content: '<!doctype html><title>Home</title><h1>Home</h1>' });
    await h.call('artifacts.writeFiles', { id: design.id, files: [{ path: 'pages/settings.html', encoding: 'utf8', data: '<!doctype html><title>Settings</title><button>Save</button>' }] });
    ids.push(design.id);
  }
  const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId, location: 'app-data' });
  const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Build the settings page', ...(ids.length ? { designs: ids } : {}) }] });
  const cardId = added.results[0]!.cardId!;
  const [a] = await h.call('agents.spawn', { projectId, title: 'Settings page', goal, mode: 'acceptEdits', strategy });
  await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: a!.id }] });
  return a!.id;
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

/** Wait until `ok`, allowing every tool call an agent asks for on the way. */
function until(h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, ms = 60_000): Promise<AgentSummary> {
  const answered = new Set<string>();
  return waitFor(
    async () => {
      for (const a of await h.call('agents.list', undefined)) {
        const p = a.pendingPermission;
        if (a.status === 'needs-permission' && p && !answered.has(p.requestId)) {
          answered.add(p.requestId);
          await h.call('agents.answerPermission', { agentId: a.id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
      }
      const s = await live(h, id);
      return s && ok(s) && s;
    },
    what,
    ms,
  );
}

/** What the reviewers said they saw: "images: 2 | design renders: 1 | verdict: ok (…)" per reviewer turn. */
async function reviewerNotes(h: Harness): Promise<string[]> {
  const out: string[] = [];
  const reviewers = (await h.call('agents.listArchived', { limit: 200 })).items.filter((a) => a.reviewOf !== undefined).sort((a, b) => a.createdAt - b.createdAt);
  for (const { id } of reviewers) {
    const events = await h.call('agents.events', { agentId: id, limit: 500 });
    for (const e of events) if (e.type === 'assistant-text' && e.text.startsWith('images: ')) out.push(e.text);
  }
  return out;
}

/** The text of every user message an agent's CLI received (fake-claude's record of its stdin). */
function stdinTexts(record: string): string[] {
  return readFileSync(record, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { stdin?: { message?: { content?: Array<{ type: string; text?: string }> } } })
    .flatMap((r) => r.stdin?.message?.content?.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])) ?? []);
}

// Genuinely slow (wiki testing.md, "Load and flakes"): every main service and two or three fake CLIs with worktrees.
describe('the reviewer checks the built screens against the linked design (main services, fake-claude)', { timeout: 180_000 }, () => {
  it('gate: the design render follows the screenshot; a mismatch sends the work back with its findings; the fix is verified', async () => {
    const { h, project, pages, designs, record } = await setup({ gate: true });
    const id = await builderOnCard(h, project.id, `Build the settings page ${PAGE} [fake-scenario:build-with-evidence] [fake-reviewer:reviewer-design]`, { design: true });

    const done = await until(h, id, (s) => s.verification?.state === 'verified' || s.verification?.state === 'failed', 'gate ended', 150_000);
    expect(done.verification).toMatchObject({ state: 'verified', reviewer: 'pass' });

    // The builder captured its page at 1280; the design's page its caption names was rendered at that width.
    expect(pages).toEqual([{ url: PAGE, width: 1280, height: 800, fullPage: false }]);
    expect(designs[0]).toMatchObject({ width: 1280, fullPage: true });
    // A picture of the design: served without the source map (ADR 0046).
    expect(designs[0]!.url).toMatch(/\/pages\/settings\.html\?oide-map=off$/);

    // The first reviewer got the screenshot and the design render as images, and answered a mismatch: recorded as fail.
    // The gate goes on at the verdict: the second reviewer is archived a moment after Verified.
    const notes = await waitFor(async () => {
      const n = await reviewerNotes(h);
      return n.length >= 2 && n;
    }, 'both reviewers archived');
    expect(notes[0]).toMatch(/^images: 2 \| design renders: 1 \| verdict: ok/);
    expect(notes[0]).toContain('recorded as fail because it has a design mismatch');
    const failed = h.eventsOf('agents.summary').find((s) => s.id === id && s.reviewVerdict?.design?.result === 'mismatch')?.reviewVerdict;
    expect(failed).toMatchObject({ result: 'fail', trigger: 'gate', design: { result: 'mismatch', findings: ['The primary button is outlined in the design, filled in the build.'], designs: 1 } });

    // The gate sent the work back with the design findings in the fix message.
    const fix = stdinTexts(record).filter((t) => t.startsWith('The built screens do not match the design'));
    expect(fix).toHaveLength(1);
    expect(fix[0]).toContain('- The primary button is outlined in the design, filled in the build.');
    expect(fix[0]).toContain('[Sent by oIDE] An independent reviewer found problems in your work (round 1 of 3).');
    const shown = (await h.call('agents.events', { agentId: id, limit: 5000 })).filter((e) => e.type === 'user-text' && e.text.startsWith('Review feedback ('));
    expect(shown.map((e) => (e as { text: string }).text)).toEqual(['Review feedback (1 design difference, 0 comments)']);

    // The fix was reviewed again and passed. Its new submission carried no screenshot, so the design is Not checked
    // there: no images, and not a failure.
    expect(done.reviewVerdict).toMatchObject({ result: 'pass', trigger: 'gate', design: { result: 'not_checked', reason: 'no_evidence' } });
    expect(notes[1]).toMatch(/^images: 0 \| design renders: 0 \| verdict: ok/);
    expect(h.emitErrors).toEqual([]);
  });

  it('no screenshots: no images, and the design is "Not checked: no evidence", which does not fail the work', async () => {
    const { h, project, designs } = await setup();
    const id = await builderOnCard(h, project.id, 'Add feature.txt [fake-scenario:review] [fake-reviewer:reviewer-design]', { design: true });
    await until(h, id, (s) => s.status === 'ready-for-review', 'builder ready for review');
    const r = await h.call('review.requestReview', { agentId: id });
    const b = await until(h, id, (s) => Boolean(s.reviewVerdict), 'verdict');
    expect(b.reviewVerdict).toMatchObject({ result: 'pass', design: { result: 'not_checked', reason: 'no_evidence', findings: [] } });
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    expect(await reviewerNotes(h)).toEqual([expect.stringMatching(/^images: 0 \| design renders: 0 \| verdict: ok/)]);
    expect(designs).toEqual([]);
  });

  it('a card without a design: only the screenshot is attached, and the verdict has no design section', async () => {
    const { h, project, designs } = await setup();
    const id = await builderOnCard(h, project.id, `Build the settings page ${PAGE} [fake-scenario:build-with-evidence] [fake-reviewer:reviewer-design]`, { design: false });
    await until(h, id, (s) => s.status === 'ready-for-review', 'builder ready for review');
    expect((await live(h, id))!.review?.evidence).toHaveLength(1);
    const r = await h.call('review.requestReview', { agentId: id });
    const b = await until(h, id, (s) => Boolean(s.reviewVerdict), 'verdict');
    expect(b.reviewVerdict!.result).toBe('pass');
    expect(b.reviewVerdict!.design).toBeUndefined();
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    expect(await reviewerNotes(h)).toEqual([expect.stringMatching(/^images: 1 \| design renders: 0 \| verdict: ok/)]);
    expect(designs).toEqual([]);
  });
});
