/**
 * The board header strip's landing hold (ADR 0038 amendment 2026-12-02): when the project's merge queue holds,
 * it says why, names the files and how much waits ("Landing holds: a merge is unfinished in the project
 * folder, with conflicts in a.ts: finish or abort it · 27 waiting"), in amber, with Show changes (Source control on the main checkout). Nothing
 * while the queue moves, is paused (the status bar says so), or the project does not merge into main.
 */
import { localLandingHoldLine, type LocalLandingHold } from '@oide/protocol';
import { showMainChanges } from '../../../lib/showChanges';
import { useLanding } from '../../../stores/landing';

const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px] whitespace-nowrap';

/** Holds a person fixes in the main checkout: Show changes takes them there. Not `no_checks` (a config). */
export function holdShowsChanges(reason: LocalLandingHold | undefined): boolean {
  return !!reason && reason !== 'paused' && reason !== 'no_checks';
}

/** The project's hold line and the action that goes with it; undefined when its queue does not hold. */
export function useLandingHold(projectId: string | undefined): { line: string; reason: LocalLandingHold; queued: readonly string[] } | undefined {
  const p = useLanding((s) => (projectId ? s.status.projects.find((x) => x.projectId === projectId) : undefined));
  const line = localLandingHoldLine(p);
  if (!p || !line || !p.holding) return undefined;
  return { line, reason: p.holding, queued: p.queued };
}

export function LandingHoldBar({ projectId }: { projectId: string }) {
  const hold = useLandingHold(projectId);
  if (!hold) return null;
  return (
    <div className="flex-initial min-w-0 flex items-center gap-2" data-testid="landing-hold">
      <span role="status" tabIndex={0} title={hold.line} className="min-w-0 truncate text-[12px] text-warn rounded-sm" data-testid="landing-hold-line">
        {hold.line}
      </span>
      {holdShowsChanges(hold.reason) && (
        <button type="button" className={LINK} onClick={() => showMainChanges(projectId)} aria-label="Show changes in the main checkout (Source control)">
          Show changes
        </button>
      )}
    </div>
  );
}
