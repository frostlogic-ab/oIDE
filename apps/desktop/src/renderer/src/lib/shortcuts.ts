/**
 * Data behind the keyboard shortcuts overlay (components/ShortcutsOverlay.tsx): every action the
 * keymap knows, grouped by the screen it belongs to, with the user's rebinds applied. Pure, so it is
 * easy to test. Labels and combo formatting come from lib/keymap.ts (the same as Settings › Keys).
 */
import type { ScreenId } from '../stores/router';
import { ACTION_LABELS, DEFAULT_BINDINGS, comboLabel, type Keymap } from './keymap';

export type ShortcutGroupId = 'global' | 'wall' | 'focus' | 'files' | 'review' | 'extensions' | 'other';

export const SHORTCUT_GROUP_TITLES: Readonly<Record<ShortcutGroupId, string>> = {
  global: 'Everywhere',
  wall: 'Wall',
  focus: 'Focus',
  files: 'Files',
  review: 'Review',
  extensions: 'Extensions',
  other: 'Other',
};

const GROUP_ORDER: ShortcutGroupId[] = ['global', 'wall', 'focus', 'files', 'review', 'extensions', 'other'];

const GLOBAL = new Set(['commandBar.open', 'nav.back', 'nav.forward', 'app.newWindow', 'shortcuts.show', 'view.back']);
const WALL = new Set(['agent.next', 'agent.prev', 'agent.nextNeedsYou', 'permission.allow', 'permission.deny', 'wall.search']);
const FOCUS = new Set(['composer.send', 'agent.cycleMode']);

export function groupOfAction(action: string): ShortcutGroupId {
  if (GLOBAL.has(action)) return 'global';
  if (WALL.has(action) || action.startsWith('wall.')) return 'wall';
  if (FOCUS.has(action) || action.startsWith('focus.')) return 'focus';
  if (action.startsWith('files.')) return 'files';
  if (action.startsWith('review.')) return 'review';
  if (action.startsWith('ext:')) return 'extensions';
  return 'other';
}

/** The groups that belong to the screen the user is on; the overlay lists them first. */
export function groupsForScreen(screen: ScreenId): ShortcutGroupId[] {
  switch (screen) {
    case 'wall':
      return ['wall'];
    // J / K / N and Y / D work in Focus too.
    case 'focus':
      return ['focus', 'wall'];
    case 'files':
      return ['files'];
    case 'review':
      return ['review'];
    default:
      return [];
  }
}

/** Name of an action as Settings › Keys shows it. */
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/^ext:/, 'Extension: ');
}

/** Name inside its group: "Files: search in files" → "Search in files". */
function shortLabel(action: string): string {
  const label = actionLabel(action).replace(/^(Files|Review|Wall): /, '');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export interface ShortcutRow {
  action: string;
  label: string;
  /** Formatted combos ("Ctrl K"), the user's own when they rebound the action. */
  combos: string[];
  custom: boolean;
}

export interface ShortcutGroup {
  id: ShortcutGroupId;
  title: string;
  rows: ShortcutRow[];
}

/** Every bound action in groups, the current screen's first. Actions without a key are left out. */
export function shortcutGroups(km: Keymap, screen: ScreenId, filter = ''): ShortcutGroup[] {
  const mac = km.mac;
  const bindings = km.getBindings();
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const byGroup = new Map<ShortcutGroupId, ShortcutRow[]>();
  for (const action of Object.keys({ ...DEFAULT_BINDINGS, ...bindings })) {
    const combos = (bindings[action] ?? []).map((c) => comboLabel(c, mac));
    if (!combos.length) continue;
    const id = groupOfAction(action);
    const label = shortLabel(action);
    if (words.length) {
      const hay = `${label} ${combos.join(' ')} ${SHORTCUT_GROUP_TITLES[id]}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    byGroup.set(id, [...(byGroup.get(id) ?? []), { action, label, combos, custom: km.isCustom(action) }]);
  }
  const first = groupsForScreen(screen);
  const order = [...first, ...GROUP_ORDER.filter((g) => !first.includes(g))];
  return order.flatMap((id) => (byGroup.has(id) ? [{ id, title: SHORTCUT_GROUP_TITLES[id], rows: byGroup.get(id)! }] : []));
}
