import type { ArtifactContext, OrchestratorGuideBackend } from '@oide/mcp-server';
import {
  GUIDE_EXAMPLES_ID,
  guideSections,
  landingModeOf,
  lineSummary,
  missingStations,
  NEEDS_YOU,
  parseBoard,
  parseFeatureFile,
  PROJECT_STATUS_LIMITS,
  readinessStations,
  readyCount,
  resolveRoles,
  searchGuide,
  type AgentSummary,
  type ArtifactMeta,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type FeatureFile,
  type GuideSection,
  type IpcResult,
  type KanbanBoard,
  type OideGuideInput,
  type Project,
  type ProjectStatusAnswer,
  type ProjectStatusInput,
  type ProjectStatusReport,
  type Settings,
  type Station,
  type StatusAgent,
  type StatusBoard,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';

/**
 * The orchestrator's knowledge (ADR 0059, wiki orchestrator.md › The feature map and project status): main's side of
 * `oide_guide` and `project_status`. Only the live orchestrator may call them; every call checks it again here.
 * - The feature map (`resources/orchestrator/features/*.md`, one file per oIDE capability), the worked examples
 *   (`resources/orchestrator/examples.md`) and the user guide (`docs/site/guide/**`) are bundled into main as text, so
 *   the packaged app carries them with no file paths to resolve.
 * - `project_status` reads live state through `dispatch`, the window's own router, with the same commands the
 *   readiness panel calls, and runs the panel's own `readinessStations`; its `line` part is `lineSummary` of the
 *   Autopilot screen's own `autopilot.runs`. Nothing is remembered between calls.
 */

// Bundled as text by electron-vite and Vitest (`import.meta.glob` with `?raw`).
const FEATURE_SOURCES = import.meta.glob<string>('../../../resources/orchestrator/features/*.md', { query: '?raw', import: 'default', eager: true });
const EXAMPLES_SOURCES = import.meta.glob<string>('../../../resources/orchestrator/examples.md', { query: '?raw', import: 'default', eager: true });
const GUIDE_SOURCES = import.meta.glob<string>('../../../../../docs/site/guide/**/*.md', { query: '?raw', import: 'default', eager: true });

/** The bundled sources: feature file name → text, the examples, and guide page (relative to `docs/site/guide`) → text. */
export interface GuideSources {
  features: Readonly<Record<string, string>>;
  examples: string;
  guide: Readonly<Record<string, string>>;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The sources bundled into main. */
export function bundledGuideSources(): GuideSources {
  const features = Object.fromEntries(Object.entries(FEATURE_SOURCES).map(([p, t]) => [baseName(p), t]));
  const guide = Object.fromEntries(Object.entries(GUIDE_SOURCES).map(([p, t]) => [p.slice(p.indexOf('/guide/') + '/guide/'.length), t]));
  return { features, examples: Object.values(EXAMPLES_SOURCES)[0] ?? '', guide };
}

/** The feature map, parsed: every feature file by id (file name without `.md`), in name order. */
export function parseFeatureMap(features: Readonly<Record<string, string>>): Map<string, FeatureFile> {
  const out = new Map<string, FeatureFile>();
  for (const name of Object.keys(features).sort()) {
    const file = parseFeatureFile(features[name]!);
    out.set(name.replace(/\.md$/, ''), file);
  }
  return out;
}

export interface OrchestratorGuideDeps {
  isOrchestrator(agentId: string): boolean;
  /** The window's router (`IpcRouter.dispatch`). */
  dispatch(request: { command: string; input?: unknown }): Promise<IpcResult<unknown>>;
  /** Defaults to the bundled sources. */
  sources?: GuideSources;
  now?(): number;
}

/** `project_status` with no project open: what still works, and that it offers to add one. */
const NO_PROJECT =
  `No project is open in oIDE yet. Tell the person so when it matters, and offer to add one: a new repository, a clone or a folder they have (oide_guide { feature: "projects" }). Until then you can answer questions about oIDE, change settings and write docs, designs and whiteboards; every agent (an artifact's too), Autopilot and landing need a project.`;

const NOT_ORCHESTRATOR = "These tools are only for oIDE's orchestrator.";

export class OrchestratorGuideService implements OrchestratorGuideBackend {
  private readonly sources: GuideSources;
  private features?: Map<string, FeatureFile>;
  private sections?: GuideSection[];

  constructor(private readonly d: OrchestratorGuideDeps) {
    this.sources = d.sources ?? bundledGuideSources();
  }

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  // ---- oide_guide ----

  guide(ctx: ArtifactContext, input: OideGuideInput): unknown {
    this.caller(ctx);
    const features = this.featureMap();
    if (input.feature) {
      const id = input.feature.trim().toLowerCase().replace(/\.md$/, '');
      if (id === GUIDE_EXAMPLES_ID) return { id, text: this.sources.examples };
      const f = features.get(id);
      if (!f) return { ok: false, error: `No feature "${input.feature}". Call oide_guide with no argument for the index.`, features: [...features.keys()] };
      return { ...f.meta, text: f.body };
    }
    if (input.search) {
      const hits = searchGuide(this.allSections(), input.search);
      return hits.length ? { search: input.search, hits } : { search: input.search, hits, note: 'Nothing matched every word. Try fewer or other words, or read the feature index.' };
    }
    return {
      features: [...features.entries()].map(([id, f]) => ({ id, title: f.meta.title, summary: f.meta.summary })),
      examples: { id: GUIDE_EXAMPLES_ID, summary: 'Worked examples: different tasks and the plan a good orchestrator might propose, with the reasoning. Examples, not scripts.' },
      guide: Object.keys(this.sources.guide).sort(),
      note: 'Read a feature with { feature: id }; search the feature map and the user guide with { search }. Compose the lightest plan that fits; check where the person is with project_status first.',
    };
  }

  private featureMap(): Map<string, FeatureFile> {
    this.features ??= parseFeatureMap(this.sources.features);
    return this.features;
  }

  private allSections(): GuideSection[] {
    this.sections ??= [
      ...[...this.featureMap().entries()].flatMap(([id, f]) => guideSections('feature', id, f.body)),
      ...guideSections('feature', GUIDE_EXAMPLES_ID, this.sources.examples),
      ...Object.entries(this.sources.guide).flatMap(([page, text]) => guideSections('guide', page, text)),
    ];
    return this.sections;
  }

  // ---- project_status ----

  async projectStatus(ctx: ArtifactContext, input: ProjectStatusInput): Promise<ProjectStatusAnswer> {
    this.caller(ctx);
    const projects = await this.read('projects.list', undefined);
    const listed = projects.map((p) => ({ id: p.id, name: p.name }));
    let project: Project | undefined;
    let artifact: ProjectStatusAnswer['artifact'];
    if (input.artifactId) {
      const got = await this.read('artifacts.get', { id: input.artifactId });
      const meta = got.meta;
      const folders = await this.read('artifacts.folders', {});
      const folder = folderName(folders, meta.id);
      const planned = meta.kind === 'design' ? await this.tryRead('artifacts.designPlanned', { id: meta.id }) : undefined;
      artifact = { id: meta.id, title: meta.title, kind: meta.kind, ...(meta.projectId ? { projectId: meta.projectId } : {}), ...(folder ? { folder } : {}), ...(planned ? { plannedInto: planned.boardId } : {}) };
      project = meta.projectId ? projects.find((p) => p.id === meta.projectId) : undefined;
      if (!project) return { projects: listed, artifact, note: meta.projectId ? "The artifact's project is not open in oIDE." : 'The artifact belongs to no project (it lives in oIDE, not in a repository).' };
    } else if (input.projectId) {
      project = projects.find((p) => p.id === input.projectId);
      if (!project) throw new IpcError(`No open project ${input.projectId}. Call project_status with no argument for the open projects.`, 'not_found');
    } else if (projects.length === 1) project = projects[0];
    else if (projects.length === 0) return { projects: listed, note: NO_PROJECT };
    else return { projects: listed, note: 'Several projects are open: call project_status with the projectId the person means.' };
    return { projects: listed, status: await this.report(project!), ...(artifact ? { artifact } : {}) };
  }

  /** One open project's live state, for main's own use (the orchestrator's plans check their steps against it). */
  async statusOf(projectId: string): Promise<ProjectStatusReport | undefined> {
    const project = (await this.read('projects.list', undefined)).find((p) => p.id === projectId);
    return project ? this.report(project) : undefined;
  }

  private async report(project: Project): Promise<ProjectStatusReport> {
    const projectId = project.id;
    const trusted = project.trusted;
    const [settings, artifacts, folders, autopilot, agents, remote, gh, runs] = await Promise.all([
      this.tryRead('settings.get', undefined),
      this.read('artifacts.list', { projectId }),
      this.tryRead('artifacts.folders', {}),
      this.tryRead('autopilot.status', {}),
      this.tryRead('agents.list', undefined),
      this.tryRead('git.prAvailable', { projectId }),
      this.tryRead('git.prAvailable', {}),
      // The line: the Autopilot screen's own past runs (the same `lineRuns`), never a second count.
      this.tryRead('autopilot.runs', { range: '7d', projectId }),
    ]);

    // Artifacts by kind and folder, newest first.
    const sorted = [...artifacts].sort((a, b) => b.updatedAt - a.updatedAt);
    const byKind: Record<string, number> = {};
    const byFolderCount = new Map<string, number>();
    for (const a of sorted) {
      byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
      const f = folders ? (folderName(folders, a.id) ?? '(no folder)') : '(no folder)';
      byFolderCount.set(f, (byFolderCount.get(f) ?? 0) + 1);
    }
    const items = sorted.slice(0, PROJECT_STATUS_LIMITS.artifacts).map((a) => {
      const folder = folders ? folderName(folders, a.id) : undefined;
      return { id: a.id, title: a.title, kind: a.kind, ...(folder ? { folder } : {}) };
    });

    // Which design each board was planned from (Plan the build records it on the design).
    const designs = sorted.filter((a) => a.kind === 'design');
    const planned = await Promise.all(designs.map(async (d) => ({ d, p: await this.tryRead('artifacts.designPlanned', { id: d.id }) })));

    const boardMetas = sorted.filter((a) => a.kind === 'board').slice(0, PROJECT_STATUS_LIMITS.boards);
    const readiness = await this.readiness(project, settings);
    const { checks } = readiness;

    const boards: StatusBoard[] = [];
    for (const meta of boardMetas) {
      const board = await this.board(meta);
      if (!board) continue;
      const roles = resolveRoles(board);
      const cards = { queue: 0, inProgress: 0, inReview: 0, done: 0, other: 0, total: board.cards.length };
      for (const c of board.cards) {
        if (c.column === roles.queue) cards.queue++;
        else if (c.column === roles.inProgress) cards.inProgress++;
        else if (c.column === roles.inReview) cards.inReview++;
        else if (roles.done.includes(c.column)) cards.done++;
        else cards.other++;
      }
      const stations = readiness.of(board);
      const ap = autopilot?.boards.find((b) => b.boardId === meta.id);
      boards.push({
        id: meta.id,
        title: meta.title,
        cards,
        plannedFrom: planned.filter(({ p }) => p?.boardId === meta.id).map(({ d, p }) => ({ designId: d.id, title: d.title, version: p!.version })),
        autopilot: { on: autopilot ? ap?.enabled === true : null, ...(ap?.enabled && ap.holding ? { blocked: ap.holding } : {}) },
        readiness: { ...readyCount(stations), stations: stations.map((s) => ({ id: s.id, name: s.name, state: s.state, text: s.text, ...(s.detail ? { detail: s.detail } : {}) })) },
      });
    }

    // Live agents of this project (not the orchestrator), and those that need the person.
    const live = (agents ?? []).filter((a) => a.projectId === projectId && !a.archived && a.kind !== 'orchestrator');
    const view = (a: AgentSummary): StatusAgent => ({ id: a.id, title: a.title, status: a.status, kind: agentKind(a) });
    const needsYou = live.filter((a) => NEEDS_YOU.has(a.status) || !!a.pendingPermission);

    const line = runs ? lineSummary(runs, live) : undefined;

    const ghOk = gh ? gh.available : null;
    const remoteOk = remote ? remote.available || !/no git remote/i.test(remote.reason ?? '') : null;
    return {
      project: { id: projectId, name: project.name, trusted },
      git: {
        repo: true,
        remote: remoteOk,
        gh: ghOk,
        ...(remoteOk === false ? { note: 'No git remote: pull requests, main CI and pushing need one (a new GitHub repository or a remote added in a terminal).' } : ghOk === false ? { note: 'The GitHub CLI (gh) is not installed or not signed in: the person signs in with gh in a terminal.' } : {}),
      },
      // Checks are read only in a trusted project, as the panel does.
      checks: checks ? { declared: checks.checks.length, accepted: checks.accepted } : null,
      artifacts: {
        total: sorted.length,
        byKind,
        byFolder: [...byFolderCount.entries()].map(([folder, count]) => ({ folder, count })),
        items,
        ...(sorted.length > items.length ? { more: sorted.length - items.length } : {}),
      },
      boards,
      // Not read is unknown, never "off": the orchestrator says what this shows.
      autopilot: autopilot ? { paused: autopilot.paused, boardsOn: boards.filter((b) => b.autopilot.on).length } : { paused: null, boardsOn: null },
      ...(line ? { line } : {}),
      agents: { live: live.slice(0, PROJECT_STATUS_LIMITS.agents).map(view), needsYou: needsYou.map(view) },
    };
  }

  /** The stations a board's readiness panel shows as missing, read now; none for a board that can't be read. */
  async missingStations(boardId: string): Promise<Station[]> {
    const { meta, content } = await this.read('artifacts.get', { id: boardId });
    const project = meta.projectId ? (await this.read('projects.list', undefined)).find((p) => p.id === meta.projectId) : undefined;
    if (!project) return [];
    const readiness = await this.readiness(project, await this.tryRead('settings.get', undefined));
    return missingStations(readiness.of(parseBoard(content)));
  }

  /** A project's readiness inputs, through the commands the readiness panel calls and only where it calls them; `of`: the stations of one of its boards. */
  private async readiness({ id: projectId, trusted }: Project, settings: Settings | undefined) {
    // As the panel: the pull request is read when work lands as one, the base branch rules while auto-merge is on too.
    const landingOn = !!settings && landingModeOf(settings, projectId) === 'pull_request';
    const mergeOn = settings?.agents.landing.autoMerge[projectId]?.on === true;
    const [pool, checks, humanPaths, pr, guard, mainCi, readyWorktrees] = await Promise.all([
      this.poolInfo(),
      trusted ? this.tryReadNull('checks.forProject', { projectId }) : Promise.resolve(undefined),
      this.tryReadNull('settings.humanPaths', { projectId }),
      trusted && landingOn ? this.tryReadNull('git.prAvailable', { projectId }) : Promise.resolve(undefined),
      trusted && landingOn && mergeOn ? this.tryReadNull('git.autoMergeGuard', { projectId }) : Promise.resolve(undefined),
      trusted ? this.tryReadNull('git.mainCi', { projectId }) : Promise.resolve(undefined),
      trusted ? this.tryReadNull('git.readyWorktrees', { projectId }) : Promise.resolve(null),
    ]);
    const of = (board: KanbanBoard) => readinessStations({ board, project: { trusted }, settings: settings ?? null, projectId, checks, humanPaths, pr, guard, mainCi, pool, readyWorktrees });
    return { checks, of };
  }

  /** The Accounts station's inputs: account usage and each agent CLI's detection (as the stores read them). */
  private async poolInfo() {
    const [usage, claude, codex, antigravity] = await Promise.all([
      this.tryRead('accounts.usage', undefined),
      this.tryReadNull('providers.detect', { provider: 'claude' }),
      this.tryReadNull('providers.detect', { provider: 'codex' }),
      this.tryReadNull('providers.detect', { provider: 'antigravity' }),
    ]);
    return { usage: usage ?? [], claude, codex, antigravity, now: this.d.now?.() ?? Date.now() };
  }

  private async board(meta: ArtifactMeta): Promise<KanbanBoard | undefined> {
    const got = await this.tryRead('artifacts.get', { id: meta.id });
    if (!got) return undefined;
    try {
      return parseBoard(got.content);
    } catch {
      return undefined;
    }
  }

  /** A command's output, or throws with the router's message. */
  private async read<K extends CommandName>(command: K, input: CommandInput<K> | undefined): Promise<CommandOutput<K>> {
    const r = await this.d.dispatch({ command, ...(input === undefined ? {} : { input }) });
    if (!r.ok) throw new IpcError(r.error.message, r.error.code ?? 'internal');
    return r.value as CommandOutput<K>;
  }

  /** A command's output, or undefined when it failed (a part of the status that could not be read). */
  private async tryRead<K extends CommandName>(command: K, input: CommandInput<K> | undefined): Promise<CommandOutput<K> | undefined> {
    try {
      return await this.read(command, input);
    } catch {
      return undefined;
    }
  }

  /** As the readiness panel's `invokeOr(…, null)`: null when it could not be read. */
  private async tryReadNull<K extends CommandName>(command: K, input: CommandInput<K>): Promise<CommandOutput<K> | null> {
    return (await this.tryRead(command, input)) ?? null;
  }

  private caller(ctx: ArtifactContext): void {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(NOT_ORCHESTRATOR, 'forbidden');
  }
}

/** The folder path ("Specs › Old") an artifact is filed in, or undefined at the root. */
function folderName(folders: CommandOutput<'artifacts.folders'>, artifactId: string): string | undefined {
  const byId = new Map(folders.folders.map((f) => [f.id, f] as const));
  let id: string | undefined = folders.placement[artifactId];
  const names: string[] = [];
  for (let i = 0; id && i < 20; i++) {
    const f = byId.get(id);
    if (!f) break;
    names.unshift(f.name);
    id = f.parentId;
  }
  return names.length ? names.join(' › ') : undefined;
}

/** What an agent is, in a word the orchestrator can say. */
function agentKind(a: AgentSummary): string {
  if (a.reviewOf) return 'reviewer';
  if (a.boardPlan) return 'board planner';
  if (a.boardTriage) return 'board triage';
  if (a.videoExport) return 'video export';
  if (a.purpose === 'research') return 'research';
  if (a.artifactId) return 'artifact agent';
  if (a.schedule) return 'scheduled';
  if (a.autopilot) return 'autopilot builder';
  return 'builder';
}
