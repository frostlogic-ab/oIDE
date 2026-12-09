import { z } from 'zod';
import { AGENT_PROVIDER_LABELS, AgentProvider } from './agent.js';
import { ACCOUNT_LABEL_MAX, ACCOUNTS_MAX, AccountKey, accountKeys, accountLabel, DEFAULT_ACCOUNT, spawnDefaultAccount, type AccountsSettings } from './accounts.js';
import { GOVERNOR_HOLDS, type GovernorHold } from './schedules.js';

/**
 * Autopilot's account pool (wiki autopilot.md): which agent CLIs and Claude Code accounts Autopilot may
 * start agents on, and how it picks one for each start. Pure: the service feeds in the governor's
 * verdicts and the usage it already knows; nothing here reads a CLI's files.
 */

/**
 * How Autopilot picks a pool member:
 * - `spawn_default`: Spawn's default CLI and account, as before the pool existed (the pool is ignored);
 * - `round_robin`: the next member after the last one used, in pool order, that is not held;
 * - `least_usage`: the member whose tightest plan window is the least used.
 */
export const AUTOPILOT_PICKS = ['spawn_default', 'round_robin', 'least_usage'] as const;
export const AutopilotPick = z.enum(AUTOPILOT_PICKS);
export type AutopilotPick = z.infer<typeof AutopilotPick>;

/** Every Claude Code account (the default one and the extras) plus Codex and Antigravity. */
export const AUTOPILOT_POOL_MAX = ACCOUNTS_MAX + 1 + 2;

/**
 * One pool member. `account` only for Claude Code (`default` when unset); Codex and Antigravity each
 * have a single sign-in, so their member is the CLI itself.
 */
export const PoolMember = z
  .object({
    provider: AgentProvider,
    account: AccountKey.optional(),
  })
  .refine((m) => m.provider === 'claude' || m.account === undefined, {
    message: 'Only a Claude Code pool member names an account',
    path: ['account'],
  });
export type PoolMember = z.infer<typeof PoolMember>;

/** `settings.agents.autopilot.pool`: unique members, in the order round robin walks them. */
export const AutopilotPool = z
  .array(PoolMember)
  .max(AUTOPILOT_POOL_MAX)
  .refine((ms) => new Set(ms.map(poolMemberKey)).size === ms.length, { message: 'The pool lists a CLI or account twice' });

/** Stable key of a member: `claude:default`, `claude:acc-…`, `codex`, `antigravity`. */
export function poolMemberKey(m: PoolMember): string {
  return m.provider === 'claude' ? `claude:${m.account ?? DEFAULT_ACCOUNT}` : m.provider;
}

/** The governor's account key for a member (`accountKeyOf`): `default`, `acc-…`, `codex` or `antigravity`. */
export function poolMemberAccount(m: PoolMember): string {
  return m.provider === 'claude' ? (m.account ?? DEFAULT_ACCOUNT) : m.provider;
}

/** A member's name for the person: a Claude Code account's label, else the CLI's name ("Codex"). */
export function poolMemberLabel(accounts: AccountsSettings, m: PoolMember): string {
  if (m.provider !== 'claude') return AGENT_PROVIDER_LABELS[m.provider];
  const label = accountLabel(accounts, m.account ?? DEFAULT_ACCOUNT)?.trim();
  return (label || AGENT_PROVIDER_LABELS.claude).slice(0, ACCOUNT_LABEL_MAX);
}

/** The pool's size for telemetry: `1`, `2` or `3+` (never which members). */
export const AUTOPILOT_POOL_BUCKETS = ['1', '2', '3+'] as const;
export type AutopilotPoolBucket = (typeof AUTOPILOT_POOL_BUCKETS)[number];
export function poolBucket(n: number): AutopilotPoolBucket {
  return n <= 1 ? '1' : n === 2 ? '2' : '3+';
}

/** What `poolMembers` needs from the settings (`Settings` fits). */
export interface PoolSettings {
  accounts: AccountsSettings;
  spawn: { defaultProvider: AgentProvider };
  agents: { autopilot: { pool?: readonly PoolMember[] | undefined; pick: AutopilotPick } };
}

/** Which other vendors' CLIs oIDE found on this computer. */
export interface PoolCliFound {
  codex: boolean;
  antigravity: boolean;
}

/** The member Spawn preselects: its default CLI when found, else Claude Code on Spawn's default account. */
export function spawnDefaultMember(s: Pick<PoolSettings, 'accounts' | 'spawn'>, found: PoolCliFound): PoolMember {
  const p = s.spawn.defaultProvider;
  if (p === 'antigravity' && found.antigravity) return { provider: 'antigravity' };
  if (p === 'codex' && found.codex) return { provider: 'codex' };
  return { provider: 'claude', account: spawnDefaultAccount(s.accounts) };
}

/**
 * The effective pool, in order: the saved members whose Claude Code account still exists and whose CLI
 * was found (Claude Code members always carry their account). Spawn's default member when the pick is
 * `spawn_default`, no pool is saved, or nothing is left.
 */
export function poolMembers(s: PoolSettings, found: PoolCliFound): PoolMember[] {
  const { pool, pick } = s.agents.autopilot;
  const fallback = [spawnDefaultMember(s, found)];
  if (pick === 'spawn_default' || !pool?.length) return fallback;
  const known = new Set<string>(accountKeys(s.accounts));
  const out: PoolMember[] = [];
  const seen = new Set<string>();
  for (const m of pool) {
    let member: PoolMember;
    if (m.provider === 'claude') {
      const account = m.account ?? DEFAULT_ACCOUNT;
      if (!known.has(account)) continue;
      member = { provider: 'claude', account };
    } else {
      if (!found[m.provider]) continue;
      member = { provider: m.provider };
    }
    const key = poolMemberKey(member);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(member);
  }
  return out.length ? out : fallback;
}

/** The governor's verdict for one member (`GovernorVerdict` in main fits). */
export interface PoolVerdict {
  hold?: GovernorHold | undefined;
  retryAt?: number | undefined;
  /** `usage_ceiling`: the tightest window's usage, 0..1. */
  usage?: number | undefined;
}

export interface ChooseAccountInput {
  members: readonly PoolMember[];
  pick: AutopilotPick;
  /** By `poolMemberKey`; a member with no verdict is not held. */
  verdicts: Readonly<Record<string, PoolVerdict | undefined>>;
  /** By `poolMemberKey`: the tightest window's share (0..1), or undefined when the CLI reported none. */
  usage: Readonly<Record<string, number | undefined>>;
  /** By `poolMemberKey`: tokens used today, the tie-break for least usage (0 when unknown). */
  tokensToday?: Readonly<Record<string, number | undefined>>;
  /** `poolMemberKey` of the member Autopilot started on last. */
  lastPicked?: string | undefined;
}

export type PoolChoice =
  | { member: PoolMember; key: string }
  | {
      member: undefined;
      /** The one hold reported for the whole pool. */
      hold: GovernorHold;
      /** `usage_ceiling`: the lowest usage among the members at the ceiling. */
      usage?: number;
      /** The earliest time any member's hold is known to end. */
      retryAt?: number;
    };

/** Order in which a held pool reports its hold: the first one any member has. */
const HOLD_ORDER: readonly GovernorHold[] = GOVERNOR_HOLDS;

/**
 * The member the next Autopilot start should use, or the hold to report when every member holds.
 * `spawn_default` only ever considers the first member (the pool is Spawn's default then).
 */
export function chooseAccount(input: ChooseAccountInput): PoolChoice {
  const { pick, verdicts, usage, lastPicked } = input;
  const members = pick === 'spawn_default' ? input.members.slice(0, 1) : input.members;
  const keys = members.map(poolMemberKey);
  const free = (i: number): boolean => !verdicts[keys[i]!]?.hold;

  if (pick === 'round_robin') {
    const last = lastPicked === undefined ? -1 : keys.indexOf(lastPicked);
    for (let step = 1; step <= members.length; step++) {
      const i = (last + step) % members.length;
      if (free(i)) return { member: members[i]!, key: keys[i]! };
    }
  } else {
    const tokens = input.tokensToday ?? {};
    // Antigravity never reports usage: after every member with a known one. Others report once used: none = 0.
    const rank = (i: number): number => (members[i]!.provider === 'antigravity' ? Number.POSITIVE_INFINITY : (usage[keys[i]!] ?? 0));
    const order = (a: number, b: number): number => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra < rb ? -1 : 1;
      const ta = tokens[keys[a]!] ?? 0;
      const tb = tokens[keys[b]!] ?? 0;
      if (ta !== tb) return ta < tb ? -1 : 1;
      return a - b;
    };
    const best = members.map((_, i) => i).filter(free).sort(order)[0];
    if (best !== undefined) return { member: members[best]!, key: keys[best]! };
  }

  return poolHold(keys.map((k) => verdicts[k] ?? {}));
}

/** The one hold a fully held pool reports, the lowest usage at the ceiling and the earliest retry. */
function poolHold(vs: readonly PoolVerdict[]): Extract<PoolChoice, { member: undefined }> {
  const hold = HOLD_ORDER.find((h) => vs.some((v) => v.hold === h)) ?? 'no_slot';
  const out: Extract<PoolChoice, { member: undefined }> = { member: undefined, hold };
  if (hold === 'usage_ceiling') {
    const used = vs.filter((v) => v.hold === 'usage_ceiling' && typeof v.usage === 'number').map((v) => v.usage!);
    if (used.length) out.usage = Math.min(...used);
  }
  const retry = vs.map((v) => v.retryAt).filter((t): t is number => typeof t === 'number');
  if (retry.length) out.retryAt = Math.min(...retry);
  return out;
}
