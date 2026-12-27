/**
 * The board header strip's landing hold (ADR 0038 amendment 2026-12-02): when the project's merge queue holds,
 * it says why, names the files and how much waits ("Landing holds: a merge is unfinished in the project
 * folder, with conflicts in a.ts: finish or abort it · 27 waiting"), in amber, with the buttons that fix it. Nothing
 * while the queue moves, is paused (the status bar says so), or the project does not merge into main.
 */
import { Fragment, useState } from 'react';
import { localLandingHoldActions, localLandingHoldLine, type LocalLandingHold, type LocalLandingHoldAction } from '@oide/protocol';
import { cn } from '@oide/ui';
import { ipcErrorMessage } from '../../../lib/bridge';
import { showMainChanges } from '../../../lib/showChanges';
import { useLanding } from '../../../stores/landing';
import { navigate } from '../../../stores/router';
import { toast } from '../../../stores/ui';

const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-default';

const ACTIONS: Record<LocalLandingHoldAction, { label: string; title: string; run: (projectId: string) => void | Promise<void> }> = {
  // Only opens the block: Accept is there, and main confirms it natively.
  review_checks: { label: 'Review and accept checks', title: "The project's checks, in Settings › Projects", run: (projectId) => navigate('settings', { section: 'projects', anchor: 'checks', projectId }) },
  try_again: { label: 'Try again', title: 'Push to the remote once more, for this project only', run: (projectId) => useLanding.getState().retry(projectId) },
  change_landing: { label: 'Change how work lands', title: 'How work lands, in Settings › Projects', run: (projectId) => navigate('settings', { section: 'projects', anchor: 'landing', projectId }) },
  show_changes: { label: 'Show changes', title: 'The main checkout, in Source control', run: showMainChanges },
};

/** The buttons that fix a hold (`localLandingHoldActions`), the same on the board and in Review. */
export function LandingHoldActions({ projectId, reason, className }: { projectId: string; reason: LocalLandingHold; className: string }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: LocalLandingHoldAction) => {
    setBusy(true);
    try {
      await ACTIONS[action].run(projectId);
    } catch (err) {
      toast(`Couldn't ${ACTIONS[action].label.toLowerCase()}: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return localLandingHoldActions(reason).map((action, i) => (
    <Fragment key={action}>
      {i > 0 ? ' · ' : ' '}
      <button type="button" className={cn(LINK, className)} title={ACTIONS[action].title} disabled={busy} onClick={() => void run(action)}>
        {ACTIONS[action].label}
      </button>
    </Fragment>
  ));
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
      <LandingHoldActions projectId={projectId} reason={hold.reason} className="text-[12px]" />
    </div>
  );
}
