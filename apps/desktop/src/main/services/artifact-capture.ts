import { HTML_DESIGN_ENTRY, isSafeArtifactPath, REACT_VARIANT_PAGE, type ArtifactFile, type ArtifactMeta } from '@oide/protocol';
import { ARTIFACT_SCHEME, withoutSourceMap } from './artifact-scheme.js';

/**
 * `artifact_capture` (ADR 0041, amendment 2026-12-08): which page of which design an artifact agent may
 * capture. The artifact is never taken from the agent: it is the one the agent was started for (its
 * spec's `artifactId`, set by main), and only a design. The agent names at most a file path of the
 * design's current version; the URL is built here as `oide-artifact://<own id>/<page>`, so a capture
 * can never show another artifact, a past version or oIDE's own files. A capture is a picture: the
 * page is served without the source map (`?oide-map=off`, ADR 0046).
 */

export interface OwnDesignDeps {
  /** The artifact this agent lives in (its spec's `artifactId`), or undefined for any other agent. */
  artifactOf(agentId: string): string | undefined;
  /** A board's planning agent also has an `artifactId`: it never captures. */
  isPlanner?(agentId: string): boolean;
  /** The artifact's metadata, or undefined when it is gone. */
  meta(id: string): ArtifactMeta | undefined;
  /** Files of its current version. */
  files(id: string): Promise<ArtifactFile[]>;
  /** The preview URL of its entry (`previewUrlOf`: a React design opens on its generated page). */
  previewUrl(meta: ArtifactMeta): string;
}

/** The design this agent is the artifact agent of, or undefined (no artifact, another kind, still retrieving). */
export function ownDesign(deps: OwnDesignDeps, agentId: string): ArtifactMeta | undefined {
  if (deps.isPlanner?.(agentId)) return undefined;
  const id = deps.artifactOf(agentId);
  if (!id) return undefined;
  const meta = deps.meta(id);
  if (!meta || meta.id !== id || meta.kind !== 'design' || meta.retrieval?.status === 'retrieving') return undefined;
  return meta;
}

/** Pages a capture opens besides the entry: HTML (and SVG) files of the design. */
export const DESIGN_PAGE = /\.(?:html?|svg)$/i;

/**
 * The URL of a page of this agent's own design: the entry when `page` is left out (or names the
 * entry), else an HTML or SVG file of the current version. Throws with a reason the agent can act on.
 */
export async function ownDesignPageUrl(deps: OwnDesignDeps, agentId: string, page?: string): Promise<string> {
  const meta = ownDesign(deps, agentId);
  if (!meta) throw new Error('artifact_capture is only for the agent of a design: you are not one.');
  // A capture is a picture: served without the source map (ADR 0046).
  return withoutSourceMap(await designPageUrl(deps, meta, page));
}

/**
 * The `oide-artifact://` URL of a page of a design main already chose (`artifact_capture`'s own
 * design, Review's design linked on the agent's card, a page of the design canvas): the entry when
 * `page` is left out (or names the entry), else an HTML or SVG file of its current version, or a React
 * variation's generated page (`variants/<name>.jsx.html` for `variants/<name>.jsx`, artifacts.md › Variations).
 * Throws with a reason. The page carries the source map (ADR 0046); callers that only take a picture add
 * `withoutSourceMap`.
 */
export async function designPageUrl(deps: Pick<OwnDesignDeps, 'files' | 'previewUrl'>, meta: ArtifactMeta, page?: string): Promise<string> {
  if (page === undefined || page === meta.entry || (page === HTML_DESIGN_ENTRY && isEntryPage(deps, meta))) return deps.previewUrl(meta);
  if (!isSafeArtifactPath(page)) throw new Error(`${JSON.stringify(page.slice(0, 200))} is not a file path inside the design. Give a path like pages/about.html, or leave page out for the entry.`);
  if (!DESIGN_PAGE.test(page)) throw new Error(`${page} is not a page: capture an .html or .svg file of the design, or leave page out for the entry (${meta.entry}).`);
  const files = await deps.files(meta.id);
  const file = REACT_VARIANT_PAGE.test(page) ? page.slice(0, -'.html'.length) : page;
  if (!files.some((f) => f.path === file)) throw new Error(`${page} is not a file of the design's current version. Read it with artifacts_read to see its files.`);
  return `${ARTIFACT_SCHEME}://${encodeURIComponent(meta.id)}/${page.split('/').map(encodeURIComponent).join('/')}`;
}

/** A React design opens on a generated `index.html`: that path names its entry. */
function isEntryPage(deps: Pick<OwnDesignDeps, 'previewUrl'>, meta: ArtifactMeta): boolean {
  return deps.previewUrl(meta).endsWith(`/${HTML_DESIGN_ENTRY}`);
}
