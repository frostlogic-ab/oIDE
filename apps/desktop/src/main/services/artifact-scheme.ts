/** The artifact preview scheme, `oide-artifact://<id>/<file>` (served by electron-platform.ts). Its own module so hidden windows can name it without loading core.ts. */
export const ARTIFACT_SCHEME = 'oide-artifact';
/**
 * `?oide-map=off` on a preview URL serves the page without the source map (ADR 0046): grid
 * thumbnails and `artifact_capture`, which are pictures, not something to edit.
 */
export const SOURCE_MAP_PARAM = 'oide-map';
/** A preview URL (no query of its own) served without the source map. */
export function withoutSourceMap(url: string): string {
  return `${url}?${SOURCE_MAP_PARAM}=off`;
}
