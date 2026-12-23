import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentSummary } from './agent.js';
import { applyBoardOps, defaultBoard, type BoardOp } from './board.js';
import { InstalledExtension, MarketplaceEntry } from './extensions.js';
import { Commands, type CommandInput, type CommandName, type CommandOutput } from './ipc.js';
import { agentWaitsFor, hasShortAnswer, ORCHESTRATOR_SHORT_ANSWERS, orchestratorShortAnswer, settingsAtPath, type ShortAnswerContext } from './orchestrator-short-answers.js';
import { Settings } from './settings.js';

const uuid = (n: number) => `39721d3a-2a31-4b10-91a8-${String(n).padStart(12, '0')}`;
const AT = 1_766_500_000_000;

/** The short answer of an output the command's own schema accepts, and its share of the full JSON. */
function shorten<C extends CommandName>(command: C, output: CommandOutput<C>, input: CommandInput<C>, ctx?: ShortAnswerContext) {
  const full = Commands[command].output.parse(output) as CommandOutput<C>;
  const short = orchestratorShortAnswer(command, full, input, ctx) as Record<string, unknown>;
  return { short, share: JSON.stringify(short).length / JSON.stringify(full).length };
}

/** An agent as the Wall holds it in the middle of its work. */
function agent(n: number, extra: Record<string, unknown> = {}): AgentSummary {
  const id = `agt-${uuid(n)}`;
  return AgentSummary.parse({
    id,
    projectId: uuid(900),
    title: `Keep the review queue in order, part ${n}`,
    status: 'running',
    mode: 'auto',
    model: 'claude-opus-5-6',
    sessionId: uuid(n + 100),
    branch: `oide/keep-the-review-queue-in-order-${n}`,
    worktreePath: `C:\\Users\\me\\AppData\\Roaming\\oIDE\\worktrees\\${uuid(900)}\\keep-the-review-queue-in-order-${n}`,
    baseRef: 'main',
    workIn: 'worktree-from-main',
    autopilot: undefined,
    activity: ['Read src/review/queue.ts', 'Edit src/review/queue.ts', 'Run pnpm vitest run src/review/queue.test.ts'],
    contextUsed: 84_000,
    usage: { input: 1200, output: 18_000, cacheRead: 2_400_000, cacheCreation: 90_000 },
    diff: { files: 6, additions: 210, deletions: 48 },
    todos: [{ content: 'Sort by the oldest submit', status: 'completed' }, { content: 'Add the test', status: 'in_progress', activeForm: 'Adding the test' }],
    lastMessage: 'The queue now sorts by the oldest submit first. I am adding a test for two agents that submit in the same second, then I run the checks.',
    createdAt: AT,
    updatedAt: AT,
    ...extra,
  });
}

function board(cards: number) {
  let n = 0;
  const newId = (p: string) => `${p}_${(++n).toString(36).padStart(9, '0')}`;
  const columns = ['Proposed', 'Approved', 'In progress', 'In review', 'Shipped'];
  const ops = Array.from({ length: cards }, (_, i): BoardOp => ({ op: 'add_card', title: `Card number ${i} with a normal title`, column: columns[i % columns.length]!, body: `## Why\n\nPeople lose their place.\n\n## Acceptance criteria\n\n- [ ] It keeps the place ${i}.`, props: { Priority: 'P2', Effort: 'M' } }));
  return { board: applyBoardOps(defaultBoard(newId), ops, { author: 'user', newId, now: () => AT }).board, newId };
}
const boardMeta = { id: uuid(1), slug: 'backlog', title: 'Backlog', kind: 'board' as const, projectId: uuid(900), location: 'app-data' as const, version: 3144, entry: 'board.json', fileCount: 1, createdAt: AT, updatedAt: AT };

describe('artifacts.boardApply in short', () => {
  it('80 cards: only the card the batch touched, at most a fifth', () => {
    const start = board(80);
    const cardId = start.board.cards.find((c) => c.title.startsWith('Card number 7 '))!.id;
    const ops: BoardOp[] = [{ op: 'move_card', cardId, column: 'Approved' }];
    const out = applyBoardOps(start.board, ops, { author: 'user', newId: start.newId, now: () => AT });
    const closed = [{ cardId, cardTitle: 'x', how: 'moved' as const, agents: [] }];
    const { short, share } = shorten('artifacts.boardApply', { meta: boardMeta, board: out.board, results: out.results, approved: [cardId], closed }, { id: uuid(1), ops });
    expect(share).toBeLessThanOrEqual(0.2);
    expect(short).toMatchObject({ id: uuid(1), title: 'Backlog', version: 3144, results: out.results, approved: [cardId], closed });
    expect(short.cards).toEqual([{ id: cardId, title: 'Card number 7 with a normal title', column: 'Approved' }]);
    // It changed the board: it must not be run again just to read more.
    expect(short.short).toMatch(/board_read.*Never run a batch again.*full: true/);
  });

  it('a batch on columns names no card, and leaves approved and closed out when the output has none', () => {
    const start = board(3);
    const ops: BoardOp[] = [{ op: 'add_column', name: 'Later' }];
    const out = applyBoardOps(start.board, ops, { author: 'user', newId: start.newId });
    const { short } = shorten('artifacts.boardApply', { meta: boardMeta, board: out.board, results: out.results }, { id: uuid(1), ops });
    expect(Object.keys(short)).toEqual(['id', 'title', 'version', 'results', 'cards', 'short']);
    expect(short.cards).toEqual([]);
  });
});

describe('agents.list and agents.spawn in short', () => {
  const asks = { requestId: 'r', agentId: 'a', toolName: 'Bash', input: { command: 'pnpm publish' }, summary: 'Run pnpm publish', createdAt: AT };

  it('40 agents: id, title, status, project and what each waits for, at most a fifth', () => {
    const agents = Array.from({ length: 40 }, (_, i) => agent(i, i % 4 === 0 ? { status: 'needs-permission', pendingPermission: asks } : {}));
    for (const command of ['agents.list', 'agents.spawn'] as const) {
      const { short, share } = shorten(command, agents, undefined as never);
      expect(share, command).toBeLessThanOrEqual(0.2);
      const list = short.agents as unknown[];
      expect(list).toHaveLength(40);
      expect(list[0]).toEqual({ id: agents[0]!.id, title: agents[0]!.title, status: 'needs-permission', projectId: uuid(900), waitsFor: 'Run pnpm publish' });
      expect(list[1]).toEqual({ id: agents[1]!.id, title: agents[1]!.title, status: 'running', projectId: uuid(900) });
      expect(short.short).toContain('full: true');
    }
  });

  it('says what an agent waits for: a prompt, its commands, the plan limit, its error', () => {
    const command = { id: 'c', agentId: 'a', toolUseId: 't', command: 'pnpm e2e', status: 'running', startedAt: AT };
    expect(agentWaitsFor(agent(1, { status: 'waiting-on-job', backgroundCommands: [command, { ...command, id: 'd', command: 'done one', status: 'done' }] }))).toBe('pnpm e2e');
    expect(agentWaitsFor(agent(1, { status: 'rate-limited', rateLimitResetAt: AT }))).toBe(`the plan limit, until ${new Date(AT).toISOString()}`);
    expect(agentWaitsFor(agent(1, { status: 'error', error: 'x'.repeat(900) }))).toHaveLength(200);
    expect(agentWaitsFor(agent(1))).toBeUndefined();
  });
});

describe('extensions.index and extensions.installed in short', () => {
  // The manifests of oIDE's own extensions.
  const dir = fileURLToPath(new URL('../../../extensions/', import.meta.url));
  const manifests = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => JSON.parse(readFileSync(`${dir}${d.name}/package.json`, 'utf8')) as { name: string; version: string; description?: string; oide: { displayName: string } });

  it('30 installed: id, name, version and on or off, at most a fifth', () => {
    const list = Array.from({ length: 30 }, (_, i) => {
      const manifest = manifests[i % manifests.length]!;
      const state = i === 0 ? { enabledGlobally: true, disabledProjects: ['p1'] } : i === 1 ? { enabledProjects: ['p2'] } : {};
      return InstalledExtension.parse({ id: `ext-${i}`, name: manifest.name, version: manifest.version, displayName: manifest.oide.displayName, source: 'builtin', path: `C:\\Program Files\\oIDE\\resources\\extensions\\${i}`, manifest, ...state });
    });
    const { short, share } = shorten('extensions.installed', list, undefined as never);
    expect(share).toBeLessThanOrEqual(0.2);
    const rows = short.extensions as unknown[];
    expect(rows).toHaveLength(30);
    expect(rows.slice(0, 3)).toEqual([
      { id: 'ext-0', name: list[0]!.name, version: list[0]!.version, on: true, offIn: ['p1'] },
      { id: 'ext-1', name: list[1]!.name, version: list[1]!.version, on: false, onIn: ['p2'] },
      { id: 'ext-2', name: list[2]!.name, version: list[2]!.version, on: false },
    ]);
    expect(short.short).toContain('full: true');
  });

  it('30 in the marketplace: name and newest version, at most a fifth', () => {
    const version = (v: string, i: number) => ({ version: v, tarball: `https://registry.npmjs.org/oide-ext-${i}/-/oide-ext-${i}-${v}.tgz`, integrity: `sha512-${'q'.repeat(86)}==`, engine: '>=1.0.0', tools: [{ name: 'lint_files', risk: 'read' as const, description: 'Lint the files the agent changed.' }] });
    const list = Array.from({ length: 30 }, (_, i) =>
      MarketplaceEntry.parse({ name: `oide-ext-${i}`, displayName: `Extension ${i}`, publisher: 'someone', description: 'Lints the files an agent changed and shows the result in Review.', categories: ['quality'], repository: `https://github.com/someone/oide-ext-${i}`, versions: [version('1.2.0', i), version('1.1.0', i)] }),
    );
    const { short, share } = shorten('extensions.index', list, { refresh: false });
    expect(share).toBeLessThanOrEqual(0.2);
    expect(short.extensions).toHaveLength(30);
    expect((short.extensions as unknown[])[0]).toEqual({ name: 'oide-ext-0', version: '1.2.0' });
    expect(short.short).toContain('full: true');
  });
});

describe('artifacts.list in short', () => {
  const list = [boardMeta, { ...boardMeta, id: uuid(2), kind: 'design' as const, title: 'Login' }];
  const folders = { folders: [{ id: 'f1', name: 'Plans', createdAt: 1 }, { id: 'f2', name: 'Web', parentId: 'f1', createdAt: 1 }], placement: { [uuid(2)]: 'f2' } };

  it('id, title, kind, folder by name and version', () => {
    const { short, share } = shorten('artifacts.list', Array.from({ length: 20 }, () => list).flat(), {}, { folders });
    expect((short.artifacts as unknown[]).slice(0, 2)).toEqual([
      { id: uuid(1), title: 'Backlog', kind: 'board', folder: '', version: 3144 },
      { id: uuid(2), title: 'Login', kind: 'design', folder: 'Plans/Web', version: 3144 },
    ]);
    // An artifact's meta is mostly what the short answer must keep (its id and title), so it saves about half, not four fifths.
    expect(share).toBeLessThan(0.5);
  });

  it('names no folder when the folders could not be read, and a loop of folders ends', () => {
    expect((shorten('artifacts.list', list, {}).short.artifacts as unknown[])[1]).not.toHaveProperty('folder');
    const loop = { folders: [{ id: 'f1', name: 'A', parentId: 'f2', createdAt: 1 }, { id: 'f2', name: 'B', parentId: 'f1', createdAt: 1 }], placement: { [uuid(2)]: 'f1' } };
    expect((shorten('artifacts.list', list, {}, { folders: loop }).short.artifacts as unknown[])[1]).toMatchObject({ folder: 'B/A' });
  });
});

describe('settings.get in short', () => {
  const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} });

  it('names the sections and their keys, no values', () => {
    const { short } = shorten('settings.get', settings, undefined as never);
    const sections = short.sections as Record<string, unknown>;
    expect(Object.keys(sections)).toEqual(Object.keys(settings));
    expect(sections.agents).toEqual(expect.arrayContaining(['maxRunning', 'autopilot', 'landing']));
    expect(short.short).toMatch(/path.*full: true/);
  });

  it('with a path, only that part; nothing set there is said, not failed', () => {
    expect(settingsAtPath(settings, 'agents.maxRunning')).toEqual({ path: 'agents.maxRunning', value: 3 });
    expect(settingsAtPath(settings, 'agents.autopilot')).toEqual({ path: 'agents.autopilot', value: settings.agents.autopilot });
    const none = settingsAtPath(settings, 'agents.nope');
    expect(none.value).toBeNull();
    expect(none.note).toMatch(/Nothing is set at agents\.nope.*agents has: .*maxRunning/);
    expect(settingsAtPath(settings, 'constructor').note).toMatch(/The top level has: claude/);
    expect(settingsAtPath(settings, 'agents.maxRunning.x').value).toBeNull();
  });
});

describe('ORCHESTRATOR_SHORT_ANSWERS', () => {
  it('names registered commands only; any other command answers its output as it is', () => {
    for (const name of Object.keys(ORCHESTRATOR_SHORT_ANSWERS)) expect(Object.hasOwn(Commands, name), name).toBe(true);
    expect(hasShortAnswer('git.mergeLocal')).toBe(false);
    const out = { ok: true };
    expect(orchestratorShortAnswer('git.mergeLocal', out as never, {} as never)).toBe(out);
  });
});
