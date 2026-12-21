import { isAbsolute, resolve } from 'node:path';
import type { ResearchHandoffApproval, ResearchHandoffRequest, ResearchHandoffResult } from '@oide/mcp-server';
import {
  countBucket,
  modelFamilyOf,
  RESEARCH_HANDOFF_LIMITS,
  researchBrief,
  researchDesignBrief,
  researchDocBrief,
  researchPlanGoal,
  researchSkeleton,
  researchTitle,
  type AgentSpecInput,
  type AgentSummary,
  type ArtifactMeta,
  type ContextChip,
  type MessageAttachment,
  type ModelSlot,
  type ModelStrategy,
  type PermissionMode,
  type ResearchDepth,
  type ResearchDocType,
  type ResearchInfo,
  type ResearchSource,
  type TelemetryEventName,
  type TelemetryEventProps,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { assertInside } from '../security/paths.js';
import { accountOf, artifactAgentStrategy, startContext, type PlanBoardInput, type StartArtifactAgentInput } from './artifact-agent.js';

/**
 * Research (ADR 0056, wiki research.md): `artifacts.startResearch` creates a research record (a doc marked
 * `ArtifactMeta.research`, version 1 the report's skeleton) and starts its research agent: an artifact agent of
 * the record (`purpose: 'research'`), on Claude Code, never in Bypass, that reads the project read-only and the
 * web and writes only its record. It takes no Max running slot (one of its record's conversations).
 *
 * Everything is checked before the record is created; when the agent cannot start, the record is deleted.
 */

export interface ResearchProject {
  id: string;
  name: string;
  path: string;
  trusted: boolean;
}

export interface ResearchDeps {
  project(id: string): ResearchProject | undefined;
  /** The artifact's meta; throws for an unknown id. */
  metaOf(id: string): ArtifactMeta;
  /** Artifact folders (ADR 0053): whether one exists, where an artifact is filed, and filing one. */
  folders: {
    exists(id: string): boolean;
    folderOf(artifactId: string): string | undefined;
    place(artifactId: string, folderId: string): void;
  };
  create(input: { title: string; kind: 'doc'; projectId: string; location: 'repo' | 'app-data'; content: string; research: ResearchInfo }): Promise<ArtifactMeta>;
  delete(id: string): Promise<unknown>;
  /** What Spawn would use for this project on Claude Code: the default mode and model strategy, and the default account. */
  defaults(projectId: string): Promise<{ mode: PermissionMode; strategy: ModelStrategy; accountId?: string }>;
  /** `AgentsService.spawn(spec, { artifactAgent: true, research: true })`: the only way a research agent starts. */
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  /** The research agent's hand-over (`research_handoff`, research.md › Hand-over by the agent); without it, none. */
  handoff?: ResearchHandoffDeps;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?: (message: string, err?: unknown) => void;
}

/** What `ResearchService.handoff` reaches in main: the research agent's record, the project's boards, and the agents that do the work. */
export interface ResearchHandoffDeps {
  /** The record a research agent writes (its spec's `artifactId`, `purpose: 'research'`); undefined for any other agent. */
  recordOf(agentId: string): string | undefined;
  /** The project's kanban boards. */
  boards(projectId: string): Promise<ArtifactMeta[]>;
  /** Throws `busy` when the artifact already has the most live conversations (`assertArtifactConversationRoom`). */
  assertRoom(artifactId: string): void;
  /** `ArtifactAgentService.plan`: the board's planning agent. */
  plan(input: PlanBoardInput): Promise<AgentSummary>;
  /** `ArtifactAgentService.start`: a new design's or doc's agent. */
  startAgent(input: StartArtifactAgentInput): Promise<AgentSummary>;
  /** A new design or doc (`from: 'research'`). */
  create(input: { title: string; kind: 'design' | 'doc'; projectId: string; location: 'repo' | 'app-data' }): Promise<ArtifactMeta>;
}

/** The default title's prefix of each doc a research is turned into. */
const DOC_TITLE: Record<ResearchDocType, string> = { spec: 'Spec', prd: 'PRD', adr: 'ADR', summary: 'Summary' };

/** What a research agent asked for, in the record's own words where it gave none: the default title of a design or doc. */
function handoffTitle(record: ArtifactMeta, input: ResearchHandoffRequest): string {
  const topic = record.title.replace(/^Research:\s*/i, '').trim() || record.title;
  const t = input.title?.trim() || (input.to === 'doc' ? `${DOC_TITLE[input.docType ?? 'spec']}: ${topic}` : topic);
  return t.length > RESEARCH_HANDOFF_LIMITS.title ? `${t.slice(0, RESEARCH_HANDOFF_LIMITS.title - 1)}…` : t;
}

/** The brief the agent that does the work gets: oIDE's own first message, then what the research agent asked for. */
function withBrief(first: string, brief: string): string {
  return `${first}\n\n## What the person asked for (written by the research agent)\n\n${brief.trim()}`;
}

export interface StartResearchInput {
  projectId: string;
  question: string;
  title?: string;
  location?: 'repo' | 'app-data';
  folderId?: string;
  from?: string;
  context?: ContextChip[];
  attachments?: MessageAttachment[];
  mode?: PermissionMode;
  model?: ModelSlot;
  depth?: ResearchDepth;
  source: ResearchSource;
}

/** The kind of artifact a research was started on, as telemetry names it. */
function fromKind(meta: ArtifactMeta | undefined): 'board' | 'design' | 'doc' | 'none' {
  return meta && (meta.kind === 'board' || meta.kind === 'design' || meta.kind === 'doc') ? meta.kind : 'none';
}

export class ResearchService {
  constructor(private readonly d: ResearchDeps) {}

  async start(input: StartResearchInput): Promise<{ meta: ArtifactMeta; agent: AgentSummary }> {
    const question = input.question.trim();
    if (!question) throw new IpcError('Ask a question to research.', 'invalid_input');
    const project = this.d.project(input.projectId);
    if (!project) throw new IpcError(`Unknown project ${input.projectId}`, 'not_found');
    if (input.folderId !== undefined && !this.d.folders.exists(input.folderId)) throw new IpcError(`Unknown folder ${input.folderId}`, 'not_found');
    const from = input.from !== undefined ? this.meta(input.from) : undefined;
    if (from && from.projectId !== project.id) throw new IpcError(`${from.title} belongs to another project: research from an artifact of this project.`, 'invalid_input');
    const context = this.context(project, input.context ?? []);
    const urls = context.flatMap((c) => (c.kind === 'url' ? [c.url] : []));

    const defaults = await this.d.defaults(project.id);
    // Never Bypass: a research agent reads web pages, and Auto already lets it read and write its record.
    const wanted = input.mode ?? defaults.mode;
    const mode: PermissionMode = wanted === 'bypassPermissions' ? 'auto' : wanted;
    const strategy = artifactAgentStrategy(defaults.strategy, input.model);
    const depth = input.depth ?? 'thorough';
    const attachments = input.attachments ?? [];
    const images = attachments.filter((a) => a.kind === 'image').length;

    const title = input.title?.trim() || researchTitle(question);
    const meta = await this.d.create({
      title,
      kind: 'doc',
      projectId: project.id,
      location: input.location ?? 'app-data',
      content: researchSkeleton(question),
      research: { question, ...(from ? { from: from.id } : {}) },
    });
    let agent: AgentSummary | undefined;
    try {
      // Filed where the person asked, else beside the artifact it was started on (ADR 0053).
      const folderId = input.folderId ?? (from ? this.d.folders.folderOf(from.id) : undefined);
      if (folderId) this.d.folders.place(meta.id, folderId);
      [agent] = await this.d.spawn({
        projectId: project.id,
        title: researchTitle(question),
        goal: researchBrief({
          recordId: meta.id,
          title: meta.title,
          question,
          projectPath: project.path,
          projectName: project.name,
          depth,
          ...(images ? { images } : {}),
          ...(urls.length ? { urls } : {}),
          ...(from ? { from: { id: from.id, title: from.title, kind: from.kind } } : {}),
        }),
        ...accountOf(defaults.accountId, strategy),
        workIn: 'artifact-folder',
        artifactId: meta.id,
        purpose: 'research',
        mode,
        strategy,
        context,
        techniques: [],
        extensions: [],
        ...(attachments.length ? { attachments } : {}),
      });
      if (!agent) throw new IpcError('The research agent could not be started.', 'internal');
    } catch (err) {
      // Nothing half made: the record goes with the start that failed.
      await this.d.delete(meta.id).catch((e) => this.d.log?.('could not delete the research record of a failed start', e));
      throw err;
    }
    this.d.track?.('research_started', {
      source: input.source,
      depth,
      context: countBucket(context.length),
      urls: countBucket(urls.length),
      images: countBucket(images),
      mode,
      model: input.model ? modelFamilyOf(input.model.model, input.model.model.startsWith('custom:')) : 'default',
      from: fromKind(from),
    });
    return { meta, agent };
  }

  /**
   * `research_handoff`'s check (ADR 0056, research.md › Hand-over by the agent): resolves the board, or the new
   * design's or doc's title, and checks everything without creating or starting anything. Throws with the reason
   * the research agent gets (and nobody is asked).
   */
  async handoffCheck(agentId: string, input: ResearchHandoffRequest): Promise<ResearchHandoffApproval> {
    try {
      return await this.resolveHandoff(agentId, input);
    } catch (err) {
      this.trackHandoff(input, 'refused');
      throw err;
    }
  }

  /** No hand-over after a check: the person declined (`denied`), or the prompt went away (`abandoned`, not counted). */
  handoffRelease(_agentId: string, input: ResearchHandoffRequest, outcome: 'denied' | 'abandoned'): void {
    if (outcome === 'denied') this.trackHandoff(input, 'declined');
  }

  /**
   * Hand the research over, after the person allowed it: every rule is checked again, and the work starts on what
   * the person saw (`approved`: the board, or the title). Cards: the board's planning agent, with the record as its
   * context (it proposes cards into the plan column; a person approves them). A design or a doc: a new artifact beside
   * the record and its agent, with the record as its context; when that agent cannot start, the artifact is deleted.
   */
  async handoff(agentId: string, input: ResearchHandoffRequest, approved?: ResearchHandoffApproval): Promise<ResearchHandoffResult> {
    try {
      const out = await this.startHandoff(agentId, input, approved);
      this.trackHandoff(input, 'started');
      return out;
    } catch (err) {
      this.trackHandoff(input, 'refused');
      throw err;
    }
  }

  private trackHandoff(input: ResearchHandoffRequest, outcome: 'started' | 'declined' | 'refused'): void {
    this.d.track?.('research_handoff', { to: input.to, via: 'agent', outcome });
  }

  /** The research agent's record and its project, checked. */
  private handoffRecord(agentId: string): { h: ResearchHandoffDeps; record: ArtifactMeta; project: ResearchProject } {
    const h = this.d.handoff;
    if (!h) throw new IpcError('Handing research over is not available here.', 'unavailable');
    const recordId = h.recordOf(agentId);
    if (!recordId) throw new IpcError('Only the research agent of a research record hands research over.', 'invalid_input');
    const record = this.meta(recordId);
    if (!record.research) throw new IpcError(`${record.title} is not a research record.`, 'invalid_input');
    const project = record.projectId ? this.d.project(record.projectId) : undefined;
    if (!project) throw new IpcError("The research record's project is not open in oIDE.", 'needs_project');
    // Its agents would get the record as context: a repo artifact of an untrusted project never goes there.
    if (record.location === 'repo' && !project.trusted) throw new IpcError('This project is not trusted: trust it in oIDE before handing its research over.', 'invalid_input');
    return { h, record, project };
  }

  private async resolveHandoff(agentId: string, input: ResearchHandoffRequest): Promise<ResearchHandoffApproval> {
    const { h, record, project } = this.handoffRecord(agentId);
    if (input.to !== 'cards') return { title: handoffTitle(record, input) };
    const board = await this.handoffBoard(h, record, project, input.boardId);
    h.assertRoom(board.id);
    return { title: board.title, boardId: board.id };
  }

  /** The board: `boardId`, else the board the research was started on, else the project's most recently changed board. */
  private async handoffBoard(h: ResearchHandoffDeps, record: ArtifactMeta, project: ResearchProject, boardId: string | undefined): Promise<ArtifactMeta> {
    const ofProject = (m: ArtifactMeta | undefined) => m?.kind === 'board' && m.projectId === project.id;
    if (boardId !== undefined) {
      let m: ArtifactMeta | undefined;
      try {
        m = this.d.metaOf(boardId);
      } catch {
        m = undefined;
      }
      if (!m || !ofProject(m)) throw new IpcError(`${boardId} is not a kanban board of this project. Leave boardId out, or give one that board_read reads.`, 'not_found');
      return m;
    }
    if (record.research?.from) {
      try {
        const from = this.d.metaOf(record.research.from);
        if (ofProject(from)) return from;
      } catch {
        // Deleted since: fall through to the project's boards.
      }
    }
    const boards = (await h.boards(project.id)).filter(ofProject).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!boards[0]) throw new IpcError('This project has no kanban board: ask the person to create one.', 'not_found');
    return boards[0];
  }

  private async startHandoff(agentId: string, input: ResearchHandoffRequest, approved?: ResearchHandoffApproval): Promise<ResearchHandoffResult> {
    const { h, record, project } = this.handoffRecord(agentId);
    const context: ContextChip[] = [{ kind: 'artifact', id: record.id, title: record.title }];
    if (input.to === 'cards') {
      // The board the person allowed, checked again.
      const board = await this.handoffBoard(h, record, project, approved?.boardId ?? input.boardId);
      const agent = await h.plan({ id: board.id, projectId: project.id, goal: withBrief(researchPlanGoal({ title: record.title }), input.brief), context, source: 'research' });
      return { to: 'cards', artifactId: board.id, agentId: agent.id, title: board.title, next: `The planning agent works in ${board.title}'s Agent panel; the person approves its cards.` };
    }
    const title = approved?.title ?? handoffTitle(record, input);
    const kind = input.to;
    const first =
      kind === 'design' ? researchDesignBrief({ id: record.id, title: record.title }) : researchDocBrief({ id: record.id, title: record.title, docType: input.docType ?? 'spec' });
    const meta = await h.create({ title, kind, projectId: project.id, location: record.location });
    let agent: AgentSummary;
    try {
      // Filed beside the record (ADR 0053).
      const folderId = this.d.folders.folderOf(record.id);
      if (folderId) this.d.folders.place(meta.id, folderId);
      agent = await h.startAgent({ id: meta.id, projectId: project.id, text: withBrief(first, input.brief), context, byAgent: true });
    } catch (err) {
      // Nothing half made: the new artifact goes with the agent that could not start.
      await this.d.delete(meta.id).catch((e) => this.d.log?.('could not delete the artifact of a failed hand-over', e));
      throw err;
    }
    return { to: kind, artifactId: meta.id, agentId: agent.id, title: meta.title, next: `Its agent works in the ${kind} ${meta.title}'s Agent panel, beside this record.` };
  }

  /**
   * The context chips, checked: artifacts follow `startContext`'s rules (this project, no repo artifact of an
   * untrusted project); files are relative to the project and inside it, and reach the agent as absolute paths;
   * links are http(s) only. Repeats are dropped.
   */
  private context(project: ResearchProject, chips: readonly ContextChip[]): ContextChip[] {
    const artifacts = startContext(
      { meta: (id) => this.meta(id), trusted: (id) => this.d.project(id)?.trusted === true },
      undefined,
      project.id,
      chips.filter((c) => c.kind === 'artifact'),
    );
    const out: ContextChip[] = [...artifacts];
    for (const c of chips) {
      if (c.kind === 'file') {
        if (isAbsolute(c.path) || /^[\\/]/.test(c.path)) throw new IpcError(`Give ${c.path} as a path relative to the project.`, 'invalid_input');
        let abs: string;
        try {
          abs = assertInside(project.path, resolve(project.path, c.path));
        } catch {
          throw new IpcError(`${c.path} is not inside the project.`, 'invalid_input');
        }
        if (!out.some((o) => o.kind === 'file' && o.path === abs)) out.push({ kind: 'file', path: abs, title: c.title ?? c.path });
      } else if (c.kind === 'url') {
        let url: URL;
        try {
          url = new URL(c.url);
        } catch {
          throw new IpcError(`${c.url} is not a link.`, 'invalid_input');
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new IpcError('Give web links (http or https) only.', 'invalid_input');
        if (!out.some((o) => o.kind === 'url' && o.url === url.href)) out.push({ kind: 'url', url: url.href, ...(c.title ? { title: c.title } : {}) });
      }
    }
    return out;
  }

  private meta(id: string): ArtifactMeta {
    try {
      return this.d.metaOf(id);
    } catch {
      throw new IpcError(`Unknown artifact ${id}`, 'not_found');
    }
  }
}
