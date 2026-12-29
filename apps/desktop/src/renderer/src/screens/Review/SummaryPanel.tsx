import { useEffect, useId, useRef, useState } from 'react';
import { Button, Icon, agentStatusMeta, isTouch } from '@oide/ui';
import { baseConflictHeldLine, designMismatch, designVerdictLine, followUpLine, landingModeOf, needsPerson, prFixHeldLine, resolutionLine, reviewedByLine, unmetCriteria, type AgentSummary, type LandingMode, type CheckResult, type CommandOutput, type HumanPathMatch, type ReviewComment, type ReviewDesignVerdict, type WorktreeInfo } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { mergeAgent, mergedToast } from '../../lib/mergeAgent';
import { targetName, useMergePrediction, useMergePredictions } from '../../stores/mergePrediction';
import { navigate, useRouter } from '../../stores/router';
import { isVerifying, useAgents } from '../../stores/agents';
import { toast } from '../../stores/ui';
import { useLanding, useLandingBatchLine } from '../../stores/landing';
import { useSettings } from '../../stores/settings';
import { hasPendingForPr, useGit, useProjectGit } from '../SourceControl/gitStore';
import { localChangesLabel, shortBranch, syncView } from '../SourceControl/model';
import { runSync } from '../SourceControl/actions';
import { baseName } from './diff';
import { DeployActions } from '../../extensions/DeployActions';
import { ResizableAside } from '../../components/ResizableAside';
import { PANELS } from '../../lib/panels';
import { OnceTip } from '../../components/OnceTip';
import { CardChangeNote } from '../../components/CardChangeNote';
import { BudgetNote } from '../../components/BudgetNote';
import { MergeDialog, MergeStatus, SensitiveWarning } from './MergeDialog';
import { archiveAgent } from '../../stores/archive';
import { useLandsWithoutClick } from '../../lib/useLandsItself';
import { canArchive, worksInProjectFolder } from '../Wall/logic';
import { pushToPullRequest } from '../Wall/actions';
import { MeasuredChecks } from './MeasuredChecks';
import { CardBlock, ReviewedCriteria, hasCardBlock, useReviewCard } from './CardBlock';
import { VerificationSection, useChangedSinceVerified } from './VerificationSection';
import { useProjectChecks } from './ProjectChecks';
import { KeptBothNote } from './KeptBothNote';
import { EvidenceBlock } from './EvidenceBlock';
import { AUTO_MERGE_BY_OIDE, OPENED_BY_OIDE, openPrPage } from '../../components/PrLink';
import { LandingHoldFix } from '../../components/LandingHoldFix';
import { landingWaits } from '../../lib/landingWaits';
import { LandingHoldActions, useLandingHold } from '../Artifacts/Board/LandingHoldBar';

/**
 * Auto-merge through the forge (ADR 0038): oIDE asked GitHub to merge this open PR once its checks
 * pass. Turn off = `gh pr merge --disable-auto`; oIDE then does not ask again for this pull request.
 */
function AutoMergeNote({ agent }: { agent: AgentSummary }) {
  const [busy, setBusy] = useState(false);
  const pr = agent.pr;
  if (!pr?.autoMerge?.on || !pr.autoMerge.byOide || (pr.state !== 'open' && pr.state !== 'draft')) return null;
  const turnOff = async () => {
    setBusy(true);
    try {
      await oide.invoke('git.autoMergeOff', { agentId: agent.id });
      toast(`Auto-merge turned off for PR #${pr.number}. oIDE will not ask again for this pull request.`, 'info');
    } catch (err) {
      toast(`Could not turn auto-merge off: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex items-center gap-2 text-[11.5px] text-ink-3 leading-[1.45]">
      <span className="flex-1 min-w-0">{AUTO_MERGE_BY_OIDE}.</span>
      <Button variant="ghost" size={28} className="rounded-md text-[12px]! shrink-0" loading={busy} onClick={() => void turnOff()} aria-label={`Turn off auto-merge for pull request #${pr.number}`}>
        Turn off
      </Button>
    </span>
  );
}

/**
 * PR auto-fix could not send this Autopilot agent its PR's conflicts (over its budget, the gate working, it
 * cannot be resumed, or its status): why, so a card whose PR conflicts is never silently stuck.
 */
export function PrFixHeldNote({ agent }: { agent: AgentSummary }) {
  const held = agent.prFixHeld;
  if (!held || (agent.pr && agent.pr.number !== held.pr) || (agent.pr && agent.pr.state !== 'open' && agent.pr.state !== 'draft')) return null;
  return (
    <span className="text-[11.5px] text-warn leading-[1.45]" data-testid="pr-fix-held-note">
      {prFixHeldLine(held, agent)}
    </span>
  );
}

/**
 * Keep branches current (ADR 0038): merging what the branch lands on into it conflicts, so oIDE merged
 * nothing. Ask to resolve sends the agent the conflicts (the same flow as the Merge dialog's). When oIDE could
 * not send them on its own yet (work that lands on its own, `held`), it says why.
 */
export function BaseConflictNote({ agent }: { agent: AgentSummary }) {
  const [busy, setBusy] = useState(false);
  const bc = agent.baseConflict;
  if (!bc || agent.mergeConflict) return null;
  const n = bc.files.length;
  // Work that lands on its own: why oIDE could not send the conflicts yet, so the card is never silently stuck.
  const held = baseConflictHeldLine(bc, agent);
  const ask = async () => {
    setBusy(true);
    try {
      const r = await oide.invoke('git.askToResolve', { agentId: agent.id, source: 'keep-current' });
      const when = r.status === 'queued' ? ' It is queued until a slot is free (Settings › Agents › Max running).' : '';
      toast(`Sent the conflicts with ${bc.target} to ${agent.title}.${when}`, 'success');
    } catch (err) {
      toast(`Couldn't send the conflicts: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex items-center gap-2 text-[11.5px] text-warn leading-[1.45]" data-testid="base-conflict-note">
      <span className="flex-1 min-w-0">
        Conflicts with {bc.target}
        {n ? ` in ${n} ${n === 1 ? 'file' : 'files'}` : ''}. oIDE did not merge it into this branch.
        {held ? <span data-testid="base-conflict-held"> {held}</span> : null}
      </span>
      <Button variant="ghost" size={28} className="rounded-md text-[12px]! shrink-0" loading={busy} onClick={() => void ask()} aria-label={`Ask ${agent.title} to resolve the conflicts with ${bc.target}`}>
        Ask to resolve
      </Button>
    </span>
  );
}

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

export interface SummaryPanelProps {
  agent: AgentSummary;
  worktree?: WorktreeInfo;
  comments: ReviewComment[];
  prAvailable?: boolean;
  prReason?: string;
  onSendFeedback(): Promise<void>;
  onJump(path: string, line?: number, side?: 'old' | 'new'): void;
  /** Changed files that configure agents, git or MCP (FileDiff.sensitive), shown before Merge. */
  sensitiveFiles?: Array<{ path: string; reason: string }>;
  /**
   * The worktree has no changes and no commits against its base, and no pull request: there is
   * nothing to push or merge, so the panel offers Archive instead of Open pull request / Merge.
   */
  nothingToPush?: boolean;
  /** On a phone: Summary is the part of Review that shows. */
  shown?: boolean;
}

/** Right column of Review: status, title, worktree → base, agent's summary and checks, feedback, decisions. */
export function SummaryPanel({ agent, worktree, comments, prAvailable, prReason, onSendFeedback, onJump, sensitiveFiles = [], nothingToPush = false, shown = true }: SummaryPanelProps) {
  const meta = agentStatusMeta(agent.status);
  const card = useReviewCard(agent);
  const branch = worktree?.branch ?? agent.branch ?? '';
  const base = (worktree?.baseRef ?? agent.baseRef ?? 'main').replace(/^origin\//, '');
  const pending = comments.filter((c) => !c.sent);
  // A reviewer's unmet acceptance criteria not sent yet: Send feedback sends them first, even with no comment.
  const unmetToSend = agent.reviewVerdict && !agent.reviewVerdict.criteriaSent ? unmetCriteria(agent.reviewVerdict).length : 0;
  // A design mismatch not sent yet goes with it (its differences, once).
  const designToSend = agent.reviewVerdict && !agent.reviewVerdict.designSent ? designMismatch(agent.reviewVerdict).length : 0;
  const sendRef = useRef<HTMLButtonElement>(null);
  const mergeRef = useRef<HTMLButtonElement>(null);
  const [sendState, setSendState] = useState<'idle' | 'busy' | 'sent'>('idle');
  // New comments after a send are not delivered yet: leave the 'sent' state when the pending count grows.
  const prevPending = useRef(pending.length);
  useEffect(() => {
    if (pending.length > prevPending.current) setSendState((s) => (s === 'sent' ? 'idle' : s));
    prevPending.current = pending.length;
  }, [pending.length]);
  const [prBusy, setPrBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [merge, setMerge] = useState<{ step: 'confirm' | 'busy' | 'conflicts' | 'asking'; conflicts: string[]; from?: 'prediction' | 'merge' } | null>(null);
  // The agent's own PR info (kept fresh by main's PR watcher) wins over Source control's cached lookup.
  const pr = agent.pr ?? worktree?.pr;
  // An open (or draft) PR with a number: follow-up work can be pushed to it.
  const openPrInfo = pr?.url && pr.number && (pr.state === 'open' || pr.state === 'draft') ? { url: pr.url, number: pr.number } : undefined;
  // Would Merge conflict? Predicted with git merge-tree (main caches it per pair of commits).
  const forecast = useMergePrediction(agent.id, agent.projectId, Boolean(branch));
  const prediction = forecast.prediction;
  const target = targetName(prediction, base);
  const who = agent.title.length > 28 ? `${agent.title.slice(0, 27)}…` : agent.title;
  // No worktree: the work is already in the checkout. Commit, Push and Archive, never Merge or Open PR.
  const inProjectFolder = worksInProjectFolder(agent);
  // For the Merge dialog: Verified or not, and whether the project has checks at all.
  const changedSinceVerified = useChangedSinceVerified(agent);
  const { info: checksInfo } = useProjectChecks(inProjectFolder ? undefined : agent.projectId);
  const projectChecks = !checksInfo ? undefined : !checksInfo.trusted ? 'untrusted' : (checksInfo.declared ?? checksInfo.checks.length > 0) ? 'declared' : 'none';

  const openMerge = () => {
    setMerge({ step: 'confirm', conflicts: [] });
    // Fresh, with the main checkout's uncommitted files, every time the dialog opens.
    void useMergePredictions.getState().load(agent.id, { refresh: true, withMainStatus: true });
  };

  const askToResolve = async (from: 'prediction' | 'merge') => {
    const back = merge;
    setMerge({ step: 'asking', conflicts: merge?.conflicts ?? [], from });
    try {
      const r = await oide.invoke('git.askToResolve', { agentId: agent.id, source: from });
      setMerge(null);
      const when = r.status === 'queued' ? ' It is queued until a slot is free (Settings › Agents › Max running).' : '';
      toast(`Sent the conflicts to ${agent.title}. Merge again once it submits for review.${when}`, 'success');
      void useMergePredictions.getState().load(agent.id, { refresh: true });
    } catch (err) {
      setMerge(back);
      toast(`Couldn't send the conflicts: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const send = async () => {
    setSendState('busy');
    try {
      await onSendFeedback();
      setSendState('sent');
    } catch (err) {
      setSendState('idle');
      toast(`Couldn't send the feedback: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const openPr = async () => {
    if (pr?.url) {
      void oide.invoke('shell.openExternal', { url: pr.url }).catch(() => {});
      return;
    }
    setPrBusy(true);
    try {
      // Main writes the title and body: the agent's draft, else the project's PR template and title rules.
      const { url } = await oide.invoke('git.openPr', { agentId: agent.id });
      toast('Pull request opened', 'success', { action: { label: 'View', run: () => void oide.invoke('shell.openExternal', { url }).catch(() => {}) } });
      void useGit.getState().load(agent.projectId);
      // Stay busy until the browser has the page, so the button cannot open a second one meanwhile.
      await oide.invoke('shell.openExternal', { url }).catch(() => {});
    } catch (err) {
      toast(`Couldn't open a pull request: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setPrBusy(false);
    }
  };

  const archive = async () => {
    setArchiveBusy(true);
    const ok = await archiveAgent(agent.id, agent.title);
    setArchiveBusy(false);
    // Archived agents leave the Wall (and this screen); go back to it.
    if (ok) navigate('wall');
  };

  const doMerge = async () => {
    setMerge({ step: 'busy', conflicts: [] });
    const outcome = await mergeAgent(agent.id);
    if (outcome.status === 'conflicts') {
      setMerge({ step: 'conflicts', conflicts: outcome.files, from: 'merge' });
      // The merge saw conflicts the prediction did not (or could not): ask main again.
      void useMergePredictions.getState().load(agent.id, { refresh: true });
      return;
    }
    setMerge(null);
    if (outcome.status === 'failed') {
      toast(`Merge failed: ${outcome.why}`, 'error');
      return;
    }
    mergedToast({ projectId: agent.projectId, target }, `Merged ${branch} into ${target}`, outcome.autoStash ? [outcome.autoStash] : []);
    void useGit.getState().load(agent.projectId);
    // Main archives the agent once its branch is fully merged; then there is nothing left to review
    // here: go back to Source control (the toast stays). Not when the user already left this review,
    // and not when the agent is still live (not fully merged): Review stays. If the archive event
    // lands after this reply, Review shows the agent as merged and archived instead.
    const at = useRouter.getState().route;
    const archived = !useAgents.getState().byId[agent.id];
    if (archived && at.screen === 'review' && at.params.agentId === agent.id) navigate('source-control');
  };

  const handConflicts = (files: string[]) => {
    setMerge(null);
    navigate('spawn', {
      projectId: agent.projectId,
      goal: `Merge ${branch} into ${target} and resolve the conflicts in ${files.join(', ')}. Keep the intent of both sides; run the tests before submitting for review.`,
      context: files.map((path) => ({ kind: 'file' as const, path })),
    });
  };

  const sendLabel =
    sendState === 'busy'
      ? 'Sending…'
      : pending.length > 0
        ? `Send ${plural(pending.length, 'comment', 'comments')} to agent`
        : unmetToSend > 0
          ? `Send ${plural(unmetToSend, 'unmet criterion', 'unmet criteria')} to agent`
          : designToSend > 0
            ? `Send ${plural(designToSend, 'design difference', 'design differences')} to agent`
            : 'Send feedback to agent';
  // Nothing pending after a send: the agent has it and is working on it.
  const revising = sendState === 'sent' && pending.length === 0 && unmetToSend === 0 && designToSend === 0;
  const landing = useSettings((s) => (s.settings ? landingModeOf(s.settings, agent.projectId) : 'manual'));
  // Work with an open pull request lands through it: View and Push stay first.
  const hasOpenPr = Boolean(pr?.url) && (pr?.state === 'open' || pr?.state === 'draft');
  const mergeFirst = !hasOpenPr && (landing === 'merge_main' || prAvailable === false);
  // A pull request that exists can be viewed without gh.
  const prBlocked = prAvailable === false && !pr?.url;
  const mergeLabel = `Merge into ${target}`;
  const prLabel = pr?.url ? `View pull request${pr.number ? ` #${pr.number}` : ''}` : prBusy ? 'Opening…' : 'Open pull request';

  // The main button is the way this work lands (Settings › Projects › How work lands), or the one that is possible;
  // the other is the secondary button. So the main button is never a disabled one while the other would work.
  const mergeAction = (
    <>
      <MergeStatus agent={agent} prediction={prediction} />
      <Button ref={mergeRef} variant={mergeFirst ? 'primary' : 'secondary'} size={mergeFirst ? 36 : 32} className="rounded-md" onClick={openMerge}>
        {mergeLabel}
      </Button>
    </>
  );
  const prAction = openPrInfo ? (
    <PushToPr agent={agent} pr={openPrInfo} worktree={worktree} onView={() => void openPr()} />
  ) : (
    <>
      <Button
        variant={mergeFirst ? 'secondary' : 'primary'}
        size={mergeFirst ? 32 : 36}
        className="rounded-md"
        loading={prBusy}
        disabled={prBlocked}
        {...(prBlocked ? { 'aria-describedby': 'pr-unavailable' } : {})}
        onClick={() => void openPr()}
      >
        {prLabel}
      </Button>
      {prBlocked && (
        <span id="pr-unavailable" className="text-[11.5px] text-ink-3 leading-[1.45]">
          {prReason ?? 'Pull requests need the GitHub CLI. Install gh and run gh auth login in a terminal.'}
        </span>
      )}
    </>
  );

  return (
    <ResizableAside
      panel={PANELS.reviewSummary}
      part={{ shown }}
      aria-label="Review summary"
      className="flex flex-col gap-3.5 phone:gap-0 p-4 phone:p-0 bg-panel border-l border-line box-border overflow-auto phone:overflow-hidden"
    >
      {/* On a phone this scrolls and the main actions stay under it; elsewhere the whole panel scrolls as one. */}
      <div className="contents phone:flex phone:flex-col phone:gap-3.5 phone:flex-1 phone:min-h-0 phone:overflow-y-auto phone:p-4 phone:wrap-anywhere">
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold flex items-center gap-1.5" style={{ color: meta.color }}>
            <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full" style={{ background: meta.color }} />
            {isVerifying(agent) ? 'Verifying' : meta.label}
          </span>
          <h1 className="m-0 text-[16px] font-semibold">{agent.title}</h1>
          {branch && !inProjectFolder && (
            <span className="font-mono text-[11.5px] text-ink-3">
              worktree {shortBranch(branch)} → {base}
            </span>
          )}
          {inProjectFolder && <span className="font-mono text-[11.5px] text-ink-3">project folder</span>}
        </div>

        <CardBlock agent={agent} card={card} />

        <CardChangeNote agent={agent} />

        <div className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 leading-normal">
          <h2 className="m-0 text-[12px] font-semibold text-ink-2">Agent's summary</h2>
          <span className="text-ink-2">{agent.review?.summary ?? "The agent hasn't submitted this for review yet. You can still read the diff and leave feedback."}</span>
        </div>

        <BudgetNote agent={agent} />

        {needsPerson(agent) && <NeedsPersonBlock info={agent.needsPerson!} onJump={onJump} />}

        {agent.review && (
          <div className="flex flex-col gap-2">
            <h2 className={`m-0 ${SECTION_LABEL}`}>Checks the agent ran</h2>
            {agent.review.checks.length === 0 && <span className="text-[12.5px] text-ink-3">No checks reported.</span>}
            <ul className="list-none m-0 p-0 flex flex-col gap-2">
              {agent.review.checks.map((c, i) => (
                <CheckRow key={`${c.name}-${i}`} c={c} />
              ))}
            </ul>
          </div>
        )}

        <EvidenceBlock agent={agent} />

        <KeptBothNote agent={agent} />

        <VerificationSection agent={agent} changed={changedSinceVerified} />

        <MeasuredChecks agent={agent} />

        {!agent.reviewOf && <ReviewerSection agent={agent} criteriaHere={card !== 'loading' && !hasCardBlock(agent, card)} />}

        <div className="flex flex-col gap-1.5">
          <h2 className={`m-0 ${SECTION_LABEL}`}>
            Your feedback · {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
          </h2>
          {comments.length === 0 && <span className="text-[12.5px] text-ink-3">{isTouch() ? 'Tap' : 'Click'} a line in the diff to comment on it.</span>}
          <ul className="list-none m-0 p-0 flex flex-col gap-1">
            {comments.map((c) => (
              <li key={c.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => onJump(c.path, c.line, c.side)}
                  className={`w-full text-left bg-transparent border-0 p-0 text-[12.5px] truncate cursor-pointer hover:text-ink touch:min-h-11 ${c.sent ? 'text-ink-3' : 'text-ink-2'}`}
                  title={c.body}
                >
                  {c.author === 'reviewer' ? `Reviewer${c.severity ? ` (${c.severity})` : ''} · ` : ''}
                  {baseName(c.path)}
                  {c.line !== undefined ? (c.side === 'old' ? ` (removed line ${c.line})` : `:${c.line}`) : ''} · {c.body}
                  {c.sent ? ' (sent)' : ''}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex-1" />
        <DeployActions agent={agent} />
        {sensitiveFiles.length > 0 && <SensitiveWarning files={sensitiveFiles} onJump={onJump} />}
      </div>
      <div
        role="group"
        aria-label="Decide"
        className="flex flex-col gap-2 phone:shrink-0 phone:max-h-[60%] phone:overflow-y-auto phone:px-4 phone:py-2.5 phone:border-t phone:border-line"
      >
        <Button ref={sendRef} variant="secondary" size={36} className="rounded-md" disabled={sendState === 'busy' || (pending.length === 0 && unmetToSend === 0 && designToSend === 0)} onClick={() => void send()}>
          {sendLabel}
        </Button>
        <OnceTip id="review.feedback" byTouch="Tap any line in the diff to comment on it. Your comments collect here; send them all at once and the agent revises its work in the same worktree. Come back when it is ready again." anchorRef={sendRef} placement="left" title="Ask for changes">
          Click any line in the diff to comment on it. Your comments collect here; send them all at once and the agent
          revises its work in the same worktree. Come back when it is ready again.
        </OnceTip>
        <span role="status" aria-live="polite" className="text-[11.5px] text-ink-3 leading-[1.45] empty:hidden">
          {revising ? 'Feedback sent · agent is revising' : ''}
        </span>
        {inProjectFolder ? (
          <ProjectFolderActions agent={agent} busy={archiveBusy} onArchive={() => void archive()} />
        ) : agent.pushedTo ? (
          <PushedElsewhere agent={agent} pushed={agent.pushedTo} busy={archiveBusy} onArchive={() => void archive()} />
        ) : nothingToPush ? (
          <NothingToPush agent={agent} base={base} busy={archiveBusy} onArchive={() => void archive()} />
        ) : (
          <>
            {mergeFirst ? mergeAction : prAction}
            {/* Without pull requests, "Will land as a pull request" would not be true. */}
            {!(landing === 'pull_request' && prBlocked) && <LandingNote agent={agent} base={base} {...(pr?.url ? {} : { action: mergeFirst ? mergeLabel : 'Open pull request' })} />}
            {agent.pr?.openedBy === 'oide' && <span className="text-[11.5px] text-ink-3 leading-[1.45]">{OPENED_BY_OIDE}</span>}
            <AutoMergeNote agent={agent} />
            <PrFixHeldNote agent={agent} />
            <BaseConflictNote agent={agent} />
            {mergeFirst ? prAction : mergeAction}
            <OnceTip id="review.merge-locally" anchorRef={mergeRef} placement="left" title="No pull request needed">
              Happy with it? Merge the agent's branch straight into {target} on this computer. oIDE checks for conflicts
              first and, if there are any, can send them back to the agent to resolve.
            </OnceTip>
          </>
        )}
      </div>

      <MergeDialog
        state={inProjectFolder ? null : merge}
        agentTitle={who}
        branch={branch}
        target={target}
        prediction={prediction}
        predicting={forecast.loading}
        resolving={Boolean(agent.mergeConflict)}
        sensitiveFiles={sensitiveFiles}
        needsPerson={needsPerson(agent) ? agent.needsPerson : undefined}
        gate={{ verification: agent.verification, checksRun: agent.checksRun, projectChecks, changedSinceVerified }}
        onClose={() => setMerge(null)}
        onMerge={() => void doMerge()}
        onAsk={(from) => void askToResolve(from)}
        onHandOff={(files) => handConflicts(files)}
      />
    </ResizableAside>
  );
}

/**
 * How this work lands on its own (Settings › Projects › How work lands): one quiet line under the buttons.
 * Nothing for Manual. Work that needs a person never lands on its own, whatever the mode.
 */
export function landingNoteText(mode: LandingMode, agent: Pick<AgentSummary, 'verification' | 'needsPerson'>, base: string): string | undefined {
  if (mode === 'manual') return undefined;
  if (needsPerson(agent) || agent.verification?.state === 'needs-person') return 'Needs a person: oIDE will not land it on its own.';
  if (mode === 'merge_main') return `Will merge into ${base} once checks pass`;
  return agent.verification?.state === 'verified' ? 'Will land as a pull request' : 'Will land as a pull request once Verified';
}

/** `action`: the label of the button above that lands the work now. While oIDE lands it itself, the note says no click is needed. */
export function LandingNote({ agent, base, action }: { agent: AgentSummary; base: string; action?: string }) {
  const mode = useSettings((s) => (s.settings ? landingModeOf(s.settings, agent.projectId) : 'manual'));
  const hold = useLandingHold(agent.projectId);
  const together = useLandingBatchLine(agent);
  const onItsOwn = useLandsWithoutClick(agent);
  const queue = useLanding((s) => s.status);
  const text = mode === 'merge_main' && together ? together : landingNoteText(mode, agent, base);
  if (!text) return null;
  // Queued behind a hold of the project's merge queue: why it waits, not a bare "will merge".
  if (mode === 'merge_main' && hold?.queued.includes(agent.id)) {
    return (
      <span className="text-[11.5px] text-warn leading-[1.45]" data-testid="landing-note">
        {hold.line}
        <LandingHoldActions projectId={agent.projectId} reason={hold.reason} className="text-[11.5px]" />
        <LandingHoldFix reason={hold.reason} />
      </span>
    );
  }
  // Out of the queue until its next try, or for good: the last error, and what comes next.
  const wait = mode === 'merge_main' ? landingWaits(queue.projects.find((p) => p.projectId === agent.projectId), queue.paused).find((w) => w.agentId === agent.id) : undefined;
  if (wait) {
    return (
      <span className="text-[11.5px] text-warn leading-[1.45] break-words" data-testid="landing-note">
        {wait.text}
      </span>
    );
  }
  return (
    <span className="text-[11.5px] text-ink-3 leading-[1.45]" data-testid="landing-note">
      {text}
      {action && onItsOwn && `. No click needed: ${action} does it now.`}
    </span>
  );
}

/** Why a changed file always needs a person, in the words of Settings and the project's config. */
export function humanPathReason(m: HumanPathMatch): string {
  switch (m.source) {
    case 'package-json':
      return packageJsonReasonText(m.why);
    case 'scripts':
      return 'changes the scripts of package.json (the checks run them)';
    case 'unreadable':
      return m.path ? 'its path could not be checked safely' : 'the changes could not be checked';
    case 'global':
      return `matches ${m.pattern} (your settings)`;
    case 'project':
      return `matches ${m.pattern} (this project's .oide/config.json)`;
    default:
      return `matches ${m.pattern} (built in)`;
  }
}

/** Which part of a package.json needs a person (ADR 0035 amendment 2026-12-02), as one sentence. */
export function packageJsonReasonText(why: HumanPathMatch['why']): string {
  const name = why?.name ?? '';
  switch (why?.kind) {
    case 'check-script':
      return why.check ? `changes the ${name} script used by the ${why.check} check` : `changes the ${name} script the checks run`;
    case 'lifecycle':
      return `changes the ${name} script, which npm or pnpm runs on its own`;
    case 'dependencies':
      return `changes ${name} (installing runs package code)`;
    case 'package-manager':
      return `changes ${name} (how packages are installed and which commands the scripts find)`;
    case 'unknown-checks':
      return why.check
        ? `changes the ${name} script, and the ${why.check} check's command cannot be followed to the scripts it runs`
        : `changes the ${name} script, and oIDE could not work out which scripts the checks run`;
    default:
      return name === 'scripts' ? 'its scripts could not be read' : 'it could not be read as JSON';
  }
}

/**
 * Work that touches paths that always need a person (ADR 0035): the files and the pattern that caught
 * each one. Amber, never green: this work is not Verified and oIDE never opens or merges it on its own.
 */
function NeedsPersonBlock({ info, onJump }: { info: NonNullable<AgentSummary['needsPerson']>; onJump(path: string): void }) {
  const more = info.count - info.sample.length;
  return (
    <section aria-labelledby="needs-person-title" className="flex flex-col gap-1.5 p-3 rounded-lg border border-warn text-[12.5px] leading-normal">
      <h2 id="needs-person-title" className="m-0 flex gap-2 items-center text-[12.5px] font-semibold text-warn">
        <Icon name="eye" size={16} />
        Needs a person
      </h2>
      <span className="text-ink-2">
        {info.count === 1 ? 'This change touches a path' : 'These changes touch paths'} that always need a person. This work is never marked Verified and is never opened or merged on its own.
      </span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
        {info.sample.map((m, i) => (
          <li key={`${m.path}-${i}`} className="min-w-0 flex flex-col">
            {m.path && m.source !== 'unreadable' ? (
              <button type="button" onClick={() => onJump(m.path)} className="bg-transparent border-0 p-0 text-left font-mono text-[12px] text-ink cursor-pointer hover:underline break-all touch:min-h-11">
                {m.path}
              </button>
            ) : m.path ? (
              <span className="font-mono text-[12px] text-ink break-all">{m.path}</span>
            ) : null}
            <span className="text-[11.5px] text-ink-3">{humanPathReason(m)}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <span className="text-[11.5px] text-ink-3">and {more} more</span>}
    </section>
  );
}

type ReviewerState = CommandOutput<'review.reviewerState'>;

/** A reviewer agent that is still working (finished ones keep their verdict on the builder). */
const REVIEWER_DONE = new Set<AgentSummary['status']>(['done', 'stopped', 'error']);

const SEVERITY_ORDER = ['blocker', 'major', 'minor'] as const;

/** "1 blocker · 2 major · 0 minor". */
export function severityLine(sev: { blocker: number; major: number; minor: number }): string {
  return SEVERITY_ORDER.map((k) => `${sev[k]} ${k}`).join(' · ');
}

/**
 * Independent review (ADR 0034): ask a read-only reviewer agent to check the work, follow it while
 * it runs, and show the verdict it recorded. The verdict summary is the reviewer's text: untrusted,
 * rendered as plain text only. `criteriaHere`: the work has no card block, so its criteria show with the verdict.
 */
function ReviewerSection({ agent, criteriaHere }: { agent: AgentSummary; criteriaHere: boolean }) {
  const reasonId = useId();
  const [state, setState] = useState<ReviewerState>();
  const [busy, setBusy] = useState(false);
  const liveId = useAgents((s) => Object.values(s.byId).find((a) => a.reviewOf === agent.id && !REVIEWER_DONE.has(a.status))?.id);
  const verdict = agent.reviewVerdict;
  const diff = agent.diff;
  const verdictRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let cancelled = false;
    oide.invoke('review.reviewerState', { agentId: agent.id }).then(
      (r) => {
        if (!cancelled) setState(r);
      },
      () => {
        if (!cancelled) setState(undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [agent.id, agent.status, verdict?.at, diff?.files, diff?.additions, diff?.deletions, liveId]);

  const reviewerId = liveId ?? state?.reviewerId;
  const request = async () => {
    setBusy(true);
    try {
      await oide.invoke('review.requestReview', { agentId: agent.id });
    } catch (err) {
      toast(`Couldn't start a review: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const reviewing = Boolean(reviewerId);
  const canStart = Boolean(state?.canStart) && !reviewing;
  const reason = !reviewing && state && !state.canStart ? state.reason : undefined;
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Independent review">
      <h2 className={`m-0 ${SECTION_LABEL}`}>Independent review</h2>
      {verdict && (
        <div className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 leading-normal" data-testid="review-verdict">
          <span ref={verdictRef} className="self-start text-[12.5px] font-semibold" style={{ color: verdict.result === 'pass' ? '#7FC8A9' : '#F08A8A' }}>
            {verdict.result === 'pass' ? 'Pass' : 'Fail'}
          </span>
          <span className="text-[12px] text-ink-3" data-testid="review-verdict-cli">
            {reviewedByLine(verdict)}
          </span>
          {verdict.resolution && (
            <span className="text-[12px] text-ink-3" data-testid="review-verdict-scope">
              {resolutionLine(verdict)}: {verdict.resolution.files.join(', ')}
            </span>
          )}
          {verdict.followUp && (
            <span className="text-[12px] text-ink-3" data-testid="review-verdict-follow-up">
              {followUpLine(verdict)}
            </span>
          )}
          <span className="text-[12px] text-ink-3">{severityLine(verdict.severities)}</span>
          {criteriaHere && <ReviewedCriteria agent={agent} />}
          {verdict.summary && <span className="text-ink-2 whitespace-pre-wrap break-words">{verdict.summary}</span>}
          {state?.changedSinceReview && <span className="text-[12px] text-warn">Changed since this review</span>}
        </div>
      )}
      {verdict?.design && <DesignVerdictBlock design={verdict.design} />}
      {/* Due together with the checks tip: the verdict, then its criteria (ReviewedCriteria), each after the one before. */}
      <OnceTip id="review.verdict" anchorRef={verdictRef} when={Boolean(verdict)} delayMs={700} placement="left" title="A second opinion">
        A separate agent reviewed this work read-only. Send its findings back to the builder, or dismiss them.
      </OnceTip>
      {reviewing ? (
        <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <span>Reviewing…</span>
          <Button variant="ghost" size={28} className="rounded-md" onClick={() => navigate('focus', { agentId: reviewerId! })}>
            Open the reviewer
          </Button>
        </div>
      ) : (
        <>
          <Button variant="secondary" size={36} className="rounded-md" loading={busy} disabled={!canStart} aria-describedby={reason ? reasonId : undefined} onClick={() => void request()}>
            Request a review
          </Button>
          {reason && (
            <span id={reasonId} className="text-[11.5px] text-ink-3 leading-[1.45]">
              {reason}
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** Colour of each design result: matches green, minor amber, mismatch red, not checked quiet. */
const DESIGN_TONE: Record<ReviewDesignVerdict['result'], string> = {
  matches: '#7FC8A9',
  minor: '#F2C078',
  mismatch: '#F08A8A',
  not_checked: '#9AA3AE',
};

/**
 * The reviewer's design verdict, under its verdict (ADR 0034 amendment): how the built screens compare with the
 * design linked on the card, and each difference it listed. The findings are the reviewer's text: plain text only.
 */
function DesignVerdictBlock({ design }: { design: ReviewDesignVerdict }) {
  return (
    <div className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 leading-normal" role="group" aria-label="Design check" data-testid="review-verdict-design">
      <span className="self-start text-[12.5px] font-semibold" style={{ color: DESIGN_TONE[design.result] }}>
        {designVerdictLine(design)}
      </span>
      {design.result !== 'not_checked' && design.designs !== undefined && (
        <span className="text-[12px] text-ink-3">
          Compared with {plural(design.designs, 'design render', 'design renders')}
        </span>
      )}
      {design.findings.length > 0 && (
        <ul className="m-0 pl-4 list-disc flex flex-col gap-1 text-[12.5px] text-ink-2">
          {design.findings.map((f, i) => (
            <li key={i} className="whitespace-pre-wrap break-words">
              {f}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the worktree has that the PR does not: "2 new commits and 1 uncommitted file". Empty when up to date (or unknown). */
export function pendingForPr(worktree: Pick<WorktreeInfo, 'unpushed' | 'uncommitted'> | undefined): string {
  if (!worktree) return '';
  const parts: string[] = [];
  if (worktree.unpushed) parts.push(plural(worktree.unpushed, 'new commit', 'new commits'));
  if (worktree.uncommitted) parts.push(plural(worktree.uncommitted, 'uncommitted file', 'uncommitted files'));
  return parts.join(' and ');
}

/**
 * The branch has an open PR: follow-up work (new commits, files the agent left uncommitted) goes up
 * to it with Push to PR; View pull request stays next to it. With nothing to send (or the push state
 * not known yet), only View pull request shows.
 */
function PushToPr({ agent, pr, worktree, onView }: { agent: AgentSummary; pr: { url: string; number: number }; worktree?: WorktreeInfo; onView(): void }) {
  const [busy, setBusy] = useState(false);
  const pending = pendingForPr(worktree);
  const working = agent.status === 'running' || agent.status === 'starting' || agent.status === 'needs-permission';
  const blocked = working && (worktree?.uncommitted ?? 0) > 0;
  const push = async () => {
    setBusy(true);
    await pushToPullRequest(agent.id);
    await useGit.getState().load(agent.projectId);
    setBusy(false);
  };
  const offerPush = busy || hasPendingForPr(worktree);
  const view = (
    <Button variant={offerPush ? 'secondary' : 'primary'} size={offerPush ? 32 : 36} className="rounded-md" icon="external-link" onClick={onView}>
      View pull request #{pr.number}
    </Button>
  );
  if (!offerPush)
    return (
      <>
        {view}
        {worktree?.unpushed !== undefined && (
          <span className="text-[11.5px] text-ink-3 leading-[1.45]">Pull request #{pr.number} has everything in this worktree.</span>
        )}
      </>
    );
  return (
    <>
      <Button variant="primary" size={36} className="rounded-md" icon="arrow-up" disabled={busy || blocked} aria-describedby="push-to-pr" onClick={() => void push()}>
        {busy ? 'Pushing…' : `Push to pull request #${pr.number}`}
      </Button>
      <span id="push-to-pr" className="text-[11.5px] text-ink-3 leading-[1.45]">
        {blocked
          ? `${agent.title} is still working. Push once it stops or submits for review.`
          : pending
            ? `Not on pull request #${pr.number} yet: ${pending}.${worktree?.uncommitted ? ' oIDE commits the files for the agent first.' : ''}`
            : `Sending to pull request #${pr.number}…`}
      </span>
      {view}
    </>
  );
}

/** Where the agent pushed its work (the PR's branch, or the remote branch when gh found no PR for it), and why nothing else is offered. */
export function pushedToText(title: string, pushed: NonNullable<AgentSummary['pushedTo']>): string {
  const pr = pushed.pr;
  if (!pr) return `${title} pushed its work to ${pushed.remote}/${pushed.branch}, not to a branch of its own. There is nothing to open a pull request for or merge from this worktree.`;
  const state = pr.state === 'open' ? '' : ` (${pr.state})`;
  return `${title} pushed its work to ${pushed.branch}, the branch of pull request #${pr.number}${state}. It lands through that pull request: there is nothing to open a pull request for or merge from this worktree.`;
}

/**
 * The agent pushed its work to a pull request that was open before it (AgentPushedTo), e.g. it was asked to fix
 * that PR's conflicts. That PR is where the work lands: View pull request, then Archive the session. Never Open
 * pull request (a second PR with the same commits) or Merge into main (it would land the other PR's work too,
 * past its review).
 */
function PushedElsewhere({ agent, pushed, busy, onArchive }: { agent: AgentSummary; pushed: NonNullable<AgentSummary['pushedTo']>; busy: boolean; onArchive(): void }) {
  const archivable = canArchive(agent);
  const pr = pushed.pr;
  return (
    <>
      {pr && (
        <Button variant="primary" size={36} className="rounded-md" icon="external-link" aria-describedby="pushed-elsewhere" onClick={() => openPrPage(pr.url)}>
          View pull request #{pr.number}
        </Button>
      )}
      <span id="pushed-elsewhere" className="text-[11.5px] text-ink-3 leading-[1.45]" data-testid="pushed-elsewhere">
        {pushedToText(agent.title, pushed)}
      </span>
      <Button
        variant={pr ? 'ghost' : 'primary'}
        size={pr ? 32 : 36}
        className={pr ? 'rounded-md text-[12.5px]!' : 'rounded-md'}
        disabled={busy || !archivable}
        {...(archivable ? {} : { title: 'You can archive the session once the agent stops working.' })}
        onClick={onArchive}
      >
        {busy ? 'Archiving…' : 'Archive session'}
      </Button>
    </>
  );
}

/** Decisions when the branch has nothing to push: archive the session instead of opening an empty PR. */
function NothingToPush({ agent, base, busy, onArchive }: { agent: AgentSummary; base: string; busy: boolean; onArchive(): void }) {
  const archivable = canArchive(agent);
  return (
    <>
      <Button variant="primary" size={36} className="rounded-md" disabled={busy || !archivable} aria-describedby="nothing-to-push" onClick={onArchive}>
        {busy ? 'Archiving…' : 'Archive session'}
      </Button>
      <span id="nothing-to-push" className="text-[11.5px] text-ink-3 leading-[1.45]">
        {archivable
          ? `Nothing to push: this worktree has no changes or commits against ${base}. Archive the session to take it off the Agents screen; you can unarchive it from Agents › Archived.`
          : `Nothing to push yet: this worktree has no changes or commits against ${base}. You can archive the session once the agent stops working.`}
      </span>
    </>
  );
}

/**
 * Decisions for an agent that worked in the project folder: its changes are already in the user's
 * checkout, on whatever branch is checked out, so there is no branch to merge or open a pull request
 * for. What is left is the checkout's own sync: commit the files (in Source control, where the user
 * picks files and writes the message), push the commits, or pull first when the branch is behind.
 */
function ProjectFolderActions({ agent, busy, onArchive }: { agent: AgentSummary; busy: boolean; onArchive(): void }) {
  const sync = useProjectGit(agent.projectId).sync;
  const [syncBusy, setSyncBusy] = useState(false);
  const archivable = canArchive(agent);
  const dirty = sync?.dirtyFiles.length ?? 0;
  const view = sync ? syncView(sync) : undefined;
  // Pull (or the rebase/merge dialog when diverged) and Push; Fetch has nothing to do with this agent's work.
  const remoteAction = view && view.action !== 'Fetch' && !(view.action === 'Push' && sync?.upstream && !sync.ahead) ? view.action : undefined;
  const branch = sync?.branch ?? 'the checked-out branch';
  const runRemote = async () => {
    if (!remoteAction) return;
    setSyncBusy(true);
    await runSync(agent.projectId, remoteAction);
    setSyncBusy(false);
  };
  const remoteLabel = !remoteAction
    ? ''
    : syncBusy
      ? remoteAction === 'Push'
        ? 'Pushing…'
        : 'Pulling…'
      : remoteAction === 'Push'
        ? sync?.upstream
          ? `Push ${sync.ahead} ${sync.ahead === 1 ? 'commit' : 'commits'} on ${branch}`
          : `Push ${branch}`
        : view?.diverged
          ? `Pull ${branch} (rebase or merge)…`
          : `Pull ${branch}`;
  const state = !sync
    ? 'Checking the project folder…'
    : [dirty ? localChangesLabel(sync.dirtyFiles) : 'Nothing uncommitted', view?.label].filter(Boolean).join(' · ');
  // The primary action is the next step: commit first, then push (or pull), then archive.
  const primary: 'commit' | 'remote' | 'archive' = dirty ? 'commit' : remoteAction ? 'remote' : 'archive';
  return (
    <>
      <span id="project-folder-note" className="text-[11.5px] text-ink-3 leading-[1.45]">
        {`${agent.title} worked in the project folder, so its changes are already on ${branch}: there is no worktree to merge. `}
        {state}.
      </span>
      {dirty > 0 && (
        <Button variant="primary" size={36} className="rounded-md" aria-describedby="project-folder-note" onClick={() => navigate('source-control')}>
          Commit in Source control
        </Button>
      )}
      {remoteAction && (
        <Button
          variant={primary === 'remote' ? 'primary' : 'secondary'}
          size={primary === 'remote' ? 36 : 32}
          className="rounded-md"
          {...(remoteAction === 'Push' ? { icon: 'arrow-up' as const } : {})}
          disabled={syncBusy}
          aria-describedby="project-folder-note"
          onClick={() => void runRemote()}
        >
          {remoteLabel}
        </Button>
      )}
      <Button
        variant={primary === 'archive' ? 'primary' : 'ghost'}
        size={primary === 'archive' ? 36 : 32}
        className={primary === 'archive' ? 'rounded-md' : 'rounded-md text-[12.5px]!'}
        disabled={busy || !archivable}
        {...(archivable ? {} : { title: 'You can archive the session once the agent stops working.' })}
        onClick={onArchive}
      >
        {busy ? 'Archiving…' : 'Archive session'}
      </Button>
    </>
  );
}

function CheckRow({ c }: { c: CheckResult }) {
  const text = c.detail ? `${c.name} · ${c.detail}` : c.name;
  if (c.status === 'passed')
    return (
      <li className="flex gap-2 items-center">
        <Icon name="check" size={16} className="text-ok" title="Passed" />
        {text}
      </li>
    );
  if (c.status === 'failed')
    return (
      <li className="flex gap-2 items-center text-bad">
        <Icon name="close" size={16} title="Failed" />
        {text}
      </li>
    );
  if (c.status === 'warning')
    return (
      <li className="flex gap-2 items-center text-warn">
        <Icon name="alert-circle" size={16} title="Warning" />
        {text}
      </li>
    );
  return (
    <li className="flex gap-2 items-center text-ink-3">
      <Icon name="info" size={16} title="Skipped" />
      {text} (skipped)
    </li>
  );
}
