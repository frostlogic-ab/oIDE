import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ClaudeCliDriver, contextReport, createSummary, Supervisor, type ContextReport, type DriverStartOptions, type EventSink, type SettingsProvider } from '@oide/agent-core';
import { OideMcpServer } from '@oide/mcp-server';
import {
  CliInfo,
  Commands,
  KanbanBoard,
  ORCHESTRATOR_HANDOVER_START,
  Settings,
  transcriptLines,
  transcriptLineText,
  withoutOrchestratorChanges,
  type AgentEvent,
  type AgentSummary,
  type CommandName,
  type HeardEventKind,
  type OrchestratorAnnounceScope,
} from '@oide/protocol';
import { openStore } from '@oide/store';
import { OrchestratorCommandsService } from './orchestrator-commands.js';
import type { RenewalLimits } from './orchestrator-context.js';
import { OrchestratorHandedOff } from './orchestrator-handed-off.js';
import { OrchestratorHandoverService } from './orchestrator-handover.js';
import { OrchestratorHeardService } from './orchestrator-heard.js';
import { OrchestratorLiveState } from './orchestrator-live-state.js';
import { OrchestratorThreadService } from './orchestrator-thread.js';
import { OrchestratorTopicsService } from './orchestrator-topics.js';
import { OrchestratorService } from './orchestrator.js';

/**
 * Two days with the orchestrator in one thread (wiki orchestrator.md › Before and after): the real services on the fake
 * CLI and a fake clock, over an input shaped like the real session that was measured (`tools/orchestrator-context`).
 * The control run gets the same input with the parts switched off through the services' own inputs.
 *
 * `OIDE_LONG_THREAD_DIR=<folder>` keeps both databases there, each with its report (`.md`), for the wiki's table.
 */

const MIN = 60_000;
const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const REPORT = fileURLToPath(new URL('../../../../../tools/orchestrator-context/report.mjs', import.meta.url));
const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const realTimeout = setTimeout;

// ------------------------------------------------------------------ the measured session

/** What a new session starts with (wiki orchestrator.md › What it starts with), and the characters one token of growth came to. */
const START_TOKENS = 30_655;
const CHARS_PER_TOKEN = 2.06;

/** Requests from the person and events in each working hour; its pause of 17 hours is left out, the night of 9 stays. */
const HOURS: Array<{ requests: number; events: number } | { pauseHours: number }> = [
  { requests: 12, events: 11 },
  { requests: 3, events: 2 },
  { requests: 0, events: 1 },
  { requests: 16, events: 7 },
  { requests: 2, events: 36 },
  { requests: 17, events: 19 },
  { requests: 4, events: 38 },
  { requests: 0, events: 19 },
  { pauseHours: 9 },
  { requests: 1, events: 8 },
  { requests: 0, events: 7 },
  { requests: 4, events: 29 },
  { requests: 14, events: 32 },
  { requests: 7, events: 31 },
];
const LAST_BEFORE_NIGHT = 53;
/** Said right after the one before it, while that one's turn runs. */
const IN_A_ROW = 31;

/**
 * Characters of each answer it got, per tool; for `oide_invoke` per command, before any command answered in short.
 * `ToolSearch` is stored as a line, but the tools it loads go into the context: its tokens as characters.
 */
const ANSWERS: Record<string, number[]> = {
  ToolSearch: Array.from({ length: 16 }, () => 1_077),
  Bash: [8959, 1, 5827],
  agent_read: [225, 2555, 57, 2464, 1135, 3040, 2573, 2436, 3095, 3266, 2436, 1617],
  agent_send: [159, 159, 159, 153, 161, 161, 161, 161],
  agents_list: [24564],
  artifacts_read: [13533],
  board_read: [3309, 4377, 2325, 2346],
  oide_guide: [132, 1714, 4713, 1188, 122, 1200, 140],
  project_status: [383, 3326, 3795, 3511],
  ui_open: [98, 98, 11, 11, 11, 11, 11, 11],
  'artifacts.planBoard': [628, 628, 629, 630, 628, 628, 628, 628, 628, 628, 242, 628],
  'artifacts.startResearch': [1481, 1844, 1806],
  'agents.spawn': [518, 510],
  'artifacts.boardApply': [1953, 1953, 2325],
  'autopilot.status': [376, 370, 534, 528, 520, 434, 434, 1084, 923],
  'extensions.index': [4424],
  'extensions.installed': [9365],
  'extensions.setEnabled': [2484],
  'autopilot.setEnabled': [376, 364],
  'settings.get': [6638],
};
/** `oide_commands` answers from the real registry: searches whose answers are about as long as the measured ones. */
const COMMAND_SEARCHES = [{ search: 'research' }, { search: 'autopilot' }, { area: 'autopilot' }, { search: 'approve card' }, { search: 'archive' }, { area: 'projects' }, { search: 'triage' }, { area: 'cli' }, { area: 'accounts' }];

/** 13 of the 240 events need a person; of the others, 23 were about work the orchestrator had handed off (31 of 330 measured). */
const IMPORTANT: HeardEventKind[] = ['needs-permission', 'failed', 'question', 'gate-failed', 'needs-permission', 'main-ci-failing', 'needs-person', 'failed', 'question', 'needs-permission', 'gate-failed', 'failed', 'needs-permission'];
const HANDED_OFF_EVENTS = 23;
const ROUTINE: HeardEventKind[] = ['finished', 'verified', 'merged', 'sent-back', 'verified', 'merged', 'finished', 'verified', 'merged', 'finished'];

/** Text of a length: what it says does not matter. */
const filler = (n: number) => 'the card, its checks and what is left to do; '.repeat(Math.ceil(Math.max(n, 0) / 45)).slice(0, Math.max(n, 0));

const DECISION = 'For the checkout we go with the two-step form, not the long page.';
const LOOK_UP = 'What did we decide about the checkout yesterday?';
const QUESTION = 'The export button is merged. Shall I start an agent on the empty state of the billing export as well?';
const YES = 'Yes, do that.';

const SUBJECTS = ['login page', 'checkout', 'billing export', 'dark mode', 'search', 'release notes'];
const ASKS: Array<(s: string) => string> = [
  (s) => `How far is the ${s}?`,
  (s) => `Open the ${s} board.`,
  (s) => `Plan the next step of the ${s} for me.`,
  (s) => `Is anything on the ${s} waiting for me?`,
  (s) => `Tell the agent on the ${s} to keep the old layout on small screens, the new one breaks below 400 pixels and the menu covers the first field. It can look at how the board does it.`,
  (s) => `What did the last review of the ${s} say?`,
  (s) => `Make a card for the ${s}: errors should say what to do next, not only what went wrong. Put it below the one about empty states, and give it to the same person if they are free.`,
  (s) => `And who is working on the ${s} now?`,
  (s) => `I looked at the ${s} on my phone this morning. The headline is too long, the button is under the fold and the colours are off. Can you have somebody look at all three, and show me a picture before it is merged?`,
  (s) => `Show me the ${s}.`,
  (s) => `Is the ${s} merged?`,
  (s) => `Move the ${s} to the top of the queue.`,
  (s) => `Why did the checks fail on the ${s}? If it is the slow browser test again, run them once more before you send anybody back to work on it.`,
  (s) => `Leave the ${s} for tomorrow.`,
];

/** The 80 requests, two or so in a row on one subject before it changes, each with words of its own. */
function requests(): Array<{ text: string; subject: string }> {
  const left = SUBJECTS.map((subject) => ASKS.map((ask) => ({ text: ask(subject), subject })));
  const all: Array<{ text: string; subject: string }> = [];
  for (let block = 0; all.length < 80; block++) all.push(...left[(block * 5) % SUBJECTS.length]!.splice(0, 1 + (block % 3)));
  all.length = 80;
  all[9] = { text: DECISION, subject: 'checkout' };
  all[LAST_BEFORE_NIGHT] = { text: 'Is the export button in?', subject: 'billing export' };
  all[LAST_BEFORE_NIGHT + 1] = { text: YES, subject: 'billing export' };
  all[LAST_BEFORE_NIGHT + 7] = { text: LOOK_UP, subject: 'checkout' };
  return all;
}

interface Call {
  tool: string;
  input: Record<string, unknown>;
  /** The CLI answers it itself (its own tools). */
  answer?: number;
}

const spec = (title: string) => ({ projectId: 'p1', title, goal: `Do what the card says: ${title}.`, mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
/** The input of a command (some take none); what a stub answers does not depend on it. */
const COMMAND_INPUT: Record<string, Record<string, unknown>> = {
  'artifacts.planBoard': { id: 'art-board', goal: filler(540) },
  'artifacts.startResearch': { projectId: 'p1', question: filler(800), source: 'command_bar' },
  'agents.spawn': { ...spec('Fix the empty state'), goal: filler(660) },
  'artifacts.boardApply': { id: 'art-board', ops: [{ op: 'add_comment', cardId: 'c_1', text: filler(3_250) }] },
  'autopilot.status': {},
  'extensions.index': {},
  'extensions.setEnabled': { id: 'ext-1', enabled: true },
  'autopilot.setEnabled': { boardId: 'art-board', enabled: true },
};
const TOOL_INPUT: Record<string, Record<string, unknown>> = {
  ToolSearch: { query: 'select:mcp__oide__agent_read', max_results: 5 },
  Bash: { command: `git log --oneline -40 # ${filler(250)}`, description: 'Read the last commits' },
  agent_read: { agentId: 'agt-1' },
  agent_send: { agentId: 'agt-0a000001-3c1f-4a57-9b0e-5f2d7c6a1b22', text: filler(300) },
  agents_list: { all: true },
  artifacts_read: { id: 'art-doc' },
  board_read: { id: 'art-board', cardId: 'c_1' },
  oide_guide: { search: 'approve cards' },
  project_status: { projectId: 'p1' },
  ui_open: { target: 'artifact', id: 'art-board' },
};

/** Notices it told the person about, a third of them as measured: any that holds one of these. The rest get the quiet reply. */
const TOLD = ['Important work', 'Nightly build', 'finished its turn'];

/** Every measured call, spread over the requests, the tools mixed. `full`: commands answer everything they have. */
function calls(full: boolean): Call[][] {
  const perTool = Object.entries(ANSWERS).map(([name, sizes]) =>
    sizes.map((size): Call => {
      if (name === 'ToolSearch' || name === 'Bash') return { tool: name, input: TOOL_INPUT[name]!, answer: size };
      if (name.includes('.')) return { tool: 'mcp__oide__oide_invoke', input: { command: name, input: COMMAND_INPUT[name], ...(full ? { full: true } : {}) } };
      return { tool: `mcp__oide__${name}`, input: TOOL_INPUT[name]! };
    }),
  );
  perTool.push(COMMAND_SEARCHES.map((input) => ({ tool: 'mcp__oide__oide_commands', input })));
  // Each call at its own share of the whole, so a tool with few calls is not used up at the start.
  const mixed = perTool.flatMap((list, t) => list.map((call, i) => ({ call, at: (i + (t + 0.5) / perTool.length) / list.length }))).sort((a, b) => a.at - b.at);
  const by: Call[][] = Array.from({ length: 80 }, () => []);
  mixed.forEach(({ call }, i) => by[Math.floor((i * 80) / mixed.length)]!.push(call));
  by[LAST_BEFORE_NIGHT + 7]!.push({ tool: 'mcp__oide__thread_search', input: { words: 'two-step checkout' } });
  return by;
}

/** Items of about 300 characters whose JSON is about `size` long. */
const items = <T>(size: number, one: (i: number, text: string) => T): T[] => Array.from({ length: Math.max(1, Math.round(size / 300)) }, (_, i) => one(i, filler(300 - JSON.stringify(one(i, '')).length)));

// ------------------------------------------------------------------ one run

interface Parts {
  /** It notes the person's topics (`topic_set` at each change of subject). */
  topics?: boolean;
  announceScope: OrchestratorAnnounceScope;
  /** Commands answer in full, and no answer is cut. */
  fullAnswers?: boolean;
  renewal?: Partial<RenewalLimits>;
}

interface Run {
  events: AgentEvent[];
  report: ContextReport;
  /** The person's words as they were sent, and as its CLI got them. */
  sent: string[];
  /** Every message its CLI got, in order. */
  messages: Array<Extract<AgentEvent, { type: 'user-text' }>>;
  /** Events in the notices that started a turn. */
  wokeWith: number;
  important: string[];
  renewals: Array<{ reason: unknown; ok: unknown }>;
  /** What the service logged: a send or a renewal that failed. */
  warnings: string[];
  /** The whole thread in the panel's pages. */
  thread: AgentEvent[];
  db: string;
}

async function replay(name: string, parts: Parts): Promise<Run> {
  const dir = process.env.OIDE_LONG_THREAD_DIR ?? tempDir('oide-long-thread-');
  mkdirSync(dir, { recursive: true });
  const db = join(dir, `${name}-${Date.now()}.db`);
  const store = openStore(db);
  const project = store.projects.open(tempDir('oide-long-repo-'), { name: 'shop' });
  const settings = Settings.parse({
    claude: { defaultMode: 'default', allowBypass: false },
    models: {},
    agents: { maxRunning: 3, notifications: {} },
    permissions: {},
    ui: {},
    // Its tools are not what is measured here: none of them asks.
    orchestrator: { enabled: true, model: 'sonnet', bypassApprovals: true, announceScope: parts.announceScope },
  });

  // The tools behind oIDE's MCP server: stubs that answer in the measured sizes, in the measured order.
  const next = new Map<string, number>();
  const sizeOf = (tool: string) => {
    const i = next.get(tool) ?? 0;
    next.set(tool, i + 1);
    return ANSWERS[tool]![i] ?? 0;
  };
  const handedOff = new OrchestratorHandedOff({ kv: store.ui.kv });
  let started = 0;
  const own: string[] = [];
  const summary = (id: string, title: string, over: Partial<AgentSummary> = {}): AgentSummary => ({ ...createSummary({ id, projectId: 'p1', title, model: 'sonnet', mode: 'default', cwd: '/repo' } as never), status: 'running', ...over });
  const startOne = (size: number) => {
    const id = `agt-0a${String(++started).padStart(6, '0')}-3c1f-4a57-9b0e-5f2d7c6a1b22`;
    own.push(id);
    return { id, title: `Handed-off work ${started}`, status: 'running', projectId: 'p1', note: filler(size - 100) };
  };
  const output = (command: string, size: number): unknown => {
    switch (command) {
      case 'agents.spawn':
        return [{ ...startOne(size), backgroundCommands: [] }];
      case 'artifacts.startResearch':
        return { agent: startOne(size) };
      case 'artifacts.planBoard':
        return startOne(size);
      case 'artifacts.boardApply':
        return { meta: { id: 'art-board', title: 'Shop', version: 7 }, board: { columns: [{ id: 'todo', name: 'To do' }], cards: items(size, (i, text) => ({ id: `c_${i}`, title: `Card ${i}`, column: 'todo', body: text })) }, results: [{ op: 'add_comment', cardId: 'c_1' }] };
      case 'extensions.index':
        return items(size, (i, text) => ({ name: `extension-${i}`, versions: [{ version: '1.0.0' }], description: text }));
      case 'extensions.installed':
        return items(size, (i, text) => ({ id: `ext-${i}`, name: `extension-${i}`, version: '1.0.0', enabledGlobally: true, enabledProjects: [], disabledProjects: [], description: text }));
      case 'settings.get':
        return { ...settings, more: { text: filler(size - JSON.stringify(settings).length) } };
      default:
        return { boards: [], note: filler(size - 30) };
    }
  };

  const isOrchestrator = (id: string) => sup.spec(id)?.kind === 'orchestrator';
  const orchestrators = () => store.agents.idsOfKind('orchestrator');
  const topics = new OrchestratorTopicsService({
    file: join(tempDir('oide-long-topics-'), 'topics.json'),
    isOrchestrator,
    turnFromPerson: () => svc.turnFromPerson(),
    agents: orchestrators,
    events: (id, o) => store.events.list(id, o),
    began: () => svc.topicBegan(),
  });
  const mcp = new OideMcpServer({
    ...(parts.topics ? { orchestratorTopics: topics } : {}),
    appDataDir: tempDir('oide-long-app-'),
    ...(parts.fullAnswers ? { orchestratorResultMax: Infinity } : {}),
    orchestratorCommands: new OrchestratorCommandsService({
      isOrchestrator,
      turnFromPerson: () => svc.turnFromPerson(),
      dispatch: async ({ command, input }) => {
        // As the router: a call it would refuse is a mistake in this test.
        Commands[command as CommandName].input.parse(input);
        return { ok: true, value: output(command, sizeOf(command)) };
      },
      confirm: async () => 'allowed',
      bypass: () => true,
      handedOff: (id) => handedOff.add(id),
    }),
    orchestratorThread: new OrchestratorThreadService({
      isOrchestrator,
      agents: orchestrators,
      topicParts: (id) => topics.parts(id),
      events: (id, o) => store.events.list(id, o),
      turnFromPerson: () => svc.turnFromPerson(),
    }),
    orchestratorAgents: {
      isOrchestrator,
      read: () => ({ agentId: 'agt-1', title: 'Fix the login page', status: 'running', kind: 'branch', messages: [{ from: 'agent', text: filler(sizeOf('agent_read') - 230) }] }),
      send: (_ctx: unknown, { agentId }: { agentId: string }) => {
        sizeOf('agent_send');
        handedOff.add(agentId);
        return { agentId, title: 'Handed-off work', delivered: 'now' };
      },
    } as never,
    orchestratorGuide: {
      isOrchestrator,
      guide: () => ({ text: filler(sizeOf('oide_guide') - 11) }),
      projectStatus: async () => ({ projects: [{ id: 'p1', name: 'shop' }], note: filler(sizeOf('project_status') - 60) }),
    },
    agents: {
      canStart: isOrchestrator,
      list: () => ({ agents: items(sizeOf('agents_list'), (i, text) => ({ agentId: `agt-${i}`, title: `Agent ${i}`, status: 'turn-ended', note: text })) }),
    } as never,
    artifacts: {
      read: async (_ctx: unknown, id: string) => ({ meta: { id, title: 'Release plan', kind: 'document', version: 3, createdAt: 0, updatedAt: 0 }, content: filler(sizeOf('artifacts_read') - 200) }),
      updateBoard: async () => undefined,
      readBoard: async () => {
        const board = KanbanBoard.parse({
          type: 'oide-board',
          version: 1,
          columns: [{ id: 'todo', name: 'To do', color: 'gray' }],
          properties: [],
          cards: [{ id: 'c_1', title: 'Errors say what to do next', column: 'todo', body: filler(sizeOf('board_read') - 250), comments: [], createdAt: 0, updatedAt: 0 }],
        });
        return { meta: { id: 'art-board', title: 'Shop', kind: 'board', version: 7 }, board };
      },
    } as never,
    orchestrator: { isOrchestrator, uiOpen: () => (sizeOf('ui_open'), { ok: true }) },
  });
  await mcp.start();

  const asked = requests();
  const said = asked.map((r) => r.text);
  const perRequest = calls(parts.fullAnswers === true);
  if (parts.topics) asked.forEach(({ subject }, i) => subject !== asked[i - 1]?.subject && perRequest[i]!.unshift({ tool: 'mcp__oide__topic_set', input: { title: subject } }));
  const script = join(tempDir('oide-long-script-'), 'script.json');
  writeFileSync(
    script,
    JSON.stringify({ turns: said.map((ends, i) => ({ ends, calls: perRequest[i], say: i === LAST_BEFORE_NIGHT ? QUESTION : `Done, step ${i + 1}: ${filler(120)}.` })).concat(TOLD.map((has) => ({ has, say: `Heads-up: ${filler(130)}.` })) as never), otherwise: 'NOTHING_TO_SAY' }),
  );

  const known = new Set<string>();
  const sink: EventSink = {
    append: (e) => {
      if (!known.has(e.agentId)) {
        known.add(e.agentId);
        store.agents.insert({ id: e.agentId, projectId: project.id, title: 'Orchestrator', spec: sup.spec(e.agentId)!, status: 'running' });
      }
      store.events.append(e);
    },
  };
  const provider: SettingsProvider = {
    get: () => settings,
    cli: () => CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} }),
    project: () => ({ path: '/repo', name: 'shop', trusted: true, rules: { allow: [], deny: [] } }),
    orchestratorBypass: () => true,
  };
  const real = new ClaudeCliDriver();
  const fake = ['--fake-scenario', 'script', '--fake-script', script, '--fake-context', `${START_TOKENS}:${CHARS_PER_TOKEN}`];
  const driver = {
    start: (s: Parameters<ClaudeCliDriver['start']>[0], o?: DriverStartOptions) =>
      real.start(s, o && { ...o, launch: { ...o.launch, args: [...o.launch.args, ...fake], env: { ...o.launch.env, FAKE_CLAUDE_DELAY_MS: '0' } } }),
  };
  const sup = new Supervisor({ worktrees: { create: async () => ({ path: tempDir('oide-long-orch-') }) }, sink, settings: provider, broker: mcp, driver });

  const renewals: Run['renewals'] = [];
  const warnings: string[] = [];
  /** Renewals begun and not over: the clock stands still meanwhile, as in the seconds they take. */
  let renewing = 0;
  const renew = sup.renewSession.bind(sup);
  sup.renewSession = (id) => {
    renewing++;
    return renew(id);
  };
  const autopilot = () => ({ paused: false, boards: [{ boardId: 'art-board', title: 'Shop backlog, everything the agents work on next (Autopilot)', projectId: 'p1' }] });
  const svc = new OrchestratorService({
    supervisor: sup,
    spawn: async (s) => (await sup.spawn(s))[0]!,
    settings: () => settings,
    homeProject: () => project.id,
    emit: () => undefined,
    track: (event, props) => {
      if (event === 'orchestrator_session_renewed') renewals.push({ reason: props.reason, ok: props.ok });
    },
    liveState: new OrchestratorLiveState({ kv: store.ui.kv, settings: () => store.settings.get(), autopilot, board: () => undefined, projectName: () => 'shop' }),
    handover: new OrchestratorHandoverService({
      agents: orchestrators,
      topics: () => topics.recent(),
      events: (id, o) => store.events.list(id, o),
      plans: () => ({ activeId: null, plans: [] }),
      handedOff,
      summaries: () => [],
      wishes: () => [],
      kv: store.ui.kv,
    }),
    keptEvents: () => heard.kept(),
    ready: () => {
      renewing--;
      heard.orchestratorChanged();
    },
    clearResults: () => mcp.clearResults(),
    log: (message, detail) => void warnings.push(`${message}: ${String(detail)}`),
    ...(parts.renewal ? { renewal: parts.renewal } : {}),
  });
  let wokeWith = 0;
  const heard = new OrchestratorHeardService({
    enabled: () => true,
    scope: () => settings.orchestrator.announceScope,
    handedOff,
    deliver: (msg) => svc.notify(msg),
    busy: () => svc.busy(),
    pausedUntil: () => 0,
    ignored: () => false,
    gateHolds: () => false,
    projectName: () => 'shop',
    autopilot,
    track: (p) => {
      if (p.delivery === 'woke') wokeWith += p.events;
    },
  });
  sup.on('summary', (s) => svc.onSummary(s));
  sup.on('event', (e) => svc.onEvent(e));
  sup.on('summary', () => heard.orchestratorChanged());

  /** Until the turn or renewal under way is over. The fake clock stands still. */
  const settled = async () => {
    for (let i = 0; svc.busy() || renewing > 0 || svc.status().state !== 'idle'; i++) {
      if (i > 5_000) throw new Error(`The orchestrator did not come to rest: ${JSON.stringify(svc.status())}`);
      await new Promise((r) => realTimeout(r, 2));
    }
  };
  /**
   * Let the fake clock run, one timer at a time: what a timer starts (a turn, a renewal) is over before the clock goes on.
   * A jump of many seconds would run out the supervisor's own waits for a process that has had no time yet.
   */
  const until = async (at: number) => {
    await settled();
    let there = at <= Date.now();
    if (!there) setTimeout(() => (there = true), at - Date.now());
    while (!there) {
      await vi.advanceTimersToNextTimerAsync();
      await settled();
    }
  };

  // The events. Another agent each time, but for the handed-off ones.
  const important: string[] = [];
  let routine = 0;
  let ownTold = 0;
  let agentNo = 0;
  const happen = (n: number) => {
    const isImportant = Math.floor(((n + 1) * IMPORTANT.length) / 240) > Math.floor((n * IMPORTANT.length) / 240);
    // As often as measured, from the first handed-off agent on.
    const isOwn = !isImportant && own.length > 0 && ownTold < HANDED_OFF_EVENTS && Math.floor((n * HANDED_OFF_EVENTS) / 225) >= ownTold;
    const kind = isImportant ? IMPORTANT[important.length]! : isOwn ? 'finished' : ROUTINE[routine++ % ROUTINE.length]!;
    const id = isOwn ? own[ownTold++ % own.length]! : `agt-${String(++agentNo).padStart(8, '0')}-3c1f-4a57-9b0e-5f2d7c6a1b22`;
    const title = isImportant ? `Important work ${important.length + 1} of the shop` : `Work ${n}: ${ASKS[8]!(SUBJECTS[n % SUBJECTS.length]!).slice(0, 65)}`;
    if (isImportant) important.push(kind === 'main-ci-failing' ? 'workflow Nightly build of the shop' : title);
    const detail = filler(290);
    const s = summary(id, title);
    const prompt = (toolName: string, input: unknown, line: string) => ({ status: 'needs-permission' as const, pendingPermission: { requestId: `req-${n}`, agentId: id, toolName, input, summary: line } as never });
    if (kind === 'main-ci-failing') return heard.mainCiFailing('p1', 'Nightly build of the shop');
    heard.observe(s);
    if (kind === 'needs-permission') heard.observe({ ...s, ...prompt('Bash', { command: 'pnpm db:migrate' }, 'Bash: pnpm db:migrate') });
    else if (kind === 'question') heard.observe({ ...s, ...prompt('AskUserQuestion', { questions: [{ question: 'Which plan should the page name first?', header: 'Plan', multiSelect: false, options: [{ label: 'Team', description: 'The team plan' }, { label: 'Solo', description: 'The solo plan' }] }] }, 'A question') });
    else if (kind === 'failed') heard.observe({ ...s, status: 'error', error: 'The CLI exited with code 1.' });
    else if (kind === 'finished') heard.observe({ ...s, status: 'turn-ended', lastMessage: detail });
    else if (kind === 'sent-back') heard.observe({ ...s, verification: { state: 'fixing', fixing: detail.slice(0, 40) } as never });
    else if (kind === 'verified') heard.gateEnded(id, { outcome: 'verified' }, { ...s, review: { summary: detail } as never });
    else if (kind === 'gate-failed') heard.gateEnded(id, { outcome: 'failed', message: 'Typecheck failed three times.' }, s);
    else if (kind === 'needs-person') heard.gateEnded(id, { outcome: 'needs-person' }, s);
    else heard.archived({ ...s, archived: { at: Date.now(), reason: 'merged' } as never });
  };

  // The two days, in order.
  const steps: Array<{ at: number; run: () => unknown }> = [];
  let at = Date.now() + MIN;
  let requestNo = 0;
  let eventNo = 0;
  for (const h of HOURS) {
    if ('pauseHours' in h) {
      at += h.pauseHours * 60 * MIN;
      continue;
    }
    for (let i = 0; i < h.requests; i++) {
      const n = requestNo++;
      if (n === IN_A_ROW) continue;
      steps.push({
        at: at + ((i + 0.5) * 60 * MIN) / h.requests,
        run: async () => {
          await svc.send(said[n]!, i % 3 ? 'text' : 'voice');
          if (n + 1 === IN_A_ROW) await svc.send(said[IN_A_ROW]!, 'text');
        },
      });
    }
    for (let i = 0; i < h.events; i++) {
      const n = eventNo++;
      steps.push({ at: at + ((i + 0.3) * 60 * MIN) / h.events, run: () => happen(n) });
    }
    at += 60 * MIN;
  }
  steps.sort((a, b) => a.at - b.at);

  await svc.start();
  await settled();
  for (const step of steps) {
    await until(step.at);
    await step.run();
  }
  await until(at + 5 * MIN);

  svc.dispose();
  heard.dispose();
  await sup.shutdown();
  await mcp.close();
  const [id] = store.agents.idsOfKind('orchestrator');
  const thread: AgentEvent[] = [];
  for (let from: Parameters<typeof store.events.thread>[0] = [{ agentId: id! }]; from.length; ) {
    const page = store.events.thread(from, 300);
    thread.push(...page.events);
    from = page.next;
  }
  // Pages come newest first.
  thread.reverse();
  const events = store.events.list(id!, { limit: 5_000 });
  store.close();
  return { events, report: contextReport(events), sent: said, messages: events.filter((e): e is Extract<AgentEvent, { type: 'user-text' }> => e.type === 'user-text'), wokeWith, important, renewals, warnings, thread, db };
}

const isNotice = (m: AgentEvent) => m.type === 'user-text' && (m.origin === 'oide' || m.notice !== undefined);
/** The person's words in what its CLI got (after its hello), without what oIDE put before them. */
const personWords = (r: Run) => r.messages.filter((m) => !isNotice(m)).map((m) => withoutOrchestratorChanges(m.text)).slice(1);
/** The first message of each new session. */
const openers = (r: Run) => r.events.flatMap((e, i) => (e.type === 'session-renewed' ? r.events.slice(i).filter((m): m is Run['messages'][number] => m.type === 'user-text').slice(0, 1) : []));
/** What each call of a tool was answered. */
const answersOf = (r: Run, tool: string) => {
  const ids = new Set(r.events.flatMap((e) => (e.type === 'tool-use' && e.name === tool ? [e.toolUseId] : [])));
  return r.events.flatMap((e) => (e.type === 'tool-result' && ids.has(e.toolUseId) ? [e.content] : []));
};

describe('two days with the orchestrator in one thread (ADR 0066)', () => {
  let after: Run;
  let control: Run;

  beforeAll(async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 8), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    after = await replay('after', { announceScope: 'needed', topics: true });
    vi.setSystemTime(Date.UTC(2026, 11, 21, 8));
    control = await replay('control', { announceScope: 'all', fullAnswers: true, renewal: { largeTokens: Infinity, hugeTokens: Infinity, topicTokens: Infinity, coldMs: Infinity } });
    vi.useRealTimers();
    if (process.env.OIDE_LONG_THREAD_DIR) {
      for (const { db } of [control, after]) writeFileSync(db.replace(/\.db$/, '.md'), spawnSync(process.execPath, ['--no-warnings', REPORT, '--db', db], { encoding: 'utf8' }).stdout);
    }
  }, 240_000);
  afterAll(() => void vi.useRealTimers());

  it('is one input for both runs: every request, every event, and every tool call answered', () => {
    for (const r of [after, control]) {
      expect(r.sent).toHaveLength(80);
      expect(new Set(r.sent).size).toBe(80);
      expect(r.important).toHaveLength(13);
      expect(r.warnings).toEqual([]);
      expect(r.events.filter((e) => e.type === 'tool-result' && (e.isError || e.content.includes('"ok":false')))).toEqual([]);
    }
    const tools = (r: Run) => r.events.flatMap((e) => (e.type === 'tool-use' && e.name !== 'mcp__oide__topic_set' ? [e.name] : []));
    expect(tools(after)).toEqual(tools(control));
    expect(tools(after).length).toBeGreaterThan(100);
  });

  it('keeps the context at 160,000 tokens at most, where it passes 250,000 without the parts', () => {
    expect(control.report.context.peak).toBeGreaterThan(250_000);
    expect(control.report.renewals).toBe(0);
    expect(after.report.context.peak).toBeLessThanOrEqual(160_000);
    // Not only smaller at its peak: every call reads less.
    expect(after.report.tokens.cacheRead).toBeLessThan(control.report.tokens.cacheRead / 3);
  });

  it('starts a turn for at most 40 of the 240 events, and tells each of the 13 that need a person once', () => {
    expect(control.wokeWith).toBe(240);
    expect(after.wokeWith).toBeLessThanOrEqual(40);
    expect(after.report.turns.notice).toBeLessThanOrEqual(40);
    // The notices of work it handed off, and of what needs the person; the rest it got with the person's words.
    expect(after.wokeWith).toBe(IMPORTANT.length + HANDED_OFF_EVENTS);
    const notices = after.messages.filter(isNotice).map((m) => withoutOrchestratorChanges(m.text));
    for (const what of after.important) expect(notices.filter((t) => t.includes(`"${what}"`)), what).toHaveLength(1);
  });

  it('gets every message of the person once and in order, over renewals in the middle of the work and one in the night', () => {
    expect(after.renewals).toEqual([
      { reason: 'large', ok: true },
      { reason: 'cold', ok: true },
      { reason: 'large', ok: true },
    ]);
    expect(after.report.renewals).toBe(3);
    expect(personWords(after)).toEqual(after.sent);
    expect(personWords(control)).toEqual(after.sent);
  });

  it('opens each new session with the note, once: "Yes, do that." comes with the question it answers', () => {
    const opened = openers(after);
    expect(opened).toHaveLength(3);
    for (const m of opened) expect(m.text.startsWith(ORCHESTRATOR_HANDOVER_START)).toBe(true);
    expect(after.messages.filter((m) => m.text.includes(ORCHESTRATOR_HANDOVER_START))).toEqual(opened);
    // After the night.
    const yes = opened[1]!;
    expect(yes.text.endsWith(`\n\n${YES}`)).toBe(true);
    expect(yes.text).toContain(`You: ${QUESTION}`);
  });

  it('finds what was decided in an earlier session', () => {
    const asked = after.messages.findIndex((m) => m.text.endsWith(LOOK_UP));
    expect(asked).toBeGreaterThan(after.messages.indexOf(openers(after)[1]!));
    const [found] = answersOf(after, 'mcp__oide__thread_search');
    expect(found).toContain(DECISION);
  });

  it('is one thread with no gap for the person, and nothing in it about a new session', () => {
    // Read as the panel reads it, page by page.
    expect(after.thread).toEqual(after.events);
    expect(new Set(after.thread.map((e) => e.agentId)).size).toBe(1);
    expect(after.thread.map((e) => e.seq)).toEqual(after.thread.map((_, i) => after.thread[0]!.seq + i));
    const lines = transcriptLines(after.thread);
    const texts = (kind: 'person' | 'reply') => lines.flatMap((l) => (l.kind === kind ? [transcriptLineText(l)] : []));
    expect(texts('person')).toEqual(after.sent);
    // An answer to each request, and a line for each notice it told the person about.
    expect(texts('reply').filter((t) => t.startsWith('Done, step') || t === QUESTION)).toHaveLength(80);
    expect(texts('reply')).toHaveLength(80 + after.report.turns.notice);
    expect(lines.map(transcriptLineText).filter((t) => t.includes('[Sent by oIDE]') || /new session|renewed/i.test(t))).toEqual([]);
  });
});
