/**
 * MOCK DATA for the Artifacts, Marketplace and Settings screens (dev:web only, never in production
 * bundles). Values follow the designs (docs/wiki/raw/design/Artifacts.dc.html, Marketplace.dc.html,
 * Settings.dc.html). The marketplace entries below are invented sample data from the design canvas,
 * not real published extensions.
 *
 * `libraryHandlers(ctx)` returns mock IPC handlers that mockBridge.ts spreads into its handler map.
 * Every value is parsed through the protocol schemas, so fixtures cannot drift from the contract.
 */
import {
  artifactConversationCapMessage,
  RESEARCH_FILES,
  researchSkeleton,
  researchTitle,
  AGENT_PROVIDER_LABELS,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  AgentSummary,
  type AgentEvent,
  BUILTIN_HUMAN_PATHS,
  ArtifactMeta,
  ArtifactUse,
  ArtifactVersion,
  type DesignPlanned,
  CustomModel,
  CustomServer,
  ExtensionManifest,
  ExtensionStatus,
  FocusPreset,
  InstalledExtension,
  MarketplaceEntry,
  Technique,
  IMPORT_NEEDS_CONTENT,
  applyBoardOps,
  boardPlanColumn,
  boardTriageTitle,
  checkPlanningOps,
  cardApprovalContent,
  cardContentHash,
  cardColumnState,
  type DesignCardLink,
  resolveRoles,
  BoardOpError,
  classifyDesignLink,
  designLinkSource,
  defaultBoard,
  acceptanceCriteria,
  parseBoard,
  serializeBoard,
  designEntryFor,
  designRulesFileName,
  effectiveDesignRules,
  type DesignRulesSource,
  inferKindFromContent,
  isDesignContent,
  isImportStubContent,
  titleFromContent,
  type ArtifactFileContent,
  type ArtifactKind,
  type ArtifactPin,
  type ArtifactFolder,
  type ArtifactRepoState,
  type ArtifactRetrieval,
  type Commands,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type EventName,
  type EventPayload,
  type Settings,
} from '@oide/protocol';
import type { z } from 'zod';
import { projects } from './fixtures';
import { plural } from '../format';

/** Handlers receive the input after Zod parsing (defaults applied), like main's handlers. */
type ParsedInput<K extends CommandName> = z.output<(typeof Commands)[K]['input']>;
type ParsedHandlers = { [K in CommandName]?: (input: ParsedInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };
/** The shape of mockBridge's handler map (typed by the raw input; the bridge parses before calling). */
export type MockHandlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };

/**
 * `?autopilot=triage` (ADR 0057, autopilot.md › Triage before dispatch; `triage-done`: its round already over): a simulated triage round on Product Backlog, so
 * the dev build shows Triaging, Needs you, Triaged: ready, What triage changed and Triage stopped. The bridge's
 * Autopilot status reads `status()`; Triage again calls `again()`.
 */
export const mockTriage: {
  on: boolean;
  status: () => { untriaged: number; needsPerson: number; triageAgentId?: string; triageProblem?: 'busy' | 'error' | 'no_verdict' };
  again: () => void;
} = { on: false, status: () => ({ untriaged: 0, needsPerson: 0 }), again: () => undefined };

export interface LibraryMockContext {
  emit: <K extends EventName>(event: K, payload: EventPayload<K>) => void;
  /** Autopilot's status changed (the bridge sends `autopilot.changed`): the simulated triage round. */
  autopilotChanged?: () => void;
  getSettings: () => Settings;
  setSettings: (s: Settings) => void;
  /** Adds or updates an agent on the Wall (the retrieval agents of linked artifacts). */
  putAgent?: (a: AgentSummary) => void;
  /** The agent as the Wall has it now (undefined once archived or removed). */
  getAgent?: (id: string) => AgentSummary | undefined;
  /** An agent's transcript as the mock has it (agents.readImage finds the Read call there). */
  getEvents?: (agentId: string) => readonly AgentEvent[];
  /** Appends events to an agent's transcript (and emits them). */
  addEvents?: (agentId: string, events: Array<Record<string, unknown>>) => void;
  /** Ends an artifact conversation (stopped if it works, then archived): Plan with an agent replaces it. */
  endAgent?: (id: string) => void;
}

const MIN = 60_000;
const NOW = Date.now();
const ago = (m: number) => NOW - m * MIN;
const fail = (code: string, message: string): never => {
  throw new Error(`[${code}] ${message}`);
};
let seq = 1;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/* =================================================================== artifacts */

const DESIGN_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Main window v2</title>
<style>
body{margin:0;background:#0E1013;color:#E6E8EB;font:13px Inter,system-ui,sans-serif;display:flex;flex-direction:column;height:100vh}
header{height:36px;border-bottom:1px solid #232830;background:#0B0D10;display:flex;align-items:center;padding:0 12px;font-weight:700}
main{flex:1;display:flex}
nav{width:44px;background:#0B0D10;border-right:1px solid #232830}
.grid{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:14px}
.tile{border:1px solid #262B33;background:#15181D;border-radius:10px;padding:10px}
.tile b{display:block;margin-bottom:6px}.tile i{display:block;height:6px;margin:5px 0;background:#2B3240;border-radius:3px}
</style></head>
<body><header>oIDE</header><main><nav></nav><div class="grid">
<div class="tile"><b>Window shell layout</b><i></i><i style="width:70%"></i></div>
<div class="tile"><b>Claude CLI bridge</b><i></i><i style="width:60%"></i></div>
<div class="tile"><b>Manifest schema</b><i></i><i style="width:80%"></i></div>
<div class="tile"><b>Webhook retry</b><i></i><i style="width:50%"></i></div>
<div class="tile"><b>Invoice test</b><i></i><i style="width:65%"></i></div>
<div class="tile"><b>Getting started</b><i></i><i style="width:75%"></i></div>
</div></main></body></html>`;

const INVOICE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Invoice page</title>
<style>body{margin:0;padding:24px;background:#fff;color:#111;font:14px system-ui}h1{font-size:20px}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #ddd;padding:8px 0}</style>
</head><body><h1>Invoice #2041</h1><table><tr><td>Pro plan</td><td>$49.00</td></tr><tr><td>Extra seats (3)</td><td>$27.00</td></tr><tr><td><b>Total</b></td><td><b>$76.00</b></td></tr></table></body></html>`;

const RFC_MD = `---
title: Extension manifest RFC
kind: doc
---

# Extension manifest RFC

An oIDE extension is an npm package with an \`oide\` key in its \`package.json\`.

## Goals

- Give agents **tools** through MCP servers, each with a risk label.
- Add UI: panels, commands, themes.
- Never run install scripts.

## Risk labels

| Label | Meaning |
| --- | --- |
| \`read\` | Pre-allowed when the extension is on |
| \`ask\` | Always shows a permission prompt |

<script>alert('scripts are stripped by DOMPurify')</script>
`;

const WEBHOOK_MD = `---
title: Webhook retry design
kind: doc
---

# Webhook retry design

Failed Stripe webhooks retry with exponential backoff (1s, 2s, 4s … capped at 10 minutes).
After 8 attempts the event moves to a **dead-letter queue** that an operator can replay.
`;

/** Excalidraw stores light-theme colours; its dark theme (and the preview) invert them. */
const board = (elements: unknown[]) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'oide', elements, appState: { viewBackgroundColor: '#ffffff' } }, null, 2);

const LIFECYCLE_BOARD = board([
  { id: 'r1', type: 'rectangle', x: 20, y: 40, width: 120, height: 60, strokeColor: '#1971c2', backgroundColor: 'transparent' },
  { id: 't1', type: 'text', x: 44, y: 62, text: 'Spawned', fontSize: 16, strokeColor: '#1e1e1e' },
  { id: 'a1', type: 'arrow', x: 140, y: 70, points: [[0, 0], [80, 0]], strokeColor: '#868e96' },
  { id: 'e1', type: 'ellipse', x: 220, y: 40, width: 120, height: 60, strokeColor: '#2f9e44', backgroundColor: 'transparent' },
  { id: 't2', type: 'text', x: 248, y: 62, text: 'Running', fontSize: 16, strokeColor: '#1e1e1e' },
  { id: 'a2', type: 'arrow', x: 280, y: 100, points: [[0, 0], [-60, 60]], strokeColor: '#868e96' },
  { id: 'd1', type: 'diamond', x: 140, y: 160, width: 140, height: 70, strokeColor: '#f08c00', backgroundColor: '#ffec99' },
  { id: 't3', type: 'text', x: 168, y: 186, text: 'Needs you', fontSize: 16, strokeColor: '#1e1e1e' },
]);

const IA_BOARD = board([
  { id: 'r1', type: 'rectangle', x: 20, y: 20, width: 140, height: 50, strokeColor: '#1971c2' },
  { id: 't1', type: 'text', x: 50, y: 36, text: 'Getting started', fontSize: 14, strokeColor: '#1e1e1e' },
  { id: 'l1', type: 'line', x: 90, y: 70, points: [[0, 0], [0, 40]], strokeColor: '#868e96' },
  { id: 'r2', type: 'rectangle', x: 20, y: 110, width: 140, height: 50, strokeColor: '#2f9e44' },
  { id: 't2', type: 'text', x: 62, y: 126, text: 'Guides', fontSize: 14, strokeColor: '#1e1e1e' },
]);

const REACT_DESIGN = `import React from 'react';

export default function App() {
  return <main style={{ fontFamily: 'sans-serif', padding: 24 }}><h1>Pricing</h1></main>;
}
`;

interface MockArtifact {
  meta: ArtifactMeta;
  content: string;
  versions: ArtifactVersion[];
  snapshots: Record<number, string>;
  /** Multi-file artifacts (ADR 0014): every file of each version. Single-file ones derive it. */
  fileSets?: Record<number, Record<string, ArtifactFileContent>>;
  /** The entry each version had, when it changed from the artifact's first one. */
  entries?: Record<number, string>;
  /** A board's card images (kanban-boards.md › Images), by path, as base64: kept for every version. */
  images?: Record<string, string>;
}

/** Every file of version `v` (a single-file artifact is its entry alone). */
function filesAt(a: MockArtifact, v: number): Record<string, ArtifactFileContent> {
  if (v === 0) return {};
  if (a.fileSets?.[v]) return a.fileSets[v]!;
  const text = a.snapshots[v];
  return text === undefined ? {} : { [a.meta.entry]: { encoding: 'utf8', data: text } };
}

const fileSize = (c: ArtifactFileContent) => (c.encoding === 'utf8' ? new TextEncoder().encode(c.data).length : Math.floor((c.data.length * 3) / 4));

/** The entry file for `content`: a design is index.html or, for React, App.jsx (as main stores it). */
const entryFor = (kind: ArtifactKind, content: string) => (kind === 'design' ? designEntryFor(content) : kind === 'doc' ? 'doc.md' : kind === 'board' ? 'board.json' : 'board.excalidraw');

/** A product backlog for dev:web (a kanban board, ADR 0022), with fixed ids. */
const BACKLOG_BOARD = (() => {
  let n = 0;
  const id = (p: string) => `${p}_seed${String(++n).padStart(4, '0')}`;
  const ops = [
    { op: 'add_card', title: 'Database backups with point-in-time restore', column: 'Proposed', props: { Priority: 'P0', Effort: 'M', Type: 'Build' } },
    { op: 'add_card', title: 'Envelope auto-approval fails open on three failed reads', column: 'Proposed', props: { Priority: 'P1', Effort: 'S', Type: 'Fix' } },
    { op: 'add_card', title: 'Create virtual metric dialog: label Formula and Sampling rate', column: 'Approved', props: { Priority: 'P2', Effort: 'S', Type: 'Fix' }, designs: ['art-main-v2'], body: '## Why\n\nThe dialog mixes two fields.\n\n## Acceptance criteria\n\n- [ ] Labels read Formula and Sampling rate\n- [ ] Tab leaves Formula' },
    { op: 'add_card', title: 'Split oversized files and merge copy-pasted UI code', column: 'In progress', props: { Priority: 'P2', Effort: 'L', Type: 'Tech debt' } },
    { op: 'add_card', title: 'Tenant language and data storage live only on the Tenants page', column: 'In review', props: { Priority: 'P2', Effort: 'S', Type: 'Improve' } },
    { op: 'add_card', title: 'Signed-in users get 502 Bad Gateway: proxy header limit too small', column: 'Shipped', props: { Priority: 'P0', Effort: 'M', Type: 'Fix' } },
    { op: 'add_card', title: 'Data warehouse: tariff still listed twice', column: "Won't do", props: { Priority: 'P2', Effort: 'S', Type: 'Fix' } },
  ] as const;
  const { board } = applyBoardOps(defaultBoard(id), ops as unknown as Parameters<typeof applyBoardOps>[1], { author: 'user', now: () => ago(600), newId: id });
  const withComment = applyBoardOps(board, [{ op: 'add_comment', cardId: board.cards[3]!.id, text: 'Wave 1 is off the write path; wave 2 waits for the write-safety gate.' }], {
    author: 'agent:a-shell',
    authorName: 'Window shell layout',
    now: () => ago(30),
    newId: id,
  }).board;
  return serializeBoard(withComment);
})();

/** Like main: a link-only import made by an older oIDE (its content is the notice) is `brokenImport`. */
const isBroken = (importedFrom: string | undefined, content: string) => Boolean(importedFrom) && isImportStubContent(content);

function art(
  meta: Omit<ArtifactMeta, 'entry' | 'slug' | 'createdAt'> & { createdAt?: number },
  content: string,
  history: Array<[author: string, minutesAgo: number, note?: string]>,
): MockArtifact {
  const entry = entryFor(meta.kind, content);
  const slug = meta.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const versions = history.map(([author, m, note], i) => ArtifactVersion.parse({ version: i + 1, ts: ago(m), author, note }));
  const snapshots: Record<number, string> = {};
  versions.forEach((v) => (snapshots[v.version] = v.version === versions.length ? content : `${content}\n<!-- version ${v.version} -->`));
  if (meta.kind === 'whiteboard') versions.forEach((v) => (snapshots[v.version] = content));
  return {
    meta: ArtifactMeta.parse({ ...meta, brokenImport: isBroken(meta.importedFrom, content) || undefined, slug, entry, version: versions.length, createdAt: meta.createdAt ?? versions[0]!.ts, updatedAt: versions[versions.length - 1]!.ts }),
    content,
    versions: [...versions].reverse(),
    snapshots,
  };
}

const LEGACY_IMPORT_STUB = `Imported from https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T. oIDE cannot fetch claude.ai artifacts: open the link, copy the artifact's code and paste it here to keep a local copy.
`;

/* A multi-file claude.ai design (pages, shared CSS, a canvas file and screenshots), as an agent retrieved it. */
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN88P/BfwAJhAPk4SwzdwAAAABJRU5ErkJggg==';
const sitePage = (title: string, body: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="site.css"></head>
<body><header><b>oIDE</b><nav><a href="index.html">Home</a><a href="pricing.html">Pricing</a><a href="docs.html">Docs</a><a href="about.html">About</a></nav></header>
<main>${body}</main></body></html>
`;
const SITE_CSS = `body{margin:0;background:#0E1013;color:#E6E8EB;font:14px Inter,system-ui,sans-serif}
header{display:flex;gap:24px;align-items:center;height:52px;padding:0 24px;border-bottom:1px solid #232830;background:#0B0D10}
nav a{color:#9DBBFA;margin-right:16px;text-decoration:none}
main{max-width:880px;margin:40px auto;padding:0 24px}
h1{font-size:32px;margin:0 0 12px}.card{border:1px solid #262B33;background:#15181D;border-radius:12px;padding:16px;margin:12px 0}
`;
const SITE_FILES: Record<string, ArtifactFileContent> = {
  'index.html': { encoding: 'utf8', data: sitePage('oIDE: many agents, one window', '<h1>Many agents, one window</h1><p>Run your own Claude Code CLI in parallel, each in its own worktree.</p><img src="shots/home.png" alt="The Wall" width="640">') },
  'pricing.html': { encoding: 'utf8', data: sitePage('Pricing', '<h1>Pricing</h1><div class="card">Free and open source (MIT).</div>') },
  'docs.html': { encoding: 'utf8', data: sitePage('Docs', '<h1>Docs</h1><div class="card">Getting started, the Wall, Review.</div>') },
  'about.html': { encoding: 'utf8', data: sitePage('About', '<h1>About</h1><p>Built in the open.</p>') },
  'site.css': { encoding: 'utf8', data: SITE_CSS },
  'canvas.json': { encoding: 'utf8', data: JSON.stringify({ pages: ['index.html', 'pricing.html', 'docs.html', 'about.html'], width: 1440 }, null, 2) },
  'shots/home.png': { encoding: 'base64', data: PNG_1PX },
  'shots/pricing.png': { encoding: 'base64', data: PNG_1PX },
  'shots/docs.png': { encoding: 'base64', data: PNG_1PX },
};

/** A landing page an agent explored three directions of (artifacts.md › Variations): the Variations view. */
const landingPage = (title: string, css: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font-family:Inter,system-ui,sans-serif}${css}</style></head><body>${body}</body></html>`;
const LANDING_FILES: Record<string, ArtifactFileContent> = {
  'index.html': { encoding: 'utf8', data: landingPage('Relay', 'main{padding:64px;background:#fff;color:#111}h1{font-size:40px}', '<main><h1>Relay: ship webhooks that never drop</h1><p>Retries, signing and a dead-letter queue.</p><a href="#">Start free</a></main>') },
  'variants/bold/index.html': {
    encoding: 'utf8',
    data: landingPage('Relay, bold', 'main{min-height:100vh;padding:72px;background:#111;color:#fff}h1{font-size:72px;line-height:1;margin:0 0 24px;letter-spacing:-2px}a{display:inline-block;margin-top:24px;padding:16px 28px;background:#F2C078;color:#111;font-weight:700;border-radius:8px;text-decoration:none}', '<main><h1>Webhooks that never drop.</h1><p>Retries, signing and a dead-letter queue, out of the box.</p><a href="#">Start free</a></main>'),
  },
  'variants/bold/README.md': { encoding: 'utf8', data: '# Bold\n\nHuge type on black, one loud amber call to action.\n' },
  'variants/calm/index.html': {
    encoding: 'utf8',
    data: landingPage('Relay, calm', 'main{min-height:100vh;padding:96px 120px;background:#F4F1EA;color:#3B3A36}h1{font-family:Georgia,serif;font-weight:400;font-size:44px}a{color:#3B6E5A}', '<main><h1>Deliver every webhook, quietly.</h1><p>Retries, signing and a dead-letter queue, so you never think about it again.</p><a href="#">Start free →</a></main>'),
  },
  'variants/calm/README.md': { encoding: 'utf8', data: 'Warm paper tones, a serif headline and lots of air.\n' },
  'variants/split/index.html': {
    encoding: 'utf8',
    data: landingPage('Relay, split', 'main{display:grid;grid-template-columns:1fr 1fr;min-height:100vh}section{padding:72px}.l{background:#7AA2F7;color:#0E1013}.r{background:#15181D;color:#C9CED6;font-family:monospace}h1{font-size:48px}', '<main><section class="l"><h1>Webhooks, handled.</h1><p>Retries, signing, a dead-letter queue.</p></section><section class="r"><pre>POST /hooks 200\nretry 1/5 in 2s\nsigned sha256=…</pre></section></main>'),
  },
  'variants/split/README.md': { encoding: 'utf8', data: 'Product left, live delivery log right: shows what it does.\n' },
};

/** A multi-file artifact: `files` at every version of `history` (the entry gets the snapshot text). */
function multiArt(meta: Omit<ArtifactMeta, 'entry' | 'slug' | 'createdAt'> & { createdAt?: number }, files: Record<string, ArtifactFileContent>, entry: string, history: Array<[author: string, minutesAgo: number, note?: string]>): MockArtifact {
  const a = art(meta, files[entry]!.data, history);
  a.meta = { ...a.meta, entry, fileCount: Object.keys(files).length };
  a.fileSets = {};
  for (const v of a.versions) a.fileSets[v.version] = { ...files, [entry]: { encoding: 'utf8', data: a.snapshots[v.version]! } };
  return a;
}

/** A linked artifact with no files yet (version 0), waiting for or after its first retrieval. */
function pendingArt(meta: Pick<ArtifactMeta, 'id' | 'title' | 'kind' | 'projectId' | 'location' | 'importedFrom'>, retrieval: ArtifactRetrieval): MockArtifact {
  const slug = meta.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artifact';
  const entry = meta.kind === 'design' ? 'index.html' : meta.kind === 'doc' ? 'doc.md' : 'board.excalidraw';
  return {
    meta: ArtifactMeta.parse({ ...meta, slug, entry, version: 0, fileCount: 0, retrieval, createdAt: retrieval.startedAt, updatedAt: retrieval.finishedAt ?? retrieval.startedAt }),
    content: '',
    versions: [],
    snapshots: {},
    fileSets: {},
  };
}

/** Sample content for a picked file (the mock reads no disk), by its type. */
function sampleFile(name: string): ArtifactFileContent {
  if (/\.(png|jpe?g|gif|webp)$/i.test(name)) return { encoding: 'base64', data: PNG_1PX };
  if (/\.html?$/i.test(name)) return { encoding: 'utf8', data: sitePage(name.replace(/\.[^.]+$/, ''), `<h1>${name}</h1><p>Picked from your computer.</p>`) };
  if (/\.css$/i.test(name)) return { encoding: 'utf8', data: SITE_CSS };
  if (/\.(jsx|tsx)$/i.test(name)) return { encoding: 'utf8', data: REACT_DESIGN };
  if (/\.excalidraw$/i.test(name)) return { encoding: 'utf8', data: LIFECYCLE_BOARD };
  return { encoding: 'utf8', data: `# ${name}\n\nPicked from your computer.\n` };
}

/** What a retrieval agent says today for a claude.ai /artifact/ link (no CLI tool reads those yet). */
const NO_TOOL_REASON =
  "This Claude Code CLI has no tool that can read claude.ai artifact links. It can read Claude Docs (the Claude Docs connector) and claude.ai/design projects (DesignSync), but not artifacts from a chat. Download the artifact's files on claude.ai and use New artifact › Files, or ask Claude on claude.ai to save it as a Doc.";

/** A Figma frame as a retrieval agent writes it (ADR 0047): the page, the frame's screenshot and its variables. */
const FIGMA_FRAME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pricing hero</title>
<style>
:root { --color-brand: #7AA2F7; --color-ink: #0E1013; --space-6: 48px; --radius-md: 12px; }
body { margin: 0; font: 16px/1.5 Inter, system-ui, sans-serif; color: var(--color-ink); background: #F6F7F9; }
.hero { max-width: 960px; margin: 0 auto; padding: var(--space-6) 24px; text-align: center; }
.hero h1 { font-size: 44px; line-height: 1.1; margin: 0 0 16px; }
.hero p { color: #4A5361; margin: 0 0 28px; }
.cta { display: inline-block; padding: 12px 22px; border-radius: var(--radius-md); background: var(--color-brand); color: #0B0D10; font-weight: 600; text-decoration: none; }
</style></head>
<body><section class="hero"><h1>Simple pricing for every team</h1><p>Start free. Upgrade when your agents need more room.</p><a class="cta" href="#plans">See plans</a></section></body></html>
`;
const FIGMA_TOKENS_MD = `# Variables of the frame

| Name | Value | Collection |
|---|---|---|
| color/brand | #7AA2F7 | Primitives |
| color/ink | #0E1013 | Primitives |
| space/6 | 48 | Spacing |
| radius/md | 12 | Radius |
`;
const FIGMA_FILES: Record<string, ArtifactFileContent> = {
  'index.html': { encoding: 'utf8', data: FIGMA_FRAME_HTML },
  'reference.png': { encoding: 'base64', data: PNG_1PX },
  'tokens.md': { encoding: 'utf8', data: FIGMA_TOKENS_MD },
};
const FIGMA_LINK = 'https://www.figma.com/design/AbCdEf0123456789xyz/Marketing-site?node-id=12-345';

const artifactSeed: MockArtifact[] = [
  art({ id: 'art-main-v2', title: 'Main window v2', kind: 'design', projectId: 'oide', location: 'repo', importedFrom: 'https://claude.ai/public/artifacts/0b6c-main-window-v2', version: 4, updatedAt: 0 }, DESIGN_HTML, [
    ['user', 900, 'Imported from claude.ai'],
    ['agent:a-shell', 400, 'Tightened the tile grid'],
    ['agent:a-shell', 68, 'Added a focus view'],
    ['user', 40, 'Edited by you'],
  ]),
  art({ id: 'art-manifest-rfc', title: 'Extension manifest RFC', kind: 'doc', projectId: 'oide', location: 'repo', version: 1, updatedAt: 0 }, RFC_MD, [
    ['agent:a-manifest', 5, 'Created'],
    ['agent:a-manifest', 1, 'Added risk labels'],
  ]),
  art({ id: 'art-lifecycle', title: 'Session lifecycle', kind: 'whiteboard', projectId: 'oide', location: 'app-data', version: 1, updatedAt: 0 }, LIFECYCLE_BOARD, [
    ['user', 900],
    ['user', 200, 'Added Needs you'],
  ]),
  art({ id: 'art-webhook', title: 'Webhook retry design', kind: 'doc', projectId: 'billing-api', location: 'repo', version: 1, updatedAt: 0 }, WEBHOOK_MD, [
    ['user', 300],
    // Earlier conversations of its Agent panel (wall.ts seedArtifactConversations): its History.
    ['agent:arc-wh-limits', 260, 'Added retry limits'],
    ['agent:arc-wh-limits', 250, 'Tightened the backoff table'],
    ['user', 200, 'Edited by you'],
    ['agent:arc-wh-summary', 140, 'Added a summary'],
    ['agent:a-webhook', 62, 'Documented the dead-letter queue'],
  ]),
  art({ id: 'art-invoice', title: 'Invoice page', kind: 'design', projectId: 'billing-api', location: 'app-data', version: 1, updatedAt: 0 }, INVOICE_HTML, [['user', 2000]]),
  // A link-only import made before oIDE refused to create one without content: shows the fix panel.
  art({ id: 'art-legacy-import', title: 'Pricing page (imported)', kind: 'doc', projectId: 'oide', location: 'app-data', importedFrom: 'https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T', version: 1, updatedAt: 0 }, LEGACY_IMPORT_STUB, [['user', 4000, 'Imported from claude.ai']]),
  art({ id: 'art-backlog', title: 'Product Backlog', kind: 'board', projectId: 'oide', location: 'repo', version: 1, updatedAt: 0 }, BACKLOG_BOARD, [
    ['user', 600, 'Created'],
    ['agent:a-shell', 30, 'Commented on "Split oversized files and merge copy-pasted UI code"'],
  ]),
  art({ id: 'art-docs-ia', title: 'Docs IA sketch', kind: 'whiteboard', projectId: 'docs-site', location: 'repo', version: 1, updatedAt: 0 }, IA_BOARD, [['user', 3000]]),
  // A multi-file design an agent retrieved from a claude.ai/design link: the Files panel, Update.
  (() => {
    const a = multiArt({ id: 'art-site', title: 'oIDE site', kind: 'design', projectId: 'docs-site', location: 'repo', importedFrom: 'https://claude.ai/design/p/oide-site', version: 2, updatedAt: 0 }, SITE_FILES, 'index.html', [
      ['agent:a-docs', 300, 'Retrieved from claude.ai'],
      ['agent:a-docs', 90, 'Retrieved from claude.ai'],
    ]);
    a.meta = { ...a.meta, retrieval: { status: 'ready', agentId: 'a-docs', trigger: 'update', startedAt: ago(92), finishedAt: ago(90), retrievedAt: ago(90) } };
    return a;
  })(),
  // A Figma frame an agent turned into a design (ADR 0047): Open in Figma, Update, reference.png.
  (() => {
    const a = multiArt({ id: 'art-figma-hero', title: 'Pricing hero', kind: 'design', projectId: 'oide', location: 'app-data', importedFrom: FIGMA_LINK, version: 1, updatedAt: 0 }, FIGMA_FILES, 'index.html', [
      ['agent:a-figma', 120, 'Retrieved from Figma'],
    ]);
    a.meta = { ...a.meta, retrieval: { status: 'ready', agentId: 'a-figma', trigger: 'import', startedAt: ago(122), finishedAt: ago(120), retrievedAt: ago(120) } };
    return a;
  })(),
  multiArt({ id: 'art-landing', title: 'Relay landing page', kind: 'design', projectId: 'billing-api', location: 'app-data', version: 2, updatedAt: 0 }, LANDING_FILES, 'index.html', [
    ['user', 700, 'Created'],
    ['agent:a-webhook', 15, 'Added 3 variations'],
  ]),
  // A link whose first retrieval failed (what an /artifact/ link does with today's CLI).
  pendingArt(
    { id: 'art-failed-link', title: 'Pricing calculator', kind: 'design', projectId: 'oide', location: 'app-data', importedFrom: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm' },
    { status: 'failed', agentId: 'a-retrieve-old', trigger: 'import', startedAt: ago(30), finishedAt: ago(29), error: NO_TOOL_REASON },
  ),
];

const useSeed: ArtifactUse[] = [
  { artifactId: 'art-main-v2', agentId: 'a-shell', op: 'read', ts: ago(12) },
  { artifactId: 'art-main-v2', agentId: 'a-bridge', op: 'read', ts: ago(18) },
  { artifactId: 'art-manifest-rfc', agentId: 'a-manifest', op: 'write', ts: ago(1) },
  { artifactId: 'art-lifecycle', agentId: 'a-bridge', op: 'read', ts: ago(15) },
  { artifactId: 'art-webhook', agentId: 'a-webhook', op: 'write', ts: ago(62) },
  { artifactId: 'art-docs-ia', agentId: 'a-docs', op: 'read', ts: ago(20) },
].map((u) => ArtifactUse.parse(u));

/* ================================================================= marketplace */

const SHA = 'sha512-bW9jay1pbnRlZ3JpdHktbm90LWEtcmVhbC1oYXNo';
type ToolDef = [name: string, risk: 'read' | 'ask', description?: string];
const version = (v: string, tools: ToolDef[], capabilities: { network?: string[]; spawn?: boolean } = {}) => ({
  version: v,
  tarball: `https://registry.npmjs.org/mock/-/mock-${v}.tgz`,
  integrity: SHA,
  engine: '^1.0.0',
  tools: tools.map(([name, risk, description]) => ({ name, risk, description })),
  capabilities: { network: capabilities.network ?? [], spawn: capabilities.spawn ?? false },
});

export const marketplaceEntries: MarketplaceEntry[] = [
  {
    name: '@oide-community/postgres-inspector',
    displayName: 'Postgres inspector',
    publisher: 'oide-community',
    description: 'Lets agents look at your database schema and run read-only queries while they work.',
    categories: ['agent-tools'],
    repository: 'https://github.com/oide-community/postgres-inspector',
    verified: true,
    downloads: 18_400,
    updatedAt: '2026-11-10',
    versions: [version('0.9.2', [['db.schema', 'read', 'Describe tables and columns'], ['db.query', 'read', 'Run a read-only query'], ['db.explain', 'read', 'Explain a query plan']], { network: ['localhost'], spawn: true })],
  },
  {
    name: '@oide/ext-browser-preview',
    displayName: 'Browser preview',
    publisher: 'oide',
    description: 'Agents open your dev server, take screenshots and read the console to check UI changes.',
    categories: ['agent-tools', 'views-panels'],
    repository: 'https://github.com/oide-dev/oide',
    verified: true,
    source: 'builtin',
    downloads: 52_000,
    updatedAt: '2026-11-20',
    versions: [version('1.0.0', [['browser.open', 'read'], ['browser.screenshot', 'read'], ['browser.click', 'ask']], { network: ['localhost'] })],
  },
  {
    name: 'oide-preview-deploys',
    displayName: 'Preview deploys',
    publisher: 'community',
    description: 'Agents create preview deployments from their worktree and report the URL on the tile.',
    categories: ['agent-tools', 'deploy-targets'],
    verified: false,
    downloads: 6_100,
    updatedAt: '2026-10-02',
    versions: [version('0.4.0', [['deploy.preview', 'ask', 'Create a preview deployment'], ['deploy.logs', 'read', 'Read build logs']], { network: ['api.vercel.com', 'api.netlify.com'], spawn: true })],
  },
  {
    name: '@oide/ext-git',
    displayName: 'Git',
    publisher: 'oide',
    description: 'Branches, worktrees, commits and pull requests for every agent session.',
    categories: ['agent-tools', 'review-testing'],
    repository: 'https://github.com/oide-dev/oide',
    verified: true,
    source: 'builtin',
    downloads: 61_000,
    updatedAt: '2026-11-20',
    versions: [version('1.0.0', [['git.worktree', 'read'], ['git.commit', 'ask'], ['git.push', 'ask']], { network: ['github.com'], spawn: true })],
  },
  {
    name: 'oide-error-tracker',
    displayName: 'Error tracker',
    publisher: 'community',
    description: 'Agents pull the stack traces of an error before trying to fix it.',
    categories: ['agent-tools'],
    verified: false,
    downloads: 9_800,
    updatedAt: '2026-09-14',
    versions: [version('2.1.0', [['errors.issue', 'read'], ['errors.events', 'read']], { network: ['sentry.io'] })],
  },
  {
    name: 'oide-playwright-runner',
    displayName: 'Playwright runner',
    publisher: 'oide-community',
    description: 'Agents run your end-to-end tests and attach traces of failing ones to the review.',
    categories: ['review-testing'],
    verified: true,
    downloads: 12_300,
    updatedAt: '2026-11-22',
    versions: [
      version('1.3.0', [['e2e.run', 'ask', 'Run the end-to-end suite'], ['e2e.trace', 'read', 'Open a failing trace'], ['e2e.record', 'ask', 'Record a new test']], { spawn: true, network: ['localhost'] }),
      version('1.2.0', [['e2e.run', 'ask', 'Run the end-to-end suite'], ['e2e.trace', 'read', 'Open a failing trace']], { spawn: true }),
    ],
  },
  {
    name: '@oide/ext-themes',
    displayName: 'Accent themes',
    publisher: 'oide',
    description: 'Blue, green, violet and amber accents for the whole app.',
    categories: ['themes'],
    verified: true,
    source: 'builtin',
    downloads: 40_000,
    updatedAt: '2026-11-20',
    versions: [version('1.0.0', [])],
  },
  {
    name: 'oide-openapi-artifacts',
    displayName: 'OpenAPI specs',
    publisher: 'community',
    description: 'A new artifact type: agents read and edit OpenAPI specs, with a rendered preview.',
    categories: ['artifact-types'],
    verified: false,
    downloads: 2_400,
    updatedAt: '2026-08-30',
    versions: [version('0.2.1', [['openapi.validate', 'read']])],
  },
  {
    name: 'oide-rust-analyzer',
    displayName: 'Rust',
    publisher: 'community',
    description: 'rust-analyzer as a language server for the editor and for agents.',
    categories: ['languages'],
    verified: false,
    downloads: 3_900,
    updatedAt: '2026-10-28',
    versions: [version('0.3.0', [], { spawn: true })],
  },
].map((e) => MarketplaceEntry.parse(e));

function manifestFor(entry: MarketplaceEntry, v = entry.versions[0]!): ExtensionManifest {
  const server = entry.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return ExtensionManifest.parse({
    name: entry.name,
    version: v.version,
    description: entry.description,
    oide: {
      engine: v.engine,
      displayName: entry.displayName,
      publisher: entry.publisher,
      categories: entry.categories,
      mcpServers: v.tools.length
        ? { [server]: { command: 'node', args: ['dist/server.js'], tools: Object.fromEntries(v.tools.map((t) => [t.name, { risk: t.risk, description: t.description }])) } }
        : {},
      capabilities: { network: v.capabilities?.network ?? [], spawn: v.capabilities?.spawn ?? false, fs: [] },
    },
  });
}

function installedFrom(name: string, opts: Partial<InstalledExtension> & { versionIndex?: number } = {}): InstalledExtension {
  const entry = marketplaceEntries.find((e) => e.name === name)!;
  const v = entry.versions[opts.versionIndex ?? 0]!;
  return InstalledExtension.parse({
    id: `ext-${entry.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: entry.name,
    version: v.version,
    displayName: entry.displayName,
    source: entry.source === 'builtin' ? 'builtin' : 'marketplace',
    path: `/mock/extensions/${entry.name}@${v.version}`,
    enabledGlobally: entry.source === 'builtin',
    reviewed: entry.verified,
    manifest: manifestFor(entry, v),
    ...opts,
  });
}

const installedSeed = (): InstalledExtension[] => [
  installedFrom('@oide/ext-browser-preview', { enabledGlobally: false, enabledProjects: ['billing-api'] }),
  installedFrom('@oide/ext-git'),
  installedFrom('@oide/ext-themes'),
  installedFrom('oide-playwright-runner', { versionIndex: 1, enabledProjects: ['oide'] }),
];

/** Extensions a project's `.oide/extensions.json` turns on (project id → names); their records say off. */
const MOCK_TEAM_EXTENSIONS: Record<string, string[]> = { 'docs-site': ['oide-playwright-runner'] };

const extensionStatusDemo = (): ExtensionStatus[] =>
  [
    { extension: 'oide-playwright-runner', state: 'ok', text: 'Browsers are up to date' },
    { extension: 'oide-playwright-runner', projectId: 'oide', state: 'working', text: 'Downloading Chromium', detail: '69 of 164 MB', progress: 0.42, actions: [{ command: 'mock.cancel', title: 'Cancel' }] },
    {
      extension: '@oide/ext-browser-preview',
      projectId: 'billing-api',
      state: 'error',
      text: 'The preview server did not start',
      detail: 'Port 3000 is in use. Stop the other program, or change the default URL below.',
      actions: [{ command: 'mock.retry', title: 'Try again' }],
      unseen: true,
    },
    { extension: '@oide/ext-git', projectId: 'docs-site', state: 'attention', text: 'Sign in to GitHub CLI', actions: [{ command: 'mock.signIn', title: 'How to' }] },
  ].map((s) => ExtensionStatus.parse(s));

const customSeed = (): CustomServer[] =>
  [
    {
      id: 'custom-team-wiki',
      name: 'team-wiki',
      route: 'url',
      transport: { kind: 'http', url: 'https://wiki.internal.example/mcp', auth: 'oauth' },
      tools: [
        { name: 'wiki.search', risk: 'read', description: 'Search pages' },
        { name: 'wiki.page', risk: 'read', description: 'Read a page' },
        { name: 'wiki.comment', risk: 'ask', description: 'Comment on a page' },
      ],
      projects: ['billing-api'],
      allProjects: false,
      savedTo: 'my-settings',
      serverInfo: 'Team wiki v1.4',
    },
  ].map((c) => CustomServer.parse(c));

const URL_TOOLS: Array<[string, string, boolean | undefined, boolean | undefined]> = [
  ['metrics.query', 'Run a metrics query', true, undefined],
  ['metrics.dashboards', 'List dashboards', true, undefined],
  ['alerts.list', 'List open alerts', true, undefined],
  ['alerts.silence', 'Silence an alert', undefined, true],
  ['annotations.create', 'Mark a deploy on graphs', undefined, undefined],
  ['metrics.export', 'Export a time series', true, undefined],
];

const SCAN = [
  { source: 'Claude Desktop', file: '/Users/you/Library/Application Support/Claude/claude_desktop_config.json', name: 'filesystem', kind: 'stdio' as const, display: 'npx -y @modelcontextprotocol/server-filesystem ~/code' },
  { source: 'billing-api/.mcp.json', file: '/Users/you/code/billing-api/.mcp.json', name: 'postgres-local', kind: 'stdio' as const, display: 'docker run mcp/postgres postgresql://localhost/billing' },
  { source: 'Claude Code · your settings', file: '/Users/you/.claude.json', name: 'issue-tracker', kind: 'http' as const, display: 'https://mcp.tracker.example/mcp' },
  { source: 'Claude Code · your settings', file: '/Users/you/.claude.json', name: 'playwright', kind: 'stdio' as const, display: 'npx @playwright/mcp' },
  { source: 'Another editor', file: '/Users/you/.cursor/mcp.json', name: 'notes', kind: 'stdio' as const, display: 'uvx notes-mcp' },
];

/* ==================================================================== settings */

export const builtInPresets: FocusPreset[] = [
  {
    id: 'cheap',
    name: 'Cheap',
    description: 'Sonnet leads; subagents always use Haiku.',
    builtIn: true,
    strategy: { kind: 'subagent-model', lead: { model: 'sonnet', effort: 'medium' }, subagents: { model: 'haiku', effort: 'low' } },
  },
  {
    id: 'balanced',
    name: 'Balanced',
    description: 'Opus leads and routes subagents by task size: simple to Haiku, standard to Sonnet, complex to Opus.',
    builtIn: true,
    strategy: { kind: 'routed', lead: { model: 'opus', effort: 'high' }, simple: { model: 'haiku', effort: 'low' }, standard: { model: 'sonnet', effort: 'medium' }, complex: { model: 'opus', effort: 'high' } },
  },
  { id: 'quality', name: 'Quality', description: 'Opus for everything, at maximum effort.', builtIn: true, strategy: { kind: 'single', lead: { model: 'opus', effort: 'max' } } },
].map((p) => FocusPreset.parse(p));

export const builtInTechniques: Technique[] = [
  {
    id: 'review',
    name: 'Adversarial review',
    description: 'A reviewer subagent hunts for problems in the diff before the agent finishes.',
    text: 'When your changes are complete, start a separate reviewer subagent whose only job is to find bugs, regressions, security issues and missed requirements in your diff. Fix what it finds and repeat until it reports nothing significant.',
    placement: 'first-message',
    builtIn: true,
    enabledByDefault: true,
  },
  {
    id: 'docs',
    name: 'Full docs and tests',
    description: 'Documentation and tests for everything changed, written at the end.',
    text: 'Before you finish, update or write documentation for everything you changed, and add tests that cover the new behaviour and its edge cases.',
    placement: 'first-message',
    builtIn: true,
    enabledByDefault: false,
  },
  {
    id: 'gates',
    name: 'Quality gates must pass',
    description: 'Build, tests, lint and type checks all pass before the agent says it is done.',
    text: 'You are not done until the build, the full test suite, lint, type checks and every other quality gate in this project pass. Run them, fix any failures, and report the results.',
    placement: 'first-message',
    builtIn: true,
    enabledByDefault: true,
  },
].map((t) => Technique.parse(t));

/** Seeds the mock bridge's global settings with built-ins and the values drawn in Settings.dc.html. */
export function seedLibrarySettings(base: Settings): Settings {
  return {
    ...base,
    claude: { ...base.claude, allowBypass: true },
    models: {
      ...base.models,
      presets: structuredClone(builtInPresets),
      custom: [CustomModel.parse({ id: 'model-local-coder', name: 'local-coder', provider: 'local', baseUrl: 'http://localhost:11434', model: 'qwen3-coder:30b', hasKey: false })],
    },
    agents: { ...base.agents, contextWarnAt: 0.65, contextSuggestCompactAt: 0.85, notifications: { needsPermission: true, readyForReview: true, error: false, hasQuestion: true, badge: true, snoozedUntil: 0 } },
    techniques: structuredClone(builtInTechniques),
  };
}

/* ==================================================================== handlers */

export function libraryHandlers(ctx: LibraryMockContext): MockHandlers {
  return createHandlers(ctx) as unknown as MockHandlers;
}

function createHandlers(ctx: LibraryMockContext): ParsedHandlers {
  const artifacts = new Map(artifactSeed.map((a) => [a.meta.id, structuredClone(a)]));
  /** The version each design was last planned from (`artifacts.designPlanned`). */
  const designPlans = new Map<string, DesignPlanned>();
  // `?planned=<version>`: Main window v2 was last planned from that version an hour ago (Plan the build's Changes since).
  const plannedParam = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('planned')) : 0;
  if (Number.isInteger(plannedParam) && plannedParam > 0) designPlans.set('art-main-v2', { version: plannedParam, boardId: 'art-backlog', at: Date.now() - 3_600_000 });
  let uses = [...useSeed];
  let installed = installedSeed();
  // `?extstatus=demo`: extensions at work, one of them failed (Settings › Extensions, the Projects sidebar).
  let extensionStatuses = typeof location !== 'undefined' && new URLSearchParams(location.search).get('extstatus') === 'demo' ? extensionStatusDemo() : [];
  let custom = customSeed();
  const projectTechniques = new Map<string, Technique[]>([
    ['oide', [Technique.parse({ id: 'oide-changelog', name: 'Update the changelog', description: 'Adds a line to CHANGELOG.md for user-facing changes.', text: 'If your change is user-facing, add one line to CHANGELOG.md under Unreleased.', placement: 'first-message', scope: 'project' })]],
  ]);
  const projectPerms = new Map<string, { allow: string[]; ask: string[]; deny: string[] }>([
    ['oide', { allow: ['Bash(npm run typecheck)', 'Bash(npm test)', 'Bash(npm install:*)'], ask: [], deny: ['Bash(git push --force:*)'] }],
    ['billing-api', { allow: ['Bash(pnpm test)'], ask: [], deny: [] }],
    ['docs-site', { allow: [], ask: [], deny: [] }],
  ]);
  const projectHumanPaths = new Map<string, string[]>([['billing-api', ['src/billing/**', 'migrations/']]]);
  /** Design rules (artifacts.md › Design rules): each project's default and the Markdown files the picker offers. */
  const projectDesignRules = new Map<string, DesignRulesSource>([['oide', { source: 'project_file', path: 'docs/wiki/pages/design-system.md' }]]);
  const MOCK_MARKDOWN = ['README.md', 'CLAUDE.md', 'docs/wiki/index.md', 'docs/wiki/pages/design-system.md', 'docs/wiki/pages/artifacts.md'];
  const rulesLabel = (r: DesignRulesSource) => (r.source === 'project_file' ? designRulesFileName(r.path) : (artifacts.get(r.artifactId)?.meta.title ?? 'a deleted doc'));
  const authorized = new Set<string>(['custom-team-wiki']);

  const changedExt = () => ctx.emit('extensions.changed', installed);
  /** Card approvals by board id (main keeps them in its database, ADR 0037). */
  type MockTriage = { at: number; verdict?: 'ready' | 'needs_person'; note?: string; approvedVersion: number };
  const boardApprovals = new Map<string, Record<string, { columnId: string; content: string; at: number; approvedVersion?: number; approvedHash?: string; triage?: MockTriage }>>();
  /** Comment pins by artifact id (main keeps them in its database's `ui_state`). */
  const artifactPins = new Map<string, ArtifactPin[]>();
  /** Artifact folders (ADR 0053), as main keeps them: Clients › Acme and Research, a doc and a design filed. */
  const folderAt = (id: string, name: string, parentId?: string): ArtifactFolder => ({ id, name, createdAt: 0, ...(parentId ? { parentId } : {}) });
  const artifactFolders: ArtifactFolder[] = [folderAt('fold-clients', 'Clients'), folderAt('fold-acme', 'Acme', 'fold-clients'), folderAt('fold-research', 'Research')];
  const folderPlacement: Record<string, string> = { 'art-webhook': 'fold-acme', 'art-invoice': 'fold-clients', 'art-manifest-rfc': 'fold-research' };
  const getFolder = (id: string) => artifactFolders.find((f) => f.id === id) ?? fail('not_found', `Unknown folder ${id}`);
  const siblingTaken = (parentId: string | undefined, name: string, except?: string) =>
    artifactFolders.some((f) => f.id !== except && f.parentId === parentId && f.name.toLowerCase() === name.toLowerCase());
  const foldersChanged = () => ctx.emit('artifacts.changed', { change: 'folders' });
  const getArt = (id: string) => artifacts.get(id) ?? fail('not_found', `No artifact ${id}`);

  /** A new version holding `set` (every file), with `entry` as its entry. */
  const writeVersion = (a: MockArtifact, set: Record<string, ArtifactFileContent>, entry: string, author: string, note: string) => {
    const next = a.meta.version + 1;
    a.fileSets = { ...(a.fileSets ?? Object.fromEntries(a.versions.map((v) => [v.version, filesAt(a, v.version)]))), [next]: set };
    const e = set[entry]!;
    a.content = e.encoding === 'utf8' ? e.data : '';
    a.snapshots[next] = a.content;
    a.entries = { ...a.entries, [next]: entry };
    a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author, note }), ...a.versions];
    a.meta = { ...a.meta, version: next, entry, fileCount: Object.keys(set).length, updatedAt: Date.now(), brokenImport: undefined };
    ctx.emit('artifacts.changed', { id: a.meta.id, change: 'saved', version: next, author });
  };

  /*
   * Retrieval agents (ADR 0014), simulated: an agent shows on the Wall, works for a few seconds, then
   * hands back the sample site for a claude.ai/design link, or fails with today's reason for an
   * /artifact/ or published link (no CLI tool reads those yet).
   */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const agentFor = new Map<string, AgentSummary>();
  const putAgent = (a: AgentSummary) => {
    agentFor.set(a.id, a);
    ctx.putAgent?.(a);
  };

  const startRetrieval = (a: MockArtifact, projectId: string, trigger: ArtifactRetrieval['trigger'], renameOnSuccess: boolean) => {
    const agentId = newId('a-retrieve');
    const startedAt = Date.now();
    const figma = designLinkSource(a.meta.importedFrom) === 'figma';
    a.meta = { ...a.meta, retrieval: { status: 'retrieving', agentId, trigger, startedAt, retrievedAt: a.meta.retrieval?.retrievedAt } };
    putAgent(
      AgentSummary.parse({
        id: agentId,
        projectId,
        title: `Retrieve ${a.meta.title} from ${figma ? 'Figma' : 'claude.ai'}`,
        status: 'running',
        mode: 'default',
        model: 'sonnet',
        branch: `oide/retrieve-${a.meta.slug}`.slice(0, 60),
        activity: [figma ? 'Reading the frame with the Figma connector…' : 'Reading the link with the claude.ai tools…'],
        createdAt: startedAt,
        updatedAt: startedAt,
      }),
    );
    const design = classifyDesignLink(a.meta.importedFrom ?? '');
    const works = design.ok && (design.source === 'figma' || design.type === 'design');
    timers.set(
      a.meta.id,
      setTimeout(() => {
        const step = agentFor.get(agentId);
        if (step) putAgent({ ...step, activity: [...step.activity, works ? (figma ? 'Figma: design context, variables, screenshot' : 'DesignSync: 9 files') : 'No tool can read this link'], updatedAt: Date.now() });
      }, 1800),
    );
    setTimeout(() => {
      if (artifacts.get(a.meta.id) !== a || a.meta.retrieval?.agentId !== agentId || a.meta.retrieval.status !== 'retrieving') return;
      if (works) {
        if (renameOnSuccess) a.meta = { ...a.meta, title: figma ? 'Pricing hero' : 'oIDE site' };
        finishRetrieval(a, { ok: true, set: figma ? FIGMA_FILES : SITE_FILES, entry: 'index.html' });
      } else finishRetrieval(a, { ok: false, error: NO_TOOL_REASON });
    }, 4500);
  };

  const finishRetrieval = (a: MockArtifact, result: { ok: true; set: Record<string, ArtifactFileContent>; entry: string } | { ok: false; error: string }) => {
    const r = a.meta.retrieval!;
    clearTimeout(timers.get(a.meta.id));
    timers.delete(a.meta.id);
    const finishedAt = Date.now();
    const agent = r.agentId ? agentFor.get(r.agentId) : undefined;
    if (agent) putAgent({ ...agent, status: result.ok ? 'done' : result.error === 'Cancelled.' ? 'stopped' : 'error', ...(result.ok ? {} : { error: result.error }), updatedAt: finishedAt });
    if (result.ok) {
      a.meta = { ...a.meta, retrieval: { ...r, status: 'ready', finishedAt, retrievedAt: finishedAt, error: undefined } };
      if (r.agentId) uses = [...uses, ArtifactUse.parse({ artifactId: a.meta.id, agentId: r.agentId, op: 'write', ts: finishedAt })];
      writeVersion(a, { ...result.set }, result.entry, `agent:${r.agentId ?? 'retrieval'}`, `Retrieved from ${designLinkSource(a.meta.importedFrom) === 'figma' ? 'Figma' : 'claude.ai'}`);
    } else {
      a.meta = { ...a.meta, retrieval: { ...r, status: 'failed', finishedAt, error: result.error }, updatedAt: finishedAt };
      ctx.emit('artifacts.changed', { id: a.meta.id, change: 'retrieval', version: a.meta.version });
    }
  };

  /*
   * Artifact agents (Artifacts › open view › Agent panel), simulated: the first message starts an
   * agent with `artifactId` and `workIn: 'artifact-folder'`; it answers, writes a new version of the
   * entry a moment later (a visible line at the end) and is done. Its later messages go through the
   * ordinary agents.send of the mock bridge.
   */
  const artifactAgents = new Map<string, string[]>();
  /** An artifact's live conversations (several at once, up to the cap: ADR 0017). */
  const liveConversations = (id: string): AgentSummary[] =>
    (artifactAgents.get(id) ?? [])
      .map((agentId) => (ctx.getAgent ? ctx.getAgent(agentId) : agentFor.get(agentId)))
      .filter((x): x is AgentSummary => !!x && !x.archived);
  const roomForConversation = (id: string) => {
    const live = liveConversations(id);
    if (live.length >= MAX_LIVE_ARTIFACT_CONVERSATIONS)
      fail('busy', artifactConversationCapMessage(live[0]?.title));
  };
  /** The board triage conversations started on proposed cards (main's round scope 'proposed'). */
  const proposedTriages = new Set<string>();
  const addConversation = (id: string, agentId: string) =>
    artifactAgents.set(id, [...(artifactAgents.get(id) ?? []), agentId]);

  // ── `?autopilot=triage`: a simulated triage round on Product Backlog (ADR 0057) ──
  const TRIAGE_BOARD = 'art-backlog';
  // `?autopilot=triage-done`: the same, its first round already over (dev screenshots of the states after it).
  const triageParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('autopilot') : null;
  mockTriage.on = triageParam === 'triage' || triageParam === 'triage-done';
  let triageSeeded = false;
  let triageAgentId: string | undefined;
  let triageProblem: 'no_verdict' | undefined;
  /** Approved queue cards with a valid approval: their records and cards. */
  const approvedNow = () => {
    const a = getArt(TRIAGE_BOARD);
    const b = parseBoard(a.content);
    const recs = boardApprovals.get(TRIAGE_BOARD) ?? {};
    return b.cards.flatMap((c) => (recs[c.id] && c.column === resolveRoles(b).queue && recs[c.id]!.content === cardApprovalContent(c) ? [{ card: c, rec: recs[c.id]! }] : []));
  };
  mockTriage.status = () => {
    const cards = approvedNow();
    return {
      untriaged: cards.filter((x) => !x.rec.triage?.verdict).length,
      needsPerson: cards.filter((x) => x.rec.triage?.verdict === 'needs_person').length,
      ...(triageAgentId ? { triageAgentId } : {}),
      ...(triageProblem ? { triageProblem } : {}),
    };
  };
  /** A board batch by the triage agent: a new version, the approval kept with its new content (as main's afterTriage). */
  const triageEdit = (cardId: string, body: string) => {
    const a = getArt(TRIAGE_BOARD);
    const before = a.meta.version;
    const out = applyBoardOps(parseBoard(a.content), [{ op: 'update_card', cardId, body }], { author: `agent:${triageAgentId}`, authorName: 'Triage' });
    const next = before + 1;
    a.content = serializeBoard(out.board);
    a.snapshots[next] = a.content;
    a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author: `agent:${triageAgentId}`, note: 'Triage edited a card' }), ...a.versions];
    a.meta = { ...a.meta, version: next, updatedAt: Date.now() };
    const rec = boardApprovals.get(TRIAGE_BOARD)![cardId]!;
    rec.content = cardApprovalContent(out.board.cards.find((c) => c.id === cardId)!);
    rec.triage = { at: Date.now(), approvedVersion: rec.triage?.approvedVersion ?? before };
    ctx.emit('artifacts.changed', { id: TRIAGE_BOARD, change: 'saved', version: next, author: `agent:${triageAgentId}` });
  };
  const verdict = (cardId: string, v: 'ready' | 'needs_person', note?: string) => {
    const rec = boardApprovals.get(TRIAGE_BOARD)?.[cardId];
    if (!rec) return;
    rec.triage = { at: Date.now(), verdict: v, ...(note ? { note } : {}), approvedVersion: rec.triage?.approvedVersion ?? getArt(TRIAGE_BOARD).meta.version };
  };
  const triageTurn = (running: boolean) => {
    const agent = triageAgentId ? (ctx.getAgent ? ctx.getAgent(triageAgentId) : agentFor.get(triageAgentId)) : undefined;
    if (agent) putAgent({ ...agent, status: running ? 'running' : 'ready-for-review', activity: running ? ['Triaging approved cards…'] : [], updatedAt: Date.now() });
  };
  /** The first round: one card edited and ready, one sent back to the person, one left without a verdict (Triage stopped). */
  const seedTriage = () => {
    if (!mockTriage.on || triageSeeded) return;
    triageSeeded = true;
    const a = getArt(TRIAGE_BOARD);
    const b = parseBoard(a.content);
    const queue = resolveRoles(b).queue!;
    // The person approved the two Proposed cards too (a move into the queue).
    const out = applyBoardOps(b, b.cards.filter((c) => c.column === b.columns[0]!.id).map((c) => ({ op: 'move_card' as const, cardId: c.id, column: queue })), { author: 'user' });
    const next = a.meta.version + 1;
    a.content = serializeBoard(out.board);
    a.snapshots[next] = a.content;
    a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author: 'user', note: 'Edited the board' }), ...a.versions];
    a.meta = { ...a.meta, version: next, updatedAt: Date.now() };
    const at = Date.now();
    boardApprovals.set(TRIAGE_BOARD, Object.fromEntries(out.board.cards.filter((c) => c.column === queue).map((c) => [c.id, { columnId: queue, content: cardApprovalContent(c), at, approvedVersion: next, approvedHash: cardContentHash(c) }])));
    queueMicrotask(() => ctx.emit('artifacts.changed', { id: TRIAGE_BOARD, change: 'saved', version: next, author: 'user' }));
    const now = Date.now();
    triageAgentId = newId('a-triage');
    const summary = AgentSummary.parse({ id: triageAgentId, projectId: 'oide', title: 'Triage: 3 approved cards', status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: TRIAGE_BOARD, boardTriage: true, activity: ['Triaging approved cards…'], createdAt: now, updatedAt: now });
    addConversation(TRIAGE_BOARD, triageAgentId);
    putAgent(summary);
    setTimeout(() => {
      const cards = approvedNow();
      const dialog = cards.find((x) => x.card.title.startsWith('Create virtual metric'));
      const envelope = cards.find((x) => x.card.title.startsWith('Envelope'));
      if (dialog) {
        triageEdit(dialog.card.id, `${dialog.card.body.replace('The dialog mixes two fields.', 'The dialog mixes two fields: `src/metrics/VirtualMetricDialog.tsx`.')}\n- [ ] \`src/metrics/VirtualMetricDialog.test.tsx\` covers both labels`);
        verdict(dialog.card.id, 'ready');
      }
      if (envelope) verdict(envelope.card.id, 'needs_person', 'Duplicates the read-retry card in Shipped? Say which one to keep.');
      triageProblem = 'no_verdict';
      triageTurn(false);
      ctx.emit('artifacts.changed', { id: TRIAGE_BOARD, change: 'approval' });
      ctx.autopilotChanged?.();
    }, triageParam === 'triage-done' ? 0 : 6000);
  };
  /** Triage again: the card left without a verdict gets one. */
  mockTriage.again = () => {
    triageProblem = undefined;
    triageTurn(true);
    setTimeout(() => {
      for (const x of approvedNow()) if (!x.rec.triage?.verdict) verdict(x.card.id, 'ready');
      triageTurn(false);
      ctx.emit('artifacts.changed', { id: TRIAGE_BOARD, change: 'approval' });
      ctx.autopilotChanged?.();
    }, 4000);
  };
  /** Repo artifacts: the version last committed (seeded ones start committed). */
  const committedVersion = new Map<string, number>();
  const mockRepoState = (meta: ArtifactMeta): ArtifactRepoState => {
    if (meta.location !== 'repo') return { committable: false, changes: 0, reason: 'This artifact is kept in oIDE, not in a repository, so there is nothing to commit.' };
    if (!committedVersion.has(meta.id)) committedVersion.set(meta.id, meta.version);
    return { committable: true, changes: Math.max(0, meta.version - committedVersion.get(meta.id)!), folder: `.oide/artifacts/${meta.slug}`, branch: 'main' };
  };
  /** Screenshots the mock's design agents "captured" (agents.capture), by agent and evidence id. */
  const captures = new Map<string, string>();
  /**
   * A placeholder for a capture, drawn on a canvas and labelled as one: the browser mock cannot render a
   * design, so it never pretends to (a real capture is covered by e2e/artifact-capture.spec.ts). Undefined
   * where there is no canvas (jsdom).
   */
  const mockCapture = (agentId: string): string | undefined => {
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : undefined;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return undefined;
    canvas.width = 390;
    canvas.height = 844;
    g.fillStyle = '#15181D';
    g.fillRect(0, 0, 390, 844);
    g.strokeStyle = '#F2C078';
    g.setLineDash([10, 8]);
    g.lineWidth = 4;
    g.strokeRect(12, 12, 366, 820);
    g.fillStyle = '#F2C078';
    g.font = '700 28px Inter, sans-serif';
    g.textAlign = 'center';
    g.fillText('MOCK CAPTURE', 195, 380);
    g.fillStyle = '#C9CED6';
    g.font = '16px Inter, sans-serif';
    g.fillText('Browser mock: not a render', 195, 420);
    g.fillText('of the design. The desktop app', 195, 446);
    g.fillText('shows the real page here.', 195, 472);
    const id = `ev-${Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`;
    captures.set(`${agentId}/${id}`, canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, ''));
    return id;
  };
  /** A placeholder for an image an agent read, labelled as one (the browser mock has no files). Undefined without a canvas (jsdom). */
  const mockReadImage = (path: string) => {
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : undefined;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return undefined;
    canvas.width = 640;
    canvas.height = 400;
    g.fillStyle = '#15181D';
    g.fillRect(0, 0, 640, 400);
    g.strokeStyle = '#7AA2F7';
    g.setLineDash([10, 8]);
    g.lineWidth = 4;
    g.strokeRect(10, 10, 620, 380);
    g.fillStyle = '#7AA2F7';
    g.font = '700 30px Inter, sans-serif';
    g.textAlign = 'center';
    g.fillText('MOCK IMAGE', 320, 180);
    g.fillStyle = '#C9CED6';
    g.font = '18px Inter, sans-serif';
    g.fillText(path.slice(-48), 320, 222);
    return { mediaType: 'image/png' as const, dataBase64: canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, ''), width: 640, height: 400 };
  };
  const runArtifactAgent = (a: MockArtifact, agentId: string, text: string) => {
    const said = text.replace(/\s+/g, ' ').trim().slice(0, 80);
    /** The version the agent read (artifacts_read) as it started: like main, a whole write only goes on from it. */
    const seen = a.meta.version;
    setTimeout(() => {
      const cur = ctx.getAgent?.(agentId) ?? agentFor.get(agentId);
      if (!cur) return;
      ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: `I'll change ${a.meta.title}: ${said}` }]);
      putAgent({ ...cur, activity: [...cur.activity, `artifacts_write ${a.meta.entry}`].slice(-6), contextUsed: cur.contextUsed + 12_000, updatedAt: Date.now() });
    }, 1200);
    setTimeout(() => {
      const cur = ctx.getAgent?.(agentId) ?? agentFor.get(agentId);
      if (!cur || artifacts.get(a.meta.id) !== a) return;
      // Someone else (the person in the open view) saved after the agent read: the write is refused
      // ("changed since you read it"), so the agent reads the latest version again and changes that.
      const newer = a.versions.find((v) => v.version > seen && v.author !== `agent:${agentId}`);
      if (newer) {
        const by = newer.author === 'user' ? 'the user' : newer.author.startsWith('agent:') ? 'another agent' : 'someone else';
        ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: `${a.meta.title} changed since I read it (v${newer.version}, by ${by}). Reading it again and changing the latest version.` }]);
      }
      const set = { ...filesAt(a, a.meta.version) };
      const entry = set[a.meta.entry];
      if (entry?.encoding === 'utf8') {
        const line = a.meta.kind === 'design' ? `\n<!-- Changed by the artifact agent: ${said.replace(/--/g, '-')} -->\n` : a.meta.kind === 'doc' ? `\n\n_Changed by the artifact agent: ${said}_\n` : '';
        if (line) {
          set[a.meta.entry] = { encoding: 'utf8', data: entry.data + line };
          uses = [...uses, ArtifactUse.parse({ artifactId: a.meta.id, agentId, op: 'write', ts: Date.now() })];
          writeVersion(a, set, a.meta.entry, `agent:${agentId}`, said || 'Changed by the artifact agent');
        }
      }
      const report = `v${a.meta.version} has the change. Compare it with the version before, or tell me what to adjust.`;
      ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: report }]);
      // Like the real reducer: an artifact agent's turn that asks nothing is ready for review.
      putAgent({ ...(ctx.getAgent?.(agentId) ?? cur), status: 'ready-for-review', lastMessage: report, updatedAt: Date.now() });
    }, 3200);
  };

  /**
   * `?research=working|asks|idle` (dev screenshots of a research record, screen-artifacts.md › Research records): a
   * record started from the Product Backlog with its research conversation on a turn, waiting with a question, or
   * idle. Open it with `&artifact=art-research-sso` (`&open=0` for the grid and details pane). Off in normal mock runs.
   */
  const researchDemo = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('research') : null;
  if (researchDemo === 'working' || researchDemo === 'asks' || researchDemo === 'idle') {
    const q = 'Should we add single sign-on for teams? Compare SAML and OIDC for our customer tiers, what it costs to run, and what the backlog would need to change.';
    const now = Date.now();
    const rec = art(
      { id: 'art-research-sso', title: researchTitle(q), kind: 'doc', projectId: 'oide', location: 'app-data', research: { question: q, from: 'art-backlog' }, version: 1, updatedAt: 0 },
      researchSkeleton(q).replace('## Summary\n', '## Summary\n\nOIDC covers most team customers at a lower running cost; SAML is needed for the two largest tiers [S1][S2].\n'),
      [
        ['user', 30, 'Created'],
        ['agent:a-research-sso', 20],
        ['agent:a-research-sso', 2],
      ],
    );
    artifacts.set(rec.meta.id, rec);
    const agentId = 'a-research-sso';
    addConversation(rec.meta.id, agentId);
    ctx.putAgent?.(
      AgentSummary.parse({
        id: agentId,
        projectId: 'oide',
        title: researchTitle(q),
        status: researchDemo === 'working' ? 'running' : researchDemo === 'asks' ? 'has-question' : 'ready-for-review',
        mode: 'auto',
        model: 'opus',
        workIn: 'artifact-folder',
        artifactId: rec.meta.id,
        purpose: 'research',
        contextUsed: 48_000,
        createdAt: now - 120_000,
        updatedAt: now,
      }),
    );
    ctx.addEvents?.(agentId, [{ type: 'user-text', text: q }]);
  }

  /**
   * `?conversations=design` (dev screenshots of the transcript row only): a scripted conversation on the oIDE site whose
   * artifact_capture result is a labelled placeholder (mockCapture), never a render of the design. Off in normal mock runs.
   */
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('conversations') === 'design' && artifacts.has('art-site')) {
    const agentId = 'conv-design';
    const now = Date.now();
    const ask = 'Make the hero two columns and check it on mobile';
    addConversation('art-site', agentId);
    const report = 'Scripted mock conversation: the image above is a placeholder, not a capture of the design.';
    ctx.putAgent?.(
      AgentSummary.parse({ id: agentId, projectId: 'docs-site', title: ask, status: 'ready-for-review', mode: 'acceptEdits', model: 'opus', workIn: 'artifact-folder', artifactId: 'art-site', lastMessage: report, contextUsed: 32_000, createdAt: now - 60_000, updatedAt: now }),
    );
    const shot = mockCapture(agentId);
    ctx.addEvents?.(agentId, [
      { type: 'user-text', text: ask },
      { type: 'assistant-text', text: "I'll put the hero copy and the screenshot side by side, then check it at phone width." },
      { type: 'tool-use', toolUseId: 'tu-d1', name: 'mcp__oide__artifacts_write', input: { id: 'art-site', edits: [{ path: 'site.css', oldString: '.hero {', newString: '.hero { display: grid; grid-template-columns: 1fr 1fr;' }] } },
      { type: 'tool-result', toolUseId: 'tu-d1', isError: false, content: '{"ok":true,"version":3}' },
      { type: 'tool-use', toolUseId: 'tu-d2', name: 'mcp__oide__artifact_capture', input: { width: 390, fullPage: true } },
      shot
        ? { type: 'tool-result', toolUseId: 'tu-d2', isError: false, content: `${JSON.stringify({ ok: true, id: shot, width: 390, height: 844 })}\n[image]` }
        : { type: 'tool-result', toolUseId: 'tu-d2', isError: true, content: 'Capturing designs is not available here.' },
      { type: 'assistant-text', text: report },
    ]);
  }

  /**
   * Plan with an agent, simulated: a planning agent (`boardPlan`) that, a moment later, adds two cards with
   * criteria to the plan column and makes the second wait for the first, through the same check main runs.
   * As the brief asks (`boardPlanBrief`), both cards link the designs in the goal's context.
   */
  const runPlanningAgent = (a: MockArtifact, agentId: string, goal: string, designs: string[] = []) => {
    const said = goal.replace(/\s+/g, ' ').trim().slice(0, 60);
    setTimeout(() => {
      const cur = ctx.getAgent?.(agentId) ?? agentFor.get(agentId);
      if (!cur || artifacts.get(a.meta.id) !== a) return;
      const author = `agent:${agentId}`;
      const commit = (ops: Parameters<typeof applyBoardOps>[1]) => {
        const out = applyBoardOps(parseBoard(a.content), checkPlanningOps(parseBoard(a.content), ops, { author }), { author, authorName: cur.title });
        const next = a.meta.version + 1;
        a.content = serializeBoard(out.board);
        a.snapshots[next] = a.content;
        a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author, note: 'Planned cards' }), ...a.versions];
        a.meta = { ...a.meta, version: next, updatedAt: Date.now() };
        ctx.emit('artifacts.changed', { id: a.meta.id, change: 'saved', version: next, author });
        return out.results;
      };
      const card = (title: string, why: string, what: string, criteria: string[], priority: string, effort: string) => ({
        op: 'add_card' as const,
        title,
        body: `## Why\n\n${why}\n\n## What to build\n\n${what}\n\n## Acceptance criteria\n\n${criteria.map((c) => `- [ ] ${c}`).join('\n')}`,
        props: { Priority: priority, Effort: effort },
        ...(designs.length ? { designs } : {}),
      });
      const added = commit([
        card(`Design: ${said}`, 'The work needs a shape before it is built.', 'Write down the approach and the modules it touches.', ['The approach names every module that changes', 'pnpm typecheck passes'], 'P1', 'S'),
        card(`Build: ${said}`, 'The goal itself.', 'Build it as designed, with tests.', ['The new tests pass', 'pnpm test passes'], 'P1', 'M'),
      ]);
      const [first, second] = added.map((r) => r.cardId!);
      if (first && second) commit([{ op: 'update_card', cardId: second, blockedBy: [first] }]);
      const report = 'Added 2 cards: Design, then Build (waits for Design).';
      ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: report }]);
      putAgent({ ...(ctx.getAgent?.(agentId) ?? cur), status: 'ready-for-review', lastMessage: report, updatedAt: Date.now() });
    }, 1500);
  };

  const handlers: ParsedHandlers = {
    'artifacts.planBoard': ({ id, projectId, goal, context, attachments, mode, model }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'board') fail('invalid_input', `${a.meta.title} is not a kanban board.`);
      // As main: it starts alongside the board's live conversations, up to the cap.
      roomForConversation(id);
      const runIn = a.meta.projectId ?? projectId;
      if (!runIn) fail('needs_project', 'Choose the project the artifact agent runs under.');
      if (!boardPlanColumn(parseBoard(a.content)))
        fail('conflict', 'This board has no column for proposed cards.');
      const agentId = newId('a-plan');
      const now = Date.now();
      const line = goal.replace(/\s+/g, ' ').trim();
      const summary = AgentSummary.parse({
        id: agentId,
        projectId: runIn,
        title: `Plan: ${line.length > 60 ? `${line.slice(0, 59)}…` : line}`,
        status: 'running',
        mode: mode === 'bypassPermissions' ? 'auto' : (mode ?? 'auto'),
        model: model?.model ?? 'opus',
        workIn: 'artifact-folder',
        artifactId: id,
        boardPlan: true,
        activity: ['Reading the board…'],
        contextUsed: 18_000,
        createdAt: now,
        updatedAt: now,
      });
      addConversation(id, agentId);
      putAgent(summary);
      ctx.addEvents?.(agentId, [{ type: 'user-text', text: goal, ...(attachments?.length ? { attachments } : {}) }]);
      const designs = (context ?? []).flatMap((c) => (c.kind === 'artifact' && artifacts.get(c.id)?.meta.kind === 'design' ? [c.id] : []));
      // As main: where the next plan of each design starts (Plan the build's Changes since).
      for (const d of designs) designPlans.set(d, { version: getArt(d).meta.version, boardId: id, at: now });
      runPlanningAgent(a, agentId, goal, designs);
      return summary;
    },
    // Start triage under the plan column (kanban-boards.md › Triage proposed cards), as main's triageProposed:
    // one proposed triage per board, the conversation cap, a project, and cards in the plan column.
    'artifacts.triageProposed': ({ id, projectId }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'board') fail('invalid_input', `${a.meta.title} is a ${a.meta.kind}, not a kanban board.`);
      const running = liveConversations(id).find((x) => proposedTriages.has(x.id));
      if (running) fail('busy', `"${running.title}" is already triaging the proposed cards of ${a.meta.title}. Read its work, or end it in the Agent panel to start another.`);
      roomForConversation(id);
      const runIn = a.meta.projectId ?? projectId;
      if (!runIn) fail('needs_project', "The board's project is not open in oIDE.");
      const board = parseBoard(a.content);
      const column = boardPlanColumn(board);
      if (!column) return fail('conflict', 'This board has no column for proposed cards (every column is the queue or done). Add one, then triage.');
      const cards = board.cards.filter((c) => c.column === column.id).slice(0, 50);
      if (!cards.length) fail('conflict', `Nothing to triage in ${column.name}.`);
      const agentId = newId('a-triage');
      const now = Date.now();
      const summary = AgentSummary.parse({ id: agentId, projectId: runIn, title: boardTriageTitle(cards.length, 'proposed'), status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', artifactId: id, boardTriage: true, activity: ['Reading the proposed cards…'], contextUsed: 14_000, createdAt: now, updatedAt: now });
      proposedTriages.add(agentId);
      addConversation(id, agentId);
      putAgent(summary);
      ctx.addEvents?.(agentId, [{ type: 'user-text', text: `Triage the ${plural(cards.length, 'card')} in ${column.name} of ${a.meta.title}.` }]);
      setTimeout(() => {
        const cur = ctx.getAgent?.(agentId) ?? agentFor.get(agentId);
        if (!cur || artifacts.get(a.meta.id) !== a) return;
        const report = `Read ${plural(cards.length, 'proposed card')}: they say what to build. Approve the ones you want by moving them to the queue.`;
        ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: report }]);
        putAgent({ ...cur, status: 'ready-for-review', activity: [], lastMessage: report, updatedAt: Date.now() });
      }, 1500);
      return summary;
    },
    // Research with an agent (ADR 0056), as main's ResearchService: a doc marked `research`, filed where asked
    // (else beside `from`), and its research conversation, which a moment later writes a short report.
    'artifacts.startResearch': ({ projectId, question, title, location, folderId, from, context, attachments, mode, model, depth }) => {
      if (!projects.some((p) => p.id === projectId)) fail('not_found', `No project ${projectId}`);
      if (folderId) getFolder(folderId);
      const on = from ? getArt(from) : undefined;
      if (on?.meta.projectId && on.meta.projectId !== projectId) fail('invalid_input', `${on.meta.title} belongs to another project.`);
      for (const c of context) if (c.kind === 'artifact') getArt(c.id);
      const q = question.trim();
      const a = art(
        { id: newId('art-research'), title: title?.trim() || researchTitle(q), kind: 'doc', projectId, location, research: { question: q, ...(from ? { from } : {}) }, version: 1, updatedAt: 0 },
        researchSkeleton(q),
        [['user', 0, 'Created']],
      );
      artifacts.set(a.meta.id, a);
      const where = folderId ?? (from ? folderPlacement[from] : undefined);
      if (where) folderPlacement[a.meta.id] = where;
      ctx.emit('artifacts.changed', { id: a.meta.id });
      if (where) foldersChanged();
      const agentId = newId('a-research');
      const now = Date.now();
      const agent = AgentSummary.parse({
        id: agentId,
        projectId,
        title: researchTitle(q),
        status: 'running',
        mode: mode ?? 'auto',
        model: model?.model ?? 'opus',
        ...(model?.effort ? { effort: model.effort } : {}),
        workIn: 'artifact-folder',
        artifactId: a.meta.id,
        purpose: 'research',
        activity: ['Reading the question…'],
        contextUsed: 16_000,
        createdAt: now,
        updatedAt: now,
      });
      addConversation(a.meta.id, agentId);
      putAgent(agent);
      ctx.addEvents?.(agentId, [{ type: 'user-text', text: q, ...(attachments?.length ? { attachments } : {}) }]);
      setTimeout(() => {
        const cur = ctx.getAgent?.(agentId) ?? agentFor.get(agentId);
        if (!cur || artifacts.get(a.meta.id) !== a) return;
        const threads = depth === 'quick' ? 'one thread' : 'two threads in parallel, then a checking pass';
        ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: `I'll research this in ${threads}: how the project works today, and what others do.` }]);
        const set = { ...filesAt(a, a.meta.version) };
        const entry = set[a.meta.entry];
        if (entry?.encoding === 'utf8') {
          set[a.meta.entry] = { encoding: 'utf8', data: entry.data.replace('## Summary\n', '## Summary\n\nA first answer, from the project and two sources [S1] [S2]. (Simulated research.)\n') };
          set[RESEARCH_FILES.sources] = { encoding: 'utf8', data: '# Sources\n\n[S1] https://example.com/prior-art (prior art)\n\n[S2] README.md:1 (how the project works today)\n' };
          writeVersion(a, set, a.meta.entry, `agent:${agentId}`, 'Research report');
        }
        const report = 'The report has a first answer and its sources. Ask me what cards to create, or for a design or a doc.';
        ctx.addEvents?.(agentId, [{ type: 'assistant-text', text: report }]);
        putAgent({ ...(ctx.getAgent?.(agentId) ?? cur), status: 'ready-for-review', lastMessage: report, updatedAt: Date.now() });
      }, 1500);
      return { meta: a.meta, agent };
    },
    // As main: only a Read / read_file call of this agent, of an image file; the mock draws a labelled placeholder.
    'agents.readImage': ({ agentId, toolUseId }) => {
      const call = ctx.getEvents?.(agentId).find((e) => e.type === 'tool-use' && e.toolUseId === toolUseId);
      const input = call?.type === 'tool-use' && (call.name === 'Read' || call.name === 'read_file') ? (call.input as Record<string, unknown> | null) : undefined;
      const path = typeof input?.file_path === 'string' ? input.file_path : typeof input?.path === 'string' ? input.path : undefined;
      if (!path) fail('not_found', 'This agent made no such Read call.');
      if (!/\.(png|jpe?g|gif|webp)$/i.test(path!)) fail('invalid_input', 'This is not a PNG, JPEG, GIF or WebP image.');
      return mockReadImage(path!) ?? fail('not_found', 'This image is no longer available.');
    },
    'agents.capture': ({ agentId, id }) => {
      const data = captures.get(`${agentId}/${id}`) ?? fail('not_found', 'This screenshot is no longer available.');
      return { mediaType: 'image/png' as const, dataBase64: data, width: 390, height: 844 };
    },
    'artifacts.startAgent': ({ id, projectId, text, mode, model, strategy, provider, context }) => {
      const a = getArt(id);
      // As main (artifactAgentStrategy): the panel's preset wins over the model; subagents on Claude Code only.
      if (strategy && strategy.kind !== 'single' && provider && provider !== 'claude') fail('invalid_input', `${AGENT_PROVIDER_LABELS[provider]} runs one model: pick its model, not a preset with subagents.`);
      const lead = strategy?.lead ?? model;
      roomForConversation(id);
      const runIn = a.meta.projectId ?? projectId;
      if (!runIn) fail('needs_project', 'Pick the project whose settings the agent runs under.');
      // As main (ArtifactAgentService.startContext): titles from the store, its own artifact dropped,
      // another project's artifact or a repo artifact of an untrusted project refused.
      const attached: { id: string; title: string; kind: string }[] = [];
      for (const c of context ?? []) {
        if (c.kind !== 'artifact') fail('invalid_input', 'Attach artifacts only: give files as attachments, and links in the message.');
        if (c.id === id || attached.some((x) => x.id === c.id)) continue;
        const m = getArt(c.id).meta;
        if (m.projectId && m.projectId !== runIn) fail('invalid_input', `${m.title} belongs to another project: attach artifacts of this project only.`);
        if (m.location === 'repo' && m.projectId && !projects.find((x) => x.id === m.projectId)?.trusted) fail('invalid_input', `${m.title} is in a project you have not trusted yet: trust the project to attach it.`);
        attached.push({ id: m.id, title: m.title, kind: m.kind });
      }
      const agentId = newId('a-artifact');
      const now = Date.now();
      // As main (artifactAgentTitle): the first line of the first message, at most 60 characters.
      const first = (text.split(/\r?\n/).find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim();
      const summary = AgentSummary.parse({
        id: agentId,
        projectId: runIn,
        title: first ? (first.length > 60 ? `${first.slice(0, 59)}…` : first) : `Edit ${a.meta.title}`,
        status: 'running',
        mode: mode ?? 'acceptEdits',
        model: lead?.model ?? 'opus',
        ...(lead?.effort ? { effort: lead.effort } : {}),
        workIn: 'artifact-folder',
        artifactId: id,
        activity: ['Reading the artifact…'],
        contextUsed: 18_000,
        createdAt: now,
        updatedAt: now,
      });
      addConversation(id, agentId);
      putAgent(summary);
      // As agent-core's describeContext: the attached artifacts follow the message.
      const lines = attached.map((x) =>
        x.kind === 'board'
          ? `- oIDE kanban board "${x.title}" (id ${x.id}): read it with the mcp__oide__board_read tool using {"id":"${x.id}"} and change it with mcp__oide__board_update.`
          : `- oIDE artifact "${x.title}" (id ${x.id}): read it with the mcp__oide__artifacts_read tool using {"id":"${x.id}"} and update it with mcp__oide__artifacts_write.`,
      );
      const firstMessage = lines.length ? [text, ['Context for this task:', ...lines].join('\n')].join('\n\n') : text;
      ctx.addEvents?.(agentId, [{ type: 'user-text', text: firstMessage }]);
      runArtifactAgent(a, agentId, text);
      return summary;
    },
    /* ---- artifacts */
    'artifacts.list': ({ projectId, kind }) =>
      [...artifacts.values()].map((a) => a.meta).filter((m) => (!projectId || m.projectId === projectId) && (!kind || m.kind === kind)).sort((a, b) => b.updatedAt - a.updatedAt),
    'artifacts.get': ({ id }) => {
      const a = getArt(id);
      return { meta: a.meta, content: a.content, uses: uses.filter((u) => u.artifactId === id).sort((x, y) => y.ts - x.ts), versions: a.versions };
    },
    // Review › The card: as main, for an agent Autopilot started (the mock links no others).
    'review.card': ({ agentId }) => {
      const own = ctx.getAgent?.(agentId)?.autopilot;
      if (!own) return null;
      const a = artifacts.get(own.boardId);
      const card = a && parseBoard(a.content).cards.find((c) => c.id === own.cardId);
      if (!card) return { status: 'deleted' as const, boardId: own.boardId, ...(own.cardTitle ? { title: own.cardTitle } : {}) };
      return { status: 'available' as const, boardId: own.boardId, cardId: card.id, title: card.title, criteria: acceptanceCriteria(card.body) };
    },
    'artifacts.designPlanned': ({ id }) => {
      if (getArt(id).meta.kind !== 'design') fail('invalid_input', 'Not a design.');
      return designPlans.get(id) ?? null;
    },
    // The counts as main has them; the text is a short stand-in (the browser mock keeps no line diffs).
    'artifacts.designChanges': ({ id, from, to }) => {
      const a = getArt(id);
      const upTo = to ?? a.meta.version;
      if (a.meta.kind !== 'design') fail('invalid_input', 'Not a design.');
      if (from >= upTo || !a.versions.some((v) => v.version === from) || upTo > a.meta.version) fail('invalid_input', `Pick a kept version before v${upTo}.`);
      const before = filesAt(a, from);
      const after = filesAt(a, upTo);
      const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
      const files = [...paths].filter((p) => before[p]?.data !== after[p]?.data).length;
      const versions = a.versions.filter((v) => v.version > from && v.version <= upTo).length;
      return { from, to: upTo, versions, files, added: files * 3, removed: files, text: `# What changed in ${a.meta.title} from v${from} to v${upTo}`, cut: false };
    },
    // No snapshots in the browser mock: designs keep their placeholder; docs send their start only.
    'artifacts.thumbnail': ({ id }) => {
      const a = getArt(id);
      if (a.meta.kind === 'design' || a.meta.version === 0) return { type: 'none' as const };
      const truncated = a.meta.kind === 'doc' && a.content.length > 6144;
      return { type: 'text' as const, content: truncated ? a.content.slice(0, 6144) : a.content, truncated, version: a.meta.version };
    },
    // No hidden window or native dialogs in the browser mock: a design export takes a moment and answers
    // as if the user had picked the Downloads folder, so the progress and done toasts can be seen
    // (`?exportDelay=<ms>`, default 1200, for dev screenshots of either).
    'artifacts.export': async ({ id, format, page, scale }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'design') return fail('invalid_input', 'Only designs can be exported.');
      const delay = Number(typeof location !== 'undefined' ? (new URLSearchParams(location.search).get('exportDelay') ?? 1200) : 0);
      await new Promise((r) => setTimeout(r, Number.isFinite(delay) ? Math.min(delay, 30_000) : 1200));
      if (format === 'clipboard') return { status: 'copied' as const };
      const variant = page ? /^variants\/([^/]+)\//.exec(page)?.[1] ?? page.split('/').pop()!.replace(/\.[^.]+$/, '') : '';
      const base = `${a.meta.slug}${variant ? `-${variant}` : ''}`;
      if (format === 'files') return { status: 'saved' as const, name: a.meta.slug, path: `/Users/you/Downloads/${a.meta.slug}`, files: a.meta.fileCount ?? 1 };
      const name = `${base}${scale === 2 ? '@2x' : ''}.${format}`;
      return { status: 'saved' as const, name, path: `/Users/you/Downloads/${name}` };
    },
    'artifacts.revealExport': ({ path }) => {
      ctx.emit('notify', { level: 'info', message: `Would show ${path} in its folder.` });
      return { ok: true as const };
    },
    'artifacts.designCards': ({ id }) => {
      getArt(id);
      const out: DesignCardLink[] = [];
      for (const a of artifacts.values()) {
        if (a.meta.kind !== 'board' || a.meta.version === 0) continue;
        try {
          const board = parseBoard(a.content);
          for (const c of board.cards) if (c.designs?.includes(id)) out.push({ boardId: a.meta.id, boardTitle: a.meta.title, cardId: c.id, cardTitle: c.title, ...cardColumnState(board, c) });
        } catch {
          // not a board that reads
        }
      }
      return { cards: out.slice(0, 50), total: out.length, done: out.filter((c) => c.done).length };
    },
    'artifacts.uses': ({ ids }) => Object.fromEntries(ids.map((id) => [id, uses.filter((u) => u.artifactId === id)])),
    'artifacts.readVersion': ({ id, version: v }) => {
      const a = getArt(id);
      return { content: a.snapshots[v] ?? fail('not_found', `No version ${v}`) };
    },
    'artifacts.save': ({ id, content, note, baseVersion }) => {
      const a = getArt(id);
      if (baseVersion !== undefined && baseVersion !== a.meta.version) fail('conflict', `${a.meta.title} changed since you opened it (now v${a.meta.version}).`);
      if (a.meta.kind === 'whiteboard') {
        try {
          if (typeof JSON.parse(content) !== 'object') throw new Error();
        } catch {
          fail('invalid_input', 'A whiteboard must be a JSON object');
        }
      }
      if (a.meta.kind === 'design' && !isDesignContent(content)) fail('invalid_input', "A design must be an HTML page or a React component.");
      const next = a.meta.version + 1;
      a.content = content;
      a.snapshots[next] = content;
      a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author: 'user', note }), ...a.versions];
      if (a.fileSets) {
        // Several files: only the entry changes.
        a.fileSets[next] = { ...filesAt(a, a.meta.version), [a.meta.entry]: { encoding: 'utf8', data: content } };
        a.meta = { ...a.meta, version: next, updatedAt: Date.now(), brokenImport: undefined };
      } else {
        // The entry file follows the content (index.html or App.jsx); real content clears brokenImport.
        a.meta = { ...a.meta, version: next, updatedAt: Date.now(), entry: entryFor(a.meta.kind, content), brokenImport: isBroken(a.meta.importedFrom, content) || undefined };
      }
      ctx.emit('artifacts.changed', { id, change: 'saved', version: next, author: 'user' });
      return a.meta;
    },
    'artifacts.rename': ({ id, title }) => {
      const a = getArt(id);
      a.meta = { ...a.meta, title, updatedAt: Date.now() };
      ctx.emit('artifacts.changed', { id, change: 'renamed', version: a.meta.version });
      return a.meta;
    },
    // As main (handlers/artifacts.ts): repo needs a project, nothing moves while a retrieval or one of its agents works.
    'artifacts.move': ({ id, location, projectId }) => {
      if (projectId && !projects.some((p) => p.id === projectId)) fail('not_found', `Unknown project ${projectId}`);
      const a = getArt(id);
      const pid = a.meta.projectId ?? projectId;
      if (location === 'repo' && !pid) fail('invalid_input', 'Repo artifacts need a project: pick the project whose repository it moves into.');
      if (a.meta.retrieval?.status === 'retrieving') fail('busy', `${a.meta.title} is being retrieved. Move it once the retrieval ends.`);
      const working = liveConversations(id).find((x) => x.status === 'queued' || x.status === 'starting' || x.status === 'running' || x.status === 'needs-permission');
      if (working) fail('busy', `${working.title} is still working on this artifact. Move it once its turn ends.`);
      if (location === a.meta.location) fail('invalid_input', `${a.meta.title} is already ${location === 'repo' ? "in the project's repository" : 'Personal'}.`);
      a.meta = { ...a.meta, location, ...(pid ? { projectId: pid } : {}), updatedAt: Date.now() };
      ctx.emit('artifacts.changed', { id, change: 'moved', version: a.meta.version });
      return a.meta;
    },
    'artifacts.designRules': ({ id }) => {
      const a = getArt(id);
      const projectDefault = a.meta.kind === 'design' && a.meta.projectId ? projectDesignRules.get(a.meta.projectId) : undefined;
      const own = a.meta.kind === 'design' ? a.meta.designRules : undefined;
      const eff = a.meta.kind === 'design' ? effectiveDesignRules(own, projectDefault) : undefined;
      return {
        hasProject: !!a.meta.projectId,
        ...(own ? { own } : {}),
        ...(projectDefault ? { projectDefault } : {}),
        ...(eff ? { effective: { ...eff, label: rulesLabel(eff.rules) } } : {}),
      };
    },
    'artifacts.setDesignRules': ({ id, rules }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'design') fail('invalid_input', 'Only designs have design rules.');
      if (rules?.source === 'project_file' && !MOCK_MARKDOWN.includes(rules.path)) fail('invalid_input', `"${rules.path}" is not a file in the project.`);
      const { designRules: _old, ...rest } = a.meta;
      void _old;
      a.meta = { ...rest, ...(rules ? { designRules: rules } : {}), updatedAt: Date.now() };
      ctx.emit('artifacts.changed', { id, change: 'settings', version: a.meta.version });
      return a.meta;
    },
    'artifacts.designRulesOptions': ({ projectId, repoOnly }) => ({
      docs: [...artifacts.values()].filter((x) => x.meta.kind === 'doc' && (!repoOnly || (x.meta.location === 'repo' && x.meta.projectId === projectId))).map((x) => ({ id: x.meta.id, title: x.meta.title })),
      files: projectId ? [...MOCK_MARKDOWN] : [],
      truncated: false,
      ...(projectId ? { projectTrusted: projects.find((x) => x.id === projectId)?.trusted ?? false } : {}),
    }),
    'artifacts.boardApply': ({ id, ops, seen, images }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'board') fail('invalid_input', `${a.meta.title} is not a board.`);
      let out: ReturnType<typeof applyBoardOps>;
      const before = parseBoard(a.content);
      try {
        out = applyBoardOps(before, ops, { author: 'user' });
      } catch (err) {
        fail('invalid_input', err instanceof BoardOpError ? err.message : String(err));
      }
      const next = a.meta.version + 1;
      if (images?.length) a.images = { ...a.images, ...Object.fromEntries(images.map((i) => [i.path, i.data])) };
      a.content = serializeBoard(out!.board);
      a.snapshots[next] = a.content;
      a.versions = [ArtifactVersion.parse({ version: next, ts: Date.now(), author: 'user', note: 'Edited the board' }), ...a.versions];
      a.meta = { ...a.meta, version: next, updatedAt: Date.now() };
      // Like main (ADR 0037): approvals of cards that left the queue go; cards the user put there are approved.
      const queue = resolveRoles(out!.board).queue;
      const recs = boardApprovals.get(id) ?? {};
      for (const [cardId, r] of Object.entries(recs)) {
        const card = out!.board.cards.find((c) => c.id === cardId);
        if (!card || card.column !== r.columnId || r.columnId !== queue || out!.moves.some((m) => m.cardId === cardId && m.from === r.columnId)) delete recs[cardId];
      }
      const approved = queue
        ? [...new Set(out!.moves.filter((m) => m.to === queue).map((m) => m.cardId))].filter((cid) => {
            if (out!.board.cards.find((c) => c.id === cid)?.column !== queue) return false;
            const was = before.cards.find((c) => c.id === cid);
            return was ? seen?.[cid] === cardContentHash(was) : true;
          })
        : [];
      for (const cid of approved) {
        const card = out!.board.cards.find((c) => c.id === cid)!;
        recs[cid] = { columnId: queue!, content: cardApprovalContent(card), at: Date.now(), approvedVersion: next, approvedHash: cardContentHash(card) };
      }
      boardApprovals.set(id, recs);
      ctx.emit('artifacts.changed', { id, change: 'saved', version: next, author: 'user' });
      return { meta: a.meta, board: out!.board, results: out!.results, ...(approved.length ? { approved } : {}) };
    },
    'artifacts.folders': () => ({ folders: artifactFolders.map((f) => ({ ...f })), placement: { ...folderPlacement } }),
    'artifacts.folderCreate': ({ name, parentId }) => {
      if (parentId) getFolder(parentId);
      let unique = name;
      for (let n = 2; siblingTaken(parentId, unique); n++) unique = `${name} ${n}`;
      const made = folderAt(`fold-${Date.now().toString(36)}`, unique, parentId);
      artifactFolders.push(made);
      foldersChanged();
      return made;
    },
    'artifacts.folderRename': ({ id, name }) => {
      const f = getFolder(id);
      if (siblingTaken(f.parentId, name, id)) fail('conflict', `There is already a folder named "${name}" here.`);
      f.name = name;
      foldersChanged();
      return { ...f };
    },
    'artifacts.place': ({ ids, folderId }) => {
      if (folderId) getFolder(folderId);
      for (const id of ids) {
        getArt(id);
        if (folderId) folderPlacement[id] = folderId;
        else delete folderPlacement[id];
      }
      foldersChanged();
      return { ok: true as const };
    },
    'artifacts.pins': ({ id }) => {
      getArt(id);
      return { pins: artifactPins.get(id) ?? [] };
    },
    'artifacts.setPins': ({ id, pins }) => {
      getArt(id);
      if (pins.length) artifactPins.set(id, pins);
      else artifactPins.delete(id);
      return { ok: true as const };
    },
    'artifacts.boardApprovals': ({ id }) => {
      const a = getArt(id);
      if (a.meta.kind !== 'board') fail('invalid_input', 'Only kanban boards have card approvals.');
      const b = parseBoard(a.content);
      const queue = resolveRoles(b).queue;
      if (id === TRIAGE_BOARD) seedTriage();
      const cards: Record<string, { at: number; state: 'approved' | 'changed'; approvedVersion?: number; approvedHash?: string; triage?: MockTriage }> = {};
      for (const [cardId, r] of Object.entries(boardApprovals.get(id) ?? {})) {
        const card = b.cards.find((c) => c.id === cardId);
        if (card && queue && card.column === queue && r.columnId === queue) cards[cardId] = { at: r.at, state: r.content === cardApprovalContent(card) ? 'approved' : 'changed', ...(r.approvedVersion !== undefined && r.approvedHash ? { approvedVersion: r.approvedVersion, approvedHash: r.approvedHash } : {}), ...(r.triage ? { triage: r.triage } : {}) };
      }
      return { cards };
    },
    'artifacts.boardApprove': ({ id, cardId, seen, ready }) => {
      const a = getArt(id);
      const b = parseBoard(a.content);
      const card = b.cards.find((c) => c.id === cardId);
      const queue = resolveRoles(b).queue;
      if (!card || !queue || card.column !== queue) fail('invalid_input', 'Only a card in the queue column can be approved.');
      if (seen !== cardContentHash(card!)) fail('conflict', 'The card changed while you were reading it. Read it again, then approve.');
      const at = Date.now();
      // Approve as it is (ADR 0057): the person's own verdict ready, measured from this version.
      const triage = ready ? { triage: { at, verdict: 'ready' as const, approvedVersion: a.meta.version } } : {};
      boardApprovals.set(id, { ...(boardApprovals.get(id) ?? {}), [cardId]: { columnId: queue!, content: cardApprovalContent(card!), at, approvedVersion: a.meta.version, approvedHash: seen, ...triage } });
      ctx.emit('artifacts.changed', { id, change: 'approval' });
      if (id === TRIAGE_BOARD) ctx.autopilotChanged?.();
      return { at };
    },
    'artifacts.create': ({ title, kind, projectId, location, content }) => {
      if (location === 'repo' && !projectId) fail('invalid_input', 'A repo artifact needs a project');
      const initial =
        content ??
        (kind === 'design'
          ? `<!doctype html>\n<html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1></body></html>`
          : kind === 'doc'
            ? `---\ntitle: ${title}\nkind: doc\n---\n\n# ${title}\n`
            : kind === 'board'
              ? serializeBoard(defaultBoard())
              : board([]));
      const a = art({ id: newId('art'), title, kind, projectId, location: location ?? 'app-data', version: 1, updatedAt: 0 }, initial, [['user', 0, 'Created']]);
      artifacts.set(a.meta.id, a);
      ctx.emit('artifacts.changed', { id: a.meta.id });
      return a.meta;
    },
    'artifacts.import': ({ url, content: pasted, filePath, title, kind, projectId, location }) => {
      // Same rules as the store: nothing is created without the artifact's real content.
      if (url) {
        const info = classifyDesignLink(url);
        if (!info.ok) fail('invalid_input', info.reason);
      }
      if (filePath && pasted !== undefined) fail('invalid_input', 'Paste the content or pick a file, not both.');
      let k: ArtifactKind;
      let t = title;
      let content: string;
      if (filePath) {
        const name = filePath.split(/[\\/]/).pop() ?? 'file';
        k = kind ?? (/\.(html?|jsx|tsx|svg)$/i.test(name) ? 'design' : /\.(excalidraw|json)$/i.test(name) ? 'whiteboard' : 'doc');
        t ??= name.replace(/\.[^.]+$/, '');
        content = k === 'doc' ? `# ${t}\n\nImported from ${name}.\n` : k === 'design' ? (/\.(jsx|tsx)$/i.test(name) ? REACT_DESIGN : DESIGN_HTML) : LIFECYCLE_BOARD;
      } else {
        const text = pasted?.trim() ? pasted : undefined;
        if (!url || text === undefined) return fail('invalid_input', IMPORT_NEEDS_CONTENT);
        if (isImportStubContent(text)) fail('invalid_input', "That's the placeholder older versions stored, not the artifact. Paste its real code.");
        k = kind ?? inferKindFromContent(text);
        if (k === 'design' && !isDesignContent(text)) fail('invalid_input', "This isn't an HTML page or a React component, so it can't be a design.");
        t ??= titleFromContent(k, text) ?? 'Imported from claude.ai';
        content = text;
      }
      const a = art({ id: newId('art'), title: t!, kind: k, projectId, location: location ?? 'app-data', importedFrom: url, version: 1, updatedAt: 0 }, content, [['user', 0, url ? 'Imported from claude.ai' : 'Imported from a file']]);
      artifacts.set(a.meta.id, a);
      ctx.emit('artifacts.changed', { id: a.meta.id });
      return a.meta;
    },
    'artifacts.delete': ({ id }) => {
      artifacts.delete(id);
      artifactPins.delete(id);
      uses = uses.filter((u) => u.artifactId !== id);
      ctx.emit('artifacts.changed', { id, change: 'deleted' });
      return { ok: true as const };
    },
    'artifacts.files': ({ id, version: v }) => {
      const a = getArt(id);
      const set = filesAt(a, v ?? a.meta.version);
      return Object.entries(set).map(([path, c]) => ({ path, size: fileSize(c), text: c.encoding === 'utf8' }));
    },
    'artifacts.readFile': ({ id, path, version: v }) => {
      const a = getArt(id);
      const image = a.images?.[path];
      if (image) return { encoding: 'base64' as const, data: image };
      return filesAt(a, v ?? a.meta.version)[path] ?? fail('not_found', `No file ${path} in v${v ?? a.meta.version}`);
    },
    'artifacts.restore': ({ id, version, baseVersion }) => {
      const a = getArt(id);
      if (baseVersion !== undefined && baseVersion !== a.meta.version) fail('conflict', `${a.meta.title} changed since you opened it (now v${a.meta.version}).`);
      if (version > a.meta.version || a.snapshots[version] === undefined) fail('invalid_input', `${a.meta.title} has no v${version}.`);
      // Every file of that version comes back; a single-file artifact's entry follows its content.
      const set = { ...filesAt(a, version) };
      const entry = a.fileSets ? (a.entries?.[version] && set[a.entries[version]!] ? a.entries[version]! : set[a.meta.entry] ? a.meta.entry : (Object.keys(set)[0] ?? a.meta.entry)) : entryFor(a.meta.kind, a.snapshots[version]!);
      if (!a.fileSets) {
        const only = set[a.meta.entry];
        delete set[a.meta.entry];
        if (only) set[entry] = only;
      }
      writeVersion(a, set, entry, 'user', `Restored v${version}`);
      return a.meta;
    },
    'artifacts.writeFiles': ({ id, files, deletes, entry, note, baseVersion }) => {
      const a = getArt(id);
      if (baseVersion !== undefined && baseVersion !== a.meta.version) fail('conflict', `${a.meta.title} changed since you opened it (now v${a.meta.version}).`);
      const set = { ...filesAt(a, a.meta.version) };
      for (const d of deletes) delete set[d];
      for (const f of files) set[f.path] = { encoding: f.encoding, data: f.data };
      const nextEntry = entry ?? a.meta.entry;
      if (!set[nextEntry]) fail('invalid_input', `${nextEntry} is not a file of this artifact.`);
      writeVersion(a, set, nextEntry, 'user', note ?? 'Edited by you');
      return a.meta;
    },
    'artifacts.importFiles': ({ filePaths, folderPath, uploads, entry, url, title, kind, projectId, location }) => {
      if (url) {
        const info = classifyDesignLink(url);
        if (!info.ok) fail('invalid_input', info.reason);
      }
      if (location === 'repo' && !projectId) fail('invalid_input', 'A repo artifact needs a project');
      // The mock has no disk: a folder is the sample site, files get sample content by their type.
      const set: Record<string, ArtifactFileContent> = folderPath ? { ...SITE_FILES } : {};
      for (const fp of filePaths) {
        const name = fp.split(/[\\/]/).pop() ?? 'file';
        set[name] = sampleFile(name);
      }
      for (const f of uploads ?? []) set[f.name] = { encoding: 'base64', data: f.dataBase64 };
      const names = Object.keys(set);
      const k: ArtifactKind = kind ?? (names.some((n) => /\.(html?|jsx|tsx|svg|css)$/i.test(n)) ? 'design' : names.some((n) => /\.excalidraw$/i.test(n)) ? 'whiteboard' : names.every((n) => /\.(png|jpe?g|gif|webp)$/i.test(n)) ? 'design' : 'doc');
      const pick = entry ?? names.find((n) => /^index\.html?$/i.test(n)) ?? names.find((n) => (k === 'design' ? /\.(html?|jsx|tsx)$/i : k === 'doc' ? /\.md$/i : /\.excalidraw$/i).test(n)) ?? names[0]!;
      if (!set[pick]) fail('invalid_input', `${pick} is not one of the files.`);
      const t = title ?? (folderPath ? (folderPath.split(/[\\/]/).pop() ?? 'Imported files') : pick.replace(/\.[^.]+$/, ''));
      const a = multiArt({ id: newId('art'), title: t, kind: k, projectId, location: location ?? 'app-data', importedFrom: url, version: 1, updatedAt: 0 }, set, pick, [['user', 0, 'Imported from files']]);
      artifacts.set(a.meta.id, a);
      ctx.emit('artifacts.changed', { id: a.meta.id, change: 'created' });
      return a.meta;
    },
    // The browser mock has a Figma connector (main asks the user's CLI: `claude mcp list`).
    'artifacts.figmaConnector': () => ({ state: 'connected' as const, server: 'claude.ai Figma' }),
    'artifacts.importLink': ({ url, title, kind, projectId, location }) => {
      const info = classifyDesignLink(url);
      if (!info.ok) fail('invalid_input', info.reason);
      if (!projects.some((p) => p.id === projectId)) fail('not_found', `No project ${projectId}`);
      const fallback = info.ok && info.source === 'figma' ? 'Imported from Figma' : info.ok && info.type === 'design' ? 'Claude Design project' : 'claude.ai artifact';
      const a = pendingArt(
        { id: newId('art'), title: title ?? fallback, kind: info.ok && info.source === 'figma' ? 'design' : (kind ?? 'design'), projectId, location, importedFrom: info.ok ? info.url : url },
        { status: 'retrieving', trigger: 'import', startedAt: Date.now() },
      );
      artifacts.set(a.meta.id, a);
      startRetrieval(a, projectId, 'import', !title);
      ctx.emit('artifacts.changed', { id: a.meta.id, change: 'created' });
      return a.meta;
    },
    'artifacts.refresh': ({ id, projectId }) => {
      const a = getArt(id);
      if (a.meta.retrieval?.status === 'retrieving') fail('busy', 'An agent is already retrieving it.');
      if (!a.meta.importedFrom || !classifyDesignLink(a.meta.importedFrom).ok) fail('invalid_input', 'This artifact has no claude.ai or Figma link to retrieve.');
      const runIn = a.meta.projectId ?? projectId;
      if (!runIn) fail('needs_project', 'Pick a project for the retrieval agent to run in.');
      startRetrieval(a, runIn!, a.meta.retrieval?.status === 'failed' ? 'retry' : a.meta.version === 0 || a.meta.brokenImport ? 'import' : 'update', false);
      ctx.emit('artifacts.changed', { id, change: 'retrieval', version: a.meta.version });
      return a.meta;
    },
    // Repo artifacts: the versions since the last commit count as one changed file each.
    'artifacts.repoState': ({ id }) => mockRepoState(getArt(id).meta),
    'artifacts.commit': ({ id, message }) => {
      const meta = getArt(id).meta;
      const state = mockRepoState(meta);
      if (!state.committable) fail('conflict', state.reason ?? 'This artifact is not in a git repository.');
      if (!state.changes) fail('conflict', `${meta.title} has no uncommitted changes.`);
      committedVersion.set(id, meta.version);
      const commit = { sha: Math.random().toString(16).slice(2, 9), message: message ?? `Update the ${meta.title} artifact`, author: 'You', ts: Date.now() };
      return { commit, state: mockRepoState(meta) };
    },
    'artifacts.cancelRetrieval': ({ id }) => {
      const a = getArt(id);
      const r = a.meta.retrieval;
      if (r?.status !== 'retrieving') fail('invalid_input', 'No retrieval is running.');
      finishRetrieval(a, { ok: false, error: 'Cancelled.' });
      return a.meta;
    },
    'dialog.pickArtifactFiles': ({ folder }) =>
      folder ? ['/Users/you/Downloads/oide-site'] : ['/Users/you/Downloads/oide-site/index.html', '/Users/you/Downloads/oide-site/pricing.html', '/Users/you/Downloads/oide-site/site.css', '/Users/you/Downloads/oide-site/hero.png'],
    'dialog.pickFile': () => '/Users/you/Downloads/pricing-page.html',
    'dialog.pickCli': () => '/usr/local/bin/claude',

    /* ---- marketplace */
    'extensions.index': () => marketplaceEntries,
    'extensions.installed': () => installed,
    'extensions.enabledFor': ({ projectId }) =>
      installed
        .filter((e) => !e.disabledProjects.includes(projectId) && (e.enabledGlobally || e.enabledProjects.includes(projectId) || !!MOCK_TEAM_EXTENSIONS[projectId]?.includes(e.name)))
        .map((e) => e.id),
    'extensions.statuses': () => {
      const list = extensionStatuses;
      extensionStatuses = list.map((x) => ({ ...x, unseen: undefined }));
      return list;
    },
    'extensions.runStatusAction': () => ({ message: 'Started again' }),
    'extensions.install': ({ name, version: v }) => {
      const entry = marketplaceEntries.find((e) => e.name === name) ?? fail('not_found', `No extension ${name} in the index`);
      if (entry.source === 'builtin') fail('invalid_input', 'Built-in extensions ship with oIDE');
      const idx = v ? entry.versions.findIndex((x) => x.version === v) : 0;
      const rec = installedFrom(name, { versionIndex: Math.max(0, idx), enabledGlobally: true });
      installed = [...installed.filter((e) => e.name !== name), rec];
      changedExt();
      return rec;
    },
    'extensions.uninstall': ({ id }) => {
      const rec = installed.find((e) => e.id === id) ?? fail('not_found', 'Not installed');
      if (rec.source === 'builtin') fail('invalid_input', 'Built-in extensions cannot be removed');
      installed = installed.filter((e) => e.id !== id);
      changedExt();
      return { ok: true as const };
    },
    'extensions.setEnabled': ({ id, projectId, enabled }) => {
      const rec = installed.find((e) => e.id === id) ?? fail('not_found', 'Not installed');
      let next: InstalledExtension;
      if (!projectId) next = { ...rec, enabledGlobally: enabled, disabledProjects: enabled ? rec.disabledProjects : [] };
      else if (enabled) next = { ...rec, enabledProjects: [...new Set([...rec.enabledProjects, projectId])], disabledProjects: rec.disabledProjects.filter((p) => p !== projectId) };
      else next = { ...rec, enabledProjects: rec.enabledProjects.filter((p) => p !== projectId), disabledProjects: [...new Set([...rec.disabledProjects, projectId])] };
      installed = installed.map((e) => (e.id === id ? next : e));
      changedExt();
      return next;
    },
    'extensions.setToolEnabled': ({ id, tool, server, enabled }) => {
      const rec = installed.find((e) => e.id === id) ?? fail('not_found', 'Not installed');
      const clean = (x: string) => x.replace(/[^A-Za-z0-9_-]/g, '_');
      const srv = server ?? Object.entries(rec.manifest.oide.mcpServers).find(([, d]) => tool in d.tools)?.[0] ?? '';
      const name = tool.startsWith('mcp__') ? tool : `mcp__${clean(srv)}__${clean(tool)}`;
      const next = { ...rec, disabledTools: enabled ? rec.disabledTools.filter((t) => t !== name) : [...new Set([...rec.disabledTools, name])] };
      installed = installed.map((e) => (e.id === id ? next : e));
      changedExt();
      return next;
    },
    'extensions.updates': () =>
      installed.flatMap((rec) => {
        const entry = marketplaceEntries.find((e) => e.name === rec.name);
        const latest = entry?.versions[0];
        if (!entry || entry.source === 'builtin' || !latest || latest.version === rec.version) return [];
        const cur = entry.versions.find((v) => v.version === rec.version);
        const addedTools = latest.tools.filter((t) => !cur?.tools.some((c) => c.name === t.name)).map((t) => t.name);
        const addedCapabilities = (latest.capabilities?.network ?? []).filter((n) => !(cur?.capabilities?.network ?? []).includes(n)).map((n) => `network: ${n}`);
        return [{ id: rec.id, name: rec.name, from: rec.version, to: latest.version, needsConsent: addedTools.length > 0 || addedCapabilities.length > 0, addedTools, addedCapabilities }];
      }),
    'extensions.update': ({ id, consent }) => {
      const rec = installed.find((e) => e.id === id) ?? fail('not_found', 'Not installed');
      const entry = marketplaceEntries.find((e) => e.name === rec.name) ?? fail('not_found', 'Not in the index');
      const latest = entry.versions[0]!;
      const cur = entry.versions.find((v) => v.version === rec.version);
      const grows = latest.tools.some((t) => !cur?.tools.some((c) => c.name === t.name));
      if (grows && !consent) fail('consent_required', 'This update adds tools or capabilities');
      const next = { ...rec, version: latest.version, manifest: manifestFor(entry, latest) };
      installed = installed.map((e) => (e.id === id ? next : e));
      changedExt();
      return next;
    },
    'extensions.addFromFolder': ({ devMode }) => {
      const rec = InstalledExtension.parse({
        id: newId('ext-folder'),
        name: 'my-linter-tools',
        version: '0.0.1',
        displayName: 'My linter tools',
        source: 'folder',
        path: '/Users/you/code/my-linter-tools',
        devMode,
        reviewed: false,
        manifest: ExtensionManifest.parse({
          name: 'my-linter-tools',
          version: '0.0.1',
          description: 'Runs the project linter and reports problems to agents.',
          oide: { engine: '^1.0.0', displayName: 'My linter tools', publisher: 'you', categories: ['agent-tools'], mcpServers: { lint: { command: 'node', args: ['dist/server.js'], tools: { 'lint.run': { risk: 'read', description: 'Run the linter' }, 'lint.fix': { risk: 'ask', description: 'Apply autofixes' } } } }, capabilities: { spawn: true, network: [], fs: [] } },
        }),
      });
      installed = [...installed, rec];
      changedExt();
      return rec;
    },
    'extensions.addFromGit': ({ url }) => {
      const repo = url.replace(/\.git$/, '').split('/').pop() ?? 'extension';
      const rec = InstalledExtension.parse({
        id: newId('ext-git'),
        name: repo.toLowerCase(),
        version: '0.1.0',
        displayName: repo,
        source: 'git',
        path: `/mock/extensions/${repo}`,
        reviewed: false,
        manifest: ExtensionManifest.parse({ name: repo.toLowerCase().replace(/[^a-z0-9-]/g, '-'), version: '0.1.0', oide: { engine: '^1.0.0', displayName: repo, mcpServers: { [repo.replace(/[^A-Za-z0-9_-]/g, '-')]: { command: 'node', args: ['dist/index.js'], tools: { 'repo.search': { risk: 'read' } } } } } }),
      });
      installed = [...installed, rec];
      changedExt();
      return rec;
    },

    /* ---- custom tools */
    'custom.list': () => custom,
    'custom.probeUrl': ({ url }) => {
      if (/fail|unreachable/.test(url)) return { reached: false, needsAuth: false, tools: [], error: 'Could not connect: ECONNREFUSED' };
      const host = new URL(url).hostname;
      const isMetrics = host === 'mcp.example.com';
      return {
        reached: true,
        transport: 'Streamable HTTP',
        serverName: isMetrics ? 'Metrics API' : host.split('.')[1] ?? host,
        serverVersion: isMetrics ? '2.3' : '1.0',
        serverInfo: isMetrics ? 'Metrics API v2.3' : `${host} v1.0`,
        needsAuth: isMetrics,
        tools: URL_TOOLS.map(([name, description, readOnlyHint, destructiveHint]) => ({ name, description, readOnlyHint, destructiveHint })),
      };
    },
    'custom.probeCommand': ({ command, args }) => {
      if (!command.trim()) return { started: false, tools: [], error: 'Enter a command' };
      if (/fail/.test([command, ...args].join(' '))) return { started: false, tools: [], error: 'The process exited with code 1 before listing tools' };
      return {
        started: true,
        tools: [
          { name: 'search.query', description: 'Search the indexed files', readOnlyHint: true },
          { name: 'search.reindex', description: 'Rebuild the index', destructiveHint: true },
        ],
      };
    },
    'custom.scanImports': () => SCAN.map((s) => ({ ...s, config: {}, alreadyAdded: s.name === 'playwright' || custom.some((c) => c.name === s.name) })),
    'custom.importSelected': ({ items, savedTo, projects, allProjects }) => {
      const out = items.map((it) => {
        const s = SCAN.find((x) => x.name === it.name && x.file === it.file) ?? fail('not_found', `Not found: ${it.name}`);
        return CustomServer.parse({
          id: newId('custom'),
          name: s.name,
          route: 'import',
          transport: s.kind === 'http' ? { kind: 'http', url: s.display, auth: 'none' } : { kind: 'stdio', command: s.display.split(' ')[0], args: s.display.split(' ').slice(1), envKeys: [] },
          tools: [
            { name: `${s.name}.read`, risk: 'read', description: 'Read data' },
            { name: `${s.name}.write`, risk: 'ask', description: 'Change data' },
          ],
          projects,
          allProjects,
          savedTo,
        });
      });
      custom = [...custom, ...out];
      return out;
    },
    'custom.tokens': () => ({ place: 'keychain' as const, inVault: [] }),
    'custom.save': ({ server }) => {
      custom = custom.some((c) => c.id === server.id) ? custom.map((c) => (c.id === server.id ? server : c)) : [...custom, server];
      return server;
    },
    'custom.remove': ({ id }) => {
      custom = custom.filter((c) => c.id !== id);
      return { ok: true as const };
    },
    'custom.authorize': async ({ id }) => {
      await new Promise((r) => setTimeout(r, 600));
      authorized.add(id);
      return { ok: true };
    },
    'custom.setHeaderToken': () => ({ ok: true as const }),

    /* ---- settings */
    'settings.builtIns': () => ({ presets: builtInPresets, techniques: builtInTechniques }),
    'settings.loadErrors': () => [{ projectId: 'docs-site', file: 'docs-site/.oide/techniques.json', message: 'Unexpected token } in JSON at line 14. Using defaults for this file.' }],
    'settings.techniques': ({ projectId }) => [...ctx.getSettings().techniques, ...(projectId ? (projectTechniques.get(projectId) ?? []) : [])],
    'settings.forProject': ({ projectId }) => ({
      defaultMode: ctx.getSettings().claude.defaultMode,
      presetId: ctx.getSettings().models.defaultPresetId,
      techniques: [...ctx.getSettings().techniques, ...(projectTechniques.get(projectId) ?? [])],
    }),
    'settings.saveTechnique': ({ technique, projectId }) => {
      if (projectId) {
        const list = projectTechniques.get(projectId) ?? [];
        const t = { ...technique, scope: 'project' as const, builtIn: false };
        projectTechniques.set(projectId, list.some((x) => x.id === t.id) ? list.map((x) => (x.id === t.id ? t : x)) : [...list, t]);
        return t;
      }
      const s = ctx.getSettings();
      const t = { ...technique, scope: 'global' as const };
      ctx.setSettings({ ...s, techniques: s.techniques.some((x) => x.id === t.id) ? s.techniques.map((x) => (x.id === t.id ? { ...t, builtIn: x.builtIn } : x)) : [...s.techniques, t] });
      return t;
    },
    'settings.deleteTechnique': ({ id, projectId }) => {
      if (projectId) projectTechniques.set(projectId, (projectTechniques.get(projectId) ?? []).filter((t) => t.id !== id));
      else {
        const s = ctx.getSettings();
        if (s.techniques.find((t) => t.id === id)?.builtIn) fail('invalid_input', 'Built-in techniques can be reset, not deleted');
        ctx.setSettings({ ...s, techniques: s.techniques.filter((t) => t.id !== id) });
      }
      return { ok: true as const };
    },
    'settings.saveCustomModel': ({ model, apiKey }) => {
      const s = ctx.getSettings();
      const prev = s.models.custom.find((m) => m.id === model.id);
      const saved = CustomModel.parse({ ...model, hasKey: Boolean(apiKey) || (prev?.hasKey ?? false) });
      ctx.setSettings({ ...s, models: { ...s.models, custom: prev ? s.models.custom.map((m) => (m.id === model.id ? saved : m)) : [...s.models.custom, saved] } });
      return saved;
    },
    'settings.modelKeys': () => ({ place: 'keychain' as const, inVault: [] }),
    'settings.deleteCustomModel': ({ id }) => {
      const s = ctx.getSettings();
      ctx.setSettings({ ...s, models: { ...s.models, custom: s.models.custom.filter((m) => m.id !== id) } });
      return { ok: true as const };
    },
    'settings.testCustomModel': ({ id }) => {
      const m = ctx.getSettings().models.custom.find((x) => x.id === id);
      if (!m) return { ok: false, detail: 'Model not found' };
      if (m.provider === 'compatible-api' && !m.hasKey) return { ok: false, detail: 'No key stored for this endpoint' };
      return { ok: true, detail: `Connected · ${m.model} answered with tool use` };
    },
    'settings.projectPermissions': ({ projectId }) => structuredClone(projectPerms.get(projectId) ?? { allow: [], ask: [], deny: [] }),
    'settings.saveProjectPermissions': ({ projectId, allow, ask, deny }) => {
      projectPerms.set(projectId, { allow, ask, deny });
      return { ok: true as const };
    },
    'settings.humanPaths': ({ projectId }) => {
      const out: { builtIn: string[]; global: string[]; project?: string[]; projectTrusted?: boolean } = { builtIn: [...BUILTIN_HUMAN_PATHS], global: [...ctx.getSettings().permissions.humanPaths] };
      if (projectId) {
        out.project = [...(projectHumanPaths.get(projectId) ?? [])];
        out.projectTrusted = projects.find((x) => x.id === projectId)?.trusted ?? false;
      }
      return out;
    },
    'settings.saveProjectConfig': ({ projectId, humanPaths }) => {
      if (!projects.find((x) => x.id === projectId)?.trusted) fail('forbidden', 'Trust this project before changing its .oide/config.json');
      projectHumanPaths.set(projectId, [...humanPaths]);
      return { ok: true as const };
    },
    'settings.projectDesignRules': ({ projectId }) => {
      const rules = projectDesignRules.get(projectId);
      const trusted = projects.find((x) => x.id === projectId)?.trusted ?? false;
      return rules ? { trusted, rules, label: rulesLabel(rules) } : { trusted };
    },
    'settings.saveProjectDesignRules': ({ projectId, rules }) => {
      if (!projects.find((x) => x.id === projectId)?.trusted) fail('forbidden', 'Trust this project before changing its .oide/config.json');
      if (rules) projectDesignRules.set(projectId, rules);
      else projectDesignRules.delete(projectId);
      return { ok: true as const };
    },
    'cli.openSignIn': () => ({ terminalId: 'term-signin' }),
    'projects.trust': ({ projectId, trusted }) => {
      const p = projects.find((x) => x.id === projectId) ?? fail('not_found', `No project ${projectId}`);
      return { ...p, trusted };
    },
  };
  // As main (services/design-rules.ts › writeDesignRules): a repo doc set as the default, its agent started with the goal.
  handlers['artifacts.writeDesignRules'] = async ({ projectId, designId }) => {
    if (!projects.find((x) => x.id === projectId)?.trusted) fail('forbidden', 'Trust this project first: its default design rules are saved in its .oide/config.json.');
    const doc = handlers['artifacts.create']!({ title: 'Design rules', kind: 'doc', projectId, location: 'repo', content: "# Design rules\n\nBeing written from the project's code by this doc's agent.\n" }) as ArtifactMeta;
    projectDesignRules.set(projectId, { source: 'artifact', artifactId: doc.id });
    const agent = await handlers['artifacts.startAgent']!({ id: doc.id, projectId, text: "Write this doc as the project's design rules, taken from the project's own code." });
    if (designId) await handlers['artifacts.setDesignRules']!({ id: designId, rules: null });
    return { doc, agent };
  };
  return handlers;
}
