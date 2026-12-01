import {
  memo,
  useId,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  AGENT_PROVIDER_LABELS,
  needsPerson,
  providerOf,
  reviewedByLine,
  type AgentSummary,
} from '@oide/protocol';
import {
  Badge,
  Card,
  ContextRingButton,
  Icon,
  ModelLetterChip,
  StatusLabel,
  agentStatusMeta,
  cn,
  contextFraction,
  contextTooltip,
} from '@oide/ui';
import { isGateFailed, useAgent, useAgents } from '../../../stores/agents';
import { navigate } from '../../../stores/router';
import { useSetting } from '../../../stores/settings';
import { useNow } from '../actions';
import {
  branchLabel,
  modeBadge,
  statusAnnouncement,
  statusDetail,
  subagentDetail,
  subagentSummary,
  tileStatusLabel,
} from '../logic';
import { useWall } from '../wallState';
import { TileBody, TileFooter } from './TileBody';
import { OnceTip } from '../../../components/OnceTip';
import { verificationBadge } from '../../Review/verification';
import { useShortcutLabel } from '../../../lib/useKeymap';

export const tileDomId = (agentId: string) => `wall-tile-${agentId}`;

const INTERACTIVE = 'button, a, input, textarea, select, label, [role="button"]';

/**
 * One agent on the Wall (Main.dc.html "Tile 1…6"). Subscribes to its own agent only, so an event
 * on one agent re-renders one tile. Click (outside its controls) or Enter opens Focus.
 */
export const AgentTile = memo(function AgentTile({
  agentId,
  projectName,
}: {
  agentId: string;
  projectName: string;
}) {
  const agent = useAgent(agentId);
  const focused = useWall((s) => s.focusedId === agentId);
  const highlighted = useWall((s) => s.highlighted[agentId] === true);
  if (!agent) return null;
  return <TileView agent={agent} projectName={projectName} focused={focused} highlighted={highlighted} />;
});

interface TileViewProps {
  agent: AgentSummary;
  projectName: string;
  focused: boolean;
  highlighted: boolean;
}

function TileView({ agent, projectName, focused, highlighted }: TileViewProps) {
  const titleId = useId();
  const now = useNow();
  const warnAt = useSetting((s) => s.agents.contextWarnAt, 0.65);
  const suggestAt = useSetting((s) => s.agents.contextSuggestCompactAt, 0.85);
  // The mode badge hides the CLI's own default mode; an Antigravity agent compares with Antigravity's (ADR 0030).
  const agy = agent.provider === 'antigravity';
  const defaultMode = useSetting((s) => (agy ? s.antigravity.defaultMode : s.claude.defaultMode), 'auto');
  const meta = agentStatusMeta(agent.status);
  // A failed verification gate is over to you (ADR 0036): the tile reads as Needs you, like the N key.
  const tone = isGateFailed(agent) ? 'needs' : meta.tone;
  const needsTone = tone === 'needs';
  const used = contextFraction(agent.contextUsed, agent.contextWindow);
  const badge = modeBadge(agent.mode, defaultMode);
  const statusLabel = tileStatusLabel(agent, meta.label);
  // Work that touches paths that always need a person (ADR 0035): never Verified, never merged on its own.
  const personFiles =
    agent.status === 'ready-for-review' && needsPerson(agent) ? agent.needsPerson!.count : 0;
  const ringRef = useRef<HTMLSpanElement>(null);
  // A reviewer names the builder it reviews; the builder's tile carries the verdict.
  const builderTitle = useAgents((s) =>
    agent.reviewOf ? (s.byId[agent.reviewOf]?.title ?? agent.reviewOf) : undefined,
  );
  const verdict = agent.reviewVerdict;
  const gate = agent.verification ? verificationBadge(agent.verification) : undefined;
  const gateRef = useRef<HTMLSpanElement>(null);

  const open = () => navigate('focus', { agentId: agent.id });
  // A press on a button can end elsewhere: focusing the tile adds the Y / D key hints to its prompt buttons,
  // which moves Deny under the pointer, and the click then lands on the tile. A click that began on a control
  // is never an "open" click.
  const pressedControl = useRef(false);
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    pressedControl.current = Boolean((e.target as HTMLElement).closest(INTERACTIVE));
  };
  // Pressing a button of an unfocused tile does not focus the tile first, so the buttons keep their place
  // until the click lands (the key hints appear once the tile is focused some other way).
  const onMouseDown = (e: MouseEvent<HTMLElement>) => {
    if (!focused && (e.target as HTMLElement).closest('button')) e.preventDefault();
  };
  const onClick = (e: MouseEvent<HTMLElement>) => {
    const fromControl = pressedControl.current;
    pressedControl.current = false;
    if (fromControl || (e.target as HTMLElement).closest(INTERACTIVE)) return;
    open();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault();
      open();
    }
  };

  return (
    <Card
      as="article"
      id={tileDomId(agent.id)}
      tone={tone === 'muted' ? 'default' : tone}
      tabIndex={0}
      aria-labelledby={titleId}
      data-agent-id={agent.id}
      data-status={agent.status}
      data-focused={focused || undefined}
      onPointerDown={onPointerDown}
      onMouseDown={onMouseDown}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onFocus={() => useWall.getState().setFocused(agent.id)}
      className={cn(
        'flex flex-col overflow-visible! cursor-pointer outline-none transition-shadow',
        focused && 'ring-2 ring-accent ring-offset-2 ring-offset-ground',
        highlighted && !focused && 'ring-2 ring-accent/60 ring-offset-2 ring-offset-ground',
      )}
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {statusAnnouncement(agent, statusLabel)}
      </span>
      <div className="flex items-center gap-2 px-3 pt-2.5 min-w-0">
        <span
          className={cn('font-mono text-[11px] truncate min-w-0', needsTone ? 'text-warn-ink' : 'text-ink-3')}
          title={`${projectName} · ${agent.branch ?? branchLabel(agent)}`}
        >
          {projectName} · {branchLabel(agent)}
        </span>
        <div className="flex-1" />
        <StatusLabel status={agent.status} label={statusLabel} detail={statusDetail(agent, now)} />
        <span ref={ringRef} className="inline-flex ml-1">
          <ContextRingButton
            used={used}
            subject={agent.title}
            warnAt={warnAt}
            dangerAt={suggestAt}
            tooltip={contextTooltip({
              used: agent.contextUsed,
              window: agent.contextWindow,
              baseline: agent.contextBaseline,
              suffix: used >= suggestAt ? '/compact suggested' : 'click to /compact',
            })}
            onClick={() => useWall.getState().openCompact(agent.id)}
          />
        </span>
        {/* Only once it matters: the agent's context is filling up. */}
        <OnceTip
          id="wall.context"
          anchorRef={ringRef}
          when={used >= warnAt}
          placement="bottom"
          title="Its memory is filling up"
        >
          This ring shows how full the agent's context window is. Near the top, earlier details start to get
          lost. Click it to /compact now: the CLI summarizes the session so far and frees room.
        </OnceTip>
      </div>
      {/* The title owns its row; badges wrap on the row below so they never squeeze it. */}
      <h2
        id={titleId}
        className="m-0 mx-3 mt-1 mb-2 min-w-0 text-[14px] font-semibold leading-[1.35] break-words"
      >
        {agent.title}
      </h2>
      {(badge ||
        agy ||
        agent.mergeConflict ||
        agent.prFix ||
        agent.reviewOf ||
        agent.autopilot ||
        agent.schedule ||
        verdict ||
        gate ||
        personFiles > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 mx-3 -mt-1 mb-2">
          {agent.reviewOf && (
            <Badge
              tone="review"
              icon="eye"
              title={`A read-only ${AGENT_PROVIDER_LABELS[providerOf(agent)]} reviewer for ${builderTitle}`}
            >
              {`Reviewer · ${AGENT_PROVIDER_LABELS[providerOf(agent)]}`}
            </Badge>
          )}
          {agent.reviewOf && (
            <span className="text-[11.5px] text-ink-3 min-w-0 truncate">Reviewing {builderTitle}</span>
          )}
          {agent.autopilot && (
            <Badge
              tone="neutral"
              title={`Started by Autopilot for the card ${agent.autopilot.cardTitle ?? agent.autopilot.cardId}, which you approved`}
            >
              Started by Autopilot
            </Badge>
          )}
          {agent.schedule && (
            <Badge
              tone="neutral"
              title="Started by one of your schedules (Settings › Agents › Schedules), with nobody watching"
            >
              Started by schedule
            </Badge>
          )}
          {verdict && (
            <Badge
              tone={verdict.result === 'pass' ? 'ok' : 'bad'}
              title={`${reviewedByLine(verdict)}. ${verdict.summary.slice(0, 200)}`}
            >
              {verdictLabel(verdict)}
            </Badge>
          )}
          {agy && !agent.reviewOf && (
            <Badge tone="neutral" title="Runs on your Antigravity CLI (agy)">
              Antigravity
            </Badge>
          )}
          {badge && (
            <Badge
              tone={badge.warn ? 'bad' : 'neutral'}
              icon={badge.warn ? 'warning' : undefined}
              title={badge.title}
            >
              {badge.label}
            </Badge>
          )}
          {personFiles > 0 && (
            <Badge
              tone="warn"
              icon="eye"
              title={`${personFiles} changed ${personFiles === 1 ? 'file' : 'files'} always ${personFiles === 1 ? 'needs' : 'need'} a person's review`}
            >
              Needs a person
            </Badge>
          )}
          {agent.mergeConflict && (
            <Badge
              tone="warn"
              icon="branch"
              title={`Resolving the merge conflicts with ${agent.mergeConflict.target} that oIDE sent it`}
            >
              Resolving merge conflicts
            </Badge>
          )}
          {agent.prFix && (
            <Badge
              tone="warn"
              icon={agent.prFix.kind === 'ci' ? 'warning' : 'branch'}
              title={
                agent.prFix.submitted
                  ? `oIDE pushes this fix to PR #${agent.prFix.pr} once the agent stops`
                  : `oIDE saw ${agent.prFix.kind === 'ci' ? 'CI fail' : 'merge conflicts'} on PR #${agent.prFix.pr} and sent them to the agent (try ${agent.prFix.attempt})`
              }
            >
              {agent.prFix.kind === 'ci' ? 'Fixing CI' : 'Fixing PR conflicts'}
            </Badge>
          )}
          {gate && (
            <span ref={gateRef} className="inline-flex">
              <Badge
                tone={gate.tone}
                icon={gate.tone === 'ok' ? 'check' : gate.tone === 'warn' ? 'warning' : 'eye'}
                title={gate.title}
                data-testid="verification-badge"
              >
                {gate.label}
              </Badge>
            </span>
          )}
        </div>
      )}
      {gate && <GateTips agent={agent} anchorRef={gateRef} />}
      <TileBody agent={agent} />
      <SubagentChips agent={agent} now={now} />
      <TileFooter agent={agent} projectName={projectName} focused={focused} />
    </Card>
  );
}

/**
 * The verification gate's states, taught once each where they first appear (ADR 0036): on the tile's
 * gate badge. Only mounted while the tile has a gate state, so with the gate off none of them shows.
 */
function GateTips({
  agent,
  anchorRef,
}: {
  agent: AgentSummary;
  anchorRef: RefObject<HTMLSpanElement | null>;
}) {
  const needsKey = useShortcutLabel('agent.nextNeedsYou');
  const state = agent.verification?.state;
  return (
    <>
      <OnceTip
        id="wall.verifying"
        anchorRef={anchorRef}
        when={state === 'checking' || state === 'reviewing'}
        placement="bottom"
        title="oIDE is checking this work"
      >
        It runs the project's checks, then the reviewer if it's on, and sends failures back to the agent
        before you see it.
      </OnceTip>
      <OnceTip
        id="wall.gate-fixing"
        anchorRef={anchorRef}
        when={state === 'fixing'}
        placement="bottom"
        title="Fixing what failed"
      >
        The agent got the failures from oIDE and is fixing them. After a few rounds it hands over to you.
      </OnceTip>
      <OnceTip
        id="wall.verified"
        anchorRef={anchorRef}
        when={state === 'verified'}
        placement="bottom"
        title="Verified"
      >
        Checks passed and the reviewer agreed. It's evidence, not proof: still read the change.
      </OnceTip>
      <OnceTip
        id="wall.gate-failed"
        anchorRef={anchorRef}
        when={isGateFailed(agent)}
        placement="bottom"
        title="Over to you"
      >
        The agent couldn't fix this on its own. It waits under Needs you: press {needsKey} to jump to the next
        one.
      </OnceTip>
      <OnceTip
        id="wall.needs-person"
        anchorRef={anchorRef}
        when={state === 'needs-person'}
        placement="bottom"
        title="Needs your review"
      >
        This change touches paths your project marks as always needing a person, so it can't be Verified on
        its own.
      </OnceTip>
    </>
  );
}

/** "Review: pass", "Review: fail · 3 findings", or with acceptance criteria unmet "Review: fail · 1 of 4 criteria unmet". */
export function verdictLabel(v: NonNullable<AgentSummary['reviewVerdict']>): string {
  const unmet = (v.criteria ?? []).filter((c) => !c.met).length;
  if (v.result === 'fail' && unmet > 0)
    return `Review: fail · ${unmet} of ${v.criteria!.length} ${v.criteria!.length === 1 ? 'criterion' : 'criteria'} unmet`;
  const n = v.findings;
  return v.result === 'pass'
    ? 'Review: pass'
    : `Review: fail${n > 0 ? ` · ${n} ${n === 1 ? 'finding' : 'findings'}` : ''}`;
}

function SubagentChips({ agent, now }: { agent: AgentSummary; now: number }) {
  const chipsRef = useRef<HTMLDivElement>(null);
  if (!agent.subagents.length) return <div className="px-3 pt-2 text-[11px] text-ink-3">No subagents</div>;
  const summary = subagentSummary(agent.subagents);
  return (
    <>
      {/* Capped at about three and a half rows of chips, then it scrolls: an agent that ran dozens of
          subagents must not stretch its tile (and, through the grid row, every tile beside it). */}
      <div className="mx-[9px] mt-[5px] max-h-[95px] overflow-y-auto" onClick={swallowScrollbarClick}>
        <div
          ref={chipsRef}
          role="group"
          aria-label={`Subagents: ${summary}`}
          className="flex items-center gap-[5px] flex-wrap p-[3px]"
        >
          <Icon name="subagents" size={13} className="text-ink-3" />
          <span className="text-[11px] text-ink-3 mr-0.5">{summary}</span>
          {agent.subagents.map((s) => (
            <ModelLetterChip
              key={s.id}
              name={s.name}
              model={s.model}
              status={s.status}
              detailText={subagentDetail(s, agent.pendingPermission, now)}
              onClick={() => navigate('focus', { agentId: agent.id, subagentId: s.id })}
            />
          ))}
        </div>
      </div>
      <OnceTip id="wall.subagents" anchorRef={chipsRef} placement="bottom" title="Its helpers">
        The agent handed parts of its work to subagents. Each chip is one; its letter is the model it runs (O
        Opus, S Sonnet, H Haiku) and its dot shows how it is doing. Click one to follow it in its own view.
      </OnceTip>
    </>
  );
}

/** Dragging or clicking the list's scrollbar scrolls it; it must not also open the agent. */
function swallowScrollbarClick(e: MouseEvent<HTMLDivElement>) {
  const el = e.currentTarget;
  if (e.target === el && e.nativeEvent.offsetX >= el.clientWidth) e.stopPropagation();
}
