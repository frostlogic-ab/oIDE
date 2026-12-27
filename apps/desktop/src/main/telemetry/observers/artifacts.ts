import { boardDesignLinkActions, boardOpsArea, countBucket, type BoardOp } from '@oide/protocol';
import type { FailureHandler, ObserverSection } from './state.js';

/**
 * Artifacts: create, import, export, move, design rules and kanban boards. Never ids, titles, links,
 * paths, projects or contents: kinds, formats, sources and counts only.
 */

type Kind = 'design' | 'doc' | 'whiteboard' | 'board';
const isKind = (k: unknown): k is Kind => k === 'design' || k === 'doc' || k === 'whiteboard' || k === 'board';

const IMPORT_REFUSED_REASONS = ['no_content', 'bad_link', 'wrong_kind', 'too_large', 'stub_content', 'bad_path'] as const;
const MOVE_REFUSED_REASONS = ['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project'] as const;

/** Imports refused before anything was created (claude.ai links, files, folders): the reason only. */
const importRefused: FailureHandler = (ctx, _name, failure) => {
  type Reason = (typeof IMPORT_REFUSED_REASONS)[number] | 'other';
  let reason: Reason = 'other';
  if (failure.reason && (IMPORT_REFUSED_REASONS as readonly string[]).includes(failure.reason)) reason = failure.reason as Reason;
  else if (failure.issues?.length) {
    const first = failure.issues[0]!;
    if (first.path === 'url') reason = 'bad_link';
    else if (first.path === 'entry' || first.path.startsWith('filePaths')) reason = 'bad_path';
    else if (first.path === 'content' && first.code === 'too_big') reason = 'too_large';
    else if (first.path === '' && first.code === 'custom') reason = 'no_content';
  }
  ctx.emit('artifact_import_refused', { reason });
};

export const artifacts: ObserverSection = {
  name: 'artifacts',
  commands: {
    'artifacts.create': (ctx, { input, output }) => {
      // Never the title: the kind, where it lives and what it started from only.
      const out = output as { kind?: unknown; location?: unknown };
      const kind = out.kind;
      if (!isKind(kind)) return;
      const from = (input as { from?: unknown }).from;
      ctx.emit('artifact_created', {
        kind,
        location: out.location === 'repo' ? 'repo' : 'app_data',
        from: from === 'reference' || from === 'sketch' || from === 'whiteboard' || from === 'research' ? from : 'blank',
      });
      // A research record's Create design… / Write doc… (research.md › Hand-over): the hand-over from its buttons.
      if (from === 'research' && (kind === 'design' || kind === 'doc')) ctx.emit('research_handoff', { to: kind, via: 'button', outcome: 'started' });
    },
    'artifacts.planBoard': (ctx, { input }) => {
      // A research record's Plan cards… (`source: 'research'`); board_plan_started is sent by the service.
      if ((input as { source?: unknown }).source === 'research') ctx.emit('research_handoff', { to: 'cards', via: 'button', outcome: 'started' });
    },
    'artifacts.import': (ctx, { input, output }) => {
      // Never the link, title or content: how it came in, the kind and the format only.
      const i = input as { url?: string; content?: string; filePath?: string };
      const out = output as { kind?: unknown; entry?: unknown };
      const kind = out.kind;
      if (!isKind(kind)) return;
      if (!i.filePath && !i.content?.trim()) return; // refused by main; never created
      const source = i.filePath ? 'file' : 'link_content';
      const svg = i.filePath
        ? /\.svg$/i.test(i.filePath)
        : /^\s*(?:<\?xml[^>]{0,200}>\s*)?(?:<!doctype\s+svg[^>]{0,400}>\s*)?<svg[\s>]/i.test(i.content?.slice(0, 4096) ?? '');
      const format = kind === 'doc' ? 'markdown' : kind === 'whiteboard' ? 'excalidraw' : kind === 'board' ? 'kanban' : out.entry === 'App.jsx' ? 'react' : svg ? 'svg' : 'html';
      ctx.emit('artifact_imported', { source, kind, linked: !!i.url, format });
    },
    'artifacts.importFiles': (ctx, { input, output }) => {
      // Never the paths, title or content: files or a folder, the kind, the entry's format, a file count.
      const i = input as { filePaths?: string[]; folderPath?: string; uploads?: unknown[]; url?: string };
      const out = output as { kind?: unknown; entry?: unknown; fileCount?: unknown };
      const kind = out.kind;
      if (!isKind(kind)) return;
      const entry = typeof out.entry === 'string' ? out.entry : '';
      const format = kind === 'doc' ? 'markdown' : kind === 'whiteboard' ? 'excalidraw' : kind === 'board' ? 'kanban' : /\.(?:jsx|tsx)$/i.test(entry) ? 'react' : /\.svg$/i.test(entry) ? 'svg' : 'html';
      ctx.emit('artifact_imported', {
        source: i.folderPath ? 'folder' : i.uploads?.length ? 'device' : 'files',
        kind,
        linked: !!i.url,
        format,
        ...(typeof out.fileCount === 'number' ? { files: countBucket(out.fileCount) } : {}),
      });
    },
    'artifacts.export': (ctx, { input, output }) => {
      // Never the design, its page, the path or the image: the format only, once something left oIDE.
      const status = (output as { status?: unknown } | undefined)?.status;
      if (status !== 'saved' && status !== 'copied' && status !== 'download') return;
      const i = input as { format?: unknown; fullPage?: unknown; scale?: unknown; page?: unknown };
      if (i.format !== 'png' && i.format !== 'pdf' && i.format !== 'clipboard' && i.format !== 'files') return;
      // The page only as entry / a variation / another page (never its path); a scale only for images.
      const page = i.format === 'files' || typeof i.page !== 'string' ? 'entry' : i.page.startsWith('variants/') ? 'variant' : 'other';
      const scale = i.scale === 2 && (i.format === 'png' || i.format === 'clipboard') ? '2x' : '1x';
      ctx.emit('artifact_exported', { format: i.format === 'png' && i.fullPage === true ? 'png_full_page' : i.format, scale, page });
    },
    'artifacts.revealExport': (ctx) => {
      ctx.emit('artifact_export_revealed', {});
    },
    'artifacts.move': (ctx, { output }) => {
      // Never the id, title, path or project: which way, the kind and how much history moved.
      const out = output as { kind?: unknown; location?: unknown; version?: unknown };
      const kind = out.kind;
      if (!isKind(kind)) return;
      ctx.emit('artifact_moved', { to: out.location === 'repo' ? 'repo' : 'app_data', kind, versions: countBucket(typeof out.version === 'number' ? out.version : 0) });
    },
    // Design rules: the kind of source only, never the path, the doc or the design.
    'artifacts.setDesignRules': (ctx, { input }) => {
      const rules = (input as { rules: { source: 'artifact' | 'project_file' | 'none' } | null }).rules;
      if (rules) ctx.emit('artifact_design_rules_set', { source: rules.source, project_default: false });
    },
    // Write them from the project…: an agent writes the doc, which becomes the project's default.
    'artifacts.writeDesignRules': (ctx) => {
      ctx.emit('artifact_design_rules_set', { source: 'generated', project_default: true });
    },
    'settings.saveProjectDesignRules': (ctx, { input }) => {
      const rules = (input as { rules: { source: 'artifact' | 'project_file' } | null }).rules;
      ctx.emit('artifact_design_rules_set', { source: rules?.source ?? 'none', project_default: true });
    },
    'artifacts.boardApply': (ctx, { input, output }) => {
      // Never the board, card text or names: who, what kind of change, how many at once.
      const ops = (input as { ops?: BoardOp[] }).ops ?? [];
      if (!ops.length) return;
      ctx.emit('board_changed', { by: 'user', area: boardOpsArea(ops), ops: countBucket(ops.length) });
      // Designs linked to or unlinked from cards (kanban-boards.md › Designs): the action only.
      for (const action of boardDesignLinkActions(ops)) ctx.emit('board_design_linked', { action, by: 'user' });
      // Cards the user put into the queue column (approved by that move, ADR 0037): a count only.
      const approved = (output as { approved?: unknown[] } | undefined)?.approved?.length ?? 0;
      if (approved > 0) ctx.emit('board_card_approved', { via: 'move', cards: countBucket(approved) });
      // Screenshots pasted into a card's description (kanban-boards.md › Images): a count only.
      const images = (input as { images?: unknown[] }).images?.length ?? 0;
      if (images > 0) ctx.emit('board_card_images_added', { images: countBucket(images) });
    },
    // Folders (ADR 0053): never a name or an id. Whether it is nested, what a delete took with it, how many were filed and how.
    'artifacts.folderCreate': (ctx, { input }) => {
      ctx.emit('artifact_folder_created', { nested: typeof (input as { parentId?: unknown }).parentId === 'string' });
    },
    'artifacts.folderDelete': (ctx, { output }) => {
      // What was deleted with it, counted. With no failure the folder itself went too: it is not one of its subfolders.
      const out = output as { deletedArtifacts?: unknown; deletedFolders?: unknown; failed?: unknown[] };
      const n = (v: unknown) => (typeof v === 'number' ? v : 0);
      const failed = (out.failed?.length ?? 0) > 0;
      const subfolders = Math.max(0, n(out.deletedFolders) - (failed ? 0 : 1));
      ctx.emit('artifact_folder_deleted', { artifacts: countBucket(n(out.deletedArtifacts)), subfolders: countBucket(subfolders), failed });
    },
    'artifacts.place': (ctx, { input }) => {
      // Only what the screen says it came from (a drop or a menu); a call without `via` sends nothing.
      const i = input as { ids?: unknown[]; folderId?: unknown; via?: unknown };
      if (i.via !== 'drag' && i.via !== 'menu') return;
      ctx.emit('artifacts_filed', { count: countBucket(new Set(i.ids ?? []).size), via: i.via, to: typeof i.folderId === 'string' ? 'folder' : 'root' });
    },
    'artifacts.folderMove': (ctx, { input }) => {
      // Only a move the screen says it made (a drop); Undo sends no `via`, so it sends nothing.
      const i = input as { parentId?: unknown; via?: unknown };
      if (i.via !== 'drag' && i.via !== 'menu') return;
      ctx.emit('artifact_folder_moved', { via: i.via, to: typeof i.parentId === 'string' ? 'folder' : 'root' });
    },
    'artifacts.boardApprove': (ctx, { input }) => {
      // Where the person approved it (a call without `via` counts as the button).
      const { via } = input as { via?: unknown };
      ctx.emit('board_card_approved', { via: via === 'menu' || via === 'list' ? via : 'button', cards: '1' });
    },
  },
  failures: {
    'artifacts.import': importRefused,
    'artifacts.importFiles': importRefused,
    'artifacts.importLink': importRefused,
    'artifacts.move': (ctx, _name, failure) => {
      // The store's or the handler's reason only (busy, already there, no project…), never the message.
      const reason =
        failure.reason && (MOVE_REFUSED_REASONS as readonly string[]).includes(failure.reason)
          ? (failure.reason as (typeof MOVE_REFUSED_REASONS)[number])
          : 'other';
      ctx.emit('artifact_move_refused', { reason });
    },
  },
};
