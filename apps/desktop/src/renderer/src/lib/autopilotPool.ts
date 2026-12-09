/**
 * Autopilot's account pool as the renderer shows it (wiki autopilot.md › Account pool): which sign-ins a
 * person can put in the pool (every Claude Code account, Codex and Antigravity when found), with their
 * sign-in state and tightest usage. Pure, but for `usePoolInfo`, which reads the stores main pushes to.
 * The readiness panel's Accounts station and Settings › Agents › Autopilot both read it.
 */
import { useEffect, useState } from 'react';
import {
  AGENT_PROVIDER_LABELS,
  DEFAULT_ACCOUNT,
  accountKeys,
  accountLabel,
  poolMemberKey,
  spawnDefaultMember,
  tightestWindow,
  type AccountUsage,
  type AutopilotPick,
  type CliInfo,
  type PoolCliFound,
  type PoolMember,
  type Settings,
} from '@oide/protocol';
import { useAccounts } from '../stores/accounts';
import { useAgy } from '../stores/agy';
import { useCodex } from '../stores/codex';

/**
 * What the pool needs beyond the settings. `codex` / `antigravity`: `undefined` while detection has not
 * answered, `null` when there is no answer (counts as not found).
 */
export interface PoolInfo {
  usage: readonly AccountUsage[];
  codex: CliInfo | null | undefined;
  antigravity: CliInfo | null | undefined;
  now: number;
}

/** One sign-in a person can put in the pool. */
export interface PoolCandidate {
  member: PoolMember;
  /** `poolMemberKey`. */
  key: string;
  /** The account's label (Claude Code) or the CLI's name. */
  label: string;
  /** "Claude Code", "Codex", "Antigravity". */
  cli: string;
  signedIn: 'yes' | 'no' | 'unknown';
  /** The tightest plan window's share, 0..1, when known. */
  usage?: number;
}

export const PICK_LABELS: Record<AutopilotPick, string> = { spawn_default: "Spawn's default", round_robin: 'Round robin', least_usage: 'Least usage' };

export function poolFound(info: Pick<PoolInfo, 'codex' | 'antigravity'>): PoolCliFound {
  return { codex: info.codex?.found === true, antigravity: info.antigravity?.found === true };
}

/** Codex's tightest live window (its `usedPercent` is 0..100). */
function codexUsage(info: CliInfo, now: number): number | undefined {
  const live = (info.usage ?? []).filter((w) => w.resetsAt === undefined || w.resetsAt > now);
  return live.length ? Math.max(...live.map((w) => w.usedPercent)) / 100 : undefined;
}

/** Every sign-in the pool can hold, in pool order: the Claude Code accounts (default first), then Codex and Antigravity when found. */
export function poolCandidates(settings: Pick<Settings, 'accounts'>, info: PoolInfo): PoolCandidate[] {
  const out: PoolCandidate[] = accountKeys(settings.accounts).map((account) => {
    const u = info.usage.find((x) => x.accountId === account);
    const member: PoolMember = { provider: 'claude', account };
    const usage = u ? tightestWindow(u.windows, info.now)?.utilization : undefined;
    return { member, key: poolMemberKey(member), label: accountLabel(settings.accounts, account) ?? account, cli: AGENT_PROVIDER_LABELS.claude, signedIn: u?.signedIn ?? 'unknown', ...(usage !== undefined ? { usage } : {}) };
  });
  if (info.codex?.found) {
    const usage = codexUsage(info.codex, info.now);
    out.push({ member: { provider: 'codex' }, key: 'codex', label: AGENT_PROVIDER_LABELS.codex, cli: AGENT_PROVIDER_LABELS.codex, signedIn: info.codex.signedIn, ...(usage !== undefined ? { usage } : {}) });
  }
  if (info.antigravity?.found) {
    out.push({ member: { provider: 'antigravity' }, key: 'antigravity', label: AGENT_PROVIDER_LABELS.antigravity, cli: AGENT_PROVIDER_LABELS.antigravity, signedIn: info.antigravity.signedIn });
  }
  return out;
}

/** "Work (Claude Code)", "Codex". */
export function candidateName(c: Pick<PoolCandidate, 'label' | 'cli' | 'member'>): string {
  return c.member.provider === 'claude' ? `${c.label} (${c.cli})` : c.label;
}

/** "A", "A and B", "A, B and C". */
export function listing(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Members named as one phrase, the Claude Code accounts grouped: "Work, Personal (Claude Code) and Codex". */
export function describeMembers(cs: readonly PoolCandidate[]): string {
  const claude = cs.filter((c) => c.member.provider === 'claude');
  const items = [...(claude.length ? [`${claude.map((c) => c.label).join(', ')} (${AGENT_PROVIDER_LABELS.claude})`] : []), ...cs.filter((c) => c.member.provider !== 'claude').map((c) => c.label)];
  return listing(items);
}

/**
 * What the picker shows checked: the saved pool's members that are still candidates, in candidate order,
 * or Spawn's default member when none is left (or nothing was saved).
 */
export function checkedKeys(settings: Pick<Settings, 'accounts' | 'spawn' | 'agents'>, candidates: readonly PoolCandidate[], found: PoolCliFound): string[] {
  const saved = new Set((settings.agents.autopilot.pool ?? []).map(poolMemberKey));
  const keys = candidates.filter((c) => saved.has(c.key)).map((c) => c.key);
  if (keys.length) return keys;
  const def = poolMemberKey(spawnDefaultMember(settings, found));
  return candidates.some((c) => c.key === def) ? [def] : candidates.slice(0, 1).map((c) => c.key);
}

/** The pool to save for these checked keys, in candidate order (the order round robin walks). */
export function poolFor(candidates: readonly PoolCandidate[], keys: readonly string[]): PoolMember[] {
  const set = new Set(keys);
  return candidates.filter((c) => set.has(c.key)).map((c) => (c.member.provider === 'claude' ? { provider: 'claude', account: c.member.account ?? DEFAULT_ACCOUNT } : { provider: c.member.provider }));
}

/** "42%". */
export function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** The pool's inputs from the stores, kept current (usage, CLI detection) and re-timed each minute for stale windows. */
export function usePoolInfo(): PoolInfo {
  const usage = useAccounts((s) => s.usage);
  const codex = useCodex((s) => (s.detected ? s.info : undefined));
  const antigravity = useAgy((s) => (s.detected ? s.info : undefined));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return { usage, codex, antigravity, now };
}
