import {
  AUTOPILOT_RATE_LIMIT_MARGIN_MS,
  DEFAULT_ACCOUNT,
  providerOf,
  takesRunningSlot,
  liveWindows,
  tightestWindow,
  type AccountUsage,
  type AgentProvider,
  type AgentSpec,
  type AgentSummary,
  type CliInfo,
  type GovernorHold,
  type Settings,
} from '@oide/protocol';

/**
 * The governor (hard rule 6): the account lines every unattended start must pass, shared by Autopilot
 * (ADR 0039) and Schedules. One instance in main, so a rate limit one of them saw holds the other too.
 *
 * - `rate_limited`: the CLI reported a reset for the account (held until two minutes after it, even
 *   once it passed), or an agent on the account still waits for one;
 * - `signed_out`: the account's CLI said it is not signed in (every start would fail);
 * - `usage_ceiling`: the tightest plan window is at or above Settings › Agents › Autopilot's ceiling (Claude Code
 *   accounts, and Codex, which reports its usage windows; Antigravity reports none, so only the other lines apply);
 * - `no_slot`: this computer has no free running slot, or an agent is queued for one. Max running is one limit for
 *   the whole computer, across every account and CLI (Claude Code accounts, Codex, Antigravity), so a pool never
 *   walks past a full account onto the next. Artifact agents neither hold a slot nor wait for one (ADR 0017 §1), so a
 *   chat with a board or a doc never holds a start back.
 *
 * Autopilot adds its own pace, daily cap and review limit on top; Schedules add their 30 minute window.
 */
export interface GovernorDeps {
  settings(): Pick<Settings, 'agents'>;
  /** Live agents (the Wall). */
  agents(): AgentSummary[];
  spec(id: string): AgentSpec | undefined;
  /** Agents holding a running slot on any account (supervisor.runningCount(): artifact agents never count). */
  runningCount(): number;
  /** Claude Code accounts' plan usage (AccountsService.snapshot()). */
  accounts(): AccountUsage[];
  /** The last rate-limit reset seen for an account key, even when it has passed. */
  rateLimitedUntil(account: string): number | undefined;
  /** What oIDE learned about another vendor's CLI (Codex: its sign-in and plan usage windows, ADR 0040). */
  providerCli?(provider: AgentProvider): CliInfo | undefined;
}

/**
 * The tightest of Codex's usage windows that has not reset yet, as a share (0-1), or undefined when it reported none.
 * Codex reports percent used per window (`account/rateLimits/updated`), not a utilization.
 */
export function codexUtilization(info: Pick<CliInfo, 'usage'> | undefined, now: number): number | undefined {
  const live = (info?.usage ?? []).filter((u) => u.resetsAt === undefined || u.resetsAt > now);
  if (!live.length) return undefined;
  return Math.max(...live.map((u) => u.usedPercent)) / 100;
}

/**
 * When the usage ceiling lets go by itself: once every window at or above it has reset. Undefined while one of those did
 * not say when it resets.
 */
function ceilingEnds(windows: ReadonlyArray<{ share: number | undefined; resetsAt?: number | undefined }>, ceiling: number): { retryAt?: number } {
  const ends = windows.filter((w) => w.share !== undefined && w.share >= ceiling).map((w) => w.resetsAt);
  return ends.length && ends.every((t) => t !== undefined) ? { retryAt: Math.max(...ends) } : {};
}

export interface GovernorVerdict {
  /** The line that holds a start back; unset when a start may go ahead. */
  hold?: GovernorHold;
  /** When the hold is known to end (the end of a rate-limit margin, the reset of the plan windows at the ceiling): look again then. */
  retryAt?: number;
  /** `usage_ceiling`: the tightest window's usage, in whole percents (0-1), so a small drift is not a change. */
  usage?: number;
}

/** The account key an agent runs on: its rate limit, sign-in and usage lines are per account key. */
export function accountKeyOf(spec: Pick<AgentSpec, 'accountId' | 'provider'> | undefined): string {
  const p = providerOf(spec);
  return p === 'claude' ? (spec?.accountId ?? DEFAULT_ACCOUNT) : p;
}

export class AccountGovernor {
  /** Highest rate-limit reset seen per account (the margin applies after it, even once it passed). */
  private readonly seenLimit = new Map<string, number>();

  constructor(private readonly d: GovernorDeps) {}

  /** Whether a start on `account` (an account key: `default`, `acc-…` or `antigravity`) may go ahead at `now`. */
  check(account: string, provider: AgentProvider, now: number): GovernorVerdict {
    const s = this.d.settings();
    const live = this.d.agents();
    const onAccount = (a: AgentSummary) => accountKeyOf(this.d.spec(a.id) ?? a) === account;
    const until = this.d.rateLimitedUntil(account);
    if (until !== undefined) this.seenLimit.set(account, Math.max(until, this.seenLimit.get(account) ?? 0));
    const seen = this.seenLimit.get(account);
    if (seen !== undefined && now < seen + AUTOPILOT_RATE_LIMIT_MARGIN_MS) return { hold: 'rate_limited', retryAt: seen + AUTOPILOT_RATE_LIMIT_MARGIN_MS };
    if (live.some((a) => a.status === 'rate-limited' && onAccount(a))) return { hold: 'rate_limited' };
    // Codex reports its sign-in and plan usage windows; Antigravity reports neither, so only the other lines apply.
    if (provider === 'codex') {
      const info = this.d.providerCli?.('codex');
      if (info?.signedIn === 'no') return { hold: 'signed_out' };
      const used = codexUtilization(info, now);
      if (used !== undefined && used >= s.agents.autopilot.usageCeiling) {
        const live = (info?.usage ?? []).filter((u) => u.resetsAt === undefined || u.resetsAt > now);
        const ends = ceilingEnds(live.map((u) => ({ share: u.usedPercent / 100, resetsAt: u.resetsAt })), s.agents.autopilot.usageCeiling);
        return { hold: 'usage_ceiling', usage: Math.round(Math.min(1, Math.max(0, used)) * 100) / 100, ...ends };
      }
    }
    // Claude Code accounts report plan windows.
    if (provider === 'claude') {
      const usage = this.d.accounts().find((u) => u.accountId === account);
      if (usage?.signedIn === 'no') return { hold: 'signed_out' };
      const w = usage ? tightestWindow(usage.windows, now) : undefined;
      if (w?.utilization !== undefined && w.utilization >= s.agents.autopilot.usageCeiling) {
        const ends = ceilingEnds(liveWindows(usage?.windows ?? [], now).map((x) => ({ share: x.utilization, resetsAt: x.resetsAt })), s.agents.autopilot.usageCeiling);
        return { hold: 'usage_ceiling', usage: Math.round(Math.min(1, Math.max(0, w.utilization)) * 100) / 100, ...ends };
      }
    }
    // Max running counts every account and CLI together, and the supervisor's queue is first come, first served.
    if (this.d.runningCount() >= s.agents.maxRunning) return { hold: 'no_slot' };
    if (live.some((a) => a.status === 'queued' && takesRunningSlot(this.d.spec(a.id) ?? a))) return { hold: 'no_slot' };
    return {};
  }
}
