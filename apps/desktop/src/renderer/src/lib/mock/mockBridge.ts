/**
 * In-memory OideBridge for running the renderer in a plain browser (`pnpm dev:web`).
 * Dev-only: main.tsx imports this module dynamically behind `import.meta.env.DEV`.
 *
 * Implements the commands the shell needs; anything else rejects with `[not_implemented]`,
 * exactly like main does for commands without a handler. Add cases as you build screens.
 */
import {
  accountKeys,
  accountLabel,
  AgentEvent,
  isArtifactConversation,
  type AccountUsage,
  type CliInfo,
  Commands,
  DEFAULT_ACCOUNT,
  Events,
  type AgentSummary,
  applySetupUpdate,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type EventName,
  type EventPayload,
  nextRunAfter,
  type NotificationsPauseState,
  type OideBridge,
  ScheduleRule,
  ScheduleView,
  type Scope,
  SetupState,
  snoozeEnd,
} from '@oide/protocol';
import { formatResetTime } from '../format';
import { mockAutopilotRuns, mockLineChanges } from './autopilotRuns';
import { checksHandlers } from './checks';
import { applyGateBatchDemo } from './gateBatch';
import * as fx from './fixtures';
import { focusDiffs, focusEvents, focusHandlers, patchFocusAgent, startFocusDemo } from './focus';
import { libraryHandlers, mockTriage, seedLibrarySettings } from './library';
import { createScmHandlers } from './scm';
import { mockSubscriptionUsage, mockUsageStats } from './usage';
import { lineLanded, lineRuns, mockAgentsView, seedAgents, seedArchived, seedArtifactConversations, seedLiveArtifactConversations, seedProjects, seedVideoEvents, seedVideoSessions, wallHandlers, wallMockMode } from './wall';
import { MOCK_EARLIER_ORCHESTRATOR_ID, MOCK_ORCHESTRATOR_ID, orchestratorMockPlans, orchestratorMockState, orchestratorMockStatus, orchestratorMockThread, seedEarlierOrchestrator, seedOrchestrator, shortcutMockStatus } from './orchestrator';
import { newProjectMock } from './newProject';
import { vaultMock } from './vault';
import { voiceMockTurnsOn, voiceSetupMock } from './voiceSetup';

type Listener = (payload: unknown) => void;

export interface MockBridgeOptions {
  /** Emit a little fake activity on running agents (default true). */
  live?: boolean;
  /** Simulated latency in ms (default 40). */
  latency?: number;
}

/** The second account of `?setup=<step>&clis=all`: nobody confirmed its sign-in yet. */
const SETUP_WORK_ACCOUNT = 'acc-setupwork';

export function createMockBridge(opts: MockBridgeOptions = {}): OideBridge & { emit: <K extends EventName>(e: K, p: EventPayload<K>) => void } {
  const listeners = new Map<string, Set<Listener>>();
  // `?wall=states|line|line-held|empty|no-projects` in the dev URL switches the Wall fixtures (see ./wall.ts).
  const wallMode = wallMockMode();
  const agents = new Map<string, AgentSummary>(seedAgents(fx.agents, wallMode).map((a) => [a.id, structuredClone(patchFocusAgent(a))]));
  for (const a of seedLiveArtifactConversations(typeof location !== 'undefined' ? location.search : '')) agents.set(a.id, a);
  for (const a of seedVideoSessions(typeof location !== 'undefined' ? location.search : '')) agents.set(a.id, a);
  // `?checks=batch` / `?checks=batch-done`: submissions checked together (gateBatch.ts).
  if (typeof location !== 'undefined') applyGateBatchDemo(agents, new URLSearchParams(location.search).get('checks'));
  // `?prfix=held`: a-webhook's PR conflicts with main and it is over its budget, so PR auto-fix could not send it the conflicts (Review).
  const webhook = agents.get('a-webhook');
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('prfix') === 'held' && webhook) {
    const headSha = 'a1b2c3d'.padEnd(40, '0');
    agents.set(webhook.id, {
      ...webhook,
      autopilot: { boardId: 'art-backlog', cardId: 'c1' },
      pr: { number: 12, url: 'https://github.com/acme/billing-api/pull/12', state: 'open', mergeable: 'conflicting', headSha, baseBranch: 'main', openedBy: 'oide', autoMerge: { on: true, method: 'squash', byOide: true } },
      prFixHeld: { pr: 12, headSha, base: 'main', reason: 'budget', since: Date.now() },
    });
  }
  // `?focus=a-invoice`: it works on a board card and keeps a to-do list, so Focus › Details shows every section.
  const invoice = agents.get('a-invoice');
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('focus') === 'a-invoice' && invoice) {
    agents.set(invoice.id, {
      ...invoice,
      autopilot: { boardId: 'art-backlog', cardId: 'c1' },
      contextUsed: 70_000,
      diff: { files: 1, additions: 6, deletions: 2 },
      todos: [
        { content: 'Reproduce the failure around midnight', status: 'completed' },
        { content: 'Pick the timezone invoice dates use', status: 'in_progress' },
        { content: 'Run the invoice tests ten times', status: 'pending' },
      ],
    });
  }
  const events = new Map<string, AgentEvent[]>(Object.entries({ ...fx.events, ...focusEvents, ...seedVideoEvents(typeof location !== 'undefined' ? location.search : '') }).map(([k, v]) => [k, [...v]]));
  // `?orchestrator=idle|working|confirm`: the orchestrator's agent and transcript (./orchestrator.ts).
  const orchestratorState = orchestratorMockState(typeof location !== 'undefined' ? location.search : '');
  const realtimeKeys = { 'openai-realtime': false, 'gemini-live': false };
  // `?voice=setup|downloading|ready|downloaded`: voice setup's offer, progress and model rows (./voiceSetup.ts).
  const voiceSetup = voiceSetupMock(typeof location !== 'undefined' ? location.search : '');
  const voiceDemo = typeof location !== 'undefined' && voiceMockTurnsOn(location.search);
  const orchestrator = fx.agents[0] ? seedOrchestrator(fx.agents[0], orchestratorState) : null;
  let plans = orchestratorMockPlans(orchestratorState);
  if (orchestrator) {
    agents.set(orchestrator.agent.id, orchestrator.agent);
    events.set(orchestrator.agent.id, orchestrator.events);
    events.set(MOCK_EARLIER_ORCHESTRATOR_ID, seedEarlierOrchestrator());
  }
  // Wall › Archived: a few finished agents (dev:web), newest first.
  const lineMock = wallMode === 'line' || wallMode === 'line-held';
  const archived = new Map<string, AgentSummary>([...(lineMock ? lineLanded() : seedArchived(fx.agents)), ...seedArtifactConversations()].map((a) => [a.id, a]));
  let scope: Scope = 'all';
  // A browser preview shows the teaching tips (the shared fixture marks them seen for unit tests).
  let settings = seedLibrarySettings({ ...structuredClone(fx.settings), ui: { ...fx.settings.ui, agentsView: mockAgentsView(), tipsSeen: [] } });
  // `?voice=…` shows voice setup with the orchestrator switched on (Settings › Orchestrator).
  // `?bypass=on`: Settings › Orchestrator › Bypass all permissions on.
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('bypass') === 'on') settings = { ...settings, orchestrator: { ...settings.orchestrator, bypassApprovals: true } };
  if (voiceDemo) settings = { ...settings, orchestrator: { ...settings.orchestrator, enabled: true } };
  const latency = opts.latency ?? 40;

  const emit = <K extends EventName>(event: K, payload: EventPayload<K>) => {
    const parsed = Events[event].parse(payload);
    for (const fn of listeners.get(event) ?? []) fn(parsed);
  };

  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('autopilot') === 'long-wait') {
    setTimeout(() => emit('notify', { level: 'warning', message: '6 approved cards on Product Backlog have waited more than 4 hours: 4 because Autopilot is paused, 2 for other reasons.', openArtifact: { id: 'art-backlog' } }), 300);
  }

  // `?clis=all`: Antigravity and Codex installed and signed in beside Claude Code (the status bar's Agent CLIs chip);
  // `?clis=problems`: Antigravity signed out and Codex at its usage limit (their own warn chips). Without it, as
  // before: neither is installed in dev:web. `?clis=missing` / `?clis=signed-out`: Claude Code is, so no CLI can run an agent
  // (`missing` has no git either; `signed-out` has Codex signed out too). `?clis=unchecked`: Claude Code's sign-in is not known.
  const clisParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('clis') : null;
  // Claude Code's own sign-in is also the default account's, as in main: one value for the CLI and that account.
  let claudeSignedIn: CliInfo['signedIn'] = clisParam === 'signed-out' ? 'no' : clisParam === 'missing' || clisParam === 'unchecked' ? 'unknown' : fx.cli.signedIn;
  const claudeInfo = (): CliInfo => ({ ...fx.cli, ...(clisParam === 'missing' ? { found: false } : {}), signedIn: claudeSignedIn });
  /** Check again or Sign in: a known "signed out" is not known to hold any more. */
  const claudeSignInStarted = () => {
    if (claudeSignedIn !== 'no') return;
    claudeSignedIn = 'unknown';
    emit('cli.changed', claudeInfo());
    emit('accounts.usage', accountUsage());
  };

  // Claude Code accounts (ADR 0021): made-up usage so the status bar shows meters in dev:web.
  const accountUsage = (): AccountUsage[] =>
    accountKeys(settings.accounts).map((key, i) => ({
      accountId: key,
      label: accountLabel(settings.accounts, key) ?? key,
      signedIn: key === DEFAULT_ACCOUNT ? claudeSignedIn : i === 2 ? ('no' as const) : key === SETUP_WORK_ACCOUNT ? ('unknown' as const) : ('yes' as const),
      windows: i === 2 ? [] : [{ window: 'five_hour', status: 'allowed', utilization: [0.42, 0.78, 0.1][i % 3]!, resetsAt: Date.now() + (i + 1) * 3_600_000, seenAt: Date.now() - i * 600_000 }],
      tokensToday: [182_000, 64_500, 0][i % 3]!,
    }));
  // `?autopilot=main-failing`: Autopilot on for the backlog board and holding because main fails Build;
  // Check main again finds it passing after a moment (the hold's demo). `?autopilot=main-fixing`: the same hold,
  // with oIDE's fixer agent working on it (Fix main on its own); `?autopilot=fix-waiting`: its fix waits for you.
  const apParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('autopilot') : null;
  const fixDemo = apParam === 'main-fixing' ? ('fixing' as const) : apParam === 'fix-waiting' ? ('waiting_person' as const) : undefined;
  const mainDemo = apParam === 'main-failing' || !!fixDemo;
  const fixer = fx.agents[0];
  // `?autopilot=triage`: Autopilot on for Product Backlog while a simulated triage round runs (library.ts, ADR 0057).
  const autopilot = { paused: false, boards: new Set<string>(mainDemo || apParam === 'triage' || apParam === 'triage-done' ? ['art-backlog'] : []), mainFailing: mainDemo };
  // `?autopilot=boards`: Autopilot on for three boards in two projects, nothing holds; `?autopilot=projects`: two
  // projects' mains fail, one of them with two boards (the status bar's popover); `?autopilot=pool`: as `boards`,
  // with two Claude Code accounts in the pool (the next start's account, and a whole-pool usage hold);
  // `?autopilot=long-wait`: paused, and approved cards on Product Backlog have waited more than 4 hours (the toast too).
  const multi = apParam === 'boards' || apParam === 'projects' || apParam === 'pool' || apParam === 'long-wait' ? apParam : undefined;
  if (multi === 'long-wait') autopilot.paused = true;
  const base = { waiting: 0, unapproved: 0, startsToday: 0, enabled: true };
  const multiBoards = () => {
    const held = multi === 'projects' && !autopilot.paused;
    const hold = (check: string) => (held ? { holding: 'main_failing' as const, mainFailing: check } : {});
    const longWait = multi === 'long-wait' ? { longWait: { cards: 6, reason: 'paused' as const, others: 2, since: Date.now() - 26 * 3_600_000 } } : {};
    const pool = multi === 'pool' ? { poolSize: 2 } : {};
    const next = multi === 'pool' ? { nextAccount: { provider: 'claude' as const, label: 'Work' } } : {};
    return [
      { ...base, boardId: 'art-backlog', title: 'Product Backlog', projectId: 'oide', running: 1, eligible: 2, next: 'c1', nextTitle: 'Split the status bar line by project', queueName: 'Approved', ...longWait, ...pool, ...next, ...hold('Build'), ...(held && fixer ? { mainFix: { state: 'fixing' as const, cardId: 'card-fix-main', agentId: fixer.id, agentTitle: 'Fix main: Build fails on 9f5b307' } } : {}) },
      { ...base, boardId: 'art-mock-bugs', title: 'Bugs', projectId: 'oide', running: 0, eligible: 0, unapproved: 2, waiting: 2, queueName: 'Queue', ...(held ? hold('Build') : { holding: 'nothing_eligible' as const }) },
      { ...base, boardId: 'art-mock-billing', title: 'Billing roadmap', projectId: 'billing-api', running: 1, eligible: 3, next: 'c9', nextTitle: 'Retry failed webhooks', queueName: 'Ready', ...pool, ...(held ? hold('Test') : { holding: 'usage_ceiling' as const, usage: 0.84 }) },
    ];
  };
  const issuesError = typeof location !== 'undefined' && new URLSearchParams(location.search).get('issues') === 'error';
  let issuesSyncedAt = Date.now() - 3 * 60_000;
  const issueStatus = (boardId: string, syncedAt?: number) => {
    if (syncedAt) issuesSyncedAt = syncedAt;
    if (boardId !== 'art-backlog') return { boardId, sources: 0, issues: 0, changedCards: [], importedCards: [], syncing: false };
    const last = issuesError
      ? { at: issuesSyncedAt, outcome: 'error' as const, added: 0, changed: 0, closed: 0, open: 12, error: 'gh: HTTP 502: Bad Gateway (https://api.github.com/graphql)' }
      : { at: issuesSyncedAt, outcome: 'ok' as const, added: 0, changed: 1, closed: 0, open: 12 };
    return { boardId, sources: 1, issues: 12, last, changedCards: [], importedCards: [], nextAt: issuesSyncedAt + 120_000, syncing: false };
  };
  /** The simulated triage round's counts for Product Backlog (`?autopilot=triage`); nothing for other boards. */
  const triageOf = (id: string) => (mockTriage.on && id === 'art-backlog' ? mockTriage.status() : { untriaged: 0, needsPerson: 0 });
  const autopilotStatus = (boardId?: string) => {
    if (multi) return { paused: autopilot.paused, boards: multiBoards() };
    const ids = new Set(autopilot.boards);
    if (boardId) ids.add(boardId);
    return {
      paused: autopilot.paused,
      boards: [...ids].map((id) => ({
        boardId: id,
        ...(id === 'art-backlog' ? { title: 'Product Backlog', projectId: 'oide' } : {}),
        enabled: autopilot.boards.has(id),
        ...(autopilot.boards.has(id) ? { holding: autopilot.paused ? ('paused' as const) : autopilot.mainFailing ? ('main_failing' as const) : triageOf(id).untriaged ? ('triaging' as const) : ('nothing_eligible' as const) } : {}),
        ...(autopilot.boards.has(id) ? triageOf(id) : {}),
        ...(autopilot.boards.has(id) && autopilot.mainFailing ? { mainFailing: 'Build' } : {}),
        ...(autopilot.boards.has(id) && autopilot.mainFailing && fixDemo
          ? { mainFix: { state: fixDemo, cardId: 'card-fix-main', ...(fixDemo === 'fixing' && fixer ? { agentId: fixer.id, agentTitle: 'Fix main: Build fails on 9f5b307' } : {}) } }
          : {}),
        eligible: autopilot.boards.has(id) && autopilot.mainFailing ? 1 : 0,
        waiting: 0,
        unapproved: 0,
        running: 0,
        startsToday: 0,
      })),
    };
  };
  const providerInfo = (provider: 'antigravity' | 'codex') => {
    if (provider === 'codex' && clisParam === 'signed-out') return { provider, found: true, version: '0.172.0', inTestedRange: true, signedIn: 'no' as const, features: {} };
    if (clisParam !== 'all' && clisParam !== 'problems') throw new Error(`[not_implemented] Mock bridge has no ${provider} CLI (add ?clis=all)`);
    const bad = clisParam === 'problems';
    if (provider === 'antigravity') return { provider, found: true, version: '1.5.20', inTestedRange: true, signedIn: bad ? ('no' as const) : ('yes' as const), features: {}, planName: 'Antigravity Starter Quota' };
    return {
      provider,
      found: true,
      version: '0.172.0',
      inTestedRange: true,
      signedIn: 'yes' as const,
      features: {},
      planName: 'plus',
      ...(bad ? { rateLimitedUntil: Date.now() + 3 * 3_600_000 } : {}),
      usage: [{ usedPercent: bad ? 100 : 23, windowMinutes: 300, resetsAt: Date.now() + 3 * 3_600_000 }, { usedPercent: 41, windowMinutes: 10080 }],
    };
  };
  let telemetryPrompt = typeof location !== 'undefined' && new URLSearchParams(location.search).get('telemetry') === 'prompt';
  let landingPaused = false;
  // `?landing=demo`: local landing on for a project with an agent ready for review, being checked with main.
  const landingDemo = typeof location !== 'undefined' && new URLSearchParams(location.search).get('landing') === 'demo';
  // `?landing=batch`: the same, its waiting agents checked together (ADR 0038, Batches).
  const landingBatch = typeof location !== 'undefined' && new URLSearchParams(location.search).get('landing') === 'batch';
  // `?landing=hold`: the same project's queue holds on local changes in the main checkout (the board strip, Review).
  const landingHold = typeof location !== 'undefined' && new URLSearchParams(location.search).get('landing') === 'hold';
  // `?landing=identity`: it holds for want of a git identity; `?landing=retry`: one agent waits for its next try, one was stopped.
  const landingWhy = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('landing') : null;
  const landingHoldSince = Date.now() - 12 * 60_000;
  const landingStatus = () => ({
    paused: landingPaused,
    projects: Object.entries(settings.agents.landing.mode)
      .filter(([, m]) => m === 'merge_main')
      .map(([projectId]) => ({
        projectId,
        push: settings.agents.landing.localMerge[projectId]?.push === true,
        // Ready-for-review agents of the project stand in for Verified work waiting its turn.
        queued: [...agents.values()].filter((a) => a.projectId === projectId && a.status === 'ready-for-review').map((a) => a.id),
        ...(landingPaused ? { holding: 'paused' as const } : {}),
      }))
      .map((p) => {
        const [first, ...rest] = p.queued;
        // Every agent of the project stands in for the Verified work the hold keeps waiting.
        if (landingHold && !landingPaused) return { ...p, queued: [...agents.values()].filter((a) => a.projectId === p.projectId).map((a) => a.id), holding: 'main_dirty' as const, holdingSince: landingHoldSince, holdingDetail: { operation: 'merge' as const, files: ['.oide/config.json'] } };
        const all = [...agents.values()].filter((a) => a.projectId === p.projectId).map((a) => a.id);
        if (landingWhy === 'identity' && !landingPaused) return { ...p, queued: all, holding: 'no_identity' as const, holdingSince: landingHoldSince };
        if (landingWhy === 'retry')
          return {
            ...p,
            queued: all.slice(2),
            retrying: all.slice(0, 1).map((agentId) => ({ agentId, error: 'index.lock exists', tries: 1, maxTries: 3, nextAt: landingHoldSince + 27 * 60_000 })),
            stopped: all.slice(1, 2).map((agentId) => ({ agentId, why: 'tries' as const, error: 'EBUSY: resource busy or locked', tries: 3 })),
          };
        if (landingBatch) {
          const together = [...agents.values()].filter((a) => a.projectId === p.projectId).map((a) => a.id).slice(0, 3);
          if (together.length > 1) return { ...p, current: { agentId: together[0]!, step: 'batch-checking' as const }, batch: together, queued: p.queued.filter((id) => !together.includes(id)) };
        }
        return landingDemo && first ? { ...p, current: { agentId: first, step: 'checking' as const }, queued: rest } : p;
      }),
  });
  // Schedules (ADR 0039, Schedules): saved and listed only; the mock never starts agents on its own.
  let schedules: ScheduleView[] = [];
  const emitSchedules = () => emit('schedules.changed', schedules);
  // First-run setup: a profile someone already uses; `?setup=fresh` is a new one, where the first window opens it.
  const freshSetup = typeof location !== 'undefined' && new URLSearchParams(location.search).get('setup') === 'fresh';
  // `&subs=claude,codex&work=auto&land=pull_request&care=mistakes`: the questions answered that way (`?setup=suggested` shows what follows).
  const setupParams = Object.fromEntries(typeof location !== 'undefined' ? new URLSearchParams(location.search) : []);
  // `?setup=agents&clis=…` also has the answers the design shows with it: which subscriptions, and several accounts.
  const agentsAnswers: SetupState['answers'] =
    setupParams.setup !== 'agents' || !clisParam
      ? {}
      : clisParam === 'all'
        ? { subs: ['claude', 'codex'], multi: true, work: 'auto', land: 'pull_request', care: 'balance' }
        : { subs: clisParam === 'signed-out' ? ['claude', 'codex'] : ['claude'], multi: false };
  if (agentsAnswers.multi) settings = { ...settings, accounts: { ...settings.accounts, list: [{ id: SETUP_WORK_ACCOUNT, label: 'Work' }] } };
  let setup = SetupState.parse({ origin: freshSetup ? 'fresh' : 'existing', tabShown: freshSetup, answers: { ...agentsAnswers, ...setupParams, subs: setupParams.subs?.split(',') ?? agentsAnswers.subs } });
  const setSetup = (next: SetupState): SetupState => {
    setup = next;
    emit('setup.changed', setup);
    return setup;
  };
  // Do not disturb, as main's `notifications.pause` and `notifications.resume` save it.
  const setPause = (until: number): NotificationsPauseState => {
    settings = { ...settings, agents: { ...settings.agents, notifications: { ...settings.agents.notifications, snoozedUntil: until } } };
    emit('settings.changed', settings);
    return until ? { paused: true, until, untilText: formatResetTime(until) } : { paused: false };
  };
  const saveAccounts = (accounts: typeof settings.accounts) => {
    settings = { ...settings, accounts };
    emit('settings.changed', settings);
    emit('accounts.usage', accountUsage());
  };

  const updateAgent = (id: string, patch: Partial<AgentSummary>) => {
    const a = agents.get(id);
    if (!a) throw new Error(`[not_found] No agent ${id}`);
    const next: AgentSummary = { ...a, ...patch, updatedAt: Date.now() };
    // As the reducer does.
    if (next.status !== 'running') delete next.runningSince;
    else if (a.status !== 'running') next.runningSince = Date.now();
    agents.set(id, next);
    emit('agents.summary', next);
    return next;
  };

  let projectList = seedProjects(fx.projects, wallMode);
  const landingDemoProject = [...agents.values()].find((a) => a.status === 'ready-for-review')?.projectId ?? projectList[0]?.id;
  // The hold shows on the Product Backlog board, whose project is oide.
  if (landingHold || landingWhy === 'identity' || landingWhy === 'retry') settings = deepMerge(settings, { agents: { landing: { mode: { oide: 'merge_main' }, localMerge: { oide: { push: false } } } } }) as typeof settings;
  if ((landingDemo || landingBatch) && landingDemoProject) settings = deepMerge(settings, { agents: { landing: { mode: { [landingDemoProject]: 'merge_main' }, localMerge: { [landingDemoProject]: { push: true } } } } }) as typeof settings;
  const dropProject = (projectId: string) => {
    projectList = projectList.filter((p) => p.id !== projectId);
    for (const a of [...agents.values()]) {
      if (a.projectId !== projectId) continue;
      agents.delete(a.id);
      emit('agents.removed', { agentId: a.id });
    }
    emit('projects.changed', projectList);
  };
  const handlers: { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> } = {
    // Source control, Review, Files (git.*, review.*, files.*): see ./scm.ts. Later keys override.
    ...createScmHandlers({ agents, emit, fallbackDiffs: { ...fx.diffs, ...focusDiffs }, archived, artifacts: fx.artifacts }),
    // The Vault: none, or `?vault=locked|unlocked|insecure` (./vault.ts).
    ...vaultMock(typeof location !== 'undefined' ? location.search : '', emit),
    'app.info': () => ({ version: '0.1.0-mock', platform: 'browser', userData: '/mock/userData' }),
    // `?telemetry=prompt`: the first-run telemetry question opens (dev screenshots of a tall center dialog).
    'telemetry.status': () => ({ available: true, usageAnalytics: false, errorReports: false, showPrompt: telemetryPrompt }),
    'telemetry.consent': ({ choice }) => {
      if (choice !== 'shown') telemetryPrompt = false;
      return { available: true, usageAnalytics: choice === 'accept', errorReports: choice === 'accept', showPrompt: telemetryPrompt };
    },
    'app.diagnostics': () => {
      const checks = [
        { id: 'cli', label: 'Claude Code CLI', status: 'ok' as const, value: '2.1.325 · ~/.local/bin/claude', detail: 'In the tested range.' },
        clisParam === 'missing' ? { id: 'git', label: 'git', status: 'error' as const, value: 'Not found' } : { id: 'git', label: 'git', status: 'ok' as const, value: '2.45.1 · /usr/bin/git' },
        { id: 'gh', label: 'GitHub CLI (gh)', status: 'warn' as const, value: 'Not found', detail: 'Optional. Opening pull requests from Review needs gh.' },
        { id: 'mcp', label: 'oIDE MCP server', status: 'ok' as const, value: '127.0.0.1:51234' },
      ];
      return { generatedAt: new Date().toISOString(), checks, report: checks.map((c) => `${c.label}: ${c.value}`).join('\n') };
    },
    'app.openLogsFolder': () => ({ ok: true as const }),
    'app.pendingCleanups': () => [],
    'app.retryCleanup': () => ({ removed: [], stillPending: [], gaveUp: [] }),
    'app.cleanupHolders': () => ({ supported: false, holders: [] }),
    'app.reportError': () => ({ ok: true as const }),
    'cli.detect': () => claudeInfo(),
    'providers.detect': ({ provider, refresh }) => {
      if (provider !== 'claude') return providerInfo(provider);
      if (refresh) claudeSignInStarted();
      return claudeInfo();
    },
    'projects.list': () => projectList,
    // Remove / Remove & delete (Projects sidebar › right click): no folder to trash in a browser.
    'projects.remove': ({ projectId }) => {
      dropProject(projectId);
      return { ok: true as const };
    },
    'projects.delete': ({ projectId, confirmName }) => {
      const p = projectList.find((x) => x.id === projectId);
      if (!p) throw new Error(`[not_found] Unknown project ${projectId}`);
      if (confirmName !== p.name) throw new Error(`[invalid_input] Type ${p.name} to confirm deleting its folder`);
      dropProject(projectId);
      return { deleted: true };
    },
    'scope.get': () => scope,
    'scope.set': ({ scope: s }) => {
      scope = s;
      return s;
    },
    'agents.list': () => [...agents.values()],
    'orchestrator.status': () => ({ ...orchestratorMockStatus(orchestratorState), realtimeKeys: { ...realtimeKeys } }),
    'orchestrator.thread': (input) => orchestratorMockThread(events, input),
    // Settings › Orchestrator: on/off and the cloud voice keys (only whether one is stored, never the key).
    'orchestrator.start': () => ({ ...orchestratorMockStatus(orchestratorState && orchestratorState !== 'error' ? orchestratorState : 'idle'), realtimeKeys: { ...realtimeKeys } }),
    'orchestrator.stop': () => ({ ...orchestratorMockStatus(null), realtimeKeys: { ...realtimeKeys } }),
    'orchestrator.setRealtimeKey': ({ provider, key }) => {
      realtimeKeys[provider] = key !== null;
      return { ...orchestratorMockStatus(orchestratorState), realtimeKeys: { ...realtimeKeys } };
    },
    'orchestrator.send': () => ({ ok: true as const }),
    // Voice setup: the offer, its progress and the Settings model rows (no download in the mock).
    'voiceSetup.status': () => voiceSetup.status(settings.orchestrator.sttModel),
    'voiceSetup.start': () => voiceSetup.start(settings.orchestrator.sttModel),
    'voiceSetup.cancel': () => voiceSetup.cancel(settings.orchestrator.sttModel),
    'voiceSetup.dismiss': ({ what }) => voiceSetup.dismiss(settings.orchestrator.sttModel, what),
    'voice.status': () => ({
      available: true,
      model: voiceSetup.status(settings.orchestrator.sttModel).stt,
      ...shortcutMockStatus(typeof location !== 'undefined' ? location.search : '', settings.orchestrator.pushToTalk),
    }),
    'voice.downloadModel': () => ({ available: true, model: voiceSetup.download(settings.orchestrator.sttModel, 'stt').stt }),
    'voice.removeModel': () => ({ available: true, model: voiceSetup.remove(settings.orchestrator.sttModel, 'stt').stt }),
    'voiceOut.downloadModel': () => ({ available: true, speaking: false, model: voiceSetup.download(settings.orchestrator.sttModel, 'tts').tts }),
    'voiceOut.removeModel': () => ({ available: true, speaking: false, model: voiceSetup.remove(settings.orchestrator.sttModel, 'tts').tts }),
    // Its plans (the panel's stepper): Switch plan and End plan answer as main would.
    'orchestrator.listPlans': () => plans,
    'orchestrator.switchPlan': ({ id }) => {
      plans = { activeId: id, plans: plans.plans.map((p) => (p.id === id ? { ...p, ended: false } : p)) };
      return plans;
    },
    'orchestrator.endPlan': ({ id }) => {
      plans = { activeId: plans.activeId === id ? null : plans.activeId, plans: plans.plans.map((p) => (p.id === id ? { ...p, ended: true } : p)) };
      return plans;
    },
    // Drive mode (`?drive=driving|paused`): the person's input, Show me again and Stop answer as main would.
    'orchestrator.drive': ({ action }) => {
      emit('orchestrator.event', { kind: 'drive', state: action === 'pause' ? 'paused' : action === 'resume' ? 'driving' : 'off' });
      return { ok: true as const };
    },
    'agents.events': ({ agentId, beforeSeq, limit }) => {
      const all = events.get(agentId) ?? [];
      const filtered = beforeSeq === undefined ? all : all.filter((e) => e.seq < beforeSeq);
      return filtered.slice(-(limit ?? 500));
    },
    'agents.answerPermission': ({ agentId, answer }) => {
      const a = agents.get(agentId);
      if (!a?.pendingPermission || a.pendingPermission.requestId !== answer.requestId) {
        throw new Error('[conflict] No pending permission request with that id');
      }
      const subagents = a.subagents.map((s) => (s.id === a.pendingPermission?.subagentId ? { ...s, status: answer.behavior === 'allow' ? ('running' as const) : ('error' as const) } : s));
      updateAgent(agentId, { pendingPermission: undefined, status: 'running', subagents });
      if (agentId === MOCK_ORCHESTRATOR_ID) emit('orchestrator.event', { kind: 'status', status: { ...orchestratorMockStatus('working'), realtimeKeys: { ...realtimeKeys } } });
      emit('notify', { level: 'info', message: answer.behavior === 'allow' ? 'Allowed. The agent continues.' : 'Denied.', agentId });
      return { ok: true as const };
    },
    'agents.send': ({ agentId, message }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error(`[not_found] No agent ${agentId}`);
      if (message.kind === 'command' && message.command === '/compact') {
        emit('notify', { level: 'info', message: `Sent /compact to ${a.title}. Compacting…`, agentId });
      }
      if (a.status === 'has-question' || a.status === 'turn-ended' || a.status === 'waiting-on-job') updateAgent(agentId, { status: 'running', lastMessage: undefined });
      // Echo text messages into the transcript (with pasted images and files) so dev:web shows them.
      if (message.kind === 'text') {
        const list = events.get(agentId) ?? [];
        const ev = AgentEvent.parse({ type: 'user-text', agentId, seq: (list[list.length - 1]?.seq ?? -1) + 1, ts: Date.now(), text: message.text, ...(message.attachments?.length ? { attachments: message.attachments } : {}) });
        list.push(ev);
        events.set(agentId, list);
        emit('agents.batch', { events: [ev] });
      }
      return { ok: true as const };
    },
    // The Wall toasts "Sent /compact to …" itself after this resolves.
    'agents.compact': () => ({ ok: true as const }),
    'agents.pause': ({ agentId }) => (updateAgent(agentId, { status: 'paused' }), { ok: true as const }),
    'agents.resume': ({ agentId }) => (updateAgent(agentId, { status: 'running', stoppedFor: undefined }), { ok: true as const }),
    'agents.stop': ({ agentId }) => (updateAgent(agentId, { status: 'stopped' }), { ok: true as const }),
    // Like main: stops the agent (its worktree is kept) and records why; the card shown is the one the board named.
    'agents.stopForCard': ({ agentId, cardTitle }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error(`[not_found] No agent ${agentId}`);
      updateAgent(agentId, { status: 'stopped', stoppedFor: { reason: 'card-closed', cardTitle: cardTitle ?? a.title, column: "Won't do", at: Date.now() } });
      return { ok: true as const };
    },
    'agents.sendCardChanges': ({ agentId }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error(`[not_found] No agent ${agentId}`);
      if (!a.cardChange) throw new Error('[conflict] The card has not changed since this agent last had it.');
      if (!a.cardChange.canSend) throw new Error("[conflict] An agent or a pull changed the card, so oIDE won't send it. Edit the card yourself to send it.");
      const { cardChange: _sent, ...rest } = a;
      agents.set(agentId, { ...rest, updatedAt: Date.now() });
      emit('agents.summary', agents.get(agentId)!);
      return { ok: true as const };
    },
    'agents.setMode': ({ agentId, mode }) => (updateAgent(agentId, { mode }), { ok: true as const }),
    // Like main: refused for a custom model; the next message uses the new model and effort.
    'agents.setModel': ({ agentId, model, effort }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error(`[not_found] No agent ${agentId}`);
      if (!/haiku|sonnet|opus|fable/i.test(a.model)) throw new Error('[conflict] This agent runs on a custom model; start a new agent to change it.');
      updateAgent(agentId, { model, effort });
      return { ok: true as const };
    },
    'agents.archive': ({ agentId }) => {
      const a = agents.get(agentId);
      if (!a) throw new Error(`[not_found] No agent ${agentId}`);
      if (['running', 'starting', 'needs-permission', 'queued'].includes(a.status)) throw new Error(`[conflict] "${a.title}" is still working. Stop it first, then archive it.`);
      const s: AgentSummary = { ...a, archived: { at: Date.now(), reason: a.status === 'done' ? 'completed' : 'archived-by-user', worktreeRemoved: false }, updatedAt: Date.now() };
      agents.delete(agentId);
      archived.set(agentId, s);
      emit('agents.archived', s);
      return s;
    },
    'agents.unarchive': ({ agentId }) => {
      const a = archived.get(agentId);
      if (!a) throw new Error(`[not_found] No archived agent ${agentId}`);
      const { archived: info, ...rest } = a;
      const s: AgentSummary = { ...rest, status: 'stopped', ...(info?.worktreeRemoved ? { resumeBlocked: 'Its worktree was deleted, so this session cannot be resumed. Open it to read the transcript.' } : {}), updatedAt: Date.now() };
      archived.delete(agentId);
      agents.set(agentId, s);
      emit('agents.summary', s);
      return s;
    },
    'agents.listArchived': ({ projectId, artifactId, query, limit = 50, cursor }) => {
      const q = query?.trim().toLowerCase();
      const all = [...archived.values()]
        .filter((a) => (artifactId ? a.artifactId === artifactId && isArtifactConversation(a) : !isArtifactConversation(a)) && (!projectId || a.projectId === projectId) && (!q || a.title.toLowerCase().includes(q)))
        .sort((a, b) => b.archived!.at - a.archived!.at || (b.id < a.id ? -1 : 1));
      const start = cursor ? all.findIndex((a) => a.id === cursor.id) + 1 : 0;
      const items = all.slice(start, start + limit);
      const last = items[items.length - 1];
      return { items, total: all.length, ...(start + limit < all.length && last ? { nextCursor: { at: last.archived!.at, id: last.id } } : {}) };
    },
    'agents.getArchived': ({ agentId }) => {
      const a = archived.get(agentId);
      if (!a) throw new Error(`[not_found] No archived agent ${agentId}`);
      return a;
    },
    'agents.deletePermanently': ({ agentId }) => {
      if (!window.confirm('Delete this agent permanently? Its transcript is deleted from oIDE.')) return { deleted: false };
      archived.delete(agentId);
      agents.delete(agentId);
      emit('agents.removed', { agentId });
      return { deleted: true };
    },
    'artifacts.list': ({ projectId, kind }) => fx.artifacts.filter((a) => (!projectId || a.projectId === projectId) && (!kind || a.kind === kind)),
    'settings.get': () => settings,
    'settings.update': ({ patch }) => {
      settings = deepMerge(settings, patch) as typeof settings;
      emit('settings.changed', settings);
      // Local landing: a project switched on (or off) shows in (or leaves) the status bar.
      const landingPatch = (patch as { agents?: { landing?: { localMerge?: unknown; mode?: unknown } } }).agents?.landing;
      if (landingPatch?.localMerge || landingPatch?.mode) emit('landing.changed', landingStatus());
      return settings;
    },
    'notifications.pause': (input) => setPause(snoozeEnd('minutes' in input ? input : input.until, Date.now())),
    'notifications.resume': () => setPause(0),
    'usage.summary': () => fx.usage,
    'accounts.usage': () => accountUsage(),
    // Autopilot (ADR 0039): the switch and Pause only; the mock never starts agents on its own.
    'autopilot.status': (input) => autopilotStatus(input?.boardId),
    'autopilot.runs': (input) => ({ ...mockAutopilotRuns(input), ...(lineMock && input.startedBy === 'any' ? { runs: lineRuns(input.projectId) } : {}) }),
    'autopilot.lineChanges': (input) => mockLineChanges(input),
    'autopilot.setEnabled': ({ boardId, enabled }) => {
      if (enabled) autopilot.boards.add(boardId);
      else autopilot.boards.delete(boardId);
      const st = autopilotStatus(boardId);
      emit('autopilot.changed', st);
      return st;
    },
    'autopilot.pause': ({ paused }) => {
      autopilot.paused = paused;
      const st = autopilotStatus();
      emit('autopilot.changed', st);
      return st;
    },
    // `?autopilot=triage`: Triage again gives the card left without a verdict one a few seconds later.
    'autopilot.triageAgain': ({ boardId }) => {
      mockTriage.again();
      const st = autopilotStatus(boardId);
      emit('autopilot.changed', st);
      return st;
    },
    // Only `?autopilot=main-failing` holds on main: Check main again finds Build passing after a moment.
    'autopilot.checkMain': async ({ boardId }) => {
      if (!autopilot.mainFailing) return { status: autopilotStatus(boardId), outcome: { state: 'none' as const } };
      await new Promise((r) => setTimeout(r, 1500));
      autopilot.mainFailing = false;
      const status = autopilotStatus(boardId);
      emit('autopilot.changed', status);
      return { status, outcome: { state: 'passing' as const, sha: '4f2a9c1d07be' } };
    },
    // Local landing (ADR 0038): an idle queue for every project switched on; the mock never merges.
    'landing.status': () => landingStatus(),
    'landing.pause': ({ paused }) => {
      landingPaused = paused;
      const st = landingStatus();
      emit('landing.changed', st);
      return st;
    },
    'landing.retry': () => landingStatus(),
    'landing.revert': () => ({ sha: '0'.repeat(40), pushed: false }),
    'setup.get': () => setup,
    'setup.update': (input) => setSetup(applySetupUpdate(setup, input)),
    'setup.claimOpen': () => {
      if (setup.origin !== 'fresh' || setup.opened) return false;
      setSetup({ ...setup, opened: true });
      return true;
    },
    'schedules.list': () => schedules,
    'schedules.save': (input) => {
      const now = Date.now();
      const old = schedules.find((x) => x.id === input.id);
      const rule = ScheduleRule.parse(input.rule);
      const enabled = input.enabled ?? true;
      const anchorAt = old?.anchorAt ?? now;
      const saved: ScheduleView = ScheduleView.parse({
        id: old?.id ?? `sch-${Math.random().toString(36).slice(2, 10)}`,
        spec: input.spec,
        rule,
        enabled,
        anchorAt,
        ...(enabled ? { nextRunAt: nextRunAfter(rule, now, anchorAt) } : {}),
        ...(old?.lastRun ? { lastRun: old.lastRun } : {}),
        createdAt: old?.createdAt ?? now,
        updatedAt: now,
      });
      schedules = old ? schedules.map((x) => (x.id === saved.id ? saved : x)) : [...schedules, saved];
      emitSchedules();
      return saved;
    },
    'schedules.delete': ({ id }) => {
      schedules = schedules.filter((x) => x.id !== id);
      emitSchedules();
      return { ok: true as const };
    },
    'schedules.setEnabled': ({ id, enabled }) => {
      const cur = schedules.find((x) => x.id === id);
      if (!cur) throw new Error('[not_found] That schedule no longer exists.');
      const now = Date.now();
      const { nextRunAt: _drop, ...rest } = cur;
      const next: ScheduleView = enabled ? { ...rest, enabled, anchorAt: now, nextRunAt: nextRunAfter(cur.rule, now, now) } : { ...rest, enabled };
      schedules = schedules.map((x) => (x.id === id ? next : x));
      emitSchedules();
      return next;
    },
    'schedules.runNow': () => {
      throw new Error('[conflict] Not started: the demo does not start agents from schedules.');
    },
    'accounts.add': ({ label }) => {
      const account = { id: `acc-${Math.random().toString(36).slice(2, 10).padEnd(6, '0')}`, label: label.trim() };
      saveAccounts({ ...settings.accounts, list: [...settings.accounts.list, account] });
      return account;
    },
    'accounts.rename': ({ id, label }) => {
      const a = settings.accounts;
      saveAccounts(id === 'default' ? { ...a, defaultLabel: label.trim() } : { ...a, list: a.list.map((x) => (x.id === id ? { ...x, label: label.trim() } : x)) });
      return { ok: true as const };
    },
    'accounts.remove': ({ id }) => {
      const a = settings.accounts;
      const { spawnDefault, ...rest } = a;
      saveAccounts({ ...rest, ...(spawnDefault && spawnDefault !== id ? { spawnDefault } : {}), list: a.list.filter((x) => x.id !== id) });
      return { ok: true as const };
    },
    'accounts.openSignIn': ({ id }) => {
      if (id === DEFAULT_ACCOUNT) claudeSignInStarted();
      return { terminalId: 'term-signin' };
    },
    'usage.stats': ({ range, oideVersion }) => mockUsageStats(range, Date.now(), oideVersion),
    'usage.subscriptions': ({ range, key, window }) => mockSubscriptionUsage(settings.accounts, range, key, window),
    'usage.boardFlow': () => ({ shipped: 14, medianLeadMs: 5 * 3_600_000, leadFrom: 'approval' as const }),
    // The backlog board reads GitHub issues (the board header's sync line). `?issues=error`: its last sync failed.
    'issues.status': ({ boardId }) => issueStatus(boardId),
    'issues.sync': ({ boardId }) => issueStatus(boardId, Date.now()),
    'issues.refreshCard': ({ boardId }) => issueStatus(boardId),
    'updates.status': () => ({ state: 'disabled', currentVersion: '0.1.0-mock', channel: settings.updates.channel, disabledReason: 'Updates are off in development builds.', canInstall: false }),
    'extensions.installed': () => [],
    'extensions.enabledFor': () => [],
    'extensions.projectStates': () => [],
    'shell.openExternal': ({ url }) => {
      window.open(url, '_blank', 'noopener');
      return { ok: true as const };
    },
    'shell.openLink': ({ url }) => {
      window.open(url, '_blank', 'noopener');
      return { opened: true, asked: false };
    },
    'dialog.pickFolder': () => null,
    // Files opened from outside the app: the browser mock has no file manager or disk.
    'files.takeOpenRequests': () => [],
    'files.openDialog': () => [],
    // Attach file: the mock has no files on disk; it returns one pretend file.
    'dialog.pickFiles': () => ({ attachments: [{ kind: 'file' as const, path: '/Users/you/Downloads/requirements.pdf', name: 'requirements.pdf', size: 248_000 }], rejected: [] }),
    // Review › Checks oIDE ran and Settings › Projects › Checks (lib/mock/checks.ts).
    ...checksHandlers({ agents, updateAgent, getProjects: () => projectList }),
    // Focus: Terminal tab shell, Stop subagent (lib/mock/focus.ts).
    ...focusHandlers(emit),
    // Wall and Spawn: agents.spawn, projects.open (lib/mock/wall.ts).
    ...wallHandlers({ agents, emit, getSettings: () => settings }),
    // New project with `?folder=git|plain` (./newProject.ts).
    ...newProjectMock(typeof location !== 'undefined' ? location.search : '', emit, (p) => {
      projectList = [p, ...projectList];
      emit('projects.changed', projectList);
    }),
    // Artifacts, Marketplace and Settings screens (lib/mock/library.ts). Spread last: overrides the
    // simpler artifacts.list / extensions.installed above.
    ...libraryHandlers({
      emit,
      autopilotChanged: () => emit('autopilot.changed', autopilotStatus()),
      getSettings: () => settings,
      setSettings: (s) => {
        settings = s;
        emit('settings.changed', s);
      },
      putAgent: (a) => {
        agents.set(a.id, a);
        emit('agents.summary', a);
      },
      getAgent: (id) => agents.get(id),
      getEvents: (id) => events.get(id) ?? [],
      endAgent: (id) => {
        const a = agents.get(id);
        if (!a) return;
        const working = ['running', 'starting', 'needs-permission', 'queued'].includes(a.status);
        const s: AgentSummary = { ...a, status: working ? 'stopped' : a.status, archived: { at: Date.now(), reason: 'archived-by-user', worktreeRemoved: false }, updatedAt: Date.now() };
        agents.delete(id);
        archived.set(id, s);
        emit('agents.archived', s);
      },
      addEvents: (agentId, raw) => {
        const list = events.get(agentId) ?? [];
        const parsed = raw.map((e, i) => AgentEvent.parse({ ...e, agentId, seq: (list[list.length - 1]?.seq ?? -1) + 1 + i, ts: Date.now() }));
        list.push(...parsed);
        events.set(agentId, list);
        emit('agents.batch', { events: parsed });
      },
    }),
  };

  if (opts.live ?? true) {
    startFocusDemo(emit, events);
    let n = 0;
    setInterval(() => {
      const running = [...agents.values()].filter((a) => a.status === 'running');
      const a = running[n++ % Math.max(1, running.length)];
      if (!a) return;
      const list = events.get(a.id) ?? [];
      const ev = AgentEvent.parse({ type: 'thinking', agentId: a.id, seq: list.length, ts: Date.now(), text: 'Thinking…' });
      list.push(ev);
      events.set(a.id, list);
      emit('agents.batch', { events: [ev] });
    }, 4000);
  }

  return {
    platform: /Mac/i.test(navigator.platform) ? 'darwin' : /Win/i.test(navigator.platform) ? 'win32' : 'linux',
    emit,
    async invoke(command, input) {
      await new Promise((r) => setTimeout(r, latency));
      if (!Object.prototype.hasOwnProperty.call(Commands, command)) throw new Error(`[not_implemented] Unknown command: ${command}`);
      const handler = handlers[command] as ((i: unknown) => unknown) | undefined;
      if (!handler) throw new Error(`[not_implemented] Mock bridge has no handler for ${command}`);
      const parsedInput = Commands[command].input.parse(input);
      const out = await handler(parsedInput);
      return Commands[command].output.parse(out) as CommandOutput<typeof command>;
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(listener as Listener);
      return () => set.delete(listener as Listener);
    },
  };
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    // Like main's store: `null` removes the key so the default comes back.
    if (v === null) delete out[k];
    else out[k] = deepMerge(out[k], v);
  }
  return out;
}
