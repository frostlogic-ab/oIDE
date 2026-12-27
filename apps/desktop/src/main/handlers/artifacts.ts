import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pathKey } from '@oide/git';
import { classifyDesignLink, type ArtifactMeta, type ArtifactUploads } from '@oide/protocol';
import { ArtifactFolderError, type BoardApprovalInfo } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { designPageUrl } from '../services/artifact-capture.js';
import { WORKING } from '../services/artifact-agent.js';
import { exportDesign } from '../services/artifact-export.js';
import { PreviewDraftError, previewUrlOf, versionPreviewUrlOf } from '../services/artifact-preview.js';
import type { Services } from '../services/index.js';
import { wasPicked } from './extensions.js';
import { boardFlow } from '../services/usage-stats.js';
import { closedCards } from '../services/board-follow.js';
import { liveOnCard } from '../services/card-changes.js';
import { designChangesCommand } from '../services/design-changes.js';
import { designAssets, designSourceInfo, runDesignEdits } from '../services/design-edits.js';
import { designRulesInfo, isMarkdownPath, writeDesignRules } from '../services/design-rules.js';
import { listCheckoutFiles } from '../services/file-search.js';
import { FigmaConnectorChecker } from '../services/figma-connector.js';

const OK = { ok: true as const };

function wrap<T>(p: Promise<T>): Promise<T> {
  return p.catch((err: Error) => {
    if (err instanceof IpcError) throw err;
    if (/^Unknown artifact/.test(err.message)) throw new IpcError(err.message, 'not_found');
    const code = (err as unknown as { code?: unknown }).code;
    // An import refused before anything was created carries its reason (telemetry only, never shown).
    const reason = (err as unknown as { reason?: unknown }).reason;
    throw new IpcError(err.message, typeof code === 'string' && !/^E[A-Z]+$/.test(code) ? code : 'artifact_failed', typeof reason === 'string' ? reason : undefined);
  });
}

/**
 * Files the page sent, as files in a private folder while `use` imports them: they then pass every check a picked file
 * does. The folder is always removed. `ArtifactUploads` has made each name a plain, safe file name.
 */
async function withUploads<T>(uploads: ArtifactUploads, use: (paths: string[]) => Promise<T>): Promise<T> {
  if (!uploads.length) return use([]);
  const dir = await mkdtemp(join(tmpdir(), 'oide-upload-'));
  try {
    const paths: string[] = [];
    for (const f of uploads) {
      const path = join(dir, f.name);
      await writeFile(path, Buffer.from(f.dataBase64, 'base64'), { flag: 'wx', mode: 0o600 });
      paths.push(path);
    }
    return await use(paths);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** artifacts.* (and the preview URL scheme served by services/electron-platform.ts) */
export function registerArtifactHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const a = s.artifacts;
  const registerRoot = (meta: ArtifactMeta) => {
    if (meta.location === 'repo' && meta.projectId) ctx.roots.add(a.root('repo', meta.projectId), 'artifact');
  };
  const metaOf = (id: string): ArtifactMeta => {
    try {
      return a.metaOf(id);
    } catch {
      throw new IpcError(`Unknown artifact ${id}`, 'not_found');
    }
  };
  /** Why an artifact may not move or go with its folder now: a retrieval runs, or one of its agents is on a turn. */
  const busyOf = (meta: ArtifactMeta): { reason: 'busy_retrieval' | 'busy_agent'; text: string; agent?: string } | undefined => {
    if (meta.retrieval?.status === 'retrieving') return { reason: 'busy_retrieval', text: 'being retrieved' };
    const working = s.agents.list().find((x) => x.artifactId === meta.id && !x.archived && WORKING.has(x.status));
    return working ? { reason: 'busy_agent', text: `${working.title} is working on it`, agent: working.title } : undefined;
  };
  const needsRepoProject = (location: string | undefined, projectId: string | undefined) => {
    if (location === 'repo' && !projectId) throw new IpcError('Repo artifacts need a project', 'invalid_input');
  };
  router.register('artifacts.list', ({ projectId, kind }) => a.list({ ...(projectId ? { projectId } : {}), ...(kind ? { kind } : {}) }));
  router.register('artifacts.get', ({ id }) => wrap(a.get(id)));
  router.register('artifacts.create', async ({ title, kind, projectId, location, content }) => {
    if (projectId) s.projects.require(projectId);
    needsRepoProject(location, projectId);
    const meta = await wrap(a.create({ title, kind, location, ...(projectId ? { projectId } : {}), ...(content !== undefined ? { content } : {}) }));
    registerRoot(meta);
    return meta;
  });
  router.register('artifacts.save', ({ id, content, note, baseVersion }) => wrap(a.save(id, content, { author: 'user', ...(note ? { note } : {}), ...(baseVersion ? { baseVersion } : {}) })));
  router.register('artifacts.rename', ({ id, title }) => wrap(a.rename(id, title)));
  // Between Personal and the project's repository (the store copies the folder under the artifact's
  // lock). Nothing moves while a retrieval or one of its agents may be writing to the old folder.
  router.register('artifacts.move', async ({ id, location, projectId }) => {
    if (projectId) {
      try {
        s.projects.require(projectId);
      } catch (err) {
        throw new IpcError((err as Error).message, 'not_found', 'unknown_project');
      }
    }
    const meta = metaOf(id);
    if (location === 'repo' && !meta.projectId && !projectId) throw new IpcError('Repo artifacts need a project: pick the project whose repository it moves into.', 'invalid_input', 'needs_project');
    const busy = busyOf(meta);
    if (busy?.reason === 'busy_retrieval') throw new IpcError(`${meta.title} is being retrieved. Move it once the retrieval ends.`, 'busy', 'busy_retrieval');
    if (busy) throw new IpcError(`${busy.agent} is still working on this artifact. Move it once its turn ends.`, 'busy', 'busy_agent');
    const moved = await wrap(a.move(id, { location, ...(projectId ? { projectId } : {}) }));
    registerRoot(moved);
    // Nothing serves the old folder: drafts were of its files, the snapshot is taken again from the new one.
    s.previewDrafts.clear(id);
    void s.thumbnails.forget(id);
    // The store's onChange sends `artifacts.changed` with `change: 'moved'` (services/core.ts).
    return moved;
  });
  // Design rules (artifacts.md › Design rules). The store refuses a project file outside the project.
  router.register('artifacts.designRules', async ({ id }) => {
    metaOf(id);
    const { ref: _ref, ...info } = await designRulesInfo({ metaOf: (x) => a.metaOf(x), project: (p) => s.projects.get(p) }, id);
    void _ref;
    return info;
  });
  router.register('artifacts.setDesignRules', ({ id, rules }) => wrap(a.setDesignRules(id, rules ?? undefined)));
  router.register('artifacts.designRulesOptions', async ({ projectId, repoOnly }) => {
    // `repoOnly`: a repo design or the project default, shared through git, may follow only the project's repo docs.
    const docs = (await a.list({ kind: 'doc' })).filter((d) => d.version > 0 && (!repoOnly || (d.location === 'repo' && d.projectId === projectId)));
    // The project's own docs first, then the others (app-data docs and other projects').
    docs.sort((x, y) => Number(y.projectId === projectId) - Number(x.projectId === projectId));
    const project = projectId ? s.projects.require(projectId) : undefined;
    const max = 500;
    const files = project ? (await listCheckoutFiles(project.path).catch(() => ({ paths: [] as string[] }))).paths.filter(isMarkdownPath).sort() : [];
    return { docs: docs.map((d) => ({ id: d.id, title: d.title })), files: files.slice(0, max), truncated: files.length > max, ...(project ? { projectTrusted: project.trusted } : {}) };
  });
  // Write them from the project…: a repo doc set as the project's default, written by its agent from the project's code.
  router.register('artifacts.writeDesignRules', ({ projectId, designId }) =>
    writeDesignRules(
      {
        project: (id) => s.projects.get(id),
        metaOf: (id) => a.metaOf(id),
        saveConfig: (path, patch) => s.store.settings.saveProjectConfig(path, patch),
        createDoc: async ({ title, projectId: pid, content }) => {
          const meta = await wrap(a.create({ title, kind: 'doc', location: 'repo', projectId: pid, content }));
          registerRoot(meta);
          return meta;
        },
        deleteDoc: (id) => a.delete(id),
        startAgent: (input) => s.artifactAgents.start(input),
        setDesignRules: (id, rules) => wrap(a.setDesignRules(id, rules)),
      },
      { projectId, ...(designId ? { designId } : {}) },
    ),
  );
  /** Delete one artifact (Delete…, and each artifact of a deleted folder): versions, pins and uses go; a repo artifact's removal waits in Source Control. */
  const deleteArtifact = async (id: string) => {
    // A running retrieval stops first, so its agent does not hand files to an artifact that is gone.
    if (metaOf(id).retrieval?.status === 'retrieving') await s.retrieval.cancel(id).catch(() => undefined);
    if (!(await wrap(a.delete(id)))) throw new IpcError(`Unknown artifact ${id}`, 'not_found');
    void s.thumbnails.forget(id);
    // Its artifact agent has nothing left to edit: stop it and archive it with its folder.
    for (const agent of s.agents.list().filter((x) => x.artifactId === id)) {
      await s.agents.supervisor.stop(agent.id).catch(() => undefined);
      await s.agents.archiveAgent(agent.id, { reason: 'archived-by-user', deleteWorktree: true }).catch((err) => ctx.log.warn('could not archive the artifact agent', err));
    }
  };
  router.register('artifacts.delete', async ({ id }) => {
    await deleteArtifact(id);
    return OK;
  });
  // Boards (ADR 0022): the user's changes are the same operations agents send through board_update,
  // applied by the store under the artifact's lock (all or nothing, one version per call).
  // A card the user moves or adds into the queue column here is approved by the user (ADR 0037): the
  // approval is kept in oIDE's database, never in board.json, and only this path (and boardApprove)
  // writes one. The same move from an agent (board_update) approves nothing.
  // A card that already existed is approved only if it still reads as the screen showed it (`seen`).
  // Images pasted into a card's description travel with the batch that saves it (one version), checked by the store.
  router.register('artifacts.boardApply', async ({ id, ops, seen, images }) => {
    // Flow (Usage › Flow): an agent the user started from a card (Spawn links it here). The card's
    // approval is read before the change, which may drop it; only one that still holds counts.
    const links = ops.flatMap((op) => (op.op === 'link_agent' ? [{ cardId: op.cardId, agentId: op.agentId }] : []));
    const approvals = links.length ? await a.boardApprovals(id).catch(() => ({}) as Awaited<ReturnType<typeof a.boardApprovals>>) : {};
    const out = await wrap(a.updateBoard(id, ops, { author: 'user' }, { approve: { seen: seen ?? {} }, ...(images?.length ? { images } : {}) }));
    // The person's own title and description edits: only those can be sent to a card's agent.
    s.cardChanges.noteUserEdit(id, ops, out.board);
    // A card the person closed (Won't do) or deleted while its agent works: the board offers to stop it.
    const closed = closedCards(out.before, out.board, out.moves).flatMap((c) => {
      const live = c.agentIds.flatMap((agentId) => {
        const agent = s.agents.supervisor.get(agentId);
        return liveOnCard(agent) ? [{ id: agent.id, title: agent.title, autopilot: !!agent.autopilot }] : [];
      });
      return live.length ? [{ cardId: c.cardId, cardTitle: c.cardTitle, how: c.how, ...(c.column !== undefined ? { column: c.column } : {}), agents: live }] : [];
    });
    for (const c of closed) for (const ag of c.agents) ctx.telemetry?.service.track('board_change_reached_agent', { kind: 'stop_offered', autopilot: ag.autopilot });
    for (const l of links) {
      const ap = approvals[l.cardId];
      s.agents.noteCardStarted(l.agentId, id, l.cardId, ap?.state === 'approved' ? ap.at : undefined);
    }
    return { meta: out.meta, board: out.board, results: out.results, ...(out.approved.length ? { approved: out.approved } : {}), ...(closed.length ? { closed } : {}) };
  });
  router.register('artifacts.boardApprovals', async ({ id }) => {
    const meta = metaOf(id);
    if (meta.kind !== 'board') throw new IpcError('Only kanban boards have card approvals.', 'invalid_input');
    const cards: Record<string, BoardApprovalInfo & { by?: 'person' | 'setting' }> = { ...(await wrap(a.boardApprovals(id))) };
    // Fix main on its own: oIDE's fixer card, approved by the person's setting (ADR 0037 amendment 2026-12-07).
    if (meta.projectId) {
      const { board } = await wrap(a.readBoard(id));
      Object.assign(cards, s.mainFix.approvals(meta.projectId, id, board));
    }
    return { cards };
  });
  // The board header's flow line (Usage › Flow numbers for the board's cards). Local only: never sent.
  router.register('usage.boardFlow', ({ id }) => {
    if (metaOf(id).kind !== 'board') throw new IpcError('Only kanban boards have a flow line.', 'invalid_input');
    return boardFlow(s.store, id);
  });
  router.register('artifacts.boardApprove', async ({ id, cardId, seen, ready }) => {
    if (metaOf(id).kind !== 'board') throw new IpcError('Only kanban boards have card approvals.', 'invalid_input');
    // `ready`: Approve as it is (ADR 0057), the person's own verdict on a card triage sent back to them.
    const record = await wrap(a.approveBoardCard(id, cardId, seen, ready ? { ready: true } : {}));
    return { at: record.approvedAt };
  });
  router.register('artifacts.restore', ({ id, version, baseVersion }) => wrap(a.restore(id, version, { author: 'user', ...(baseVersion !== undefined ? { baseVersion } : {}) })));
  router.register('artifacts.readVersion', async ({ id, version }) => ({ content: await wrap(a.readVersion(id, version)) }));
  // What changed in a design between two versions (screen-artifacts.md › History › What changed).
  router.register('artifacts.designChanges', (input) => designChangesCommand(a, input));
  // A file import must be a file the user picked with dialog.pickFile or dropped (never an arbitrary
  // renderer path). Main never fetches the link: claude.ai has no public content API, oIDE never uses
  // the user's claude.ai sign-in or a Figma token, so pasted content comes from the user; a link alone goes through
  // artifacts.importLink (an agent retrieves it, ADR 0014).
  router.register('artifacts.import', async ({ url, content, filePath, title, kind, projectId, location }) => {
    if (projectId) s.projects.require(projectId);
    needsRepoProject(location, projectId);
    if (filePath && content !== undefined) throw new IpcError('Paste the content or pick a file, not both.', 'invalid_input');
    const where = { ...(title ? { title } : {}), ...(kind ? { kind } : {}), ...(projectId ? { projectId } : {}), ...(location ? { location } : {}) };
    let meta;
    if (filePath) {
      if (!wasPicked(s, filePath)) throw new IpcError('Pick the file with the file dialog first.', 'forbidden_path');
      meta = await wrap(a.importFile({ filePath, ...(url ? { url } : {}), ...where }));
    } else if (url || content !== undefined) {
      meta = await wrap(a.importUrl({ ...(url ? { url } : {}), ...(content !== undefined ? { content } : {}), ...where }));
    } else {
      throw new IpcError("Paste the artifact's code or pick the file you downloaded.", 'invalid_input', 'no_content');
    }
    registerRoot(meta);
    return meta;
  });
  // Point and comment: the person's own pins, in oIDE's database (never the artifact folder).
  router.register('artifacts.pins', ({ id }) => {
    metaOf(id);
    return { pins: s.store.artifactPins.get(id) };
  });
  router.register('artifacts.setPins', ({ id, pins }) => {
    metaOf(id);
    s.store.artifactPins.set(id, pins);
    return OK;
  });
  // Folders (ADR 0053): the person's own organisation of the library, in oIDE's database (never in artifact.json).
  const folders = s.store.artifactFolders;
  const folderChange = <T>(fn: () => T): T => {
    let out: T;
    try {
      out = fn();
    } catch (err) {
      if (err instanceof ArtifactFolderError) throw new IpcError(err.message, err.code, err.reason);
      throw err;
    }
    ctx.emit('artifacts.changed', { change: 'folders' });
    return out;
  };
  router.register('artifacts.folders', () => folders.list());
  router.register('artifacts.folderCreate', ({ name, parentId }) => folderChange(() => folders.create(name, parentId)));
  router.register('artifacts.folderRename', ({ id, name }) => folderChange(() => folders.rename(id, name)));
  router.register('artifacts.folderMove', ({ id, parentId }) => folderChange(() => folders.move(id, parentId)));
  // Deleting a folder deletes what is in it (ADR 0053 amendment 2026-12-15): its whole subtree, in every project.
  const folderContents = (id: string) => {
    let tree: ReturnType<typeof folders.subtree>;
    try {
      tree = folders.subtree(id);
    } catch (err) {
      if (err instanceof ArtifactFolderError) throw new IpcError(err.message, err.code, err.reason);
      throw err;
    }
    const metas = tree.artifacts.flatMap((x) => {
      try {
        return [a.metaOf(x)];
      } catch {
        return [];
      }
    });
    metas.sort((x, y) => x.title.localeCompare(y.title));
    const busy = metas.flatMap((m) => {
      const b = busyOf(m);
      return b ? [{ id: m.id, title: m.title, reason: b.text, code: b.reason }] : [];
    });
    return { metas, folders: tree.folders, busy };
  };
  router.register('artifacts.folderContents', ({ id }) => {
    const { metas, folders: tree, busy } = folderContents(id);
    return {
      artifacts: metas.length,
      folders: tree.length - 1,
      repoArtifacts: metas.filter((m) => m.location === 'repo').length,
      titles: metas.slice(0, 10).map((m) => m.title),
      busy: busy.map(({ code: _code, ...b }) => b),
    };
  });
  router.register('artifacts.folderDelete', async ({ id }) => {
    const { metas, busy } = folderContents(id);
    if (busy.length) {
      const first = busy[0]!;
      const who = busy.length === 1 ? `${first.title} is` : `${first.title} and ${busy.length - 1} more are`;
      throw new IpcError(`Nothing was deleted: ${who} busy (${first.reason}). Delete the folder once they are done.`, 'busy', first.code);
    }
    const failed: Array<{ id: string; title: string; reason: string }> = [];
    let deletedArtifacts = 0;
    for (const m of metas) {
      try {
        await deleteArtifact(m.id);
        deletedArtifacts++;
      } catch (err) {
        failed.push({ id: m.id, title: m.title, reason: (err as Error).message });
      }
    }
    // Each deleted artifact sent `artifacts.changed { change: 'deleted' }` (the store's onChange); the folders, once.
    const deletedFolders = folders.deleteEmpty(id);
    ctx.emit('artifacts.changed', { change: 'folders' });
    return { deletedArtifacts, deletedFolders, failed };
  });
  // Unknown artifact ids refuse the lot with `invalid_input`; `via` is for telemetry only.
  router.register('artifacts.place', ({ ids, folderId }) =>
    folderChange(() => {
      folders.place(ids, folderId);
      return OK;
    }),
  );
  router.register('artifacts.uses', ({ ids }) => {
    const out: Record<string, ReturnType<typeof a.uses>> = {};
    for (const id of ids) out[id] = a.uses(id);
    return out;
  });
  // Meta from the index only: building the URL never reads the artifact's files.
  // Each path segment encoded, so relative links resolve; a React design opens on the generated page.
  // Another page (the design canvas): checked to be an .html or .svg file of the current version.
  // With `version`: that past version's entry, served read-only from its snapshot (ADR 0048).
  // With `draft`: the open view's live preview of unsaved edits (the entry, under `__oide/draft/`).
  router.register('artifacts.previewUrl', async ({ id, page, version, draft }) => {
    const meta = metaOf(id);
    if (draft === true) {
      if (page !== undefined || version !== undefined) throw new IpcError('A draft preview is of the current entry: give no page or version.', 'invalid_input');
      return { url: previewUrlOf(meta, { draft: true }) };
    }
    if (version !== undefined) {
      if (page !== undefined) throw new IpcError('Give page or version, not both.', 'invalid_input');
      let entry: string;
      try {
        ({ entry } = await a.versionSnapshot(id, version));
      } catch {
        throw new IpcError(`${meta.title} has no v${version}.`, 'invalid_input');
      }
      return { url: versionPreviewUrlOf(meta, version, entry) };
    }
    if (page === undefined) return { url: previewUrlOf(meta) };
    try {
      return { url: await designPageUrl({ files: (x) => a.files(x), previewUrl: previewUrlOf }, meta, page) };
    } catch (err) {
      throw new IpcError((err as Error).message, 'invalid_input');
    }
  });
  // Live preview of unsaved edits: in memory only, served under the draft URL (artifact-preview.ts).
  router.register('artifacts.previewDraft', async ({ id, path, content }) => {
    try {
      await s.previewDrafts.set(a, id, path, content);
    } catch (err) {
      if (err instanceof PreviewDraftError) throw new IpcError(err.message, err.code);
      throw err;
    }
    return OK;
  });
  // ADR 0032: the user answered a preview's "Allow this site?" bar. The renderer reloads the frame,
  // which main then serves with the host in its CSP (and, on desktop, past the no-network proxy).
  router.register('artifacts.allowHost', ({ id, host, scope }) => {
    metaOf(id);
    s.artifactNetwork.allow(id, host, scope);
    return OK;
  });
  router.register('artifacts.forgetOnceHosts', ({ id }) => {
    s.artifactNetwork.forgetOnce(id);
    return OK;
  });
  // A design's "On cards" (kanban-boards.md › Designs): the board cards that link it.
  router.register('artifacts.designCards', ({ id }) => {
    metaOf(id);
    return wrap(a.cardsLinking(id));
  });
  // Grid cards: a cached snapshot of a design, the start of a doc (artifact-thumbnails.ts).
  router.register('artifacts.thumbnail', ({ id }) => {
    metaOf(id);
    return wrap(s.thumbnails.get(id));
  });

  // A design's More actions › Export (services/artifact-export.ts): main renders it in the hidden
  // thumbnail window and writes only where the user said in a native dialog main shows itself. In web
  // mode the server's headless Chromium renders it and the file goes back as a download.
  /** Files and folders exports wrote this session (`pathKey`): the only paths Show in folder opens. Newest last, bounded. */
  const exported = new Set<string>();
  const MAX_EXPORTED = 200;
  router.register('artifacts.export', (input) => {
    const p = s.platform;
    return wrap(
      exportDesign(
        {
          files: (id) => a.files(id),
          readFile: (id, path) => a.readFile(id, path),
          previewUrl: previewUrlOf,
          pickFolder: (title) => p.pickFolder(title),
          ...(p.exportArtifactPage ? { render: p.exportArtifactPage } : {}),
          ...(p.pickSavePath ? { pickSavePath: (o) => p.pickSavePath!(o) } : {}),
          ...(p.copyImage ? { copyImage: (png) => p.copyImage!(png) } : {}),
          // Web mode: no save dialog on a server, so a rendered PNG or PDF goes back to the browser.
          ...(p.exportArtifactPage && !p.pickSavePath ? { download: true } : {}),
          onWritten: (path) => {
            const key = pathKey(resolve(path));
            exported.delete(key);
            exported.add(key);
            if (exported.size > MAX_EXPORTED) exported.delete(exported.values().next().value!);
          },
        },
        metaOf(input.id),
        input,
      ),
    );
  });

  // The export's done toast › Show in folder: only a file or folder an export of this session wrote, or a take
  // recorded on a video export agent still on the Wall (its take toast, after a restart too). Never an arbitrary
  // path from the renderer; shell.revealPath keeps to the known roots.
  router.register('artifacts.revealExport', ({ path }) => {
    const reveal = s.platform.revealPath;
    if (!reveal) throw new IpcError('Showing a file in its folder needs the desktop app.', 'unavailable');
    const key = isAbsolute(path) ? pathKey(resolve(path)) : undefined;
    const known = key !== undefined && (exported.has(key) || s.videoExport.isTakePath(path, (a, b) => pathKey(resolve(a)) === pathKey(resolve(b))));
    if (!known) throw new IpcError('Only a file oIDE exported can be shown in its folder.', 'forbidden_path');
    reveal(resolve(path));
    return { ok: true as const };
  });

  // Export video… (ADR 0052, services/artifact-video-export.ts): the folder dialog, then a video export agent on
  // the Wall. Desktop only: there is no folder dialog of this computer in web mode.
  // `projectId` answers `needs_project` for a design without an open project (a Personal one).
  router.register('artifacts.exportVideo', ({ id, options, projectId }) => {
    if (s.platform.web) throw new IpcError('Exporting a design as a video needs the desktop app.', 'unavailable');
    return wrap(s.videoExport.start(id, options, projectId));
  });

  // ------------------------------------------------------------ multi-file artifacts (ADR 0014)

  // A link becomes an artifact at version 0 and an agent (the user's own CLI) retrieves its files.
  // Main never downloads it. The link is checked before anything is created.
  // ADR 0047: the Figma connector, checked before Retrieve starts an agent. In a trusted project's
  // folder (its local and project MCP servers count); else in the home folder, so the check never
  // starts the MCP servers of an untrusted project's .mcp.json.
  const figma = new FigmaConnectorChecker({
    cliPath: async () => {
      const info = await s.cli.ensure();
      return info.found ? info.path : undefined;
    },
  });
  router.register('artifacts.figmaConnector', async ({ projectId, refresh }) => {
    const project = projectId ? s.projects.get(projectId) : undefined;
    const status = await figma.check(project?.trusted ? project.path : homedir(), refresh === true);
    ctx.telemetry?.service.track('figma_connector_checked', { state: status.state, refresh: refresh === true });
    return status;
  });
  router.register('artifacts.importLink', async ({ url, title, kind, projectId, location }) => {
    const link = classifyDesignLink(url);
    if (!link.ok) throw new IpcError(link.reason, 'invalid_input', 'bad_link');
    // ADR 0047: a Figma frame always becomes a design.
    if (link.source === 'figma' && kind && kind !== 'design') throw new IpcError('A Figma frame is imported as a design.', 'invalid_input', 'wrong_kind');
    s.projects.require(projectId);
    const meta = await wrap(a.createLinked({ url: link.url, ...(title ? { title } : {}), ...(kind ? { kind } : {}), projectId, location }));
    registerRoot(meta);
    try {
      return await s.retrieval.start(meta.id, 'import', projectId);
    } catch (err) {
      // The artifact exists: show why its agent could not start (Retry and Delete are there).
      ctx.log.warn('artifact retrieval could not start', err);
      return wrap(a.setRetrieval(meta.id, { status: 'failed', trigger: 'import', startedAt: Date.now(), finishedAt: Date.now(), error: (err as Error).message.slice(0, 2000) }));
    }
  });
  // Update (or Retry): a new agent retrieves the link again; the result is the next version. This is
  // also how an old link-only import (brokenImport) gets its content.
  router.register('artifacts.refresh', async ({ id, projectId }) => {
    const meta = metaOf(id);
    if (!meta.importedFrom || !classifyDesignLink(meta.importedFrom).ok) throw new IpcError('This artifact has no claude.ai or Figma link to retrieve it from.', 'invalid_input', 'needs_link');
    if (meta.retrieval?.status === 'retrieving') throw new IpcError(`${meta.title} is already being retrieved.`, 'busy');
    const where = (meta.projectId && s.projects.get(meta.projectId) ? meta.projectId : undefined) ?? projectId;
    if (!where) throw new IpcError('Choose the project the retrieval agent works in.', 'needs_project');
    s.projects.require(where);
    const trigger = meta.retrieval?.status === 'failed' || meta.version === 0 ? 'retry' : 'update';
    return wrap(s.retrieval.start(id, trigger, where));
  });
  router.register('artifacts.cancelRetrieval', ({ id }) => wrap(s.retrieval.cancel(id)));
  // The artifact agent: edits this artifact only, in an empty folder of its own (services/artifact-agent.ts).
  router.register('artifacts.startAgent', ({ id, projectId, text, attachments, mode, model, strategy, provider, context }) =>
    s.artifactAgents.start({ id, text, ...(projectId ? { projectId } : {}), ...(attachments?.length ? { attachments } : {}), ...(mode ? { mode } : {}), ...(model ? { model } : {}), ...(strategy ? { strategy } : {}), ...(provider ? { provider } : {}), ...(context?.length ? { context } : {}) }),
  );
  // Research (ADR 0056): a research record and its research agent, checked and created by main (services/research.ts).
  router.register('artifacts.startResearch', async (input) => {
    const out = await s.research.start({
      projectId: input.projectId,
      question: input.question,
      location: input.location,
      context: input.context,
      depth: input.depth,
      source: input.source,
      ...(input.title ? { title: input.title } : {}),
      ...(input.folderId ? { folderId: input.folderId } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.model ? { model: input.model } : {}),
    });
    registerRoot(out.meta);
    if (input.folderId || input.from) ctx.emit('artifacts.changed', { change: 'folders' });
    return out;
  });
  // Plan with an agent: the board's artifact agent in planning mode, with a brief main builds (services/artifact-agent.ts).
  router.register('artifacts.planBoard', ({ id, projectId, goal, context, attachments, mode, model, source, designSince, designSinceChoice, covered }) =>
    s.artifactAgents.plan({
      id,
      goal,
      context,
      source,
      ...(projectId ? { projectId } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(mode ? { mode } : {}),
      ...(model ? { model } : {}),
      ...(designSince?.length ? { designSince } : {}),
      ...(designSinceChoice ? { designSinceChoice } : {}),
      ...(covered ? { covered } : {}),
    }),
  );
  // Start triage on the plan column's proposed cards (ADR 0057 amendment 2026-12-21): the person's own, no agent path.
  router.register('artifacts.triageProposed', ({ id, projectId }) => s.artifactAgents.triageProposed({ id, ...(projectId ? { projectId } : {}) }));
  // The version a design was last planned from (Plan the build…'s starting point).
  router.register('artifacts.designPlanned', ({ id }) => {
    metaOf(id);
    return s.artifactAgents.designPlanned(id);
  });
  router.register('artifacts.repoState', ({ id }) => s.artifactAgents.repoState(id));
  router.register('artifacts.commit', ({ id, agentId, message }) => s.artifactAgents.commit({ id, ...(agentId ? { agentId } : {}), ...(message ? { message } : {}) }));
  router.register('artifacts.files', ({ id, version }) => wrap(a.files(id, version)));
  router.register('artifacts.readFile', ({ id, path, version }) => wrap(a.readFile(id, path, version)));
  router.register('artifacts.writeFiles', ({ id, files, deletes, entry, note, baseVersion }) =>
    wrap(a.writeFiles(id, { files, deletes, author: 'user', ...(entry ? { entry } : {}), ...(note ? { note } : {}), ...(baseVersion !== undefined ? { baseVersion } : {}) })),
  );
  // Design panel direct edits (services/design-edits.ts): located by the source map, one version.
  router.register('artifacts.applyDesignEdits', ({ id, baseVersion, edits, over, assets }) => {
    metaOf(id);
    return wrap(
      runDesignEdits(
        { metaOf: (x) => a.metaOf(x), files: (x, v) => a.files(x, v), readFile: (x, p, v) => a.readFile(x, p, v), writeFiles: (x, c) => a.writeFiles(x, c) },
        { id, baseVersion, edits, ...(over !== undefined ? { over } : {}), ...(assets?.length ? { assets } : {}) },
      ),
    );
  });
  // Assets panel: the design's blocks (`data-oide-block`, any page) and image files.
  router.register('artifacts.designAssets', ({ id, version }) => {
    metaOf(id);
    return wrap(designAssets({ files: (x, v) => a.files(x, v), readFile: (x, p, v) => a.readFile(x, p, v) }, { id, ...(version !== undefined ? { version } : {}) }));
  });
  // What the Design panel can edit of a React element: its className classes, its text (design-edits-jsx.ts).
  router.register('artifacts.designSource', ({ id, version, src }) => {
    metaOf(id);
    return designSourceInfo({ readFile: (x, p, v) => a.readFile(x, p, v) }, { id, src, ...(version !== undefined ? { version } : {}) });
  });
  // Only paths picked (dialog.pickArtifactFiles, dialog.pickFile) or dropped in this session, and files the page sent.
  router.register('artifacts.importFiles', async ({ filePaths, folderPath, uploads = [], entry, url, title, kind, projectId, location }) => {
    if (projectId) s.projects.require(projectId);
    needsRepoProject(location, projectId);
    if (folderPath && (filePaths.length || uploads.length)) throw new IpcError('Pick files or a folder, not both.', 'invalid_input');
    for (const p of [...filePaths, ...(folderPath ? [folderPath] : [])]) {
      if (!wasPicked(s, p)) throw new IpcError('Pick the files with the file dialog, or drop them, first.', 'forbidden_path');
    }
    const names = new Set(uploads.map((f) => f.name.toLowerCase()));
    const twice = filePaths.map((p) => basename(p)).find((n) => names.has(n.toLowerCase()));
    if (twice) throw new IpcError(`Two of the files are named ${twice}.`, 'invalid_input', 'bad_path');
    const meta = await withUploads(uploads, (sent) =>
      wrap(
        a.importFiles({
          ...(folderPath ? { folderPath } : { filePaths: [...filePaths, ...sent] }),
          ...(entry ? { entry } : {}),
          ...(url ? { url } : {}),
          ...(title ? { title } : {}),
          ...(kind ? { kind } : {}),
          ...(projectId ? { projectId } : {}),
          location,
        }),
      ),
    );
    registerRoot(meta);
    return meta;
  });
}
