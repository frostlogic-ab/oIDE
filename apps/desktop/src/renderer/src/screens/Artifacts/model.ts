/**
 * Pure helpers for the Artifacts screen: filtering, "used by agents" lines, history labels,
 * claude.ai and Figma link checks, retrieval states, the New artifact dialog's file rules, the Files panel's
 * tree and front-matter handling. No React, no bridge (unit-testable).
 */
import {
  ARTIFACT_BOARD_KEEP_VERSIONS,
  ARTIFACT_KEEP_VERSIONS_DEFAULT,
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  DESIGN_VARIANTS_DIR,
  HTML_DESIGN_ENTRY,
  REACT_DESIGN_ENTRY,
  parseBoard,
  classifyDesignLink,
  isArtifactConversation,
  isSafeArtifactPath,
  DESIGN_LINK_SOURCE_LABELS,
  reactVariantPreviewPath,
  type AgentStatus,
  type AgentSummary,
  type ArtifactFile,
  type ArtifactFileContent,
  type ArtifactKind,
  type ArtifactMeta,
  type ArtifactUse,
  type ArtifactPin,
  type ArtifactVersion,
  type DesignCheckFinding,
  type DesignCheckRule,
  type ResearchInfo,
} from '@oide/protocol';

/** The grid's kind filter: every kind, and Research (docs marked `meta.research`, which Docs leaves out). */
export type KindTab = 'all' | ArtifactKind | 'research';

export const KIND_TABS: ReadonlyArray<{ id: KindTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'design', label: 'Designs' },
  { id: 'doc', label: 'Docs' },
  { id: 'research', label: 'Research' },
  { id: 'whiteboard', label: 'Whiteboards' },
  { id: 'board', label: 'Boards' },
];

export const KIND_LABEL: Record<ArtifactKind, string> = { design: 'Design', doc: 'Doc', whiteboard: 'Whiteboard', board: 'Board' };

/** A research record (ADR 0056, research.md): a doc its research agent writes, marked `meta.research`. */
export function isResearch<M extends Pick<ArtifactMeta, 'kind' | 'research'>>(meta: M): meta is M & { research: ResearchInfo } {
  return meta.kind === 'doc' && meta.research !== undefined;
}

/** The kind tab an artifact belongs to: its kind, or Research for a research record. */
export function kindTabOf(meta: Pick<ArtifactMeta, 'kind' | 'research'>): Exclude<KindTab, 'all'> {
  return isResearch(meta) ? 'research' : meta.kind;
}

/** The grid card's and the details pane's kind word: "Research record" for a research record, else the kind's. */
export function kindLabelOf(meta: Pick<ArtifactMeta, 'kind' | 'research'>): string {
  return isResearch(meta) ? 'Research record' : KIND_LABEL[meta.kind];
}

/** The details pane's question: cut at `max` characters (the whole in its `title`). */
export const RESEARCH_QUESTION_SHOWN = 300;
export function researchQuestionShown(question: string, max = RESEARCH_QUESTION_SHOWN): string {
  const q = question.trim();
  return q.length > max ? `${q.slice(0, max - 1).trimEnd()}…` : q;
}

export interface ArtifactFilter {
  kind: KindTab;
  /** `'all'` or a project id (the shared project scope). */
  project: string;
  query: string;
}

export function filterArtifacts(list: ArtifactMeta[], f: ArtifactFilter, projectName: (id: string | undefined) => string = (id) => id ?? ''): ArtifactMeta[] {
  const q = f.query.trim().toLowerCase();
  return list.filter((a) => {
    if (f.kind !== 'all' && kindTabOf(a) !== f.kind) return false;
    if (f.project !== 'all' && a.projectId !== f.project) return false;
    if (!q) return true;
    return [a.title, KIND_LABEL[a.kind], isResearch(a) ? 'Research' : '', projectName(a.projectId), a.slug].some((s) => s.toLowerCase().includes(q));
  });
}

/** The grid's order (Sort select): Last edited first by default. Folders always come first, by name (folders.ts). */
export type ArtifactSort = 'edited' | 'name' | 'kind' | 'created';

export const ARTIFACT_SORTS: ReadonlyArray<{ id: ArtifactSort; label: string }> = [
  { id: 'edited', label: 'Last edited' },
  { id: 'name', label: 'Name' },
  { id: 'kind', label: 'Kind' },
  { id: 'created', label: 'Created' },
];

export function isArtifactSort(v: unknown): v is ArtifactSort {
  return ARTIFACT_SORTS.some((s) => s.id === v);
}

/** Titles in the person's order: without case, and "Sprint 2" before "Sprint 10". */
const byTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Kind in the tabs' order (Designs, Docs, Whiteboards, Boards). */
const kindRank = (k: ArtifactKind) => KIND_TABS.findIndex((t) => t.id === k);

/**
 * A sorted copy of `list`: Last edited and Created newest first, Name A to Z, Kind in the tabs' order (then by name).
 * Ties go by id, so the order never depends on the order main listed them in.
 */
export function sortArtifacts(list: readonly ArtifactMeta[], sort: ArtifactSort): ArtifactMeta[] {
  const cmp = (a: ArtifactMeta, b: ArtifactMeta): number => {
    switch (sort) {
      case 'edited':
        return b.updatedAt - a.updatedAt;
      case 'created':
        return b.createdAt - a.createdAt;
      case 'name':
        return byTitle.compare(a.title, b.title);
      case 'kind':
        return kindRank(a.kind) - kindRank(b.kind) || byTitle.compare(a.title, b.title);
    }
  };
  return [...list].sort((a, b) => cmp(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** How many of `list` each kind tab would show ("Designs 4"); `all` is every one, and Docs leaves research records out. */
export function kindCounts(list: readonly ArtifactMeta[]): Record<KindTab, number> {
  const out: Record<KindTab, number> = { all: list.length, design: 0, doc: 0, research: 0, whiteboard: 0, board: 0 };
  for (const a of list) out[kindTabOf(a)]++;
  return out;
}

/** A write by a running agent within this window counts as "being written". */
export const LIVE_WINDOW_MS = 10 * 60_000;

export interface UsageLine {
  text: string;
  live: boolean;
}

export function relativeTime(ts: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - ts) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

const RUNNING: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['starting', 'running', 'needs-permission', 'has-question', 'queued']);

/** The grid card's third line: "Being written by an agent", "Read by 2 agents", … */
export function usageLine(uses: ArtifactUse[] | undefined, agents: Record<string, AgentSummary | undefined>, now = Date.now()): UsageLine {
  const list = uses ?? [];
  const writes = list.filter((u) => u.op === 'write' || u.op === 'create').sort((a, b) => b.ts - a.ts);
  const latest = writes[0];
  if (latest) {
    const agent = agents[latest.agentId];
    if (now - latest.ts < LIVE_WINDOW_MS && agent && RUNNING.has(agent.status)) return { text: 'Being written by an agent', live: true };
    return { text: `Written by an agent · ${relativeTime(latest.ts, now)}`, live: false };
  }
  const readers = new Set(list.filter((u) => u.op === 'read').map((u) => u.agentId));
  if (readers.size) return { text: `Read by ${readers.size} ${readers.size === 1 ? 'agent' : 'agents'}`, live: false };
  return { text: 'Not used by agents', live: false };
}

/** "Agents using it": one row per agent, "writes" when it ever wrote, else "reads". */
export function agentsUsing(uses: ArtifactUse[]): Array<{ agentId: string; op: 'reads' | 'writes'; ts: number }> {
  const by = new Map<string, { agentId: string; op: 'reads' | 'writes'; ts: number }>();
  for (const u of uses) {
    if (u.op === 'list') continue;
    const prev = by.get(u.agentId);
    const op = u.op === 'read' ? 'reads' : 'writes';
    by.set(u.agentId, { agentId: u.agentId, op: prev?.op === 'writes' || op === 'writes' ? 'writes' : 'reads', ts: Math.max(prev?.ts ?? 0, u.ts) });
  }
  return [...by.values()].sort((a, b) => b.ts - a.ts);
}

export function clockTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return sameDay ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
}

/** "v4 · edited by you · 11:20", "v3 · Window shell layout agent · added a focus view · 10:52". */
export function versionLabel(v: ArtifactVersion, agentTitle: (id: string) => string | undefined, now = Date.now()): string {
  const note = v.note && !/^edited by you$/i.test(v.note) ? ` · ${v.note.charAt(0).toLowerCase()}${v.note.slice(1)}` : '';
  return `${versionShortLabel(v, agentTitle)}${note} · ${clockTime(v.ts, now)}`;
}

/** "v3 · edited by you", "v5 · Retry policy agent": a version and who wrote it (Compare › Visual's frame labels). */
export function versionShortLabel(v: Pick<ArtifactVersion, 'version' | 'author'>, agentTitle: (id: string) => string | undefined): string {
  const agentId = v.author.startsWith('agent:') ? v.author.slice(6) : undefined;
  const who = agentId ? `${agentTitle(agentId) ?? agentId} agent` : v.author === 'user' ? 'edited by you' : v.author === BOARD_OIDE_AUTHOR ? BOARD_OIDE_AUTHOR_NAME : v.author;
  return `v${v.version} · ${who}`;
}

/** The saved version one step older (-1) or newer (1) than `version`; undefined past either end or for an unknown one. */
export function adjacentVersion(versions: readonly Pick<ArtifactVersion, 'version'>[], version: number, dir: 1 | -1): number | undefined {
  const sorted = versions.map((v) => v.version).sort((a, b) => a - b);
  const i = sorted.indexOf(version);
  return i < 0 ? undefined : sorted[i + dir];
}

/** A side of Compare: a saved version, or the unsaved draft. */
type Side = number | 'draft';

/**
 * Compare's ‹ › (and , / .): both saved sides one version older or newer, a draft side staying as it
 * is. Null when a saved side is already at that end, or there is no saved side to move.
 */
export function stepCompareSides(sides: { from: Side; to: Side }, versions: readonly Pick<ArtifactVersion, 'version'>[], dir: 1 | -1): { from: Side; to: Side } | null {
  if (sides.from === 'draft' && sides.to === 'draft') return null;
  const move = (s: Side): Side | undefined => (s === 'draft' ? s : adjacentVersion(versions, s, dir));
  const from = move(sides.from);
  const to = move(sides.to);
  return from === undefined || to === undefined ? null : { from, to };
}

/**
 * How many versions an artifact of `kind` keeps under Settings › Artifacts' `keep` (ADR 0051): boards at
 * most `ARTIFACT_BOARD_KEEP_VERSIONS`; undefined when every version is kept.
 */
export function versionsKeptFor(kind: ArtifactKind, keep: number | 'all' | undefined): number | undefined {
  const n = keep === 'all' ? undefined : (keep ?? ARTIFACT_KEEP_VERSIONS_DEFAULT);
  return kind === 'board' ? Math.min(n ?? ARTIFACT_BOARD_KEEP_VERSIONS, ARTIFACT_BOARD_KEEP_VERSIONS) : n;
}

/** History's rail: older versions were deleted (the oldest kept one is past v1). */
export function olderVersionsGone(versions: readonly Pick<ArtifactVersion, 'version'>[]): boolean {
  return versions.length > 0 && Math.min(...versions.map((v) => v.version)) > 1;
}

/**
 * Compare's sides that name a saved version no longer kept (not in `versions`, not the current one).
 * Nothing is gone when the list is empty (it could not be read: the store answers for each version).
 */
export function goneCompareSides(sides: { from: Side; to: Side }, versions: readonly Pick<ArtifactVersion, 'version'>[], latest: number): number[] {
  if (!versions.length) return [];
  return [...new Set([sides.from, sides.to])].filter((s): s is number => s !== 'draft' && s !== latest && !versions.some((v) => v.version === s));
}

/** "v3 is no longer kept: oIDE keeps the newest 50 versions of each artifact." (the store's own words). */
export function notKeptMessage(version: number, kept: number | undefined): string {
  return `v${version} is no longer kept: ${kept === undefined ? 'older versions were removed when fewer were kept.' : `oIDE keeps the newest ${kept} versions of each artifact.`}`;
}

/** The store's refusal of a pruned version (`checkKept`, ADR 0051): shown as a plain note, not an error. */
export function isNotKeptMessage(message: string): boolean {
  return /\bis no longer kept\b/.test(message);
}

/** Compare's Restore: the side that is a past saved version (From first, as From is usually the older one). */
export function restorableSide(sides: { from: Side; to: Side }, latest: number): number | undefined {
  for (const s of [sides.from, sides.to]) if (s !== 'draft' && s !== latest) return s;
  return undefined;
}

const CLAUDE_HOSTS = ['claude.ai', 'claude.site'];

/**
 * True for https links on claude.ai / claude.site (host only). Used for links already stored on an
 * artifact; a link about to be imported goes through `classifyDesignLink` (see `importLinkError`).
 */
export function isClaudeLink(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && CLAUDE_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/**
 * True for claude.ai links oIDE can open in the system browser ("Open in claude.ai", the import
 * dialog's Open). claude.site is not on main's external-link allow-list: anyone can publish there.
 */
export function canOpenClaudeLink(url: string | undefined): url is string {
  if (!isClaudeLink(url)) return false;
  const host = new URL(url).hostname.toLowerCase();
  return host === 'claude.ai' || host.endsWith('.claude.ai');
}

/**
 * True for a Figma frame link oIDE can open in the system browser ("Open in Figma", ADR 0047): a
 * link `classifyDesignLink` accepts, on www.figma.com (the only Figma host main allows).
 */
export function canOpenFigmaLink(url: string | undefined): url is string {
  if (!url) return false;
  const r = classifyDesignLink(url);
  return r.ok && r.source === 'figma' && new URL(url).hostname.toLowerCase() === 'www.figma.com';
}

/** Where "Open in …" goes for a linked artifact, with the source's name, or undefined when it can't open. */
export function openLinkOf(url: string | undefined): { url: string; label: string } | undefined {
  if (canOpenClaudeLink(url)) return { url, label: DESIGN_LINK_SOURCE_LABELS.claude };
  if (canOpenFigmaLink(url)) return { url, label: DESIGN_LINK_SOURCE_LABELS.figma };
  return undefined;
}

/** Why a link can't be retrieved (a chat link, another host, a Figma file without a frame), or undefined when it can. */
export function importLinkError(raw: string): string | undefined {
  const r = classifyDesignLink(raw);
  return r.ok ? undefined : r.reason;
}

/** Removes a leading `---` front-matter block from Markdown (shared with the Files preview). */
export { stripFrontMatter } from '../../lib/markdown';

/** Whiteboards must be a JSON object, boards an oIDE board; returns an error message or null. */
export function validateContent(kind: ArtifactKind, content: string): string | null {
  if (kind === 'board') {
    try {
      parseBoard(content);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }
  if (kind !== 'whiteboard') return null;
  try {
    const v: unknown = JSON.parse(content);
    return v && typeof v === 'object' && !Array.isArray(v) ? null : 'A whiteboard must be a JSON object.';
  } catch (err) {
    return `Not valid JSON: ${(err as Error).message}`;
  }
}

/** "you", "Window shell layout agent", or the raw author string. */
export function authorLabel(author: string | undefined, agentTitle: (id: string) => string | undefined): string {
  if (!author || author === 'user') return 'you';
  // A card that followed its agent (kanban-boards.md › Cards follow their agents).
  if (author === BOARD_OIDE_AUTHOR) return BOARD_OIDE_AUTHOR_NAME;
  if (author.startsWith('agent:')) {
    const id = author.slice(6);
    return `${agentTitle(id) ?? id} agent`;
  }
  return author;
}

/**
 * What an open editor does when the artifact's current version moves on (an `artifacts.changed`
 * reload):
 * - `none`: same version as the editor's base (or older: a stale reply).
 * - `own`: the editor saved it itself.
 * - `reload`: someone else saved it and there are no unsaved edits: load it and say who.
 * - `conflict`: someone else saved it while there are unsaved edits: keep the edits, show a banner.
 */
export type LiveDecision = 'none' | 'own' | 'reload' | 'conflict';

export function liveDecision(opts: { baseVersion: number; incomingVersion: number; ownVersions: ReadonlySet<number>; dirty: boolean }): LiveDecision {
  if (opts.incomingVersion <= opts.baseVersion) return 'none';
  if (opts.ownVersions.has(opts.incomingVersion)) return 'own';
  return opts.dirty ? 'conflict' : 'reload';
}

/** A Monaco language id ('markdown', 'html', 'javascript', 'css', 'plaintext' …). */
export type SourceLanguage = string;

const LANGUAGE_BY_EXT: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  excalidraw: 'json',
  svg: 'xml',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  txt: 'plaintext',
};

/** Monaco language for a file of a multi-file artifact, by extension. */
export function languageForPath(path: string): SourceLanguage {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (ext && LANGUAGE_BY_EXT[ext]) || 'plaintext';
}

/** Monaco language for an artifact's entry: a React design (App.jsx) is JavaScript, a page HTML. */
export function sourceLanguage(kind: ArtifactKind, entry?: string): SourceLanguage {
  if (kind === 'design') {
    if (entry === REACT_DESIGN_ENTRY) return 'javascript';
    const lang = entry ? languageForPath(entry) : 'html';
    return lang === 'plaintext' ? 'html' : lang;
  }
  return kind === 'doc' ? 'markdown' : 'json';
}

/** Whiteboard JSON is pretty-printed for the version diff (one property per line); other kinds as is. */
export function contentForDiff(kind: ArtifactKind, content: string): string {
  if (kind !== 'whiteboard') return content;
  try {
    return JSON.stringify(JSON.parse(content), null, 2) + '\n';
  } catch {
    return content;
  }
}

/** Title for a rename, or an error message. */
export function validateTitle(title: string): { title: string } | { error: string } {
  const t = title.replace(/\s+/g, ' ').trim();
  if (!t) return { error: 'Give it a title.' };
  if (t.length > 200) return { error: 'Use at most 200 characters.' };
  return { title: t };
}

/* ------------------------------------------------------------------ retrieval by an agent (ADR 0014) */

/** The retrieval the UI shows: running, or the last one failed. A finished one shows nothing. */
export function activeRetrieval(meta: ArtifactMeta): 'retrieving' | 'failed' | null {
  const s = meta.retrieval?.status;
  return s === 'retrieving' || s === 'failed' ? s : null;
}

/**
 * The grid card's retrieval line, in place of the use line: "Retrieving with an agent" while it runs,
 * "Retrieval failed" when the first one failed (no files), "Update failed" when an update did.
 */
export function retrievalLine(meta: ArtifactMeta): { text: string; tone: 'live' | 'bad' } | null {
  const r = activeRetrieval(meta);
  if (r === 'retrieving') return { text: 'Retrieving with an agent', tone: 'live' };
  if (r === 'failed') return { text: meta.version === 0 ? 'Retrieval failed' : 'Update failed', tone: 'bad' };
  return null;
}

/** A linked artifact the Update button can retrieve again (a claude.ai link, not claude.site, or a Figma frame). */
export function canUpdateFromLink(meta: ArtifactMeta): boolean {
  return openLinkOf(meta.importedFrom) !== undefined;
}

/** Shown when a failed retrieval has no reason of its own. */
export const RETRIEVAL_NO_REASON = 'The agent stopped without handing over the files.';

/* ------------------------------------------------------------------ New artifact › Files */

const DESIGN_FILE = /\.(html?|jsx|tsx|svg|css)$/i;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const PAGE_FILE = /\.html?$/i;

/** The last segment of a path (either separator), for the chosen-files list. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * The kind the files make, like main detects it: any page, component or stylesheet (or only images)
 * is a design, an .excalidraw board a whiteboard, otherwise a doc.
 */
export function kindFromFiles(names: readonly string[]): ArtifactKind {
  if (names.some((n) => DESIGN_FILE.test(n))) return 'design';
  if (names.some((n) => /\.excalidraw$/i.test(n))) return 'whiteboard';
  if (names.length && names.every((n) => IMAGE_FILE.test(n))) return 'design';
  return 'doc';
}

/** Pages a design made of these files could open on (for "Opens on"); index.html first. */
export function entryCandidates(names: readonly string[]): string[] {
  const pages = [...new Set(names.filter((n) => PAGE_FILE.test(n)))];
  return pages.sort((a, b) => Number(/^index\.html?$/i.test(b)) - Number(/^index\.html?$/i.test(a)) || a.localeCompare(b));
}

/** True for a file the Files panel shows as an image. */
export function isImagePath(path: string): boolean {
  return IMAGE_FILE.test(path);
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

/** A data: URL for an image read with `artifacts.readFile` (the renderer CSP allows data: images). */
export function imageDataUrl(path: string, base64: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
  return `data:${IMAGE_MIME[ext] ?? 'application/octet-stream'};base64,${base64}`;
}

/** A page of a design the preview can open on (Files panel › Open on this page). */
export function isPagePath(path: string): boolean {
  return PAGE_FILE.test(path);
}

/* ------------------------------------------------------------------ Files panel */

export interface FileRow {
  /** Full path for a file, the folder's path for a folder row. */
  path: string;
  name: string;
  depth: number;
  dir: boolean;
  size?: number;
  text?: boolean;
}

interface Node {
  dirs: Map<string, Node>;
  files: ArtifactFile[];
}

/** A compact tree of the files (folders first, then files, each sorted by name), flattened to rows. */
export function fileTree(files: readonly ArtifactFile[]): FileRow[] {
  const root: Node = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part);
      if (!next) node.dirs.set(part, (next = { dirs: new Map(), files: [] }));
      node = next;
    }
    node.files.push(f);
  }
  const rows: FileRow[] = [];
  const walk = (node: Node, prefix: string, depth: number) => {
    for (const [name, child] of [...node.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      rows.push({ path, name, depth, dir: true });
      walk(child, path, depth + 1);
    }
    for (const f of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
      rows.push({ path: f.path, name: f.path.split('/').pop()!, depth, dir: false, size: f.size, text: f.text });
    }
  };
  walk(root, '', 0);
  return rows;
}

/* ------------------------------------------------------------------ variations */

/**
 * A design's variation (artifacts.md › Variations): a page under `variants/` beside the untouched entry.
 * `variants/<name>/index.html` (its folder may hold more files), or one file `variants/<name>.html` /
 * `.jsx` / `.tsx`. Its one-line description is `variants/<name>/README.md`.
 */
export interface DesignVariant {
  name: string;
  /** The page the variant is. */
  page: string;
  /** The path main serves its preview at: the page, or a React variant's generated page. */
  previewPath: string;
  react: boolean;
  /** Every file that belongs to it (its folder's and its page), sorted: what Discard deletes. */
  files: string[];
  readme?: string;
}

const VARIANT_PREFIX = `${DESIGN_VARIANTS_DIR}/`;
const REACT_FILE = /\.(jsx|tsx)$/i;
const VARIANT_FILE = /^([^/]+)\.(html?|jsx|tsx)$/i;
const README = 'README.md';

/** The design's variations in its files, by name. A folder with no page is not one (yet). */
export function variantsOf(files: readonly Pick<ArtifactFile, 'path'>[]): DesignVariant[] {
  const byName = new Map<string, { files: string[]; page?: string }>();
  const of = (name: string) => byName.get(name) ?? byName.set(name, { files: [] }).get(name)!;
  for (const { path } of files) {
    if (!path.startsWith(VARIANT_PREFIX)) continue;
    const rest = path.slice(VARIANT_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const v = of(rest.slice(0, slash));
      v.files.push(path);
      if (/^index\.html?$/i.test(rest.slice(slash + 1))) v.page = path;
      continue;
    }
    const single = VARIANT_FILE.exec(rest);
    if (!single) continue;
    const v = of(single[1]!);
    v.files.push(path);
    // The folder's index.html wins over a file of the same name.
    if (!v.page || !/\/index\.html?$/i.test(v.page)) v.page = path;
  }
  const out: DesignVariant[] = [];
  for (const [name, v] of byName) {
    if (!v.page) continue;
    const react = REACT_FILE.test(v.page);
    const readme = `${VARIANT_PREFIX}${name}/${README}`;
    out.push({
      name,
      page: v.page,
      previewPath: react ? reactVariantPreviewPath(v.page) : v.page,
      react,
      files: [...v.files].sort(),
      ...(v.files.includes(readme) ? { readme } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** How many variations Explore variations… asks for (the person can change it before sending). */
export const VARIATIONS_ASKED = 3;
/** The part of the template the person replaces (selected when the composer is filled). */
export const VARIATIONS_WHAT = '<what to explore>';

/**
 * Agent panel › Explore variations…: the message it puts in the composer, after what is typed there
 * already, and where `VARIATIONS_WHAT` sits in it (to select it). The contract says how to write them.
 */
export function variationsPrompt(page: string, typed = ''): { text: string; select: [number, number] } {
  const before = typed.trim() ? `${typed.trimEnd()}\n\n` : '';
  const head = `${before}Make ${VARIATIONS_ASKED} distinct variations of ${page} exploring `;
  const text = `${head}${VARIATIONS_WHAT}. Keep ${page} as it is.`;
  return { text, select: [head.length, head.length + VARIATIONS_WHAT.length] };
}

/** The one-liner of a variant's README: its first line of text (a heading only when there is nothing else). */
export function variantBlurb(readme: string): string {
  const lines = readme.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const text = lines.find((l) => !/^#{1,6}\s/.test(l)) ?? lines[0] ?? '';
  return snippet(text.replace(/^#{1,6}\s+/, '').replace(/^[-*>]\s+/, '').replace(/\*\*|__|`/g, ''), 200);
}

export interface PromotePlan {
  files: Array<{ path: string } & ArtifactFileContent>;
  deletes: string[];
  /** A new entry, when the variant is not the entry's kind of page (an HTML variant of a React design). */
  entry?: string;
  /** Files of the variant written under another name because the design already has one there (its shared style.css, say). */
  renamed?: string[];
  note: string;
}

const REBASED = /\.(html?|css|svg)$/i;

/** Comments pinned on a variant's page (its file, or a React variant's generated preview page). */
export function variantPins<P extends Pick<FeedbackPin, 'page'>>(pins: readonly P[], variant: DesignVariant): P[] {
  return pins.filter((p) => p.page === variant.page || p.page === variant.previewPath);
}

/** The files of a variant Use this one moves (its page and its folder's files but the README): read these for `promotePlan`. */
export function promoteReads(variant: DesignVariant): string[] {
  const folder = `${VARIANT_PREFIX}${variant.name}/`;
  return variant.files.filter((p) => p === variant.page || (p.startsWith(folder) && p !== variant.readme));
}

/**
 * Variations › Use this one, as one `artifacts.writeFiles`: the variant's page replaces the entry, the
 * other files of its folder (not its README) move beside the entry, relative links in the moved pages
 * and stylesheets are rewritten for their new place, and the variant's files are deleted. The entry
 * stays where it is; a variant of the other kind (HTML for a React design or the reverse) becomes the
 * entry under the kind's usual name. A moved file never overwrites one of the design's (`existing`: its
 * current files): a shared style.css stays, the variant's becomes bold-style.css and its links follow.
 * `contents` holds every file of the variant to move.
 */
export function promotePlan(input: { entry: string; variant: DesignVariant; contents: Readonly<Record<string, ArtifactFileContent>>; existing?: readonly string[] }): PromotePlan {
  const { entry, variant } = input;
  const entryDir = dirOf(entry);
  const sameKind = variant.react === REACT_FILE.test(entry);
  const folder = `${VARIANT_PREFIX}${variant.name}/`;
  // Paths the new version already holds (the store folds case): the design's files but the variant's,
  // which go. Only the entry is replaced on purpose (by a page of its kind); any other clash gets a free name.
  const own = new Set(variant.files);
  const taken = new Set((input.existing ?? []).filter((p) => !own.has(p) && !(sameKind && p === entry)).map(foldCase));
  const place = (want: string): string => {
    const free = freePath(want, variant.name, taken);
    taken.add(foldCase(free));
    return free;
  };
  const pageTarget = sameKind ? entry : place(joinPath(entryDir, variant.react ? REACT_DESIGN_ENTRY : HTML_DESIGN_ENTRY));
  const moved = new Map<string, string>();
  const renamed: string[] = [];
  for (const p of promoteReads(variant)) {
    if (p === variant.page) {
      moved.set(p, pageTarget);
      continue;
    }
    const want = joinPath(entryDir, p.slice(folder.length));
    const to = place(want);
    if (to !== want) renamed.push(to);
    moved.set(p, to);
  }
  const files: PromotePlan['files'] = [];
  for (const [from, to] of moved) {
    const c = input.contents[from];
    if (!c) throw new Error(`${from} could not be read.`);
    const data = c.encoding === 'utf8' && REBASED.test(from) ? rebaseRefs(c.data, from, to, moved) : c.data;
    files.push({ path: to, encoding: c.encoding, data });
  }
  const written = new Set(files.map((f) => f.path));
  return {
    files,
    deletes: variant.files.filter((p) => !written.has(p)),
    ...(pageTarget !== entry ? { entry: pageTarget } : {}),
    ...(renamed.length ? { renamed } : {}),
    note: `Used variant ${variant.name}`,
  };
}

function foldCase(path: string): string {
  return path.toLowerCase();
}

/** `want`, or beside it `<variant>-<name>` (then `<variant>-<stem>-2<ext>`, …) when that path is taken. */
function freePath(want: string, variant: string, taken: ReadonlySet<string>): string {
  if (!taken.has(foldCase(want))) return want;
  const dir = dirOf(want);
  const base = want.slice(dir ? dir.length + 1 : 0);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  for (let n = 1; ; n++) {
    const name = `${variant}-${stem}${n > 1 ? `-${n}` : ''}${ext}`;
    const path = joinPath(dir, name);
    if (!taken.has(foldCase(path))) return path;
  }
}

const REF_ATTR = /(\b(?:src|href|poster|action)\s*=\s*)(["'])([^"']*)\2/gi;
const REF_URL = /(url\(\s*)(["']?)([^"')]*)\2(\s*\))/gi;
const REF_IMPORT = /(@import\s+)(["'])([^"']*)\2/gi;

/**
 * Relative links of a file moved from `from` to `to` (attributes, CSS `url()` and `@import`), rewritten
 * so they point at the same file: resolved from its old place, through `moved` when that file moves
 * too, and made relative to its new place. Absolute URLs, `#…`, `/…` and links outside the artifact stay.
 */
export function rebaseRefs(text: string, from: string, to: string, moved: ReadonlyMap<string, string> = new Map()): string {
  const fix = (ref: string): string => {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:|[#/?])/i.test(ref)) return ref;
    const cut = ref.search(/[?#]/);
    const path = cut < 0 ? ref : ref.slice(0, cut);
    const tail = cut < 0 ? '' : ref.slice(cut);
    if (!path) return ref;
    const resolved = normalizePath(joinPath(dirOf(from), path));
    if (resolved === null) return ref;
    let decoded = resolved;
    try {
      decoded = decodeURI(resolved);
    } catch {
      /* keep it as written */
    }
    const dest = moved.get(resolved) ?? (moved.has(decoded) ? encodeURI(moved.get(decoded)!) : resolved);
    const rel = relativePath(dirOf(to), dest);
    return rel === path ? ref : rel + tail;
  };
  return text
    .replace(REF_ATTR, (_m, pre: string, q: string, ref: string) => `${pre}${q}${fix(ref)}${q}`)
    .replace(REF_URL, (_m, pre: string, q: string, ref: string, post: string) => `${pre}${q}${fix(ref.trim())}${q}${post}`)
    .replace(REF_IMPORT, (_m, pre: string, q: string, ref: string) => `${pre}${q}${fix(ref)}${q}`);
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function joinPath(dir: string, path: string): string {
  return dir ? `${dir}/${path}` : path;
}

/** `a/./b/../c` → `a/c`; null when it climbs out of the artifact. */
function normalizePath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

/** The path from folder `dir` to file `path` (both inside the artifact). */
function relativePath(dir: string, path: string): string {
  const a = dir ? dir.split('/') : [];
  const b = path.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/* ------------------------------------------------------------------ artifact agent */

/** The switcher's New conversation: the panel shows a first-message composer next to the live tabs. */
export const NEW_CONVERSATION = 'new';

/** The artifact's live conversations and the one the Agent panel shows. */
export interface ArtifactAgents {
  /** Live (not archived) conversations whose summary names this artifact, newest first. */
  live: AgentSummary[];
  /** The one shown: the selected one while it is live, else the newest; none while composing a new one. */
  selected?: AgentSummary;
  /** New conversation was chosen (and there is room for one): the panel shows the first-message composer. */
  composing: boolean;
}

/**
 * The artifact's conversations (Artifacts › open view › Agent panel; ADR 0017, amendment 2026-12-07: up to
 * `MAX_LIVE_ARTIFACT_CONVERSATIONS` at once). `selectedId` is the panel's pick for this artifact (the UI
 * store's): a live conversation, or `NEW_CONVERSATION`. A pick that is no longer live (ended, deleted)
 * or unknown falls back to the newest; New conversation at the cap does too. A session that only carries the
 * artifact's id (a video export, `isArtifactConversation` false) is not one of its conversations, as in main.
 */
export function artifactAgentOf(
  agents: Iterable<AgentSummary>,
  artifactId: string,
  selectedId?: string,
): ArtifactAgents {
  const live: AgentSummary[] = [];
  for (const a of agents) if (a.artifactId === artifactId && isArtifactConversation(a) && !a.archived) live.push(a);
  live.sort((a, b) => b.createdAt - a.createdAt || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
  if (selectedId === NEW_CONVERSATION && live.length < MAX_LIVE_ARTIFACT_CONVERSATIONS)
    return { live, composing: true };
  const selected = live.find((a) => a.id === selectedId) ?? live[0];
  return { live, ...(selected ? { selected } : {}), composing: false };
}

/** The switcher's tabs, left to right: the oldest first, so a new conversation opens at the right. */
export function conversationTabs(live: readonly AgentSummary[]): AgentSummary[] {
  return [...live].reverse();
}

/**
 * The conversation next to `currentId` in the switcher (Ctrl/Cmd+Alt+← / →), wrapping around. While
 * composing a new one (`currentId` not a tab), → goes to the first tab and ← to the last.
 */
export function adjacentConversation(
  tabs: readonly AgentSummary[],
  currentId: string | undefined,
  step: 1 | -1,
): AgentSummary | undefined {
  if (!tabs.length) return undefined;
  const at = tabs.findIndex((a) => a.id === currentId);
  if (at < 0) return step === 1 ? tabs[0] : tabs[tabs.length - 1];
  return tabs[(at + step + tabs.length) % tabs.length];
}

/**
 * Which live conversation to end so another fits (the cap's message): the oldest that is not on a
 * turn, else the oldest. Main names the same one.
 */
export function conversationToEnd(live: readonly AgentSummary[]): AgentSummary | undefined {
  const oldest = [...live].reverse();
  return oldest.find((a) => !isAgentWorking(a.status)) ?? oldest[0];
}

/** Statuses in which the agent is working (or about to): New conversation asks to stop it, Stop is offered. */
const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);
export function isAgentWorking(status: AgentStatus): boolean {
  return WORKING.has(status);
}

/**
 * A research record's header strip (screen-artifacts.md › Research records), from its live conversations: `asks` while
 * one waits for an answer (or a permission; it wins, and names the conversation Answer shows), `working` while one is
 * on a turn, else nothing.
 */
export type ResearchStripState = { state: 'asks'; agent: AgentSummary } | { state: 'working' } | null;
export function researchStripState(live: readonly AgentSummary[]): ResearchStripState {
  const asks = live.find((a) => !a.archived && (a.status === 'has-question' || a.status === 'needs-permission'));
  if (asks) return { state: 'asks', agent: asks };
  return live.some((a) => !a.archived && isAgentWorking(a.status)) ? { state: 'working' } : null;
}

/** A row of the Agent panel's History: one conversation with the artifact, live or ended. */
export interface ConversationRow {
  agent: AgentSummary;
  /** live: on a turn; idle: the current conversation, waiting for you; ended: archived (New conversation). */
  state: 'live' | 'idle' | 'ended';
  /** The versions it wrote (`agent:<id>` authors): first and last, and how many. */
  versions?: { first: number; last: number; count: number };
}

/** The versions an agent wrote (each version records its author as `agent:<id>`). */
export function conversationVersions(versions: readonly ArtifactVersion[], agentId: string): ConversationRow['versions'] {
  const mine = versions.filter((v) => v.author === `agent:${agentId}`).map((v) => v.version);
  if (!mine.length) return undefined;
  return { first: Math.min(...mine), last: Math.max(...mine), count: mine.length };
}

/**
 * The artifact's conversations for its History: the live ones at the top, then the archived ones, each
 * newest first (deduplicated by id; a live summary wins, it is the newer). Video export sessions are left out.
 */
export function artifactConversations(live: Iterable<AgentSummary>, archived: Iterable<AgentSummary>, artifactId: string, versions: readonly ArtifactVersion[]): ConversationRow[] {
  const byId = new Map<string, AgentSummary>();
  for (const a of archived) if (a.artifactId === artifactId && isArtifactConversation(a) && a.archived) byId.set(a.id, a);
  for (const a of live) if (a.artifactId === artifactId && isArtifactConversation(a) && !a.archived) byId.set(a.id, a);
  return [...byId.values()]
    .sort(
      (a, b) =>
        Number(!!a.archived) - Number(!!b.archived) ||
        b.createdAt - a.createdAt ||
        (b.id < a.id ? -1 : b.id > a.id ? 1 : 0),
    )
    .map((agent) => {
      const v = conversationVersions(versions, agent.id);
      return { agent, state: agent.archived ? 'ended' : isAgentWorking(agent.status) ? 'live' : 'idle', ...(v ? { versions: v } : {}) };
    });
}

/** "v12–v15", "v4" or undefined when it wrote none. */
export function conversationVersionsLabel(v: ConversationRow['versions']): string | undefined {
  if (!v) return undefined;
  return v.first === v.last ? `v${v.first}` : `v${v.first}–v${v.last}`;
}

/**
 * Compare for a History row: the version before its first write against its last one. Undefined when
 * there is nothing to compare (it wrote nothing, or only v1 and nothing came before it).
 */
export function conversationCompare(v: ConversationRow['versions']): { from: number; to: number } | undefined {
  if (!v) return undefined;
  const from = v.first > 1 ? v.first - 1 : v.first;
  return from < v.last ? { from, to: v.last } : undefined;
}

/* ------------------------------------------------------------------ point and comment */

/**
 * One comment the user pinned on the preview (`@oide/protocol`'s ArtifactPin): waiting to be sent to the
 * artifact agent, sent (`sent`), or checked against the agent's next version (`resolved`).
 */
export type FeedbackPin = ArtifactPin;

/**
 * Where a pin stands in the Feedback tray:
 * - `open`: not sent yet (Send N to agent);
 * - `sent`: sent while the view showed `version` (Sent · v5), no newer version by that agent yet;
 * - `addressed`: the agent it went to has saved `version` since (Addressed in v6?: Resolve or Reopen);
 * - `resolved`: the user resolved it (behind Show N resolved).
 */
export type PinState = { kind: 'open' } | { kind: 'sent'; version: number } | { kind: 'addressed'; sent: number; version: number } | { kind: 'resolved' };

/** A pin's state against the artifact's versions (newest first; any order works). */
export function pinState(pin: FeedbackPin, versions: readonly ArtifactVersion[]): PinState {
  if (pin.resolved) return { kind: 'resolved' };
  const sent = pin.sent;
  if (!sent) return { kind: 'open' };
  const by = `agent:${sent.agentId}`;
  // A newer version written by the agent the pin went to, after it was sent: the newest one is offered.
  let newest = 0;
  for (const v of versions) if (v.author === by && v.version > sent.version && v.ts >= sent.at && v.version > newest) newest = v.version;
  return newest ? { kind: 'addressed', sent: sent.version, version: newest } : { kind: 'sent', version: sent.version };
}

/** Pins that are not sent yet (the ones Send N to agent sends). */
export function unsentPins(pins: readonly FeedbackPin[]): FeedbackPin[] {
  return pins.filter((p) => !p.sent && !p.resolved);
}

/** Collapse whitespace and cut to `max` characters (with an ellipsis). Text only, never HTML. */
export function snippet(text: string, max = 120): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** A quoted snippet that cannot break out of its quotes. */
function quoted(text: string, max = 120): string {
  return `"${snippet(text, max).replace(/"/g, "'")}"`;
}

/** A selector inside a code span (backticks in it would end the span early). */
function code(text: string): string {
  return `\`${text.replace(/`/g, "'").slice(0, 500)}\``;
}

/** Where a pin points, for the tray and the message: "index.html › `main > h2`", 'Under "Retry" › paragraph'. */
export function pinWhere(pin: Pick<FeedbackPin, 'page' | 'selector' | 'tag' | 'heading' | 'block'>): string {
  if (pin.selector !== undefined || pin.page !== undefined) {
    const el = pin.selector ? code(pin.selector) : pin.tag ? `<${pin.tag}>` : 'the page';
    return pin.page ? `${pin.page} › ${el}` : el;
  }
  const block = pin.block ?? 'block';
  if (block === 'heading' && pin.heading) return `Heading ${quoted(pin.heading, 80)}`;
  return pin.heading ? `Under ${quoted(pin.heading, 80)} › ${block}` : `Before the first heading › ${block}`;
}

/**
 * The one text message "Send N to agent" sends: the checked pins in marker order, numbered 1..N,
 * each with where it points, the quoted text and the user's comment; then what the user typed in
 * the composer, if anything. Plain text: comments and snippets are the user's or the page's words,
 * sent as they are (no HTML, no markup beyond the selector's code span).
 */
export function buildFeedbackMessage(input: { title: string; version: number; pins: readonly FeedbackPin[]; text?: string }): string {
  const pins = unsentPins(input.pins).filter((p) => p.checked && p.comment.trim()).sort((a, b) => a.n - b.n);
  const extra = input.text?.trim() ?? '';
  if (!pins.length) return extra;
  const lines = pins.map((p, i) => {
    const said = p.comment.trim().replace(/\s*\n\s*/g, ' ');
    const at = p.width ? ` (at ${p.width}px)` : '';
    const text = p.text.trim() ? ` (${quoted(p.text)})` : '';
    return `${i + 1}. ${pinWhere(p)}${at}${text}: ${said}`;
  });
  return [
    `Feedback on the preview of ${input.title} (v${input.version}):`,
    '',
    ...lines,
    ...(extra ? ['', extra] : []),
    '',
    pins.length === 1 ? 'Change the artifact to address this point.' : 'Change the artifact to address each point.',
  ].join('\n');
}

/* ------------------------------------------------------------------ preview sizes */

/**
 * The design Preview's Size switch: Fit fills the pane; the others render the page at a fixed CSS
 * width. Custom is a width (or width × height) the person types; Landscape (not at Fit) swaps a
 * device's width and height, so the page is laid out at the device's height.
 */
export type PreviewSize = 'fit' | 'desktop' | 'tablet' | 'mobile' | 'custom';

/** The named sizes with their device's width and height (as on the Canvas, `canvasModel.ts`). */
export const PREVIEW_SIZES: ReadonlyArray<{ value: Exclude<PreviewSize, 'custom'>; label: string; width?: number; height?: number }> = [
  { value: 'fit', label: 'Fit' },
  { value: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { value: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { value: 'mobile', label: 'Mobile', width: 390, height: 844 },
];

/** A width or height kept within these bounds (CSS px; the Canvas's custom frame width). */
export const PREVIEW_DIM = { min: 240, max: 2560 } as const;

/** A device size: its CSS width and, when known, its height. */
export interface PreviewDims {
  w: number;
  h?: number;
}

/** An artifact's Preview size: the choice, the Custom dimensions (kept while another size is chosen) and Landscape. */
export interface PreviewSizing {
  size: PreviewSize;
  custom?: PreviewDims;
  landscape?: boolean;
}

export const FIT_SIZING: PreviewSizing = { size: 'fit' };
/** Custom before a width was typed. */
export const DEFAULT_CUSTOM: PreviewDims = { w: 1280 };

const clampDim = (n: number) => Math.min(PREVIEW_DIM.max, Math.max(PREVIEW_DIM.min, Math.round(n)));

/** A custom width's height when none was given: the nearest device class's (as a Canvas frame's). */
export function customHeight(width: number): number {
  return width >= 1024 ? 900 : width >= 600 ? 1024 : 844;
}

/**
 * The Custom field's text: "1440", "375x667", "375 × 667", "375*667 px". Each side within
 * `PREVIEW_DIM`; anything else is null.
 */
export function parsePreviewDims(text: string): PreviewDims | null {
  const m = /^\s*(\d{2,5})\s*(?:[x×*,]\s*(\d{2,5}))?\s*(?:px)?\s*$/i.exec(text);
  if (!m) return null;
  const w = Number(m[1]);
  const h = m[2] === undefined ? undefined : Number(m[2]);
  const ok = (n: number) => n >= PREVIEW_DIM.min && n <= PREVIEW_DIM.max;
  if (!ok(w) || (h !== undefined && !ok(h))) return null;
  return h === undefined ? { w } : { w, h };
}

/** "1440", "375×667". */
export function formatPreviewDims(d: PreviewDims): string {
  return d.h === undefined ? String(d.w) : `${d.w}×${d.h}`;
}

/** The device a sizing renders, portrait (undefined at Fit). */
export function previewDevice(s: PreviewSizing): { w: number; h: number } | undefined {
  if (s.size === 'fit') return undefined;
  if (s.size === 'custom') {
    const c = s.custom ?? DEFAULT_CUSTOM;
    return { w: c.w, h: c.h ?? customHeight(c.w) };
  }
  const named = PREVIEW_SIZES.find((p) => p.value === s.size);
  return named?.width && named.height ? { w: named.width, h: named.height } : undefined;
}

/** A size's CSS width in px (undefined at Fit): the device's width, or its height in Landscape. */
export function previewSizeWidth(size: PreviewSize | PreviewSizing): number | undefined {
  const s = typeof size === 'string' ? { size } : size;
  const d = previewDevice(s);
  if (!d) return undefined;
  return clampDim(s.landscape ? d.h : d.w);
}

/**
 * The sizing for a Canvas frame opened in Preview: the named size of that width, else Custom at that
 * width (portrait; the other Custom dimensions are replaced).
 */
export function sizingForWidth(width: number): PreviewSizing {
  const named = PREVIEW_SIZES.find((p) => p.width === width);
  return named ? { size: named.value } : { size: 'custom', custom: { w: clampDim(width) } };
}

/** A stored sizing, checked field by field (localStorage is not trusted to hold what was written). */
export function parsePreviewSizing(raw: unknown): PreviewSizing | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { size, custom, landscape } = raw as Record<string, unknown>;
  const sizes: readonly unknown[] = ['fit', 'desktop', 'tablet', 'mobile', 'custom'];
  if (!sizes.includes(size)) return undefined;
  const out: PreviewSizing = { size: size as PreviewSize };
  if (custom && typeof custom === 'object') {
    const { w, h } = custom as Record<string, unknown>;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= PREVIEW_DIM.min && n <= PREVIEW_DIM.max;
    if (ok(w)) out.custom = ok(h) ? { w, h } : { w };
  }
  if (landscape === true) out.landscape = true;
  return out;
}

/** Where the design frame sits in its pane: its CSS size, the scale it is drawn at and its left offset (centred). */
export interface FrameFit {
  /** CSS width and height of the page inside the frame. */
  w: number;
  h: number;
  /** 1, or less when the pane is narrower than the fixed width (never more: a frame is never wider than the pane). */
  scale: number;
  /** Left offset in the pane, in pane pixels. */
  left: number;
}

/**
 * The frame for a pane of `box` px at a fixed CSS `width` (undefined: Fit, the pane's own size). A
 * fixed width narrower than the pane is centred; a wider one is scaled down to the pane's width and
 * its CSS height grown so the scaled frame still fills the pane's height.
 */
export function frameFit(box: { w: number; h: number }, width?: number): FrameFit {
  if (!width || box.w <= 0) return { w: box.w, h: box.h, scale: 1, left: 0 };
  const scale = Math.min(1, box.w / width);
  return { w: width, h: box.h / scale, scale, left: Math.max(0, (box.w - width * scale) / 2) };
}

/** The next marker number for an artifact's pins. */
export function nextPinNumber(pins: readonly FeedbackPin[]): number {
  return pins.reduce((m, p) => Math.max(m, p.n), 0) + 1;
}

/* ------------------------------------------------------------------ design checks */

/** What each design check is called in the findings list and in the comment it pins. */
export const CHECK_RULE_LABEL: Record<DesignCheckRule, string> = {
  contrast: 'Contrast',
  alt: 'Alt text',
  name: 'Accessible name',
  'tap-size': 'Tap target',
  overflow: 'Overflow',
};

const NAMELESS: Record<string, string> = { button: 'Button', a: 'Link', input: 'Field', select: 'Field', textarea: 'Field' };

/**
 * A finding in words, built here from its rule and numbers (the frame sends no prose of its own):
 * "Contrast 2.8:1, needs 4.5:1", "Tap target 16×16 px, needs 24×24 px".
 */
export function findingDetail(f: DesignCheckFinding): string {
  switch (f.rule) {
    case 'contrast':
      return `Contrast ${f.ratio ?? '?'}:1, needs ${f.need ?? 4.5}:1${f.need === 3 ? ' (large text)' : ''}`;
    case 'alt':
      return 'Alt text missing on this image';
    case 'name': {
      const what = NAMELESS[f.tag] ?? 'Control';
      return what === 'Field' ? 'Accessible name missing: this field has no label' : `Accessible name missing: this ${what.toLowerCase()} has no text, aria-label or title`;
    }
    case 'tap-size':
      return `Tap target ${f.w ?? '?'}×${f.h ?? '?'} px, needs 24×24 px`;
    case 'overflow':
      return `Overflow: ${f.w ?? '?'} px wide, ${f.by ?? '?'} px past the ${f.viewport ?? '?'} px page`;
  }
}

/** The Feedback tray pin for a finding ("Add to feedback"): where it points and the finding as its comment. */
export function findingPin(f: DesignCheckFinding, page: string): Omit<FeedbackPin, 'id' | 'n' | 'checked'> {
  return { page, selector: f.selector, tag: f.tag, text: snippet(f.text, 300), comment: `${findingDetail(f)}.` };
}

/** Findings per rule, for the list's header and telemetry. */
export function findingCounts(findings: readonly DesignCheckFinding[]): Record<DesignCheckRule, number> {
  const out: Record<DesignCheckRule, number> = { contrast: 0, alt: 0, name: 0, 'tap-size': 0, overflow: 0 };
  for (const f of findings) out[f.rule]++;
  return out;
}

/* ---------------------------------------------- start a design from a reference (screen-artifacts.md) */

/** What a new design's agent starts from: a description, and images (pasted, dropped, added or sketched). */
export interface DesignReference {
  text: string;
  /** Images that are not sketches (screenshots, mock-ups). */
  images: number;
  /** Sketches drawn in the dialog (Sketch). */
  sketches: number;
}

/** The `artifact_created` origin of a design made from a reference: a sketch wins over other images. */
export function referenceFrom(ref: DesignReference): 'reference' | 'sketch' {
  return ref.sketches > 0 ? 'sketch' : 'reference';
}

/** Whether New artifact › Start from has anything in it (then Create starts the design's agent). */
export function hasReference(ref: DesignReference): boolean {
  return ref.text.trim() !== '' || ref.images + ref.sketches > 0;
}

/**
 * The first message of a design's agent started from New artifact › Start from: the person's
 * description first, then what the attached images are and how to use them.
 */
export function referenceBrief(ref: DesignReference): string {
  const text = ref.text.trim();
  const n = ref.images + ref.sketches;
  if (!n) return `Make this design from scratch.\n\n${text}`;
  const what =
    ref.sketches && ref.images
      ? `The attached sketch${ref.sketches > 1 ? 'es are wireframes' : ' is a wireframe'} and the other image${ref.images > 1 ? 's are references' : ' is a reference'} (a screenshot or mock-up)`
      : ref.sketches
        ? `The attached sketch${ref.sketches > 1 ? 'es are wireframes' : ' is a wireframe'}`
        : `The attached image${ref.images > 1 ? 's are references' : ' is a reference'} (a screenshot or mock-up)`;
  const how = ref.sketches
    ? 'Follow the layout of the sketch: where each block sits, its size and its labels. Fill in the visual design; do not copy the hand-drawn look.'
    : 'Follow its layout, structure and content, in a design of your own: do not copy logos or brand assets.';
  return [text ? `Make this design: ${text}` : 'Make this design from the attached reference.', `${what}. ${how}`].join('\n\n');
}

/** The longest title derived from a description (New artifact › Create with no title). */
const DERIVED_TITLE_MAX = 60;

/**
 * The title of a design created with no title (New artifact › Start from): the description's first
 * clause ("A pricing page: three plans…" → "A pricing page"), cut at a word under 60 characters;
 * else the first image's name without its extension ("Design from checkout"); else "New design".
 */
export function derivedDesignTitle(text: string, imageNames: readonly string[] = []): string {
  const first =
    text
      .trim()
      .split(/\r?\n|[:;.!?](?:\s|$)|\s[-–—]\s/)[0]
      ?.replace(/\s+/g, ' ')
      .trim() ?? '';
  if (first) {
    let t = first;
    if (t.length > DERIVED_TITLE_MAX) {
      const cut = t.slice(0, DERIVED_TITLE_MAX + 1);
      const space = cut.lastIndexOf(' ');
      t = `${(space > 20 ? cut.slice(0, space) : cut.slice(0, DERIVED_TITLE_MAX)).replace(/[\s,]+$/, '')}…`;
    }
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  const stem = imageNames.map((n) => n.replace(/\.[A-Za-z0-9]+$/, '').trim()).find(Boolean);
  return stem ? `Design from ${stem}`.slice(0, 200) : 'New design';
}

/** The folder of a design started from images where those images are kept (New artifact › Start from). */
export const REFERENCES_DIR = 'references';

/**
 * Where each Start from image is saved in the new design: `references/<its name>`, made a safe
 * artifact path and unique ("shot.png", "shot-2.png"); an image with no name gets `reference-<n>`.
 */
export function referencePaths(
  images: ReadonlyArray<{ name?: string | undefined; mediaType: string }>,
): string[] {
  const used = new Set<string>();
  return images.map((img, i) => {
    const ext = img.mediaType === 'image/jpeg' ? 'jpg' : (img.mediaType.split('/')[1] ?? 'png');
    const raw = (img.name ?? '').split(/[\\/]/).pop() ?? '';
    const clean = raw
      .replace(/[^A-Za-z0-9._ -]+/g, '-')
      .replace(/^[.\s-]+/, '')
      .trim();
    const named =
      clean && /\.[A-Za-z0-9]+$/.test(clean)
        ? clean
        : clean
          ? `${clean}.${ext}`
          : `reference-${i + 1}.${ext}`;
    const dot = named.lastIndexOf('.');
    const [stem, suffix] = [named.slice(0, dot), named.slice(dot)];
    let candidate = named;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${suffix}`;
    // A name a file can't have in an artifact (a Windows device name such as CON.png): a plain one.
    if (!isSafeArtifactPath(`${REFERENCES_DIR}/${candidate}`)) {
      candidate = `reference-${i + 1}.${ext}`;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `reference-${i + 1}-${n}.${ext}`;
    }
    used.add(candidate.toLowerCase());
    return `${REFERENCES_DIR}/${candidate}`;
  });
}

/** Added to a Start from brief once its images are saved in the design (`referencePaths`). */
export function referencesNote(paths: readonly string[]): string {
  const list = paths.join(', ');
  return `The ${paths.length === 1 ? 'image is' : 'images are'} also saved in this design's files (${list}), so later conversations can look at ${paths.length === 1 ? 'it' : 'them'} again. Keep the ${REFERENCES_DIR}/ folder as it is, and don't use those files in the pages.`;
}

/** Turn into a design…: the new design's title. */
export function designFromWhiteboardTitle(title: string): string {
  return `${title} design`.slice(0, 200);
}

/** Turn into a design…: the first message of the new design's agent. */
export function whiteboardBrief(board: { id: string; title: string }): string {
  return [
    `Make this design from the whiteboard "${board.title}" (artifact id ${board.id}).`,
    `The attached image is the whiteboard rendered as a PNG. Read the whiteboard itself with artifacts_read (id ${board.id}) for its exact text and labels.`,
    'Treat the whiteboard as a wireframe: follow its layout, where each block sits, its size and its labels. Fill in the visual design; do not copy the hand-drawn look.',
  ].join('\n\n');
}

/* ------------------------------------------------------------------ styles and variables */

/** A text file of a design, as the Styles tab reads it (`artifacts.readFile`, UTF-8). */
export interface StyleFile {
  path: string;
  text: string;
}

/** Where a value sits in a file: `[start, end)` offsets into its text. */
export interface StyleRange {
  path: string;
  start: number;
  end: number;
}

/** A custom property declared on `:root`, every place it is declared, and how often `var()` uses it. */
export interface CssVariable {
  /** `--accent`. */
  name: string;
  /** The first top-level declaration's value (the first override's when there is none). */
  value: string;
  /** `conditional`: inside `@media` / `@supports`, an override Save leaves alone while an unconditional declaration exists. */
  decls: Array<StyleRange & { value: string; conditional: boolean }>;
  uses: number;
}

/** A colour written out (hex, rgb(), hsl()) in the design's HTML, CSS or JSX, grouped by its hex. */
export interface RawColour {
  /** `#7AA2F7` (`#RRGGBBAA` when not opaque): the group, and the value a new variable gets. */
  key: string;
  count: number;
  /** Per file, most uses first. */
  files: Array<{ path: string; count: number }>;
  occurrences: Array<StyleRange & { literal: string }>;
}

/** A distinct font family / size / weight / line-height combination and how many rules set it. */
export interface TextStyle {
  key: string;
  family?: string;
  size?: string;
  weight?: string;
  lineHeight?: string;
  count: number;
}

export interface ValueCount {
  value: string;
  count: number;
}

/** Everything the Styles tab shows: the `:root` variables, raw colours, text styles, spacing and radii. */
export interface DesignStyles {
  vars: CssVariable[];
  colours: RawColour[];
  textStyles: TextStyle[];
  spacing: ValueCount[];
  radii: ValueCount[];
}

const SHEET_FILE = /\.(css|scss|less)$/i;
const MARKUP_FILE = /\.(html?|svg)$/i;
/**
 * Components (a React design's JSX): only their style objects and the CSS in their template strings
 * are read. Plain scripts are not: a colour there may feed a canvas or a chart, where `var()` means nothing.
 */
const SCRIPT_FILE = /\.(jsx|tsx)$/i;
/** The files the Styles tab reads: pages, stylesheets and components. */
export function isStyleSourcePath(path: string): boolean {
  return SHEET_FILE.test(path) || MARKUP_FILE.test(path) || SCRIPT_FILE.test(path);
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();

/**
 * A colour literal as its group key: `#fff`, `#FFFFFF`, `rgb(255 255 255)` and `hsl(0 0% 100%)` are all
 * `#FFFFFF`; an alpha below 1 adds a byte. Null for what is not a colour this reads (named colours,
 * `rgb(var(--x))`, templates).
 */
export function colourKey(literal: string): string | null {
  const v = literal.trim();
  const h = /^#([0-9a-f]{3,8})$/i.exec(v)?.[1];
  if (h) {
    if (![3, 4, 6, 8].includes(h.length)) return null;
    const full = (h.length <= 4 ? [...h].map((c) => c + c).join('') : h).toUpperCase();
    return `#${full.length === 8 && full.endsWith('FF') ? full.slice(0, 6) : full}`;
  }
  const alpha = (a: string | undefined, pct: string | undefined) => {
    if (a === undefined) return '';
    const n = Math.max(0, Math.min(1, Number(a) / (pct ? 100 : 1)));
    return Number.isFinite(n) && n < 1 ? hex2(n * 255) : '';
  };
  const rgb = /^rgba?\(\s*([\d.]+)(?:\s*,\s*|\s+)([\d.]+)(?:\s*,\s*|\s+)([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/i.exec(v);
  if (rgb) return `#${hex2(Number(rgb[1]))}${hex2(Number(rgb[2]))}${hex2(Number(rgb[3]))}${alpha(rgb[4], rgb[5])}`;
  const hsl = /^hsla?\(\s*(-?[\d.]+)(?:deg)?(?:\s*,\s*|\s+)([\d.]+)%(?:\s*,\s*|\s+)([\d.]+)%\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/i.exec(v);
  if (hsl) {
    const hue = (((Number(hsl[1]) % 360) + 360) % 360) / 360;
    const s = Math.min(1, Number(hsl[2]) / 100);
    const l = Math.min(1, Number(hsl[3]) / 100);
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const ch = (t: number) => {
      const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
      const c = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
      return c * 255;
    };
    return `#${hex2(ch(hue + 1 / 3))}${hex2(ch(hue))}${hex2(ch(hue - 1 / 3))}${alpha(hsl[4], hsl[5])}`;
  }
  return null;
}

/** A colour literal inside a CSS value or a script: hex (not an id, an entity or part of a word), rgb(), hsl(). */
const COLOUR_RE = /(?<![\w&#-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?)\([^()]*\)/gi;

interface Decl {
  prop: string;
  value: string;
  /** Absolute offsets of the trimmed value. */
  start: number;
  end: number;
}

interface Block {
  selector: string;
  decls: Decl[];
  /** Absolute offset just after the block's `{`. */
  open: number;
  /**
   * Inside `@media` or `@supports` (at any depth): a conditional override such as a dark theme. A
   * block inside `@layer`, `@container` or a nesting wrapper is not: it applies as written.
   */
  conditional: boolean;
}

/** Comments blanked to spaces (offsets stay the same). */
const blankComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length));

/**
 * `text` cut at each `sep` that is not inside quotes or brackets (`rgb(1, 2, 3)`, `'0 0 1px #fff, …'`,
 * `url("data:…;base64,…")` stay whole). Joining the parts with `sep` gives `text` back.
 */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** `prop: value; …` with absolute offsets (from `base`). */
function parseDecls(body: string, base: number, sep = ';', lower = true): Decl[] {
  const out: Decl[] = [];
  let at = 0;
  for (const part of splitTop(body, sep)) {
    const colon = part.indexOf(':');
    if (colon > 0) {
      const prop = part.slice(0, colon).trim();
      const raw = part.slice(colon + 1);
      const lead = raw.length - raw.trimStart().length;
      const value = raw.trim();
      if (prop && value && /^[-\w]+$/.test(prop)) {
        const start = base + at + colon + 1 + lead;
        out.push({ prop: lower ? prop.toLowerCase() : prop, value, start, end: start + value.length });
      }
    }
    at += part.length + sep.length;
  }
  return out;
}

/** The innermost `selector { declarations }` blocks of a stylesheet (conditional @media blocks included). */
function parseBlocks(css: string, base: number): Block[] {
  const clean = blankComments(css);
  const out: Block[] = [];
  const re = /([^{}]*)\{([^{}]*)\}/g;
  // The enclosing blocks' preludes (`@media (…)`, `@layer base`) before each block's `{`, walked once
  // from the start (a block found opens and closes before the next one).
  const stack: string[] = [];
  let pos = 0;
  let prelude = 0;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const open = m.index + m[1]!.length + 1;
    for (; pos < open - 1; pos++) {
      const c = clean[pos];
      if (c === '{') {
        stack.push(clean.slice(prelude, pos).trim());
        prelude = pos + 1;
      } else if (c === '}') {
        stack.pop();
        prelude = pos + 1;
      } else if (c === ';') prelude = pos + 1;
    }
    const selector = m[1]!.split(';').pop()!.trim();
    const conditional = stack.some((p) => /^@(media|supports)\b/i.test(p));
    out.push({ selector, decls: parseDecls(m[2]!, base + open), open: base + open, conditional });
  }
  return out;
}

type Region = { kind: 'sheet'; text: string; base: number } | { kind: 'inline'; text: string; base: number };

/** The CSS inside a page: its `<style>` blocks and `style="…"` attributes. */
function markupRegions(html: string): Region[] {
  const out: Region[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (let m = styleRe.exec(html); m; m = styleRe.exec(html)) out.push({ kind: 'sheet', text: m[1]!, base: m.index + m[0].indexOf('>') + 1 });
  const attrRe = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (let m = attrRe.exec(html); m; m = attrRe.exec(html)) {
    const text = m[1] ?? m[2] ?? '';
    out.push({ kind: 'inline', text, base: m.index + m[0].length - 1 - text.length });
  }
  return out;
}

const camelToKebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
/** JSX `style={{ fontSize: 14, color: '#fff' }}` as declarations (numbers in px where CSS wants a length). */
function jsxStyleDecls(text: string): Decl[][] {
  const out: Decl[][] = [];
  const re = /style=\{\{([^{}]*)\}\}/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push(
      parseDecls(m[1]!, m.index + m[0].indexOf('{{') + 2, ',', false).map((d) => {
        const prop = camelToKebab(d.prop.replace(/^['"]|['"]$/g, ''));
        let value = d.value.replace(/^['"`]|['"`]$/g, '');
        if (/^-?[\d.]+$/.test(value) && !/^(font-weight|line-height|opacity|z-index|flex)/.test(prop)) value = value === '0' ? '0' : `${value}px`;
        return { ...d, prop, value };
      }),
    );
  }
  return out;
}

/** `:root`, also in a list (`:root, .light`) or at the start of a template string (a React design's `<style>`). */
const isRootSelector = (selector: string) => selector.split(',').some((s) => /(?:^|[\s`'">]):root$/.test(s.trim()));

interface FileParse {
  path: string;
  text: string;
  /** Declarations with the selector of their block (inline and JSX style: none), their rule or attribute, and whether that rule is conditional. */
  decls: Array<Decl & { selector?: string; group: number; conditional?: boolean }>;
  /** Top-level `:root` blocks (the offset just after `{`); one inside `@media` is an override, not a home for new variables. */
  roots: number[];
  script: boolean;
}

function parseFile(f: StyleFile): FileParse {
  const decls: FileParse['decls'] = [];
  const roots: number[] = [];
  let group = 0;
  const addBlocks = (blocks: Block[]) => {
    for (const b of blocks) {
      if (isRootSelector(b.selector) && !b.conditional) roots.push(b.open);
      group++;
      for (const d of b.decls) decls.push({ ...d, selector: b.selector, group, conditional: b.conditional });
    }
  };
  const addGroup = (ds: Decl[]) => {
    group++;
    for (const d of ds) decls.push({ ...d, group });
  };
  const script = SCRIPT_FILE.test(f.path);
  if (SHEET_FILE.test(f.path)) addBlocks(parseBlocks(f.text, 0));
  else if (MARKUP_FILE.test(f.path)) {
    for (const r of markupRegions(f.text)) {
      if (r.kind === 'sheet') addBlocks(parseBlocks(r.text, r.base));
      else addGroup(parseDecls(blankComments(r.text), r.base));
    }
  } else if (script) {
    // CSS in template strings (a React design's <style>{`…`}</style>), and inline style objects.
    for (const m of f.text.matchAll(/`([^`]*)`/g)) addBlocks(parseBlocks(m[1]!, m.index + 1));
    for (const ds of jsxStyleDecls(f.text)) addGroup(ds);
  }
  return { path: f.path, text: f.text, decls, roots, script };
}

/**
 * Every colour literal the scan counts in one file: in CSS declaration values only (stylesheets,
 * `<style>`, `style=""`, a component's style objects and template-string CSS); never a custom
 * property's own value, nor a fragment reference such as `url(#grad)`.
 */
function colourOccurrences(p: FileParse): Array<StyleRange & { literal: string; key: string }> {
  const out: Array<StyleRange & { literal: string; key: string }> = [];
  for (const d of p.decls) {
    if (d.prop.startsWith('--')) continue;
    const value = p.text.slice(d.start, d.end);
    for (const m of value.matchAll(COLOUR_RE)) {
      const literal = m[0];
      if (/[${}]/.test(literal) || /url\(\s*['"]?$/i.test(value.slice(0, m.index))) continue;
      const key = colourKey(literal);
      const start = d.start + m.index;
      if (key) out.push({ path: p.path, start, end: start + literal.length, literal, key });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

const WEIGHTS: Record<string, string> = { normal: '400', bold: '700' };
const firstFamily = (v: string) => v.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
const LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)$/;
const RADIUS = /^(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%)$/;

/** The `font` shorthand's parts: `600 14px/20px Inter, sans-serif`. */
function fontShorthand(v: string): Partial<Record<'family' | 'size' | 'weight' | 'lineHeight', string>> {
  const m = /^(?:(?:italic|oblique|normal|small-caps)\s+)*(?:(\d{3}|bold|normal)\s+)?([\d.]+(?:px|rem|em|pt|%))(?:\s*\/\s*([\d.]+(?:px|rem|em|%)?|normal))?\s+(.+)$/i.exec(v.trim());
  if (!m) return {};
  return { ...(m[1] ? { weight: WEIGHTS[m[1].toLowerCase()] ?? m[1] } : {}), size: m[2]!, ...(m[3] ? { lineHeight: m[3] } : {}), family: firstFamily(m[4]!) };
}

const countUp = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
const sortedCounts = (map: Map<string, number>): ValueCount[] =>
  [...map].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || parseFloat(a.value) - parseFloat(b.value) || a.value.localeCompare(b.value));

/**
 * Scan a design's text files for its styles (Design panel › Styles): the custom properties declared
 * on `:root` (every declaration, and the `var()` uses), the colours written out in CSS values and
 * scripts with how often each is used and where, the text style combinations rules set, and the
 * spacing and radius values in use. Pure; files that are not pages, stylesheets or scripts are skipped.
 */
export function scanDesignStyles(files: readonly StyleFile[]): DesignStyles {
  const parsed = files.filter((f) => isStyleSourcePath(f.path)).map(parseFile);
  const vars = new Map<string, CssVariable>();
  const colours = new Map<string, RawColour>();
  const text = new Map<string, TextStyle>();
  const spacing = new Map<string, number>();
  const radii = new Map<string, number>();
  for (const p of parsed) {
    for (const d of p.decls) {
      if (d.prop.startsWith('--') && d.selector !== undefined && isRootSelector(d.selector)) {
        const v = vars.get(d.prop) ?? { name: d.prop, value: d.value, decls: [], uses: 0 };
        // The value shown is the base one: a top-level declaration wins over an earlier override.
        if (!d.conditional && v.decls.every((x) => x.conditional)) v.value = d.value;
        v.decls.push({ path: p.path, start: d.start, end: d.end, value: d.value, conditional: !!d.conditional });
        vars.set(d.prop, v);
      }
    }
    for (const o of colourOccurrences(p)) {
      const c = colours.get(o.key) ?? { key: o.key, count: 0, files: [], occurrences: [] };
      c.count++;
      c.occurrences.push({ path: o.path, start: o.start, end: o.end, literal: o.literal });
      const f = c.files.find((x) => x.path === o.path);
      if (f) f.count++;
      else c.files.push({ path: o.path, count: 1 });
      colours.set(o.key, c);
    }
    // Text styles: per rule (or style attribute), the font properties it sets together.
    const groups = new Map<number, Decl[]>();
    for (const d of p.decls) {
      if (/^(font|font-family|font-size|font-weight|line-height)$/.test(d.prop)) groups.set(d.group, [...(groups.get(d.group) ?? []), d]);
      if (/^(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$/.test(d.prop))
        for (const t of d.value.split(/\s+/)) if (LENGTH.test(t) && parseFloat(t) !== 0) countUp(spacing, t);
      if (/^border(-(top|bottom)-(left|right))?-radius$/.test(d.prop))
        for (const t of d.value.split(/[\s/]+/)) if (RADIUS.test(t) && parseFloat(t) !== 0) countUp(radii, t);
    }
    for (const ds of groups.values()) {
      const s: Partial<Record<'family' | 'size' | 'weight' | 'lineHeight', string>> = {};
      for (const d of ds) {
        if (d.prop === 'font') Object.assign(s, fontShorthand(d.value));
        else if (d.prop === 'font-family') s.family = firstFamily(d.value);
        else if (d.prop === 'font-size') s.size = d.value;
        else if (d.prop === 'font-weight') s.weight = WEIGHTS[d.value.toLowerCase()] ?? d.value;
        else if (d.prop === 'line-height') s.lineHeight = d.value;
      }
      if (!s.size && !s.family) continue;
      const key = [s.family ?? '', s.size ?? '', s.weight ?? '', s.lineHeight ?? ''].join('|');
      const t = text.get(key) ?? { key, ...s, count: 0 };
      t.count++;
      text.set(key, t);
    }
  }
  for (const p of parsed) for (const m of p.text.matchAll(/var\(\s*(--[\w-]+)/g)) {
    const v = vars.get(m[1]!);
    if (v) v.uses++;
  }
  return {
    vars: [...vars.values()],
    colours: [...colours.values()].map((c) => ({ ...c, files: c.files.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)) })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    textStyles: [...text.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    spacing: sortedCounts(spacing),
    radii: sortedCounts(radii),
  };
}

/** "Inter · 24px/32px · 600": a text style as the Styles tab lists it. */
export function textStyleLabel(t: Pick<TextStyle, 'family' | 'size' | 'weight' | 'lineHeight'>): string {
  return [t.family, t.size ? (t.lineHeight ? `${t.size}/${t.lineHeight}` : t.size) : t.lineHeight ? `line ${t.lineHeight}` : undefined, t.weight].filter(Boolean).join(' · ');
}

/**
 * A variable value the Styles tab accepts: one CSS value that cannot end the declaration, the rule,
 * the `<style>` or a component's template string, nor open a comment: no `; { } < > \` or backtick,
 * no `/*` or `*\/`, `${`, and quotes and brackets balanced.
 */
export function validVariableValue(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Give it a value.';
  if (v.length > 200) return 'Use at most 200 characters.';
  if (/[;{}<>`\\]/.test(v) || /\/\*|\*\//.test(v)) return 'One CSS value, without ; { } < > \\ ` or comments.';
  let quote: string | null = null;
  let parens = 0;
  for (const c of v) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') parens++;
    else if (c === ')' && --parens < 0) break;
  }
  if (quote || parens !== 0) return 'Close every quote and bracket.';
  return null;
}

/**
 * Edited variable values written into every unconditional `:root` declaration of each (the same
 * `:root` repeated in each page's `<style>`, one inside `@layer` included), as the changed files only
 * (one `artifacts.writeFiles`, one version). An override inside `@media` or `@supports` (a dark theme)
 * keeps its own value, unless the variable is declared nowhere else: then the declarations holding the
 * value shown are the ones written. Names that are not declared are ignored.
 */
export function applyVariableEdits(files: readonly StyleFile[], edits: Readonly<Record<string, string>>): StyleFile[] {
  const { vars } = scanDesignStyles(files);
  const byPath = new Map<string, Array<{ start: number; end: number; value: string }>>();
  for (const v of vars) {
    const next = edits[v.name];
    if (next === undefined) continue;
    const base = v.decls.some((d) => !d.conditional);
    for (const d of v.decls)
      if ((base ? !d.conditional : d.value === v.value) && d.value !== next.trim()) byPath.set(d.path, [...(byPath.get(d.path) ?? []), { start: d.start, end: d.end, value: next.trim() }]);
  }
  return files.flatMap((f) => {
    const reps = byPath.get(f.path);
    return reps ? [{ path: f.path, text: spliceAll(f.text, reps) }] : [];
  });
}

/** Replace ranges (non-overlapping) from the end, so earlier offsets stay right. */
function spliceAll(text: string, reps: ReadonlyArray<{ start: number; end: number; value: string }>): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.start - a.start)) out = out.slice(0, r.start) + r.value + out.slice(r.end);
  return out;
}

/** `--brand-blue` from what the user typed (`brand-blue`, `--brand-blue`), or an error. */
export function variableName(raw: string, taken: readonly string[] = []): { name: string } | { error: string } {
  const n = raw.trim().replace(/^--/, '');
  if (!n) return { error: 'Give it a name.' };
  if (!/^[a-zA-Z_][\w-]{0,62}$/.test(n)) return { error: 'Letters, digits, - and _ only, starting with a letter.' };
  const name = `--${n}`;
  if (taken.includes(name)) return { error: `${name} already exists.` };
  return { name };
}

/**
 * How Make a variable works for a design: `direct` (oIDE declares it and replaces the uses) or
 * `agent` (a React design styled with Tailwind classes has no stylesheet to declare it in: ask the agent).
 */
export function makeVariableMode(files: readonly StyleFile[], entry: string): 'direct' | 'agent' {
  if (!SCRIPT_FILE.test(entry)) return 'direct';
  return files.some((f) => SCRIPT_FILE.test(f.path) && parseFile(f).roots.length) ? 'direct' : 'agent';
}

/** A path relative to a page (`./css/site.css`, `../site.css`) as an artifact path. */
function resolveFrom(page: string, href: string): string {
  const clean = href.split(/[?#]/)[0]!;
  const parts = clean.startsWith('/') ? [] : page.split('/').slice(0, -1);
  for (const seg of clean.replace(/^\/+/, '').split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** The stylesheets a page links (`<link rel="stylesheet" href>` and `@import`). */
function linkedSheets(page: StyleFile): string[] {
  const out: string[] = [];
  for (const m of page.text.matchAll(/<link\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/gi)) if (/\.css(\?|#|$)/i.test(m[1]!)) out.push(resolveFrom(page.path, m[1]!));
  for (const m of page.text.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/gi)) out.push(resolveFrom(page.path, m[1]!));
  return out;
}

/** Add `--name: value;` to a file's first `:root` block, else a new one (a stylesheet's top, a page's `<style>`). */
function declareIn(f: StyleFile, name: string, value: string): string {
  const p = parseFile(f);
  const decl = `${name}: ${value};`;
  if (p.roots.length) {
    const at = p.roots[0]!;
    const indent = /\n([ \t]+)\S/.exec(f.text.slice(at, at + 200))?.[1] ?? '  ';
    return `${f.text.slice(0, at)}\n${indent}${decl}${f.text.slice(at)}`;
  }
  if (SHEET_FILE.test(f.path)) return `:root {\n  ${decl}\n}\n\n${f.text}`;
  // An SVG is its own document (an <img> does not see the page's variables) and XML has one root
  // element: the declaration goes in a <style> inside <svg>, where `:root` is the <svg> element.
  if (/\.svg$/i.test(f.path)) {
    const svg = /<svg\b[^>]*>/i.exec(f.text);
    if (!svg) return f.text;
    if (svg[0].endsWith('/>')) return `${f.text.slice(0, svg.index)}${svg[0].slice(0, -2).trimEnd()}><style>:root { ${decl} }</style></svg>${f.text.slice(svg.index + svg[0].length)}`;
    const style = /<style\b[^>]*>/i.exec(f.text.slice(svg.index));
    const at = style ? svg.index + style.index + style[0].length : svg.index + svg[0].length;
    return `${f.text.slice(0, at)}${style ? `\n:root { ${decl} }\n` : `<style>:root { ${decl} }</style>`}${f.text.slice(at)}`;
  }
  const style = /<style\b[^>]*>/i.exec(f.text);
  if (style) {
    const at = style.index + style[0].length;
    return `${f.text.slice(0, at)}\n:root { ${decl} }\n${f.text.slice(at)}`;
  }
  const head = f.text.toLowerCase().indexOf('</head>');
  if (head >= 0) return `${f.text.slice(0, head)}<style>:root { ${decl} }</style>\n${f.text.slice(head)}`;
  return `<style>:root { ${decl} }</style>\n${f.text}`;
}

export interface MakeVariablePlan {
  /** The changed files, as they will be written. */
  files: StyleFile[];
  /** Uses replaced with `var(--name)`, in all, and per file. */
  replaced: number;
  perFile: Array<{ path: string; count: number }>;
  /** Where `--name: value` is declared. */
  declaredIn: string[];
}

/**
 * Make a variable: declare `name: key` on `:root` and replace every counted use of the colour `key`
 * with `var(name)`. Declared once in the design's main stylesheet (the one with a `:root` already, else
 * the one the entry links, else the first); a page with uses that does not link it, and a design with
 * no stylesheet, gets it in its own `<style>`. With no uses (a colour from the design rules) it is only
 * declared.
 */
export function makeVariablePlan(files: readonly StyleFile[], entry: string, key: string, name: string): MakeVariablePlan {
  const { colours } = scanDesignStyles(files);
  const colour = colours.find((c) => c.key === key);
  const occ = colour?.occurrences ?? [];
  const texts = new Map(files.map((f) => [f.path, f.text]));
  const byPath = new Map<string, Array<{ start: number; end: number; value: string }>>();
  for (const o of occ) byPath.set(o.path, [...(byPath.get(o.path) ?? []), { start: o.start, end: o.end, value: `var(${name})` }]);
  for (const [path, reps] of byPath) texts.set(path, spliceAll(texts.get(path)!, reps));

  // A React design's runtime loads no stylesheet: its variables live in the component's template-string `:root`.
  const sheets = SCRIPT_FILE.test(entry) ? [] : files.filter((f) => SHEET_FILE.test(f.path));
  const entryFile = files.find((f) => f.path === entry);
  const entryLinks = entryFile && MARKUP_FILE.test(entry) ? linkedSheets(entryFile) : [];
  const sheet =
    sheets.find((f) => parseFile(f).roots.length) ??
    sheets.find((f) => entryLinks.includes(f.path)) ??
    sheets.find((f) => byPath.has(f.path)) ??
    sheets[0];
  const declaredIn: string[] = [];
  const declare = (path: string) => {
    if (declaredIn.includes(path)) return;
    texts.set(path, declareIn({ path, text: texts.get(path)! }, name, key));
    declaredIn.push(path);
  };
  if (sheet) {
    declare(sheet.path);
    const pages = files.filter((f) => /\.html?$/i.test(f.path));
    for (const path of byPath.keys()) {
      const f = files.find((x) => x.path === path)!;
      // A page (or an SVG, its own document) that does not load the declaring sheet declares it itself.
      if (MARKUP_FILE.test(path) && !linkedSheets(f).includes(sheet.path)) declare(path);
      // Another stylesheet: declared in it too when some page loads it without the declaring sheet.
      else if (SHEET_FILE.test(path) && path !== sheet.path && pages.some((p) => linkedSheets(p).includes(path) && !linkedSheets(p).includes(sheet.path))) declare(path);
    }
  } else {
    const rootedFiles = files.filter((f) => !SHEET_FILE.test(f.path) && parseFile(f).roots.length);
    const rooted = rootedFiles.find((f) => f.path === entry) ?? rootedFiles[0];
    // Uses in a stylesheet a React design never loads still change, but declaring there would do nothing.
    const pages = [...byPath.keys()].filter((p) => MARKUP_FILE.test(p) || SCRIPT_FILE.test(p));
    if (!pages.length) declare(rooted?.path ?? entry);
    for (const path of pages) {
      const isPage = MARKUP_FILE.test(path);
      // A script with uses but no `:root`: the variable goes where the design already declares them.
      declare(isPage || parseFile({ path, text: texts.get(path)! }).roots.length ? path : (rooted?.path ?? entry));
    }
  }
  const changed = new Set([...byPath.keys(), ...declaredIn]);
  return {
    files: files.filter((f) => changed.has(f.path)).map((f) => ({ path: f.path, text: texts.get(f.path)! })),
    replaced: occ.length,
    perFile: colour?.files ?? [],
    declaredIn,
  };
}

/** A colour named in the design rules: its hex, its custom property name when the rules give one, and a label. */
export interface RulesColour {
  key: string;
  name?: string;
  label: string;
}

/**
 * The colours a style guide names (Design rules): `--accent: #7AA2F7` gives the name `--accent`; any
 * other colour is labelled with the words before it on its line ("Accent", "running green").
 */
export function rulesColours(text: string): RulesColour[] {
  const out: RulesColour[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    let prevEnd = 0;
    const named = new Map<number, string>();
    for (const m of line.matchAll(/(--[\w-]+)\s*:\s*/g)) named.set(m.index + m[0].length, m[1]!);
    for (const m of line.matchAll(COLOUR_RE)) {
      const from = prevEnd;
      prevEnd = m.index + m[0].length;
      const key = colourKey(m[0]);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const name = named.get(m.index);
      const before = line
        .slice(from, m.index)
        .replace(/[`*_>#|[\]()-]+/g, ' ')
        .replace(/[\s:,;.]+$/, '')
        .split(/[,;:.]/)
        .pop()!
        .trim()
        .split(/\s+/)
        .slice(-3)
        .join(' ');
      out.push({ key, ...(name ? { name } : {}), label: name ?? (before || key) });
    }
  }
  return out;
}

/**
 * The design against its rules: the rules' colours it does not use (neither a variable's value nor a
 * written-out colour), and its variables whose value differs from the colour the rules give that name.
 */
export function compareWithRules(styles: DesignStyles, rules: readonly RulesColour[]): { unused: RulesColour[]; differs: Record<string, string> } {
  const used = new Set<string>(styles.colours.map((c) => c.key));
  for (const v of styles.vars) {
    const k = colourKey(v.value);
    if (k) used.add(k);
  }
  const differs: Record<string, string> = {};
  for (const r of rules) {
    if (!r.name) continue;
    const v = styles.vars.find((x) => x.name === r.name);
    const k = v && colourKey(v.value);
    if (k && k !== r.key) differs[r.name] = r.key;
  }
  return { unused: rules.filter((r) => !used.has(r.key)), differs };
}

/** The variables whose value is this colour (the Design panel's Fill and Text offer them first). */
export function variablesForColour(styles: DesignStyles | null, colour: string | undefined): string[] {
  const k = colour ? colourKey(colour) : null;
  if (!styles || !k) return [];
  return styles.vars.filter((v) => colourKey(v.value) === k).map((v) => v.name);
}

/** The text style a selection's computed font matches (family, px size, weight and line height where the style sets them). */
export function textStyleFor(styles: DesignStyles | null, s: { fontFamily?: string; fontSize?: string; fontWeight?: string; lineHeight?: string }): TextStyle | undefined {
  if (!styles || !s.fontSize) return undefined;
  const px = parseFloat(s.fontSize);
  const family = s.fontFamily ? firstFamily(s.fontFamily).toLowerCase() : '';
  const weight = WEIGHTS[s.fontWeight ?? ''] ?? s.fontWeight;
  const lhPx = (v: string) => (/^[\d.]+$/.test(v) ? parseFloat(v) * px : /px$/.test(v) ? parseFloat(v) : /rem$/.test(v) ? parseFloat(v) * 16 : NaN);
  return styles.textStyles.find((t) => {
    if (!t.size || !/px$/.test(t.size) || parseFloat(t.size) !== px) return false;
    if (t.family && t.family.toLowerCase() !== family) return false;
    if (t.weight && t.weight !== weight) return false;
    if (t.lineHeight && s.lineHeight && Math.abs(lhPx(t.lineHeight) - parseFloat(s.lineHeight)) > 0.5) return false;
    return true;
  });
}

/** Compare's code diff: two columns, or one with removed lines above added ones. */
export type CodeLayout = 'side' | 'inline';

/** How the code diff starts: one column where room is short (on a phone, and beside the Agent panel). */
export function startingCodeLayout(room: { phone: boolean; panelOpen: boolean }): CodeLayout {
  return room.phone || room.panelOpen ? 'inline' : 'side';
}
