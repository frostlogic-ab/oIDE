/**
 * Dev mock for the Wall and Spawn (docs/wiki/raw/design/Main.dc.html, Spawn.dc.html).
 *
 * The default fixtures (./fixtures.ts) are the six agents drawn on the canvas. Add `?wall=<mode>`
 * to the dev:web URL to see other states:
 *   ?wall=states       + queued, rate-limited, error, paused, waiting on a job, Bypass-mode, Gate failed + Needs a person and checks-to-accept tiles
 *   ?wall=line         the Line view with about 30 agents in every state (the design's sample work)
 *   ?wall=line-held    the same, with agents held for a line alarm and for a changed checks list (both banners)
 *   ?wall=empty        projects but no agents
 *   ?wall=no-projects  nothing open yet
 * The Agents screen opens on the Line, and with `states` on Tiles; `&view=tiles` or `&view=line` says which.
 * `agents.spawn` creates queued agents that start (up to Settings › Agents › Max running) and
 * stream a few activity lines; `projects.open` answers null (no folder picker in a browser).
 * Every value goes through the protocol schemas.
 */
import { AgentEvent, AgentSpec, AgentSummary, holdsRunningSlot, type AgentEventDraft, type CommandInput, type CommandName, type CommandOutput, type EventName, type EventPayload, type LineRun, type Project, type Settings } from '@oide/protocol';

const MIN = 60_000;
const now = Date.now();
const ago = (m: number) => now - m * MIN;
const tokens = (input: number) => ({ input, output: Math.round(input / 6), cacheRead: 0, cacheCreation: 0 });

export type WallMockMode = 'design' | 'states' | 'line' | 'line-held' | 'empty' | 'no-projects';

export function wallMockMode(search = typeof location !== 'undefined' ? location.search : ''): WallMockMode {
  const v = new URLSearchParams(search).get('wall');
  return v === 'states' || v === 'line' || v === 'line-held' || v === 'empty' || v === 'no-projects' ? v : 'design';
}

/** The view the dev URL opens on: `&view=line` or `&view=tiles`, else Tiles for the tile states and the Line for the rest. */
export function mockAgentsView(search = typeof location !== 'undefined' ? location.search : ''): Settings['ui']['agentsView'] {
  const view = new URLSearchParams(search).get('view');
  if (view === 'line' || view === 'tiles') return view;
  return wallMockMode(search) === 'states' ? 'tiles' : 'line';
}

/** Extra tiles for `?wall=states`: every state the Wall can draw beyond the canvas six. */
export const stateAgents: AgentSummary[] = [
  {
    id: 'a-queued',
    projectId: 'oide',
    title: 'Add keyboard shortcuts to Settings',
    status: 'queued',
    mode: 'auto',
    model: 'opus',
    branch: 'oide/settings-keys',
    activity: [],
    contextUsed: 0,
    createdAt: ago(1),
  },
  {
    id: 'a-ratelimit',
    projectId: 'billing-api',
    title: 'Migrate invoices to the new tax API',
    status: 'rate-limited',
    mode: 'auto',
    model: 'opus',
    branch: 'billing-api/tax-api',
    activity: ['Read src/tax/*.ts (5)', 'Edit src/tax/client.ts +44 −19'],
    contextUsed: 96_000,
    diff: { files: 3, additions: 61, deletions: 22 },
    rateLimitResetAt: now + 61 * MIN,
    subagents: [{ id: 'sa-tax', agentId: 'a-ratelimit', name: 'Tax fixtures', task: 'Record API fixtures.', tier: 'simple', model: 'haiku', effort: 'low', status: 'stopped', startedAt: ago(9), endedAt: ago(4) }],
    createdAt: ago(33),
  },
  {
    id: 'a-error',
    projectId: 'docs-site',
    title: 'Add a search page',
    status: 'error',
    mode: 'acceptEdits',
    model: 'sonnet',
    branch: 'docs-site/search',
    activity: ['Bash pnpm add @docsearch/react', '⎿ exit 1'],
    contextUsed: 31_000,
    exitCode: 1,
    error: 'API Error: 401 · Please run /login',
    createdAt: ago(12),
  },
  {
    id: 'a-bypass',
    projectId: 'oide',
    title: 'Regenerate the protocol JSON schemas',
    status: 'running',
    mode: 'bypassPermissions',
    model: 'haiku',
    branch: 'oide/gen-schemas',
    activity: ['Bash pnpm --filter @oide/store gen:schemas', '⎿ wrote 14 files', 'Writing schema/index.json…'],
    contextUsed: 22_000,
    diff: { files: 14, additions: 380, deletions: 371 },
    createdAt: ago(3),
    runningSince: ago(3),
  },
  {
    // Budget per card (ADR 0039): an Autopilot card paused after the turn that took it over its tokens.
    id: 'a-over-budget',
    projectId: 'oide',
    title: 'Retry flaky e2e tests on CI',
    status: 'paused',
    mode: 'auto',
    model: 'sonnet',
    branch: 'oide/flaky-e2e',
    activity: ['Bash pnpm e2e --repeat-each 5', '⎿ 2 failed'],
    contextUsed: 120_000,
    diff: { files: 4, additions: 52, deletions: 18 },
    autopilot: { boardId: 'board-1', cardId: 'c-flaky', cardTitle: 'Retry flaky e2e tests on CI' },
    budget: { tokens: 2_140_000, workingMs: 2.4 * 60 * MIN, maxTokens: 2_000_000, maxMs: 3 * 60 * MIN, budgets: 1, over: { kind: 'tokens', at: ago(4) } },
    createdAt: ago(170),
  },
  {
    id: 'a-paused',
    projectId: 'billing-api',
    title: 'Speed up the CI pipeline',
    status: 'paused',
    mode: 'plan',
    model: 'sonnet',
    branch: 'billing-api/ci-speed',
    activity: ['Read .github/workflows/ci.yml', 'Thinking about caching pnpm store'],
    contextUsed: 40_000,
    createdAt: ago(50),
  },
  {
    // Its turn ended while two commands it started run on.
    id: 'a-job',
    projectId: 'oide',
    title: 'Set up the emulator in CI',
    status: 'waiting-on-job',
    mode: 'auto',
    model: 'opus',
    branch: 'oide/ci-emulator',
    activity: ['Bash docker buildx build --push', '⎿ in the background'],
    lastMessage: 'The workflow is ready. I started publishing the emulator image and will check the run once it is up.',
    jobWaitSince: now - 3.5 * MIN,
    backgroundCommands: [
      { id: 'bg-publish', agentId: 'a-job', toolUseId: 'tu-publish', command: 'docker buildx build --push -t ghcr.io/you/emulator:latest .', description: 'Publish the emulator image', status: 'running', startedAt: now - 4 * MIN - 10_000, outputTail: '#12 exporting to image\n#12 pushing layers' },
      { id: 'bg-ci-watch', agentId: 'a-job', toolUseId: 'tu-ci-watch', command: 'gh run watch', status: 'running', startedAt: ago(2) },
      { id: 'bg-lint', agentId: 'a-job', toolUseId: 'tu-lint', command: 'actionlint', status: 'done', startedAt: ago(6), endedAt: ago(5), exitCode: 0 },
    ],
    contextUsed: 52_000,
    diff: { files: 2, additions: 74, deletions: 3 },
    createdAt: ago(21),
  },
  {
    // Gate failed on work that touches a path that always needs a person (ADR 0035): both show.
    id: 'a-gate-person',
    projectId: 'oide',
    title: 'Rerun only the failing test files',
    status: 'ready-for-review',
    mode: 'auto',
    model: 'opus',
    branch: 'oide/rerun-failing',
    baseRef: 'main',
    worktreePath: '/mock/worktrees/a-gate-person',
    activity: ['Submitted for review'],
    contextUsed: 88_000,
    diff: { files: 4, additions: 96, deletions: 12 },
    review: { agentId: 'a-gate-person', summary: 'Checks rerun only the failing test files.', checks: [], submittedAt: ago(2) },
    verification: { state: 'failed', round: 0, maxRounds: 3, checks: 'failed', reviewer: 'off', reason: 'The checks were cancelled in Review before they finished.', producedBy: { oide: '0.42.1', checksList: { hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', source: 'checkout', accepted: true } }, startedAt: ago(2), finishedAt: ago(1) },
    needsPerson: { count: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }], submittedAt: ago(2) },
    createdAt: ago(25),
  },
  // Its check run waits: docs-site's checks list changed and is not accepted (verification.md › A changed checks list).
  {
    id: 'a-checks-accept',
    projectId: 'docs-site',
    title: 'Fix broken links in the guide',
    status: 'ready-for-review',
    mode: 'auto',
    model: 'opus',
    branch: 'docs-site/broken-links',
    baseRef: 'main',
    worktreePath: '/mock/worktrees/a-checks-accept',
    activity: ['Submitted for review'],
    contextUsed: 41_000,
    diff: { files: 3, additions: 12, deletions: 12 },
    review: { agentId: 'a-checks-accept', summary: 'Every link in the guide resolves again.', checks: [], submittedAt: ago(4) },
    checksRun: { state: 'queued', trigger: 'submit', startedAt: ago(4), waiting: 'accept', checks: [{ id: 'build', name: 'Build', status: 'pending' }] },
    verification: { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'pending', startedAt: ago(4) },
    createdAt: ago(40),
  },
].map((a) => AgentSummary.parse({ ...a, contextWindow: 200_000, usage: tokens(a.contextUsed), updatedAt: now }));

type LineSample = Partial<AgentSummary> & Pick<AgentSummary, 'title' | 'status'>;

/** A submit whose verification gate is at `state`. */
const submitted = (title: string, submittedAgo: number, state: NonNullable<AgentSummary['verification']>['state'], gate: Partial<NonNullable<AgentSummary['verification']>> = {}): LineSample => ({
  title,
  status: 'ready-for-review',
  activity: ['Submitted for review'],
  review: { agentId: '', summary: title, checks: [], evidence: [], submittedAt: ago(submittedAgo) },
  verification: { state, round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', startedAt: ago(submittedAgo), ...(state === 'checking' || state === 'reviewing' || state === 'fixing' ? {} : { finishedAt: ago(Math.max(1, submittedAgo - 5)) }), ...gate },
});
const asks = (title: string, askedAgo: number, command: string): LineSample => ({
  title,
  status: 'needs-permission',
  pendingPermission: { requestId: `perm-${title}`, agentId: '', toolName: 'Bash', input: { command }, summary: `Run ${command}`, createdAt: ago(askedAgo) },
});
/** Its call waits for the person's answer about an entry of the Vault. */
const wantsVault = (title: string, askedAgo: number): LineSample => ({ title, status: 'needs-permission', vaultWait: { since: ago(askedAgo), locked: false, requestId: `vault-${title}` } });
const runs = (title: string, now: string, subagents: string[] = []): LineSample => ({
  title,
  status: 'running',
  runningSince: ago(6),
  activity: [now],
  subagents: subagents.map((name, i) => ({ id: `${title}-${i}`, agentId: '', name, task: name, tier: 'standard', model: 'sonnet', status: 'running', startedAt: ago(3) })),
});

/** `?wall=line`: the design's sample work, in every state an agent on the line can have (landed work is archived). */
const LINE_SAMPLES: LineSample[] = [
  { title: 'Tag and publish', status: 'queued' },
  { title: 'Checkout end-to-end tests', status: 'queued' },
  { title: 'Dual-write switch', status: 'queued' },
  { title: 'Proofread every page', status: 'queued' },
  asks('Address autocomplete', 2, 'pnpm install'),
  asks('Partition the events table', 13, 'pnpm db:migrate --env test'),
  wantsVault('Publish the emulator image', 5),
  // The project of the other one, so the two share a card.
  { ...asks('Order summary panel', 7, 'pnpm install'), projectId: 'billing-api' },
  { title: 'Coupon field', status: 'has-question', activity: ['Read CouponField.tsx'], lastMessage: 'Show it open or folded?' },
  { title: 'Shortcut for new card', status: 'turn-ended', activity: ['Edit keymap.ts +12 −3'], lastMessage: 'The shortcut works now.' },
  { title: 'Idempotency keys', status: 'error', activity: ['Bash pnpm test'], error: 'The process exited', exitCode: 1 },
  { title: 'Speed up the CI pipeline', status: 'paused', activity: ['Read ci.yml'] },
  { title: 'Replay from the dashboard', status: 'stopped', activity: ['Edit replay.ts +40 −2'], interrupted: { at: ago(9), reason: 'restart' } },
  { ...submitted('Pause landing on red main', 20, 'fixing', { checks: 'failed', fixing: 'checks', round: 1 }), status: 'running', runningSince: ago(4), activity: ['Fixing 1 failed check'] },
  submitted('Update the pool settings', 40, 'failed', { checks: 'failed', round: 3, reason: 'The checks still fail after 3 rounds: Tests.' }),
  { title: 'Rewrite the slow report', status: 'rate-limited', activity: ['Comparing query plans'], rateLimitResetAt: now + 61 * MIN },
  { title: 'Set up the emulator in CI', status: 'waiting-on-job', activity: ['Bash docker buildx build --push'], jobWaitSince: ago(4) },
  { title: 'Load Monaco later', status: 'starting' },
  runs('Retry a stalled upload', 'Editing release-upload.mjs', ['Upload tests', 'Read the API docs']),
  runs('Sign the macOS build', 'Reading notarize.ts', ['Find the signing steps', 'Notary log']),
  runs('Show Codex weekly usage', 'Editing CodexUsage.tsx'),
  runs('Apple Pay button', 'Editing WalletButton.tsx'),
  runs('Replace the UUID helper', 'Editing ids.ts'),
  runs('Backup and restore script', 'Editing restore.sh'),
  runs('Announce card moves to screen readers', 'Testing with NVDA'),
  submitted('Keep drafts on restart', 8, 'checking', { checks: 'running', reviewer: 'pending' }),
  submitted('Quieter update prompt', 6, 'reviewing', { reviewer: 'running' }),
  submitted('Drop unused extensions', 14, 'base-failing', { checks: 'failed' }),
  submitted('Focus ring on lanes', 11, 'checks-missing', { checks: 'skipped', missing: 'not-run', reason: "The project's checks did not run, so this work is not Verified. Merge main into the branch and oIDE runs them again." }),
  // One project, so the two share a card.
  { ...submitted('Local-only status fix', 24, 'verified'), projectId: 'oide' },
  { ...submitted('Flaky Spanner test', 31, 'verified'), projectId: 'oide' },
  submitted('Protect the release folder', 18, 'needs-person'),
  { title: 'Fix 38 broken links', status: 'ready-for-review', activity: ['Submitted for review'], review: { agentId: '', summary: 'Fixed the links.', checks: [], evidence: [], submittedAt: ago(16) } },
  { ...submitted('Round prices in the cart', 12, 'verified'), pr: { number: 61, url: 'https://github.com/example/shop/pull/61', state: 'open', checks: { state: 'failure', total: 4, completed: 4, failed: 1 } } },
  { ...submitted('Rename the sync service', 10, 'verified'), baseConflict: { target: 'main', targetSha: 'c0ffee1', files: ['src/sync.ts'], binary: [], submodules: [], at: ago(4) } },
  { ...submitted('Cache the search index', 9, 'verified'), pr: { number: 62, url: 'https://github.com/example/shop/pull/62', state: 'open' }, prFix: { kind: 'ci', pr: 62, headSha: 'c0ffee2', sentAt: ago(3), attempt: 1, submitted: true } },
];

const SHARED_FAILURE = { id: 'line-1', agents: 2, files: ['src/checkout/total.test.ts'] };
/** `?wall=line-held` adds these: two agents held for one line alarm, one for a checks list nobody accepted. */
const HELD_SAMPLES: LineSample[] = [
  submitted('Card field validation', 12, 'failed', { checks: 'failed', line: SHARED_FAILURE }),
  submitted('Error states', 10, 'failed', { checks: 'failed', line: SHARED_FAILURE }),
  submitted('Search for the docs site', 5, 'checks-missing', { checks: 'skipped', missing: 'not-accepted' }),
];

export function lineAgents(held = false): AgentSummary[] {
  const projects = LINE_PROJECTS;
  return [...LINE_SAMPLES, ...(held ? HELD_SAMPLES : [])].map((sample, i) => {
    const id = `line-${i}`;
    const projectId = sample.projectId ?? projects[i % projects.length]!;
    return AgentSummary.parse({
      id,
      projectId,
      mode: 'auto',
      model: 'claude-opus-5-6',
      branch: `${projectId}/${slug(sample.title)}`,
      worktreePath: `/mock/worktrees/${id}`,
      contextUsed: 20_000 + i * 3_000,
      contextWindow: 200_000,
      createdAt: ago(200 - i * 4),
      updatedAt: now,
      ...sample,
      ...(sample.pendingPermission && { pendingPermission: { ...sample.pendingPermission, agentId: id } }),
      ...(sample.review && { review: { ...sample.review, agentId: id } }),
      ...(sample.subagents && { subagents: sample.subagents.map((x) => ({ ...x, agentId: id })) }),
    });
  });
}

/** What landed today on `?wall=line`, newest first (the design's sample work). */
const LANDED_SAMPLES = ['Fix the tray icon on Linux', 'Shorter tile titles', 'Retry on a lost sign-in', 'Faster diff for big files', 'Swedish date formats', 'Coupon price rounding', 'Refund webhook', 'Drop the old index', 'Search by branch name', 'Sort by last activity', 'Better empty Wall', 'Links in tool output'];
const LINE_PROJECTS = ['oide', 'billing-api', 'docs-site'];

export function lineLanded(at = Date.now()): AgentSummary[] {
  return LANDED_SAMPLES.map((title, i) => {
    const landedAt = at - (4 + i * 15) * MIN;
    const projectId = LINE_PROJECTS[i % LINE_PROJECTS.length]!;
    return AgentSummary.parse({
      id: `landed-${i}`,
      projectId,
      title,
      status: 'ready-for-review',
      mode: 'auto',
      model: 'claude-opus-5-6',
      branch: `${projectId}/${slug(title)}`,
      createdAt: landedAt - 61 * MIN,
      updatedAt: landedAt,
      archived: { at: landedAt, reason: 'merged', worktreeRemoved: true },
    });
  });
}

/** `autopilot.runs` on `?wall=line`: the runs of what landed (48m of work, 7m of checks, 6m to merge) and of what waits to merge. */
export function lineRuns(projectId?: string, at = Date.now()): LineRun[] {
  const base = (a: AgentSummary) => ({ agentId: a.id, projectId: a.projectId, title: a.title, provider: 'claude' as const, startedBy: 'hand' as const, gate: 'verified' as const, rounds: 0, sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 }, msByNode: {} });
  const step = (node: LineRun['steps'][number]['node'], from: number, minutes?: number) => ({ node, kind: 'flow' as const, at: from, ...(minutes ? { ms: minutes * MIN } : {}) });
  const landed = lineLanded(at).map((a): LineRun => {
    const end = a.archived!.at;
    return {
      ...base(a),
      outcome: 'merged',
      endedAt: end,
      steps: [step('build', end - 61 * MIN, 48), step('checks', end - 13 * MIN, 4), step('review', end - 9 * MIN, 3), step('verified', end - 6 * MIN), step('landing', end - 6 * MIN, 6), step('shipped', end)],
    };
  });
  const waiting = lineAgents().flatMap((a): LineRun[] => {
    const since = a.verification?.finishedAt;
    if (!since || (a.verification!.state !== 'verified' && a.verification!.state !== 'needs-person')) return [];
    const verified = a.verification!.state === 'verified';
    return [{ ...base(a), outcome: 'open', gate: verified ? 'verified' : 'needs_person', steps: [step('checks', since - 5 * MIN, 5), { ...step(verified ? 'landing' : 'needs_you', since), ms: at - since }] }];
  });
  return [...waiting, ...landed].filter((r) => !projectId || r.projectId === projectId);
}

export function seedAgents(base: AgentSummary[], mode: WallMockMode): AgentSummary[] {
  if (mode === 'empty' || mode === 'no-projects') return [];
  if (mode === 'line' || mode === 'line-held') return lineAgents(mode === 'line-held');
  return mode === 'states' ? [...base, ...stateAgents] : base;
}

/** Wall › Archived in dev:web: three finished agents built from the canvas agents' projects. */
export function seedArchived(base: AgentSummary[], now = Date.now()): AgentSummary[] {
  const p0 = base[0]?.projectId ?? 'oide';
  const p1 = base.find((a) => a.projectId !== p0)?.projectId ?? p0;
  const mk = (id: string, projectId: string, title: string, ago: number, archived: NonNullable<AgentSummary['archived']>, extra: Partial<AgentSummary> = {}) =>
    AgentSummary.parse({ id, projectId, title, status: 'ready-for-review', mode: 'acceptEdits', model: 'claude-sonnet-5-5', branch: `oide/${id.slice(4)}`, worktreePath: `/mock/worktrees/${id}`, createdAt: now - ago - 3_600_000, updatedAt: now - ago, archived: { ...archived, at: now - ago }, ...extra });
  return [
    mk('arc-status-bar', p0, 'Status bar usage meters', 2 * 3_600_000, { at: 0, reason: 'merged', mergeCommit: '4f9c2a1e7b3d', worktreeRemoved: true }, { diff: { files: 4, additions: 182, deletions: 37 }, costUsd: 1.84, pr: { number: 42, url: 'https://github.com/you/oide/pull/42', state: 'merged' } }),
    mk('arc-retry-spike', p1, 'Spike: retry webhook deliveries', 26 * 3_600_000, { at: 0, reason: 'discarded', worktreeRemoved: true }, { diff: { files: 2, additions: 64, deletions: 5 }, costUsd: 0.31, status: 'has-question' }),
    mk('arc-docs-pass', p0, 'Docs pass on the extension API', 5 * 24 * 3_600_000, { at: 0, reason: 'archived-by-user', worktreeRemoved: false }, { costUsd: 0.07, status: 'stopped' }),
  ];
}

/**
 * Earlier conversations of the Webhook retry design doc's Agent panel (its History; never on the Wall or in
 * its Archived view). The doc's versions in library.ts name them as authors.
 */
export function seedArtifactConversations(now = Date.now()): AgentSummary[] {
  const H = 3_600_000;
  const mk = (id: string, title: string, startedAgo: number, endedAgo: number, model: string) =>
    AgentSummary.parse({
      id,
      projectId: 'billing-api',
      title,
      status: 'ready-for-review',
      mode: 'acceptEdits',
      model,
      workIn: 'artifact-folder',
      artifactId: 'art-webhook',
      sessionId: `sess-${id}`,
      createdAt: now - startedAgo,
      updatedAt: now - endedAgo,
      archived: { at: now - endedAgo, reason: 'archived-by-user', worktreeRemoved: false },
    });
  return [
    mk('arc-wh-limits', 'Add retry limits and a backoff table', 4.5 * H, 4 * H, 'claude-opus-5-5'),
    mk('arc-wh-question', 'Which status codes should we retry?', 3.5 * H, 3.4 * H, 'claude-sonnet-5-5'),
    mk('arc-wh-summary', 'Add a summary at the top', 2.5 * H, 2.2 * H, 'claude-opus-5-5'),
  ];
}

/**
 * `?conversations=demo` (dev screenshots of the Agent panel's switcher): the sample board has two live
 * conversations: a planning agent that waits for a permission and a newer idle chat, selected, so the plan's
 * tab carries the needs-you mark (ADR 0017, several at once).
 */
export function seedLiveArtifactConversations(search: string, now = Date.now()): AgentSummary[] {
  if (new URLSearchParams(search).get('conversations') !== 'demo') return [];
  const base = { projectId: 'oide', mode: 'auto', model: 'claude-opus-5-5', workIn: 'artifact-folder', artifactId: 'art-backlog', contextUsed: 24_000, contextWindow: 200_000 } as const;
  return [
    AgentSummary.parse({ ...base, id: 'conv-chat', title: 'Sort Proposed by priority', status: 'ready-for-review', sessionId: 'sess-conv-chat', createdAt: now - 3 * 60_000, updatedAt: now - 2 * 60_000 }),
    AgentSummary.parse({
      ...base,
      id: 'conv-plan',
      title: 'Plan: Add single sign-on with the company identity provider',
      status: 'needs-permission',
      boardPlan: true,
      createdAt: now - 40 * 60_000,
      updatedAt: now - 60_000,
      pendingPermission: { requestId: 'perm-conv-plan', agentId: 'conv-plan', toolName: 'Read', input: { file_path: 'src/auth/session.ts' }, summary: 'Read src/auth/session.ts', createdAt: now - 60_000 },
    }),
  ];
}

/** Take 2's scenes in `?video=demo`, as the agent writes `video/scenes.json`. */
const DEMO_SCENES = [
  { id: 'hook', title: 'Every agent, one window', startSec: 0, endSec: 4, onScreen: 'Headline "Every agent, one window" over the Wall', narration: 'Run every coding agent you have in one window.', screen: 'assets/screens/wall.png' },
  { id: 'search', title: 'Find anything', startSec: 4, endSec: 10, onScreen: 'The docs search, typing "worktree"', narration: 'Find any page in a keystroke.', screen: 'docs/search.html' },
  { id: 'sign-in', title: 'Sign in in one tap', startSec: 10, endSec: 15, onScreen: 'The sign-in page with one button: Sign in with Claude Code CLI', narration: 'Sign in with the CLI you already use.', screen: 'sign-in.html' },
  { id: 'dark-mode', title: 'Dark by default', startSec: 15, endSec: 23, onScreen: 'The docs page switching to the dark theme', narration: 'Easy on the eyes, all day.', screen: 'docs/index.html' },
  { id: 'closing', title: 'oIDE', startSec: 23, endSec: 30, onScreen: 'Logo and "oide.dev"', narration: 'oIDE. Get it at oide dot dev.', screen: 'assets/screens/logo.png' },
];

/**
 * `?video=demo` (dev screenshots of video export sessions on the Wall, ADR 0052): one session of the oIDE site design
 * with two takes, waiting for the user's reply, and one whose last attempt failed.
 */
export function seedVideoSessions(search: string, now = Date.now()): AgentSummary[] {
  if (new URLSearchParams(search).get('video') !== 'demo') return [];
  const base = { projectId: 'docs-site', mode: 'auto', model: 'claude-opus-5-5', workIn: 'artifact-folder', artifactId: 'art-site', purpose: 'video-export', contextUsed: 64_000, contextWindow: 200_000 } as const;
  const options = { goal: 'Give a rundown of the site', durationSec: 30, voice: { id: 'af_heart', speed: 1 }, aspect: '16:9' } as const;
  return [
    AgentSummary.parse({
      ...base,
      id: 'video-docs',
      title: 'Video of oIDE site',
      status: 'ready-for-review',
      sessionId: 'sess-video-docs',
      lastMessage: 'Take 2 is saved: a tighter intro and the search scene moved up.',
      createdAt: now - 50 * 60_000,
      updatedAt: now - 2 * 60_000,
      videoExport: {
        artifactId: 'art-site',
        artifactTitle: 'oIDE site',
        options,
        picked: '/Users/you/Videos',
        folder: '/Users/you/Videos/oIDE site video',
        takes: [
          { n: 1, path: '/Users/you/Videos/oIDE site video/take-1', at: now - 30 * 60_000, note: 'First cut: hook, search, dark mode, closing' },
          // Take 2 recorded its scenes (video/scenes.json), so Focus shows the scene strip and the Scenes view; take 1 did not.
          { n: 2, path: '/Users/you/Videos/oIDE site video/take-2', at: now - 2 * 60_000, note: 'Tighter intro, search scene first', scenes: DEMO_SCENES },
        ],
      },
    }),
    AgentSummary.parse({
      ...base,
      id: 'video-docs-portrait',
      title: 'Video of oIDE site for stories',
      status: 'has-question',
      sessionId: 'sess-video-docs-portrait',
      lastMessage: 'The voice helper failed. Install it, or ask for a video without a voice-over.',
      createdAt: now - 20 * 60_000,
      updatedAt: now - 60_000,
      videoExport: {
        artifactId: 'art-site',
        artifactTitle: 'oIDE site',
        options: { ...options, aspect: '9:16', durationSec: 15, voice: { id: 'bm_george', speed: 1.1 } },
        picked: '/Users/you/Videos',
        takes: [],
        lastFailure: { reason: 'The voice helper failed: npm could not install kokoro-js (no network).', at: now - 60_000 },
      },
    }),
  ];
}

/**
 * The transcript of `?video=demo`'s first session: the agent reads the design's screenshots and its own
 * `npx remotion still` frame, each shown as an image under the Read line (`agents.readImage` in the mock
 * draws a labelled placeholder). As the parser leaves it: no `[Image: original …]` note from the CLI.
 */
export function seedVideoEvents(search: string, now = Date.now()): Record<string, AgentEvent[]> {
  if (new URLSearchParams(search).get('video') !== 'demo') return {};
  const drafts: AgentEventDraft[] = [
    { type: 'user-text', text: 'Make a 30 second video of the oIDE site: give a rundown of the site.' },
    { type: 'assistant-text', text: 'I will look at the screens of the design first.' },
    { type: 'tool-use', toolUseId: 'vid-r1', name: 'Read', input: { file_path: 'assets/screens/home.png' } },
    { type: 'tool-use', toolUseId: 'vid-r2', name: 'Read', input: { file_path: 'assets/screens/search.png' } },
    { type: 'tool-result', toolUseId: 'vid-r1', isError: false, content: '[image]' },
    { type: 'tool-result', toolUseId: 'vid-r2', isError: false, content: '[image]' },
    { type: 'tool-use', toolUseId: 'vid-b1', name: 'Bash', input: { command: 'npx remotion still src/index.ts Hook out/hook.png --frame=45' } },
    { type: 'tool-result', toolUseId: 'vid-b1', isError: false, content: 'Rendered out/hook.png' },
    { type: 'tool-use', toolUseId: 'vid-r3', name: 'Read', input: { file_path: 'out/hook.png' } },
    { type: 'tool-result', toolUseId: 'vid-r3', isError: false, content: '[image]' },
    { type: 'assistant-text', text: 'The hook frame reads well. Rendering take 2 now.' },
    // Take 2's delivery: the player under the call (TakePlayer, with Comment here).
    { type: 'tool-use', toolUseId: 'vid-f2', name: 'mcp__oide__video_export_finish', input: { id: 'art-site', ok: true, note: 'Tighter intro, search scene first' } },
    { type: 'tool-result', toolUseId: 'vid-f2', isError: false, content: JSON.stringify({ ok: true, take: 2, path: '/Users/you/Videos/oIDE site video/take-2', next: 'Take 2 is saved.' }) },
  ];
  const t0 = now - 40 * 60_000;
  return { 'video-docs': drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'video-docs', seq: i, ts: t0 + i * 20_000 })) };
}

export function seedProjects(base: Project[], mode: WallMockMode): Project[] {
  return mode === 'no-projects' ? [] : base;
}

type Handlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };

export interface WallMockDeps {
  agents: Map<string, AgentSummary>;
  emit: <K extends EventName>(event: K, payload: EventPayload<K>) => void;
  getSettings: () => Settings;
}

const SCRIPT = ['Read 6 files', 'Search "StatusBar"', 'Edit src/shell/StatusBar.tsx +24 −3', 'Bash npm run typecheck', '⎿ 0 errors', 'Writing UsagePanel.tsx…'];

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .split('-')
      .slice(0, 3)
      .join('-') || 'agent'
  );
}

/** `agents.spawn`, `projects.open` and the New project dialog's GitHub list for the mock bridge. */
export function wallHandlers({ agents, emit, getSettings }: WallMockDeps): Handlers {
  let seq = 0;
  const set = (a: AgentSummary) => {
    agents.set(a.id, a);
    emit('agents.summary', a);
  };
  const runningCount = () => [...agents.values()].filter(holdsRunningSlot).length;

  const start = (id: string) => {
    const a = agents.get(id);
    if (!a || a.status !== 'queued') return;
    if (runningCount() >= getSettings().agents.maxRunning) return; // stays queued, like the supervisor (mock summaries carry no account: one global cap)
    set({ ...a, status: 'starting', updatedAt: Date.now() });
    let step = 0;
    const tick = setInterval(() => {
      const cur = agents.get(id);
      if (!cur || !['starting', 'running'].includes(cur.status)) return clearInterval(tick);
      const line = SCRIPT[step++];
      if (!line) return clearInterval(tick);
      set({
        ...cur,
        status: 'running',
        runningSince: cur.runningSince ?? Date.now(),
        activity: [...cur.activity, line].slice(-6),
        contextUsed: cur.contextUsed + 9_000,
        diff: step > 2 ? { files: 1, additions: 24, deletions: 3 } : cur.diff,
        updatedAt: Date.now(),
      });
    }, 1500);
  };

  return {
    'agents.spawn': (input) => {
      const spec = AgentSpec.parse(input); // already parsed by the bridge; this applies the output type
      const group = spec.attempts > 1 ? (spec.attemptGroup ?? `grp-${Date.now()}`) : undefined;
      const created: AgentSummary[] = [];
      for (let i = 0; i < spec.attempts; i++) {
        const id = `a-new-${Date.now().toString(36)}-${seq++}`;
        const base = slug(spec.title);
        const a = AgentSummary.parse({
          id,
          projectId: spec.projectId,
          title: spec.attempts > 1 ? `${spec.title} (attempt ${i + 1})` : spec.title,
          status: 'queued',
          mode: spec.mode,
          model: spec.strategy.lead.model,
          sessionId: crypto.randomUUID(),
          branch: spec.workIn === 'project-folder' ? undefined : `${spec.projectId}/${base}${spec.attempts > 1 ? `-${i + 1}` : ''}`,
          attemptGroup: group,
          createdAt: Date.now() + i,
          updatedAt: Date.now(),
        });
        set(a);
        created.push(a);
      }
      created.forEach((a, i) => setTimeout(() => start(a.id), 1200 + i * 300));
      return created;
    },
    'projects.open': () => null,
    // New project in dev:web: no git or folder picker in a browser; the GitHub list shows sample rows.
    'projects.githubRepos': () => ({
      available: true,
      repos: [
        { nameWithOwner: 'octo-org/web-app', description: 'Customer-facing web app', isPrivate: true, cloneUrl: 'https://github.com/octo-org/web-app.git', updatedAt: '2026-11-20T10:00:00Z' },
        { nameWithOwner: 'octo-org/api', description: 'Public API', isPrivate: false, cloneUrl: 'https://github.com/octo-org/api.git', updatedAt: '2026-11-18T10:00:00Z' },
      ],
    }),
    'projects.cancelClone': () => ({ ok: true as const }),
  };
}
