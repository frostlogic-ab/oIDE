/**
 * Autopilot's account pool as the renderer shows it (wiki autopilot.md › Account pool): which sign-ins a
 * person can put in the pool (every Claude Code account, Codex and Antigravity when found), with their
 * sign-in state and tightest usage. The pure part (candidates, labels) lives in `@oide/protocol`
 * (autopilot-readiness.ts) with the readiness function main runs too; the picker's choices and `usePoolInfo`,
 * which reads the stores main pushes to, stay here. The readiness panel's Accounts station and Settings › Agents ›
 * Autopilot both read it.
 */
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_ACCOUNT, poolMemberKey, spawnDefaultMember, type PoolCandidate, type PoolCliFound, type PoolInfo, type PoolMember, type Settings } from '@oide/protocol';
import { useAccounts } from '../stores/accounts';
import { useAgy } from '../stores/agy';
import { useCli } from '../stores/cli';
import { useCodex } from '../stores/codex';

export { PICK_LABELS, candidateName, describeMembers, listing, pct, poolCandidates, poolFound, type PoolCandidate, type PoolInfo } from '@oide/protocol';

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

/** The pool's inputs from the stores, kept current (usage, CLI detection) and re-timed each minute for stale windows. The same object until one changes. */
export function usePoolInfo(): PoolInfo {
  const usage = useAccounts((s) => s.usage);
  const claude = useCli((s) => (s.detected ? s.info : undefined));
  const codex = useCodex((s) => (s.detected ? s.info : undefined));
  const antigravity = useAgy((s) => (s.detected ? s.info : undefined));
  const claudeChecking = useCli((s) => s.checking);
  const codexChecking = useCodex((s) => s.checking);
  const agyChecking = useAgy((s) => s.checking);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return useMemo(
    () => ({ usage, claude, codex, antigravity, checking: { claude: claudeChecking, codex: codexChecking, antigravity: agyChecking }, now }),
    [usage, claude, codex, antigravity, claudeChecking, codexChecking, agyChecking, now],
  );
}
