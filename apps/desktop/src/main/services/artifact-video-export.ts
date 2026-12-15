import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, cp, lstat, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  ARTIFACT_LIMITS,
  checkVideoScenes,
  countBucket,
  isSafeArtifactPath,
  VIDEO_EXPORT_LIMITS,
  VIDEO_EXPORT_PATHS,
  VIDEO_SCENE_LIMITS,
  videoExportBrief,
  videoFrameSize,
  type AgentSpec,
  type AgentSpecInput,
  type AgentSummary,
  type ArtifactFile,
  type ArtifactFileContent,
  type ArtifactMeta,
  type ModelStrategy,
  type PermissionMode,
  type TelemetryEventName,
  type TelemetryEventProps,
  type VideoBriefPage,
  type VideoExportFinish,
  type VideoExportOptions,
  type VideoExportState,
  type VideoScene,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { designPageUrl } from './artifact-capture.js';
import { exportBaseName, newFolder, type ExportRenderFn, type ExportRenderOutcome } from './artifact-export.js';

/**
 * Export a design as a video made by an agent (ADR 0052, wiki video-export.md). Main never renders a video:
 *
 * - `start`: the design's refusals (as Export), the native folder dialog, then the design's files, a PNG screenshot
 *   of each page at the video's frame size and (with a voice) `speak.mjs` are staged, and a video export agent is
 *   spawned on the Wall with `videoExportBrief` as its first message. The staging becomes its scratch folder's
 *   content before its first turn (`prepareFolder`, called by AgentsService when it makes the folder).
 * - `finish` (`video_export_finish`): every ok take is copied into a new `take-<n>/` of the session's own folder
 *   inside the folder the user picked, exclusively (never over anything), with its `video/scenes.json` as
 *   `scenes.json` and on the take when it is valid (an invalid one never fails the take). Not ok: the failure is
 *   recorded.
 * - Nothing ends the session but the user archiving the agent; archiving deletes no take.
 *
 * The session's state lives on the agent (`AgentSummary.videoExport`, persisted with it), so it survives a
 * restart: `recover` only subscribes and drops staging no live video agent needs.
 */

/** The parts of the agent service a video export needs (a fake in unit tests). */
export interface VideoExportAgents {
  /** `AgentsService.spawn(spec, { artifactAgent: true, videoExport: true })`. */
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  /** A live agent (on the Wall), or undefined once archived or removed. */
  get(agentId: string): AgentSummary | undefined;
  /** Every live agent. */
  list(): AgentSummary[];
  /** An archived agent's last summary, or undefined (live, removed or unknown). Its takes still play. */
  archived?(agentId: string): AgentSummary | undefined;
  /** `Supervisor.setVideoExport`: publishes and persists the session's state. */
  setState(agentId: string, state: VideoExportState): void;
  /** An agent was archived (its last summary). */
  onArchived(fn: (s: AgentSummary) => void): () => void;
  /** What Spawn would use for this project: the default permission mode and model strategy; `accountId`: Claude Code's "Default for new agents" account (none for the default account or a custom lead). */
  defaults(projectId: string): Promise<{ mode: PermissionMode; strategy: ModelStrategy; accountId?: string }>;
}

export interface VideoExportDeps {
  metaOf(id: string): ArtifactMeta;
  /** Files of the design's current version. */
  files(id: string): Promise<ArtifactFile[]>;
  readFile(id: string, path: string): Promise<ArtifactFileContent>;
  /** The preview URL of the design's entry (`previewUrlOf`). */
  previewUrl(meta: ArtifactMeta): string;
  /** An open project. */
  hasProject(id: string): boolean;
  /** A trusted project: a repo design of an untrusted one is not handed to an agent (SEC-26). */
  trusted(id: string): boolean;
  /** The native folder dialog. */
  pickFolder(title: string): Promise<string | null>;
  /** Export's renderer (`Platform.exportArtifactPage`). Without it no page gets a screenshot. */
  render?: ExportRenderFn;
  agents: VideoExportAgents;
  /** `<userData>/video-export-staging`: never inside a repo or an artifact folder. */
  stagingRoot: string;
  /** The packaged voice helper (`resources/video/speak.mjs`). */
  speakHelper: string;
  /** A take folder was written (Show in folder may open it). */
  onWritten?(path: string): void;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?: { warn: (...a: unknown[]) => void };
  now?: () => number;
  /** One screenshot's time limit (default 30 s). */
  renderTimeoutMs?: number;
}

export type VideoExportStartResult = { status: 'started'; agentId: string } | { status: 'cancelled' };
/** A saved take: with `scenes` (how many) from a valid `video/scenes.json`, else `scenesProblem` (why none). */
export type VideoExportFinishOutcome = { saved: true; take: number; path: string; scenes?: number; scenesProblem?: string } | { saved: false };

/** A take's `video/scenes.json`: its scenes and bytes, or why it is left out (`missing`: there is none). */
type ScenesRead = { ok: true; scenes: VideoScene[]; bytes: Buffer } | { ok: false; missing: boolean; problem: string };

/** Folders of the Remotion project never copied into a take: installs, renders, model and build caches. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  'out',
  '.cache',
  '.remotion',
  '.git',
  'build',
  'dist',
  '.turbo',
  '.vite',
  '.next',
  '.parcel-cache',
  'huggingface',
  '.huggingface',
]);

/** The design's own images, icons and fonts the brief lists. */
const ASSET = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf)$/i;
const HTML_PAGE = /\.html?$/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;
/** A storyboard or README larger than this is not one. */
const TEXT_MAX = ARTIFACT_LIMITS.fileBytes;

/** Folder-safe name for an agent id. */
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'agent';

export class ArtifactVideoExportService {
  /** Starts between their spawn and the staging's hand-over: a launch waits for them. */
  private readonly inflight = new Set<Promise<unknown>>();
  /** Starts staging right now (their `pending-*` folders are theirs). */
  private starting = 0;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly unsubscribe: Array<() => void> = [];
  private closed = false;

  constructor(private readonly d: VideoExportDeps) {}

  private get now(): number {
    return (this.d.now ?? Date.now)();
  }

  /** The session of a live video export agent, or undefined. */
  state(agentId: string): VideoExportState | undefined {
    const a = this.d.agents.get(agentId);
    return a?.purpose === 'video-export' ? a.videoExport : undefined;
  }

  /** A take folder recorded on a live video export agent (Show in folder after a restart). */
  isTakePath(path: string, same: (a: string, b: string) => boolean): boolean {
    return this.d.agents.list().some((a) => a.purpose === 'video-export' && a.videoExport?.takes.some((t) => same(t.path, path)));
  }

  /**
   * The MP4 of take `n` of video export agent `agentId` (live or archived), for the `oide-video:` scheme: the real
   * path of `video.mp4` in a take folder recorded on that agent's `videoExport.takes`, only when it is a regular
   * file inside that folder and still an MP4. Undefined otherwise. Nothing from the caller is joined to a path.
   */
  async takeFile(agentId: string, n: number): Promise<string | undefined> {
    const agent = this.d.agents.get(agentId) ?? this.d.agents.archived?.(agentId);
    if (!agent || agent.id !== agentId || agent.purpose !== 'video-export') return undefined;
    const take = agent.videoExport?.takes.find((t) => t.n === n);
    if (!take || !isAbsolute(take.path)) return undefined;
    try {
      const folder = await realpath(take.path);
      const file = await realpath(join(folder, 'video.mp4'));
      if (!inside(folder, file) || !(await stat(file)).isFile() || !(await isMp4(file))) return undefined;
      return file;
    } catch {
      return undefined;
    }
  }

  /** Watch archives, and drop staging that no live video agent still needs. */
  async recover(): Promise<void> {
    this.unsubscribe.push(this.d.agents.onArchived((s) => this.onArchived(s)));
    const keep = new Set(this.d.agents.list().flatMap((a) => (a.purpose === 'video-export' ? [safeId(a.id)] : [])));
    try {
      for (const name of await readdir(this.d.stagingRoot)) {
        if (keep.has(name) || (name.startsWith('pending-') && this.starting > 0)) continue;
        await rm(join(this.d.stagingRoot, name), RM_OPTS).catch(() => undefined);
      }
    } catch {
      /* no staging yet */
    }
  }

  dispose(): void {
    this.closed = true;
    for (const u of this.unsubscribe.splice(0)) u();
  }

  /**
   * `artifacts.exportVideo`: start a video export session of design `id`. Refused like Export (only a design with
   * files, not while it is retrieved), `needs_project` without an open project, `invalid_input` for a repo design
   * of an untrusted project. Then the folder dialog: cancelled spawns nothing.
   */
  async start(id: string, options: VideoExportOptions, projectId?: string): Promise<VideoExportStartResult> {
    let meta: ArtifactMeta;
    try {
      meta = this.d.metaOf(id);
    } catch {
      throw new IpcError(`Unknown artifact ${id}`, 'not_found');
    }
    if (meta.kind !== 'design') throw new IpcError('Only designs can be exported as a video.', 'invalid_input');
    if (meta.version === 0 || meta.retrieval?.status === 'retrieving') throw new IpcError(`${meta.title} has no files to export yet.`, 'invalid_input');
    if (meta.location === 'repo' && meta.projectId && !this.d.trusted(meta.projectId)) {
      throw new IpcError(`${meta.title} is in a project you have not trusted yet: trust the project to make a video of it.`, 'invalid_input');
    }
    const own = meta.projectId && this.d.hasProject(meta.projectId) ? meta.projectId : undefined;
    const project = own ?? (projectId && this.d.hasProject(projectId) ? projectId : undefined);
    if (!project) throw new IpcError('Choose the project the video agent runs under.', 'needs_project');

    const picked = await this.d.pickFolder(`Choose where to save the video of ${meta.title}`);
    if (!picked) return { status: 'cancelled' };
    if (!isAbsolute(picked)) throw new IpcError('Choose the folder in the dialog.', 'forbidden_path');

    this.starting++;
    try {
      return await this.startIn(meta, options, project, resolve(picked));
    } finally {
      this.starting--;
    }
  }

  private async startIn(meta: ArtifactMeta, options: VideoExportOptions, projectId: string, picked: string): Promise<VideoExportStartResult> {
    const staging = join(this.d.stagingRoot, `pending-${randomUUID()}`);
    try {
      const { pages, assets } = await this.stage(meta, options, staging);
      const { mode, strategy, accountId } = await this.d.agents.defaults(projectId);
      const title = `Video of ${meta.title}`.replace(/\s+/g, ' ').trim().slice(0, 200);
      // From the spawn to the staging's hand-over a launch waits (`prepareFolder`): it may make the folder first.
      let handedOver!: () => void;
      const window = new Promise<void>((r) => (handedOver = r));
      this.inflight.add(window);
      let agent: AgentSummary | undefined;
      try {
        [agent] = await this.d.agents.spawn({
          projectId,
          ...(accountId ? { accountId } : {}),
          title,
          goal: videoExportBrief({ artifactId: meta.id, title: meta.title, options, pages, assets }),
          workIn: 'artifact-folder',
          artifactId: meta.id,
          purpose: 'video-export',
          // Never in Bypass (ADR 0052): a project that defaults to it edits the scratch folder automatically instead.
          mode: mode === 'bypassPermissions' ? 'acceptEdits' : mode,
          strategy,
          context: [],
          techniques: [],
          extensions: [],
        });
        if (!agent) throw new IpcError('The video agent could not be started.', 'internal');
        // Its launch copies this into the scratch folder (`prepareFolder`), before the first turn.
        await rename(staging, join(this.d.stagingRoot, safeId(agent.id)));
      } finally {
        this.inflight.delete(window);
        handedOver();
      }
      this.d.agents.setState(agent.id, {
        artifactId: meta.id,
        artifactTitle: meta.title.slice(0, VIDEO_EXPORT_LIMITS.title),
        options,
        picked,
        takes: [],
      });
      this.d.track?.('artifact_video_export_started', {
        duration: String(options.durationSec) as '15' | '30' | '60' | '90',
        voice: !!options.voice,
        voice_id: options.voice?.id ?? 'none',
        aspect: options.aspect,
      });
      return { status: 'started', agentId: agent.id };
    } catch (err) {
      await rm(staging, RM_OPTS).catch(() => undefined);
      throw err;
    }
  }

  /** `design/`, `assets/screens/` and (with a voice) `tools/speak.mjs` in `dir`; what the brief lists. */
  private async stage(meta: ArtifactMeta, options: VideoExportOptions, dir: string): Promise<{ pages: VideoBriefPage[]; assets: string[] }> {
    const files = (await this.d.files(meta.id)).filter((f) => isSafeArtifactPath(f.path));
    const designDir = join(dir, ...VIDEO_EXPORT_PATHS.design.split('/').filter(Boolean));
    await mkdir(designDir, { recursive: true });
    for (const f of files) {
      const dest = resolve(designDir, ...f.path.split('/'));
      const rel = relative(designDir, dest);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      const content = await this.d.readFile(meta.id, f.path);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, content.encoding === 'base64' ? Buffer.from(content.data, 'base64') : content.data, { flag: 'wx' });
    }

    // The entry first (a React design's generated page), then every other HTML page of the version.
    const pagePaths = [meta.entry, ...files.map((f) => f.path).filter((p) => HTML_PAGE.test(p) && p !== meta.entry)];
    const screensDir = join(dir, ...VIDEO_EXPORT_PATHS.screens.split('/').filter(Boolean));
    await mkdir(screensDir, { recursive: true });
    const { width, height } = videoFrameSize(options.aspect);
    const used = new Set<string>();
    const pages: VideoBriefPage[] = [];
    for (const [i, path] of pagePaths.entries()) {
      // Pages past what the brief names are not rendered (the brief counts them).
      const png = i < VIDEO_EXPORT_LIMITS.briefPages ? await this.screenshot(meta, i === 0 ? undefined : path, width, height) : undefined;
      if (!png) {
        pages.push({ path, screenshot: null });
        continue;
      }
      const name = screenName(path, used);
      await writeFile(join(screensDir, name), png, { flag: 'wx' });
      pages.push({ path, screenshot: `${VIDEO_EXPORT_PATHS.screens}${name}` });
    }

    if (options.voice) {
      const tools = join(dir, ...dirname(VIDEO_EXPORT_PATHS.speak).split('/'));
      await mkdir(tools, { recursive: true });
      await copyFile(this.d.speakHelper, join(dir, ...VIDEO_EXPORT_PATHS.speak.split('/')), fsConstants.COPYFILE_EXCL);
    }
    return { pages, assets: files.map((f) => f.path).filter((p) => ASSET.test(p)) };
  }

  /**
   * One page as a PNG at the frame size: rendered at half the size with `scale: 2` (sharp text, the same renderer
   * as Export), one at a time, within the time limit. Undefined when it fails: the brief names the page.
   */
  private async screenshot(meta: ArtifactMeta, page: string | undefined, width: number, height: number): Promise<Buffer | undefined> {
    const render = this.d.render;
    if (!render) return undefined;
    let url: string;
    try {
      url = await designPageUrl({ files: (x) => this.d.files(x), previewUrl: (m) => this.d.previewUrl(m) }, meta, page);
    } catch {
      return undefined;
    }
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ExportRenderOutcome>((r) => {
      timer = setTimeout(() => {
        ac.abort();
        r({ ok: false, reason: 'timeout', message: 'timed out' });
      }, this.d.renderTimeoutMs ?? 30_000);
    });
    try {
      const out = await Promise.race([
        render({ url, width: width / 2, height: height / 2, fullPage: false, as: 'png', scale: 2 }, ac.signal).catch(
          (err: unknown): ExportRenderOutcome => ({ ok: false, reason: 'error', message: String(err) }),
        ),
        timeout,
      ]);
      if (!out.ok || !out.data.subarray(0, 8).equals(PNG_SIGNATURE)) {
        this.d.log?.warn('a video screenshot failed', out.ok ? 'not a PNG' : out.message);
        return undefined;
      }
      return out.data;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * AgentsService made an artifact agent's scratch folder (before its first turn): a video export agent's staged
   * files go in. Waits for starts still between spawn and the staging's hand-over. Never fails the launch.
   */
  async prepareFolder(input: { agentId: string; spec: Pick<AgentSpec, 'purpose'>; path: string }): Promise<void> {
    if (input.spec.purpose !== 'video-export') return;
    await Promise.allSettled([...this.inflight]);
    const staged = join(this.d.stagingRoot, safeId(input.agentId));
    try {
      await stat(staged);
    } catch {
      return;
    }
    try {
      await cp(staged, input.path, { recursive: true, force: false, errorOnExist: false });
      await rm(staged, RM_OPTS);
    } catch (err) {
      this.d.log?.warn('could not prepare the video agent folder', err);
    }
  }

  /**
   * `video_export_finish` from agent `agentId` for design `id`. Throws (a tool error, nothing written) when it is
   * not that design's live video export agent, at the take limit, or when `video/out/video.mp4` is missing, not an
   * MP4, too large or not inside its scratch folder.
   */
  async finish(agentId: string, id: string, result: VideoExportFinish): Promise<VideoExportFinishOutcome> {
    return this.withLock(agentId, async () => {
      const agent = this.d.agents.get(agentId);
      const state = agent?.purpose === 'video-export' ? agent.videoExport : undefined;
      if (!agent || !state || state.artifactId !== id) throw new Error('Only the video export agent oIDE started for this design can deliver its takes.');
      const next = state.takes.reduce((n, t) => Math.max(n, t.n), 0) + 1;
      if (!result.ok) {
        const reason = (result.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, VIDEO_EXPORT_LIMITS.reason) || 'The agent could not make the video.';
        this.d.agents.setState(agentId, { ...state, lastFailure: { reason, at: this.now } });
        this.d.track?.('artifact_video_take', { outcome: 'failed', take: countBucket(next) });
        return { saved: false };
      }
      if (state.takes.length >= VIDEO_EXPORT_LIMITS.takes) throw new Error(`This session has saved ${VIDEO_EXPORT_LIMITS.takes} takes, the most it can. Tell the user to start a new video export.`);
      if (!agent.worktreePath) throw new Error(`${VIDEO_EXPORT_PATHS.mp4} does not exist yet: render the video first.`);
      if (!state.picked) throw new Error('oIDE does not know where to save this take. Tell the user to start a new video export.');
      const root = await realpath(agent.worktreePath);
      const files = await this.deliverables(root);
      const scenes = await this.scenesOf(root, files[0]!.from, state);

      const ts = this.now;
      let folder = state.folder;
      let made: string | undefined;
      if (!folder) {
        folder = made = await newFolder(state.picked, `${this.slugOf(state)}-video`);
      } else {
        await mkdir(folder, { recursive: true });
      }
      const take = join(folder, `take-${next}`);
      try {
        await mkdir(take); // not recursive: an existing take is never written into
      } catch (err) {
        if (made) await rm(made, RM_OPTS).catch(() => undefined);
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`take-${next} already exists in ${folder}; oIDE never writes over a take.`, { cause: err });
        throw err;
      }
      try {
        for (const f of files) {
          const dest = join(take, ...f.to.split('/'));
          await mkdir(dirname(dest), { recursive: true });
          await copyFile(f.from, dest, fsConstants.COPYFILE_EXCL);
        }
        if (scenes.ok) await writeFile(join(take, 'scenes.json'), scenes.bytes, { flag: 'wx' });
      } catch (err) {
        await rm(made ?? take, RM_OPTS).catch(() => undefined);
        throw err;
      }
      this.d.onWritten?.(take);
      const note = result.note?.trim();
      const { lastFailure: _failed, ...rest } = state;
      void _failed;
      const saved = { n: next, path: take, at: ts, ...(note ? { note } : {}), ...(scenes.ok ? { scenes: scenes.scenes } : {}) };
      this.d.agents.setState(agentId, { ...rest, folder, takes: [...state.takes, saved] });
      this.d.track?.('artifact_video_take', { outcome: 'saved', take: countBucket(next), scenes: scenes.ok ? 'valid' : scenes.missing ? 'missing' : 'invalid' });
      return { saved: true, take: next, path: take, ...(scenes.ok ? { scenes: scenes.scenes.length } : { scenesProblem: scenes.problem }) };
    });
  }

  /** The session folder's name: the design's slug, as Export names its files. */
  private slugOf(state: VideoExportState): string {
    try {
      return exportBaseName(this.d.metaOf(state.artifactId));
    } catch {
      return exportBaseName({ slug: '', title: state.artifactTitle, entry: '' });
    }
  }

  /**
   * What a take copies out of the scratch folder `root` (a realpath): the video, the storyboard and README when
   * there, and the Remotion project without installs, renders or caches. Everything is checked before anything
   * is written: inside `root`, regular files, within the limits.
   */
  private async deliverables(root: string): Promise<Array<{ from: string; to: string }>> {
    const P = VIDEO_EXPORT_PATHS;
    const mp4 = await fileInside(root, P.mp4, true);
    const st = await stat(mp4!);
    if (st.size > VIDEO_EXPORT_LIMITS.mp4Bytes) throw new Error(`${P.mp4} is larger than ${VIDEO_EXPORT_LIMITS.mp4Bytes / (1024 * 1024)} MB. Render it smaller.`);
    if (!(await isMp4(mp4!))) throw new Error(`${P.mp4} is not an MP4 file. Render it as H.264 MP4.`);
    const out: Array<{ from: string; to: string }> = [{ from: mp4!, to: 'video.mp4' }];
    for (const [rel, to] of [
      [P.storyboard, 'storyboard.md'],
      [P.readme, 'README.md'],
    ] as const) {
      const f = await fileInside(root, rel, false);
      if (!f) continue;
      if ((await stat(f)).size > TEXT_MAX) throw new Error(`${rel} is larger than 10 MB.`);
      out.push({ from: f, to });
    }
    const project = join(root, ...P.project.split('/').filter(Boolean));
    let projectReal: string | undefined;
    try {
      const st = await lstat(project);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${P.project} is not a folder inside your working folder.`);
      projectReal = await realpath(project);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (projectReal) {
      if (!inside(root, projectReal)) throw new Error(`${P.project} is not inside your working folder.`);
      const max = VIDEO_EXPORT_LIMITS.deliverableFiles;
      let bytes = 0;
      const walk = async (dir: string, rel: string[]): Promise<void> => {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          if (e.isSymbolicLink()) continue;
          if (e.isDirectory()) {
            if (!SKIPPED_DIRS.has(e.name.toLowerCase())) await walk(join(dir, e.name), [...rel, e.name]);
            continue;
          }
          if (!e.isFile()) continue;
          const path = [...rel, e.name].join('/');
          if (!isSafeArtifactPath(path)) continue;
          if (out.length >= max) throw new Error(`A take has at most ${max} files: leave generated files out of ${P.project} (node_modules, out and caches are left out already).`);
          const from = join(dir, e.name);
          bytes += (await stat(from)).size;
          if (bytes > VIDEO_EXPORT_LIMITS.mp4Bytes) throw new Error(`${P.project} is larger than ${VIDEO_EXPORT_LIMITS.mp4Bytes / (1024 * 1024)} MB without node_modules, out and caches.`);
          out.push({ from, to: `project/${path}` });
        }
      };
      await walk(projectReal, []);
    }
    return out;
  }

  /**
   * The take's `video/scenes.json` in the real scratch folder `root`: a regular file inside it (a link out is
   * refused), at most 64 KB, valid `VideoScenes` whose last scene ends within the video's length + 10%. The length is
   * the larger of the MP4's own (`mvhd`, when it says) and the one the user asked for. Never throws: a problem is
   * reported to the agent and the take is saved without scenes.
   */
  private async scenesOf(root: string, mp4: string, state: VideoExportState): Promise<ScenesRead> {
    const rel = VIDEO_EXPORT_PATHS.scenes;
    const fail = (problem: string, missing = false): ScenesRead => ({ ok: false, missing, problem });
    try {
      const file = await fileInside(root, rel, false);
      if (!file) return fail(`${rel} does not exist: write it before the next render.`, true);
      const max = VIDEO_SCENE_LIMITS.fileBytes;
      const fh = await open(file, 'r');
      let bytes: Buffer;
      try {
        const buf = Buffer.alloc(max + 1);
        const { bytesRead } = await fh.read(buf, 0, max + 1, 0);
        if (bytesRead > max) return fail(`${rel} is larger than ${max / 1024} KB.`);
        bytes = buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
      let json: unknown;
      try {
        const text = bytes.toString('utf8');
        json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
      } catch (err) {
        return fail(`${rel} is not valid JSON (${String((err as Error).message).slice(0, 200)}).`);
      }
      const length = Math.max((await mp4Seconds(mp4).catch(() => undefined)) ?? 0, state.options.durationSec);
      const r = checkVideoScenes(json, length);
      return r.ok ? { ok: true, scenes: r.scenes, bytes } : fail(`${rel} is not valid: ${r.problem}`);
    } catch (err) {
      return fail((err as Error).message);
    }
  }

  private onArchived(s: AgentSummary): void {
    if (this.closed || s.purpose !== 'video-export') return;
    this.d.track?.('artifact_video_export_closed', { takes: countBucket(s.videoExport?.takes.length ?? 0) });
    // Staging of an agent archived before it ever launched. Its takes stay where they are.
    void rm(join(this.d.stagingRoot, safeId(s.id)), RM_OPTS).catch(() => undefined);
  }

  private withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.locks.set(id, settled);
    void settled.then(() => {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    });
    return next;
  }
}

/** `assets/screens/<page>.png`: the page's path made one file name, unique within the folder. */
function screenName(page: string, used: Set<string>): string {
  const base =
    page
      .replace(/\.[^./]+$/, '')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'page';
  let name = `${base}.png`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.png`;
  used.add(name.toLowerCase());
  return name;
}

function inside(root: string, path: string): boolean {
  const r = relative(root, path);
  return !!r && !r.startsWith('..') && !isAbsolute(r) && !r.startsWith(sep);
}

/**
 * `rel` (a fixed path of VIDEO_EXPORT_PATHS) resolved with realpath inside the real scratch folder `root`, as a
 * regular file. Missing: an error when `required`, else undefined. Outside `root` (a symlink out): an error.
 */
async function fileInside(root: string, rel: string, required: boolean): Promise<string | undefined> {
  let real: string;
  try {
    real = await realpath(join(root, ...rel.split('/')));
  } catch {
    if (required) throw new Error(`${rel} does not exist: render the video there first.`);
    return undefined;
  }
  if (!inside(root, real)) throw new Error(`${rel} is not inside your working folder.`);
  if (!(await stat(real)).isFile()) throw new Error(`${rel} is not a file.`);
  return real;
}

/** An MP4 (ISO base media) file: its first box is `ftyp`, at offset 4. */
async function isMp4(path: string): Promise<boolean> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(8);
    const { bytesRead } = await fh.read(buf, 0, 8, 0);
    return bytesRead === 8 && buf.subarray(4, 8).toString('latin1') === 'ftyp';
  } finally {
    await fh.close();
  }
}

/**
 * The length in seconds an MP4's movie header (`moov` → `mvhd`) gives, or undefined when it has none or says 0
 * (a fragmented MP4 may). Reads box headers only, never the media.
 */
async function mp4Seconds(path: string): Promise<number | undefined> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const head = Buffer.alloc(32);
    const box = async (pos: number, end: number) => {
      const { bytesRead } = await fh.read(head, 0, 16, pos);
      if (bytesRead < 8) return undefined;
      let len = head.readUInt32BE(0);
      let hdr = 8;
      if (len === 1) {
        if (bytesRead < 16) return undefined;
        len = Number(head.readBigUInt64BE(8));
        hdr = 16;
      } else if (len === 0) len = end - pos;
      return len < hdr ? undefined : { type: head.toString('latin1', 4, 8), len, hdr };
    };
    let pos = 0;
    let end = size;
    for (let i = 0; i < 1000 && pos + 8 <= end; i++) {
      const b = await box(pos, end);
      if (!b) return undefined;
      if (b.type === 'moov') {
        end = Math.min(pos + b.len, size);
        pos += b.hdr;
        continue;
      }
      if (b.type === 'mvhd') {
        const { bytesRead } = await fh.read(head, 0, 32, pos + b.hdr);
        const v1 = head[0] === 1;
        if (bytesRead < (v1 ? 32 : 20)) return undefined;
        const scale = head.readUInt32BE(v1 ? 20 : 12);
        const duration = v1 ? Number(head.readBigUInt64BE(24)) : head.readUInt32BE(16);
        return scale > 0 && duration > 0 && duration !== 0xffffffff ? duration / scale : undefined;
      }
      pos += b.len;
    }
    return undefined;
  } finally {
    await fh.close();
  }
}
