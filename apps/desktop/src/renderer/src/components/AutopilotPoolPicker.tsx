/**
 * The account pool picker (wiki autopilot.md › Account pool): which Claude Code accounts and other agent
 * CLIs Autopilot starts on, and how it picks one per start. One component for the readiness panel's
 * Accounts station and Settings › Agents › Autopilot, so both show the same choice; it reads the live
 * settings, so a change in one place shows in the other at once.
 *
 * Saves `{ agents: { autopilot: { pool, pick } } }` on every change. At least one member stays checked
 * (the last one can't be unchecked), and Round robin and Least usage need two or more: unchecking down to
 * one goes back to Spawn's default.
 *
 * It shows the saved strategy as it is, like the Accounts station. When a pool lost members on its own
 * (accounts removed, CLIs no longer found) down to one, Round robin or Least usage shows selected but
 * disabled, with **Use Spawn's default**, which saves the one left and Spawn's default, so a fallen-back
 * pool can always be cleared from here.
 */
import { useId } from 'react';
import { AUTOPILOT_PICKS, poolMemberKey, spawnDefaultMember, type AutopilotPick, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { PICK_LABELS, candidateName, checkedKeys, pct, poolCandidates, poolFor, poolFound, type PoolCandidate, type PoolInfo } from '../lib/autopilotPool';
import { ipcErrorMessage } from '../lib/bridge';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/ui';

async function save(patch: { pool: ReturnType<typeof poolFor>; pick: AutopilotPick }, onSaved?: () => void): Promise<void> {
  try {
    await useSettings.getState().update({ agents: { autopilot: patch } });
    onSaved?.();
  } catch (err) {
    toast(`Could not save: ${ipcErrorMessage(err)}`, 'error');
  }
}

function memberNote(c: PoolCandidate): string {
  if (c.state === 'cli_missing') return `${c.cli} · CLI not found`;
  if (c.signedIn === 'no') return `${c.cli} · signed out`;
  if (c.usage !== undefined) return `${c.cli} · ${pct(c.usage)} used`;
  return c.cli;
}

export function AutopilotPoolPicker({
  settings,
  info,
  labelledBy,
  onSaved,
}: {
  settings: Settings;
  info: PoolInfo;
  /** The visible title outside (Settings' row); without it the picker shows its own. */
  labelledBy?: string;
  /** Runs once a change is saved. */
  onSaved?: (() => void) | undefined;
}) {
  const base = useId();
  const found = poolFound(info);
  const candidates = poolCandidates(settings, info);
  const checked = checkedKeys(settings, candidates, found);
  const pick = settings.agents.autopilot.pick;
  // A strategy saved with fewer members left than it needs (they were removed or are no longer found).
  const stranded = pick !== 'spawn_default' && checked.length < 2;
  const spawnDefault = candidates.find((c) => c.key === poolMemberKey(spawnDefaultMember(settings, found)));
  const lastId = `${base}-last`;
  const fewId = `${base}-few`;

  const toggle = (key: string, on: boolean) => {
    if (!on && checked.length === 1 && checked[0] === key) return; // the last member stays
    const keys = on ? [...checked, key] : checked.filter((k) => k !== key);
    void save({ pool: poolFor(candidates, keys), pick: keys.length < 2 ? 'spawn_default' : pick }, onSaved);
  };
  const choose = (p: AutopilotPick) => void save({ pool: poolFor(candidates, checked), pick: p }, onSaved);

  const desc: Record<AutopilotPick, string> = {
    spawn_default: `Every start uses ${spawnDefault ? candidateName(spawnDefault) : "Spawn's default"}, as Spawn would.`,
    round_robin: 'Each start goes to the next checked sign-in that is not held.',
    least_usage: 'Each start goes to the checked sign-in whose tightest plan window is the least used.',
  };

  return (
    <div className="flex flex-col gap-3 min-w-0" data-testid="autopilot-pool">
      <fieldset className="flex flex-col gap-1.5 m-0 p-0 border-0 min-w-0" {...(labelledBy ? { 'aria-labelledby': labelledBy } : {})}>
        {!labelledBy && <legend className="p-0 mb-1 text-[12px] font-semibold text-ink-2">Accounts Autopilot uses</legend>}
        {candidates.map((c) => {
          const isLast = checked.length === 1 && checked[0] === c.key;
          return (
            <label key={c.key} className={cn('flex gap-2 items-start touch:min-h-11 touch:py-1.5 box-border', isLast ? 'cursor-not-allowed' : 'cursor-pointer')}>
              <input
                type="checkbox"
                className="accent-accent mt-[3px]"
                checked={checked.includes(c.key)}
                disabled={isLast}
                aria-describedby={isLast ? lastId : undefined}
                onChange={(e) => toggle(c.key, e.target.checked)}
              />
              <span className="flex flex-col min-w-0">
                <span className="text-[13px] text-ink break-words">{c.label}</span>
                <span className={cn('text-[12px] leading-[1.45]', c.state === 'signed_out' || c.state === 'cli_missing' ? 'text-warn' : 'text-ink-3')}>{memberNote(c)}</span>
              </span>
            </label>
          );
        })}
        {checked.length === 1 && (
          <span id={lastId} className="text-[11.5px] text-ink-3 leading-[1.45]">
            At least one stays checked.
          </span>
        )}
      </fieldset>
      <fieldset className="flex flex-col gap-1.5 m-0 p-0 border-0 min-w-0" aria-describedby={checked.length < 2 ? fewId : undefined}>
        <legend className="p-0 mb-1 text-[12px] font-semibold text-ink-2">How Autopilot picks</legend>
        {AUTOPILOT_PICKS.map((p) => {
          const off = p !== 'spawn_default' && checked.length < 2;
          return (
            <label key={p} className={cn('flex gap-2 items-start touch:min-h-11 touch:py-1.5 box-border', off ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
              <input type="radio" name={`${base}-pick`} className="accent-accent mt-[3px]" value={p} checked={pick === p} disabled={off} aria-describedby={`${base}-${p}`} onChange={() => choose(p)} />
              <span className="flex flex-col min-w-0">
                <span className="text-[13px] text-ink">{PICK_LABELS[p]}</span>
                <span id={`${base}-${p}`} className="text-[12px] text-ink-3 leading-[1.45]">
                  {desc[p]}
                </span>
              </span>
            </label>
          );
        })}
        {checked.length < 2 && !stranded && (
          <span id={fewId} className="text-[11.5px] text-ink-3 leading-[1.45]">
            Check two or more sign-ins for Round robin or Least usage.
          </span>
        )}
        {stranded && (
          <span id={fewId} className="flex flex-col items-start gap-1 text-[11.5px] text-warn leading-[1.45]">
            {PICK_LABELS[pick]} has only one of your chosen sign-ins left. Check another, or use Spawn's default.
            <button
              type="button"
              onClick={() => choose('spawn_default')}
              className="bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px]"
            >
              Use Spawn's default
            </button>
          </span>
        )}
      </fieldset>
    </div>
  );
}
