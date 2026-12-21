import { isAbsolute, resolve } from 'node:path';
import {
  countBucket,
  modelFamilyOf,
  researchBrief,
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
  type ResearchInfo,
  type ResearchSource,
  type TelemetryEventName,
  type TelemetryEventProps,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { assertInside } from '../security/paths.js';
import { accountOf, artifactAgentStrategy, startContext } from './artifact-agent.js';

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
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?: (message: string, err?: unknown) => void;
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
