/**
 * Pure helpers for the Artifacts screen: filtering, "used by agents" lines, history labels,
 * claude.ai link checks, retrieval states, the New artifact dialog's file rules, the Files panel's
 * tree and front-matter handling. No React, no bridge (unit-testable).
 */
import {
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  DESIGN_VARIANTS_DIR,
  HTML_DESIGN_ENTRY,
  REACT_DESIGN_ENTRY,
  parseBoard,
  classifyClaudeLink,
  reactVariantPreviewPath,
  type AgentStatus,
  type AgentSummary,
  type ArtifactFile,
  type ArtifactFileContent,
  type ArtifactKind,
  type ArtifactMeta,
  type ArtifactUse,
  type ArtifactVersion,
  type DesignCheckFinding,
  type DesignCheckRule,
} from '@oide/protocol';

export type KindTab = 'all' | ArtifactKind;

export const KIND_TABS: ReadonlyArray<{ id: KindTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'design', label: 'Designs' },
  { id: 'doc', label: 'Docs' },
  { id: 'whiteboard', label: 'Whiteboards' },
  { id: 'board', label: 'Boards' },
];

export const KIND_LABEL: Record<ArtifactKind, string> = { design: 'Design', doc: 'Doc', whiteboard: 'Whiteboard', board: 'Board' };

export interface ArtifactFilter {
  kind: KindTab;
  /** `'all'` or a project id (the shared project scope). */
  project: string;
  query: string;
}

export function filterArtifacts(list: ArtifactMeta[], f: ArtifactFilter, projectName: (id: string | undefined) => string = (id) => id ?? ''): ArtifactMeta[] {
  const q = f.query.trim().toLowerCase();
  return list.filter((a) => {
    if (f.kind !== 'all' && a.kind !== f.kind) return false;
    if (f.project !== 'all' && a.projectId !== f.project) return false;
    if (!q) return true;
    return [a.title, KIND_LABEL[a.kind], projectName(a.projectId), a.slug].some((s) => s.toLowerCase().includes(q));
  });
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
  const agentId = v.author.startsWith('agent:') ? v.author.slice(6) : undefined;
  const who = agentId ? `${agentTitle(agentId) ?? agentId} agent` : v.author === 'user' ? 'edited by you' : v.author === BOARD_OIDE_AUTHOR ? BOARD_OIDE_AUTHOR_NAME : v.author;
  const note = v.note && !/^edited by you$/i.test(v.note) ? ` · ${v.note.charAt(0).toLowerCase()}${v.note.slice(1)}` : '';
  return `v${v.version} · ${who}${note} · ${clockTime(v.ts, now)}`;
}

const CLAUDE_HOSTS = ['claude.ai', 'claude.site'];

/**
 * True for https links on claude.ai / claude.site (host only). Used for links already stored on an
 * artifact; a link about to be imported goes through `classifyClaudeLink` (see `importLinkError`).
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

/** Why a link can't be retrieved (a chat link, another host, not a link), or undefined when it can. */
export function importLinkError(raw: string): string | undefined {
  const r = classifyClaudeLink(raw);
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

/** A linked artifact the Update button can retrieve again (a claude.ai link, not claude.site). */
export function canUpdateFromLink(meta: ArtifactMeta): boolean {
  return canOpenClaudeLink(meta.importedFrom);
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

/** The `oide-artifact://` URL of another page of the design, from its entry's preview URL. */
export function designPageUrl(entryUrl: string, page: string): string {
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i.exec(entryUrl)?.[0] ?? entryUrl.replace(/[^/]*$/, '');
  return origin + page.split('/').map(encodeURIComponent).join('/');
}

export interface PromotePlan {
  files: Array<{ path: string } & ArtifactFileContent>;
  deletes: string[];
  /** A new entry, when the variant is not the entry's kind of page (an HTML variant of a React design). */
  entry?: string;
  note: string;
}

const REBASED = /\.(html?|css|svg)$/i;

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
 * entry under the kind's usual name. `contents` holds every file of the variant to move.
 */
export function promotePlan(input: { entry: string; variant: DesignVariant; contents: Readonly<Record<string, ArtifactFileContent>> }): PromotePlan {
  const { entry, variant } = input;
  const entryDir = dirOf(entry);
  const sameKind = variant.react === REACT_FILE.test(entry);
  const pageTarget = sameKind ? entry : joinPath(entryDir, variant.react ? REACT_DESIGN_ENTRY : HTML_DESIGN_ENTRY);
  const folder = `${VARIANT_PREFIX}${variant.name}/`;
  const moved = new Map<string, string>();
  for (const p of promoteReads(variant)) moved.set(p, p === variant.page ? pageTarget : joinPath(entryDir, p.slice(folder.length)));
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
    note: `Used variant ${variant.name}`,
  };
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
 * or unknown falls back to the newest; New conversation at the cap does too.
 */
export function artifactAgentOf(
  agents: Iterable<AgentSummary>,
  artifactId: string,
  selectedId?: string,
): ArtifactAgents {
  const live: AgentSummary[] = [];
  for (const a of agents) if (a.artifactId === artifactId && !a.archived) live.push(a);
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
 * newest first (deduplicated by id; a live summary wins, it is the newer).
 */
export function artifactConversations(live: Iterable<AgentSummary>, archived: Iterable<AgentSummary>, artifactId: string, versions: readonly ArtifactVersion[]): ConversationRow[] {
  const byId = new Map<string, AgentSummary>();
  for (const a of archived) if (a.artifactId === artifactId && a.archived) byId.set(a.id, a);
  for (const a of live) if (a.artifactId === artifactId && !a.archived) byId.set(a.id, a);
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

/** One comment the user pinned on the preview, waiting to be sent to the artifact agent. */
export interface FeedbackPin {
  id: string;
  /** The marker's number in the preview (stable while the pin lives). */
  n: number;
  /** Design: the page inside the artifact (`index.html`). */
  page?: string;
  /** Design: the element's CSS selector (from the frame's picker; untrusted text). */
  selector?: string;
  /** Design: the element's tag name. */
  tag?: string;
  /** Doc: the nearest heading above the block (or the block itself, when it is a heading). */
  heading?: string;
  /** Doc: the block's kind ("paragraph", "list item", "heading"…) and its index among the blocks. */
  block?: string;
  blockIndex?: number;
  /** Design: the preview's CSS width when the pin was made at a fixed size (Desktop, Tablet, Mobile); absent at Fit. */
  width?: number;
  /** The start of the element's text, whitespace collapsed. */
  text: string;
  comment: string;
  /** Sent with the next "Send N to agent". */
  checked: boolean;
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
  const pins = input.pins.filter((p) => p.checked && p.comment.trim()).sort((a, b) => a.n - b.n);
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

/** The design Preview's Size switch: Fit fills the pane; the others render the page at a fixed CSS width. */
export type PreviewSize = 'fit' | 'desktop' | 'tablet' | 'mobile';

export const PREVIEW_SIZES: ReadonlyArray<{ value: PreviewSize; label: string; width?: number }> = [
  { value: 'fit', label: 'Fit' },
  { value: 'desktop', label: 'Desktop', width: 1440 },
  { value: 'tablet', label: 'Tablet', width: 768 },
  { value: 'mobile', label: 'Mobile', width: 390 },
];

/** A size's CSS width in px (undefined at Fit). */
export function previewSizeWidth(size: PreviewSize): number | undefined {
  return PREVIEW_SIZES.find((s) => s.value === size)?.width;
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
