import { useEffect, useRef } from 'react';
import { Icon } from '@oide/ui';
import { useSpawnDock } from '../../stores/spawnDock';
import { OnceTip } from '../OnceTip';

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
  return (
    <>
      <div
        ref={tabRef}
        role="group"
        aria-label="Minimized Spawn an agent"
        data-testid="spawn-dock-tab"
        className="h-[22px] min-w-0 max-w-[320px] phone:h-[46px] phone:max-w-none shrink flex items-center rounded-[5px] phone:rounded-md border border-line-3 bg-card text-ink-2"
      >
        <button
          ref={restoreRef}
          type="button"
          onClick={docked.restore}
          title={`Restore Spawn an agent: ${docked.label}`}
          aria-label={`Restore Spawn an agent: ${docked.label}`}
          className="h-full min-w-0 phone:flex-1 flex items-center gap-1.5 pl-2 phone:pl-3 pr-1.5 phone:pr-3 border-0 rounded-l-[5px] bg-transparent text-[11.5px] phone:text-[13px] text-ink-2 hover:bg-selected hover:text-ink focus-visible:bg-selected"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" aria-hidden="true" />
          <span className="shrink-0 font-semibold text-ink">Spawn</span>
          <span className="min-w-0 phone:flex-1 text-left truncate">{docked.label}</span>
          <Icon name="restore" size={12} className="shrink-0 text-ink-3" />
        </button>
        <button
          type="button"
          onClick={docked.discard}
          aria-label="Discard the minimized agent draft"
          title="Discard the draft"
          className="h-full w-[22px] phone:w-11 shrink-0 flex items-center justify-center border-0 border-l border-line-3 rounded-r-[5px] bg-transparent text-ink-3 hover:bg-selected hover:text-ink focus-visible:bg-selected"
        >
          <Icon name="close" size={12} />
        </button>
      </div>
      <OnceTip id="spawn.minimized" byTouch="The Spawn dialog is minimized to this tab. Tap it to pick up your draft where you left off; × discards the draft." anchorRef={tabRef} placement="top" title="Your draft is parked here">
        The Spawn dialog is minimized to this tab. Click it to pick up your draft where you left off; ×
        discards the draft.
      </OnceTip>
    </>
  );
}
