/**
 * A design's Preview size and Compare › Visual's layout: view preferences on this computer, never in
 * the design's files (like the Canvas layout, `canvasModel.ts`). localStorage, so they survive
 * reopening the design and restarting oIDE; agents and versions never see them.
 * - `byArtifact`: per artifact id, the Size (Fit, Desktop, Tablet, Mobile, Custom), the Custom
 *   width (and height) and Landscape. Fit at first.
 * - `compareLayout`: Side by side, Overlay, Opacity or Difference, one choice for every design.
 */
import { create } from 'zustand';
import { FIT_SIZING, parsePreviewSizing, type PreviewSizing } from './model';

export const PREVIEW_SIZE_KEY = 'oide.design.previewSize';
export const COMPARE_LAYOUT_KEY = 'oide.design.compareLayout';
/** Designs remembered at most (the one changed longest ago goes first). */
const MAX_SIZES = 200;

export type CompareLayout = 'side' | 'overlay' | 'opacity' | 'difference';
const COMPARE_LAYOUTS: readonly unknown[] = ['side', 'overlay', 'opacity', 'difference'];

function readJson(key: string): unknown {
  try {
    return JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(key)) || 'null');
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable: the choice still holds for this session.
  }
}

export function readPreviewSizes(): Record<string, PreviewSizing> {
  const v = readJson(PREVIEW_SIZE_KEY);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, PreviewSizing> = {};
  for (const [id, raw] of Object.entries(v)) {
    const s = parsePreviewSizing(raw);
    if (s) out[id] = s;
  }
  return out;
}

export function readCompareLayout(): CompareLayout {
  const v = readJson(COMPARE_LAYOUT_KEY);
  return COMPARE_LAYOUTS.includes(v) ? (v as CompareLayout) : 'side';
}

const same = (a: PreviewSizing | undefined, b: PreviewSizing) =>
  !!a && a.size === b.size && !!a.landscape === !!b.landscape && a.custom?.w === b.custom?.w && a.custom?.h === b.custom?.h;

export const usePreviewSizes = create<{
  byArtifact: Record<string, PreviewSizing>;
  compareLayout: CompareLayout;
  setSizing(artifactId: string, sizing: PreviewSizing): void;
  setCompareLayout(layout: CompareLayout): void;
}>((set) => ({
  byArtifact: readPreviewSizes(),
  compareLayout: readCompareLayout(),
  setSizing: (artifactId, sizing) =>
    set((s) => {
      if (same(s.byArtifact[artifactId], sizing)) return s;
      // The design changed last goes last, so the oldest drop first when there are too many.
      const byArtifact = { ...s.byArtifact };
      delete byArtifact[artifactId];
      byArtifact[artifactId] = sizing;
      const keys = Object.keys(byArtifact);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SIZES))) delete byArtifact[k];
      write(PREVIEW_SIZE_KEY, byArtifact);
      return { byArtifact };
    }),
  setCompareLayout: (compareLayout) =>
    set((s) => {
      if (s.compareLayout === compareLayout) return s;
      write(COMPARE_LAYOUT_KEY, compareLayout);
      return { compareLayout };
    }),
}));

/** An artifact's design Preview size (Fit until chosen). */
export function usePreviewSizing(artifactId: string): PreviewSizing {
  return usePreviewSizes((s) => s.byArtifact[artifactId] ?? FIT_SIZING);
}
