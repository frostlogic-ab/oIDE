import { create } from 'zustand';
import type { ContextChip, LineNode, UsageRange } from '@oide/protocol';
import type { SetupPage } from '../lib/setup/steps';

/**
 * Typed in-app router. No URLs: a screen id plus typed params, with a back/forward history
 * (Alt+Left / Alt+Right). Screens live in src/renderer/src/screens/<Name>/index.tsx and are
 * listed in screens/registry.tsx.
 */
export interface ScreenParams {
  wall: Record<string, never>;
  /** `commandId`: one of the agent's background commands open in the main pane (`BackgroundCommandInfo.id`). */
  focus: { agentId: string; subagentId?: string; commandId?: string };
  /**
   * `context`: chips to pre-fill (Artifacts › Give to an agent passes the artifact). `card`: the board
   * card the agent is started from (Start an agent): the new agents are linked to it on the board.
   */
  spawn: { projectId?: string; goal?: string; context?: ContextChip[]; card?: { boardId: string; cardId: string } };
  'source-control': Record<string, never>;
  /** `add`: the form for a new entry is open (setup's Vault step), once the Vault is unlocked. Consumed on arrival. */
  vault: { add?: true };
  /**
   * The Autopilot line as a graph: `node` the selected stage (the inspector shows it), `edge` a selected send-back
   * edge (`checks-build`) instead of a stage, `tab` the inspector's tab, `range` past runs' range (7 days when
   * absent), `by: 'any'` runs anyone started, not only Autopilot's. Runs tab: `through` lists the runs that reached a
   * stage, `took` those that took an edge (its id), `runId` the run traced on the line (an agent id; selecting one
   * pushes the route, so Back and Forward step through runs). Changes tab: `change` the setting change compared before
   * and after (`changeKey`: its time and setting, and project).
   */
  autopilot: { node?: LineNode; edge?: string; tab?: 'overview' | 'runs' | 'changes'; range?: UsageRange; by?: 'any'; through?: LineNode; took?: string; runId?: string; change?: string };
  /** `path`: a changed file to open on (Focus > Inspector rows); falls back to the first file if it is not in the diff. */
  review: { agentId: string; path?: string };
  files: { root?: string; path?: string; line?: number };
  /**
   * `open`: the artifact's Viewer is open (not only its card selected). It stays in the route while the
   * Viewer is open, so Back and Forward return to it; `navigate` puts the artifact's grid before it
   * (`historyStepsFor`). `cardId`: with `open`, the board opens on that card (a design's "On cards" link).
   * `folderId`: the folder the grid shows (ADR 0053); each folder stepped into is a `navigate`, so Back and Forward
   * step through folders, and an open artifact keeps it so closing returns there. Absent: the selected artifact's
   * folder, else the root (screen-artifacts.md › Folders).
   */
  artifacts: { artifactId?: string; open?: boolean; cardId?: string; folderId?: string };
  marketplace: { extension?: string };
  /**
   * `anchor`: a block of the section to scroll to and focus (`settingsAnchorId`), with `projectId` for a
   * project's own block (Settings › Projects, Permissions' project picker). `extension`: the same for one extension's
   * block of Settings › Extensions, by package name. Consumed on arrival. `from`: where Settings › Projects offers to go
   * back to; it stays after arrival, until another section opens.
   */
  settings: { section?: string; anchor?: SettingsAnchor; projectId?: string; extension?: string; from?: SettingsFrom };
  /** Usage stats (status bar › Tokens today); `range` defaults to 7 days. */
  usage: { range?: UsageRange };
  /** A full-screen extension panel (`contributes.panels` with `location: "screen"`). */
  extension: { extension: string; panelId: string };
  /** First-run setup (ADR 0070), which fills the window. Without `step` it goes to the first one that is not done. */
  setup: { step?: SetupPage };
}

export type ScreenId = keyof ScreenParams;

/** Where a person came to a project's settings from: first-run setup, or a board. */
export type SettingsFrom = 'setup' | { boardId: string };

/** Blocks of Settings another screen can open on (the Autopilot readiness panel's actions, the orchestrator panel's "Bypass on", a queued agent's and an Autopilot hold's "Change the limit"). */
export type SettingsAnchor = 'project' | 'project-setup' | 'checks' | 'setup' | 'landing' | 'keep-both' | 'leftovers' | 'verify' | 'autopilot' | 'human-paths' | 'agent-landing' | 'max-running' | 'usage-ceiling' | 'starts-per-day' | 'review-wip' | 'gate-reserve' | 'orchestrator-approvals';

/** Blocks Settings shows once per project (Settings › Projects); the others are once per screen. */
const PER_PROJECT_ANCHORS: ReadonlySet<SettingsAnchor> = new Set(['project', 'project-setup', 'checks', 'setup', 'landing', 'keep-both', 'leftovers']);

/** The DOM id of a Settings block: `settings-checks-<projectId>` for a project's own block, else `settings-verify`. */
export function settingsAnchorId(anchor: SettingsAnchor, projectId?: string): string {
  return projectId && PER_PROJECT_ANCHORS.has(anchor) ? `settings-${anchor}-${projectId}` : `settings-${anchor}`;
}

/** The DOM id of an extension's block in Settings › Extensions. */
export const extensionSettingsId = (extension: string): string => `settings-ext-${extension}`;

export type Route = { [K in ScreenId]: { screen: K; params: ScreenParams[K] } }[ScreenId];

export const SCREEN_IDS: ScreenId[] = ['wall', 'focus', 'spawn', 'source-control', 'vault', 'autopilot', 'review', 'files', 'artifacts', 'marketplace', 'settings', 'usage', 'extension', 'setup'];

interface RouterState {
  route: Route;
  back: Route[];
  forward: Route[];
  navigate<K extends ScreenId>(screen: K, ...params: ScreenParams[K] extends Record<string, never> ? [] | [ScreenParams[K]] : [ScreenParams[K]]): void;
  /** Replace the current route without adding history (e.g. J/K moving between agents in Focus). */
  replace<K extends ScreenId>(screen: K, ...params: ScreenParams[K] extends Record<string, never> ? [] | [ScreenParams[K]] : [ScreenParams[K]]): void;
  goBack(): void;
  goForward(): void;
}

const MAX_HISTORY = 50;

function sameRoute(a: Route, b: Route): boolean {
  return a.screen === b.screen && JSON.stringify(a.params) === JSON.stringify(b.params);
}

/** The Artifacts grid (in `folderId`, if given) with this artifact's card selected (what an open Viewer closes to). */
export function artifactGrid(artifactId: string | undefined, folderId?: string): { screen: 'artifacts'; params: ScreenParams['artifacts'] } {
  return { screen: 'artifacts', params: { ...(artifactId ? { artifactId } : {}), ...(folderId ? { folderId } : {}) } };
}

/** An Artifacts route with an artifact's Viewer open. */
export function isOpenArtifact(r: Route): r is { screen: 'artifacts'; params: ScreenParams['artifacts'] & { artifactId: string; open: true } } {
  return r.screen === 'artifacts' && r.params.open === true && Boolean(r.params.artifactId);
}

/**
 * What `navigate` adds to the back stack when leaving `from` for `to`. Opening an artifact's Viewer is a
 * step after that artifact's grid, so Back from the Viewer shows the grid with its card selected and a
 * second Back the screen before: from the grid itself (another card selected) the grid entry is that
 * artifact's; from elsewhere (the Wall, Focus, another open artifact) the grid is put in between.
 */
export function historyStepsFor(from: Route, to: Route): Route[] {
  if (!isOpenArtifact(to)) return [from];
  const grid = artifactGrid(to.params.artifactId, to.params.folderId);
  if (from.screen !== 'artifacts') return [from, grid];
  if (from.params.artifactId === to.params.artifactId && from.params.folderId === to.params.folderId) return [from];
  return from.params.open ? [from, grid] : [grid];
}

export const useRouter = create<RouterState>()((set, get) => ({
  route: { screen: 'wall', params: {} },
  back: [],
  forward: [],
  navigate: (screen, ...rest) => {
    const next = { screen, params: rest[0] ?? {} } as Route;
    const { route, back } = get();
    if (sameRoute(route, next)) return;
    set({ route: next, back: [...back, ...historyStepsFor(route, next)].slice(-MAX_HISTORY), forward: [] });
  },
  replace: (screen, ...rest) => {
    set({ route: { screen, params: rest[0] ?? {} } as Route });
  },
  goBack: () => {
    const { route, back, forward } = get();
    const prev = back[back.length - 1];
    if (!prev) return;
    set({ route: prev, back: back.slice(0, -1), forward: [route, ...forward].slice(0, MAX_HISTORY) });
  },
  goForward: () => {
    const { route, back, forward } = get();
    const next = forward[0];
    if (!next) return;
    set({ route: next, back: [...back, route].slice(-MAX_HISTORY), forward: forward.slice(1) });
  },
}));

/** Non-hook helper for commands and keymap handlers. */
export const navigate: RouterState['navigate'] = (...args) => useRouter.getState().navigate(...args);

/**
 * Close an open artifact's Viewer to the grid with its card selected: a step Back when the step before is
 * that grid (as `navigate` makes it), so Forward reopens the Viewer; otherwise (a route set with `replace`)
 * the grid replaces the route.
 */
export function closeArtifactViewer(): void {
  const { route, back, goBack, replace } = useRouter.getState();
  if (route.screen !== 'artifacts' || !route.params.open) return;
  const grid = artifactGrid(route.params.artifactId, route.params.folderId);
  const prev = back[back.length - 1];
  if (prev && sameRoute(prev, grid)) goBack();
  else replace('artifacts', grid.params);
}
