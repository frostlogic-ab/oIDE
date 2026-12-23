import { commandLabel, type AgentSummary } from './agent.js';
import type { ArtifactFolders } from './artifacts.js';
import type { CommandInput, CommandName, CommandOutput } from './ipc.js';
import type { Settings } from './settings.js';

/**
 * Short answers (wiki orchestrator.md › Every command): what `oide_invoke` answers the orchestrator for the commands
 * whose whole output is large and mostly unused. The command runs and answers the window as always; only the text the
 * orchestrator's model reads is short. Each short answer says in `short` what it leaves out and how to get it:
 * `full: true` on a command that reads, a read for one that changed something (it must not run twice).
 */

/** What a short answer may need besides the command's own input and output. */
export interface ShortAnswerContext {
  /** `artifacts.folders`, for `artifacts.list` (an artifact's meta does not name its folder). Unset: not read. */
  folders?: ArtifactFolders;
}

type ShortAnswer<C extends CommandName> = (output: CommandOutput<C>, input: CommandInput<C>, ctx: ShortAnswerContext) => Record<string, unknown>;

/** Characters of what an agent waits for (its own text, or the CLI's error). */
const WAITS_FOR_MAX = 200;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** What an agent waits for, in one line: its prompt or question, its running commands, the plan limit or its error. */
export function agentWaitsFor(a: AgentSummary): string | undefined {
  if (a.pendingPermission) return cut(a.pendingPermission.summary, WAITS_FOR_MAX);
  if (a.status === 'waiting-on-job') {
    const labels = a.backgroundCommands.filter((c) => c.status === 'running').map((c) => commandLabel(c));
    return labels.length ? cut(labels.join(', '), WAITS_FOR_MAX) : undefined;
  }
  if (a.status === 'rate-limited') return a.rateLimitResetAt ? `the plan limit, until ${new Date(a.rateLimitResetAt).toISOString()}` : 'the plan limit';
  if (a.status === 'error' && a.error) return cut(a.error, WAITS_FOR_MAX);
  return undefined;
}

function shortAgent(a: AgentSummary) {
  const waitsFor = agentWaitsFor(a);
  return { id: a.id, title: a.title, status: a.status, projectId: a.projectId, ...(waitsFor ? { waitsFor } : {}) };
}

/** Folder id → its path of names (`Plans/Login`). A parent that is missing, or a loop, ends the path. */
function folderPaths({ folders }: ArtifactFolders): (id: string) => string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  return (id) => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let at = byId.get(id); at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      seen.add(at.id);
      names.unshift(at.name);
    }
    return names.join('/');
  };
}

/** Every setting's name, not its value: the top-level sections and their keys (a section that is one plain value shows it). */
function settingsOutline(settings: Settings): Record<string, unknown> {
  return Object.fromEntries(Object.entries(settings).map(([key, v]) => [key, Array.isArray(v) ? `${v.length} items` : v && typeof v === 'object' ? Object.keys(v) : v]));
}

/** Command → its short answer. A command that is not here answers its whole output. */
export const ORCHESTRATOR_SHORT_ANSWERS: { readonly [C in CommandName]?: ShortAnswer<C> } = {
  'artifacts.boardApply': ({ meta, board, results, approved, closed }) => {
    const touched = new Set(results.map((r) => r.cardId));
    const column = new Map(board.columns.map((c) => [c.id, c.name]));
    return {
      id: meta.id,
      title: meta.title,
      version: meta.version,
      results,
      ...(approved ? { approved } : {}),
      ...(closed ? { closed } : {}),
      cards: board.cards.filter((c) => touched.has(c.id)).map((c) => ({ id: c.id, title: c.title, column: column.get(c.column) ?? c.column })),
      short: 'Done. Only the cards this batch touched; read the board with board_read. Never run a batch again to see more (full: true on the first call answers the whole board).',
    };
  },
  'agents.list': (agents) => ({ agents: agents.map(shortAgent), short: 'Model, branch, usage, review and messages left out: agent_read reads one agent, full: true answers everything.' }),
  'agents.spawn': (agents) => ({ agents: agents.map(shortAgent), short: 'Started. agent_read reads one agent. Never spawn again to see more (full: true on the first call answers everything).' }),
  'extensions.index': (entries) => ({
    extensions: entries.map((e) => ({ name: e.name, version: e.versions[0]?.version })),
    short: 'Newest versions; descriptions, publishers and tools left out: full: true answers everything.',
  }),
  'extensions.installed': (extensions) => ({
    extensions: extensions.map((e) => ({
      id: e.id,
      name: e.name,
      version: e.version,
      on: e.enabledGlobally,
      // On for every project but these, or off but for these.
      ...(e.enabledGlobally && e.disabledProjects.length ? { offIn: e.disabledProjects } : {}),
      ...(!e.enabledGlobally && e.enabledProjects.length ? { onIn: e.enabledProjects } : {}),
    })),
    short: 'on: for every project (offIn, onIn: the project ids that differ). Manifests, tools and paths left out: full: true answers everything. Errors: extensions.statuses.',
  }),
  'artifacts.list': (artifacts, _input, { folders }) => {
    const pathOf = folders && folderPaths(folders);
    return {
      artifacts: artifacts.map((a) => {
        const folderId = folders && Object.hasOwn(folders.placement, a.id) ? folders.placement[a.id] : undefined;
        return { id: a.id, title: a.title, kind: a.kind, ...(pathOf ? { folder: folderId ? pathOf(folderId) : '' } : {}), version: a.version };
      }),
      short: 'folder "" is the top level. Project, dates, files and links left out: full: true answers everything.',
    };
  },
  'settings.get': (settings) => ({
    sections: settingsOutline(settings),
    short: 'Names only, no values: call again with path beside command (such as "agents.autopilot") for the values of one part, or full: true for every setting.',
  }),
};

/** True when `oide_invoke` answers this command in short unless it asks for `full`. */
export function hasShortAnswer(command: CommandName): boolean {
  return Object.hasOwn(ORCHESTRATOR_SHORT_ANSWERS, command);
}

/** A command's short answer, or its output as it is when the command has none. */
export function orchestratorShortAnswer<C extends CommandName>(command: C, output: CommandOutput<C>, input: CommandInput<C>, ctx: ShortAnswerContext = {}): unknown {
  const short = hasShortAnswer(command) ? (ORCHESTRATOR_SHORT_ANSWERS[command] as ShortAnswer<C> | undefined) : undefined;
  return short ? short(output, input, ctx) : output;
}

/**
 * `settings.get` with a `path` (`agents.autopilot`): only that part. A path with no value there is not an error: an
 * optional setting may simply not be set, so the answer says so and names what is set beside it.
 */
export function settingsAtPath(settings: Settings, path: string): Record<string, unknown> {
  let at: unknown = settings;
  let reached = '';
  for (const key of path.split('.')) {
    if (!at || typeof at !== 'object' || !Object.hasOwn(at, key) || (at as Record<string, unknown>)[key] === undefined) {
      const keys = at && typeof at === 'object' ? Object.keys(at) : [];
      return { path, value: null, note: `Nothing is set at ${path}: the setting is not set, or there is none by that name. ${reached || 'The top level'} has: ${keys.join(', ') || 'no parts'}.` };
    }
    at = (at as Record<string, unknown>)[key];
    reached = reached ? `${reached}.${key}` : key;
  }
  return { path, value: at };
}
