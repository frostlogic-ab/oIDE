import { PANEL_WIDTH_LIMITS } from '@oide/protocol';

/**
 * Every resizable sidebar in the app. `side` is where the sidebar sits, so its resize edge is the
 * opposite one (a left sidebar is dragged by its right edge). `min` is the narrowest width at which
 * the sidebar's content still fits; `max` keeps the main area usable. The user's widths are stored
 * in `settings.ui.panelWidths[id]` (see `usePanelWidth`).
 */
export interface PanelSpec {
  id: string;
  side: 'left' | 'right';
  /** Lower-case name used in the handle's label ("Resize the projects sidebar"). */
  label: string;
  defaultWidth: number;
  min: number;
  max: number;
}

const panel = (id: string, side: PanelSpec['side'], label: string, defaultWidth: number, min: number, max: number): PanelSpec => ({ id, side, label, defaultWidth, min, max });

export const PANELS = {
  wallProjects: panel('wall.projects', 'left', 'projects sidebar', 248, 200, 520),
  wallArtifacts: panel('wall.artifacts', 'right', 'artifacts sidebar', 280, 240, 560),
  focusAgents: panel('focus.agents', 'left', 'agents sidebar', 216, 180, 440),
  focusInspector: panel('focus.inspector', 'right', 'inspector', 340, 300, 720),
  filesTree: panel('files.tree', 'left', 'file tree', 270, 200, 640),
  filesSearch: panel('files.search', 'left', 'search sidebar', 300, 260, 640),
  filesActivity: panel('files.activity', 'right', 'file activity sidebar', 300, 240, 560),
  reviewFiles: panel('review.files', 'left', 'changed files sidebar', 260, 200, 600),
  reviewSummary: panel('review.summary', 'right', 'review summary', 340, 280, 600),
  sourceControlSide: panel('scm.side', 'right', 'source control sidebar', 320, 260, 560),
  artifactsDetails: panel('artifacts.details', 'right', 'artifact details', 380, 300, 720),
  artifactsAgent: panel('artifacts.agent', 'left', 'agent panel', 400, 320, 720),
  artifactsDesign: panel('artifacts.design', 'right', 'design panel', 280, 240, 520),
  artifactsLayers: panel('artifacts.layers', 'left', 'layers panel', 240, 180, 480),
  boardCard: panel('artifacts.board-card', 'right', 'card details', 420, 320, 760),
  boardReadiness: panel('artifacts.board-readiness', 'right', 'Autopilot readiness panel', 340, 280, 560),
  autopilotInspector: panel('autopilot.inspector', 'right', 'Autopilot inspector', 340, 280, 720),
  marketplaceCategories: panel('marketplace.categories', 'left', 'categories sidebar', 220, 180, 420),
  marketplaceDetails: panel('marketplace.details', 'right', 'extension details', 380, 300, 720),
  vaultEntry: panel('vault.entry', 'right', 'vault entry', 380, 320, 640),
  settingsSections: panel('settings.sections', 'left', 'settings sections', 230, 190, 420),
} as const satisfies Record<string, PanelSpec>;

/**
 * Room a screen's main area keeps however wide its sidebars are dragged. The mains of screens with
 * resizable sidebars are `flex-1 min-w-[360px]` (zero basis, so they take the slack and a sidebar
 * renders at its own width until main is at 360px; then a narrow window shrinks the sidebars to
 * their `min`).
 */
export const MAIN_MIN_WIDTH = 360;

/**
 * The minimum width of a screen's `<main>` whose panels are sheets on a phone (`ResizableAside`'s `sheet`), or lie above
 * main (Source control): none there, so main takes the whole width. Not before all of them do: main would shrink to nothing beside a panel that stays.
 */
export const MAIN_MIN_CLASS = 'min-w-[360px] phone:min-w-0';

/** Keyboard steps on a focused resize handle (Shift takes the big step). */
export const PANEL_KEY_STEP = 16;
export const PANEL_KEY_STEP_BIG = 64;

/** The width a panel renders at: a whole number inside the panel's own min and max. */
export function clampPanelWidth(spec: PanelSpec, width: number | undefined | null): number {
  const w = typeof width === 'number' && Number.isFinite(width) ? width : spec.defaultWidth;
  const min = Math.max(spec.min, PANEL_WIDTH_LIMITS.min);
  const max = Math.min(spec.max, PANEL_WIDTH_LIMITS.max);
  return Math.round(Math.min(max, Math.max(min, w)));
}

/**
 * Width after dragging the handle `dx` px to the right from `startWidth`. A left sidebar grows when
 * its right edge moves right; a right sidebar grows when its left edge moves left.
 */
export function dragPanelWidth(spec: PanelSpec, startWidth: number, dx: number): number {
  return clampPanelWidth(spec, startWidth + (spec.side === 'left' ? dx : -dx));
}

/**
 * Width after a key on the focused handle, or null when the key does nothing. Arrows move the edge
 * the way they point; Home and End jump to the narrowest and widest.
 */
export function keyPanelWidth(spec: PanelSpec, width: number, key: string, big: boolean): number | null {
  const step = big ? PANEL_KEY_STEP_BIG : PANEL_KEY_STEP;
  switch (key) {
    case 'ArrowLeft':
      return dragPanelWidth(spec, width, -step);
    case 'ArrowRight':
      return dragPanelWidth(spec, width, step);
    case 'Home':
      return clampPanelWidth(spec, spec.min);
    case 'End':
      return clampPanelWidth(spec, spec.max);
    default:
      return null;
  }
}
