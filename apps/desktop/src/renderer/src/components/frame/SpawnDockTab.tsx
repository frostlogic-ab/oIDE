import { useEffect, useRef } from 'react';
import { useSpawnDock } from '../../stores/spawnDock';
import { OnceTip } from '../OnceTip';
import { DockTab } from './DockTab';

/**
 * The minimized Spawn dialog, docked as a tab in the status bar (Spawn › Minimize). Clicking the tab
 * brings the dialog back with the draft as it was; × discards the draft (asking first when it holds
 * a goal, context or attachments). Renders nothing when no draft is docked. The first time ever,
 * a one-time teaching tip points at the tab and explains both. On a phone it is a full-width chip above the bottom bar.
 */
export function SpawnDockTab() {
  const docked = useSpawnDock((s) => s.docked);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const tabRef = useRef<HTMLDivElement>(null);
  // Docking happens from the dialog's Minimize: focus follows the dialog to its tab.
  const isDocked = docked !== null;
  useEffect(() => {
    if (isDocked) restoreRef.current?.focus();
  }, [isDocked]);
  if (!docked) return null;
  const restore = `Restore Spawn an agent: ${docked.label}`;
  return (
    <>
      <DockTab
        ref={tabRef}
        group="Minimized Spawn an agent"
        testId="spawn-dock-tab"
        title="Spawn"
        detail={docked.label}
        open={{ name: restore, hint: restore, run: docked.restore, ref: restoreRef }}
        close={{ name: 'Discard the minimized agent draft', hint: 'Discard the draft', run: docked.discard }}
      />
      <OnceTip id="spawn.minimized" byTouch="The Spawn dialog is minimized to this tab. Tap it to pick up your draft where you left off; × discards the draft." anchorRef={tabRef} placement="top" title="Your draft is parked here">
        The Spawn dialog is minimized to this tab. Click it to pick up your draft where you left off; ×
        discards the draft.
      </OnceTip>
    </>
  );
}
