/**
 * The board header strip's landing hold (ADR 0038 amendment 2026-12-02): when the project's merge queue holds,
 * it says why, names the files and how much waits ("Landing holds: a merge is unfinished in the project
 * folder, with conflicts in a.ts: finish or abort it · 27 waiting"), in amber, with the buttons that fix it. Nothing
 * while the queue moves, is paused (the status bar says so), or the project does not merge into main. Work that waits
 * for its next try, or that the queue stopped landing, is named here too with its last error (`LandingHoldBar`). A hold
 * that ends with commands in a terminal has them in a row under the strip (`LandingHoldRow`): the strip is one line and
 * cuts text short. On a phone the hold and the waiting work are rows of their own there, in full (`STRIP_ROW`).
 */
import { Fragment, useState } from 'react';
import { localLandingHoldActions, localLandingHoldFix, localLandingHoldLine, type LocalLandingHold, type LocalLandingHoldAction } from '@oide/protocol';
import { cn } from '@oide/ui';
import { LandingHoldFix } from '../../../components/LandingHoldFix';
import { ipcErrorMessage } from '../../../lib/bridge';
import { landingWaits } from '../../../lib/landingWaits';
import { usePhone } from '../../../lib/phone';
import { openProjectSettings } from '../../../lib/projectSettings';
import { showMainChanges } from '../../../lib/showChanges';
import { useAgents } from '../../../stores/agents';
import { useLanding } from '../../../stores/landing';
import type { SettingsFrom } from '../../../stores/router';
import { toast } from '../../../stores/ui';
import { STRIP_ROW, STRIP_TEXT } from '../ArtifactHeader';

const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer whitespace-nowrap disabled:opacity-60 disabled:cursor-default';

const ACTIONS: Record<LocalLandingHoldAction, { label: string; title: string; run: (projectId: string, reason: LocalLandingHold, from?: SettingsFrom) => void | Promise<void> }> = {
  // Only opens the block: Accept is there, and main confirms it natively.
  review_checks: { label: 'Review and accept checks', title: "The project's checks, in Settings › Projects", run: (projectId, _reason, from) => openProjectSettings(projectId, 'checks', from) },
  try_again: { label: 'Try again', title: 'Push to the remote once more, for this project only', run: (projectId) => useLanding.getState().retry(projectId) },
  change_landing: { label: 'Change how work lands', title: 'How work lands, in Settings › Projects', run: (projectId, _reason, from) => openProjectSettings(projectId, 'landing', from) },
  show_changes: { label: 'Show changes', title: 'The main checkout, in Source control', run: (projectId) => showMainChanges(projectId) },
  copy_commands: {
    label: 'Copy commands',
    title: 'Copy the commands to run in a terminal on the computer oIDE runs on',
    run: async (_projectId, reason) => {
      await navigator.clipboard.writeText((localLandingHoldFix(reason)?.commands ?? []).join('\n'));
      toast('Commands copied', 'success');
    },
  },
};

/** The buttons that fix a hold (`localLandingHoldActions`), the same on the board and in Review. With `boardId`, Settings offers the way back to that board. */
export function LandingHoldActions({ projectId, boardId, reason, className }: { projectId: string; boardId?: string; reason: LocalLandingHold; className: string }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: LocalLandingHoldAction) => {
    setBusy(true);
    try {
      await ACTIONS[action].run(projectId, reason, boardId ? { boardId } : undefined);
    } catch (err) {
      toast(`Couldn't ${ACTIONS[action].label.toLowerCase()}: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return localLandingHoldActions(reason).map((action, i) => (
    <Fragment key={action}>
      {i > 0 ? <span data-separator=""> · </span> : ' '}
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

export function LandingHoldBar({ projectId, boardId }: { projectId: string; boardId: string }) {
  const hold = useLandingHold(projectId);
  const phone = usePhone();
  /** On a phone, where no tooltip lists them: every wait shows, not only the first. */
  const [all, setAll] = useState(false);
  const status = useLanding((s) => s.status);
  const byId = useAgents((s) => s.byId);
  const waits = landingWaits(status.projects.find((p) => p.projectId === projectId), status.paused).map((w) => `${byId[w.agentId]?.title ?? 'An agent'}: ${w.text}`);
  if (!hold && !waits.length) return null;
  return (
    <>
      {hold && (
        <div className={cn('flex-initial min-w-0 flex items-center gap-2 phone:[&>[data-separator]]:hidden', STRIP_ROW)} data-testid="landing-hold">
          <span role="status" tabIndex={0} title={hold.line} className={cn('min-w-0 truncate text-[12px] text-warn rounded-sm', STRIP_TEXT)} data-testid="landing-hold-line">
            {hold.line}
          </span>
          <LandingHoldActions projectId={projectId} boardId={boardId} reason={hold.reason} className="text-[12px] touch:min-h-11" />
        </div>
      )}
      {phone && waits.length > 0 && (
        <div className={cn('flex items-center', STRIP_ROW)}>
          <div role="status" className={cn('text-warn', STRIP_TEXT)} data-testid="landing-waits">
            {(all ? waits : waits.slice(0, 1)).map((w, i) => (
              <p key={i} className="m-0 not-first:mt-1">
                {w}
              </p>
            ))}
          </div>
          {waits.length > 1 && (
            <button type="button" className={cn(LINK, 'text-[12px] touch:min-h-11')} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show less' : `and ${waits.length - 1} more`}
            </button>
          )}
        </div>
      )}
      {!phone && waits.length > 0 && (
        <span role="status" tabIndex={0} title={waits.join('\n')} className="flex-initial min-w-0 truncate text-[12px] text-warn rounded-sm" data-testid="landing-waits">
          {waits[0]}
          {waits.length > 1 && ` · and ${waits.length - 1} more`}
        </span>
      )}
    </>
  );
}

/** Under the strip (on a phone in it, under the hold): the commands that end the project's hold, in full. Nothing for a hold that needs none. */
export function LandingHoldRow({ projectId }: { projectId: string }) {
  const hold = useLandingHold(projectId);
  if (!hold || !localLandingHoldFix(hold.reason)) return null;
  return (
    <div className="px-5 pb-2 border-b border-line bg-panel text-[12px] text-ink-2 phone:w-full phone:px-0 phone:border-b-0" data-testid="landing-hold-row">
      <LandingHoldFix reason={hold.reason} />
    </div>
  );
}
