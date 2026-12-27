import { z } from 'zod';
import { Id } from './id.js';
import { isTailwindClassToken, TAILWIND_CLASS_MAX } from './tailwind.js';
import { ResearchInfo } from './research.js';

export const ArtifactKind = z.enum(['design', 'doc', 'whiteboard', 'board']);
export type ArtifactKind = z.infer<typeof ArtifactKind>;

/**
 * What a new artifact started from (New artifact › Create, telemetry `artifact_created`): nothing
 * (`blank`), a description or pasted/added images (`reference`), a Sketch drawn in the dialog
 * (`sketch`), a whiteboard's Turn into a design (`whiteboard`), or a research record's hand-over to a design or
 * a doc (`research`, ADR 0056). The last four start the new artifact's agent.
 */
export const ArtifactCreatedFrom = z.enum(['blank', 'reference', 'sketch', 'whiteboard', 'research']);
export type ArtifactCreatedFrom = z.infer<typeof ArtifactCreatedFrom>;

/* ---------------------------------------------------------------- multi-file artifacts (ADR 0014) */

/** Limits for one artifact (every version is a full snapshot of its files). */
export const ARTIFACT_LIMITS = {
  files: 500,
  fileBytes: 10 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
  pathLength: 260,
  depth: 16,
} as const;

/** Names oIDE keeps for itself at the top of an artifact folder (case-folded). */
const RESERVED_TOP = new Set(['artifact.json', '.versions', '.staging', '__oide']);
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;

/**
 * A file path inside an artifact folder: relative, forward slashes only, no empty, `.` or `..`
 * segments, no drive letter, no control characters or `<>:"|?*\`, no segment ending in a dot or
 * space or named like a Windows device, at most 16 deep and 260 characters, and not one of oIDE's own
 * names at the top (`artifact.json`, `.versions`, `.staging`, `__oide`), and no `~<digit>` (a Windows 8.3
 * short name such as `ARTIFA~1.JSO` reaches a reserved file). Main and the renderer share it;
 * main still resolves every path and checks it sits inside the artifact folder.
 */
export function isSafeArtifactPath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0 || p.length > ARTIFACT_LIMITS.pathLength) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>:"|?*\\]/.test(p)) return false;
  if (p.startsWith('/')) return false;
  const parts = p.split('/');
  if (parts.length > ARTIFACT_LIMITS.depth) return false;
  for (const s of parts) {
    // `~<digit>` is how Windows spells 8.3 short names (`ARTIFA~1.JSO` is artifact.json): never accepted.
    if (!s || s === '.' || s === '..' || /[. ]$/.test(s) || WINDOWS_RESERVED.test(s) || /~\d/.test(s)) return false;
  }
  return !RESERVED_TOP.has(parts[0]!.toLowerCase());
}

export const ArtifactPath = z.string().refine(isSafeArtifactPath, 'Not a valid file path inside an artifact');
export type ArtifactPath = z.infer<typeof ArtifactPath>;

/* ------------------------------------------------------------------ export (a design's More actions) */

/** `png` and `pdf`: a file the user names in the save dialog; `clipboard`: a PNG on the clipboard; `files`: every file into a folder. */
export const ArtifactExportFormat = z.enum(['png', 'pdf', 'clipboard', 'files']);
export type ArtifactExportFormat = z.infer<typeof ArtifactExportFormat>;

/** The page size an export renders at, in CSS pixels; a full-page render grows to the page's height, at most `fullPageHeight`. */
export const ARTIFACT_EXPORT_LIMITS = {
  minWidth: 240,
  maxWidth: 3840,
  minHeight: 200,
  maxHeight: 4000,
  fullPageHeight: 16_000,
  defaultWidth: 1280,
  defaultHeight: 800,
  /** Pixels per CSS pixel a PNG may be rendered at (Export PNG › 1× / 2×): 2× doubles both sides, the layout stays the same. */
  scales: [1, 2],
  /** Largest PNG or PDF web mode hands to the browser as a download (it travels base64 in the command's answer). */
  downloadBytes: 48 * 1024 * 1024,
} as const;

/** Pixels per CSS pixel of an exported PNG: 1× (the default) or 2× (sharp on a high-density screen). */
export const ArtifactExportScale = z.union([z.literal(1), z.literal(2)]);
export type ArtifactExportScale = z.infer<typeof ArtifactExportScale>;

/** What a web-mode export download is. */
export const ArtifactExportMime = z.enum(['image/png', 'application/pdf']);
export type ArtifactExportMime = z.infer<typeof ArtifactExportMime>;

/* ------------------------------------------------------------------ design rules */

/**
 * A file of a project named by its path relative to the project root (a design's rules file): relative,
 * forward slashes, no empty, `.` or `..` segments, no `.git` segment, no drive letter, no control
 * characters or `<>:"|?*\`, no segment ending in a dot or space or named like a Windows device, no
 * `~<digit>` (an 8.3 short name), at most 32 deep and 1024 characters. Main still resolves it (and
 * its links) and checks it sits inside the project before using it.
 */
export function isSafeProjectFilePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0 || p.length > 1024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>:"|?*\\]/.test(p)) return false;
  if (p.startsWith('/')) return false;
  const parts = p.split('/');
  if (parts.length > 32) return false;
  return parts.every((s) => s && s !== '.' && s !== '..' && s.toLowerCase() !== '.git' && !/[. ]$/.test(s) && !WINDOWS_RESERVED.test(s) && !/~\d/.test(s));
}

export const ProjectFilePath = z.string().refine(isSafeProjectFilePath, 'Not a file path inside the project');
export type ProjectFilePath = z.infer<typeof ProjectFilePath>;

/**
 * Where a design's rules come from (artifacts.md › Design rules): a doc artifact (read with
 * `artifacts_read`) or a file of the project (relative to its root, read with Read). The agent of a
 * design reads them first and follows them. A project's default (`.oide/config.json` › `designRules`)
 * is one of the two; a design's own choice wins, and `none` on a design turns the default off for it.
 */
export const DesignRulesSource = z.discriminatedUnion('source', [
  z.object({ source: z.literal('artifact'), artifactId: Id }),
  z.object({ source: z.literal('project_file'), path: ProjectFilePath }),
]);
export type DesignRulesSource = z.infer<typeof DesignRulesSource>;

/** A design's own choice: a source, or `none` (no rules, not even the project's default). */
export const DesignRules = z.discriminatedUnion('source', [...DesignRulesSource.options, z.object({ source: z.literal('none') })]);
export type DesignRules = z.infer<typeof DesignRules>;

/** Lenient on disk: a value that is not valid (a hand edit, a newer oIDE) is dropped, never fails the file. */
export const lenientOptional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (schema.safeParse(v).success ? v : undefined), schema.optional());

/**
 * The rules a design follows: its own choice, else the project's default. `none` (or nothing at all)
 * is `undefined`. `projectDefault` says the source came from the project.
 */
export function effectiveDesignRules(own: DesignRules | undefined, projectDefault: DesignRulesSource | undefined): { rules: DesignRulesSource; projectDefault: boolean } | undefined {
  if (own) return own.source === 'none' ? undefined : { rules: own, projectDefault: false };
  return projectDefault ? { rules: projectDefault, projectDefault: true } : undefined;
}

/** A design's rules as the Agent panel shows them (`artifacts.designRules`). */
export const DesignRulesInfo = z.object({
  /** The design's own choice (`none` included); unset follows the project's default. */
  own: DesignRules.optional(),
  /** The project's default (`.oide/config.json`, trusted projects only). */
  projectDefault: DesignRulesSource.optional(),
  /**
   * What the agent follows and how the chip names it (the file name, the doc's title). `problem` when the
   * source can no longer be read (a doc deleted, a file moved): the agent then gets no rules line.
   */
  effective: z.object({ rules: DesignRulesSource, projectDefault: z.boolean(), label: z.string(), problem: z.string().optional() }).optional(),
  /** The design belongs to a project: its files can be picked. */
  hasProject: z.boolean(),
});
export type DesignRulesInfo = z.infer<typeof DesignRulesInfo>;

/** What the Design rules picker offers: the doc artifacts and the Markdown files of the project. */
export const DesignRulesOptions = z.object({
  docs: z.array(z.object({ id: Id, title: z.string() })),
  files: z.array(z.string()),
  /** More Markdown files than the list holds. */
  truncated: z.boolean(),
  /** With a project: whether it is trusted (only then can its default change, so Write them from the project… needs it). */
  projectTrusted: z.boolean().optional(),
});
export type DesignRulesOptions = z.infer<typeof DesignRulesOptions>;

/** File name of a project path (`docs/wiki/pages/design-system.md` → `design-system.md`), for the chip. */
export function designRulesFileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** One file of an artifact version, as listed by `artifacts.files` and the MCP `artifacts_read`. */
export const ArtifactFile = z.object({
  path: ArtifactPath,
  size: z.number().int().nonnegative(),
  /** Text files are read and written as UTF-8, everything else as base64. */
  text: z.boolean(),
});
export type ArtifactFile = z.infer<typeof ArtifactFile>;

/** File content crossing IPC or MCP: UTF-8 text, or base64 for anything binary (images, fonts). */
export const ArtifactFileContent = z.object({ encoding: z.enum(['utf8', 'base64']), data: z.string() });
export type ArtifactFileContent = z.infer<typeof ArtifactFileContent>;

/**
 * Files sent with New artifact › Import in web mode, from the device the browser runs on. One call carries them all, and
 * the web server takes 48 MB at once: `totalBytes` keeps them under it as base64.
 */
export const ARTIFACT_UPLOAD_LIMITS = { totalBytes: 32 * 1024 * 1024 } as const;

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;
export const ArtifactUploads = z
  .array(
    z.object({
      /** A plain file name: it goes at the top of the artifact. */
      name: ArtifactPath.refine((n) => !n.includes('/'), 'Expected a file name, not a path'),
      dataBase64: z
        .string()
        .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Expected base64')
        .max(base64Length(ARTIFACT_LIMITS.fileBytes), 'The file is larger than 10 MB.'),
    }),
  )
  .max(ARTIFACT_LIMITS.files)
  .refine((l) => l.reduce((n, f) => n + f.dataBase64.length, 0) <= base64Length(ARTIFACT_UPLOAD_LIMITS.totalBytes) + 4 * l.length, 'Files from this device can be at most 32 MB together.')
  .refine((l) => new Set(l.map((f) => f.name.toLowerCase())).size === l.length, 'Two of the files have the same name.');
export type ArtifactUploads = z.infer<typeof ArtifactUploads>;

/**
 * Retrieval of a linked artifact by an agent (ADR 0014). oIDE never downloads claude.ai content: it
 * starts an agent (the user's own `claude` CLI) that reads the link with the claude.ai tools the CLI
 * has and hands the files back through oIDE's MCP tools. A finished retrieval becomes a new version.
 */
export const ArtifactRetrievalStatus = z.enum(['retrieving', 'ready', 'failed']);
export type ArtifactRetrievalStatus = z.infer<typeof ArtifactRetrievalStatus>;

export const ArtifactRetrieval = z.object({
  status: ArtifactRetrievalStatus,
  /** The agent retrieving it (while `retrieving`), or the one that last tried. */
  agentId: Id.optional(),
  /** `import` the first retrieval, `update` the Update button, `retry` after a failure. */
  trigger: z.enum(['import', 'update', 'retry']),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  /** Why the last retrieval failed, in the agent's or oIDE's words (shown to the user, never sent anywhere). */
  error: z.string().max(2000).optional(),
  /** When a retrieval last succeeded. */
  retrievedAt: z.number().optional(),
});
export type ArtifactRetrieval = z.infer<typeof ArtifactRetrieval>;

/** `artifact.json` next to the content. */
export const ArtifactMeta = z.object({
  id: Id,
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string(),
  kind: ArtifactKind,
  projectId: Id.optional(),
  location: z.enum(['repo', 'app-data']),
  /** Current version; 0 while a linked artifact waits for its first retrieval (no files yet). */
  version: z.number().int().nonnegative(),
  /**
   * Entry file relative to the artifact folder: the page a design previews from, the doc's Markdown,
   * the board's JSON. Defaults: index.html or App.jsx, doc.md, board.excalidraw. Any `ArtifactPath`
   * of the current version (a multi-file design can open on `project/Main.html`).
   */
  entry: z.string(),
  /** Number of files in the current version (1 for a single-file artifact, 0 before the first retrieval). */
  fileCount: z.number().int().nonnegative().optional(),
  /** The link the artifact came from (a claude.ai link): "Open in claude.ai" and Update use it. */
  importedFrom: z.string().url().optional(),
  /** State of the agent retrieval from `importedFrom`, when there has been one. */
  retrieval: ArtifactRetrieval.optional(),
  /**
   * Derived when read, never stored: a link-only import made by an older oIDE, whose only version
   * holds the "cannot fetch" placeholder instead of the artifact. The UI asks for the real content.
   */
  brokenImport: z.boolean().optional(),
  /**
   * Extension artifact type (`contributes.artifactTypes`) as `<extension name>:<type id>`. The kind
   * still decides the storage format; the extension's viewer iframe shows and edits the content.
   */
  type: z.string().max(300).optional(),
  /**
   * Design rules of a design (artifacts.md › Design rules): a doc artifact or a project file its agent
   * reads first and follows, or `none` to turn the project's default off. Unset: the project's default.
   */
  designRules: lenientOptional(DesignRules),
  /**
   * A research record (ADR 0056, wiki research.md): a doc its research agent writes (`doc.md` the report,
   * `sources.md` the numbered sources). Lenient: an invalid value is dropped and the artifact still loads.
   */
  research: lenientOptional(ResearchInfo),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ArtifactMeta = z.infer<typeof ArtifactMeta>;

/**
 * A repo artifact's folder in its project's git checkout (`<repo>/.oide/artifacts/<slug>`), for the
 * Commit action of an artifact agent: `changes` counts the uncommitted files under that folder.
 * `committable` is false for an app-data artifact, a project that is gone or not a git repository
 * (`reason` says why, in words the user can act on).
 */
export const ArtifactRepoState = z.object({
  committable: z.boolean(),
  /** Uncommitted files (added, changed, deleted or untracked) under the artifact's folder. */
  changes: z.number().int().nonnegative(),
  /** The folder relative to the repository root, forward slashes (`.oide/artifacts/site`). */
  folder: z.string().optional(),
  /** The branch checked out in the project folder (undefined on a detached HEAD). */
  branch: z.string().optional(),
  reason: z.string().optional(),
});
export type ArtifactRepoState = z.infer<typeof ArtifactRepoState>;

export const ArtifactVersion = z.object({
  version: z.number().int().positive(),
  ts: z.number(),
  author: z.string(),
  note: z.string().optional(),
});
export type ArtifactVersion = z.infer<typeof ArtifactVersion>;

/** Point and comment (screen-artifacts.md): how many pins one artifact keeps, and each field's length. */
export const ARTIFACT_PIN_LIMITS = {
  pins: 100,
  comment: 2000,
  text: 300,
  selector: 1000,
  page: ARTIFACT_LIMITS.pathLength,
  short: 120,
} as const;

/**
 * One comment the user pinned on an artifact's preview (Point and comment). Kept in oIDE's database
 * (`ui_state` key `artifact-pins:<artifact id>`), never in the artifact folder. `sent`: when it went to
 * an artifact agent and on which version; `resolved`: the user checked the agent's next version.
 */
export const ArtifactPin = z.object({
  id: z.string().min(1).max(64),
  /** The marker's number in the preview (stable while the pin lives). */
  n: z.number().int().positive().max(100_000),
  /** Design: the page inside the artifact (`index.html`). */
  page: z.string().max(ARTIFACT_PIN_LIMITS.page).optional(),
  /** Design: the element's CSS selector (from the frame's picker; untrusted text). */
  selector: z.string().max(ARTIFACT_PIN_LIMITS.selector).optional(),
  /** Design: the element's tag name. */
  tag: z.string().max(64).optional(),
  /** Doc: the nearest heading above the block (or the block itself, when it is a heading). */
  heading: z.string().max(ARTIFACT_PIN_LIMITS.short).optional(),
  /** Doc: the block's kind ("paragraph", "list item", "heading"…) and its index among the blocks. */
  block: z.string().max(64).optional(),
  blockIndex: z.number().int().nonnegative().max(1_000_000).optional(),
  /** Design: the preview's CSS width when the pin was made at a fixed size (Desktop, Tablet, Mobile); absent at Fit. */
  width: z.number().int().positive().max(100_000).optional(),
  /** The start of the element's text, whitespace collapsed. */
  text: z.string().max(ARTIFACT_PIN_LIMITS.text),
  comment: z.string().max(ARTIFACT_PIN_LIMITS.comment),
  /** Sent with the next "Send N to agent" (pins not sent yet). */
  checked: z.boolean(),
  /** Sent to `agentId` while the view showed `version`. Reopen clears it. */
  sent: z.object({ version: z.number().int().nonnegative(), agentId: Id, at: z.number() }).optional(),
  /** The user marked it addressed (Resolve). */
  resolved: z.boolean().optional(),
});
export type ArtifactPin = z.infer<typeof ArtifactPin>;
export const ArtifactPins = z.array(ArtifactPin).max(ARTIFACT_PIN_LIMITS.pins);

export const ArtifactUse = z.object({
  artifactId: Id,
  agentId: Id,
  op: z.enum(['read', 'write', 'create', 'list']),
  ts: z.number(),
});
export type ArtifactUse = z.infer<typeof ArtifactUse>;

/** What `artifacts.get` returns and the MCP `artifacts.read` tool reads. */
export interface ArtifactContent {
  meta: ArtifactMeta;
  content: string;
}

/**
 * The shape oIDE's MCP server needs for the `artifacts.*` tools. Implemented by `ArtifactStore`
 * in `@oide/store`; every call is logged as an `ArtifactUse` (fills "Agents using it").
 */
export interface ArtifactsBackend {
  list(filter: { projectId?: string; kind?: ArtifactKind }, agentId?: string): Promise<ArtifactMeta[]>;
  read(id: string, agentId?: string): Promise<ArtifactContent>;
  write(id: string, content: string, agentId: string): Promise<ArtifactMeta>;
  create(input: { title: string; kind: ArtifactKind; content?: string; projectId?: string }, agentId: string): Promise<ArtifactMeta>;
  /** Files of the current version (multi-file artifacts). */
  files?(id: string, agentId?: string): Promise<ArtifactFile[]>;
  /** One file of the current version. */
  readFile?(id: string, path: string, agentId?: string): Promise<ArtifactFileContent>;
  /**
   * Writes and deletes files as one new version. `fromFile` entries are resolved by main against the
   * calling agent's own folder before they reach the store, so the store only sees bytes.
   */
  writeFiles?(
    id: string,
    change: { files: Array<{ path: string } & ArtifactFileContent>; deletes?: string[]; entry?: string; note?: string },
    agentId: string,
  ): Promise<ArtifactMeta>;
}

/** Bytes an agent hands to `artifacts_write` / `artifact_retrieval_add_files`, one of three ways. */
export const AgentArtifactFileInput = z
  .object({
    path: ArtifactPath,
    /** UTF-8 text. */
    content: z.string().optional(),
    /** Binary content, base64. */
    base64: z.string().optional(),
    /** A file the agent saved in its own working folder (relative to it, or absolute inside it). */
    fromFile: z.string().min(1).max(4096).optional(),
  })
  .refine((f) => [f.content, f.base64, f.fromFile].filter((x) => x !== undefined).length === 1, 'Give exactly one of content, base64 or fromFile');
export type AgentArtifactFileInput = z.infer<typeof AgentArtifactFileInput>;

/**
 * Future sync source (claude.ai or another service). Not implemented in v1: there is no public
 * API for claude.ai artifacts. Kept so a source can be added without changing how agents use artifacts.
 */
export interface ArtifactSource {
  readonly id: string;
  list(): Promise<Array<{ remoteId: string; title: string; kind: ArtifactKind; url: string; updatedAt?: number }>>;
  fetch(remoteId: string): Promise<{ title: string; kind: ArtifactKind; content: string; url: string }>;
  push(meta: ArtifactMeta, content: string): Promise<{ remoteId: string; url: string }>;
}

/* ---------------------------------------------------------------- import helpers (main + renderer) */

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/**
 * How the content starts, after a BOM, whitespace and leading `<!-- … -->` comments: `document` for
 * a page (`<!doctype html>`, `<html>`, `<head>`, `<body>`, an SVG file), `fragment` for markup that
 * starts with a tag and closes one (`<div>…</div>`, `<svg …/>`), else null. Comments are skipped with
 * indexOf and every pattern has one way to match, so 10 MB of hostile input stays linear.
 */
function htmlStart(content: string): 'document' | 'fragment' | null {
  const text = stripBom(content).trimStart();
  let start = 0;
  while (text.startsWith('<!--', start)) {
    const end = text.indexOf('-->', start + 4);
    if (end < 0) return null;
    start = end + 3;
    while (start < text.length && /\s/.test(text[start]!)) start++;
  }
  const head = text.slice(start, start + 4096);
  if (/^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head)) return 'document';
  if (/^<\?xml\s|^<!doctype\s+svg/i.test(head) && isSvgDocument(head)) return 'document';
  // JSX source starts with `import` / `export`, so it is not a fragment.
  return /^<[a-z][\w-]*[\s/>]/i.test(head) && /<\/[a-z][\w-]*\s*>|\/>/i.test(text) ? 'fragment' : null;
}

/**
 * An SVG file: an optional `<?xml …?>` header, then comments and an optional SVG doctype in any order
 * (Inkscape and Illustrator put a comment after the header), then `<svg`. Only the first 4 KB are
 * looked at, with indexOf, so it stays linear.
 */
function isSvgDocument(head: string): boolean {
  let i = 0;
  const skipSpace = () => {
    while (i < head.length && /\s/.test(head[i]!)) i++;
  };
  const xml = /^<\?xml\s[^>]{0,400}\?>/i.exec(head);
  if (xml) i = xml[0].length;
  for (let n = 0; n < 50; n++) {
    skipSpace();
    if (head.startsWith('<!--', i)) {
      const end = head.indexOf('-->', i + 4);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    const doctype = /^<!doctype\s+svg[^>]{0,600}>/i.exec(head.slice(i, i + 700));
    if (doctype) {
      i += doctype[0].length;
      continue;
    }
    break;
  }
  return /^<svg[\s>]/i.test(head.slice(i, i + 5));
}

/** True for an HTML page or fragment (what a design's `index.html` must hold). */
export function looksLikeHtml(content: string): boolean {
  return htmlStart(content) !== null;
}

/** Entry file of a React (JSX/TSX) design, rendered by the bundled offline preview runtime. */
export const REACT_DESIGN_ENTRY = 'App.jsx';
/** Entry file of an HTML design. */
export const HTML_DESIGN_ENTRY = 'index.html';

/**
 * A design's variations (artifacts.md › Variations): pages under `variants/<name>/index.html` or
 * `variants/<name>.jsx`, beside the untouched entry, sharing its assets. A React variant previews
 * through a page main generates at `variants/<name>.jsx.html` (`reactVariantPreviewPath`).
 */
export const DESIGN_VARIANTS_DIR = 'variants';
/** The URL path main serves a React variant's generated preview page at. */
export const REACT_VARIANT_PAGE = /^variants\/[^/]+\.(?:jsx|tsx)\.html$/i;
export function reactVariantPreviewPath(page: string): string {
  return `${page}.html`;
}

/**
 * True for React component source, the usual shape of a claude.ai design artifact: it imports from
 * `react` and has an `export default` or JSX, or it has an `export default` and JSX. HTML is never
 * React. Only the first 256 KB are scanned, with bounded patterns, so hostile input stays linear.
 */
export function looksLikeReact(content: string): boolean {
  const text = stripBom(content).trimStart().slice(0, 256 * 1024);
  if (!text || htmlStart(text) !== null) return false;
  // Source starts with code (after comments): Markdown that shows a React example in a fenced block
  // (`# Title` … ```jsx … ```) is a doc, not a design.
  if (!/^(?:(?:import|export|const|let|var|function|class|type|interface)\b|['"]use (?:client|strict)['"])/.test(skipLeadingComments(text))) return false;
  if (/^[ \t]{0,3}(?:```|~~~)/m.test(text)) return false;
  // `[^;]` spans lines, so a multi-line `import {\n a,\n b\n} from 'react'` counts; bounded to 400 characters.
  const importsReact = /^[ \t]*import[ \t][^;]{0,400}?from[ \t]*['"]react['"]/m.test(text);
  const exportsDefault = /^[ \t]*export[ \t]+default[ \t]/m.test(text) || /^[ \t]*export[ \t]*\{[^}]{0,200}\bas[ \t]+default\b/m.test(text);
  // JSX: an element right after `return` / `=>`, or a component element (`<Card`) where an expression
  // starts (after a space, `(`, `?`, `:`, `&&`, `=`, `>` …). A generic (`first<T>`, `Map<string, X>`)
  // follows a name, so it doesn't count.
  const hasJsx =
    /(?:return|=>)[ \t\r\n]{0,40}\(?[ \t\r\n]{0,40}<[A-Za-z>]/.test(text) || /(?:^|[\s([{,;:?&|=>])<[A-Z][\w.]{0,60}[\s/>]/m.test(text);
  return (importsReact && (exportsDefault || hasJsx)) || (exportsDefault && hasJsx);
}

/** The text after leading line and block comments and whitespace (indexOf only: linear). */
function skipLeadingComments(text: string): string {
  let i = 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      if (end < 0) return '';
      i = end + 1;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return '';
      i = end + 2;
    } else return text.slice(i, i + 200);
  }
}

/** The design entry file that fits the content: `App.jsx` for React, else `index.html`. */
export function designEntryFor(content: string): typeof REACT_DESIGN_ENTRY | typeof HTML_DESIGN_ENTRY {
  return looksLikeReact(content) ? REACT_DESIGN_ENTRY : HTML_DESIGN_ENTRY;
}

/** True when the content fits a design: an HTML page or fragment, or React component source. */
export function isDesignContent(content: string): boolean {
  return looksLikeHtml(content) || looksLikeReact(content);
}

/**
 * Text of the placeholder older oIDE versions stored for a link-only import ("Imported from <link>.
 * oIDE cannot fetch claude.ai artifacts: open the link, copy …"). Content holding it is not an
 * artifact: it is refused on import, and stored artifacts holding it are `brokenImport`.
 */
export const LEGACY_IMPORT_STUB_MARKER = 'oIDE cannot fetch claude.ai artifacts';
/**
 * The two wordings older versions wrote: "…artifacts; paste or drop the exported content here…"
 * (first link-only imports) and "…artifacts: open the link, copy the artifact's code…" (later).
 */
const LEGACY_IMPORT_STUB_SENTENCE = /oIDE cannot fetch claude\.ai artifacts(?:: open the link|; paste or drop the exported content)/;
/** The placeholder page was small (a link of at most 2 KB and a title); anything bigger is real content. */
export const LEGACY_IMPORT_STUB_MAX_BYTES = 8 * 1024;

export function isImportStubContent(content: string): boolean {
  return content.length <= LEGACY_IMPORT_STUB_MAX_BYTES && content.includes('Imported from ') && LEGACY_IMPORT_STUB_SENTENCE.test(content);
}

/**
 * Older versions stored a link-only whiteboard import as oIDE's own empty board (no notice text):
 * `source: "oide"` with no elements. Only meaningful for an import still at version 1.
 */
export function isEmptyOideBoard(content: string): boolean {
  if (content.length > 4096) return false;
  try {
    const v = JSON.parse(content) as { type?: unknown; source?: unknown; elements?: unknown };
    return v.type === 'excalidraw' && v.source === 'oide' && Array.isArray(v.elements) && v.elements.length === 0;
  } catch {
    return false;
  }
}

/** Shown when an import has a link but no content. */
export const IMPORT_NEEDS_CONTENT =
  "Paste the artifact's code or pick the file you downloaded. oIDE can't download claude.ai artifacts, even public ones, so a link alone isn't imported.";

export type ClaudeLinkInfo =
  | { ok: true; url: string; type: 'artifact' | 'public-artifact' | 'claude-site' | 'design' }
  | { ok: false; reason: string };

const CLAUDE_AI_HOST = /^(?:[a-z0-9-]+\.)*claude\.ai$/i;
const CLAUDE_SITE_HOST = /^(?:[a-z0-9-]+\.)*claude\.site$/i;
/** An artifact id path segment: an optional `<title>-` prefix, then a 22-character id or a UUID. */
const ARTIFACT_ID = /^(?:[\w%.~-]{0,300}-)?(?:[A-Za-z0-9]{22}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Checks a claude.ai link before anything is imported: https only, no user name or password, and a
 * known artifact shape (`/artifact/<id>`, `/code/artifact/<id>`, `/public/artifacts/<id>`,
 * claude.site `/artifacts/<id>`, `/design/…`). A chat link or another page is refused with a reason.
 */
export function classifyClaudeLink(raw: string): ClaudeLinkInfo {
  if (raw.length > 2048) return { ok: false, reason: 'The link is too long.' };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'Not a valid link.' };
  }
  const site = CLAUDE_SITE_HOST.test(u.hostname);
  if (u.protocol !== 'https:' || (!site && !CLAUDE_AI_HOST.test(u.hostname))) return { ok: false, reason: 'Only https links on claude.ai can be imported.' };
  if (u.username || u.password) return { ok: false, reason: 'The link must not contain a user name or password.' };
  const parts = u.pathname.split('/').filter(Boolean);
  const url = u.toString();
  const idAt = (i: number) => parts.length === i + 1 && ARTIFACT_ID.test(parts[i]!);
  if (site) {
    if (parts[0] === 'artifacts' && idAt(1)) return { ok: true, url, type: 'claude-site' };
    return { ok: false, reason: "This isn't a claude.site artifact link." };
  }
  if (parts[0] === 'artifact' && idAt(1)) return { ok: true, url, type: 'artifact' };
  if (parts[0] === 'code' && parts[1] === 'artifact' && idAt(2)) return { ok: true, url, type: 'artifact' };
  if (parts[0] === 'public' && parts[1] === 'artifacts' && idAt(2)) return { ok: true, url, type: 'public-artifact' };
  if (parts[0] === 'design' && parts.length >= 2) return { ok: true, url, type: 'design' };
  if (parts[0] === 'chat') {
    return { ok: false, reason: 'This is a chat link, not an artifact link. Open the artifact in the chat and copy its own link, or download its files and use New artifact › Files.' };
  }
  return { ok: false, reason: "This isn't a claude.ai artifact link." };
}

/** Where a linked artifact comes from: a claude.ai link (ADR 0014) or a Figma frame (ADR 0047). */
export type DesignLinkSource = 'claude' | 'figma';

/** How the UI names a link source ("Open in Figma", "Retrieved from claude.ai"). */
export const DESIGN_LINK_SOURCE_LABELS: Record<DesignLinkSource, string> = { claude: 'claude.ai', figma: 'Figma' };

/**
 * New artifact › Import from a Figma link (ADR 0047): whether the user's Claude Code CLI has a Figma
 * MCP server, from its own `claude mcp list`, checked before any agent starts. `connected`: a Figma
 * server answers; `needs-auth`: one is added but not signed in (`/mcp` in Claude Code); `failed`: one
 * is added but did not answer; `missing`: none; `unknown`: the CLI could not tell (not found, timed out).
 */
export const FigmaConnectorState = z.enum(['connected', 'needs-auth', 'failed', 'missing', 'unknown']);
export type FigmaConnectorState = z.infer<typeof FigmaConnectorState>;
export const FigmaConnectorStatus = z.object({
  state: FigmaConnectorState,
  /** The Figma server's name in the CLI (`claude.ai Figma`, `figma`, `plugin:…:figma`). */
  server: z.string().max(200).optional(),
});
export type FigmaConnectorStatus = z.infer<typeof FigmaConnectorStatus>;

export type FigmaLinkInfo = { ok: true; url: string; type: 'figma'; fileKey: string; nodeId: string } | { ok: false; reason: string };

/** Figma's own host, exactly (`figma.com` redirects there). Look-alikes such as `figma.com.evil.io` never match. */
const FIGMA_HOSTS: ReadonlySet<string> = new Set(['www.figma.com', 'figma.com']);
/** A Figma file key: letters and digits. */
const FIGMA_KEY = /^[A-Za-z0-9]{10,128}$/;
/** A node id as Figma writes it in links: `12-34` (or `12:34`, and `I1:2;3:4` inside instances). */
const FIGMA_NODE_ID = /^[A-Za-z0-9:;-]{1,200}$/;
export const FIGMA_NEEDS_FRAME = 'Copy a link to a frame: right-click it › Copy link.';

/** True when the link's host is Figma's (any path): the link is then checked as a Figma link. */
export function isFigmaHost(raw: string): boolean {
  try {
    return FIGMA_HOSTS.has(new URL(raw.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Checks a Figma link before anything is imported: https on figma.com only, no user name or password,
 * a design or file link (`/design/<key>/…`, `/file/<key>/…`), and a `node-id` naming the frame. A link
 * to a whole file is refused with how to copy a frame's link. oIDE never opens the link itself: an
 * agent reads the frame with the Figma tools of the user's own CLI (ADR 0047).
 */
export function classifyFigmaLink(raw: string): FigmaLinkInfo {
  if (raw.length > 2048) return { ok: false, reason: 'The link is too long.' };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'Not a valid link.' };
  }
  if (u.protocol !== 'https:' || !FIGMA_HOSTS.has(u.hostname.toLowerCase()) || u.port) return { ok: false, reason: 'Only https links on figma.com can be imported.' };
  if (u.username || u.password) return { ok: false, reason: 'The link must not contain a user name or password.' };
  const parts = u.pathname.split('/').filter(Boolean);
  if ((parts[0] !== 'design' && parts[0] !== 'file') || !parts[1] || !FIGMA_KEY.test(parts[1])) {
    return { ok: false, reason: "This isn't a link to a Figma design. Open the design in Figma and copy a frame's link." };
  }
  const nodeId = u.searchParams.get('node-id');
  if (!nodeId) return { ok: false, reason: FIGMA_NEEDS_FRAME };
  if (!FIGMA_NODE_ID.test(nodeId)) return { ok: false, reason: "The link's node-id isn't a Figma frame id. Copy the frame's link again." };
  // Stored as www.figma.com (where figma.com redirects): Open in Figma allows that host only.
  u.hostname = 'www.figma.com';
  return { ok: true, url: u.toString(), type: 'figma', fileKey: parts[1], nodeId };
}

export type DesignLinkInfo =
  | ({ source: 'claude' } & Extract<ClaudeLinkInfo, { ok: true }>)
  | ({ source: 'figma' } & Extract<FigmaLinkInfo, { ok: true }>)
  | { ok: false; reason: string };

/**
 * Checks a link an agent can retrieve into an artifact: a claude.ai link (`classifyClaudeLink`) or a
 * Figma frame link (`classifyFigmaLink`). Anything else is refused with a reason the user can act on.
 */
export function classifyDesignLink(raw: string): DesignLinkInfo {
  if (isFigmaHost(raw)) {
    const f = classifyFigmaLink(raw);
    return f.ok ? { source: 'figma', ...f } : f;
  }
  const c = classifyClaudeLink(raw);
  if (c.ok) return { source: 'claude', ...c };
  if (c.reason === 'Only https links on claude.ai can be imported.') return { ok: false, reason: 'Only https links on claude.ai or figma.com can be imported.' };
  return c;
}

/** The source of a stored link (host only), or undefined for another host. */
export function designLinkSource(url: string | undefined): DesignLinkSource | undefined {
  if (!url) return undefined;
  if (isFigmaHost(url)) return 'figma';
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (CLAUDE_AI_HOST.test(u.hostname) || CLAUDE_SITE_HOST.test(u.hostname)) ? 'claude' : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Kind of pasted content: an HTML page or fragment → design, Excalidraw JSON → whiteboard, anything
 * else → doc. Markdown that opens with HTML (a README's centred `<div>` banner) stays a doc.
 */
export function inferKindFromContent(content: string): ArtifactKind {
  const text = stripBom(content).trim();
  const html = htmlStart(text);
  if (html === 'document') return 'design';
  if (html === 'fragment' && !/^#{1,6}[ \t]/m.test(text.slice(0, 256 * 1024))) return 'design';
  if (looksLikeReact(text)) return 'design';
  if (text.startsWith('{')) {
    try {
      if ((JSON.parse(text) as { type?: unknown }).type === 'excalidraw') return 'whiteboard';
    } catch {
      // not JSON: a doc
    }
  }
  return 'doc';
}

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

/** The first `# heading` of Markdown outside fenced code, or a front-matter `title:`. */
function markdownTitle(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  let i = 0;
  const close = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (close > 0) {
    for (const line of lines.slice(1, close)) {
      const m = /^title:[ \t]*(\S.*)$/.exec(line);
      if (!m) continue;
      const v = m[1]!.trim();
      let title = v;
      if (/^".*"$/.test(v)) {
        // oIDE writes front matter with JSON.stringify; fall back to the raw text when it isn't JSON.
        try {
          title = String(JSON.parse(v));
        } catch {
          title = v.slice(1, -1);
        }
      } else if (/^'.*'$/.test(v)) title = v.slice(1, -1).replace(/''/g, "'");
      if (title.trim()) return title;
      break; // an empty title: use the first heading instead
    }
    i = close + 1;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const f = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      // A closing fence uses the same character, is at least as long and carries no info string.
      if (!fence) fence = f[1]!;
      else if (f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.slice(line.indexOf(f[1]!) + f[1]!.length).trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^#[ \t]+(\S.*)$/.exec(line);
    if (h) return h[1]!.slice(0, 400).replace(/[ \t]#+[ \t]*$/, '');
  }
  return undefined;
}

/**
 * A title from the content: an HTML `<title>` or `<h1>`, or a Markdown front-matter `title:` or first
 * `# heading`. Only the first 256 KB are searched, with patterns that have one way to match.
 */
export function titleFromContent(kind: ArtifactKind, content: string): string | undefined {
  const text = stripBom(content).slice(0, 256 * 1024);
  let t: string | undefined;
  if (kind === 'design') {
    const m = /<title(?:\s[^<>]*)?>([^<]{1,400})<\/title>/i.exec(text) ?? /<h1(?:\s[^<>]*)?>([^<]{1,400})<\/h1>/i.exec(text);
    t = m?.[1]?.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_x, e: string) => HTML_ENTITIES[e] ?? '');
  } else if (kind === 'doc') {
    t = markdownTitle(text);
  }
  t = t?.replace(/\s+/g, ' ').trim().slice(0, 200).trim();
  return t || undefined;
}

// ------------------------------------------------------------------ preview feedback (point and comment)

/**
 * Messages the design preview's picker script (`oide-artifact://<id>/__oide/picker.js`, injected into
 * every HTML page main serves) posts to the Artifacts screen. The page is the user's or an agent's
 * code in a sandboxed, opaque-origin frame, so anything it posts is untrusted: the renderer accepts
 * only messages from that frame's window that parse here, and uses them only to fill a feedback note
 * the user writes and chooses to send.
 */
/** Whether a preview page carries the source map (ADR 0046), as its picker reports it. */
export const PreviewSourceMap = z.enum(['on', 'off', 'too-large']);
export type PreviewSourceMap = z.infer<typeof PreviewSourceMap>;
const PickRect = z.object({ x: z.number().finite(), y: z.number().finite(), w: z.number().finite().nonnegative(), h: z.number().finite().nonnegative() });
export const PreviewPicked = z.object({
  type: z.literal('oide-picked'),
  /** A CSS selector for the element (id, or tag/class path with :nth-of-type), at most 500 characters. */
  selector: z.string().max(500),
  tag: z.string().max(40),
  /** The start of the element's visible text, whitespace collapsed. */
  text: z.string().max(300).default(''),
  /** The page's path inside the artifact (`index.html`, `pages/about.html`). */
  page: z.string().max(500).default(''),
  /** The element's box in the frame's viewport, and the viewport's size, in CSS pixels. */
  rect: PickRect,
  viewport: z.object({ w: z.number().finite().positive(), h: z.number().finite().positive() }),
  /**
   * Where the element comes from (ADR 0046): `<path>:<offset>` in an HTML page, `<file>:<line>:<column>`
   * in a React design. Absent when the page carries no source map. Untrusted: main checks it against
   * the file (`locateSource`) before any edit.
   */
  src: z.string().max(600).optional(),
  /** How many elements in the page share `src` (a React element made in a loop: editing it edits all). */
  instances: z.number().int().positive().max(1_000_000).optional(),
});
export type PreviewPicked = z.infer<typeof PreviewPicked>;

/** The design checks the picker runs on `{ type: 'oide-check' }` (Preview › Check). */
export const DESIGN_CHECK_RULES = ['contrast', 'alt', 'name', 'tap-size', 'overflow'] as const;
export const DesignCheckRule = z.enum(DESIGN_CHECK_RULES);
export type DesignCheckRule = z.infer<typeof DesignCheckRule>;
/** At most this many findings in one check result. */
export const MAX_DESIGN_CHECK_FINDINGS = 100;
const CheckPx = z.number().finite().min(0).max(1_000_000);
/**
 * One problem the checks found: the rule, where (selector and tag, as for a pick), the start of the
 * element's text, and the numbers the renderer words the finding from (contrast ratio and what it
 * needs; box size; how far past the page's width). The frame sends no prose of its own.
 */
export const DesignCheckFinding = z.object({
  rule: DesignCheckRule,
  selector: z.string().max(500),
  tag: z.string().max(40),
  text: z.string().max(300).default(''),
  ratio: z.number().finite().min(1).max(21).optional(),
  need: z.union([z.literal(3), z.literal(4.5)]).optional(),
  w: CheckPx.optional(),
  h: CheckPx.optional(),
  viewport: CheckPx.optional(),
  by: CheckPx.optional(),
});
export type DesignCheckFinding = z.infer<typeof DesignCheckFinding>;
export const PreviewCheckResult = z.object({
  type: z.literal('oide-check-result'),
  /** Echoes the `id` of the `oide-check` request it answers. */
  id: z.number().int().nonnegative(),
  page: z.string().max(500).default(''),
  findings: z.array(DesignCheckFinding).max(MAX_DESIGN_CHECK_FINDINGS),
  /** More problems than the cap: only the first 100 are listed. */
  truncated: z.boolean().default(false),
  /** The width the checks ran at (the frame's current width), and its height, in CSS pixels. */
  viewport: z.object({ w: z.number().finite().positive(), h: z.number().finite().positive() }),
});
export type PreviewCheckResult = z.infer<typeof PreviewCheckResult>;

/** Direct edits of a design (Design panel): how many at once and how long a value may be. */
export const DESIGN_EDIT_LIMITS = {
  /** Edits in one call. */
  edits: 200,
  /** A CSS or attribute value, in characters. */
  value: 300,
  /** An element's new text, in characters. */
  text: 5000,
  /** Sibling elements one `wrap` (Group) takes. */
  wrap: 50,
} as const;

/** A computed CSS value as the frame reports it: a bounded string, shown as text and never applied. */
const CssValue = z.string().max(300).optional();
const Px = z.number().finite();
const BoxSides = z.object({ top: Px, right: Px, bottom: Px, left: Px });
/**
 * The subset of an element's computed style the Select tool reports (Design panel). Every value is
 * the browser's computed string (`16px`, `rgb(122, 162, 247)`, `flex`), at most 300 characters.
 */
export const PreviewSelectStyle = z.object({
  display: CssValue,
  position: CssValue,
  width: CssValue,
  height: CssValue,
  flexDirection: CssValue,
  flexWrap: CssValue,
  justifyContent: CssValue,
  alignItems: CssValue,
  gridTemplateColumns: CssValue,
  gridTemplateRows: CssValue,
  rowGap: CssValue,
  columnGap: CssValue,
  fontFamily: CssValue,
  fontSize: CssValue,
  fontWeight: CssValue,
  lineHeight: CssValue,
  letterSpacing: CssValue,
  textAlign: CssValue,
  color: CssValue,
  backgroundColor: CssValue,
  /** Only a gradient (`linear-gradient(…)`): image URLs are never reported. */
  backgroundImage: CssValue,
  borderStyle: CssValue,
  borderColor: CssValue,
  borderRadius: CssValue,
  boxShadow: CssValue,
  opacity: CssValue,
});
export type PreviewSelectStyle = z.infer<typeof PreviewSelectStyle>;
/** The Layers panel's tree of a page (`oide-tree`): at most this many elements, this deep. */
export const PREVIEW_TREE_LIMITS = { nodes: 2000, depth: 30 } as const;
/** What a Layers row's icon shows: a container (frame or section), text, an image, a button, a field or an SVG. */
export const PreviewTreeKind = z.enum(['frame', 'text', 'image', 'button', 'input', 'svg']);
export type PreviewTreeKind = z.infer<typeof PreviewTreeKind>;
/**
 * One element of the page, in document order (`depth` 0 is a child of `body`). `name` is its
 * `data-name`, else its id, else its first class, else the start of its text (untrusted text, shown
 * as text only). `hidden`: hidden in the preview by the Layers panel's eye (never saved).
 */
export const PreviewTreeNode = z.object({
  tag: z.string().max(40),
  name: z.string().max(80).default(''),
  kind: PreviewTreeKind,
  depth: z.number().int().nonnegative().max(PREVIEW_TREE_LIMITS.depth),
  src: z.string().max(600).optional(),
  hidden: z.boolean().optional(),
});
export type PreviewTreeNode = z.infer<typeof PreviewTreeNode>;
/** The page's element tree, posted while the Layers panel watches it (`oide-tree-watch`) and again after each change of the page. */
export const PreviewTree = z.object({
  type: z.literal('oide-tree'),
  page: z.string().max(500).default(''),
  nodes: z.array(PreviewTreeNode).max(PREVIEW_TREE_LIMITS.nodes),
  /** The `body`'s own `data-oide-src`, when its tag is written in the file (moves to the end of the page go into it). */
  root: z.string().max(600).optional(),
  /** Elements were left out (more than 2000, or deeper than 30). */
  truncated: z.boolean().default(false),
});
export type PreviewTree = z.infer<typeof PreviewTree>;
/** The Layers actions the frame's keys ask for while an element is selected (Ctrl/Cmd+D, Del, Ctrl/Cmd+G, …). */
export const LayersAction = z.enum(['duplicate', 'delete', 'group', 'ungroup', 'move_up', 'move_down']);
export type LayersAction = z.infer<typeof LayersAction>;
/** One step of the selection's ancestor path (outermost first), for the Design panel's breadcrumb. */
export const PreviewSelectCrumb = z.object({ tag: z.string().max(40), label: z.string().max(80).default('') });
export type PreviewSelectCrumb = z.infer<typeof PreviewSelectCrumb>;
/** Select tool: the frame selected an element (a click, or a step through the tree). */
export const PreviewSelected = z.object({
  type: z.literal('oide-selected'),
  selector: z.string().max(500),
  tag: z.string().max(40),
  text: z.string().max(300).default(''),
  page: z.string().max(500).default(''),
  rect: PickRect,
  viewport: z.object({ w: z.number().finite().positive(), h: z.number().finite().positive() }),
  /** The box model, in CSS pixels. */
  box: z.object({ margin: BoxSides, padding: BoxSides, border: BoxSides }),
  style: PreviewSelectStyle,
  /** Ancestors from the outermost (`body`) to the parent; at most 12. */
  path: z.array(PreviewSelectCrumb).max(12).default([]),
  /** Where Shift+Enter, Enter, Shift+Tab and Tab can go from here. */
  nav: z.object({ parent: z.boolean(), child: z.boolean(), prev: z.boolean(), next: z.boolean() }),
  /** Where the element comes from (ADR 0046), as on `oide-picked`; absent when the page carries no source map. */
  src: z.string().max(600).optional(),
  /** How many elements in the page share `src` (a React element made in a loop: editing it edits all). */
  instances: z.number().int().positive().max(1_000_000).optional(),
  /** The parent's layout (Size › Fill writes `flex: 1` in a flex parent's direction, else `100%`). */
  parent: z.object({ display: CssValue, flexDirection: CssValue }).optional(),
  /** The element's own inline `width`, `height` and `flex` (Size: Fixed, Hug or Fill), as the page wrote or the panel set them. */
  inline: z.object({ width: CssValue, height: CssValue, flex: CssValue }).optional(),
  /** Whether its content is text only (no child elements): double-click edits that text in place. */
  textOnly: z.boolean().optional(),
  /** Its index in the last `oide-tree` the frame posted (the Layers panel's row), when it is in that tree. */
  node: z.number().int().nonnegative().max(PREVIEW_TREE_LIMITS.nodes).optional(),
  /** An `img`'s alt text (Design panel › Image). */
  alt: z.string().max(300).optional(),
  /** Its `data-oide-block` name: it is a reusable block (Assets). */
  block: z.string().max(100).optional(),
  /** Whether it can hold elements (an Insert tool puts the new one inside it, last, rather than after it). */
  container: z.boolean().optional(),
});
export type PreviewSelected = z.infer<typeof PreviewSelected>;
/**
 * Select tool, Alt held over another element: the distances in CSS pixels from the selection to it
 * (gaps when apart, insets when one holds the other); a side is missing when it has no distance.
 */
export const PreviewMeasure = z.object({
  type: z.literal('oide-measure'),
  tag: z.string().max(40),
  distances: z.object({ top: Px.nonnegative().optional(), right: Px.nonnegative().optional(), bottom: Px.nonnegative().optional(), left: Px.nonnegative().optional() }),
});
export type PreviewMeasure = z.infer<typeof PreviewMeasure>;
/** The tools of a design's Preview toolbar. */
export const PreviewTool = z.enum(['select', 'comment']);
export type PreviewTool = z.infer<typeof PreviewTool>;
/**
 * The page scrolled: the document's scroll offset in CSS pixels (at most every 150 ms; once per
 * animation frame after `{ type: 'oide-scroll-sync', on: true }`). A reload of the preview puts it
 * back (`{ type: 'oide-scroll-to', x, y }`), and Compare › Visual scrolls the other version's frame to it.
 */
export const PreviewScroll = z.object({
  type: z.literal('oide-scroll'),
  x: z.number().finite().min(0).max(10_000_000),
  y: z.number().finite().min(0).max(10_000_000),
});
export type PreviewScroll = z.infer<typeof PreviewScroll>;
/**
 * Select tool, on the canvas (the frame's own handles): what a gesture on the selected element changed.
 * `resize` (the 8 handles: `width` / `height` in px, and `top` / `left` for a positioned element pulled
 * by its left or top side, `right` / `bottom` when those hold it), `padding` (a padding handle: one `padding-<side>`, or `padding` with Alt),
 * `gap` (a gap handle of a flex or grid container: `gap`, `column-gap` or `row-gap`), `move` (a
 * positioned element dragged: `left` / `top`, or `right` / `bottom` when those hold it), `nudge` (an
 * arrow key: `margin-*` in flow, the sides that hold it when positioned). The frame already shows it; the screen makes it a pending edit (or puts it
 * back when nothing can be edited now). Untrusted: only allow-listed properties and safe values parse.
 */
export const CanvasEditAction = z.enum(['resize', 'padding', 'gap', 'move', 'nudge']);
export type CanvasEditAction = z.infer<typeof CanvasEditAction>;
export const PreviewCanvasEdit = z.object({
  type: z.literal('oide-canvas-edit'),
  action: CanvasEditAction,
  selector: z.string().max(500),
  page: z.string().max(500).default(''),
  src: z.string().max(600).optional(),
  styles: z
    .array(z.object({ prop: z.lazy(() => DesignEditCssProp), value: z.lazy(() => DesignEditCssValue) }))
    .min(1)
    .max(8),
  /** A `nudge` of a multiple selection: the other elements it moved, each with its own styles (one step). */
  also: z
    .array(
      z.object({
        selector: z.string().max(500),
        src: z.string().max(600).optional(),
        styles: z
          .array(z.object({ prop: z.lazy(() => DesignEditCssProp), value: z.lazy(() => DesignEditCssValue) }))
          .min(1)
          .max(8),
      }),
    )
    .max(49)
    .optional(),
});
export type PreviewCanvasEdit = z.infer<typeof PreviewCanvasEdit>;
/**
 * Select tool, on the canvas: the selected element dragged to another place among its siblings in a
 * flex or grid parent. `beforeSrc` names the sibling it now goes before, `intoSrc` the parent when it
 * goes last (as `move` edits do); `before` words the sibling for a request when there is no source.
 */
export const PreviewCanvasReorder = z.object({
  type: z.literal('oide-canvas-reorder'),
  selector: z.string().max(500),
  page: z.string().max(500).default(''),
  src: z.string().max(600).optional(),
  beforeSrc: z.string().max(600).optional(),
  intoSrc: z.string().max(600).optional(),
  /** The sibling it goes before (`null`: last), for a request's words. */
  before: z.object({ tag: z.string().max(40), label: z.string().max(80).default('') }).nullable(),
});
export type PreviewCanvasReorder = z.infer<typeof PreviewCanvasReorder>;
/**
 * Select tool, on the canvas: a gesture the frame did not make, and why. `auto-margin`: an arrow key
 * on an element whose margin on that side is `auto` (centred, or pushed to one end), which a px
 * margin would pin at this width.
 */
export const PreviewCanvasRefused = z.object({ type: z.literal('oide-canvas-refused'), reason: z.enum(['auto-margin']) });
export type PreviewCanvasRefused = z.infer<typeof PreviewCanvasRefused>;
/** One element of a multiple selection (Shift+click): where it is, and its `left` / `top` as CSS px. */
export const PreviewMultiItem = z.object({
  selector: z.string().max(500),
  tag: z.string().max(40),
  src: z.string().max(600).optional(),
  node: z.number().int().nonnegative().max(PREVIEW_TREE_LIMITS.nodes).optional(),
  rect: PickRect,
  /** Its computed `position` (`static`, `relative`, `absolute`, `fixed`, `sticky`). */
  position: z.string().max(20),
  /** The `left` / `top` / `right` / `bottom` the frame would write to move it (its offsets in its containing block). */
  left: z.number().finite(),
  top: z.number().finite(),
  right: z.number().finite().optional(),
  bottom: z.number().finite().optional(),
  /** The sides that hold a positioned element (absent: left, top): a move writes those. */
  anchorX: z.enum(['left', 'right', 'both']).optional(),
  anchorY: z.enum(['top', 'bottom', 'both']).optional(),
});
export type PreviewMultiItem = z.infer<typeof PreviewMultiItem>;
/**
 * Select tool: the elements selected together (Shift+click in the frame or in Layers), the last one
 * first-hand in `oide-selected`. Posted on each change; fewer than two items ends the multiple
 * selection. `parent` is their shared parent's layout, absent when they have different parents.
 */
export const PreviewMultiSelected = z.object({
  type: z.literal('oide-multi-selected'),
  page: z.string().max(500).default(''),
  items: z.array(PreviewMultiItem).max(50),
  parent: z
    .object({
      selector: z.string().max(500),
      tag: z.string().max(40),
      src: z.string().max(600).optional(),
      display: z.string().max(300).default(''),
      flexDirection: z.string().max(300).default(''),
      flexWrap: z.string().max(300).default(''),
    })
    .optional(),
});
export type PreviewMultiSelected = z.infer<typeof PreviewMultiSelected>;
/**
 * Where a new element would go at a point of the page: an Assets drag over the preview
 * (`oide-drop-probe`) or a placing click (`oide-place-mode`, then `final: true`). `zone`: last inside
 * the element, before or after it, or `end` (the end of the page: nothing usable under the point).
 * `src` is the element's source reference when the page carries the map; `selector`, `tag` and
 * `label` name it for a request and the status line.
 */
export const PreviewDropPlace = z.object({
  type: z.literal('oide-drop-place'),
  zone: z.enum(['into', 'before', 'after', 'end']),
  selector: z.string().max(500).default('body'),
  tag: z.string().max(40).default('body'),
  label: z.string().max(80).default(''),
  src: z.string().max(600).optional(),
  /** How many elements share that source (a React element made in a loop). */
  instances: z.number().int().positive().max(100_000).optional(),
  page: z.string().max(500).default(''),
  /** A placing click (the insert happens now), not a hover. */
  final: z.boolean().default(false),
});
export type PreviewDropPlace = z.infer<typeof PreviewDropPlace>;
/**
 * A Canvas frame (after `{ type: 'oide-canvas-frame', on: true }`): Ctrl/Cmd+wheel (and a trackpad
 * pinch) inside the page, passed on so the Canvas zooms instead of the page. `x` / `y` are the pointer
 * in the frame's page coordinates; `deltaMode` as the WheelEvent's.
 */
export const PreviewWheel = z.object({
  type: z.literal('oide-wheel'),
  x: z.number().finite().min(-100_000).max(100_000),
  y: z.number().finite().min(-100_000).max(100_000),
  deltaX: z.number().finite().min(-10_000).max(10_000),
  deltaY: z.number().finite().min(-10_000).max(10_000),
  deltaMode: z.number().int().min(0).max(2),
});
export type PreviewWheel = z.infer<typeof PreviewWheel>;
/**
 * A Canvas frame: the page's full height in CSS px (its body's), for Full height, and the viewport
 * height it was measured at (`vh`). The Canvas keeps only a measurement made at the frame's device
 * height, so content sized by the viewport (100vh) cannot grow with the frame and feed back.
 */
export const PreviewPageHeight = z.object({
  type: z.literal('oide-page-height'),
  h: z.number().finite().min(0).max(1_000_000),
  vh: z.number().finite().min(0).max(1_000_000),
});
export type PreviewPageHeight = z.infer<typeof PreviewPageHeight>;
/**
 * A Canvas frame: one of the Canvas's zoom keys pressed inside the page (Ctrl/Cmd+= / -, Shift+1 fit,
 * Shift+0 100%, Shift+2 zoom to this frame), passed on so it works wherever the focus is.
 */
export const PreviewCanvasKey = z.object({ type: z.literal('oide-canvas-key'), key: z.enum(['zoom_in', 'zoom_out', 'fit', 'actual', 'frame']) });
export type PreviewCanvasKey = z.infer<typeof PreviewCanvasKey>;
export const PreviewPickerMessage = z.discriminatedUnion('type', [
  PreviewPicked,
  /** The answer to `{ type: 'oide-check', id }`: the design checks' findings at the current width. */
  PreviewCheckResult,
  /** Esc pressed inside the frame while picking, or while selecting with nothing selected: the tool goes off. */
  z.object({ type: z.literal('oide-pick-cancel') }),
  /** A comment marker's number clicked in the frame: open that comment in the Feedback tray. */
  z.object({ type: z.literal('oide-pin-clicked'), n: z.number().int().min(1).max(1_000_000), page: z.string().max(500).default('') }),
  /**
   * The pins drawn once the page settled: `missing` are the numbers whose selector found no element
   * on this page (the tray flags them "element not found on this version").
   */
  z.object({
    type: z.literal('oide-pins-placed'),
    page: z.string().max(500).default(''),
    missing: z.array(z.number().int().min(1).max(1_000_000)).max(100),
  }),
  /**
   * Select: the selection (one element or several) was cleared and the tool stays on: Esc with a
   * selection, a click on the empty page, or the parent's `{ type: 'oide-select-clear' }`.
   */
  z.object({ type: z.literal('oide-deselected') }),
  /** The picker loaded (sent on each page load, so the screen re-sends the pick mode and the pins). */
  z.object({
    type: z.literal('oide-picker-ready'),
    page: z.string().max(500).default(''),
    /** Whether the page carries the source map (ADR 0046); `too-large` pages are served without it, so direct editing is off. */
    map: PreviewSourceMap.optional(),
  }),
  PreviewSelected,
  PreviewMeasure,
  /** Alt released, or the pointer left the element measured to. */
  z.object({ type: z.literal('oide-measure-end') }),
  /** V or C pressed inside the frame while a tool is on: switch to that tool. */
  z.object({ type: z.literal('oide-tool'), tool: PreviewTool }),
  PreviewScroll,
  /**
   * Select: the selected element's text was edited in place (double-click; Enter or a click away
   * commits, Esc cancels and sends nothing). Untrusted: it becomes a pending edit the user saves.
   */
  z.object({
    type: z.literal('oide-text-edited'),
    selector: z.string().max(500),
    page: z.string().max(500).default(''),
    src: z.string().max(600).optional(),
    text: z.string().max(DESIGN_EDIT_LIMITS.text),
  }),
  /** Select: Ctrl/Cmd+Z (`redo: false`) or Shift+Ctrl/Cmd+Z (`redo: true`) pressed inside the frame. */
  z.object({ type: z.literal('oide-history'), redo: z.boolean() }),
  /** Select: Ctrl/Cmd+S pressed inside the frame (save the pending Design panel edits). */
  z.object({ type: z.literal('oide-save') }),
  PreviewTree,
  /** Select: a Layers shortcut pressed inside the frame with an element selected (it acts on the selection). */
  z.object({ type: z.literal('oide-layers-key'), action: LayersAction }),
  /** Select: Alt+1 pressed inside the frame (show or hide the Layers panel). */
  z.object({ type: z.literal('oide-layers-toggle') }),
  /** Select: F (Frame) or T (Text) pressed inside the frame (the Insert tools). */
  z.object({ type: z.literal('oide-insert-key'), what: z.enum(['frame', 'text']) }),
  PreviewDropPlace,
  /** Placing (`oide-place-mode`): Esc pressed, nothing placed. */
  z.object({ type: z.literal('oide-place-cancel') }),
  PreviewCanvasEdit,
  PreviewCanvasReorder,
  PreviewCanvasRefused,
  PreviewMultiSelected,
  PreviewWheel,
  PreviewPageHeight,
  PreviewCanvasKey,
]);
export type PreviewPickerMessage = z.infer<typeof PreviewPickerMessage>;

// ------------------------------------------------------------------ direct design edits (Design panel)

/**
 * The CSS properties the Design panel may write into an element's `style` attribute
 * (`artifacts.applyDesignEdits`, and the live `oide-apply-style` in the frame). Nothing else.
 */
export const DESIGN_EDIT_CSS_PROPS = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-transform',
  'color',
  'background-color',
  'opacity',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'box-shadow',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'align-self',
  'display',
  'flex-direction',
  'flex-wrap',
  'gap',
  'row-gap',
  'column-gap',
  'align-items',
  'justify-content',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  // A positioned (absolute or fixed) element moved on the canvas, through the sides that hold it.
  'top',
  'left',
  'right',
  'bottom',
] as const;
export const DesignEditCssProp = z.enum(DESIGN_EDIT_CSS_PROPS);
export type DesignEditCssProp = z.infer<typeof DesignEditCssProp>;
/** The attributes an edit may set (`kind: 'attr'`): text people read, never a URL or a handler. */
export const DESIGN_EDIT_ATTRS = ['alt', 'title', 'aria-label', 'placeholder'] as const;
export const DesignEditAttr = z.enum(DESIGN_EDIT_ATTRS);
/**
 * A CSS value an edit may write: at most 300 characters, no `; { } < > \`, no `url(`, `expression(`,
 * `@import` or `!important` (so one declaration stays one declaration, loads nothing and cannot
 * escape the attribute). The empty string removes the declaration.
 */
export function isSafeCssEditValue(v: string): boolean {
  return v.length <= DESIGN_EDIT_LIMITS.value && !/[;{}<>\\]/.test(v) && !/url\s*\(|expression\s*\(|@import|!\s*important/i.test(v);
}
export const DesignEditCssValue = z.string().max(DESIGN_EDIT_LIMITS.value).refine(isSafeCssEditValue, 'Not an allowed CSS value');
/** `<path>:<offset>` (an HTML page) or `<file>:<line>:<column>` (React), as the frame's `data-oide-src` gives it. */
const DesignEditSrc = z.string().min(3).max(600);
/** A utility class a `class` edit adds or removes (tailwind.ts `isTailwindClassToken`). */
export const DesignEditClass = z.string().max(TAILWIND_CLASS_MAX).refine(isTailwindClassToken, 'Not an allowed class');
/**
 * One direct edit of a design (Design panel), anchored by the element's source reference (ADR 0046):
 * merge a declaration into its `style` attribute (in a React design, its Tailwind class when the
 * `className` is a string: tailwind.ts), replace its text, set one of a few attributes, or add or
 * remove one class of a React element's `className` string (the class chips).
 */
/**
 * A new element's id in a draft of edits (`n1`, `n2`, …): a wrapper's reference is `<path>:<id>`, and a
 * duplicate's elements are the copied ones' references with `+<id>` added (`index.html:120+n3`), so
 * later edits in the same call can name them.
 */
export const DesignEditNewId = z.string().regex(/^n\d{1,6}$/);
/**
 * Insert tools (screen-artifacts.md › Insert and Assets): the only HTML an `insert` edit may carry,
 * written by main as it is. Frame is a flex column with padding 16 and gap 8; Image is
 * `designImageHtml` (an `assets/` file and its alt text). A React design gets the JSX forms.
 */
export const DESIGN_INSERT_TEMPLATES = {
  frame: '<div data-name="Frame" style="display: flex; flex-direction: column; padding: 16px; gap: 8px;"></div>',
  text: '<p>Text</p>',
  button: '<button type="button">Button</button>',
  input: '<input type="text" placeholder="Placeholder">',
  divider: '<hr>',
} as const;
export type DesignInsertTemplate = keyof typeof DESIGN_INSERT_TEMPLATES;
/** The same templates in JSX (a React design: inserted into a static parent only). */
export const DESIGN_INSERT_JSX: Record<DesignInsertTemplate, string> = {
  frame: `<div data-name="Frame" style={{ display: 'flex', flexDirection: 'column', padding: 16, gap: 8 }}></div>`,
  text: '<p>Text</p>',
  button: '<button type="button">Button</button>',
  input: '<input type="text" placeholder="Placeholder" />',
  divider: '<hr />',
};
/** What an `insert` may carry, in characters (a template; a block is copied by main from its own source). */
export const DESIGN_INSERT_HTML_MAX = 1000;
/** Images the Insert tool, Replace and Assets take, and how many and how large in one save. */
export const DESIGN_ASSET_LIMITS = {
  /** Bytes of one image. */
  bytes: 5 * 1024 * 1024,
  /** New images in one call. */
  files: 10,
  /** A file name's characters (without `assets/`). */
  name: 100,
} as const;
export const DESIGN_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'] as const;
const IMAGE_NAME = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]{0,${DESIGN_ASSET_LIMITS.name - 1}}\\.(?:${DESIGN_IMAGE_EXTENSIONS.join('|')})$`, 'i');
/** An image of a design's `assets/` folder (`assets/hero.png`): one segment, a plain name, an image extension. */
export function isDesignAssetPath(p: string): boolean {
  if (!p.startsWith('assets/')) return false;
  const name = p.slice('assets/'.length);
  return IMAGE_NAME.test(name) && !/\.\./.test(name) && isSafeArtifactPath(p);
}
export const DesignAssetPath = z.string().max(DESIGN_ASSET_LIMITS.name + 7).refine(isDesignAssetPath, 'Expected assets/<name> with an image extension');
const IMAGE_EXT = new RegExp(`\\.(?:${DESIGN_IMAGE_EXTENSIONS.join('|')})$`, 'i');
/**
 * An image file of a design, at any path from its root (`img/logo.png`, `assets/My Photo.png`): a safe
 * artifact path with an image extension and no `&` (it is written into an attribute as it is). What an
 * Image insert and Replace image name; main also checks the version has the file (or the call adds it).
 */
export function isDesignImagePath(p: string): boolean {
  return IMAGE_EXT.test(p) && !p.includes('&') && isSafeArtifactPath(p);
}
export const DesignImagePath = z.string().max(ARTIFACT_LIMITS.pathLength).refine(isDesignImagePath, 'Expected an image file of the design');
/** A picked file's name as an asset's (`My photo (1).PNG` → `My-photo-1.png`), or null when it is not an image. */
export function designAssetName(fileName: string): string | null {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const m = /^(.*)\.([A-Za-z0-9]+)$/.exec(base);
  if (!m) return null;
  const ext = m[2]!.toLowerCase();
  if (!(DESIGN_IMAGE_EXTENSIONS as readonly string[]).includes(ext)) return null;
  const stem = m[1]!.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-._]+|[-._]+$/g, '').slice(0, DESIGN_ASSET_LIMITS.name - ext.length - 1) || 'image';
  return `${stem}.${ext}`;
}
/** `assets/<name>` not in `taken` (case-folded): `hero.png`, then `hero-2.png`, `hero-3.png`, … */
export function freeAssetPath(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((p) => p.toLowerCase()));
  const m = /^(.*?)(\.[^.]+)$/.exec(name)!;
  for (let n = 1; ; n++) {
    const p = `assets/${n === 1 ? name : `${m[1]}-${n}${m[2]}`}`;
    if (!used.has(p.toLowerCase())) return p;
  }
}
/**
 * A page's reference to a file of the design (both paths from the design's root), relative to the
 * page's folder with each segment URL-encoded: `assets/hero.png` from `pages/about.html` is
 * `../assets/hero.png`.
 */
export function designRelativePath(page: string, target: string): string {
  const from = page.split('/').slice(0, -1);
  const to = target.split('/');
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  // Characters a path segment may hold as they are (`a@2x.png`) stay readable; spaces, `#`, `?` and the rest are escaped.
  const enc = (seg: string) => encodeURIComponent(seg).replace(/%(40|24|2C|3B|3D|2B)/gi, (m) => decodeURIComponent(m));
  return [...from.slice(i).map(() => '..'), ...to.slice(i).map(enc)].join('/');
}
/** The Image template's alt text: one line, no quotes or angle brackets, at most 300 characters. */
const ALT_TEXT = /^[^"<>&\r\n]{0,300}$/;
/** Image's HTML: `<img src="assets/hero.png" alt="…">` (any image of the design, from its root; main writes it relative to the page). */
export function designImageHtml(path: string, alt = ''): string {
  return `<img src="${path}" alt="${alt.replace(/["<>&\r\n]/g, ' ')}">`;
}
/** Which fixed template `html` is (`image` for `designImageHtml`), or null: an `insert` of anything else is refused. */
export function designInsertKind(html: string): DesignInsertTemplate | 'image' | null {
  for (const [k, v] of Object.entries(DESIGN_INSERT_TEMPLATES)) if (html === v) return k as DesignInsertTemplate;
  const img = /^<img src="([^"]+)" alt="([^"]*)">$/.exec(html);
  return img && isDesignImagePath(img[1]!) && ALT_TEXT.test(img[2]!) ? 'image' : null;
}
/** A new image of a save (`artifacts.applyDesignEdits` `assets`): the path the edits name, and its bytes in base64. */
export const DesignAsset = z.object({
  path: DesignAssetPath,
  data: z
    .string()
    .max(Math.ceil(DESIGN_ASSET_LIMITS.bytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Expected base64'),
});
export type DesignAsset = z.infer<typeof DesignAsset>;
/**
 * A reusable block of a design (Assets › Blocks, `artifacts.designBlocks`): an element of an HTML page
 * marked `data-oide-block="<name>"`, its reference, and the start of its source (for the list).
 */
export const DesignBlock = z.object({
  name: z.string().max(100),
  file: ArtifactPath,
  src: z.string().max(600),
  tag: z.string().max(40),
  /** The copy an insert writes (its source without the mark), shown live in the frame; absent past 100 KB. */
  html: z.string().max(100_000).optional(),
});
export type DesignBlock = z.infer<typeof DesignBlock>;
/** The design's blocks and its images (Assets), read from one version. */
export const DesignAssets = z.object({
  blocks: z.array(DesignBlock).max(500),
  images: z.array(z.object({ path: ArtifactPath, size: z.number().int().nonnegative() })).max(ARTIFACT_LIMITS.files),
});
export type DesignAssets = z.infer<typeof DesignAssets>;

/** The name the Layers panel shows (`data-name`): one line, at most 100 characters; '' removes it. */
export const DesignEditName = z.string().max(100).refine((v) => !/[\r\n<>]/.test(v), 'One line, no < or >');
/**
 * One direct edit of a design (Design panel, Layers panel), anchored by the element's source reference
 * (ADR 0046): merge a declaration into its `style` attribute (in a React design, its Tailwind class
 * when the `className` is a string: tailwind.ts), replace its text, set one of a few attributes, or
 * add or remove one class of a React element's `className` string (the class chips); or change the
 * structure (HTML pages): duplicate it (the copy goes right after it), delete it, move
 * it before another element or to the end of one (`move`), wrap sibling elements in a flex-column
 * `div` (`wrap`, Group), take an element's children out of it (`unwrap`, Ungroup), or set its
 * `data-name` (`rename`).
 */
export const DesignEdit = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('style'), src: DesignEditSrc, prop: DesignEditCssProp, value: DesignEditCssValue }),
  z.object({ kind: z.literal('text'), src: DesignEditSrc, prop: z.literal('text'), value: z.string().max(DESIGN_EDIT_LIMITS.text) }),
  z.object({ kind: z.literal('attr'), src: DesignEditSrc, prop: DesignEditAttr, value: z.string().max(DESIGN_EDIT_LIMITS.value) }),
  z.object({ kind: z.literal('class'), src: DesignEditSrc, prop: z.enum(['add', 'remove']), value: DesignEditClass }),
  z.object({ kind: z.literal('duplicate'), src: DesignEditSrc, newId: DesignEditNewId }),
  z.object({ kind: z.literal('delete'), src: DesignEditSrc }),
  z
    .object({ kind: z.literal('move'), src: DesignEditSrc, beforeSrc: DesignEditSrc.optional(), intoSrc: DesignEditSrc.optional() })
    .refine((e) => (e.beforeSrc === undefined) !== (e.intoSrc === undefined), 'Exactly one of beforeSrc and intoSrc'),
  z.object({ kind: z.literal('wrap'), srcs: z.array(DesignEditSrc).min(1).max(DESIGN_EDIT_LIMITS.wrap), newId: DesignEditNewId }),
  z.object({ kind: z.literal('unwrap'), src: DesignEditSrc }),
  z.object({ kind: z.literal('rename'), src: DesignEditSrc, value: DesignEditName }),
  z
    .object({
      kind: z.literal('insert'),
      /** One of the fixed templates (`designInsertKind`); or `block` instead. */
      html: z.string().max(DESIGN_INSERT_HTML_MAX).optional(),
      /** A block's reference (`<path>:<offset>`, an element with `data-oide-block`): main copies its own source. */
      block: DesignEditSrc.optional(),
      /** Last child of this element, after this one, before this one, or at the end of this page's `body` (its root). */
      intoSrc: DesignEditSrc.optional(),
      afterSrc: DesignEditSrc.optional(),
      beforeSrc: DesignEditSrc.optional(),
      page: ArtifactPath.optional(),
      newId: DesignEditNewId,
    })
    .refine((e) => (e.html === undefined) !== (e.block === undefined), 'Exactly one of html and block')
    .refine((e) => [e.intoSrc, e.afterSrc, e.beforeSrc, e.page].filter((x) => x !== undefined).length === 1, 'Exactly one of intoSrc, afterSrc, beforeSrc and page'),
  z.object({ kind: z.literal('image'), src: DesignEditSrc, value: DesignImagePath }),
  z.object({ kind: z.literal('block'), src: DesignEditSrc, value: DesignEditName }),
]);
export type DesignEdit = z.infer<typeof DesignEdit>;
/**
 * Why main left an edit out: the file changed there (or a new element it names was not made), not
 * editable here (a change the file cannot take: the page's `html`, `head` or `body`, an element
 * without an end tag, a move into itself; a structural edit of a React element), text of an element
 * with children, no such file, or code: a React element whose text (or `className`, for a class edit)
 * is a JavaScript expression (`{title}`, `className={cx(…)}`), which only the agent can change (Ask the agent).
 */
export const DesignEditRefusal = z.enum(['moved', 'unsupported', 'has_children', 'missing', 'expression']);
export type DesignEditRefusal = z.infer<typeof DesignEditRefusal>;
export const DesignEditsResult = z.object({
  /** The new version, or null when every edit was refused (nothing written). */
  meta: ArtifactMeta.nullable(),
  applied: z.number().int().nonnegative(),
  /** The edits left out, by their index in the request. */
  refused: z.array(z.object({ index: z.number().int().nonnegative(), reason: DesignEditRefusal })),
});
export type DesignEditsResult = z.infer<typeof DesignEditsResult>;

/**
 * What the Design panel can edit of a React element in its own source (`artifacts.designSource`):
 * its `className` classes when that is a string (the class chips; `classes: []` with no `className`
 * in a design that writes Tailwind classes), else `classes: null` with `classCode: true` when the
 * `className` is an expression; and whether its text is a plain JSX text (`literal`), an expression
 * (`{title}`), mixed with elements (`children`) or absent.
 */
export const DesignSourceInfo = z.object({
  /** The element was found at the reference in the version's file. */
  found: z.boolean(),
  classes: z.array(z.string().max(500)).max(500).nullable(),
  classCode: z.boolean(),
  text: z.enum(['literal', 'expression', 'children', 'none']),
});
export type DesignSourceInfo = z.infer<typeof DesignSourceInfo>;

/**
 * A web host an artifact preview may load assets from (ADR 0032): a lowercase DNS name (punycode for
 * international names) or an IPv4 address, as `new URL(...).hostname` gives it. No scheme, port,
 * path or wildcard: a grant is `https://<host>` on the default port, nothing wider.
 */
export const ArtifactHost = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Expected a host name like fonts.example.com');
export type ArtifactHost = z.infer<typeof ArtifactHost>;

/**
 * Sent by the network reporter in every preview page (`__oide/net.js`): CSP blocked a request to an
 * https host the artifact may not reach yet. Untrusted: the page can post anything, so it only ever
 * names a host in the "Allow this site?" bar, and the user decides.
 */
export const PreviewNetMessage = z.object({ type: z.literal('oide-blocked-host'), host: ArtifactHost });
export type PreviewNetMessage = z.infer<typeof PreviewNetMessage>;

/** How long a preview's grant to a host lasts: this view of the artifact, or every artifact from now on. */
export const ArtifactHostScope = z.enum(['once', 'always']);
export type ArtifactHostScope = z.infer<typeof ArtifactHostScope>;

/* ------------------------------------------------------------ folders (ADR 0053) */

/** Artifact folders: the person's own organisation of the library, in oIDE's database (never in `artifact.json`). */
export const ARTIFACT_FOLDER_LIMITS = {
  /** Characters of a folder name, after trimming. */
  name: 100,
  /** A top-level folder is depth 1. */
  depth: 8,
  /** Folders in the whole library. */
  folders: 500,
  /** Artifacts filed by one `artifacts.place`. */
  place: 500,
} as const;

/** A folder's name: trimmed, 1–100 characters (unique among its siblings without case; the store checks that). */
export const ArtifactFolderName = z.string().trim().min(1).max(ARTIFACT_FOLDER_LIMITS.name);

/** A folder of the artifact library (ADR 0053). No `parentId`: a top-level folder. */
export const ArtifactFolder = z.object({
  id: Id,
  name: z.string(),
  parentId: Id.optional(),
  createdAt: z.number(),
});
export type ArtifactFolder = z.infer<typeof ArtifactFolder>;

/** Every folder, and the folder each filed artifact sits in (an artifact missing from `placement` is at the root). */
export const ArtifactFolders = z.object({
  folders: z.array(ArtifactFolder).max(ARTIFACT_FOLDER_LIMITS.folders),
  placement: z.record(z.string(), Id),
});
export type ArtifactFolders = z.infer<typeof ArtifactFolders>;

/** How artifacts were filed (telemetry only): dropped on a folder, or through a menu. */
export const ArtifactFiledVia = z.enum(['drag', 'menu']);
export type ArtifactFiledVia = z.infer<typeof ArtifactFiledVia>;
