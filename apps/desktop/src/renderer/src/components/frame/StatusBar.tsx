import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_ACCOUNT, autopilotHoldText, localLandingHoldText, mainFixText, providerOf, type LocalLandingStep } from '@oide/protocol';
import { StatusDot, Tooltip } from '@oide/ui';
import { cliHealth, useCli } from '../../stores/cli';
import { countAgents, useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { formatResetIn, formatResetTime, formatTokens, plural } from '../../lib/format';
import { meterWindows } from '../../lib/planWindows';
import { PlanUsageMeter, latestPlanUsage } from './PlanUsage';
import { CodexUsageMeter } from './CodexUsage';
import { AccountChip, AccountsUsage } from './AccountsUsage';
import { NotificationsMenu } from './NotificationsMenu';
import { SpawnDockTab } from './SpawnDockTab';
import { useAccounts } from '../../stores/accounts';
import { enabledBoards, useAutopilot } from '../../stores/autopilot';
import { useLanding } from '../../stores/landing';
import { useTerminals } from '../../stores/terminals';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useSettings } from '../../stores/settings';
import { OnceTip } from '../OnceTip';
import { AUTOPILOT_HOLD_TIPS } from '../../lib/badgeTips';

/**
 * 26px status bar. The plan meters (Session and Week) show only the utilization the CLI reported in
 * its `rate_limit_event` (every window of `unifiedWindows`, kept per account in main); hovering
 * lists each window with its reset time. Before main has any window, the newest agent `planUsage`
 * (PlanUsage.tsx). Status-bar tooltips are portalled: the bar clips its overflow.
 * Also shows what oIDE measures: tokens today (opens the Usage screen) and the reset time of the last
 * rate-limit event. With two or more Claude Code accounts (ADR 0021), the plan meter and the
 * rate-limit notice are per account instead (AccountsUsage.tsx). Codex's own plan has its meter beside
 * them (CodexUsage.tsx). A minimized Spawn dialog docks here as a tab (SpawnDockTab.tsx).
 */
export function StatusBar() {
  const info = useCli((s) => s.info);
  const detected = useCli((s) => s.detected);
  const usage = useCli((s) => s.usage);
  const byId = useAgents((s) => s.byId);
  const projects = useProjects((s) => s.list);
  const extraAccounts = useSettings((s) => s.settings?.accounts.list.length ?? 0);
  const codexInfo = useCodex((s) => s.info);
  const accountUsage = useAccounts((s) => s.usage);
  // One account: exactly the single meter as before. More: per account, once main sent the usage.
  const perAccount = extraAccounts > 0 && accountUsage.length > 1;
  // Re-render every 30 s so reset countdowns ("in 2 h") and windows that already reset stay current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  // One account: its session and week meters from main's per-account windows; before main has any,
  // the newest window an agent reported (the CLI names one per event).
  const single = perAccount ? undefined : accountUsage.find((a) => a.accountId === DEFAULT_ACCOUNT);
  const singleHasWindows = single !== undefined && meterWindows(single.windows, now).length > 0;

  const derived = useMemo(() => {
    const list = Object.values(byId);
    return {
      sessions: list.length,
      worktrees: list.filter((a) => a.worktreePath || a.branch).length,
      subagentsActive: countAgents(list).subagentsActive,
      // Claude Code's plan limit; an Antigravity quota shows on the Antigravity chip (AgyStatus).
      rateLimitResetAt: list.map((a) => (providerOf(a) !== 'claude' ? 0 : (a.rateLimitResetAt ?? 0))).reduce((m, x) => Math.max(m, x), 0) || undefined,
      planUsage: latestPlanUsage(list),
    };
  }, [byId]);

  // Counts come from the live stores (the same `countAgents` the header uses), so the status bar
  // never disagrees with the header. `usage` supplies only what the renderer cannot count:
  // tokens today and the last rate-limit reset time.
  const { sessions, worktrees, subagentsActive: subagents } = derived;
  const projectsOpen = projects.length;
  const resetAt = usage?.rateLimitResetAt ?? derived.rateLimitResetAt;
  const limited = resetAt !== undefined && resetAt > now;
  const meterRef = useRef<HTMLSpanElement>(null);
  const tokensRef = useRef<HTMLButtonElement>(null);
  const limitRef = useRef<HTMLButtonElement>(null);
  const bellRef = useRef<HTMLSpanElement>(null);
  const meterShown = perAccount || singleHasWindows || !!derived.planUsage;

  return (
    <footer className="h-status shrink-0 flex items-center gap-4 px-3.5 bg-chrome border-t border-line text-ink-3 text-[11.5px] whitespace-nowrap overflow-hidden">
      <CliStatus health={cliHealth(info, detected)} version={info?.version} />
      <AgyStatus now={now} />
      <CodexStatus now={now} />
      <SpawnDockTab />
      {/* The left text gives way first when the bar is narrow (1100px with a rate limit). */}
      <span className="min-w-0 truncate" data-testid="status-counts">
        {plural(sessions, 'session')} · {plural(worktrees, 'worktree')} · {subagents} {subagents === 1 ? 'subagent' : 'subagents'} active
      </span>
      <div className="flex-1" />
      <AutopilotStatus />
      <LandingStatus />
      <div role="group" aria-label="Usage" className="h-[22px] flex items-center gap-1 shrink-0">
        {/* Plan meter only from the CLI's own rate_limit_event utilization (never a guessed %). */}
        <span ref={meterRef} className="h-[22px] flex items-center gap-1 empty:hidden">
          {perAccount ? (
            <AccountsUsage accounts={accountUsage} now={now} />
          ) : singleHasWindows ? (
            <AccountChip account={single} now={now} label={false} />
          ) : (
            derived.planUsage && <PlanUsageMeter usage={derived.planUsage} />
          )}
        </span>
        <CodexUsageMeter info={codexInfo} now={now} />
        {usage && (
          <Tooltip content="Tokens used by oIDE agents today (cache included). Open Usage for charts and stats." placement="top-end" portal>
            <button ref={tokensRef} type="button" onClick={() => navigate('usage', {})} className="h-[22px] flex items-center gap-1.5 px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected">
              Tokens today <span className="text-ink font-mono text-[11px]">{formatTokens(usage.tokensToday)}</span>
            </button>
          </Tooltip>
        )}
        {limited && !perAccount && (
          <Tooltip content={`Rate limit resets ${formatResetTime(resetAt)}. Agents wait, they do not retry in a loop.`} placement="top-end" portal>
            <button ref={limitRef} type="button" className="h-[22px] flex items-center gap-1.5 px-2 border-0 rounded-[5px] bg-transparent text-warn text-[11.5px] hover:bg-selected focus-visible:bg-selected">
              <StatusDot color="var(--color-warn)" size={6} />
              Rate limited · resets {formatResetTime(resetAt)}
            </button>
          </Tooltip>
        )}
      </div>
      <span ref={bellRef} className="inline-flex shrink-0">
        <NotificationsMenu />
      </span>
      <span className="shrink-0">{plural(projectsOpen, 'project')} open</span>
      <OnceTip id="status.plan-meter" anchorRef={meterRef} when={meterShown} placement="top" title="Your plan's limits">
        How much of your Claude plan's session and weekly limits your agents have used, as the Claude Code CLI reports
        them. Hover the meter for when each one resets.
      </OnceTip>
      <OnceTip id="status.rate-limited" anchorRef={limitRef} when={limited && !perAccount} placement="top" title="Agents are waiting">
        Your plan's limit was reached, so these agents stopped where they were. oIDE never retries on its own: once
        the limit resets, press Resume on each agent and it continues where it stopped.
      </OnceTip>
      <OnceTip id="status.usage" anchorRef={tokensRef} when={!!usage && sessions > 0} placement="top" title="See your usage">
        Click Tokens today for charts of tokens and sessions per day, by project and model. All measured on this computer.
      </OnceTip>
      <OnceTip id="status.notifications" anchorRef={bellRef} when={sessions > 0} placement="top" title="Pause notifications">
        oIDE notifies you when an agent needs you or finishes. Use the bell to pause desktop notifications for a while.
      </OnceTip>
    </footer>
  );
}

/**
 * "Autopilot · 2 running · 4 waiting" with Pause / Resume (ADR 0039), shown only while a board has
 * Autopilot on. Pause stops every Autopilot start at once; agents already running keep running.
 */
export function AutopilotStatus() {
  const boards = useAutopilot((s) => s.boards);
  const paused = useAutopilot((s) => s.paused);
  const checkingMain = useAutopilot((s) => s.checkingMain);
  const pauseRef = useRef<HTMLButtonElement>(null);
  const on = enabledBoards(boards);
  if (!on.length) return null;
  const running = on.reduce((n, b) => n + b.running, 0);
  const waiting = on.reduce((n, b) => n + b.eligible, 0);
  // Main fails a declared check (the gate's base comparison): "Autopilot holding: main fails Test".
  const mainHold = paused ? undefined : on.find((b) => b.holding === 'main_failing');
  const checking = !!mainHold && !!checkingMain[mainHold.boardId];
  const toggle = () => void useAutopilot.getState().setPaused(!paused).catch(() => undefined);
  return (
    <div role="group" aria-label="Autopilot" className="h-[22px] flex items-center gap-1 shrink-0">
      {(() => {
        const title = mainHold ? AUTOPILOT_HOLD_TIPS.main_failing({ ...(mainHold.mainFailing ? { mainFailing: mainHold.mainFailing } : {}), ...(mainHold.mainUnknown ? { mainUnknown: mainHold.mainUnknown } : {}) }).join(' ') : `Autopilot is on for ${plural(on.length, 'board')}${paused ? ' and paused' : ''}`;
        // Fix main on its own: "· fixing (agent)" or "· fix waiting for you"; with an agent, the text opens it.
        const fixer = mainHold?.mainFix?.agentId;
        const text = `${mainHold ? `Autopilot holding: ${autopilotHoldText('main_failing', mainHold.mainFailing ? { mainFailing: mainHold.mainFailing } : {})}${mainFixText(mainHold.mainFix)}` : `Autopilot${paused ? ' paused' : ''}`} · ${running} running · ${waiting} waiting`;
        return fixer ? (
          <button
            type="button"
            onClick={() => navigate('focus', { agentId: fixer })}
            className="h-[22px] px-1 border-0 rounded-[5px] bg-transparent text-warn text-[11.5px] hover:bg-selected hover:underline focus-visible:bg-selected"
            title={`${title} Open the agent fixing main.`}
          >
            {text}
          </button>
        ) : (
          <span className={paused || mainHold ? 'text-warn' : 'text-ink-2'} title={title}>
            {text}
          </span>
        );
      })()}
      {mainHold && (
        // Fetch main, run the hold's checks on its tip now, end the hold when they pass.
        <button
          type="button"
          onClick={() => void useAutopilot.getState().checkMain(mainHold.boardId)}
          disabled={checking}
          aria-busy={checking}
          className="h-[22px] px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected disabled:opacity-70 disabled:hover:bg-transparent"
          title="Fetch main, run the failing check on it now, and start again if it passes"
        >
          {checking ? 'Checking main…' : 'Check main again'}
        </button>
      )}
      <button
        ref={pauseRef}
        type="button"
        onClick={toggle}
        className="h-[22px] px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected"
        aria-label={paused ? 'Resume Autopilot' : 'Pause Autopilot'}
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
      {/* Points at Pause, so only while it reads Pause; pressing it closes the tip (`acted`) and pauses. */}
      <OnceTip id="status.autopilot" anchorRef={pauseRef} when={!paused} placement="top" title="Stop Autopilot any time">
        Pause stops every Autopilot start at once. Agents already running keep going.
      </OnceTip>
    </div>
  );
}

const LANDING_STEP: Record<LocalLandingStep, (title: string) => string> = {
  updating: (t) => `merging main into ${t}`,
  checking: (t) => `checking ${t} with main`,
  merging: (t) => `merging ${t}`,
  pushing: (t) => `pushing ${t}`,
};

/**
 * "Landing · merging <title> · 2 waiting" with Pause / Resume (ADR 0038 amendment 2026-12-02), shown only
 * while a project has "Merge Verified work into main on this machine" on. Pause stops the queue's next step
 * at once; a merge or push already running finishes.
 */
export function LandingStatus() {
  const status = useLanding((s) => s.status);
  const byId = useAgents((s) => s.byId);
  if (!status.projects.length) return null;
  const paused = status.paused;
  const cur = status.projects.find((p) => p.current)?.current;
  const waiting = status.projects.reduce((n, p) => n + p.queued.length, 0);
  const hold = status.projects.find((p) => p.holding && p.holding !== 'paused')?.holding;
  const title = cur ? (byId[cur.agentId]?.title ?? 'an agent') : '';
  const parts = [paused ? 'Landing paused' : 'Landing', ...(cur ? [LANDING_STEP[cur.step](title)] : []), `${waiting} waiting`];
  const tip = [
    `Merges Verified work into main on this machine for ${plural(status.projects.length, 'project')}, oldest first, after checking it again with main merged in.`,
    ...(hold && !paused ? [`Holding: ${localLandingHoldText(hold)}.`] : []),
  ].join(' ');
  const toggle = () => void useLanding.getState().setPaused(!paused).catch(() => undefined);
  return (
    <div role="group" aria-label="Landing" className="h-[22px] flex items-center gap-1 shrink-0 min-w-0">
      <Tooltip content={tip} placement="top-end" portal>
        <span tabIndex={0} className={`truncate max-w-[340px] ${paused || hold ? 'text-warn' : 'text-ink-2'}`} data-testid="landing-status">
          {parts.join(' · ')}
          {hold && !paused ? ` · ${localLandingHoldText(hold)}` : ''}
        </span>
      </Tooltip>
      <button
        type="button"
        onClick={toggle}
        className="h-[22px] px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected"
        aria-label={paused ? 'Resume landing' : 'Pause landing'}
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
    </div>
  );
}

function CliStatus({ health, version }: { health: ReturnType<typeof cliHealth>; version?: string }) {
  const openSignIn = useTerminals((s) => s.openSignIn);
  if (health === 'sign-in') {
    return (
      <button
        type="button"
        onClick={() => openSignIn()}
        className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-warn text-[11.5px] hover:underline"
      >
        <StatusDot color="var(--color-warn)" size={6} />
        Sign in to Claude Code CLI
      </button>
    );
  }
  const meta = {
    connected: { color: 'var(--color-ok)', text: 'Claude Code CLI connected' },
    untested: { color: 'var(--color-warn)', text: `Claude Code CLI ${version ?? ''} (untested version)` },
    missing: { color: 'var(--color-bad)', text: 'Claude Code CLI not found' },
    checking: { color: 'var(--color-ink-4)', text: 'Checking Claude Code CLI…' },
    unknown: { color: 'var(--color-ink-4)', text: 'Claude Code CLI status unknown' },
  }[health];
  if (health === 'missing' || health === 'untested') {
    return (
      <button
        type="button"
        onClick={() => navigate('settings', { section: 'cli' })}
        title="Set the Claude Code CLI path in Settings"
        className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-ink-3 text-[11.5px] hover:underline"
      >
        <StatusDot color={meta.color} size={6} />
        {meta.text}
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1.5 shrink-0" title={version ? `claude ${version}` : undefined}>
      <StatusDot color={meta.color} size={6} />
      {meta.text}
    </span>
  );
}

/**
 * Antigravity's `agy` (ADR 0030), only once it is installed: connected, a sign-in link when an agent
 * reported that agy is signed out, or its used-up quota. agy reports no usage meters over ACP, only its
 * plan's name when a session starts and a notice when the quota is used up, with its reset time, so
 * this chip shows that rather than a Session / Week meter. Opens Settings › Antigravity.
 */
function AgyStatus({ now }: { now: number }) {
  const info = useAgy((s) => s.info);
  const openSignIn = useTerminals((s) => s.openSignIn);
  if (!info?.found) return null;
  // Main's state: set by agy's notice (and at start from agents still waiting on it), cleared by a turn that went through.
  const until = info.rateLimitedUntil ?? 0;
  if (until > now) {
    return (
      <Tooltip
        content={`${info.planName ? `${info.planName}: ` : ''}quota used up. It resets ${formatResetIn(until, now)} (${formatResetTime(until, now)}). Antigravity agents wait; oIDE does not retry.`}
        placement="top-start"
        portal
      >
        <button type="button" onClick={() => navigate('settings', { section: 'antigravity' })} className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-warn text-[11.5px] hover:underline">
          <StatusDot color="var(--color-warn)" size={6} />
          Antigravity quota used up · resets {formatResetIn(until, now)}
        </button>
      </Tooltip>
    );
  }
  if (info.signedIn === 'no') {
    return (
      <button type="button" onClick={() => openSignIn(undefined, 'Antigravity', 'antigravity')} className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-warn text-[11.5px] hover:underline">
        <StatusDot color="var(--color-warn)" size={6} />
        Sign in to Antigravity
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => navigate('settings', { section: 'antigravity' })}
      title={[info.version ? `agy ${info.version}` : undefined, info.planName].filter(Boolean).join(' · ') || undefined}
      className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-ink-3 text-[11.5px] hover:underline"
    >
      <StatusDot color={info.inTestedRange ? 'var(--color-ok)' : 'var(--color-warn)'} size={6} />
      {info.inTestedRange ? 'Antigravity CLI connected' : `Antigravity CLI ${info.version ?? ''} (untested version)`}
    </button>
  );
}
/**
 * Codex's `codex` (ADR 0040), only once it is installed: connected (its usage meter sits with the others), a sign-in link
 * when Codex says it is signed out (`codex login status`, or an agent's auth error), or a reached usage limit with
 * its reset time. Opens Settings › Codex.
 */
function CodexStatus({ now }: { now: number }) {
  const info = useCodex((s) => s.info);
  const openSignIn = useTerminals((s) => s.openSignIn);
  if (!info?.found) return null;
  const until = info.rateLimitedUntil ?? 0;
  if (until > now) {
    return (
      <Tooltip content={`Codex usage limit reached. It resets ${formatResetIn(until, now)} (${formatResetTime(until, now)}). Codex agents wait; oIDE does not retry.`} placement="top-start" portal>
        <button type="button" onClick={() => navigate('settings', { section: 'codex' })} className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-warn text-[11.5px] hover:underline">
          <StatusDot color="var(--color-warn)" size={6} />
          Codex limit reached · resets {formatResetIn(until, now)}
        </button>
      </Tooltip>
    );
  }
  if (info.signedIn === 'no') {
    return (
      <button type="button" onClick={() => openSignIn(undefined, 'Codex', 'codex')} className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-warn text-[11.5px] hover:underline">
        <StatusDot color="var(--color-warn)" size={6} />
        Sign in to Codex
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => navigate('settings', { section: 'codex' })}
      title={[info.version ? `codex ${info.version}` : undefined, info.planName ? `Plan: ${info.planName}` : undefined].filter(Boolean).join(' · ') || undefined}
      className="flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-ink-3 text-[11.5px] hover:underline"
    >
      <StatusDot color={info.inTestedRange ? 'var(--color-ok)' : 'var(--color-warn)'} size={6} />
      {info.inTestedRange ? 'Codex CLI connected' : `Codex CLI ${info.version ?? ''} (untested version)`}
    </button>
  );
}
