import { z } from 'zod';
import type { StatusLine } from './autopilot-runs.js';
import { Id } from './id.js';

/**
 * What the orchestrator knows about oIDE and where the person is (ADR 0059, wiki orchestrator.md › The feature map
 * and project status). `oide_guide` reads the feature map (one bundled markdown file per oIDE capability, plus worked
 * examples) and searches it together with the user guide (`docs/site/guide/**`); `project_status` reports one project's
 * live state. The orchestrator composes each plan from these, never from fixed playbooks. Both are read-only and
 * offered to the orchestrator alone.
 */

/** The orchestrator's knowledge tools (offered to `kind: 'orchestrator'` only). */
export const ORCHESTRATOR_GUIDE_TOOLS = {
  /** The feature index, one feature file, or a search over the feature map and the user guide. */
  guide: 'oide_guide',
  /** One project's live state: artifacts, boards, git, Autopilot readiness and its line, live agents and Needs you. */
  status: 'project_status',
} as const;

/** The worked examples' id in the feature map (`examples.md`): plans a good orchestrator might propose, as examples only. */
export const GUIDE_EXAMPLES_ID = 'examples';

/** `oide_guide`: no argument gives the feature index; `feature` one file in full; `search` the best matching sections. */
export const OideGuideInput = z
  .object({
    /** A feature id from the index (`design`, `autopilot`, …) or `examples`. */
    feature: z.string().trim().min(1).max(80).optional(),
    /** Words that must all occur in a section ("how does the gate work" → gate, work). */
    search: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((v) => !(v.feature && v.search), { message: 'Give feature or search, not both.' });
export type OideGuideInput = z.infer<typeof OideGuideInput>;

/** `project_status`: a project, or the project an artifact belongs to; neither: every open project (one in full). */
export const ProjectStatusInput = z
  .object({ projectId: Id.optional(), artifactId: Id.optional() })
  .strict()
  .refine((v) => !(v.projectId && v.artifactId), { message: 'Give projectId or artifactId, not both.' });
export type ProjectStatusInput = z.infer<typeof ProjectStatusInput>;

export const GUIDE_LIMITS = {
  /** Sections one search answers with, best first. */
  results: 6,
  /** Characters of one section's text in a search answer (the start; the rest is in the feature or page). */
  excerpt: 1_500,
} as const;

/**
 * The questions every feature file answers, as its `## ` headings, in this order. The consistency test fails on a
 * file without one.
 */
export const FEATURE_SECTIONS = ['What it is', 'When not to use it', 'Needs and produces', 'Feeds and is fed by', 'Cost', 'How to drive it'] as const;

/**
 * A feature file's front matter: what it covers and what it names, so a test can check each name still exists.
 * `areas`: `Commands` areas it covers; `screens`: screen ids; `commands`: every command its text names;
 * `tools`: MCP tools of the orchestrator; `stations`: Autopilot readiness station ids; `guide`: user guide pages
 * (relative to `docs/site/guide`, an optional `#anchor`).
 */
export interface FeatureMeta {
  id: string;
  title: string;
  summary: string;
  areas: string[];
  screens: string[];
  commands: string[];
  tools: string[];
  stations: string[];
  guide: string[];
}

export interface FeatureFile {
  meta: FeatureMeta;
  /** The markdown after the front matter. */
  body: string;
}

const LIST_KEYS = ['areas', 'screens', 'commands', 'tools', 'stations', 'guide'] as const;
const TEXT_KEYS = ['id', 'title', 'summary'] as const;

/**
 * Parses a feature file: a front matter of `key: value` lines (lists as `[a, b]`) between `---` lines, then the
 * markdown. Throws with the reason on a malformed file (the test runs it on every file).
 */
export function parseFeatureFile(text: string): FeatureFile {
  const src = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!m) throw new Error('no front matter');
  const raw: Record<string, string> = {};
  for (const line of m[1]!.split('\n')) {
    if (!line.trim()) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`bad front matter line: ${line}`);
    raw[kv[1]!] = kv[2]!.trim();
  }
  const list = (key: string): string[] => {
    const v = raw[key];
    if (v === undefined) throw new Error(`missing ${key}`);
    if (!v.startsWith('[') || !v.endsWith(']')) throw new Error(`${key} is not a [list]`);
    return v
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const textOf = (key: string): string => {
    const v = raw[key];
    if (!v) throw new Error(`missing ${key}`);
    return v;
  };
  const meta = Object.fromEntries([...TEXT_KEYS.map((k) => [k, textOf(k)]), ...LIST_KEYS.map((k) => [k, list(k)])]) as unknown as FeatureMeta;
  return { meta, body: src.slice(m[0].length).trim() };
}

/** The `## ` headings of a feature file's body that `FEATURE_SECTIONS` requires and it lacks. */
export function missingFeatureSections(body: string): string[] {
  const headings = new Set([...body.matchAll(/^## (.+)$/gm)].map((h) => h[1]!.trim()));
  return FEATURE_SECTIONS.filter((s) => !headings.has(s));
}

/**
 * The command-shaped names a feature file's text puts in backticks (`artifacts.create`): an area of `areas` and a
 * name that is not a file extension (`checks.json` is a file). The consistency test checks each is a command.
 */
export function namedCommands(body: string, areas: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const b of body.matchAll(/`([a-z]+)\.([A-Za-z]+)`/g)) {
    if (areas.has(b[1]!) && !/^(json|jsonc|md|ts|tsx|js|jsx|mjs|cjs|yml|yaml|html|css|excalidraw|txt|lock|toml)$/.test(b[2]!)) out.add(`${b[1]}.${b[2]}`);
  }
  return [...out];
}

/** One searchable section: a feature file's or a user guide page's text under one heading. */
export interface GuideSection {
  /** `feature`: the feature map (or examples); `guide`: the user guide. */
  source: 'feature' | 'guide';
  /** The feature id, or the guide page relative to `docs/site/guide` (`worktrees-and-review.md`). */
  ref: string;
  /** The heading trail ("Worktrees and review › The verification gate"). */
  heading: string;
  text: string;
}

/** Splits markdown into sections at `#`, `##` and `###` headings (front matter and code fences kept as text). */
export function guideSections(source: GuideSection['source'], ref: string, markdown: string): GuideSection[] {
  const src = markdown.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  const out: GuideSection[] = [];
  const trail: string[] = [];
  let heading = '';
  let lines: string[] = [];
  let fence = false;
  const flush = () => {
    const text = lines.join('\n').trim();
    if (text) out.push({ source, ref, heading: heading || ref, text });
    lines = [];
  };
  for (const line of src.split('\n')) {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^(#{1,3}) (.+)$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      trail.length = level - 1;
      trail[level - 1] = h[2]!.replace(/[`*]/g, '').trim();
      heading = trail.filter(Boolean).join(' › ');
      continue;
    }
    lines.push(line);
  }
  flush();
  return out;
}

/** Words that say nothing about what is searched for. */
const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'can', 'do', 'does', 'for', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'the', 'to', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'work', 'works']);

/** The words of a search, lower case, without stop words (all of them when only stop words were given). */
export function guideQueryWords(search: string): string[] {
  const words = search
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length > 0);
  const meaningful = words.filter((w) => !STOP_WORDS.has(w));
  return meaningful.length ? meaningful : words;
}

/** One search hit, as `oide_guide { search }` answers it. */
export interface GuideHit {
  source: GuideSection['source'];
  ref: string;
  heading: string;
  /** The section's text, cut at `GUIDE_LIMITS.excerpt` characters. */
  text: string;
  truncated?: boolean;
}

/**
 * The sections where every word occurs (heading or text; a word also matches as a prefix of a longer word, so
 * "merge" finds "merges"), best first: a word in the heading counts most, then how often the words occur. At most
 * `limit`.
 */
export function searchGuide(sections: readonly GuideSection[], search: string, limit: number = GUIDE_LIMITS.results): GuideHit[] {
  const words = guideQueryWords(search);
  if (!words.length) return [];
  const scored: Array<{ s: GuideSection; score: number }> = [];
  for (const s of sections) {
    const heading = s.heading.toLowerCase();
    const text = s.text.toLowerCase();
    let score = 0;
    let all = true;
    for (const w of words) {
      const inHeading = heading.includes(w);
      const count = text.split(w).length - 1;
      if (!inHeading && count === 0) {
        all = false;
        break;
      }
      score += (inHeading ? 10 : 0) + Math.min(count, 5);
    }
    if (all) scored.push({ s, score: score + (s.source === 'feature' ? 1 : 0) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ s }) => {
    const cut = s.text.length > GUIDE_LIMITS.excerpt;
    return { source: s.source, ref: s.ref, heading: s.heading, text: cut ? `${s.text.slice(0, GUIDE_LIMITS.excerpt)}…` : s.text, ...(cut ? { truncated: true } : {}) };
  });
}

/** One Autopilot readiness station as `project_status` reports it (the readiness panel's own station, its action left out). */
export interface StatusStation {
  id: string;
  name: string;
  state: 'ready' | 'off' | 'missing' | 'waiting' | 'loading' | 'unknown';
  text: string;
  detail?: string;
}

/** A board in `project_status`. */
export interface StatusBoard {
  id: string;
  title: string;
  /** Cards per column role (`resolveRoles`); `other` sits in a column with no role. */
  cards: { queue: number; inProgress: number; inReview: number; done: number; other: number; total: number };
  /** The designs this board was planned from (Plan the build), with the design version planned. */
  plannedFrom: Array<{ designId: string; title: string; version: number }>;
  /** `on` is null when `autopilot.status` could not be read: unknown, not off. */
  autopilot: { on: boolean | null; blocked?: string };
  /** The readiness panel's stations for this board, in order, and how many are ready (off counts). */
  readiness: { ready: number; total: number; stations: StatusStation[] };
}

/** One live agent in `project_status` (the orchestrator itself is left out). */
export interface StatusAgent {
  id: string;
  title: string;
  status: string;
  /** What it is: an artifact's agent, a board planner, a reviewer, … or a builder. */
  kind: string;
}

/** One project's live state, read when asked. */
export interface ProjectStatusReport {
  project: { id: string; name: string; trusted: boolean };
  git: { repo: boolean; remote: boolean | null; gh: boolean | null; note?: string };
  /** The project's declared checks (`.oide/checks.json`) and whether this computer accepted them; null when not read (untrusted). */
  checks: { declared: number; accepted: boolean } | null;
  artifacts: {
    total: number;
    byKind: Record<string, number>;
    /** Each folder with its artifacts' count; `(no folder)` for those at the root. */
    byFolder: Array<{ folder: string; count: number }>;
    /** The artifacts themselves, newest first, at most `PROJECT_STATUS_LIMITS.artifacts`. */
    items: Array<{ id: string; title: string; kind: string; folder?: string }>;
    more?: number;
  };
  boards: StatusBoard[];
  /** Both null when `autopilot.status` could not be read. */
  autopilot: { paused: boolean | null; boardsOn: number | null };
  /** The Autopilot line over the last 7 days (`lineSummary` of `autopilot.runs`); absent with no Autopilot run in them. */
  line?: StatusLine;
  agents: { live: StatusAgent[]; needsYou: StatusAgent[] };
}

/** What `project_status` answers: the projects open in oIDE, and one project's state in full (when one is meant). */
export interface ProjectStatusAnswer {
  projects: Array<{ id: string; name: string }>;
  status?: ProjectStatusReport;
  /** The artifact asked about, when `artifactId` was given. */
  artifact?: { id: string; title: string; kind: string; projectId?: string; folder?: string; plannedInto?: string };
  /** One sentence when there was nothing to report in full (no project open, several and none named). */
  note?: string;
}

export const PROJECT_STATUS_LIMITS = {
  /** Artifacts listed by name (the counts cover all). */
  artifacts: 40,
  /** Live agents listed. */
  agents: 30,
  /** Boards reported in full. */
  boards: 10,
} as const;

/** What the feature map is checked against: the names that exist today. */
export interface FeatureMapRegistry {
  /** Every command name in `Commands`. */
  commands: ReadonlySet<string>;
  /** Every MCP tool the orchestrator is offered. */
  tools: ReadonlySet<string>;
  /** `READINESS_STATION_IDS`. */
  stations: ReadonlySet<string>;
  /** Every screen in the screen registry. */
  screens: readonly string[];
  /** The user guide: page (relative to `docs/site/guide`) → its markdown. */
  guide: Readonly<Record<string, string>>;
}

/** A heading's anchor as the docs site makes it ("The verification gate" → `the-verification-gate`). */
export function headingAnchor(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[`*_]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Everything in the feature map that no longer matches oIDE, one line each (empty when it is current): a file that
 * does not parse or lacks a section, an id that is not its file name, a command, tool, readiness station, screen or
 * guide page (or its anchor) that does not exist, and a screen or a top-level `Commands` area no file covers.
 * `features`: file name (`design.md`) → text.
 */
export function featureMapProblems(features: Readonly<Record<string, string>>, reg: FeatureMapRegistry): string[] {
  const out: string[] = [];
  const areas = new Set([...reg.commands].map((c) => c.slice(0, c.indexOf('.') < 0 ? c.length : c.indexOf('.'))));
  const coveredAreas = new Set<string>();
  const coveredScreens = new Set<string>();
  for (const name of Object.keys(features).sort()) {
    let file: FeatureFile;
    try {
      file = parseFeatureFile(features[name]!);
    } catch (err) {
      out.push(`${name}: ${(err as Error).message}`);
      continue;
    }
    const { meta, body } = file;
    if (`${meta.id}.md` !== name) out.push(`${name}: its id "${meta.id}" is not its file name`);
    for (const s of missingFeatureSections(body)) out.push(`${name}: no "## ${s}" section`);
    for (const c of new Set([...meta.commands, ...namedCommands(body, areas)])) if (!reg.commands.has(c)) out.push(`${name}: names the command ${c}, which is not in Commands`);
    for (const c of namedCommands(body, areas)) if (reg.commands.has(c) && !meta.commands.includes(c)) out.push(`${name}: names ${c} in its text but not in its commands list`);
    for (const t of meta.tools) if (!reg.tools.has(t)) out.push(`${name}: names the tool ${t}, which the orchestrator lacks`);
    for (const s of meta.stations) if (!reg.stations.has(s)) out.push(`${name}: names the readiness station ${s}, which readinessStations does not have`);
    for (const s of meta.screens) if (!reg.screens.includes(s)) out.push(`${name}: names the screen ${s}, which is not in the screen registry`);
    for (const g of meta.guide) {
      const [page, anchor] = g.split('#') as [string, string | undefined];
      const text = reg.guide[page];
      if (text === undefined) out.push(`${name}: names the guide page ${page}, which does not exist`);
      else if (anchor && !guideSections('guide', page, text).some((s) => headingAnchor(s.heading.split(' › ').pop()!) === anchor)) out.push(`${name}: names #${anchor} in ${page}, which has no such heading`);
    }
    for (const a of meta.areas) {
      if (!areas.has(a)) out.push(`${name}: covers the area ${a}, which no command has`);
      coveredAreas.add(a);
    }
    for (const s of meta.screens) coveredScreens.add(s);
  }
  for (const a of [...areas].sort()) if (!coveredAreas.has(a)) out.push(`The Commands area "${a}" has no feature file (list it in a file's areas)`);
  for (const s of reg.screens) if (!coveredScreens.has(s)) out.push(`The screen "${s}" has no feature file (list it in a file's screens)`);
  return out;
}
