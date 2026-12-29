import { useEffect, useId, useState } from 'react';
import { LOCAL_LANDING_BATCH_MAX, landingBatchOf, landingModeOf, localLandingHoldDetailText, type LandingMode, type Project, type Settings } from '@oide/protocol';
import { Button, Toggle, cn } from '@oide/ui';
import { useLanding } from '../../stores/landing';
import { usePrUnavailable, type PrAvailability } from '../../stores/prAvailability';
import { copyText } from '../Focus/actions';
import { useAcceptChecks, useProjectChecks } from '../Review/ProjectChecks';
import { ProjectAutoMerge } from './ProjectAutoMerge';
import type { ProjectChecksState } from './ProjectChecksEditor';
import { Rd, Row, inp, outlineBtn, savePatch } from './ui';

/** Why "Merge into main" cannot be chosen for a project without declared checks (main refuses it too). */
export const NO_CHECKS_FOR_MERGE_MAIN = 'Declare checks first: oIDE merges only after they pass.';

/** "Merge into main" is on, but the declared checks are not accepted on this computer: the queue holds all of it. */
export const CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN = "Nothing lands yet: accept this project's checks";

/** Why "Pull request" cannot work without a git remote. Main's own reason also names the command, which `NoRemoteHelp` shows with Copy. */
export const NO_REMOTE_FOR_PULL_REQUEST = 'This project has no git remote to open a pull request against.';

/** Why oIDE can't open pull requests for a project, from `usePrUnavailable`. */
export const prUnavailableText = (noPr: PrAvailability): string => (noPr.missing === 'remote' ? NO_REMOTE_FOR_PULL_REQUEST : (noPr.reason ?? 'oIDE cannot open pull requests for this project.'));

/** Saves how a project's work lands; null when it was not saved (it says why). "Merge into main" merges and pushes; "And push main" turns the push off. */
export const saveLandingMode = (projectId: string, next: LandingMode): Promise<Settings | null> =>
  savePatch({ agents: { landing: { mode: { [projectId]: next }, ...(next === 'merge_main' ? { localMerge: { [projectId]: { push: true } } } : {}) } } });

/** What to run in the project folder when the project has no git remote. */
export const ADD_REMOTE_COMMAND = 'git remote add origin <url>';

/** One line under each option: exactly what oIDE will do. */
export const LANDING_OPTIONS: ReadonlyArray<{ value: LandingMode; label: string; desc: string }> = [
  {
    value: 'manual',
    label: 'Manual',
    desc: 'Nothing lands without a click: you open the pull request or merge from Review.',
  },
  {
    value: 'pull_request',
    label: 'Pull request',
    desc: "When work is Verified, oIDE opens its pull request, or pushes to the one already open. The forge's CI and your team's rules take over from there.",
  },
  {
    value: 'merge_main',
    label: 'Merge into main',
    desc: "No pull request. When work is Verified, oIDE merges main into it, runs the project's checks on that merged tree, and merges it into main and pushes only if they pass and the work is unchanged. Oldest first, several together when you allow it.",
  },
];

/**
 * Settings › Projects › How work lands (ADR 0038 amendment "One choice per project"). Per project, on this
 * computer, Manual by default; trusted projects only. Main confirms "Merge into main" natively the first
 * time and refuses it without declared checks; nothing in the repository can change the choice.
 */
export function ProjectLanding({
  project,
  settings,
  checks: shared,
  onRulesUnreadable,
  onSaved,
}: {
  project: Project;
  settings: Settings;
  /** The project panel's checks state (one read for the panel); without it, this reads its own. */
  checks?: ProjectChecksState;
  /** The forge switch could not read the base branch rules (the panel's "Can't read branch rules" chip). */
  onRulesUnreadable?: (unreadable: boolean) => void;
  /** A change was saved (the Autopilot screen counts it): the choice, "And push main", the batch, the forge switch or the checks accepted here. */
  onSaved?: (what: 'mode' | 'push' | 'batch' | 'auto_merge' | 'checks_accept') => void;
}) {
  const mode = landingModeOf(settings, project.id);
  const push = settings.agents.landing.localMerge[project.id]?.push === true;
  const batch = landingBatchOf(settings, project.id);
  const forgeOn = settings.agents.landing.autoMerge[project.id]?.on === true;
  const [busy, setBusy] = useState(false);
  const own = useProjectChecks(project.trusted && !shared ? project.id : undefined, project.trusted);
  const { info: checks, reload } = shared ?? own;
  const { busy: accepting, accept } = useAcceptChecks(project.id, reload);
  const showForge = mode === 'pull_request' || (mode === 'manual' && forgeOn);
  // The forge block is not shown: nothing of it can be unreadable.
  useEffect(() => {
    if (!showForge) onRulesUnreadable?.(false);
  }, [showForge, onRulesUnreadable]);
  const held = useLanding((s) => s.status.projects.find((p) => p.projectId === project.id));
  const groupId = useId();
  const name = `landing-mode-${project.id}`;

  const noChecks = checks !== null && checks.checks.length === 0;
  const notAccepted = checks !== null && !noChecks && !checks.accepted;
  // Once the checks are accepted, a "no accepted checks" hold is only the queue's last look: it looks again at once.
  const hold = held?.holding === 'no_checks' && checks !== null ? undefined : held?.holding;
  const gateOff = !settings.agents.verification.checks && !settings.agents.verification.reviewer;
  // Said under Pull request before it is chosen too: without a remote or gh, it can only fail once work is finished.
  const noPr = usePrUnavailable(project.trusted ? project.id : undefined);
  const noPrReason = noPr && `${mode === 'pull_request' ? 'Idle: ' : ''}${prUnavailableText(noPr)}`;

  const choose = async (next: LandingMode) => {
    setBusy(true);
    const saved = await saveLandingMode(project.id, next);
    setBusy(false);
    if (saved) onSaved?.('mode');
  };
  const savePush = async (v: boolean) => {
    setBusy(true);
    const saved = await savePatch({ agents: { landing: { localMerge: { [project.id]: { push: v } } } } });
    setBusy(false);
    if (saved) onSaved?.('push');
  };
  const saveBatch = async (n: number) => {
    setBusy(true);
    const saved = await savePatch({ agents: { landing: { batch: { [project.id]: n } } } });
    setBusy(false);
    if (saved) onSaved?.('batch');
  };

  if (!project.trusted) {
    return <Rd className="block py-2 text-ink-4">Trust this project to choose how its work lands: oIDE opens no pull request and merges nothing in an untrusted project.</Rd>;
  }
  return (
    <>
      <div data-setting={`agents.landing.mode.${project.id}`} className="py-3.5 border-b border-line-6 flex flex-col gap-2.5">
        <span id={`${groupId}-t`} className="font-semibold">
          How work lands
        </span>
        <Rd id={`${groupId}-d`}>
          What oIDE does once an agent's work is Verified (its checks and reviewer passed, nothing changed since). Never for work that needs a person, failed or changed, or whose card is in
          Won't do. On this computer only: nothing in the repository can change it.
        </Rd>
        <fieldset className="flex flex-col gap-2 m-0 p-0 border-0" aria-labelledby={`${groupId}-t`} aria-describedby={`${groupId}-d`}>
          {LANDING_OPTIONS.map((o) => {
            const disabled = busy || (o.value === 'merge_main' && mode !== 'merge_main' && noChecks);
            const why = o.value === 'merge_main' && noChecks ? NO_CHECKS_FOR_MERGE_MAIN : o.value === 'pull_request' ? noPrReason : undefined;
            const option = (
              <label key={o.value} className={cn('flex gap-2 items-start touch:min-h-11 touch:py-1.5 box-border', disabled && !busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                <input
                  type="radio"
                  name={name}
                  className="accent-accent mt-[3px]"
                  value={o.value}
                  checked={mode === o.value}
                  disabled={disabled}
                  aria-describedby={`${groupId}-${o.value}`}
                  onChange={() => void choose(o.value)}
                />
                <span className="flex flex-col">
                  <span className="text-[13px] text-ink">{o.label}</span>
                  <span id={`${groupId}-${o.value}`} className="text-[12px] text-ink-3 leading-[1.45]">
                    {o.desc}
                    {why && <span className="block text-warn">{why}</span>}
                  </span>
                </span>
              </label>
            );
            if (o.value !== 'pull_request' || noPr?.missing !== 'remote') return option;
            return (
              <div key={o.value} className="flex flex-col gap-1.5">
                {option}
                <NoRemoteHelp />
              </div>
            );
          })}
        </fieldset>
        {mode === 'pull_request' && gateOff && <Rd className="text-warn">Idle: the verification gate is off (Settings › Agents), so no work reaches Verified.</Rd>}
      </div>
      {showForge && (
        <div className="pl-6">
          {mode === 'manual' && <Rd className="block pt-3">Still on from before: oIDE asks GitHub to merge the verified pull requests you open with the button.</Rd>}
          <ProjectAutoMerge project={project} settings={settings} {...(onRulesUnreadable ? { onRulesUnreadable } : {})} {...(onSaved ? { onSaved: () => onSaved('auto_merge') } : {})} />
        </div>
      )}
      {mode === 'merge_main' && (
        <div className="pl-6">
          <Row
            setting={`agents.landing.localMerge.${project.id}`}
            title="And push main"
            desc="Land each merge on the remote's main with a plain push, never a force-push. The project folder is not on the way: it fast-forwards when your local changes allow, and your own commits there are never published. A push the remote refuses stops the queue."
          >
            {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={push} onChange={(v) => void savePush(v)} />}
          </Row>
          <Row
            setting={`agents.landing.batch.${project.id}`}
            title="Check up to N Verified changes together"
            desc="Waiting changes are merged on top of each other in a worktree of oIDE's own, the checks run once on the result, and all of them land when it passes. When it fails nothing lands, and each goes one at a time, so the one that broke it is found. 1 is always one at a time."
          >
            {({ titleId, descId }) => (
              <select aria-labelledby={titleId} aria-describedby={descId} className={cn(inp, 'w-[74px]')} disabled={busy} value={batch} onChange={(e) => void saveBatch(Number(e.target.value))}>
                {Array.from({ length: LOCAL_LANDING_BATCH_MAX }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
          </Row>
          {(hold || noChecks || notAccepted) && (
            <div className="py-3 border-b border-line-6 flex flex-col gap-1" aria-live="polite">
              {noChecks && <Rd className="text-warn">{NO_CHECKS_FOR_MERGE_MAIN} Until then nothing is merged.</Rd>}
              {notAccepted && (
                <>
                  <Rd className="text-warn">{CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN}</Rd>
                  <Button
                    variant="warn"
                    size={28}
                    className="self-start mt-1"
                    loading={accepting}
                    onClick={() => void accept(checks.hash).then((ok) => ok && onSaved?.('checks_accept'))}
                  >
                    Review and accept
                  </Button>
                </>
              )}
              {hold && !noChecks && !notAccepted && <Rd className="text-warn">The queue is holding: {localLandingHoldDetailText(hold, held?.holdingDetail)}.</Rd>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The two ways forward without a git remote. Beside the option's label, not in it: a click on Copy must not choose the option. */
function NoRemoteHelp() {
  return (
    <div role="group" aria-label="Without a git remote" className="pl-[21px] flex flex-col gap-1.5 text-[12px] text-ink-2 leading-[1.45]">
      <span>To use pull requests, add a remote: run this in the project folder, with your repository's URL.</span>
      <div className="flex items-center gap-2 flex-wrap">
        <code className="px-2.5 py-1.5 rounded-md border border-line-2 bg-chrome font-mono text-[12px] text-ink select-text [overflow-wrap:anywhere]">{ADD_REMOTE_COMMAND}</code>
        <button type="button" aria-label="Copy the command that adds a remote" className={outlineBtn} onClick={() => void copyText(ADD_REMOTE_COMMAND, 'Command copied')}>
          Copy
        </button>
      </div>
      <span>Or work without one: choose Merge into main, then turn off "And push main" under it. Choosing Merge into main turns that on, and with it on nothing lands without a remote.</span>
    </div>
  );
}
