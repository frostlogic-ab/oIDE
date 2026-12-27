/**
 * The view the Agents screen opens on: the last one picked of the Line and Tiles, kept in `settings.ui.agentsView`
 * (docs/wiki/pages/screen-wall.md › Views). Archived is never kept.
 */
import type { Settings } from '@oide/protocol';
import { trackWallView } from '../../lib/telemetry';
import { useSettings } from '../../stores/settings';
import { useWall, type LiveView, type WallView } from './wallState';

/** A pick made before the settings are read wins over what they say. */
let picked = false;

/** The person picks a view, with the switch or the command. */
export function pickView(view: WallView): void {
  if (useWall.getState().view === view) return;
  const kept = view === 'active' ? 'tiles' : view;
  trackWallView(kept);
  useWall.getState().setView(view);
  if (kept === 'archived') return;
  picked = true;
  // Not saved: the view still changes, and the next start opens on the one before.
  void useSettings
    .getState()
    .update({ ui: { agentsView: kept } })
    .catch(() => undefined);
}

/**
 * Opens on the kept view once, when the settings arrive. A later change does not move this window: another window picked
 * its own view.
 */
export function connectStartView(): () => void {
  picked = false;
  let started = false;
  const start = (settings: Settings | null) => {
    if (started || !settings) return;
    started = true;
    if (picked) return;
    const lastLive: LiveView = settings.ui.agentsView === 'tiles' ? 'active' : 'line';
    useWall.setState((s) => (s.view === 'archived' ? { lastLive } : { view: lastLive, lastLive }));
  };
  start(useSettings.getState().settings);
  return useSettings.subscribe((s) => start(s.settings));
}
