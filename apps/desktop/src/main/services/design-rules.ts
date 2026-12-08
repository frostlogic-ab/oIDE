/**
 * Design rules (docs/wiki/pages/artifacts.md › Design rules): the style guide a design's agent reads first
 * and follows. A design's own choice (`artifact.json` › `designRules`) wins; without one, the project's
 * default (`.oide/config.json` › `designRules`, trusted projects only) applies; `none` turns that off.
 * A project file is resolved and checked to sit inside the project every time it is used, never trusted
 * from disk (a cloned repo can carry any `artifact.json`).
 */
import type { DesignRulesRef } from '@oide/agent-core';
import { designRulesFileName, effectiveDesignRules, type AgentSummary, type ArtifactMeta, type DesignRulesInfo, type DesignRulesSource, type ProjectConfig } from '@oide/protocol';
import { readOideFile, resolveProjectFile } from '@oide/store';
import { IpcError } from '../ipc/router.js';

export interface DesignRulesDeps {
  /** The index's meta of an artifact (throws for an unknown id). */
  metaOf(id: string): ArtifactMeta;
  project(projectId: string): { path: string; trusted: boolean } | undefined;
}

/** The project's default rules: `.oide/config.json` › `designRules` of a trusted project. */
export async function projectDesignRules(project: { path: string; trusted: boolean } | undefined): Promise<DesignRulesSource | undefined> {
  if (!project?.trusted) return undefined;
  return (await readOideFile(project.path, 'config').catch(() => undefined))?.value.designRules;
}

/** How a source reads in the UI (the doc's title, the file name) and why it cannot be used, if so. */
export async function describeDesignRules(
  deps: DesignRulesDeps,
  rules: DesignRulesSource,
  projectPath: string | undefined,
): Promise<{ label: string; problem?: string; ref?: DesignRulesRef }> {
  if (rules.source === 'artifact') {
    let doc: ArtifactMeta | undefined;
    try {
      doc = deps.metaOf(rules.artifactId);
    } catch {
      doc = undefined;
    }
    if (!doc) return { label: 'a deleted doc', problem: 'The doc these rules came from was deleted.' };
    if (doc.kind !== 'doc') return { label: doc.title, problem: 'Design rules come from a doc or a project file.' };
    return { label: doc.title, ref: { source: 'artifact', artifactId: doc.id, title: doc.title } };
  }
  const label = designRulesFileName(rules.path);
  if (!projectPath) return { label, problem: 'This design belongs to no project, so it cannot follow a project file.' };
  try {
    const path = await resolveProjectFile(projectPath, rules.path);
    return { label, ref: { source: 'project_file', path, relPath: rules.path } };
  } catch (e) {
    return { label, problem: (e as Error).message };
  }
}

/** The Agent panel's view of a design's rules: its own, the project's default and what the agent follows. */
export async function designRulesInfo(deps: DesignRulesDeps, id: string): Promise<DesignRulesInfo & { ref?: DesignRulesRef }> {
  const meta = deps.metaOf(id);
  const project = meta.projectId ? deps.project(meta.projectId) : undefined;
  const projectDefault = meta.kind === 'design' ? await projectDesignRules(project) : undefined;
  const own = meta.kind === 'design' ? meta.designRules : undefined;
  const eff = meta.kind === 'design' ? effectiveDesignRules(own, projectDefault) : undefined;
  const out: DesignRulesInfo & { ref?: DesignRulesRef } = { hasProject: !!project, ...(own ? { own } : {}), ...(projectDefault ? { projectDefault } : {}) };
  if (eff) {
    const d = await describeDesignRules(deps, eff.rules, project?.path);
    out.effective = { rules: eff.rules, projectDefault: eff.projectDefault, label: d.label, ...(d.problem ? { problem: d.problem } : {}) };
    if (d.ref) out.ref = d.ref;
  }
  return out;
}

/** What an artifact agent's contract names (`SettingsProvider.designRules`): undefined without usable rules. */
export async function designRulesRef(deps: DesignRulesDeps, artifactId: string): Promise<DesignRulesRef | undefined> {
  try {
    return (await designRulesInfo(deps, artifactId)).ref;
  } catch {
    return undefined;
  }
}

/** Markdown files the picker offers (by extension). */
export const isMarkdownPath = (p: string) => /\.(?:md|mdx|markdown)$/i.test(p);

export interface ProjectDefaultDeps {
  metaOf(id: string): ArtifactMeta;
  /** Writes `.oide/config.json` (SettingsService.saveProjectConfig). */
  saveConfig(projectPath: string, patch: Partial<ProjectConfig>): Promise<unknown>;
}

/**
 * Set or clear a project's default rules (`.oide/config.json` › `designRules`). The file is shared through git
 * and sits in the main checkout, so only for a trusted project, a project file inside it, or a doc in its repo.
 */
export async function saveProjectDesignRules(deps: ProjectDefaultDeps, p: { id: string; path: string; trusted: boolean }, rules: DesignRulesSource | null): Promise<void> {
  if (!p.trusted) throw new IpcError('Trust this project before changing its .oide/config.json', 'forbidden');
  const cur = await readOideFile(p.path, 'config');
  if (cur.errors.length && cur.exists) throw new IpcError(`Fix .oide/config.json first: ${cur.errors.join('; ')}`, 'conflict');
  if (rules?.source === 'project_file') {
    await resolveProjectFile(p.path, rules.path).catch((e: Error) => {
      throw new IpcError(e.message, 'invalid_input');
    });
  }
  if (rules?.source === 'artifact') {
    let doc: ArtifactMeta | undefined;
    try {
      doc = deps.metaOf(rules.artifactId);
    } catch {
      doc = undefined;
    }
    if (doc?.kind !== 'doc') throw new IpcError('Design rules come from a doc or a project file.', 'invalid_input');
    // .oide/config.json is shared through git: a doc only on this computer would be missing for teammates.
    if (doc.location !== 'repo' || doc.projectId !== p.id) throw new IpcError("The project's default can be only a doc in this project's repository: teammates would not have this one.", 'invalid_input');
  }
  await deps.saveConfig(p.path, { designRules: rules ?? undefined });
}

/** The title of the doc Write them from the project… creates. */
export const WRITE_DESIGN_RULES_TITLE = 'Design rules';

/** Its first version, until the agent writes the rules. */
export const WRITE_DESIGN_RULES_PLACEHOLDER = "# Design rules\n\nBeing written from the project's code by this doc's agent.\n";

/**
 * The fixed goal of the doc's agent (its first message). It reads the project read-only (the artifact contract
 * names the folder) and writes only this doc; every value names the file it came from, and nothing is invented.
 */
export const WRITE_DESIGN_RULES_GOAL = [
  "Write this doc as the project's design rules, taken from the project's own code, so new designs match the product.",
  '',
  'First read the styling sources in the project folder (read only; change no project file):',
  '- a Tailwind config (tailwind.config.*, or a CSS `@theme` block) and any PostCSS or preset it extends;',
  '- CSS custom properties (`--name: value` in .css, .scss or .less files, `:root` and theme selectors);',
  '- theme and design-token files (theme.ts, tokens.json, a tokens or theme folder or package);',
  '- the shared UI components (a components/ or ui/ folder, or a UI package) and the CLAUDE.md, AGENTS.md or docs that describe them.',
  '',
  'Then replace this doc with these sections, in this order:',
  '1. Colours: every colour with its name (token, variable or class) and its hex value (#RRGGBB), and what it is used for (ground, text, accent, status…).',
  '2. Type: font families, the size scale, weights and line heights.',
  '3. Spacing: the spacing scale and the fixed sizes of the layout (header, sidebar, bars).',
  '4. Radii.',
  '5. Shadows.',
  '6. Components: the main shared components, what each is for and how to use it (its main props or variants), with an example where it helps.',
  '',
  'After every value and every component, name the file it came from as a path relative to the project root, in backticks (for example `packages/ui/src/tokens.css`).',
  'Write only what you found in the code: no value, section or component you did not find. When a section has nothing, write "None found in the code." rather than guess.',
].join('\n');

export interface WriteDesignRulesDeps extends ProjectDefaultDeps {
  project(projectId: string): { id: string; path: string; trusted: boolean } | undefined;
  /** A doc in the project's repo location. */
  createDoc(input: { title: string; projectId: string; content: string }): Promise<ArtifactMeta>;
  deleteDoc(id: string): Promise<unknown>;
  /** `artifacts.startAgent` (ArtifactAgentService.start). */
  startAgent(input: { id: string; projectId: string; text: string }): Promise<AgentSummary>;
  /** A design's own rules (`undefined`: it follows the project's default). */
  setDesignRules(designId: string, rules: undefined): Promise<unknown>;
}

/**
 * Design rules › Write them from the project…: a doc "Design rules" in the project's repo location, set as the
 * project's default, and its doc agent started with `WRITE_DESIGN_RULES_GOAL`. With `designId` (a design of that
 * project) the design follows the default. Checked before anything is created; if the agent cannot start, the
 * doc is deleted and the previous default put back.
 */
export async function writeDesignRules(deps: WriteDesignRulesDeps, input: { projectId: string; designId?: string }): Promise<{ doc: ArtifactMeta; agent: AgentSummary }> {
  const p = deps.project(input.projectId);
  if (!p) throw new IpcError('Unknown project', 'not_found');
  if (!p.trusted) throw new IpcError('Trust this project first: its default design rules are saved in its .oide/config.json.', 'forbidden');
  if (input.designId) {
    let design: ArtifactMeta;
    try {
      design = deps.metaOf(input.designId);
    } catch {
      throw new IpcError(`Unknown artifact ${input.designId}`, 'not_found');
    }
    if (design.kind !== 'design' || design.projectId !== p.id) throw new IpcError('Only a design of this project follows its default design rules.', 'invalid_input');
  }
  const previous = await projectDesignRules(p);
  const doc = await deps.createDoc({ title: WRITE_DESIGN_RULES_TITLE, projectId: p.id, content: WRITE_DESIGN_RULES_PLACEHOLDER });
  let agent: AgentSummary;
  try {
    await saveProjectDesignRules(deps, p, { source: 'artifact', artifactId: doc.id });
    agent = await deps.startAgent({ id: doc.id, projectId: p.id, text: WRITE_DESIGN_RULES_GOAL });
  } catch (err) {
    await saveProjectDesignRules(deps, p, previous ?? null).catch(() => undefined);
    await deps.deleteDoc(doc.id).catch(() => undefined);
    throw err;
  }
  if (input.designId) await deps.setDesignRules(input.designId, undefined);
  return { doc, agent };
}
