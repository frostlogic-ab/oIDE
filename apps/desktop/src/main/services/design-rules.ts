/**
 * Design rules (docs/wiki/pages/artifacts.md › Design rules): the style guide a design's agent reads first
 * and follows. A design's own choice (`artifact.json` › `designRules`) wins; without one, the project's
 * default (`.oide/config.json` › `designRules`, trusted projects only) applies; `none` turns that off.
 * A project file is resolved and checked to sit inside the project every time it is used, never trusted
 * from disk (a cloned repo can carry any `artifact.json`).
 */
import type { DesignRulesRef } from '@oide/agent-core';
import { designRulesFileName, effectiveDesignRules, type ArtifactMeta, type DesignRulesInfo, type DesignRulesSource } from '@oide/protocol';
import { readOideFile, resolveProjectFile } from '@oide/store';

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
