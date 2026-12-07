import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  boardPlanBrief,
  boardPlanColumn,
  countBucket,
  type BoardPlanSource,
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
  /**
   * End a conversation so a new one can start (Plan with an agent): stop it when it works (`agents.stop`),
   * then archive it. It stays in the artifact's History and can be continued from there.
   */
  stop?(agentId: string): Promise<void>;
  archive?(agentId: string): Promise<AgentSummary>;
  /** Projects that exist (the artifact's own project may have been removed). */
  hasProject(projectId: string): boolean;
  /** What Spawn would use for this project and agent CLI: the default permission mode and model strategy. */
  defaults(projectId: string, provider?: AgentProvider): Promise<{ mode: PermissionMode; strategy: ModelStrategy }>;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  /** Plan with an agent (boards): the board as it is, and the project folder the planning agent reads. */
  plan?: {
    readBoard(id: string): Promise<{ board: KanbanBoard }>;
    projectPath(projectId: string): string | undefined;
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

/** The agent is on a turn (or about to start one): its artifact may change under a commit. */
const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);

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
  /** The agent CLI (ADR 0030); unset = Claude Code. */
  provider?: AgentProvider;
}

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
  /** Stop the board's conversation when it is still working (the dialog's Stop and plan). */
  stop?: boolean;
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

/** The live (not archived) agent of an artifact, newest first. */
export function liveArtifactAgent(agents: AgentSummary[], artifactId: string): AgentSummary | undefined {
  return agents.filter((a) => a.artifactId === artifactId && !a.archived).sort((a, b) => b.createdAt - a.createdAt)[0];
}

export class ArtifactAgentService {
  constructor(private readonly d: ArtifactAgentDeps) {}

  /**
   * Start the artifact's agent with the user's first direction (its first message, as typed). The
   * project gives it settings, permissions and the trust rules: the artifact's own, else `projectId`
   * (`needs_project` when neither). Refused with `busy` while the artifact already has a live agent.
   */
  async start(input: StartArtifactAgentInput): Promise<AgentSummary> {
    const meta = this.meta(input.id);
    if (meta.retrieval?.status === 'retrieving') throw new IpcError(`${meta.title} is still being retrieved. Start its agent when the files are in.`, 'busy');
    const live = liveArtifactAgent(this.d.agents(), meta.id);
    if (live) throw new IpcError(`${live.title} already works on this artifact. Send it a message instead.`, 'busy');
    const projectId = this.projectFor(meta, input.projectId);
    const defaults = await this.d.defaults(projectId, input.provider);
    const mode = input.mode ?? defaults.mode;
    const strategy: ModelStrategy = input.model ? { kind: 'single', lead: input.model } : defaults.strategy;
    const [agent] = await this.d.spawn({
      ...(input.provider && input.provider !== 'claude' ? { provider: input.provider } : {}),
      projectId,
      title: artifactAgentTitle(meta, input.text),
      goal: input.text,
      workIn: 'artifact-folder',
      artifactId: meta.id,
      mode,
      strategy,
      context: [],
      techniques: [],
      extensions: [],
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    });
    if (!agent) throw new IpcError('The artifact agent could not be started.', 'internal');
    this.d.track?.('artifact_agent_started', { kind: meta.kind, mode });
    return agent;
  }

  /**
   * Plan with an agent (kanban-boards.md › Plan with an agent): start the board's artifact agent in
   * planning mode (`boardPlan`) with a brief main builds from the goal and the board as it is now. It
   * runs on Claude Code (its read-only tools and the project folder are Claude Code flags), never in
   * Bypass, and reads the project folder; main checks every board_update it makes (`checkPlanningOps`).
   * Context files must be inside the project; they reach the agent as absolute paths it can read.
   * Attachments (screenshots pasted into the goal) go with the first message, checked by spawn
   * (`validateAttachments`) as for any agent.
   */
  async plan(input: PlanBoardInput): Promise<AgentSummary> {
    const meta = this.meta(input.id);
    if (meta.kind !== 'board') throw new IpcError(`${meta.title} is a ${meta.kind}, not a kanban board.`, 'invalid_input');
    const plan = this.d.plan;
    if (!plan) throw new IpcError('Planning is not available here.', 'unavailable');
    const live = liveArtifactAgent(this.d.agents(), meta.id);
    if (live && WORKING.has(live.status) && !input.stop) {
      throw new IpcError(`${live.title} is still working on this board. Stop it and plan, or wait until its turn ends.`, 'busy');
    }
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
        context.push({ kind: 'artifact', id: this.meta(c.id).id, title: this.meta(c.id).title });
      } else throw new IpcError('Give files of the project or artifacts: the planning agent does not browse.', 'invalid_input');
    }
    const defaults = await this.d.defaults(projectId);
    // Never Bypass: the planning agent's writes are board cards, and Auto already adds them without asking.
    const wanted = input.mode ?? defaults.mode;
    const mode: PermissionMode = wanted === 'bypassPermissions' ? 'auto' : wanted;
    const strategy: ModelStrategy = input.model ? { kind: 'single', lead: input.model } : defaults.strategy;
    const attachments = input.attachments ?? [];
    const images = attachments.filter((a) => a.kind === 'image').length;
    // Every check passed: the board's current conversation ends (it stays in History) so the planning one is its agent.
    if (live) await this.endConversation(live);
    const [agent] = await this.d.spawn({
      projectId,
      title: boardPlanTitle(input.goal),
      goal: boardPlanBrief({ board, boardId: meta.id, boardTitle: meta.title, goal: input.goal, projectPath, images }),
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
    this.d.track?.('board_plan_started', {
      context: countBucket(context.length),
      source: input.source ?? 'header',
      images: countBucket(images),
      replaced: !live ? 'none' : WORKING.has(live.status) ? 'stopped' : 'idle',
    });
    return agent;
  }

  /** Stop (when it works) and archive an artifact's conversation: it stays in the artifact's History. */
  private async endConversation(agent: AgentSummary): Promise<void> {
    if (!this.d.archive) throw new IpcError(`${agent.title} still works on this artifact. Archive it, then try again.`, 'busy');
    if (WORKING.has(agent.status)) {
      if (!this.d.stop) throw new IpcError(`${agent.title} is still working on this artifact. Stop it first.`, 'busy');
      await this.d.stop(agent.id);
    }
    try {
      await this.d.archive(agent.id);
    } catch (err) {
      throw new IpcError(`Couldn't end ${agent.title}: ${(err as Error).message}`, 'busy');
    }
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
