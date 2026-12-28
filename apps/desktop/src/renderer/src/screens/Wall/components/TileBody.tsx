import { useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { ASK_USER_QUESTION_TOOL, budgetLimitText, overBudgetText, screenshotsLabel, type AgentSummary, type AgentVerification, type ChecksRun, type PermissionRequest } from '@oide/protocol';
import { Button, DiffStat, Icon, IconButton, LinkButton, Tooltip, cn } from '@oide/ui';
import { commandLabel, commandStatusText, splitCommands } from '../../../lib/background';
import { clockText, formatResetTime } from '../../../lib/format';
import { markdownPreview } from '../../../lib/markdownPreview';
import { useTouch } from '../../../lib/phone';
import { useShortcutLabel } from '../../../lib/useKeymap';
import { useSecondClock } from '../../../lib/useSecondClock';
import { INTERRUPTED_PERMISSION_NOTE, isVerifying } from '../../../stores/agents';
import { navigate } from '../../../stores/router';
import { useLandingBatchLine } from '../../../stores/landing';
import { freshnessText, useMergePrediction } from '../../../stores/mergePrediction';
import { useSetting } from '../../../stores/settings';
import { openVaultDialog, useVault } from '../../../stores/vault';
import { useVaultRequest, waitsForModelKey } from '../../../stores/vaultRequests';
import { VisibleText } from '../../../lib/visibleText';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments } from '../../../components/Attachments';
import { PrButton, PrStatus } from '../../../components/PrLink';
import { answerPermission, resumeAgent, sendReply, type PermissionChoice } from '../actions';
import { LimitLink } from './RunningLimit';
import { PrActions, ReviewDiffLink } from './ReviewActions';
import { isPlanApproval } from '../../Focus/model/focus';
import { askedUse } from '../../Focus/model/vaultRequest';
import { checksRunLine, type ChecksTone } from '../../Review/checks';
import { verificationSteps, type StepTone } from '../../Review/verification';
import { OnceTip } from '../../../components/OnceTip';
import { budgetGateLine } from '../../../components/BudgetNote';
import { allowedFromTile, canArchive, interruptionText, isVideoExport, parseActivity, VIDEO_REPLY_PLACEHOLDER, shownPr, stoppedForText, tileBodyKind } from '../logic';
import { SETTLE_MS, useCutOff } from '../line/AnswerStrip';
import { seenOf, useWall } from '../wallState';
import { useArchiveAgent, VideoTakes } from './VideoTakes';
import { askedView, openOnTile, WholeText, wholeTextId } from './WholeRequest';

/**
 * The black box in the middle of a tile. The canvas draws the prompt boxes 92px tall
 * (border-box) and the activity box 92px of content plus 8/10px padding (content-box, 108px
 * outer) so five 1.6-leading activity lines fit whole.
 */
const BOX = 'mx-3 bg-chrome rounded-md h-[92px] box-border overflow-hidden';
const ACTIVITY_BOX = 'mx-3 bg-chrome rounded-md h-[108px] box-border overflow-hidden';

/** What the agent wrote, without its Markdown: a tile shows a few lines of it as plain text. */
const preview = (markdown: string | undefined): string | undefined => (markdown === undefined ? undefined : markdownPreview(markdown));

/** The black box in the middle of a tile: activity, the permission prompt, the question, … */
export function TileBody({ agent }: { agent: AgentSummary }) {
  const kind = tileBodyKind(agent);
  switch (kind) {
    case 'permission':
      // By request, so the next one is measured, and has to be shown, anew.
      return <PermissionBody key={agent.pendingPermission!.requestId} agent={agent} request={agent.pendingPermission!} />;
    case 'vault':
      return <VaultBody agent={agent} />;
    case 'interrupted': {
      const p = agent.interruptedPermission!;
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal`} role="note" aria-label="Unanswered permission prompt">
          <span className="text-warn">{INTERRUPTED_PERMISSION_NOTE}</span>
          <span className="text-ink-3 truncate" title={p.summary ?? p.toolName}>
            It was asking to use <span className="font-mono text-ink-2">{p.toolName}</span>
            {p.summary ? `: ${p.summary}` : ''}
          </span>
        </div>
      );
    }
    case 'interrupted-run': {
      const lastLine = agent.activity.filter((l) => !/^(Thinking|Writing)…?$/.test(l.trim())).at(-1);
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal`} role="note" aria-label="Interrupted">
          <span className="text-warn">{interruptionText(agent.interrupted!.reason)}</span>
          <span className="text-ink-3 line-clamp-2">
            {agent.resumeBlocked ?? (lastLine ? <>Last step: <span className="font-mono text-ink-2">{lastLine}</span></> : 'Resume continues the same session where it stopped.')}
          </span>
        </div>
      );
    }
    case 'stopped-for-card': {
      const s = agent.stoppedFor!;
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal`} role="note" aria-label="Stopped for its card">
          <span className="text-ink-2">{stoppedForText(s)}</span>
          <span className="text-ink-3 line-clamp-2" title={s.cardTitle}>
            {s.cardTitle ? `"${s.cardTitle}" · ` : ''}oIDE stopped this agent. Its worktree is kept.
          </span>
        </div>
      );
    }
    case 'over-budget': {
      const b = agent.budget!;
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal`} role="note" aria-label="Over its budget">
          <span className="text-warn">{overBudgetText(b)}</span>
          <span className="text-ink-3 line-clamp-2">
            Paused after its turn, past its {b.over!.kind === 'tokens' ? 'token cap' : 'working time'} ({budgetLimitText(b)}). {budgetGateLine(b)}
          </span>
        </div>
      );
    }
    case 'question':
      return (
        <div className={`${BOX} p-2.5 text-[12px] text-ink-2 leading-normal`}>
          <p className="m-0 line-clamp-4">{preview(agent.lastMessage) ?? (agent.status === 'turn-ended' ? 'The agent ended its turn.' : 'The agent finished its turn and is waiting for you.')}</p>
        </div>
      );
    case 'job':
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] text-ink-2 leading-normal`}>
          <p className="m-0 line-clamp-2">{preview(agent.lastMessage) ?? 'The agent ended its turn.'}</p>
          <JobLine agent={agent} />
        </div>
      );
    case 'review': {
      // While the verification gate checks or reviews the work, its steps replace the checks line.
      const verifying = isVerifying(agent) && agent.verification;
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] text-ink-2`}>
          <span className={verifying || agent.checksRun ? 'line-clamp-2' : 'line-clamp-3'}>{preview(agent.review?.summary ?? agent.lastMessage) ?? 'Submitted for review.'}</span>
          {verifying ? <VerificationLine v={verifying} run={agent.checksRun} /> : <LandingOrChecksLine agent={agent} />}
          <span className="flex items-center gap-2 min-w-0 text-[11.5px]">
            {agent.diff && <DiffStat mono files={agent.diff.files} additions={agent.diff.additions} deletions={agent.diff.deletions} className="text-ink-3 shrink-0" />}
            {!!agent.review?.evidence?.length && <span className="text-ink-3 shrink-0">{screenshotsLabel(agent.review.evidence.length)}</span>}
            <MergeFreshness agent={agent} />
          </span>
        </div>
      );
    }
    // An artifact agent never reaches the Wall (its artifact's Agent panel shows its turn).
    case 'artifact-review':
      return null;
    // A video export session between turns (ADR 0052): its takes, and why the last attempt failed.
    case 'video':
      return <VideoTakes agent={agent} className="mx-3" />;
    case 'queued':
      return <QueuedBody />;
    case 'rate-limited':
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] text-ink-2 leading-normal`}>
          <span>
            Paused by your plan's usage limit
            {agent.rateLimitResetAt ? (
              <>
                . Resets <span className="text-warn">{formatResetTime(agent.rateLimitResetAt)}</span>.
              </>
            ) : (
              '.'
            )}
          </span>
          <span className="text-ink-3">oIDE does not retry on its own. Resume when the limit resets.</span>
        </div>
      );
    case 'error':
      return (
        <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal`}>
          <span className="text-bad">
            {agent.exitCode != null ? `The claude process exited with code ${agent.exitCode}.` : 'The agent stopped with an error.'}
          </span>
          {agent.error && <span className="font-mono text-[11.5px] text-ink-3 line-clamp-3 break-all" title={agent.error}>{agent.error}</span>}
        </div>
      );
    case 'activity':
      return <ActivityBody agent={agent} />;
  }
}

/**
 * What the agent asks: up to four lines of it, or all of it in a box that scrolls once the person opened it (Show all in
 * the footer, or Y). It tells the footer and Y whether the whole text has been on screen (`seen` in wallState.ts).
 */
function PermissionBody({ agent, request }: { agent: AgentSummary; request: PermissionRequest }) {
  const v = askedView(agent, request);
  const opened = useWall((s) => seenOf(s, agent.id, request.requestId) === 'opened');
  return (
    <div className="mx-3 shrink-0 bg-chrome rounded-md min-h-[92px] box-border p-2.5 flex flex-col gap-1.5">
      <span className="text-[12px] text-ink-2">
        {v.subagent ? (
          <>
            Subagent <span className="text-warn">{v.subagent}</span> {v.verb}
          </>
        ) : (
          <>{v.verb[0]!.toUpperCase() + v.verb.slice(1)}</>
        )}
      </span>
      {opened ? <OpenedText requestId={request.requestId} text={v.target} /> : <ClampedText agentId={agent.id} requestId={request.requestId} text={v.target} />}
      {v.note && <span className={cn('text-[12px] text-ink-3', !opened && 'line-clamp-2')}>{v.note}</span>}
    </div>
  );
}

/** What the agent wants from the Vault, in short. It is answered in Focus, where all of it is shown (ADR 0068). */
function VaultBody({ agent }: { agent: AgentSummary }) {
  const locked = useVault((s) => s.status?.state === 'locked');
  const found = useVaultRequest(agent);
  if (waitsForModelKey(agent)) {
    return (
      <div role="note" aria-label="Waits for the vault" className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal text-ink-2`}>
        <span>The key of its model is in the vault.</span>
        <span className="text-ink-3">It starts once you unlock the vault, and takes no slot until then.</span>
      </div>
    );
  }
  return (
    <div role="note" aria-label="Vault request" className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal text-ink-2`}>
      {found ? (
        <>
          <span className="line-clamp-2 wrap-anywhere">
            Wants to use{' '}
            <span className="text-warn">
              <VisibleText text={found.request.entry.name} />
            </span>
          </span>
          <span className="font-mono text-ink-3 line-clamp-2 wrap-anywhere">
            <VisibleText text={askedUse(found.request.use).text} code />
          </span>
        </>
      ) : (
        <>
          <span>Wants to use something from the vault.</span>
          {locked && <span className="text-ink-3">The vault is locked. Unlock it to see what for.</span>}
        </>
      )}
    </div>
  );
}

function ClampedText({ agentId, requestId, text }: { agentId: string; requestId: string; text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const cutOff = useCutOff(ref, text);
  useLayoutEffect(() => {
    useWall.getState().setSeen(agentId, cutOff ? null : { requestId, how: 'fits' });
  }, [agentId, requestId, cutOff]);
  return (
    <span ref={ref} className="font-mono text-[12px] text-warn line-clamp-4 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {text}
    </span>
  );
}

function OpenedText({ requestId, text }: { requestId: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Answered: the box goes away, and the keyboard stays on the tile.
  useLayoutEffect(() => {
    const box = ref.current;
    const tile = box?.closest<HTMLElement>('[data-agent-id]');
    return () => {
      if (tile && document.activeElement === box) queueMicrotask(() => tile.isConnected && document.activeElement === document.body && tile.focus({ preventScroll: true }));
    };
  }, []);
  return <WholeText ref={ref} id={wholeTextId(requestId)} text={text} className="max-h-[200px]" />;
}

const CHECKS_TONE: Record<ChecksTone, string> = { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn', running: 'text-ink-3', muted: 'text-ink-3' };

/** "oIDE checks: 3 of 3 passed" / "1 of 3 failed" / "running…" / "cancelled": the project's checks oIDE ran (ADR 0033). */
function ChecksLine({ run }: { run: ChecksRun }) {
  const { text, tone } = checksRunLine(run);
  return <span className={`truncate text-[11.5px] ${CHECKS_TONE[tone]}`}>{text}</span>;
}

const STEP_TONE: Record<StepTone, string> = { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn', running: 'text-ink-2', muted: 'text-ink-3' };

/**
 * "Checks: running · Review: waiting" ("waiting for the machine", "retry when the machine is quiet, within 2 min", "together with 3 others"): the
 * gate's steps while it verifies (ADR 0036; gate batches, ADR 0050).
 */
function VerificationLine({ v, run }: { v: AgentVerification; run: ChecksRun | undefined }) {
  const steps = verificationSteps(v, run);
  return (
    <span className="truncate text-[11.5px] text-ink-3" title={steps.map((s) => `${s.name}: ${s.text}`).join(' · ')} data-testid="verification-steps">
      {steps.map((s, i) => (
        <span key={s.name}>
          {i > 0 && ' · '}
          {s.name}: <span className={STEP_TONE[s.tone]}>{s.text}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * "Landing: being checked with main and 2 others" while the merge queue checks this work together with others (ADR
 * 0038, Batches), in place of the checks oIDE ran before.
 */
function LandingOrChecksLine({ agent }: { agent: AgentSummary }) {
  const line = useLandingBatchLine(agent);
  if (!line) return agent.checksRun ? <ChecksLine run={agent.checksRun} /> : null;
  return (
    <span className="truncate text-[11.5px] text-ink-2" title={line} data-testid="landing-batch">
      {line}
    </span>
  );
}

/** "Up to date with main" / "Behind main by 2 · would conflict": main's cached prediction, refreshed on git.changed. */
function MergeFreshness({ agent }: { agent: AgentSummary }) {
  const pushed = agent.pushedTo;
  const { prediction } = useMergePrediction(agent.id, agent.projectId, agent.status === 'ready-for-review' && Boolean(agent.branch) && !pushed);
  // Its work went to a PR opened before it: how its own branch stands against main does not matter.
  if (pushed)
    return (
      <span className="truncate text-ink-3" title={`Pushed to ${pushed.branch}${pushed.pr ? `, the branch of pull request #${pushed.pr.number}` : ''}`}>
        {pushed.pr ? `Pushed to PR #${pushed.pr.number}` : `Pushed to ${pushed.branch}`}
      </span>
    );
  const text = freshnessText(prediction, { short: true });
  if (!text) return null;
  return (
    <span className={`truncate ${prediction?.status === 'conflicts' ? 'text-warn' : 'text-ink-3'}`} title={freshnessText(prediction)}>
      {text}
    </span>
  );
}

/**
 * What a `waiting-on-job` agent waits on: "Publish the emulator image · running 4m 10s · and 1 more" (its oldest
 * running command; opens it in Focus). A job the tracker did not see start has no name, only the time waited.
 */
function JobLine({ agent }: { agent: AgentSummary }) {
  const now = useSecondClock(true);
  const { running } = splitCommands(agent.backgroundCommands);
  const job = running[0];
  if (!job)
    return (
      <span className="truncate text-ink-3">
        Waiting on a background job{agent.jobWaitSince !== undefined && ` · ${clockText(now - agent.jobWaitSince)}`}
      </span>
    );
  return (
    <button
      type="button"
      title={job.command}
      onClick={() => navigate('focus', { agentId: agent.id, commandId: job.id })}
      className="group flex items-center gap-1.5 min-w-0 p-0 border-0 bg-transparent text-left text-ink-3 hover:text-ink-2 touch:relative touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-3.5"
    >
      <Icon name="terminal" size={12} className="shrink-0" />
      <span className="truncate text-ink-2 group-hover:underline">{commandLabel(job)}</span>{' '}
      <span className="shrink-0 whitespace-nowrap">
        · {commandStatusText(job, now)}
        {running.length > 1 && ` · and ${running.length - 1} more`}
      </span>
    </button>
  );
}

function QueuedBody() {
  const max = useSetting((s) => s.agents.maxRunning, 3);
  const manyAccounts = useSetting((s) => s.accounts.list.length > 0, false);
  return (
    <div className={`${BOX} p-2.5 flex flex-col gap-1.5 text-[12px] text-ink-2 leading-normal opacity-80`}>
      <span>Waiting for a free slot.</span>
      <span className="text-ink-3">
        At most {max} agents run at once{manyAccounts ? ' on this computer, across every account' : ''} (<LimitLink from="tiles">Settings › Agents</LimitLink>). This one
        starts when another finishes.
      </span>
    </div>
  );
}

function ActivityBody({ agent }: { agent: AgentSummary }) {
  // The turn itself (not the verification gate, which counts under Running too) marks lines as live.
  const live = agent.status === 'running' || agent.status === 'starting';
  const lines = parseActivity(agent.activity.slice(-5), agent.subagents, live);
  return (
    <div className={`${ACTIVITY_BOX} px-2.5 py-2 font-mono text-[11.5px] leading-[1.6] text-ink-code`} aria-label="Latest activity">
      {!lines.length && <div className="text-ink-3">{agent.status === 'starting' ? 'Starting claude…' : 'No activity yet'}</div>}
      {lines.map((l, i) => {
        if (l.kind === 'result')
          return (
            <div key={i} className="text-ink-3 truncate whitespace-pre">
              {'  ⎿ '}
              {l.text}
            </div>
          );
        if (l.kind === 'sub')
          return (
            <div key={i} className="truncate">
              <span className="text-ink-3">↳ {l.subagent}</span> {l.text && <Marker active={l.active} />} {l.text}
            </div>
          );
        return (
          <div key={i} className="truncate">
            <Marker active={l.active} /> {l.text}
            {l.additions != null && (
              <>
                {' '}
                <span className="text-ok">+{l.additions}</span> <span className="text-bad">−{l.deletions}</span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Marker({ active }: { active: boolean }) {
  return active ? (
    <span className="text-accent" aria-hidden="true">
      ◐
    </span>
  ) : (
    <span className="text-ok" aria-hidden="true">
      ●
    </span>
  );
}

// ---------- footer ----------

/**
 * Tile footers wrap when the tile is narrow. Their children are grouped so a wrap moves whole groups:
 * the buttons stay together on the first row, and the trailing group (status, Archive, Open) takes
 * the next row with its last control pushed to the right edge, instead of one button per row.
 */
const FOOTER = 'flex items-center gap-x-1.5 gap-y-2 px-3 py-2.5 mt-auto flex-wrap';
/** The trailing group: right-aligned on the tile's row, or alone on its own row once the footer wraps. */
const TRAILING = 'ml-auto flex items-center justify-end gap-1.5 flex-wrap';

export function TileFooter({ agent, projectName, focused }: { agent: AgentSummary; projectName: string; focused: boolean }) {
  const kind = tileBodyKind(agent);
  const reviewRef = useRef<HTMLAnchorElement>(null);
  const openFocus = (e: MouseEvent) => {
    e.preventDefault();
    navigate('focus', { agentId: agent.id });
  };
  const open = (tone: 'default' | 'warn' = 'default') => (
    <LinkButton
      href={`#focus/${agent.id}`}
      onClick={openFocus}
      variant={tone === 'warn' ? 'ghost' : 'secondary'}
      className={tone === 'warn' ? 'text-warn! hover:bg-warn-bg-2!' : undefined}
      aria-label={`Open ${agent.title}`}
    >
      Open
    </LinkButton>
  );

  switch (kind) {
    case 'permission':
      return <PermissionActions agent={agent} projectName={projectName} focused={focused} open={open('warn')} />;
    case 'vault':
      return (
        <div className={FOOTER}>
          {waitsForModelKey(agent) ? (
            <Button variant="warn" onClick={() => openVaultDialog('unlock')} aria-label={`Unlock the vault for ${agent.title}`}>
              Unlock
            </Button>
          ) : (
            <Button variant="warn" onClick={openFocus} aria-label={`Answer the vault request of ${agent.title}`}>
              Answer
            </Button>
          )}
          <div className={TRAILING}>
            <ArchiveButton agent={agent} />
            {open('warn')}
          </div>
        </div>
      );
    case 'question':
      return <ReplyBox agent={agent} />;
    case 'job':
      return <ReplyBox agent={agent}>{open()}</ReplyBox>;
    // A video export session: the reply asks for the next take; Archive is the only way it closes.
    case 'video':
      return (
        <ReplyBox agent={agent}>
          {/* Its own row: the reply input keeps the whole width for its placeholder. */}
          <div className={`${TRAILING} basis-full`}>
            <ArchiveButton agent={agent} />
            {agent.status === 'paused' && <ResumeButton agent={agent} />}
            {open()}
          </div>
        </ReplyBox>
      );
    case 'review':
      return (
        <div className={FOOTER}>
          <ReviewDiffLink agent={agent} ref={reviewRef} />
          <PrActions agent={agent} />
          <OnceTip id="wall.review" anchorRef={reviewRef} placement="bottom" title="Ready for your review">
            The agent finished. Review diff shows its changes: comment on any line and send the comments back, or open a
            pull request, or merge it into your branch.
          </OnceTip>
          {/* PR state and CI on the left, Archive on the right: beside the buttons when they fit, else its own row. */}
          <div className="flex-1 min-w-fit flex items-center gap-1.5">
            {shownPr(agent) && <PrStatus pr={shownPr(agent)!} />}
            <div className="ml-auto">
              <ArchiveButton agent={agent} />
            </div>
          </div>
        </div>
      );
    case 'artifact-review':
      return null;
    case 'rate-limited':
    case 'error':
      return (
        <div className={`${FOOTER} text-ink-3 text-[12px]`}>
          {kind === 'rate-limited' && agent.rateLimitResetAt ? <span>Resets {formatResetTime(agent.rateLimitResetAt)}</span> : agent.diff ? <Diff agent={agent} /> : null}
          <div className={TRAILING}>
            <ArchiveButton agent={agent} />
            <ResumeButton agent={agent} />
            {open()}
          </div>
        </div>
      );
    case 'over-budget':
      return (
        <div className={`${FOOTER} gap-2.5 text-ink-3 text-[12px]`}>
          {agent.diff ? <Diff agent={agent} /> : <span>No changes yet</span>}
          <div className={TRAILING}>
            <ArchiveButton agent={agent} />
            <ResumeButton agent={agent} label="Continue" />
            {open('warn')}
          </div>
        </div>
      );
    case 'interrupted-run':
    case 'stopped-for-card':
      return (
        <div className={`${FOOTER} gap-2.5 text-ink-3 text-[12px]`}>
          {agent.diff ? <Diff agent={agent} /> : <span>No changes yet</span>}
          <div className={TRAILING}>
            <ArchiveButton agent={agent} />
            <ResumeButton agent={agent} />
            {open()}
          </div>
        </div>
      );
    default:
      return (
        <div className={`${FOOTER} gap-2.5 text-ink-3 text-[12px]`}>
          {kind === 'queued' ? <span>Queued</span> : agent.diff ? <Diff agent={agent} /> : <span>No changes yet</span>}
          <div className={TRAILING}>
            {/* Button and status as separate items, so the trailing group wraps inside the tile instead of overflowing it. */}
            {shownPr(agent) && <PrButton pr={shownPr(agent)!} />}
            {shownPr(agent) && <PrStatus pr={shownPr(agent)!} />}
            {(agent.status === 'paused' || agent.status === 'stopped' || agent.status === 'done') && <ArchiveButton agent={agent} />}
            {(agent.status === 'paused' || agent.status === 'stopped') && <ResumeButton agent={agent} />}
            {open()}
          </div>
        </div>
      );
  }
}


function Diff({ agent }: { agent: AgentSummary }) {
  const d = agent.diff!;
  return <DiffStat files={d.files} additions={d.additions} deletions={d.deletions} />;
}

/**
 * Archive (finished or stopped agents): off the Wall, into Wall › Archived. A video export session asks first and
 * says where its takes stay (`useArchiveAgent`).
 */
function ArchiveButton({ agent }: { agent: AgentSummary }) {
  const [busy, setBusy] = useState(false);
  const { archive, dialog } = useArchiveAgent(agent);
  if (!canArchive(agent)) return null;
  return (
    <>
      <IconButton
        icon="archive"
        aria-label={`Archive ${agent.title}`}
        title="Archive"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await archive();
          setBusy(false);
        }}
      />
      {dialog}
    </>
  );
}

function ResumeButton({ agent, label = 'Resume' }: { agent: AgentSummary; label?: string }) {
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  // Its worktree is gone (or it never had a session): Resume cannot work, so say why instead.
  if (agent.resumeBlocked)
    return (
      <span className="text-[12px] text-ink-3" title={agent.resumeBlocked}>
        Can't resume
      </span>
    );
  return (
    <>
      <Button
        ref={ref}
        disabled={busy}
        icon="play"
        onClick={async () => {
          setBusy(true);
          await resumeAgent(agent.id);
          setBusy(false);
        }}
      >
        {label}
      </Button>
      <OnceTip id="wall.resume" anchorRef={ref} placement="bottom" title="Pick up where it stopped">
        Resume continues this agent's own session in its worktree, with everything it did and knew so far. It does not
        start over.
      </OnceTip>
    </>
  );
}

const NO_ALWAYS_RULE = 'No rule can be saved for this request: allow it once or deny it';

function PermissionActions({ agent, projectName, focused, open }: { agent: AgentSummary; projectName: string; focused: boolean; open: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const allowKey = useShortcutLabel('permission.allow');
  const denyKey = useShortcutLabel('permission.deny');
  const touch = useTouch();
  // No key to name where a finger is the pointer.
  const hints = focused && !touch;
  const req = agent.pendingPermission!;
  // Allow only what was on screen in full: until then Show all is in its place.
  const seen = useWall((s) => seenOf(s, agent.id, req.requestId) !== undefined);
  const openedAt = useRef(-Infinity);
  const showAll = () => {
    openedAt.current = performance.now();
    openOnTile(agent.id, req.requestId);
  };
  const allow = (e: MouseEvent, choice: 'allow' | 'always') => {
    // The second click of a double click on Show all lands on the button that took its place.
    if (e.detail > 0 && performance.now() - openedAt.current < SETTLE_MS) return;
    void answer(choice);
  };
  const answer = async (choice: PermissionChoice) => {
    setBusy(true);
    await answerPermission(agent.id, req, choice);
    setBusy(false);
  };
  const always = (
    <Button variant="warn-outline" disabled={busy || !req.suggestedRule} onClick={(e) => allow(e, 'always')} className="phone:max-w-full">
      {/* On a phone Deny sits beside Allow once and this one under them; a long project name is cut, never the button. */}
      <span className="phone:truncate">Always in {projectName}</span>
    </Button>
  );
  // An agent start is allowed only where its whole goal is shown (ADR 0027): Deny here, Allow in the agent.
  const fromTile = allowedFromTile(req);
  const groupRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={groupRef} className={FOOTER} role="group" aria-label={`Permission: ${req.summary}`}>
      <OnceTip id="wall.permission" byTouch={`Allow once lets it run this one request. Always in ${projectName} also saves a rule, so requests like it are allowed in this project from now on.`} anchorRef={groupRef} when={fromTile && seen} placement="bottom" title="An agent is asking you">
        Allow once lets it run this one request. Always in {projectName} also saves a rule, so requests like it are allowed
        in this project from now on. With the tile selected, {allowKey} allows and {denyKey} denies.
      </OnceTip>
      {fromTile && !seen && (
        <Button key="show" variant="warn" kbd={hints ? allowKey : undefined} onClick={showAll}>
          Show all
        </Button>
      )}
      {fromTile && seen && (
        <Button key="allow" variant="warn" disabled={busy} kbd={hints ? allowKey : undefined} onClick={(e) => allow(e, 'allow')}>
          Allow once
        </Button>
      )}
      {fromTile && seen && <Tooltip content={req.suggestedRule ? `Allow and save ${req.suggestedRule} for ${projectName}` : NO_ALWAYS_RULE} anchorClassName="phone:max-w-full phone:order-last">{always}</Tooltip>}
      <Button variant="warn-outline" disabled={busy} kbd={hints ? denyKey : undefined} onClick={() => void answer('deny')}>
        {isPlanApproval(req) ? 'Keep planning' : req.toolName === ASK_USER_QUESTION_TOOL ? 'Skip' : 'Deny'}
      </Button>
      <div className={TRAILING}>{open}</div>
    </div>
  );
}

/**
 * The question tile's reply (amber only while the agent waits for an answer, not on a turn that just ended): text plus pasted screenshots, dropped files or Attach file (shown as one compact row).
 * A video export session's tile asks for changes to the video, with its Archive and Open after it (`children`).
 */
function ReplyBox({ agent, children }: { agent: AgentSummary; children?: ReactNode }) {
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const atts = useAttachments();
  const ready = (text.trim() !== '' || atts.items.length > 0) && !atts.busy;
  const amber = agent.status !== 'turn-ended' && agent.status !== 'waiting-on-job';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    if (await sendReply(agent.id, text, atts.attachments)) {
      setText('');
      atts.clear();
    }
    setBusy(false);
  };
  return (
    <form className={FOOTER} onSubmit={submit} {...atts.dropProps}>
      <AttachmentTray state={atts} compact className="w-full" />
      <label htmlFor={id} className="sr-only">
        Reply to {agent.title}
      </label>
      <input
        id={id}
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={atts.onPaste}
        placeholder={atts.dragging ? 'Drop to attach' : isVideoExport(agent) ? VIDEO_REPLY_PLACEHOLDER : 'Reply…'}
        autoComplete="off"
        className={`flex-1 phone:basis-full min-w-0 h-7 touch:h-11 px-2.5 rounded-sm border bg-chrome text-ink text-[12px] outline-none placeholder:text-ink-3 ${amber ? 'focus:border-warn' : 'focus:border-accent'} ${atts.dragging ? (amber ? 'border-warn' : 'border-accent') : amber ? 'border-warn-line' : 'border-line-3'}`}
      />
      <AttachFileButton state={atts} size={28} />
      <SketchButton state={atts} surface="wall" size={28} />
      <Button type="submit" variant={amber ? 'warn' : 'primary'} disabled={busy || !ready}>
        Send
      </Button>
      {children}
    </form>
  );
}
