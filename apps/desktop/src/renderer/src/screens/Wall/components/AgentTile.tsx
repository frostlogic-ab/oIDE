import { memo, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { AGENT_PROVIDER_LABELS, baseConflictHeldLine, needsPersonPathsText, providerOf, type AgentSummary } from '@oide/protocol';
import { Badge, Card, ContextRingButton, Icon, ModelLetterChip, StatusLabel, Tooltip, agentStatusMeta, cn, contextFraction, contextTooltip, useContextMenu, type UseContextMenu } from '@oide/ui';
import { isGateFailed, needsAPerson, useAgent, useAgents } from '../../../stores/agents';
import { navigate } from '../../../stores/router';
import { useSetting } from '../../../stores/settings';
import { useNow } from '../actions';
import { branchLabel, modeBadge, statusAnnouncement, statusDetail, subagentDetail, subagentSummary, tileStatusLabel } from '../logic';
import { useWall } from '../wallState';
import { TileBody, TileFooter } from './TileBody';
import { OnceTip } from '../../../components/OnceTip';
import { verificationBadge } from '../../Review/verification';
import { GATE_TIPS, STARTED_BY_AUTOPILOT_TIP, gateTip, needsPersonTip, reviewerTip, handBudgetTip, startedByAutopilotTip, startedByScheduleTip, verdictTip } from '../../../lib/badgeTips';
import { TIP_TRIGGER, TipLines } from '../../../components/TipLines';
import { useShortcutLabel } from '../../../lib/useKeymap';
import { agentMenuItems, agentMenuLabel } from '../../../lib/agentMenu';
import { subagentMenuItems, subagentMenuLabel } from '../../../lib/subagentMenu';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { useArchiveAgent } from './VideoTakes';
import { stopSubagent } from '../../Focus/actions';

export const tileDomId = (agentId: string) => `wall-tile-${agentId}`;

/** Move DOM focus (and the selection) to an agent's tile, or its row on the line. `block`: where it scrolls to. */
export function focusTile(agentId: string, block: 'nearest' | 'center' = 'nearest'): void {
  useWall.getState().setFocused(agentId);
  const el = document.getElementById(tileDomId(agentId));
  if (el) {
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block });
  }
}

const INTERACTIVE = 'button, a, input, textarea, select, label, summary, [role="button"]';

/**
 * One agent on the Wall (Main.dc.html "Tile 1…6"). Subscribes to its own agent only, so an event
 * on one agent re-renders one tile. Click (outside its controls) or Enter opens Focus. A right-click on the
 * tile, or the Menu key / Shift+F10 on the focused tile, opens the agent's menu (`agentMenuItems`); a
 * right-click on one of its controls keeps the default behaviour. A right-click on a subagent chip opens that
 * subagent's menu (`subagentMenuItems`) instead.
 */
export const AgentTile = memo(function AgentTile({ agentId, projectName }: { agentId: string; projectName: string }) {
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
  // The mode badge hides the CLI's own default mode; an Antigravity or Codex agent compares with its CLI's (ADR 0030, 0040).
  const agy = agent.provider === 'antigravity';
  const codex = agent.provider === 'codex';
  const defaultMode = useSetting((s) => (agy ? s.antigravity.defaultMode : codex ? s.codex.defaultMode : s.claude.defaultMode), codex ? 'acceptEdits' : 'auto');
  const meta = agentStatusMeta(agent.status);
  // A failed verification gate is over to you (ADR 0036): the tile reads as Needs you, like the N key.
  const tone = isGateFailed(agent) ? 'needs' : meta.tone;
  const needsTone = tone === 'needs';
  const used = contextFraction(agent.contextUsed, agent.contextWindow);
  const badge = modeBadge(agent.mode, defaultMode);
  const statusLabel = tileStatusLabel(agent, meta.label);
  // Work that touches paths that always need a person (ADR 0035): never Verified, never merged on its own.
  // Shown once the gate is done with it, like the Needs you count: while it checks, nobody is needed yet.
  const personFiles = needsAPerson(agent) ? agent.needsPerson!.count : 0;
  // A hand-started agent with a budget per card (Settings: budget hand-started agents) has no Autopilot or
  // schedule badge to carry its spend: a Budget badge does.
  const handBudget = !!agent.budget && !agent.autopilot && !agent.schedule;
  const ringRef = useRef<HTMLSpanElement>(null);
  // A reviewer names the builder it reviews; the builder's tile carries the verdict.
  const builderTitle = useAgents((s) => (agent.reviewOf ? (s.byId[agent.reviewOf]?.title ?? agent.reviewOf) : undefined));
  const verdict = agent.reviewVerdict;
  const gate = agent.verification ? verificationBadge(agent.verification) : undefined;
  const gateRef = useRef<HTMLSpanElement>(null);
  const autopilotRef = useRef<HTMLSpanElement>(null);

  const open = () => navigate('focus', { agentId: agent.id });
  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('wall_tile', via) });
  const menuBinding = menu.bind();
  // One menu for every subagent chip; its target is the subagent's id.
  const subMenu = useContextMenu<string>({ onOpen: (via) => trackContextMenuOpened('subagent', via) });
  const subMenuFor = subMenu.target ? agent.subagents.find((s) => s.id === subMenu.target) : undefined;
  // Subagents a stop was sent to: their menu shows "Stopping at next tool call…", disabled, like Focus.
  const [stopRequested, setStopRequested] = useState<ReadonlySet<string>>(new Set());
  const stopSub = (sub: { id: string; name: string }) => {
    setStopRequested((s) => new Set([...s, sub.id]));
    void stopSubagent(agent.id, sub).then((ok) => {
      if (!ok) setStopRequested((s) => new Set([...s].filter((x) => x !== sub.id)));
    });
  };
  // Archive from the menu asks first for a video export session, like the footer's Archive button.
  const { archive, dialog: archiveDialog } = useArchiveAgent(agent);
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
    menuBinding.onContextMenu(e);
  };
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
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      open();
    } else menuBinding.onKeyDown(e);
  };

  return (
    <>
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
        onContextMenu={onContextMenu}
        onFocus={() => useWall.getState().setFocused(agent.id)}
        className={cn(
          'flex flex-col overflow-visible! cursor-pointer outline-none transition-shadow',
          focused && 'ring-2 ring-accent ring-offset-2 ring-offset-ground',
          (highlighted || menu.open) && !focused && 'ring-2 ring-accent/60 ring-offset-2 ring-offset-ground',
        )}
      >
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {statusAnnouncement(agent, statusLabel)}
        </span>
        <div className="flex items-center gap-2 px-3 pt-2.5 min-w-0">
          <span className={cn('font-mono text-[11px] truncate min-w-0', needsTone ? 'text-warn-ink' : 'text-ink-3')} title={`${projectName} · ${agent.branch ?? branchLabel(agent)}`}>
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
          <OnceTip id="wall.context" byTouch="This ring shows how full the agent's context window is. Near the top, earlier details start to get lost. Tap it to /compact now: the CLI summarizes the session so far and frees room." anchorRef={ringRef} when={used >= warnAt} placement="bottom" title="Its memory is filling up">
            This ring shows how full the agent's context window is. Near the top, earlier details start to get lost. Click
            it to /compact now: the CLI summarizes the session so far and frees room.
          </OnceTip>
        </div>
        {/* The title owns its row; badges wrap on the row below so they never squeeze it. */}
        <h2 id={titleId} className="m-0 mx-3 mt-1 mb-2 min-w-0 text-[14px] font-semibold leading-[1.35] break-words">
          {agent.title}
        </h2>
        {(badge || agy || codex || agent.mergeConflict || agent.baseConflict || agent.prFix || agent.reviewOf || agent.autopilot || agent.schedule || handBudget || verdict || gate || personFiles > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 mx-3 -mt-1 mb-2">
            {agent.reviewOf && (
              <Tooltip content={<TipLines lines={reviewerTip(providerOf(agent), builderTitle)} />} placement="bottom-start" portal>
                <Badge tone="review" icon="eye" tabIndex={0} className={TIP_TRIGGER} data-testid="reviewer-badge">
                  {`Reviewer · ${AGENT_PROVIDER_LABELS[providerOf(agent)]}`}
                </Badge>
              </Tooltip>
            )}
            {agent.reviewOf && <span className="text-[11.5px] text-ink-3 min-w-0 truncate">Reviewing {builderTitle}</span>}
            {agent.autopilot && (
              <span ref={autopilotRef} className="inline-flex">
                <Tooltip content={<TipLines lines={startedByAutopilotTip(agent.autopilot.cardTitle ?? agent.autopilot.cardId, agent.budget)} />} placement="bottom-start" portal>
                  <Badge tone="neutral" tabIndex={0} className={TIP_TRIGGER} data-testid="autopilot-badge">
                    Started by Autopilot
                  </Badge>
                </Tooltip>
              </span>
            )}
            {handBudget && (
              <Tooltip content={<TipLines lines={handBudgetTip(agent.budget)} />} placement="bottom-start" portal>
                <Badge tone="neutral" tabIndex={0} className={TIP_TRIGGER} data-testid="budget-badge">
                  Budget
                </Badge>
              </Tooltip>
            )}
            {agent.schedule && (
              <Tooltip content={<TipLines lines={startedByScheduleTip(agent.budget)} />} placement="bottom-start" portal>
                <Badge tone="neutral" tabIndex={0} className={TIP_TRIGGER} data-testid="schedule-badge">
                  Started by schedule
                </Badge>
              </Tooltip>
            )}
            {verdict && (
              <Tooltip content={<TipLines lines={verdictTip(verdict)} />} placement="bottom-start" portal>
                <Badge tone={verdict.result === 'pass' ? 'ok' : 'bad'} tabIndex={0} className={TIP_TRIGGER} data-testid="verdict-badge">
                  {verdictLabel(verdict)}
                </Badge>
              </Tooltip>
            )}
            {agy && !agent.reviewOf && (
              <Badge tone="neutral" title="Runs on your Antigravity CLI (agy)">
                Antigravity
              </Badge>
            )}
            {codex && (
              <Badge tone="neutral" title="Runs on your Codex CLI (codex)">
                Codex
              </Badge>
            )}
            {badge && (
              <Badge tone={badge.warn ? 'bad' : 'neutral'} icon={badge.warn ? 'warning' : undefined} title={badge.title}>
                {badge.label}
              </Badge>
            )}
            {personFiles > 0 && (
              <Tooltip content={<TipLines lines={needsPersonTip(personFiles, needsPersonPathsText(agent.needsPerson!))} />} placement="bottom-start" portal>
                <Badge tone="warn" icon="eye" tabIndex={0} className={TIP_TRIGGER} data-testid="needs-person-badge">
                  Needs a person
                </Badge>
              </Tooltip>
            )}
            {agent.mergeConflict && (
              <Badge tone="warn" icon="branch" title={`Resolving the merge conflicts with ${agent.mergeConflict.target} that oIDE sent it`}>
                Resolving merge conflicts
              </Badge>
            )}
            {agent.baseConflict && !agent.mergeConflict && (
              <Badge
                tone="warn"
                icon="branch"
                title={baseConflictHeldLine(agent.baseConflict, agent) ?? `Merging ${agent.baseConflict.target} into this branch conflicts, so oIDE merged nothing. Open Review to ask the agent to resolve it.`}
              >
                Conflicts with {agent.baseConflict.target.replace(/^origin\//, '')}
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
                <Tooltip content={<TipLines lines={gateTip(agent.verification!)} />} placement="bottom-start" portal>
                  <Badge tone={gate.tone} icon={gate.tone === 'ok' ? 'check' : gate.tone === 'warn' ? 'warning' : 'eye'} tabIndex={0} className={TIP_TRIGGER} data-testid="verification-badge">
                    {gate.label}
                  </Badge>
                </Tooltip>
              </span>
            )}
          </div>
        )}
        {gate && <GateTips agent={agent} anchorRef={gateRef} />}
        <OnceTip id="wall.started-by-autopilot" anchorRef={autopilotRef} when={!!agent.autopilot} placement="bottom" title={STARTED_BY_AUTOPILOT_TIP.title}>
          {STARTED_BY_AUTOPILOT_TIP.body}
        </OnceTip>
        <TileBody agent={agent} />
        <SubagentChips agent={agent} now={now} menu={subMenu} />
        <TileFooter agent={agent} projectName={projectName} focused={focused} />
      </Card>
      {/* Outside the tile: a pick, a click or a key in the menu or the dialog must not reach the tile's own handlers. */}
      {menu.open && menu.menu(agentMenuItems(agent, { surface: 'wall_tile', archive: () => void archive() }), agentMenuLabel(agent))}
      {subMenu.open &&
        subMenuFor &&
        subMenu.menu(
          subagentMenuItems(agent.id, subMenuFor, {
            open: () => navigate('focus', { agentId: agent.id, subagentId: subMenuFor.id }),
            stop: () => stopSub(subMenuFor),
            stopRequested: stopRequested.has(subMenuFor.id),
          }),
          subagentMenuLabel(subMenuFor),
        )}
      {archiveDialog}
    </>
  );
}

/**
 * The verification gate's states, taught once each where they first appear (ADR 0036): on the tile's
 * gate badge. Only mounted while the tile has a gate state, so with the gate off none of them shows.
 */
function GateTips({ agent, anchorRef }: { agent: AgentSummary; anchorRef: RefObject<HTMLSpanElement | null> }) {
  const needsKey = useShortcutLabel('agent.nextNeedsYou');
  const state = agent.verification?.state;
  return (
    <>
      <OnceTip id="wall.verifying" anchorRef={anchorRef} when={state === 'checking' || state === 'reviewing'} placement="bottom" title={GATE_TIPS.checking.title}>
        {GATE_TIPS.checking.body}
      </OnceTip>
      <OnceTip id="wall.gate-fixing" anchorRef={anchorRef} when={state === 'fixing'} placement="bottom" title={GATE_TIPS.fixing.title}>
        {GATE_TIPS.fixing.body}
      </OnceTip>
      <OnceTip id="wall.verified" anchorRef={anchorRef} when={state === 'verified'} placement="bottom" title={GATE_TIPS.verified.title}>
        {GATE_TIPS.verified.body}
      </OnceTip>
      <OnceTip id="wall.gate-failed" byTouch={GATE_TIPS.failed.body} anchorRef={anchorRef} when={isGateFailed(agent) && state === 'failed'} placement="bottom" title={GATE_TIPS.failed.title}>
        {GATE_TIPS.failed.body} Press {needsKey} to jump to the next one.
      </OnceTip>
      <OnceTip id="wall.needs-person" anchorRef={anchorRef} when={state === 'needs-person'} placement="bottom" title={GATE_TIPS['needs-person'].title}>
        {GATE_TIPS['needs-person'].body}
      </OnceTip>
    </>
  );
}

/** "Review: pass", "Review: fail · 3 findings", or with acceptance criteria unmet "Review: fail · 1 of 4 criteria unmet". */
export function verdictLabel(v: NonNullable<AgentSummary['reviewVerdict']>): string {
  const unmet = (v.criteria ?? []).filter((c) => !c.met).length;
  if (v.result === 'fail' && unmet > 0) return `Review: fail · ${unmet} of ${v.criteria!.length} ${v.criteria!.length === 1 ? 'criterion' : 'criteria'} unmet`;
  const n = v.findings;
  return v.result === 'pass' ? 'Review: pass' : `Review: fail${n > 0 ? ` · ${n} ${n === 1 ? 'finding' : 'findings'}` : ''}`;
}

function SubagentChips({ agent, now, menu }: { agent: AgentSummary; now: number; menu: UseContextMenu<string> }) {
  const chipsRef = useRef<HTMLDivElement>(null);
  if (!agent.subagents.length) return <div className="px-3 pt-2 text-[11px] text-ink-3">No subagents</div>;
  const summary = subagentSummary(agent.subagents);
  return (
    <>
      {/* Capped at about three and a half rows of chips, then it scrolls: an agent that ran dozens of
          subagents must not stretch its tile (and, through the grid row, every tile beside it). */}
      <div className="mx-[9px] mt-[5px] max-h-[95px] overflow-y-auto" onClick={swallowScrollbarClick}>
        <div ref={chipsRef} role="group" aria-label={`Subagents: ${summary}`} className="flex items-center gap-[5px] flex-wrap p-[3px]">
          <Icon name="subagents" size={13} className="text-ink-3" />
          <span className="text-[11px] text-ink-3 mr-0.5">{summary}</span>
          {agent.subagents.map((s) => {
            const bind = menu.bind(s.id);
            return (
              <ModelLetterChip
                key={s.id}
                name={s.name}
                model={s.model}
                status={s.status}
                detailText={subagentDetail(s, agent.pendingPermission, now)}
                aria-haspopup="menu"
                className={cn(menu.open && menu.target === s.id && 'border-accent! text-ink!')}
                onClick={() => navigate('focus', { agentId: agent.id, subagentId: s.id })}
                // The chip's own menu only: the tile's agent menu must not open too.
                onContextMenu={(e) => {
                  e.stopPropagation();
                  bind.onContextMenu(e);
                }}
                onKeyDown={(e) => {
                  bind.onKeyDown(e);
                  if (e.defaultPrevented) e.stopPropagation();
                }}
              />
            );
          })}
        </div>
      </div>
      <OnceTip id="wall.subagents" byTouch="The agent handed parts of its work to subagents. Each chip is one; its letter is the model it runs (O Opus, S Sonnet, H Haiku) and its dot shows how it is doing. Tap one to follow it in its own view; press and hold it to stop it." anchorRef={chipsRef} placement="bottom" title="Its helpers">
        The agent handed parts of its work to subagents. Each chip is one; its letter is the model it runs (O Opus, S
        Sonnet, H Haiku) and its dot shows how it is doing. Click one to follow it in its own view; right-click it to stop it.
      </OnceTip>
    </>
  );
}

/** Dragging or clicking the list's scrollbar scrolls it; it must not also open the agent. */
function swallowScrollbarClick(e: MouseEvent<HTMLDivElement>) {
  const el = e.currentTarget;
  if (e.target === el && e.nativeEvent.offsetX >= el.clientWidth) e.stopPropagation();
}
