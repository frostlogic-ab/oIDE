import { autopilotRequestOf, isArtifactConversation, UI_PER_PROJECT_ANCHORS, UI_SETTINGS_ANCHOR_SECTION, type AgentKind, type LineRunStarter, type UsageRange, type AgentPurpose, type UiOpenInput, type UiOpenOutcome, type UiOpenRequest, type UiOpenResult, type UiOpenTarget } from '@oide/protocol';

/**
 * The orchestrator's `ui_open` (ADR 0059, wiki orchestrator.md › Showing the person something): main checks every
 * id against live state, then the window the user used last opens it with its router (`ui.open`). The MCP server
 * has already refused any agent but the orchestrator and parsed the input (`UiOpenInput`).
 */
export interface UiOpenDeps {
  /** A live agent (on the Wall, or an artifact's conversation); undefined when unknown or archived. */
  agent(id: string): { kind?: AgentKind | undefined; artifactId?: string | undefined; purpose?: AgentPurpose | undefined } | undefined;
  /** Whether an artifact with this id exists. */
  artifactExists(id: string): boolean;
  /** Whether this board belongs to a project (a board with none has no Autopilot, so no readiness panel). */
  boardHasProject(id: string): boolean;
  /** The card ids of a board artifact; undefined when it is not a board oIDE knows. */
  boardCards(id: string): Promise<string[] | undefined>;
  projectExists(id: string): boolean;
  /** A past run on the Autopilot line (an agent id) in the range, anyone's: its project and starter; undefined when none. */
  autopilotRun?(id: string, range: UsageRange): { projectId: string; startedBy: LineRunStarter } | undefined;
  /** Drive or background: the reason the window must stay (background mode, or the person has it), else undefined. */
  refuse?(): string | undefined;
  /** Bring the window the user used last forward and send it the request; false when no window is open. */
  show(request: UiOpenRequest): boolean;
  /** Telemetry: the target kind and outcome only, never an id. */
  track?(target: UiOpenTarget, outcome: UiOpenOutcome): void;
}

type Resolved = { request: UiOpenRequest } | { reason: string };

async function resolve(deps: UiOpenDeps, input: UiOpenInput): Promise<Resolved> {
  switch (input.target) {
    case 'screen':
      return { request: { to: 'screen', screen: input.id } };
    case 'artifact':
      return deps.artifactExists(input.id) ? { request: { to: 'artifact', artifactId: input.id } } : { reason: 'No artifact with that id. Find it with artifacts_list.' };
    case 'card': {
      const cards = await deps.boardCards(input.boardId);
      if (!cards) return { reason: 'No board with that id. Find it with artifacts_list (kind board).' };
      if (!cards.includes(input.id)) return { reason: 'That board has no card with that id. Find it with board_read.' };
      return { request: { to: 'artifact', artifactId: input.boardId, cardId: input.id } };
    }
    case 'agent': {
      const a = deps.agent(input.id);
      if (!a) return { reason: 'No live agent with that id (it may be archived or removed).' };
      if (a.kind === 'orchestrator') return { reason: 'The orchestrator has no screen of its own: its chat is behind the top bar button.' };
      return { request: { to: 'agent', agentId: input.id, ...(a.artifactId && isArtifactConversation(a) ? { artifactId: a.artifactId } : {}) } };
    }
    case 'settings': {
      const home = input.anchor ? UI_SETTINGS_ANCHOR_SECTION[input.anchor] : undefined;
      if (home && input.section && input.section !== home) return { reason: `The ${input.anchor} block is in the ${home} section, not ${input.section}.` };
      if (input.projectId && !deps.projectExists(input.projectId)) return { reason: 'No open project with that id.' };
      if (input.anchor && UI_PER_PROJECT_ANCHORS.has(input.anchor) && !input.projectId) return { reason: `The ${input.anchor} block is per project: give projectId.` };
      const section = input.section ?? home;
      return { request: { to: 'settings', ...(section ? { section } : {}), ...(input.anchor ? { anchor: input.anchor } : {}), ...(input.projectId ? { projectId: input.projectId } : {}) } };
    }
    case 'autopilot': {
      // The schema checked the stage and edge names (`LineNode`, the send-back edges); the ids are checked here.
      const { mode: _m, target: _t, ...where } = input;
      if (where.node && where.edge) return { reason: 'Give a stage (node) or a send-back edge, not both.' };
      if (where.projectId && !deps.projectExists(where.projectId)) return { reason: 'No open project with that id.' };
      if (!where.runId) return { request: autopilotRequestOf(where) };
      if (where.tab === 'overview') return { reason: 'A run opens on the Runs tab: leave tab out, or pass runs.' };
      const range = where.range ?? '7d';
      const run = deps.autopilotRun?.(where.runId, range);
      if (!run) return { reason: `No run on the Autopilot line with that id in the range ${range}. Find it with autopilot.runs, or pass a longer range.` };
      if (where.projectId && run.projectId !== where.projectId) return { reason: 'That run is in another project.' };
      // The run shows with its own project in scope, and among anyone's runs when Autopilot did not start it.
      return { request: autopilotRequestOf({ ...where, projectId: run.projectId }, run.startedBy === 'autopilot' ? undefined : 'any') };
    }
    case 'readiness':
      if (!(await deps.boardCards(input.id))) return { reason: 'No board with that id. Find it with artifacts_list (kind board).' };
      if (!deps.boardHasProject(input.id)) return { reason: 'That board belongs to no project, so Autopilot cannot run on it.' };
      return { request: { to: 'artifact', artifactId: input.id, readiness: true } };
  }
}

export async function uiOpen(deps: UiOpenDeps, input: UiOpenInput): Promise<UiOpenResult> {
  const r = await resolve(deps, input);
  const stay = 'reason' in r ? undefined : deps.refuse?.();
  if (stay) {
    deps.track?.(input.target, 'refused');
    return { ok: false, reason: stay };
  }
  if ('reason' in r) {
    deps.track?.(input.target, 'refused');
    return { ok: false, reason: r.reason };
  }
  if (!deps.show(r.request)) {
    deps.track?.(input.target, 'no-window');
    return { ok: false, reason: 'No oIDE window is open to show it in.' };
  }
  deps.track?.(input.target, 'opened');
  return { ok: true };
}
