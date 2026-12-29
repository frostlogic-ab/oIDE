/**
 * Dev mock for Source control, Review and Files (docs/wiki/raw/design/SourceControl.dc.html,
 * Review.dc.html, Files.dc.html): sync state, agent worktrees, overlaps, commits, the "Retry failed
 * Stripe webhooks" diff, review comments, file trees and contents. Used only by the mock bridge
 * (`pnpm dev:web`) and renderer tests. Every value goes through the protocol schemas.
 */
import {
  AgentLeftover,
  AgentSummary,
  applyReplacements,
  buildSearchRegExp,
  findMatches,
  pathFilter,
  scorePath,
  type ArtifactMeta,
  type ContentFileResult,
  type FileNameMatch,
  type FileChange,
  CommitInfo,
  FileDiff,
  OverlapWarning,
  ReviewComment,
  SyncState,
  WorktreeInfo,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type EventName,
  type EventPayload,
  type FileNode,
} from '@oide/protocol';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
const ago = (ms: number) => now - ms;

export const PROJECT_PATHS: Record<string, string> = {
  oide: '/Users/you/code/oide',
  'billing-api': '/Users/you/code/billing-api',
  'docs-site': '/Users/you/code/docs-site',
};
const WT_ROOT = '/Users/you/.oide/worktrees';

// ---------------------------------------------------------------- sync state

export const sync: Record<string, SyncState> = {
  oide: SyncState.parse({ branch: 'main', upstream: 'origin/main', behind: 2, dirtyFiles: ['CLAUDE.md'], lastFetchAt: ago(4 * MIN) }),
  'billing-api': SyncState.parse({ branch: 'main', upstream: 'origin/main', lastFetchAt: ago(6 * MIN) }),
  'docs-site': SyncState.parse({ branch: 'main', upstream: 'origin/main', ahead: 1, lastFetchAt: ago(2 * MIN) }),
};

/** Local branches besides the checked-out one, and remote-only branches, per project (Switch branch). */
export const otherBranches: Record<string, { local: string[]; remote: string[] }> = {
  oide: { local: ['release/1.1', 'spike/terminal-tabs'], remote: ['origin/fix/windows-paths'] },
  'billing-api': { local: [], remote: ['origin/feature/invoices'] },
  'docs-site': { local: ['draft/guide'], remote: [] },
};

// ---------------------------------------------------------------- worktrees

const wt = (w: Omit<WorktreeInfo, 'orphaned' | 'ahead' | 'behind' | 'changedFiles'> & Partial<WorktreeInfo>) => WorktreeInfo.parse(w);

export const worktrees: Record<string, WorktreeInfo[]> = {
  oide: [
    wt({
      agentId: 'a-shell', projectId: 'oide', path: `${WT_ROOT}/oide/shell-layout`, branch: 'oide/shell-layout', baseRef: 'main', ahead: 4,
      diff: { files: 7, additions: 214, deletions: 37 },
      changedFiles: ['src/shell/Layout.tsx', 'src/shell/SessionGrid.tsx', 'src/shell/StatusBar.tsx', 'src/shell/SessionGrid.test.tsx', 'src/shell/index.ts', 'src/styles/tokens.css', 'package.json'],
    }),
    wt({
      agentId: 'a-bridge', projectId: 'oide', path: `${WT_ROOT}/oide/cli-bridge`, branch: 'oide/cli-bridge', baseRef: 'main', ahead: 2, behind: 2,
      diff: { files: 3, additions: 127, deletions: 4 },
      changedFiles: ['src/main/cli/SessionHost.ts', 'src/main/cli/parser.ts', 'package.json'],
    }),
    wt({
      agentId: 'a-manifest', projectId: 'oide', path: `${WT_ROOT}/oide/ext-manifest`, branch: 'oide/ext-manifest', baseRef: 'main', ahead: 1,
      diff: { files: 2, additions: 310, deletions: 0 },
      changedFiles: ['docs/rfc/extension-manifest.md', 'schema/manifest.schema.json'],
    }),
  ],
  'billing-api': [
    wt({
      agentId: 'a-webhook', projectId: 'billing-api', path: `${WT_ROOT}/billing-api/webhook-retry`, branch: 'billing-api/webhook-retry', baseRef: 'main', ahead: 3,
      diff: { files: 8, additions: 128, deletions: 24 },
      changedFiles: ['src/webhooks/retry.ts', 'src/webhooks/handler.ts', 'src/queue/deadLetter.ts', 'db/migrations/0042.sql', 'src/config/stripe.ts', 'test/retry.test.ts', 'test/handler.test.ts', 'README.md'],
    }),
    wt({
      agentId: 'a-invoice', projectId: 'billing-api', path: `${WT_ROOT}/billing-api/invoice-test`, branch: 'billing-api/invoice-test', baseRef: 'main',
      diff: { files: 1, additions: 6, deletions: 2 },
      changedFiles: ['test/invoice.test.ts'],
    }),
  ],
  'docs-site': [
    wt({
      agentId: 'a-docs', projectId: 'docs-site', path: `${WT_ROOT}/docs-site/getting-started`, branch: 'docs-site/getting-started', baseRef: 'main', ahead: 2,
      diff: { files: 4, additions: 120, deletions: 96 },
      changedFiles: ['content/docs/start/install.mdx', 'content/docs/start/quickstart.mdx', 'content/docs/start/index.mdx', 'astro.config.mjs'],
      pr: { state: 'draft', number: 18, url: 'https://github.com/you/docs-site/pull/18' },
      // Follow-up work after the draft PR: Review offers Push to pull request #18.
      unpushed: 1,
      uncommitted: 2,
    }),
  ],
};

// ---------------------------------------------------------------- leftover agent branches and worktrees

const lo = (r: Partial<AgentLeftover> & { key: string }) => AgentLeftover.parse(r);
const sha = (c: string) => c.repeat(40).slice(0, 40);

/** Settings › Projects › Agent branches and worktrees (dev preview). */
export const leftovers: Record<string, AgentLeftover[]> = {
  oide: [
    lo({ key: `path:${WT_ROOT}/oide/stray-notes`, path: `${WT_ROOT}/oide/stray-notes`, folderExists: true }),
    lo({ key: 'branch:oide/fix-flaky-test', branch: 'oide/fix-flaky-test', sha: sha('a'), lastCommitAt: ago(6 * DAY), path: `${WT_ROOT}/oide/fix-flaky-test`, folderExists: true, registered: true, merged: true, mergedBy: 'git', uncommitted: 0 }),
    lo({ key: 'branch:oide/telemetry-buckets', branch: 'oide/telemetry-buckets', sha: sha('b'), lastCommitAt: ago(5 * DAY), merged: false, unmergedCount: 3, unmergedCommits: [{ sha: sha('b'), subject: 'Bucket the session lengths' }, { sha: sha('c'), subject: 'Add the consent banner copy' }, { sha: sha('d'), subject: 'Wire the opt-in switch' }] }),
    lo({ key: 'branch:oide/docs-wiki-lint', branch: 'oide/docs-wiki-lint', sha: sha('e'), lastCommitAt: ago(4 * DAY), path: `${WT_ROOT}/oide/docs-wiki-lint`, folderExists: true, registered: true, merged: true, mergedBy: 'pr', pr: { number: 141, state: 'merged', url: 'https://github.com/acme/oide/pull/141' }, agent: { id: 'a-old-docs', title: 'Lint the wiki links', state: 'archived' }, uncommitted: 0 }),
    lo({ key: 'branch:oide/keymap-chords', branch: 'oide/keymap-chords', sha: sha('f'), lastCommitAt: ago(3 * DAY), path: `${WT_ROOT}/oide/keymap-chords`, folderExists: true, registered: true, merged: false, unmergedCount: 1, unmergedCommits: [{ sha: sha('f'), subject: 'Chord bindings for the Wall' }], uncommitted: 2 }),
    lo({ key: 'branch:oide/pr-preview', branch: 'oide/pr-preview', sha: sha('1'), lastCommitAt: ago(2 * DAY), path: `${WT_ROOT}/oide/pr-preview`, folderExists: true, registered: true, merged: false, unmergedCount: 4, pr: { number: 150, state: 'open', url: 'https://github.com/acme/oide/pull/150' }, blocked: 'open-pr', uncommitted: 0 }),
    lo({ key: 'branch:oide/shell-layout', branch: 'oide/shell-layout', sha: sha('2'), lastCommitAt: ago(40 * MIN), path: `${WT_ROOT}/oide/shell-layout`, folderExists: true, registered: true, merged: false, unmergedCount: 4, agent: { id: 'a-shell', title: 'Build the window shell layout', state: 'live' }, blocked: 'live-agent' }),
  ],
};

export const overlaps: Record<string, OverlapWarning[]> = {
  oide: [OverlapWarning.parse({ projectId: 'oide', agentIds: ['a-shell', 'a-bridge'], files: ['package.json'], conflicts: true })],
  'billing-api': [],
  'docs-site': [],
};

// ---------------------------------------------------------------- commits

const commit = (sha: string, message: string, at: number, agent?: string) => CommitInfo.parse({ sha, message, author: 'You', agent, ts: ago(at) });

export const commitsByProject: Record<string, CommitInfo[]> = {
  oide: [
    commit('a41c9e2', 'Add focus view keyboard shortcuts', 2 * HOUR),
    commit('7d03b15', 'Merge oide/status-bar: plan usage meters', 26 * HOUR),
    commit('c9e2210', 'Scaffold the desktop shell', 3 * DAY, 'Scaffold'),
  ],
  'billing-api': [commit('5be8d01', 'Bump Stripe SDK', 4 * DAY), commit('19af7c3', 'Add invoice PDF export', 8 * DAY, 'Invoice')],
  'docs-site': [commit('e02d4aa', 'Fix typo in install page', HOUR), commit('b7710c2', 'Add search', 15 * DAY, 'Search')],
};

// ---------------------------------------------------------------- the webhook diff

function filePatch(path: string, status: FileDiff['status'], lines: string[]): FileDiff {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.startsWith('@@')) continue;
    if (l.startsWith('+')) additions++;
    else if (l.startsWith('-')) deletions++;
  }
  return FileDiff.parse({ path, status, additions, deletions, patch: lines.join('\n') + '\n' });
}

const added = (body: string[]) => [`@@ -0,0 +1,${body.length} @@`, ...body.map((l) => '+' + l)];

export const RETRY_TS_NEW = [
  "import { stripe } from '../config/stripe';",
  "import { deadLetter } from '../queue/deadLetter';",
  '',
  'const MAX_ATTEMPTS = 6;',
  'const BASE_DELAY_MS = 30_000;',
  '',
  'export async function retry(event, attempt = 1) {',
  '  try {',
  '    return await handle(event);',
  '  } catch (err) {',
  '    if (attempt >= MAX_ATTEMPTS) return deadLetter.push(event, err);',
  '    const delay = BASE_DELAY_MS * 2 ** (attempt - 1);',
  '    await schedule(() => retry(event, attempt + 1), delay);',
  '  }',
  '}',
  '',
  '/**',
  ' * Run `fn` after `ms`, keeping the timer referenced so the',
  ' * worker does not exit while retries are pending.',
  ' */',
  'export function schedule(fn: () => Promise<unknown>, ms: number) {',
  '  return new Promise<void>((resolve, reject) => {',
  '    setTimeout(() => {',
  '      fn().then(() => resolve(), reject);',
  '    }, ms);',
  '  });',
  '}',
  '',
  'export function isRetryable(err: unknown): boolean {',
  '  if (!(err instanceof Error)) return true;',
  '  const status = (err as { statusCode?: number }).statusCode;',
  '  if (status === undefined) return true;',
  '  return status >= 500 || status === 429;',
  '}',
  '',
  'export async function retryAll(events: StripeEvent[]) {',
  '  const results = await Promise.allSettled(events.map((e) => retry(e)));',
  "  const failed = results.filter((r) => r.status === 'rejected');",
  '  if (failed.length) {',
  '    console.warn(`[webhooks] ${failed.length} events failed`);',
  '  }',
  '  return {',
  '    total: events.length,',
  '    failed: failed.length,',
  '    dead: await deadLetter.size(),',
  '  };',
  '  // Dead events stay queued until someone replays them.',
  '}',
];

const retryPatch = [
  '@@ -1,6 +1,48 @@',
  " import { stripe } from '../config/stripe';",
  "+import { deadLetter } from '../queue/deadLetter';",
  ' ',
  '+const MAX_ATTEMPTS = 6;',
  '+const BASE_DELAY_MS = 30_000;',
  ' ',
  '-export async function retry(event) {',
  '-  return handle(event);',
  ...RETRY_TS_NEW.slice(6, 47).map((l) => '+' + l),
  ' }',
];

export const webhookDiff: FileDiff[] = [
  filePatch('src/webhooks/retry.ts', 'modified', retryPatch),
  filePatch('src/webhooks/handler.ts', 'modified', [
    '@@ -1,14 +1,11 @@',
    " import type { Request, Response } from 'express';",
    "-import { stripe, WEBHOOK_SECRET } from '../config/stripe';",
    "-import { log } from '../log';",
    "+import { stripe, webhookSecret } from '../config/stripe';",
    "+import { retry } from './retry';",
    ' ',
    ' export async function handler(req: Request, res: Response) {',
    "-  const sig = req.headers['stripe-signature'];",
    '-  let event;',
    '-  try {',
    '-    event = stripe.webhooks.constructEvent(req.body, sig, WEBHOOK_SECRET);',
    '-  } catch (err) {',
    "-    log.error('bad signature', err);",
    '-    return res.status(400).end();',
    '-  }',
    "+  const sig = String(req.headers['stripe-signature'] ?? '');",
    '+  const event = verify(req.body, sig);',
    '+  if (!event) return res.status(400).end();',
    '+  void retry(event);',
    '   res.status(200).end();',
    ' }',
    '@@ -30,9 +27,19 @@ export async function handle(event) {',
    '   switch (event.type) {',
    "     case 'invoice.paid':",
    '       return markPaid(event.data.object);',
    "-    case 'invoice.payment_failed':",
    '-      return notifyFailed(event.data.object);',
    "+    case 'invoice.payment_failed': {",
    '+      await notifyFailed(event.data.object);',
    '+      return;',
    '+    }',
    '     default:',
    '       return;',
    '   }',
    ' }',
    '+',
    '+function verify(body: Buffer, sig: string) {',
    '+  try {',
    '+    return stripe.webhooks.constructEvent(body, sig, webhookSecret());',
    '+  } catch {',
    '+    return null;',
    '+  }',
    '+}',
  ]),
  filePatch(
    'src/queue/deadLetter.ts',
    'added',
    added([
      "import { db } from '../db';",
      '',
      'export interface DeadEvent {',
      '  id: string;',
      '  type: string;',
      '  payload: unknown;',
      '  error: string;',
      '  failedAt: Date;',
      '}',
      '',
      'export const deadLetter = {',
      '  async push(event: { id: string; type: string }, err: unknown) {',
      "    await db('dead_letter').insert({",
      '      id: event.id,',
      '      type: event.type,',
      '      payload: JSON.stringify(event),',
      '      error: err instanceof Error ? err.message : String(err),',
      '      failed_at: new Date(),',
      '    });',
      '  },',
      '  async size() {',
      "    const [{ count }] = await db('dead_letter').count({ count: '*' });",
      '    return Number(count);',
      '  },',
      '};',
    ]),
  ),
  filePatch(
    'db/migrations/0042.sql',
    'added',
    added([
      '-- Dead-letter queue for webhook events that ran out of retries.',
      'CREATE TABLE dead_letter (',
      '  id         TEXT PRIMARY KEY,',
      '  type       TEXT NOT NULL,',
      '  payload    JSONB NOT NULL,',
      '  error      TEXT NOT NULL,',
      '  failed_at  TIMESTAMPTZ NOT NULL DEFAULT now()',
      ');',
      '',
      'CREATE INDEX dead_letter_failed_at ON dead_letter (failed_at);',
    ]),
  ),
  filePatch('src/config/stripe.ts', 'modified', [
    '@@ -1,6 +1,11 @@',
    " import Stripe from 'stripe';",
    ' ',
    "-export const stripe = new Stripe(process.env.STRIPE_KEY!, { apiVersion: '2024-06-20' });",
    '-export const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET!;',
    "+export const stripe = new Stripe(process.env.STRIPE_KEY!, { apiVersion: '2025-01-27' });",
    '+',
    '+export function webhookSecret(): string {',
    "+  const s = process.env.STRIPE_WEBHOOK_SECRET;",
    "+  if (!s) throw new Error('STRIPE_WEBHOOK_SECRET is not set');",
    '+  return s;',
    '+}',
    ' ',
    ' export const currency = "usd";',
  ]),
  filePatch(
    'test/retry.test.ts',
    'added',
    added([
      "import { describe, expect, it, vi } from 'vitest';",
      "import { retry, isRetryable } from '../src/webhooks/retry';",
      "import { deadLetter } from '../src/queue/deadLetter';",
      '',
      "describe('retry', () => {",
      "  it('dead-letters after six attempts', async () => {",
      "    const push = vi.spyOn(deadLetter, 'push').mockResolvedValue();",
      "    await retry({ id: 'evt_1', type: 'invoice.paid' }, 6);",
      '    expect(push).toHaveBeenCalledOnce();',
      '  });',
      '',
      "  it('retries 5xx and 429', () => {",
      '    expect(isRetryable(Object.assign(new Error(), { statusCode: 503 }))).toBe(true);',
      '    expect(isRetryable(Object.assign(new Error(), { statusCode: 429 }))).toBe(true);',
      '    expect(isRetryable(Object.assign(new Error(), { statusCode: 400 }))).toBe(false);',
      '  });',
      '});',
    ]),
  ),
  filePatch('test/handler.test.ts', 'modified', [
    '@@ -4,11 +4,6 @@ import { handler } from "../src/webhooks/handler";',
    " describe('handler', () => {",
    "-  it('rejects a bad signature', async () => {",
    '-    const res = mockRes();',
    "-    await handler(mockReq({ sig: 'nope' }), res);",
    '-    expect(res.status).toHaveBeenCalledWith(400);',
    '-  });',
    '-',
    "-  it('logs the error', async () => {",
    "-    expect(log.error).toHaveBeenCalled();",
    "+  it('answers 400 on a bad signature', async () => {",
    "+    const res = await call(handler, { sig: 'nope' });",
    '+    expect(res.statusCode).toBe(400);',
    '   });',
    ' });',
  ]),
  filePatch('README.md', 'modified', [
    '@@ -18,3 +18,7 @@ ## Webhooks',
    ' Stripe sends events to `/webhooks/stripe`.',
    ' ',
    ' Set `STRIPE_WEBHOOK_SECRET` in `.env`.',
    '+',
    '+Failed events retry up to 6 times with exponential backoff (30 s, 1 min, 2 min, …).',
    '+After that they land in the `dead_letter` table with the error. Replay them with',
    '+`pnpm webhooks:replay`.',
  ]),
];

export const diffsByAgent: Record<string, FileDiff[]> = {
  'a-webhook': webhookDiff,
  'a-invoice': [
    filePatch('test/invoice.test.ts', 'modified', [
      '@@ -12,5 +12,9 @@ describe("invoice dates", () => {',
      "   it('uses the billing day', () => {",
      "-    const d = new Date('2026-03-01T00:00:00');",
      '-    expect(dueDate(d).getDate()).toBe(15);',
      "+    vi.useFakeTimers();",
      "+    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));",
      "+    const d = new Date('2026-03-01T00:00:00Z');",
      '+    expect(dueDate(d).getUTCDate()).toBe(15);',
      '+    vi.useRealTimers();',
      '+    // TODO: customer timezone or UTC?',
      '   });',
      ' });',
    ]),
  ],
};

export const reviewComments: ReviewComment[] = [
  ReviewComment.parse({ id: 'rc-1', agentId: 'a-webhook', path: 'src/webhooks/retry.ts', line: 12, body: "Add jitter so retries from many events don't line up.", createdAt: ago(2 * MIN) }),
];

export const viewed: Record<string, string[]> = { 'a-webhook': ['src/webhooks/retry.ts'] };

// ---------------------------------------------------------------- file trees and contents

const STATUS_BAR = `import { usePlanUsage } from '../usage';
import { Meter } from './Meter';

export function StatusBar() {
  const { session, week } = usePlanUsage();
  const agents = useSessions().filter((s) => s.running);
  return (
    <footer className="status">
      <CliStatus />
      <Meter label="Session" value={session.used} resetsAt={session.resetsAt} />
      <Meter label="Week" value={week.used} resetsAt={week.resetsAt} />
    </footer>
  );
}
`;

/** Prefix of a mock file held as base64 (an image): `files.read` calls it binary, `files.readImage` returns it. */
const MOCK_BINARY = 'base64:';

const OIDE_FILES: Record<string, string> = {
  'src/main/cli/SessionHost.ts': "import { spawn } from 'node:child_process';\n\nexport class SessionHost {\n  start(worktree: string) {\n    return spawn('claude', ['--output-format', 'stream-json'], { cwd: worktree });\n  }\n}\n",
  'src/main/cli/parser.ts': "export function parseLine(line: string) {\n  try {\n    return JSON.parse(line);\n  } catch {\n    return undefined;\n  }\n}\n",
  'src/shell/Layout.tsx': "import { Rail } from './Rail';\nimport { StatusBar } from './StatusBar';\n\nexport function Layout({ children }) {\n  return (\n    <div className=\"frame\">\n      <Rail />\n      {children}\n      <StatusBar />\n    </div>\n  );\n}\n",
  'src/shell/SessionGrid.tsx': "export function SessionGrid({ sessions }) {\n  return <div className=\"grid\">{sessions.map((s) => <Tile key={s.id} session={s} />)}</div>;\n}\n",
  'src/shell/StatusBar.tsx': STATUS_BAR,
  'src/shell/Rail.tsx': "export function Rail() {\n  return <nav aria-label=\"Primary\" className=\"rail\" />;\n}\n",
  'src/extensions/registry.ts': 'export const registry = new Map<string, unknown>();\n',
  'src/extensions/loader.ts': "import { registry } from './registry';\n\nexport async function load(name: string) {\n  registry.set(name, await import(name));\n}\n",
  'docs/rfc/extension-manifest.md': '# Extension manifest\n\nEvery extension ships an `oide.json` next to its `package.json`.\n',
  'package.json': '{\n  "name": "oide",\n  "version": "0.1.0",\n  "private": true,\n  "scripts": {\n    "dev": "electron-vite dev",\n    "typecheck": "tsc --noEmit"\n  }\n}\n',
  'CLAUDE.md': '# oIDE: instructions for Claude Code\n\nRun `pnpm test` before you submit for review.\n',
  'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#15181D"/><circle cx="32" cy="32" r="16" fill="none" stroke="#7AA2F7" stroke-width="6"/></svg>\n',
  'assets/icon.png': `${MOCK_BINARY}iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBNAMQMPxnYAAAn3oJ9xmfv+sAAAAASUVORK5CYII=`,
};

const BILLING_FILES: Record<string, string> = {
  'src/webhooks/retry.ts': "import { stripe } from '../config/stripe';\n\n\nexport async function retry(event) {\n  return handle(event);\n}\n",
  'src/webhooks/handler.ts': "import type { Request, Response } from 'express';\n\nexport async function handler(req: Request, res: Response) {\n  res.status(200).end();\n}\n",
  'src/invoices/invoice.ts': 'export function dueDate(d: Date) {\n  return new Date(d.getFullYear(), d.getMonth(), 15);\n}\n',
  'src/invoices/pdf.ts': "export async function renderPdf(invoiceId: string) {\n  return Buffer.from(invoiceId);\n}\n",
  'src/config/stripe.ts': "import Stripe from 'stripe';\n\nexport const stripe = new Stripe(process.env.STRIPE_KEY!);\n",
  'test/invoice.test.ts': "import { dueDate } from '../src/invoices/invoice';\n\ntest('due on the 15th', () => {\n  expect(dueDate(new Date()).getDate()).toBe(15);\n});\n",
  'test/handler.test.ts': "import { handler } from '../src/webhooks/handler';\n",
  'package.json': '{\n  "name": "billing-api",\n  "version": "2.3.0"\n}\n',
  'README.md': '# billing-api\n\nStripe sends events to `/webhooks/stripe`.\n',
};

const DOCS_FILES: Record<string, string> = {
  'content/docs/start/install.mdx': '---\ntitle: Install\n---\n\nRun `npm install -g oide`, then open a project.\n',
  'content/docs/start/quickstart.mdx': '---\ntitle: Quickstart\n---\n\nSpawn your first agent with Ctrl K.\n',
  'astro.config.mjs': "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({ site: 'https://docs.example.com' });\n",
};

/** Root path → { relative path → content }. Worktrees start as copies of main plus the agent's files. */
export const files = new Map<string, Map<string, string>>();
/** Root path → what `files.changes` compares against (main's files; a worktree's base branch). */
const baselines = new Map<string, Map<string, string>>();
function addRoot(root: string, base: Record<string, string>, extra: Record<string, string> = {}) {
  files.set(root, new Map(Object.entries({ ...base, ...extra })));
  baselines.set(root, new Map(Object.entries(base)));
}

function treeOf(root: string): Map<string, string> {
  const tree = files.get(root);
  if (!tree) throw new Error(`[forbidden_path] ${root}`);
  return tree;
}

/** Mock `files.changes`: the in-memory tree against its baseline (worktrees count new files as added). */
export function mockChanges(root: string): FileChange[] {
  const tree = treeOf(root);
  const base = baselines.get(root) ?? new Map<string, string>();
  const wt = root.startsWith(WT_ROOT);
  const out: FileChange[] = [];
  for (const [path, content] of tree) {
    const was = base.get(path);
    if (was === undefined) out.push({ path, status: wt ? 'added' : 'untracked' });
    else if (was !== content) out.push({ path, status: 'modified' });
  }
  for (const path of base.keys()) if (!tree.has(path)) out.push({ path, status: 'deleted' });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Mock `files.original`: the baseline copy of a file. */
export function mockOriginal(root: string, path: string): { kind: 'text' | 'missing'; content: string } {
  treeOf(root);
  const was = baselines.get(root)?.get(path);
  return was === undefined ? { kind: 'missing', content: '' } : { kind: 'text', content: was };
}

/** Mock `files.discardChanges`: changed paths go back to the baseline. */
export function mockDiscard(root: string, paths: string[]): number {
  const tree = treeOf(root);
  const base = baselines.get(root) ?? new Map<string, string>();
  const picked = mockChanges(root).filter((c) => paths.includes(c.path));
  if (!picked.length) throw new Error('[git_failed] There are no changes to discard here.');
  for (const c of picked) {
    const was = base.get(c.path);
    if (was === undefined) tree.delete(c.path);
    else tree.set(c.path, was);
  }
  return picked.length;
}
addRoot(PROJECT_PATHS.oide!, OIDE_FILES);
addRoot(PROJECT_PATHS['billing-api']!, BILLING_FILES);
addRoot(PROJECT_PATHS['docs-site']!, DOCS_FILES);
addRoot(`${WT_ROOT}/oide/shell-layout`, OIDE_FILES, {
  'src/shell/StatusBar.tsx': STATUS_BAR.replace('<CliStatus />', '<CliStatus />\n      <AgentCount value={agents.length} />'),
  'src/shell/SessionGrid.test.tsx': "test('renders a tile per session', () => {});\n",
  'src/shell/index.ts': "export * from './Layout';\n",
  'src/styles/tokens.css': ':root {\n  --ground: #0e1013;\n}\n',
});
addRoot(`${WT_ROOT}/oide/cli-bridge`, OIDE_FILES);
addRoot(`${WT_ROOT}/oide/ext-manifest`, OIDE_FILES, { 'schema/manifest.schema.json': '{\n  "$schema": "https://json-schema.org/draft/2020-12/schema"\n}\n' });
addRoot(`${WT_ROOT}/billing-api/webhook-retry`, BILLING_FILES, {
  'src/webhooks/retry.ts': RETRY_TS_NEW.join('\n') + '\n',
  'src/queue/deadLetter.ts': "export const deadLetter = { push: async () => {}, size: async () => 0 };\n",
  'db/migrations/0042.sql': 'CREATE TABLE dead_letter (id TEXT PRIMARY KEY);\n',
  'test/retry.test.ts': "import { retry } from '../src/webhooks/retry';\n",
});
addRoot(`${WT_ROOT}/billing-api/invoice-test`, BILLING_FILES);
addRoot(`${WT_ROOT}/docs-site/getting-started`, DOCS_FILES, { 'content/docs/start/index.mdx': '---\ntitle: Getting started\n---\n' });

/** Root path → folders with no files (made by New folder); the file map only implies folders. */
export const emptyDirs = new Map<string, Set<string>>();

export function listDir(root: string, dir: string): FileNode[] {
  const all = files.get(root);
  if (!all) throw new Error(`[forbidden_path] ${root} is not a known project or worktree`);
  const prefix = dir ? dir.replace(/\/$/, '') + '/' : '';
  const dirs = new Set<string>();
  for (const d of emptyDirs.get(root) ?? []) {
    if (d.startsWith(prefix) && d.length > prefix.length) dirs.add(d.slice(prefix.length).split('/')[0]!);
  }
  const out: FileNode[] = [];
  for (const p of all.keys()) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash === -1) out.push({ name: rest, path: p, kind: 'file' });
    else dirs.add(rest.slice(0, slash));
  }
  const dirNodes: FileNode[] = [...dirs].sort().map((name) => ({ name, path: prefix + name, kind: 'dir' }));
  return [...dirNodes, ...out.sort((a, b) => a.name.localeCompare(b.name))];
}

/** Mock file management (files.create / rename / copy / delete) over the in-memory trees. */
function entryKind(root: string, path: string): 'file' | 'dir' | undefined {
  const tree = files.get(root);
  if (!tree) throw new Error(`[forbidden_path] ${root}`);
  if (tree.has(path)) return 'file';
  const pre = `${path}/`;
  if ([...tree.keys()].some((k) => k.startsWith(pre)) || [...(emptyDirs.get(root) ?? [])].some((d) => d === path || d.startsWith(pre))) return 'dir';
  return undefined;
}
function under(path: string, key: string): string | undefined {
  if (key === path) return '';
  return key.startsWith(`${path}/`) ? key.slice(path.length) : undefined;
}
export function mockCreate(root: string, path: string, kind: 'file' | 'dir'): void {
  if (entryKind(root, path)) throw new Error(`[conflict] A file or folder named ${path.split('/').pop()} already exists here`);
  if (kind === 'file') files.get(root)!.set(path, '');
  else emptyDirs.set(root, new Set([...(emptyDirs.get(root) ?? []), path]));
}
function takeEntry(root: string, path: string): { files: Array<[string, string]>; dirs: string[] } {
  const tree = files.get(root)!;
  const out = { files: [] as Array<[string, string]>, dirs: [] as string[] };
  for (const [k, v] of [...tree]) {
    const rest = under(path, k);
    if (rest !== undefined) out.files.push([rest, v]);
  }
  for (const d of emptyDirs.get(root) ?? []) {
    const rest = under(path, d);
    if (rest !== undefined) out.dirs.push(rest);
  }
  return out;
}
function dropEntry(root: string, path: string): void {
  const tree = files.get(root)!;
  for (const k of [...tree.keys()]) if (under(path, k) !== undefined) tree.delete(k);
  const dirs = emptyDirs.get(root);
  if (dirs) for (const d of [...dirs]) if (under(path, d) !== undefined) dirs.delete(d);
}
function putEntry(root: string, path: string, e: { files: Array<[string, string]>; dirs: string[] }): void {
  const tree = files.get(root)!;
  for (const [rest, v] of e.files) tree.set(path + rest, v);
  if (e.dirs.length) emptyDirs.set(root, new Set([...(emptyDirs.get(root) ?? []), ...e.dirs.map((d) => path + d)]));
  if (!e.files.length && !e.dirs.length) emptyDirs.set(root, new Set([...(emptyDirs.get(root) ?? []), path]));
}
export function mockRename(root: string, from: string, to: string): void {
  if (!entryKind(root, from)) throw new Error(`[not_found] ${from} no longer exists`);
  if (from === to) return;
  if (entryKind(root, to)) throw new Error(`[conflict] A file or folder named ${to.split('/').pop()} already exists here`);
  const e = takeEntry(root, from);
  dropEntry(root, from);
  putEntry(root, to, e);
}
export function mockCopy(fromRoot: string, from: string, toRoot: string, toDir: string, move: boolean): string {
  const kind = entryKind(fromRoot, from);
  if (!kind) throw new Error(`[not_found] ${from} no longer exists`);
  if (!files.has(toRoot)) throw new Error(`[forbidden_path] ${toRoot}`);
  if (kind === 'dir' && fromRoot === toRoot && (toDir === from || toDir.startsWith(`${from}/`))) throw new Error('[invalid_input] Cannot paste a folder into itself');
  const name = from.split('/').pop()!;
  const join = (n: string) => (toDir ? `${toDir}/${n}` : n);
  let target = join(name);
  if (move && fromRoot === toRoot && target === from) return from;
  if (entryKind(toRoot, target)) {
    if (move) throw new Error(`[conflict] A file or folder named ${name} already exists in ${toDir || 'the root folder'}`);
    const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let i = 1; entryKind(toRoot, target); i++) target = join(`${stem} copy${i === 1 ? '' : ` ${i}`}${ext}`);
  }
  const e = takeEntry(fromRoot, from);
  if (move) dropEntry(fromRoot, from);
  putEntry(toRoot, target, e);
  return target;
}
export function mockDelete(root: string, path: string): void {
  if (!entryKind(root, path)) throw new Error(`[not_found] ${path} no longer exists`);
  dropEntry(root, path);
}

export function fileHistory(path: string, root: string): CommitInfo[] {
  const isWorktree = root.startsWith(WT_ROOT);
  const base = [
    commit('3e1f0c7', `Update ${path.split('/').pop()}`, 26 * HOUR),
    commit('c9e2210', 'Scaffold the desktop shell', 3 * DAY, 'Scaffold'),
  ];
  if (isWorktree) base.unshift(commit('f00ba12', 'WIP from the agent', 20 * MIN, 'Window shell layout'));
  return base;
}

export const mentions: Record<string, ArtifactMeta[]> = {};

/** 64 hex chars from a string (stand-in for main's sha256: changes whenever the content does). */
export function mockHash(text: string): string {
  let out = '';
  for (let seed = 0; out.length < 64; seed++) {
    let h = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}

// ---------------------------------------------------------------- handlers

type Handlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };

export interface ScmMockDeps {
  agents: Map<string, AgentSummary>;
  emit: <K extends EventName>(event: K, payload: EventPayload<K>) => void;
  /** Fallback diffs (fixtures.diffs) for agents this module has none for. */
  fallbackDiffs?: Record<string, FileDiff[]>;
  /** The mock's archived agents: a merged agent of the line's sample moves there. */
  archived?: Map<string, AgentSummary>;
  /** Fallback artifacts for "Mentioned in". */
  artifacts?: ArtifactMeta[];
}

export function createScmHandlers({ agents, emit, fallbackDiffs = {}, archived, artifacts = [] }: ScmMockDeps): Handlers {
  const state = {
    sync: structuredClone(sync),
    worktrees: structuredClone(worktrees),
    overlaps: structuredClone(overlaps),
    commits: structuredClone(commitsByProject),
    comments: structuredClone(reviewComments),
    viewed: structuredClone(viewed),
    leftovers: structuredClone(leftovers),
    branches: structuredClone(otherBranches),
  };
  // `?wall=line`: its agents have worktrees too, so what is ready can merge.
  for (const a of agents.values()) {
    if (a.id.startsWith('line-') && a.branch && a.worktreePath) (state.worktrees[a.projectId] ??= []).push(wt({ agentId: a.id, projectId: a.projectId, path: a.worktreePath, branch: a.branch, baseRef: 'main', ahead: 1 }));
  }
  let nextId = 100;
  /** Agents asked to resolve their merge conflicts (their prediction is clean afterwards). */
  const resolved = new Set<string>();
  const need =<T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error(`[not_found] ${what}`);
    return v;
  };
  const syncOf = (projectId: string) => need(state.sync[projectId], `No project ${projectId}`);
  const changed = (projectId: string) => setTimeout(() => emit('git.changed', { projectId }), 0);
  const worktreeOf = (agentId: string) => Object.values(state.worktrees).flat().find((w) => w.agentId === agentId);
  const rootOf = (absPath: string) => [...files.keys()].sort((a, b) => b.length - a.length).find((r) => absPath === r || absPath.startsWith(r + '/'));

  return {
    'git.sync': ({ projectId }) => syncOf(projectId),
    'git.fetch': ({ projectId }) => ({ ...syncOf(projectId), lastFetchAt: Date.now() }),
    'git.pull': ({ projectId }) => {
      const before = syncOf(projectId);
      if (before.ahead > 0 && before.behind > 0) throw new Error('[git_failed] git pull failed: fatal: Not possible to fast-forward, aborting.');
      const s = (state.sync[projectId] = { ...before, behind: 0, lastFetchAt: Date.now() });
      emit('notify', { level: 'info', message: `Pulled ${projectId} (fast-forward).` });
      changed(projectId);
      return s;
    },
    'git.pullDiverged': ({ projectId, strategy, push = false }) => {
      const before = syncOf(projectId);
      // A local file named in the mock's dirty list that upstream also touched would conflict; keep it simple: never.
      const ahead = strategy === 'merge' ? before.ahead + 1 : before.ahead;
      const s = (state.sync[projectId] = { ...before, behind: 0, ahead: push ? 0 : ahead });
      changed(projectId);
      return { sync: s, conflicts: [], pushed: push };
    },
    'git.resolveDiverged': ({ projectId }) => {
      const s = syncOf(projectId);
      const id = `a-diverged-${nextId++}`;
      const summary = AgentSummary.parse({
        id, projectId, title: `Combine ${s.branch} with ${s.upstream ?? 'origin'}`, status: 'starting', mode: 'auto', model: 'opus',
        branch: `oide/combine-${s.branch}-${nextId}`, baseRef: s.branch, createdAt: Date.now(), updatedAt: Date.now(),
      });
      agents.set(id, summary);
      emit('agents.summary', summary);
      return [summary];
    },
    'git.push': ({ projectId }) => {
      const s = (state.sync[projectId] = { ...syncOf(projectId), ahead: 0 });
      emit('notify', { level: 'info', message: `Pushed ${projectId} to ${s.upstream ?? 'origin'}.` });
      changed(projectId);
      return s;
    },
    'git.commit': ({ projectId, message, files: picked }) => {
      const s = syncOf(projectId);
      const committed = picked ?? s.dirtyFiles;
      state.sync[projectId] = { ...s, ahead: s.ahead + 1, dirtyFiles: s.dirtyFiles.filter((f) => !committed.includes(f)) };
      const c = commit(Math.random().toString(16).slice(2, 9), message.split('\n')[0]!, 0);
      state.commits[projectId] = [c, ...(state.commits[projectId] ?? [])];
      changed(projectId);
      return c;
    },
    'git.discard': ({ projectId, files: picked }) => {
      const s = syncOf(projectId);
      const reverted = s.dirtyFiles.filter((f) => !picked || picked.includes(f));
      state.sync[projectId] = { ...s, dirtyFiles: s.dirtyFiles.filter((f) => !reverted.includes(f)) };
      changed(projectId);
      return { reverted: reverted.length };
    },
    'git.branches': ({ projectId }) => {
      const s = syncOf(projectId);
      const b = state.branches[projectId] ?? { local: [], remote: [] };
      const agentBranches = (state.worktrees[projectId] ?? []).map((w) => ({ name: w.branch, current: false, worktree: w.path }));
      return {
        current: s.branch,
        local: [{ name: s.branch, current: true, ...(s.upstream ? { upstream: s.upstream } : {}) }, ...b.local.map((name) => ({ name, current: false })), ...agentBranches],
        remote: b.remote.map((name) => ({ name, remote: 'origin', branch: name.slice('origin/'.length) })),
      };
    },
    'git.switchBranch': ({ projectId, branch, source = 'local' }) => {
      const s = syncOf(projectId);
      const b = (state.branches[projectId] ??= { local: [], remote: [] });
      if ((state.worktrees[projectId] ?? []).some((w) => w.branch === branch)) {
        throw new Error(`[git_failed] ${branch} is checked out in another worktree, so it can't be checked out here too.`);
      }
      let next = branch;
      if (source === 'new') {
        if (branch === s.branch || b.local.includes(branch)) throw new Error(`[git_failed] A branch named "${branch}" already exists.`);
      } else if (source === 'remote') {
        if (!b.remote.includes(branch)) throw new Error(`[git_failed] No remote branch ${branch}.`);
        b.remote = b.remote.filter((r) => r !== branch);
        next = branch.slice('origin/'.length);
      } else if (!b.local.includes(branch)) throw new Error(`[git_failed] No branch ${branch}.`);
      b.local = [s.branch, ...b.local.filter((x) => x !== next)];
      const upstream = source === 'remote' ? branch : source === 'local' && next === 'main' ? 'origin/main' : undefined;
      const out = (state.sync[projectId] = SyncState.parse({ branch: next, ...(upstream ? { upstream } : {}), dirtyFiles: s.dirtyFiles, lastFetchAt: s.lastFetchAt }));
      changed(projectId);
      return out;
    },
    'git.log': ({ projectId, limit }) => (state.commits[projectId] ?? []).slice(0, limit ?? 20),
    'git.worktrees': ({ projectId }) => state.worktrees[projectId] ?? [],
    'git.overlaps': ({ projectId }) => state.overlaps[projectId] ?? [],
    // Without a project: gh alone, which `app.diagnostics` of the mock does not find.
    'git.prAvailable': ({ projectId }) => (projectId ? { available: true } : { available: false, missing: 'gh' as const }),
    'git.autoMergeGuard': () => ({ bases: [{ base: 'main', state: 'protected' as const, requiredChecks: 2, requiredReviews: 1, checkedAt: Date.now() }] }),
    'git.autoMergeOff': () => ({ ok: true as const }),
    'git.mainCi': ({ projectId }) => ({ projectId, branch: 'main', state: 'green' as const, workflows: [{ name: 'CI', state: 'green' as const }], checkedAt: Date.now(), holding: false }),
    'git.diff': ({ agentId }) => diffsByAgent[agentId] ?? fallbackDiffs[agentId] ?? [],
    'git.mergeLocal': ({ agentId }) => {
      const w = need(worktreeOf(agentId), `No worktree for ${agentId}`);
      const conflict = (state.overlaps[w.projectId] ?? []).find((o) => o.conflicts && o.agentIds[1] === agentId);
      if (conflict) return { ok: false, conflicts: conflict.files };
      state.commits[w.projectId] = [commit(Math.random().toString(16).slice(2, 9), `Merge ${w.branch}`, 0), ...(state.commits[w.projectId] ?? [])];
      const s = syncOf(w.projectId);
      state.sync[w.projectId] = { ...s, ahead: s.ahead + 1 };
      const a = agents.get(agentId);
      if (a && archived && agentId.startsWith('line-')) {
        const done: AgentSummary = { ...a, archived: { at: Date.now(), reason: 'merged', worktreeRemoved: true }, updatedAt: Date.now() };
        agents.delete(agentId);
        archived.set(agentId, done);
        emit('agents.archived', done);
      }
      changed(w.projectId);
      return { ok: true, conflicts: [] };
    },
    // Same rule as mergeLocal: the second agent of a conflicting overlap would conflict, until it was asked to resolve.
    'git.predictMerge': ({ agentId, withMainStatus }) => {
      const w = worktreeOf(agentId);
      const now = Date.now();
      if (!w) return { agentId, status: 'unavailable' as const, reason: 'This agent works in the project folder; there is no branch to merge.', files: [], binary: [], submodules: [], behind: 0, ahead: 0, canAsk: false, computedAt: now };
      const conflict = resolved.has(agentId) ? undefined : (state.overlaps[w.projectId] ?? []).find((o) => o.conflicts && o.agentIds[1] === agentId);
      const s = syncOf(w.projectId);
      return {
        agentId,
        status: conflict ? ('conflicts' as const) : ('clean' as const),
        target: { branch: s.branch, sha: 'c0ffee1234567890c0ffee1234567890c0ffee12' },
        branchSha: 'beef00000000000000000000000000000000beef',
        files: conflict?.files ?? [],
        binary: [],
        submodules: [],
        behind: conflict ? 2 : w.behind,
        ahead: w.ahead,
        ...(withMainStatus ? { mainDirty: s.dirtyFiles } : {}),
        canAsk: true,
        computedAt: now,
      };
    },
    'git.askToResolve': ({ agentId }) => {
      const w = need(worktreeOf(agentId), `No worktree for ${agentId}`);
      const conflict = (state.overlaps[w.projectId] ?? []).find((o) => o.conflicts && o.agentIds[1] === agentId);
      resolved.add(agentId);
      const a = agents.get(agentId);
      if (a) {
        const next = { ...a, status: 'running' as const, mergeConflict: { target: syncOf(w.projectId).branch, targetSha: 'c0ffee1', files: conflict?.files ?? [], sentAt: Date.now() }, updatedAt: Date.now() };
        agents.set(agentId, next);
        emit('agents.summary', next);
      }
      changed(w.projectId);
      return { status: 'running' as const, files: conflict?.files.length ?? 0, unarchived: false, resumed: false };
    },
    'git.openPr': ({ agentId }) => {
      const w = need(worktreeOf(agentId), `No worktree for ${agentId}`);
      const number = nextId++;
      const url = `https://github.com/you/${w.projectId}/pull/${number}`;
      w.pr = { state: 'open', number, url };
      changed(w.projectId);
      const a = agents.get(agentId);
      if (a) {
        const next = { ...a, pr: { number, url, state: 'open' as const }, updatedAt: Date.now() };
        agents.set(agentId, next);
        emit('agents.summary', next);
      }
      return { url, number, state: 'open' as const };
    },
    'git.pushToPr': ({ agentId }) => {
      const w = need(worktreeOf(agentId), `No worktree for ${agentId}`);
      const pr = w.pr?.url && w.pr.number && (w.pr.state === 'open' || w.pr.state === 'draft') ? w.pr : undefined;
      if (!pr) throw new Error('This branch has no open pull request to push to. Open a pull request first.');
      const pushed = (w.unpushed ?? 0) + (w.uncommitted ? 1 : 0);
      const committed = Boolean(w.uncommitted);
      w.unpushed = 0;
      w.uncommitted = 0;
      changed(w.projectId);
      return { url: pr.url!, number: pr.number!, state: pr.state === 'draft' ? ('draft' as const) : ('open' as const), committed, pushed };
    },
    'git.reconcile':({ projectId, agentIds }) => {
      const [a, b] = agentIds.map((id) => agents.get(id)?.title ?? id);
      const id = `a-reconcile-${nextId++}`;
      const summary = AgentSummary.parse({
        id, projectId, title: `Reconcile ${a} with ${b}`, status: 'starting', mode: 'auto', model: 'opus',
        branch: `${projectId}/reconcile-${nextId}`, baseRef: 'main', createdAt: Date.now(), updatedAt: Date.now(),
      });
      agents.set(id, summary);
      emit('agents.summary', summary);
      return [summary];
    },
    'git.readyWorktrees': ({ projectId }) => ({ projectId, ready: 2, preparing: false }),
    'git.leftovers': ({ projectId }) => ({ base: 'main', prs: 'checked' as const, roots: [`${WT_ROOT}/${projectId}`], rows: state.leftovers[projectId] ?? [] }),
    'git.leftoverSize': ({ path }) => {
      let h = 0;
      for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      return { bytes: 40_000_000 + (h % 900_000_000), files: 1000 + (h % 50_000), capped: false };
    },
    'git.leftoverRemove': ({ projectId, items }) => {
      const rows = state.leftovers[projectId] ?? [];
      const results = items.map((item) => {
        const row = item.branch ? rows.find((r) => r.branch === item.branch) : rows.find((r) => r.path === item.path);
        const base = { ...(item.branch ? { branch: item.branch } : {}), ...(item.path ? { path: item.path } : {}) };
        if (!row) return { ...base, ok: false, removedFolder: false, deletedBranch: false, error: 'It is no longer there. Refresh the list.' };
        if (row.blocked) return { ...base, ok: false, removedFolder: false, deletedBranch: false, error: 'An agent or an open pull request still uses it.' };
        if (item.branch && !row.merged && item.confirmSha !== row.sha) return { ...base, ok: false, removedFolder: false, deletedBranch: false, error: 'Confirm deleting the unmerged commits.' };
        const removedFolder = !!row.path;
        if (item.branch) state.leftovers[projectId] = (state.leftovers[projectId] ?? []).filter((r) => r !== row);
        else if (row.branch) Object.assign(row, { path: undefined, folderExists: false, registered: false, uncommitted: undefined });
        else state.leftovers[projectId] = (state.leftovers[projectId] ?? []).filter((r) => r !== row);
        return { ...base, ok: true, removedFolder, deletedBranch: !!item.branch };
      });
      changed(projectId);
      return { results };
    },
    'git.pruneOrphans': ({ projectId }) => {
      const removed = (state.worktrees[projectId] ?? []).filter((w) => w.orphaned).map((w) => w.path);
      state.worktrees[projectId] = (state.worktrees[projectId] ?? []).filter((w) => !w.orphaned);
      changed(projectId);
      return { removed };
    },

    'review.comments': ({ agentId }) => state.comments.filter((c) => c.agentId === agentId),
    'review.addComment': ({ agentId, path, line, side, body }) => {
      const c = ReviewComment.parse({ id: `rc-${nextId++}`, agentId, path, line, side, body, createdAt: Date.now() });
      state.comments.push(c);
      return c;
    },
    'review.updateComment': ({ commentId, body }) => {
      const c = state.comments.find((x) => x.id === commentId && !x.sent && x.author !== 'reviewer');
      if (!c) throw new Error('[not_found] This comment was already sent or deleted.');
      c.body = body;
      return { ...c };
    },
    'review.deleteComment': ({ commentId }) => {
      state.comments = state.comments.filter((c) => c.id !== commentId);
      return { ok: true as const };
    },
    'review.sendFeedback': ({ agentId }) => {
      const pending = state.comments.filter((c) => c.agentId === agentId && !c.sent);
      if (!pending.length) throw new Error('[invalid_input] No comments to send');
      for (const c of pending) c.sent = true;
      const a = agents.get(agentId);
      if (a) {
        const next = { ...a, status: 'running' as const, activity: ['Revising after your review'], updatedAt: Date.now() };
        agents.set(agentId, next);
        emit('agents.summary', next);
      }
      return { ok: true as const };
    },
    'review.setViewed': ({ agentId, path, viewed: v }) => {
      const set = new Set(state.viewed[agentId] ?? []);
      if (v) set.add(path);
      else set.delete(path);
      state.viewed[agentId] = [...set];
      return { ok: true as const };
    },
    'review.viewed': ({ agentId }) => state.viewed[agentId] ?? [],
    // Reviewer agents (ADR 0034): a reviewer starts, then records a verdict a moment later.
    'review.reviewerState': ({ agentId }) => {
      const a = agents.get(agentId);
      const live = [...agents.values()].find((r) => r.reviewOf === agentId && r.status !== 'done');
      if (!a) return { canStart: false, reason: 'This agent is gone.' };
      if (a.reviewOf) return { canStart: false, reason: 'A reviewer cannot be reviewed.' };
      if (live) return { canStart: false, reason: 'A review is already running.', reviewerId: live.id };
      if (!a.diff || a.diff.files === 0) return { canStart: false, reason: 'There are no changes to review yet.' };
      return { canStart: true, ...(a.reviewVerdict ? { changedSinceReview: a.reviewVerdict.fingerprint !== `${a.diff.files}:${a.diff.additions}:${a.diff.deletions}` } : {}) };
    },
    'review.requestReview': ({ agentId }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error('[not_found] No such agent');
      const now = Date.now();
      const id = `a-review-${nextId++}`;
      const reviewer = AgentSummary.parse({
        id, projectId: a.projectId, title: `Review: ${a.title}`, status: 'running', mode: 'plan', model: 'opus',
        branch: a.branch, baseRef: a.baseRef, reviewOf: agentId, createdAt: now, updatedAt: now,
      });
      agents.set(id, reviewer);
      emit('agents.summary', reviewer);
      setTimeout(() => {
        const builder = agents.get(agentId);
        if (!builder || !agents.has(id)) return;
        const c = ReviewComment.parse({ id: `rc-${nextId++}`, agentId, path: 'src/webhooks/retry.ts', line: 12, body: 'The retry delay has no upper bound.', author: 'reviewer', severity: 'major', createdAt: Date.now() });
        state.comments.push(c);
        const d = builder.diff;
        const next = AgentSummary.parse({
          ...builder,
          reviewVerdict: {
            result: 'fail', summary: 'One major issue: retries can wait forever. The rest looks right.', findings: 1, severities: { blocker: 0, major: 1, minor: 0 },
            reviewerId: id, provider: 'claude', fingerprint: d ? `${d.files}:${d.additions}:${d.deletions}` : 'none', trigger: 'manual', at: Date.now(),
          },
        });
        agents.set(agentId, next);
        emit('agents.summary', next);
        const done = { ...reviewer, status: 'done' as const, updatedAt: Date.now() };
        agents.set(id, done);
        emit('agents.summary', done);
        emit('review.commentsChanged', { agentId });
      }, 3000);
      return reviewer;
    },

    // No language servers in the browser mock: every document reports `none`.
    'lsp.open': () => ({ state: 'none' as const }),
    'lsp.change': () => ({ ok: true as const }),
    'lsp.close': () => ({ ok: true as const }),
    'lsp.status': () => ({ state: 'none' as const }),
    'lsp.restart': () => ({ state: 'none' as const }),
    'lsp.install': () => {
      throw new Error('[not_found] No language servers in the browser mock.');
    },
    'lsp.hover': () => null,
    'lsp.completion': () => null,
    'lsp.resolveCompletion': () => null,
    'lsp.signatureHelp': () => null,
    'lsp.definition': () => [],
    'lsp.typeDefinition': () => [],
    'lsp.implementation': () => [],
    'lsp.references': () => [],
    'lsp.highlights': () => [],
    'lsp.symbols': () => [],
    'lsp.format': () => [],

    'files.tree': ({ root, dir }) => listDir(root, dir ?? ''),
    'files.read': ({ root, path }) => {
      const content = files.get(root)?.get(path);
      if (content === undefined) throw new Error(`[not_found] ${path}`);
      if (content.startsWith(MOCK_BINARY)) return { content: '', binary: true };
      return { content, binary: false };
    },
    'files.readImage': ({ root, path }) => {
      const content = files.get(root)?.get(path);
      if (content === undefined) throw new Error(`[not_found] ${path}`);
      if (!content.startsWith(MOCK_BINARY)) throw new Error(`[invalid_input] Not an image oIDE can show: ${path}`);
      const base64 = content.slice(MOCK_BINARY.length);
      return { base64, size: Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0) };
    },
    'files.writeImage': ({ root, path, base64, overwrite = false }) => {
      const tree = need(files.get(root), `[forbidden_path] ${root}`);
      if (tree.has(path) && !overwrite) throw new Error(`[conflict] A file or folder named ${path.split('/').pop()} already exists here`);
      tree.set(path, `${MOCK_BINARY}${base64}`);
      return { path };
    },
    'files.write': ({ root, path, content }) => {
      const tree = need(files.get(root), `[forbidden_path] ${root}`);
      tree.set(path, content);
      return { ok: true as const };
    },
    'files.create': ({ root, path, kind }) => {
      mockCreate(root, path, kind);
      return { ok: true as const };
    },
    'files.rename': ({ root, from, to }) => {
      mockRename(root, from, to);
      return { ok: true as const };
    },
    'files.copy': ({ fromRoot, from, toRoot, toDir = '', move = false }) => ({ path: mockCopy(fromRoot, from, toRoot, toDir, move) }),
    'files.delete': ({ root, path }) => {
      mockDelete(root, path);
      return { ok: true as const };
    },
    'files.history': ({ root, path }) => fileHistory(path, root),
    'files.changes': ({ root }) => ({ against: root.startsWith(WT_ROOT) ? ('branch' as const) : ('head' as const), changes: mockChanges(root), truncated: false }),
    'files.original': ({ root, path, oldPath }) => ({ ...mockOriginal(root, oldPath ?? path), against: root.startsWith(WT_ROOT) ? ('branch' as const) : ('head' as const) }),
    'files.discardChanges': ({ root, paths }) => {
      const reverted = mockDiscard(root, paths);
      const p = Object.values(state.worktrees).flat().find((w) => w.path === root)?.projectId ?? Object.entries(PROJECT_PATHS).find(([, v]) => v === root)?.[0];
      if (p) changed(p);
      return { reverted, against: root.startsWith(WT_ROOT) ? ('branch' as const) : ('head' as const) };
    },
    'files.findByName': ({ roots, query, limit = 50, recent = [] }) => {
      const rank = new Map(recent.map((r, i) => [`${r.root}
${r.path}`, i]));
      const out: FileNameMatch[] = [];
      let total = 0;
      for (const root of roots) {
        const tree = need(files.get(root), `[forbidden_path] ${root}`);
        total += tree.size;
        for (const path of tree.keys()) {
          const s = scorePath(query, path);
          if (!s || !query.trim()) continue;
          const r = rank.get(`${root}
${path}`);
          out.push({ root, path, score: r !== undefined ? 1_000_000 - r * 1000 + s.score / 100 : s.score, positions: s.positions, recent: r !== undefined });
        }
      }
      return { results: out.sort((a, b) => b.score - a.score).slice(0, limit), total, stale: false };
    },
    'files.searchContent': ({ searchId, roots, query, isRegex = false, matchCase = false, wholeWord = false, include = '', exclude = '', maxResults = 2000 }) => {
      const re = buildSearchRegExp({ query, isRegex, matchCase, wholeWord });
      const keep = pathFilter(include, exclude);
      const found: ContentFileResult[] = [];
      let count = 0;
      for (const root of roots) {
        const tree = need(files.get(root), `[forbidden_path] ${root}`);
        for (const [path, content] of [...tree].sort((a, b) => a[0].localeCompare(b[0]))) {
          if (!keep(path) || count >= maxResults) continue;
          const matches = findMatches(content, re, maxResults - count);
          if (!matches.length) continue;
          count += matches.length;
          found.push({ root, path, hash: mockHash(content), mtimeMs: now, matches });
        }
      }
      // Two batches, like main's streaming.
      const half = Math.ceil(found.length / 2);
      setTimeout(() => emit('files.searchResults', { searchId, files: found.slice(0, half), done: false, truncated: false }), 0);
      setTimeout(() => emit('files.searchResults', { searchId, files: found.slice(half), done: true, truncated: count >= maxResults, stats: { files: found.length, matches: count, ms: 3, engine: 'git-grep' } }), 5);
      return { ok: true as const };
    },
    'files.cancelSearch': () => ({ ok: true as const }),
    'files.replace': ({ files: list, query, isRegex = false, matchCase = false, wholeWord = false, replacement }) => {
      const o = { query, isRegex, matchCase, wholeWord };
      return {
        results: list.map((f) => {
          const tree = need(files.get(f.root), `[forbidden_path] ${f.root}`);
          const content = tree.get(f.path);
          if (content === undefined) return { root: f.root, path: f.path, status: 'stale' as const, replaced: 0, message: 'The file is gone.' };
          if (mockHash(content) !== f.hash) return { root: f.root, path: f.path, status: 'stale' as const, replaced: 0, message: 'The file changed since the search. Search again.' };
          const r = applyReplacements(content, o, replacement, f.matches);
          if (r.missing) return { root: f.root, path: f.path, status: 'stale' as const, replaced: 0, message: 'A match moved.' };
          tree.set(f.path, r.content);
          return { root: f.root, path: f.path, status: 'replaced' as const, replaced: r.replaced };
        }),
      };
    },
    'files.editingAgents': ({ path }) => {
      const root = rootOf(path);
      const rel = root ? path.slice(root.length + 1) : path;
      return Object.values(state.worktrees)
        .flat()
        .filter((w) => w.agentId && w.changedFiles.includes(rel) && agents.get(w.agentId)?.status !== 'done')
        .map((w) => w.agentId!);
    },
    'files.mentionedIn': ({ path }) => mentions[path] ?? (path.endsWith('StatusBar.tsx') ? artifacts.filter((a) => a.id === 'art-main-v2') : []),
    'agents.remove': ({ agentId }) => {
      agents.delete(agentId);
      for (const [projectId, list] of Object.entries(state.worktrees)) {
        const next = list.filter((w) => w.agentId !== agentId);
        if (next.length !== list.length) {
          state.worktrees[projectId] = next;
          state.overlaps[projectId] = (state.overlaps[projectId] ?? []).filter((o) => !o.agentIds.includes(agentId));
          changed(projectId);
        }
      }
      emit('agents.removed', { agentId });
      return { ok: true as const };
    },
    'shell.revealPath': ({ path }) => {
      emit('notify', { level: 'info', message: `Would open ${path} in the file manager.` });
      return { ok: true as const };
    },
  };
}
