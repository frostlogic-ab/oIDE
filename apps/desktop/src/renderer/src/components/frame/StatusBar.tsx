import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_ACCOUNT, localLandingHoldDetailText, providerOf, type LocalLandingStep } from '@oide/protocol';
import { StatusDot, Tooltip } from '@oide/ui';
import { useCli } from '../../stores/cli';
import { countAgents, useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { formatResetTime, formatTokens, plural } from '../../lib/format';
import { landingWaits } from '../../lib/landingWaits';
import { meterWindows } from '../../lib/planWindows';
import { LandingHoldFix } from '../LandingHoldFix';
import { PlanUsageMeter, latestPlanUsage } from './PlanUsage';
import { CodexUsageMeter } from './CodexUsage';
import { AccountChip, AccountsUsage } from './AccountsUsage';
import { NotificationsMenu } from './NotificationsMenu';
import { SetupTab } from './SetupTab';
import { SpawnDockTab } from './SpawnDockTab';
import { useAccounts } from '../../stores/accounts';
import { useLanding } from '../../stores/landing';
import { useCodex } from '../../stores/codex';
import { useSettings } from '../../stores/settings';
import { OnceTip } from '../OnceTip';
import { AutopilotStatus } from './AutopilotStatus';
import { GateBatchStatus } from './GateBatchStatus';
import { AgentClis } from './CliStatus';
import { VaultStatus } from './VaultStatus';

/**
 * 26px status bar. The plan meters (Session and Week) show only the utilization the CLI reported in
 * its `rate_limit_event` (every window of `unifiedWindows`, kept per account in main); hovering
 * lists each window with its reset time. Before main has any window, the newest agent `planUsage`
 * (PlanUsage.tsx). Status-bar tooltips are portalled: the bar clips its overflow.
 * Also shows what oIDE measures: tokens today (opens the Usage screen) and the reset time of the last
 * rate-limit event. With two or more Claude Code accounts (ADR 0021), the plan meter and the
 * rate-limit notice are per account instead (AccountsUsage.tsx). Codex's own plan has its meter beside
 * them (CodexUsage.tsx). Unfinished setup and a minimized Spawn dialog wait here as tabs (SetupTab.tsx, SpawnDockTab.tsx).
 *
 * Layout, by priority. Left: one Agent CLIs chip, plus a warn chip for any CLI that needs the person
 * (CliStatus.tsx), and one for a locked Vault that agents wait for (VaultStatus.tsx). Middle: work in flight (Autopilot, Landing) shrinks and truncates, its Pause staying whole;
 * the sessions count goes first. Right: the meters, Rate limited and the bell never shrink; below 1100px of bar,
 * Tokens today and "N projects open" hide (both stay in the Agent CLIs popover, tokens on the Usage screen).
 */
/** Below this bar width (the footer's container query), Tokens today and "N projects open" hide. */
const NARROW_HIDDEN = '@max-[1100px]/status:hidden';

/** What the status bar says, for the bar itself and for the phone's Status sheet (StatusSheet.tsx). */
export function useStatusData() {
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
      // Claude Code's plan limit; an Antigravity quota or a Codex limit shows on its own CLI chip (CliStatus.tsx).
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
  const countsText = `${plural(sessions, 'session')} · ${plural(worktrees, 'worktree')} · ${subagents} ${subagents === 1 ? 'subagent' : 'subagents'} active`;
  const projectsText = `${plural(projectsOpen, 'project')} open`;
  return { now, usage, codexInfo, accountUsage, perAccount, single, singleHasWindows, planUsage: derived.planUsage, sessions, resetAt, limited, countsText, projectsText };
}

export function StatusBar() {
  const { now, usage, codexInfo, accountUsage, perAccount, single, singleHasWindows, planUsage, sessions, resetAt, limited, countsText, projectsText } = useStatusData();
  const meterRef = useRef<HTMLSpanElement>(null);
  const tokensRef = useRef<HTMLButtonElement>(null);
  const limitRef = useRef<HTMLButtonElement>(null);
  const bellRef = useRef<HTMLSpanElement>(null);
  const meterShown = perAccount || singleHasWindows || !!planUsage;

  return (
    // `@container/status`: what gives way follows the bar's own width. `justify-end`: should the bar ever be too
    // narrow for what cannot shrink, it is cut at the left, never at the right (limits and the bell stay).
    <footer
      className="@container/status h-status shrink-0 flex items-center justify-end gap-4 px-3.5 bg-chrome border-t border-line text-ink-3 text-[11.5px] whitespace-nowrap overflow-hidden"
      data-testid="status-bar"
    >
      <AgentClis now={now} extras={{ counts: countsText, projects: projectsText, ...(usage ? { tokensToday: usage.tokensToday } : {}) }} />
      <VaultStatus />
      <SetupTab />
      <SpawnDockTab />
      {/* The first thing to go: the counts live in the spacer, so they only ever use room nothing else needs. */}
      <div className="flex-1 min-w-0 flex">
        <span className="min-w-0 truncate" data-testid="status-counts" title={`${countsText} · ${projectsText}`}>
          {countsText}
        </span>
      </div>
      <AutopilotStatus />
      <GateBatchStatus />
      <LandingStatus />
      <div role="group" aria-label="Usage" className="h-[22px] flex items-center gap-1 shrink-0">
        {/* Plan meter only from the CLI's own rate_limit_event utilization (never a guessed %). */}
        <span ref={meterRef} className="h-[22px] flex items-center gap-1 empty:hidden">
          {perAccount ? (
            <AccountsUsage accounts={accountUsage} now={now} />
          ) : single && singleHasWindows ? (
            <AccountChip account={single} now={now} label={false} />
          ) : (
            planUsage && <PlanUsageMeter usage={planUsage} />
          )}
        </span>
        <CodexUsageMeter info={codexInfo} now={now} />
        {/* Hidden on a narrow bar: the Usage screen and the Agent CLIs popover still have it. */}
        {usage && (
          <Tooltip content="Tokens used by oIDE agents today (cache included). Open Usage for charts and stats." placement="top-end" portal anchorClassName={NARROW_HIDDEN}>
            <button ref={tokensRef} type="button" onClick={() => navigate('usage', {})} className="h-[22px] flex items-center gap-1.5 px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected">
              Tokens today <span className="text-ink font-mono text-[11px]">{formatTokens(usage.tokensToday)}</span>
            </button>
          </Tooltip>
        )}
        {limited && resetAt !== undefined && !perAccount && (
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
      <span className={`shrink-0 ${NARROW_HIDDEN}`} data-testid="status-projects">
        {projectsText}
      </span>
      <OnceTip id="status.plan-meter" byTouch="How much of your Claude plan's session and weekly limits your agents have used, as the Claude Code CLI reports them." anchorRef={meterRef} when={meterShown} placement="top" title="Your plan's limits">
        How much of your Claude plan's session and weekly limits your agents have used, as the Claude Code CLI reports
        them. Hover the meter for when each one resets.
      </OnceTip>
      <OnceTip id="status.rate-limited" anchorRef={limitRef} when={limited && !perAccount} placement="top" title="Agents are waiting">
        Your plan's limit was reached, so these agents stopped where they were. oIDE never retries on its own: once
        the limit resets, press Resume on each agent and it continues where it stopped.
      </OnceTip>
      <OnceTip id="status.usage" byTouch="Tap Tokens today for charts of tokens and sessions per day, by project and model. All measured on this computer." anchorRef={tokensRef} when={!!usage && sessions > 0} placement="top" title="See your usage">
        Click Tokens today for charts of tokens and sessions per day, by project and model. All measured on this computer.
      </OnceTip>
      <OnceTip id="status.notifications" anchorRef={bellRef} when={sessions > 0} placement="top" title="Pause notifications">
        oIDE notifies you when an agent needs you or finishes. Use the bell to pause desktop notifications
        and the orchestrator's voice for a while.
      </OnceTip>
    </footer>
  );
}

const LANDING_STEP: Record<LocalLandingStep, (title: string) => string> = {
  updating: (t) => `merging main into ${t}`,
  checking: (t) => `checking ${t} with main`,
  'batch-checking': (t) => `checking ${t}`,
  merging: (t) => `merging ${t}`,
  pushing: (t) => `pushing ${t}`,
};

/** Below this bar width the Landing line names the step without the card's title ("Landing · checking · 2 waiting"). */
const LANDING_FULL = '@max-[1600px]/status:hidden';
const LANDING_SHORT = 'hidden @max-[1600px]/status:inline';

/** Everything the Landing line says, or null while no project merges Verified work into main on this machine. */
export function useLandingLine() {
  const status = useLanding((s) => s.status);
  const byId = useAgents((s) => s.byId);
  if (!status.projects.length) return null;
  const paused = status.paused;
  const working = status.projects.find((p) => p.current);
  const cur = working?.current;
  const batch = working?.batch;
  const waiting = status.projects.reduce((n, p) => n + p.queued.length, 0);
  const held = status.projects.find((p) => p.holding && p.holding !== 'paused');
  const hold = held?.holding && localLandingHoldDetailText(held.holding, held.holdingDetail);
  const waits = status.projects.flatMap((p) => landingWaits(p, paused));
  const named = waits.map((w) => `${byId[w.agentId]?.title ?? 'an agent'}: ${w.text}`);
  /** The first one, and how many more: `titled` false on a narrow bar. */
  const waitLine = (titled: boolean) => (waits.length && !paused ? [`${titled ? named[0]! : waits[0]!.text}${waits.length > 1 ? ` (and ${waits.length - 1} more)` : ''}`] : []);
  const title = batch ? `${batch.length} together` : cur ? (byId[cur.agentId]?.title ?? 'an agent') : '';
  // The whole queue waits on the gate checking this one again with main merged in: since when.
  const since = cur?.step === 'checking' && cur.since !== undefined && !batch ? formatResetTime(cur.since) : undefined;
  const head = paused ? 'Landing paused' : 'Landing';
  const line = (step: string | undefined, titled: boolean) =>
    [step && since ? `${head}: ${step}` : head, ...(step && !since ? [step] : []), `${waiting} waiting`, ...(hold && !paused ? [hold] : []), ...waitLine(titled)].join(' · ');
  const full = line(cur ? (since ? `checking ${title} with main merged in (since ${since})` : LANDING_STEP[cur.step](title)) : undefined, true);
  const short = cur && !batch ? line(since ? `checking (since ${since})` : cur.step, false) : waits.length ? line(batch ? LANDING_STEP[cur!.step](title) : undefined, false) : full;
  const about = `Merges Verified work into main on this machine for ${plural(status.projects.length, 'project')}, oldest first, after checking it again with main merged in, several changes together when it can.${
    hold && !paused ? ` Holding: ${hold}.` : ''
  }${since ? ' The queue waits until those checks answer; they go first among the checks waiting for the machine.' : ''}`;
  return {
    paused,
    full,
    short,
    about,
    named,
    holding: held?.holding,
    amber: paused || !!hold || waits.length > 0,
    /** The queue holds, or gave work up: a person's turn. Work that waits for its next try is not. */
    needsYou: !paused && (!!hold || status.projects.some((p) => (p.stopped ?? []).length > 0)),
    toggle: () => void useLanding.getState().setPaused(!paused).catch(() => undefined),
  };
}

/**
 * "Landing · merging <title> · 2 waiting" with Pause / Resume (ADR 0038 amendment 2026-12-02), shown only
 * while a project has "Merge Verified work into main on this machine" on. While the queue waits on the gate checking
 * work again with main merged in: "Landing: checking <title> with main merged in (since 22:00) · 4 waiting". Pause stops the queue's next step
 * at once; a merge or push already running finishes. On a bar under 1600px the line drops the title
 * ("Landing · checking · 2 waiting"; a batch reads "Landing · checking 3 together · 2 waiting" at any width), and it truncates when space is shorter still; the tooltip has the full line.
 * Work that waits for its next try, or that the queue stopped landing, is on the line with its last error; the tooltip
 * names each one, and has the commands that end a hold for a missing git identity.
 */
export function LandingStatus() {
  const landing = useLandingLine();
  if (!landing) return null;
  const { paused, full, short } = landing;
  const tip = (
    <>
      <span className="block">{full}</span>
      <span className="block mt-1 font-normal">{landing.about}</span>
      {!paused && <LandingHoldFix reason={landing.holding} />}
      {landing.named.map((w, i) => (
        <span key={i} className="block mt-1 font-normal">
          {w}
        </span>
      ))}
    </>
  );
  return (
    <div role="group" aria-label="Landing" className="h-[22px] flex items-center gap-1 min-w-0 shrink">
      <Tooltip content={tip} placement="top-end" portal className="whitespace-normal! w-max max-w-[420px]">
        <span tabIndex={0} className={`truncate max-w-[420px] ${landing.amber ? 'text-warn' : 'text-ink-2'}`} data-testid="landing-status">
          {short === full ? (
            full
          ) : (
            <>
              <span className={LANDING_FULL}>{full}</span>
              <span className={LANDING_SHORT}>{short}</span>
            </>
          )}
        </span>
      </Tooltip>
      <button
        type="button"
        onClick={landing.toggle}
        className="shrink-0 h-[22px] px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected"
        aria-label={paused ? 'Resume landing' : 'Pause landing'}
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
    </div>
  );
}
