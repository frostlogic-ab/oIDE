import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  AGENT_PROVIDER_LABELS,
  artifactConversationCapMessage,
  BOARD_PLAN_DESIGN_CHANGES_INLINE,
  boardPlanBrief,
  boardProposedTriageBrief,
  boardTriageBrief,
  boardTriageRoundMessage,
  boardTriageTitle,
  type BoardPlanCovered,
  type BoardPlanCoveredCard,
  DesignPlanned,
  designPlannedKey,
  isArtifactConversation,
  type BoardPlanDesignChanges,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  boardPlanColumn,
  countBucket,
  DEFAULT_ACCOUNT,
  modelFamilyOf,
  type BoardPlanDesignSince,
  type BoardPlanSource,
  type BoardTriageScope,
  type ContextChip,
  type KanbanBoard,
  type AgentProvider,
  type AgentSpecInput,
  type AgentStatus,
  type AgentSummary,
  type ArtifactMeta,
  type ArtifactRepoState,
  type CommitInfo,
  type MessageAttachment,
  type ModelSlot,
  type ModelStrategy,
  type PermissionMode,
  type TelemetryEventName,
  type TelemetryEventProps,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { assertInside } from '../security/paths.js';
import { designChanges, designChangesOutline, formatDesignChanges, type DesignChangesStore } from './design-changes.js';

/**
 * The artifact agent (Artifacts › open view): an ordinary oIDE agent (the user's own `claude` CLI,
 * asking for permissions; it takes no Max running slot, ADR 0017 §1) bound to one artifact. Its home is
 * the artifact's Agent panel, not the Wall (ADR 0017, amendment 2026-12-07). It works in
 * an empty scratch folder (`workIn: 'artifact-folder'`), and its contract (agent-core
 * `artifactContract`) has it read and change only that artifact through oIDE's MCP artifact tools,
 * so every change it makes is a numbered version the open view shows, compares and restores.
 *
 * Its changes to a repo artifact (`<repo>/.oide/artifacts/<slug>`) land in the project folder as
 * uncommitted files. oIDE never commits them on its own: `commit` does it when the user asks (the
 * agent's tile or panel), with only that folder in the commit.
 *
 * An artifact has up to `MAX_LIVE_ARTIFACT_CONVERSATIONS` live conversations at once (ADR 0017,
 * amendment 2026-12-07: several conversations): a board's chat next to a planning agent, or two plans.
 * A new one starts alongside the others; the person ends one in the Agent panel. Their writes never
 * replace a version they have not read (the MCP server's write guard), and `commit` waits for all of them.
 */

/** The git calls `repoState` and `commit` need (the `@oide/git` functions, in the project folder). */
export interface ArtifactRepoGit {
  status(cwd: string, paths: readonly string[]): Promise<{ branch: string; detached: boolean; entries: Array<{ kind: string }> }>;
  commit(cwd: string, opts: { message: string; files: string[]; agent?: string }): Promise<CommitInfo>;
  /**
   * Untracked files under `folder` (relative to `cwd`) that git ignores: `git add` would leave them out
   * of the commit silently, so an artifact with any of them is not committable.
   */
  ignoredFiles?(cwd: string, folder: string): Promise<number>;
}

export interface ArtifactAgentDeps {
  metaOf(id: string): ArtifactMeta;
  /** Live agents (the Wall). */
  agents(): AgentSummary[];
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  /** Projects that exist (the artifact's own project may have been removed). */
  hasProject(projectId: string): boolean;
  /** What Spawn would use for this project and agent CLI: the default permission mode and model strategy; `accountId`: Claude Code's "Default for new agents" account; none for the default account, another CLI or a custom lead. */
  defaults(projectId: string, provider?: AgentProvider): Promise<{ mode: PermissionMode; strategy: ModelStrategy; accountId?: string }>;
  /**
   * A trusted project: a repo artifact of an untrusted one is not handed to an agent (SEC-26, the same
   * rule as `mcpArtifacts` `visible`). Absent: no project is trusted.
   */
  trusted?(projectId: string): boolean;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  /** Plan with an agent (boards): the board as it is, and the project folder the planning agent reads. */
  plan?: {
    readBoard(id: string): Promise<{ board: KanbanBoard }>;
    projectPath(projectId: string): string | undefined;
    /** The cards that link a design (its "On cards"): Plan the build's "Plan only what's not covered". */
    designCards?(id: string): Promise<{ cards: BoardPlanCoveredCard[]; total: number; done: number }>;
    /** Planning a design again: its kept versions, to list what changed since one (`designSince`). */
    designs?: DesignChangesStore;
    /** oIDE's own `ui_state`: the version each design was last planned from (`design-planned:<id>`). */
    kv?: { get(key: string): unknown; set(key: string, value: unknown): void };
    /** Write `name` into an agent's scratch folder (the planning agent's working folder). */
    writeScratch?(agentId: string, name: string, text: string): Promise<void>;
  };
  /**
   * Autopilot triage (ADR 0057): `spawn` is `AgentsService.spawn(spec, { artifactAgent: true, boardTriage: true })`,
   * the only way a triage agent starts; `send` hands a live one a message from main. The board and the project
   * folder come from `plan`.
   */
  triage?: {
    spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
    send(agentId: string, text: string): void | Promise<void>;
  };
  /**
   * Research (ADR 0056): `spawn` is `AgentsService.spawn(spec, { artifactAgent: true, research: true })`, the only
   * way a research agent starts. A new conversation on a research record goes through it. Absent: refused.
   */
  research?: {
    spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  };
  /** Repo artifacts: where projects and artifacts are on disk, and git (absent: never committable). */
  repo?: {
    projectPath(projectId: string): string | undefined;
    dirOf(id: string): string;
    git: ArtifactRepoGit;
    /** Run `fn` while no version of the artifact can be written (the store's per-artifact lock). */
    lock?<T>(id: string, fn: () => Promise<T>): Promise<T>;
    /** A commit landed in the project folder (`git.changed`, so Source control refreshes). */
    changed?(projectId: string): void;
  };
}

/** The agent is on a turn (or about to start one): its artifact may change under a commit or a move. */
export const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);

/** The default message of an artifact commit: one line, from the title. */
export function artifactCommitMessage(meta: Pick<ArtifactMeta, 'title'>): string {
  const title = meta.title.replace(/\s+/g, ' ').trim().slice(0, 120);
  return `Update the ${title} artifact`;
}

export interface StartArtifactAgentInput {
  id: string;
  projectId?: string;
  text: string;
  attachments?: MessageAttachment[];
  mode?: PermissionMode;
  model?: ModelSlot;
  /** The Agent panel's preset (lead and subagents): wins over `model`. Claude Code only, but for `single`. */
  strategy?: ModelStrategy;
  /** The agent CLI (ADR 0030); unset = Claude Code. */
  provider?: AgentProvider;
  /** Other artifacts of the project the first message hands the agent (artifact chips only). */
  context?: ContextChip[];
  /** Started by an agent (the orchestrator's `artifact_agent_start`, ADR 0059): never Bypass. */
  byAgent?: boolean;
}

/** Autopilot triage of a board's approved cards (ADR 0057): the board and the card ids of the round, in order. */
export interface TriageBoardInput {
  boardId: string;
  cardIds: readonly string[];
  /** The Claude Code account key to start on (`default` or `acc-…`). Unset: the "Default for new agents" account. */
  accountId?: string;
}

/**
 * Main's own record of a triage conversation's current round (ADR 0057): what it goes over (`scope`: the approved
 * cards in the queue, or the proposed cards in the plan column) and the ids of its cards, in order.
 */
export interface TriageRoundRecord {
  scope: BoardTriageScope;
  cardIds: readonly string[];
}

/** Start triage on a board's proposed cards (`artifacts.triageProposed`): the board, and the project when it has none. */
export interface TriageProposedInput {
  id: string;
  projectId?: string;
}

/** A triage start: the agent, or `busy` when the board has `MAX_LIVE_ARTIFACT_CONVERSATIONS` live already. */
export type TriageStart = { status: 'started'; agent: AgentSummary } | { status: 'busy' };

/** The most card ids one triage round names. */
export const TRIAGE_ROUND_MAX = 50;

export interface PlanBoardInput {
  id: string;
  projectId?: string;
  /** What the person wants (the dialog's goal). */
  goal: string;
  /** Files of the project (relative paths) and artifacts the planning agent reads first. */
  context?: ContextChip[];
  /** Screenshots (and files) the person attached to the goal: they go with the first message (checked by spawn). */
  attachments?: MessageAttachment[];
  mode?: PermissionMode;
  model?: ModelSlot;
  /** Where Plan with an agent… was opened (telemetry only); the board header when not given. */
  source?: BoardPlanSource;
  /** A design already on cards: `missing` lists those cards in the brief (plan only what they don't cover); `all` plans it again. */
  covered?: 'missing' | 'all';
  /** Planning a design again: per design in `context`, the version to list its changes from. */
  designSince?: { id: string; version: number }[];
  /** Plan the build…'s Changes since: the default kept or what was picked (telemetry only). */
  designSinceChoice?: BoardPlanDesignSince;
}

/** The longest change list written to a planning agent's folder (the full list, diffs included). */
export const DESIGN_CHANGES_FILE_MAX = 2_000_000;
/** The longest outline (summary, notes, file list) that stands in the brief for a list written to a file. */
const DESIGN_CHANGES_OUTLINE_MAX = 6_000;

/** The file a design's change list is written to, in the planning agent's folder. */
export function designChangesFileName(designId: string): string {
  return `design-changes-${designId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100)}.md`;
}

/** A planning agent's title: "Plan: " and the start of the goal. */
export function boardPlanTitle(goal: string): string {
  const line = goal.replace(/\s+/g, ' ').trim();
  return `Plan: ${line.length > 60 ? `${line.slice(0, 59)}…` : line}`;
}

/** The longest title an artifact conversation gets from its first message. */
export const ARTIFACT_AGENT_TITLE_MAX = 60;

/**
 * The agent's title in the panel's History, Focus and the Command bar: the first line of its first
 * message ("Add a Shipped column…", at most 60 characters), so the artifact's conversations tell
 * apart. "Edit <artifact>" when the message has no words (only attachments).
 */
export function artifactAgentTitle(meta: Pick<ArtifactMeta, 'title'>, firstMessage = ''): string {
  const line = (firstMessage.split(/\r?\n/).find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim();
  if (!line) return `Edit ${meta.title}`.replace(/\s+/g, ' ').trim().slice(0, 200);
  const chars = [...line];
  return chars.length > ARTIFACT_AGENT_TITLE_MAX ? `${chars.slice(0, ARTIFACT_AGENT_TITLE_MAX - 1).join('').trimEnd()}…` : line;
}

/**
 * The live (not archived) conversations of an artifact, newest first. A video export session of the design
 * (ADR 0052) is a Wall session, not one of its conversations: it does not count toward the cap.
 */
export function liveArtifactAgents(agents: readonly AgentSummary[], artifactId: string): AgentSummary[] {
  return agents.filter((a) => a.artifactId === artifactId && isArtifactConversation(a) && !a.archived).sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Refuse another live conversation on an artifact that has the most at once (`busy`), naming one to end:
 * the oldest that is not on a turn, else the oldest.
 */
export function assertArtifactConversationRoom(live: readonly AgentSummary[]): void {
  if (live.length < MAX_LIVE_ARTIFACT_CONVERSATIONS) return;
  const oldest = [...live].reverse();
  const end = oldest.find((a) => !WORKING.has(a.status)) ?? oldest[0];
  throw new IpcError(artifactConversationCapMessage(end?.title), 'busy');
}

/** The default account for a new Claude Code start, unless the model picked for it is a custom one ("Your models"). */
export function accountOf(accountId: string | undefined, strategy: ModelStrategy): { accountId?: string } {
  return accountId && !strategy.lead.model.startsWith('custom:') ? { accountId } : {};
}

/**
 * The model strategy of an artifact conversation: the project's (its preset, subagents included), with
 * the model the Agent panel picked replacing only its lead. One model (`single`) when:
 * - the agent runs on another CLI (Codex, Antigravity): their launches refuse other strategies;
 * - the lead is a custom model ("Your models"): its env points the CLI at another endpoint, where the
 *   Claude subagent models would not resolve.
 * A `routed` preset on a CLI without `--agents` is left to the launch, which warns and starts without the
 * subagents, as it does for any agent started on that preset (main has no CLI features here; Spawn hides
 * Routed for such a CLI with `availableStrategies`).
 * `picked`, the panel's preset (`artifacts.startAgent` `strategy`), wins over both: as picked on Claude Code
 * (`single` under a custom lead), refused with `invalid_input` on another CLI unless it is `single`.
 */
export function artifactAgentStrategy(project: ModelStrategy, model: ModelSlot | undefined, provider?: AgentProvider, picked?: ModelStrategy): ModelStrategy {
  if (picked) {
    // The panel's preset: as picked, but subagents only on Claude Code and never under a custom lead.
    if (provider && provider !== 'claude' && picked.kind !== 'single') throw new IpcError(`${AGENT_PROVIDER_LABELS[provider]} runs one model: pick its model, not a preset with subagents.`, 'invalid_input');
    return picked.lead.model.startsWith('custom:') ? { kind: 'single', lead: picked.lead } : picked;
  }
  if (!model) return project;
  if ((provider && provider !== 'claude') || model.model.startsWith('custom:')) return { kind: 'single', lead: model };
  return { ...project, lead: model };
}

/**
 * The artifacts the first message hands an agent (`artifacts.startAgent` `context`, and the artifact chips of
 * `artifacts.startResearch`): each looked up in the store (its title from there, not the renderer), the
 * conversation's own artifact (`ownId`) and repeats dropped. Files and URLs are refused, and so is an artifact
 * the agent could not read: one of another project, or a repo artifact of an untrusted project
 * (`mcpArtifacts` `visible`), with `invalid_input`. `meta` throws `not_found` for an unknown id.
 */
export function startContext(
  d: { meta(id: string): ArtifactMeta; trusted?: ((projectId: string) => boolean) | undefined },
  ownId: string | undefined,
  projectId: string,
  chips: readonly ContextChip[],
): ContextChip[] {
  const out: ContextChip[] = [];
  for (const c of chips) {
    if (c.kind !== 'artifact') throw new IpcError('Attach artifacts only: give files as attachments, and links in the message.', 'invalid_input');
    if (c.id === ownId || out.some((o) => o.kind === 'artifact' && o.id === c.id)) continue;
    const a = d.meta(c.id);
    if (a.projectId && a.projectId !== projectId) throw new IpcError(`${a.title} belongs to another project: attach artifacts of this project only.`, 'invalid_input');
    if (a.location === 'repo' && a.projectId && !d.trusted?.(a.projectId)) throw new IpcError(`${a.title} is in a project you have not trusted yet: trust the project to attach it.`, 'invalid_input');
    out.push({ kind: 'artifact', id: a.id, title: a.title });
  }
  return out;
}

/** A triage round's card ids: at least one, at most `TRIAGE_ROUND_MAX`, repeats dropped (order kept). */
function triageRound(cardIds: readonly string[]): string[] {
  const round = [...new Set(cardIds)];
  if (!round.length) throw new IpcError('Give the approved cards to triage.', 'invalid_input');
  if (round.length > TRIAGE_ROUND_MAX) throw new IpcError(`Triage at most ${TRIAGE_ROUND_MAX} cards in one round.`, 'invalid_input');
  return round;
}

export class ArtifactAgentService {
  /**
   * Main's own record of each triage conversation's current round (ADR 0057): agent id → its scope and the card
   * ids it was last given (`triage` or `triageProposed`, then `sendTriageRound`, which replaces an approved one).
   * Its board rights and `triage_card` reach only these cards (`triageRoundOf`); never the agent's word. In
   * memory: a conversation restored after a restart has no round until Autopilot sends it one, and until then
   * changes nothing.
   */
  private readonly triageRounds = new Map<string, TriageRoundRecord>();

  constructor(private readonly d: ArtifactAgentDeps) {}

  /** A triage agent's current round (main's record): its scope and card ids; undefined when it has none. */
  triageRoundOf(agentId: string): TriageRoundRecord | undefined {
    return this.triageRounds.get(agentId);
  }

  /**
   * Start the artifact's agent with the user's first direction (its first message, as typed). The
   * project gives it settings, permissions and the trust rules: the artifact's own, else `projectId`
   * (`needs_project` when neither). It starts alongside the artifact's live conversations; refused with
   * `busy` when there are already `MAX_LIVE_ARTIFACT_CONVERSATIONS` of them.
   */
  async start(input: StartArtifactAgentInput): Promise<AgentSummary> {
    const meta = this.meta(input.id);
    if (meta.retrieval?.status === 'retrieving') throw new IpcError(`${meta.title} is still being retrieved. Start its agent when the files are in.`, 'busy');
    const live = liveArtifactAgents(this.d.agents(), meta.id);
    assertArtifactConversationRoom(live);
    // A research record's conversations are research agents too (ADR 0056): Claude Code, never Bypass.
    const research = meta.research !== undefined;
    if (research && input.provider && input.provider !== 'claude') throw new IpcError('Research runs on Claude Code.', 'invalid_input');
    if (research && !this.d.research) throw new IpcError('Research is not available here.', 'unavailable');
    const projectId = this.projectFor(meta, input.projectId);
    const context = startContext({ meta: (id) => this.meta(id), trusted: this.d.trusted }, meta.id, projectId, input.context ?? []);
    const defaults = await this.d.defaults(projectId, input.provider);
    const wanted = input.mode ?? defaults.mode;
    // Nor for a conversation an agent started (CLAUDE.md security rules): the project's default capped at Auto.
    const mode: PermissionMode = (research || input.byAgent) && wanted === 'bypassPermissions' ? 'auto' : wanted;
    const strategy = artifactAgentStrategy(defaults.strategy, input.model, input.provider, input.strategy);
    const other = input.provider && input.provider !== 'claude' ? input.provider : undefined;
    const spawn = research ? this.d.research!.spawn : this.d.spawn;
    const [agent] = await spawn({
      ...(other ? { provider: other } : {}),
      ...(other ? {} : accountOf(defaults.accountId, strategy)),
      projectId,
      title: artifactAgentTitle(meta, input.text),
      goal: input.text,
      workIn: 'artifact-folder',
      artifactId: meta.id,
      ...(research ? { purpose: 'research' as const } : {}),
      mode,
      strategy,
      context,
      techniques: [],
      extensions: [],
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    });
    if (!agent) throw new IpcError('The artifact agent could not be started.', 'internal');
    this.d.track?.('artifact_agent_started', { kind: meta.kind, mode, alongside: countBucket(live.length) });
    if (context.length) this.d.track?.('artifacts_attached', { where: 'artifact_start', count: countBucket(context.length) });
    return agent;
  }

  /**
   * Plan with an agent (kanban-boards.md › Plan with an agent): start the board's artifact agent in
   * planning mode (`boardPlan`) with a brief main builds from the goal and the board as it is now. It
   * runs on Claude Code (its read-only tools and the project folder are Claude Code flags), never in
   * Bypass, and reads the project folder; main checks every board_update it makes (`checkPlanningOps`).
   * Context files must be inside the project; they reach the agent as absolute paths it can read.
   * Attachments (screenshots pasted into the goal) go with the first message, checked by spawn
   * (`validateAttachments`) as for any agent. It starts alongside the board's live conversations (they
   * keep their transcripts and turns); refused with `busy` at `MAX_LIVE_ARTIFACT_CONVERSATIONS`.
   */
  async plan(input: PlanBoardInput): Promise<AgentSummary> {
    const sinces = input.designSince ?? [];
    if (new Set(sinces.map((d) => d.id)).size !== sinces.length) throw new IpcError('Give at most one version per design.', 'invalid_input');
    const meta = this.meta(input.id);
    if (meta.kind !== 'board') throw new IpcError(`${meta.title} is a ${meta.kind}, not a kanban board.`, 'invalid_input');
    const plan = this.d.plan;
    if (!plan) throw new IpcError('Planning is not available here.', 'unavailable');
    const live = liveArtifactAgents(this.d.agents(), meta.id);
    assertArtifactConversationRoom(live);
    const projectId = this.projectFor(meta, input.projectId);
    const projectPath = plan.projectPath(projectId);
    if (!projectPath) throw new IpcError("The board's project is not open in oIDE.", 'needs_project');
    let board: KanbanBoard;
    try {
      board = (await plan.readBoard(meta.id)).board;
    } catch (err) {
      throw new IpcError(`Can't read ${meta.title}: ${(err as Error).message}`, 'invalid_input');
    }
    if (!boardPlanColumn(board)) throw new IpcError('This board has no column for proposed cards (every column is the queue or done). Add one, then plan.', 'conflict');
    const context: ContextChip[] = [];
    const designs: { id: string; title: string; version: number }[] = [];
    for (const c of input.context ?? []) {
      if (c.kind === 'file') {
        // Relative to the project and inside it (links followed): the agent reads it with Read.
        if (isAbsolute(c.path) || /^[\\/]/.test(c.path)) throw new IpcError(`Give ${c.path} as a path relative to the project.`, 'invalid_input');
        let abs: string;
        try {
          abs = assertInside(projectPath, resolve(projectPath, c.path));
        } catch {
          throw new IpcError(`${c.path} is not inside the project.`, 'invalid_input');
        }
        context.push({ kind: 'file', path: abs, title: c.title ?? c.path });
      } else if (c.kind === 'artifact') {
        const a = this.meta(c.id);
        context.push({ kind: 'artifact', id: a.id, title: a.title });
        // A design in the context: the brief asks the planner to link it on the cards that build it.
        if (a.kind === 'design' && !designs.some((d) => d.id === a.id)) designs.push({ id: a.id, title: a.title, version: a.version });
      } else throw new IpcError('Give files of the project or artifacts: the planning agent does not browse.', 'invalid_input');
    }
    // "Plan only what's not covered": the cards that already link the designs go in the brief.
    const covered: BoardPlanCovered[] = [];
    if (input.covered === 'missing' && plan.designCards) {
      for (const d of designs) covered.push({ designTitle: d.title, ...(await plan.designCards(d.id).catch(() => ({ cards: [], total: 0, done: 0 }))) });
    }
    const { changes, files, changedFiles } = await this.designChangeLists(designs, sinces);
    const defaults = await this.d.defaults(projectId);
    // Never Bypass: the planning agent's writes are board cards, and Auto already adds them without asking.
    const wanted = input.mode ?? defaults.mode;
    const mode: PermissionMode = wanted === 'bypassPermissions' ? 'auto' : wanted;
    const strategy: ModelStrategy = input.model ? { kind: 'single', lead: input.model } : defaults.strategy;
    const attachments = input.attachments ?? [];
    const images = attachments.filter((a) => a.kind === 'image').length;
    const [agent] = await this.d.spawn({
      projectId,
      title: boardPlanTitle(input.goal),
      goal: boardPlanBrief({
        board,
        boardId: meta.id,
        boardTitle: meta.title,
        goal: input.goal,
        projectPath,
        images,
        designs: designs.map(({ id, title }) => ({ id, title })),
        covered,
        ...(changes.length ? { designChanges: changes } : {}),
      }),
      ...accountOf(defaults.accountId, strategy),
      workIn: 'artifact-folder',
      artifactId: meta.id,
      boardPlan: true,
      mode,
      strategy,
      context,
      techniques: [],
      extensions: [],
      ...(attachments.length ? { attachments } : {}),
    });
    if (!agent) throw new IpcError('The planning agent could not be started.', 'internal');
    // The lists too long for the brief, in its working folder (it reads them on its first turn, well after this).
    for (const f of files) await plan.writeScratch!(agent.id, f.name, f.text);
    // Where the next plan of each design starts: the version it has now.
    const at = Date.now();
    for (const d of designs) plan.kv?.set(designPlannedKey(d.id), { version: d.version, boardId: meta.id, at } satisfies DesignPlanned);
    this.d.track?.('board_plan_started', {
      context: countBucket(context.length),
      source: input.source ?? 'header',
      images: countBucket(images),
      alongside: countBucket(live.length),
      covered: input.covered ?? 'none',
      design_changes: countBucket(changedFiles),
      design_since: input.designSinceChoice ?? 'none',
      model: input.model ? modelFamilyOf(input.model.model) : 'default',
    });
    return agent;
  }

  /**
   * Autopilot triage (ADR 0057, autopilot.md › Triage before dispatch): start the board's artifact agent in
   * triage mode (`boardTriage`) for the approved cards `cardIds`, with a brief main builds from the board as it
   * is. Claude Code on `accountId` (the account Autopilot picked; none for a `custom:` lead), the project's model
   * strategy, the project's default mode capped at Auto (never Bypass); it
   * reads the project folder and changes nothing there. It is one of the board's live conversations: at
   * `MAX_LIVE_ARTIFACT_CONVERSATIONS` it returns `busy` and starts nothing. It takes over the round of the board's earlier approved triage
   * conversations, which then have no cards they may change. Main's Autopilot only: no IPC, MCP
   * or extension path reaches it.
   */
  async triage(input: TriageBoardInput): Promise<TriageStart> {
    const cardIds = triageRound(input.cardIds);
    const meta = this.meta(input.boardId);
    if (meta.kind !== 'board') throw new IpcError(`${meta.title} is a ${meta.kind}, not a kanban board.`, 'invalid_input');
    const plan = this.d.plan;
    const triage = this.d.triage;
    if (!plan || !triage) throw new IpcError('Triage is not available here.', 'unavailable');
    const live = liveArtifactAgents(this.d.agents(), meta.id);
    if (live.length >= MAX_LIVE_ARTIFACT_CONVERSATIONS) {
      this.d.track?.('board_triage_started', { scope: 'approved', cards: countBucket(cardIds.length), round: 'first', outcome: 'busy', alongside: countBucket(live.length) });
      return { status: 'busy' };
    }
    const projectId = this.projectFor(meta, undefined);
    const projectPath = plan.projectPath(projectId);
    if (!projectPath) throw new IpcError("The board's project is not open in oIDE.", 'needs_project');
    const { board } = await plan.readBoard(meta.id);
    const defaults = await this.d.defaults(projectId);
    // Never Bypass: its writes are its round's cards and verdicts, which Auto already makes without asking.
    const mode: PermissionMode = defaults.mode === 'bypassPermissions' ? 'auto' : defaults.mode;
    const strategy = defaults.strategy;
    // `default` names the default account, which a spec leaves out; it is not "unset" (another account may be the default for new agents).
    const accountId = input.accountId === undefined ? defaults.accountId : input.accountId === DEFAULT_ACCOUNT ? undefined : input.accountId;
    const [agent] = await triage.spawn({
      projectId,
      title: boardTriageTitle(cardIds.length),
      goal: boardTriageBrief({ board, boardId: meta.id, boardTitle: meta.title, cardIds, projectPath }),
      ...accountOf(accountId, strategy),
      workIn: 'artifact-folder',
      artifactId: meta.id,
      boardTriage: true,
      mode,
      strategy,
      context: [],
      techniques: [],
      extensions: [],
    });
    if (!agent) throw new IpcError('The triage agent could not be started.', 'internal');
    // One conversation triages the board's approved cards: an earlier one (its account was held) that a person resumes
    // later may no longer change cards or give a verdict.
    for (const a of this.d.agents()) {
      if (a.id !== agent.id && a.artifactId === meta.id && this.triageRounds.get(a.id)?.scope === 'approved') this.triageRounds.set(a.id, { scope: 'approved', cardIds: [] });
    }
    this.triageRounds.set(agent.id, { scope: 'approved', cardIds });
    this.d.track?.('board_triage_started', { scope: 'approved', cards: countBucket(cardIds.length), round: 'first', outcome: 'started', alongside: countBucket(live.length) });
    return { status: 'started', agent };
  }

  /**
   * Start triage (ADR 0057 amendment 2026-12-21, autopilot.md › Triage of proposed cards; `artifacts.triageProposed`,
   * the person's own: no MCP tool or extension API reaches it): start the board's triage agent (`boardTriage`) on
   * the cards in its plan column (`boardPlanColumn`), in board order, at most `TRIAGE_ROUND_MAX`. Main records the
   * round (`scope: 'proposed'`) next to the approved ones; on every board_update the agent may edit and comment on
   * those cards while they stay in the plan column (`checkProposedTriageOps`), and `triage_card` is not for it.
   * Claude Code, the project's model strategy, its default mode capped at Auto (never Bypass), no techniques or
   * extensions. Refused: not a board (`invalid_input`), a proposed triage already live on the board or the
   * live-conversation cap (`busy`), no open project (`needs_project`), no plan column or nothing in it (`conflict`).
   */
  async triageProposed(input: TriageProposedInput): Promise<AgentSummary> {
    const meta = this.meta(input.id);
    if (meta.kind !== 'board') throw new IpcError(`${meta.title} is a ${meta.kind}, not a kanban board.`, 'invalid_input');
    const plan = this.d.plan;
    const triage = this.d.triage;
    if (!plan || !triage) throw new IpcError('Triage is not available here.', 'unavailable');
    const live = liveArtifactAgents(this.d.agents(), meta.id);
    const running = live.find((a) => a.boardTriage && this.triageRounds.get(a.id)?.scope === 'proposed');
    if (running) throw new IpcError(`"${running.title}" is already triaging the proposed cards of ${meta.title}. Read its work, or end it in the Agent panel to start another.`, 'busy');
    assertArtifactConversationRoom(live);
    const projectId = this.projectFor(meta, input.projectId);
    const projectPath = plan.projectPath(projectId);
    if (!projectPath) throw new IpcError("The board's project is not open in oIDE.", 'needs_project');
    let board: KanbanBoard;
    try {
      board = (await plan.readBoard(meta.id)).board;
    } catch (err) {
      throw new IpcError(`Can't read ${meta.title}: ${(err as Error).message}`, 'invalid_input');
    }
    const column = boardPlanColumn(board);
    if (!column) throw new IpcError('This board has no column for proposed cards (every column is the queue or done). Add one, then triage.', 'conflict');
    const cardIds = board.cards.filter((c) => c.column === column.id).map((c) => c.id).slice(0, TRIAGE_ROUND_MAX);
    if (!cardIds.length) throw new IpcError(`Nothing to triage in ${column.name}.`, 'conflict');
    const defaults = await this.d.defaults(projectId);
    // Never Bypass: its writes are its round's cards and comments, which Auto already makes without asking.
    const mode: PermissionMode = defaults.mode === 'bypassPermissions' ? 'auto' : defaults.mode;
    const strategy = defaults.strategy;
    const [agent] = await triage.spawn({
      projectId,
      title: boardTriageTitle(cardIds.length, 'proposed'),
      goal: boardProposedTriageBrief({ board, boardId: meta.id, boardTitle: meta.title, cardIds, projectPath }),
      ...accountOf(defaults.accountId, strategy),
      workIn: 'artifact-folder',
      artifactId: meta.id,
      boardTriage: true,
      mode,
      strategy,
      context: [],
      techniques: [],
      extensions: [],
    });
    if (!agent) throw new IpcError('The triage agent could not be started.', 'internal');
    this.triageRounds.set(agent.id, { scope: 'proposed', cardIds });
    this.d.track?.('board_triage_started', { scope: 'proposed', cards: countBucket(cardIds.length), round: 'first', outcome: 'started', alongside: countBucket(live.length) });
    return agent;
  }

  /**
   * Send a live triage conversation (ADR 0057) its next round: the approved cards `cardIds`. Refused with
   * `not_found` when the agent is gone or archived, and `invalid_input` when it is not a triage agent.
   */
  async sendTriageRound(agentId: string, cardIds: readonly string[]): Promise<void> {
    const round = triageRound(cardIds);
    const triage = this.d.triage;
    if (!triage) throw new IpcError('Triage is not available here.', 'unavailable');
    const agent = this.d.agents().find((a) => a.id === agentId && !a.archived);
    if (!agent) throw new IpcError('That triage conversation has ended.', 'not_found');
    if (!agent.boardTriage || !agent.artifactId) throw new IpcError('That agent does not triage a board.', 'invalid_input');
    // A proposed round's conversation has its own brief and rights: approved cards never go to it.
    if (this.triageRounds.get(agent.id)?.scope === 'proposed') throw new IpcError('That conversation triages proposed cards, not approved ones.', 'conflict');
    const board = await this.d.plan?.readBoard(agent.artifactId).then((r) => r.board, () => undefined);
    // The new round replaces the last one before the message goes: its cards are the ones it may change now.
    this.triageRounds.set(agent.id, { scope: 'approved', cardIds: round });
    await triage.send(agent.id, boardTriageRoundMessage(round, board));
    const alongside = liveArtifactAgents(this.d.agents(), agent.artifactId).filter((a) => a.id !== agent.id).length;
    this.d.track?.('board_triage_started', { scope: 'approved', cards: countBucket(round.length), round: 'next', outcome: 'started', alongside: countBucket(alongside) });
  }

  /** The plan a design was last planned in (`artifacts.designPlanned`); null when never. */
  designPlanned(id: string): DesignPlanned | null {
    const meta = this.meta(id);
    if (meta.kind !== 'design') throw new IpcError(`${meta.title} is not a design.`, 'invalid_input');
    const p = DesignPlanned.safeParse(this.d.plan?.kv?.get(designPlannedKey(meta.id)));
    return p.success ? p.data : null;
  }

  /**
   * What changed in each design of `designSince` from that version to its current one. Up to
   * `BOARD_PLAN_DESIGN_CHANGES_INLINE` characters in total the lists go inline in the brief; a list that
   * does not fit is written to a file in the planning agent's folder and the brief gives its outline.
   * A design that is not in the context is refused; one already at that version has nothing to list.
   */
  private async designChangeLists(
    designs: readonly { id: string; title: string; version: number }[],
    sinces: readonly { id: string; version: number }[],
  ): Promise<{ changes: BoardPlanDesignChanges[]; files: { name: string; text: string }[]; changedFiles: number }> {
    const changes: BoardPlanDesignChanges[] = [];
    const files: { name: string; text: string }[] = [];
    if (!sinces.length) return { changes, files, changedFiles: 0 };
    const store = this.d.plan?.designs;
    if (!store || !this.d.plan?.writeScratch) throw new IpcError('Listing what changed in a design is not available here.', 'unavailable');
    let inline = 0;
    let changedFiles = 0;
    for (const since of sinces) {
      const design = designs.find((d) => d.id === since.id);
      if (!design) throw new IpcError('Add the design to the context to list what changed in it since a version.', 'invalid_input');
      if (since.version === design.version) continue;
      const c = await designChanges(store, design.id, since.version, design.version);
      changedFiles += c.files.length;
      const full = formatDesignChanges(c, { max: DESIGN_CHANGES_FILE_MAX }).text;
      const base = { id: design.id, title: design.title, from: c.from, to: c.to };
      if (inline + full.length <= BOARD_PLAN_DESIGN_CHANGES_INLINE) {
        inline += full.length;
        changes.push({ ...base, text: full });
        continue;
      }
      const name = designChangesFileName(design.id);
      const outline = designChangesOutline(c);
      files.push({ name, text: full });
      changes.push({ ...base, file: name, text: outline.length > DESIGN_CHANGES_OUTLINE_MAX ? `${outline.slice(0, DESIGN_CHANGES_OUTLINE_MAX - 1)}…` : outline });
    }
    return { changes, files, changedFiles };
  }

  /** The project an artifact agent runs under: the artifact's own, else `fallback` (`needs_project` when neither is open). */
  private projectFor(meta: ArtifactMeta, fallback: string | undefined): string {
    const own = meta.projectId && this.d.hasProject(meta.projectId) ? meta.projectId : undefined;
    const projectId = own ?? (fallback && this.d.hasProject(fallback) ? fallback : undefined);
    if (!projectId) throw new IpcError('Choose the project the artifact agent runs under.', 'needs_project');
    return projectId;
  }

  /** Whether the artifact sits in a git checkout and how many uncommitted files its folder has. */
  async repoState(id: string): Promise<ArtifactRepoState> {
    return (await this.locate(this.meta(id))).state;
  }

  /**
   * Commit the artifact's folder, and only it, in its project folder (on the branch checked out
   * there). `agentId` must be this artifact's agent; it adds that agent's `Oide-Agent` trailer.
   */
  async commit(input: { id: string; agentId?: string; message?: string }): Promise<{ commit: CommitInfo; state: ArtifactRepoState }> {
    const meta = this.meta(input.id);
    const agents = this.d.agents().filter((a) => a.artifactId === meta.id && !a.archived);
    const agent = input.agentId ? agents.find((a) => a.id === input.agentId) : undefined;
    if (input.agentId && !agent) throw new IpcError('That agent does not work on this artifact.', 'invalid_input');
    const busy = agents.find((a) => WORKING.has(a.status));
    if (busy) throw new IpcError(`${busy.title} is still working on this artifact. Commit once its turn ends.`, 'busy');
    const repo = this.d.repo;
    if (!repo) throw new IpcError('This artifact is not in a git repository.', 'conflict');
    const message = (input.message ?? '').trim() || artifactCommitMessage(meta);
    // Under the artifact's lock: a write by another agent or the user waits, so the commit never
    // takes a half-written snapshot or the store's sync marker.
    const run = async () => {
      const where = await this.locate(meta);
      if (!where.state.committable || !where.cwd || !where.path) throw new IpcError(where.state.reason ?? 'This artifact is not in a git repository.', 'conflict');
      if (!where.state.changes) throw new IpcError(`${meta.title} has no uncommitted changes.`, 'conflict');
      let commit: CommitInfo;
      try {
        commit = await repo.git.commit(where.cwd, { message, files: [where.path], ...(agent ? { agent: agent.title } : {}) });
      } catch (err) {
        throw new IpcError((err as Error).message, 'git_failed');
      } finally {
        if (meta.projectId) repo.changed?.(meta.projectId);
      }
      this.d.track?.('artifact_committed', { kind: meta.kind, files: countBucket(where.state.changes), with_agent: Boolean(agent) });
      return { commit, state: (await this.locate(meta)).state };
    };
    return repo.lock ? repo.lock(meta.id, run) : run();
  }

  private meta(id: string): ArtifactMeta {
    try {
      return this.d.metaOf(id);
    } catch {
      throw new IpcError(`Unknown artifact ${id}`, 'not_found');
    }
  }

  /** The project folder and the artifact's folder relative to it (a literal pathspec), with its state. */
  private async locate(meta: ArtifactMeta): Promise<{ state: ArtifactRepoState; cwd?: string; path?: string }> {
    const no = (reason: string) => ({ state: { committable: false, changes: 0, reason } });
    if (meta.location !== 'repo') return no('This artifact is kept in oIDE, not in a repository, so there is nothing to commit.');
    const repo = this.d.repo;
    const cwd = meta.projectId && this.d.hasProject(meta.projectId) ? repo?.projectPath(meta.projectId) : undefined;
    if (!repo || !cwd) return no("This artifact's project is no longer open in oIDE.");
    let dir: string;
    try {
      dir = repo.dirOf(meta.id);
    } catch {
      return no('This artifact is no longer on disk.');
    }
    const rel = relative(cwd, dir);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return no("This artifact's folder is not inside its project folder.");
    const path = rel.split(sep).join('/');
    try {
      // `git add` silently skips ignored files: a commit without them would point teammates at
      // versions whose files are missing, so say so instead (the folder, or files in it, are ignored).
      const ignored = (await repo.git.ignoredFiles?.(cwd, path)) ?? 0;
      if (ignored) return no(`Git ignores ${ignored === 1 ? '1 file' : `${ignored} files`} in ${path} (see the project's .gitignore), so the artifact cannot be committed whole.`);
      const st = await repo.git.status(cwd, [path]);
      const changes = st.entries.filter((e) => e.kind !== 'ignored').length;
      return { state: { committable: true, changes, folder: path, ...(st.detached || !st.branch ? {} : { branch: st.branch }) }, cwd, path };
    } catch {
      return no('The project folder is not a git repository.');
    }
  }
}
