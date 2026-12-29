/**
 * The rows Settings › Agents shares with the Autopilot screen's inspector (wiki screen-autopilot.md › Changing the
 * line): one implementation, so the labels, ranges and validation messages are the same in both places. Each row
 * reads the live settings it is given and saves at once through `savePatch`; `onSaved` runs once a change is saved
 * (the Autopilot screen counts it, `autopilot_line_setting_changed`).
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { AGENT_PROVIDER_LABELS, reviewerOrder, type AgentProvider, type ReviewerCli, type Settings } from '@oide/protocol';
import { IconButton, Toggle, cn } from '@oide/ui';
import { AutopilotPoolPicker } from '../../components/AutopilotPoolPicker';
import { usePoolInfo } from '../../lib/autopilotPool';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { Pills, Row, describedBy, inp, inpInvalid, savePatch } from './ui';

export interface RowProps {
  settings: Settings;
  /** Runs once the change is saved. */
  onSaved?: () => void;
}

/** A row setup suggests too: it can give the person's own reason and wear a badge. Without them it is the usual row. */
export interface SuggestedRowProps extends RowProps {
  /** Replaces the usual description. */
  desc?: ReactNode;
  /** Beside the title. */
  badge?: ReactNode;
}

/** Save a patch; `onSaved` runs only when it was saved (a refused save shows its toast). */
export function save(patch: Record<string, unknown>, onSaved?: () => void): void {
  void savePatch(patch).then((s) => {
    if (s) onSaved?.();
  });
}

/** Which agent CLIs oIDE found: true until detection answers, so nothing is disabled before it knows. */
export function useCliFound(): Record<AgentProvider, boolean> {
  const agyFound = useAgy((s) => Boolean(s.info?.found));
  const agyDetected = useAgy((s) => s.detected);
  const codexFound = useCodex((s) => Boolean(s.info?.found));
  const codexDetected = useCodex((s) => s.detected);
  const claudeFound = useCli((s) => Boolean(s.info?.found));
  const claudeDetected = useCli((s) => s.detected);
  return { claude: !claudeDetected || claudeFound, antigravity: !agyDetected || agyFound, codex: !codexDetected || codexFound };
}

/**
 * A number field that saves on every valid change and shows why an invalid value is not saved.
 * `validate` returns an error message or undefined.
 */
export function NumberSetting({
  id,
  setting,
  title,
  desc,
  badge,
  value,
  validate,
  onSave,
  suffix,
  min,
  max,
}: {
  /** The row's anchor (`settingsAnchorId`). */
  id?: string;
  /** The row's `data-setting`: its settings path (drive mode pulses it). */
  setting?: string;
  title: string;
  desc: ReactNode;
  badge?: ReactNode;
  value: number;
  validate: (n: number) => string | undefined;
  onSave: (n: number) => void;
  suffix?: string;
  min?: number;
  max?: number;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDraft(String(value));
    setError(undefined);
  }, [value]);

  const change = (raw: string) => {
    setDraft(raw);
    const n = Number(raw);
    const msg = raw.trim() === '' || !Number.isInteger(n) ? 'Enter a whole number' : validate(n);
    setError(msg);
    if (!msg && n !== value) onSave(n);
  };

  return (
    <Row id={id} setting={setting} title={title} desc={desc} badge={badge} error={error}>
      {({ titleId, descId, errorId }) => (
        <span className="flex items-center gap-2">
          <input
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            aria-labelledby={titleId}
            aria-describedby={describedBy(descId, errorId)}
            aria-invalid={error ? true : undefined}
            className={cn(inp, 'w-20', error && inpInvalid)}
            value={draft}
            onChange={(e) => change(e.target.value)}
          />
          {suffix && <span className="text-[12.5px] text-ink-3">{suffix}</span>}
        </span>
      )}
    </Row>
  );
}

/** A switch row. */
export function ToggleSetting({ setting, title, desc, badge, checked, disabled, alsoDescribedBy, onChange }: { setting?: string; title: string; desc: ReactNode; badge?: ReactNode; checked: boolean; disabled?: boolean; alsoDescribedBy?: string; onChange: (on: boolean) => void }) {
  return (
    <Row setting={setting} title={title} desc={desc} badge={badge}>
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={describedBy(descId, alsoDescribedBy)} checked={checked} disabled={disabled} onChange={onChange} />}
    </Row>
  );
}

// ------------------------------------------------------------------------------------------- running

/** Settings › Agents › Agent CLI for new agents (`spawn.defaultProvider`): the CLI Spawn and Autopilot start on. */
export function AgentCliSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const agyFound = useAgy((s) => Boolean(s.info?.found));
  const codexFound = useCodex((s) => Boolean(s.info?.found));
  const providers: Array<{ value: AgentProvider; label: string }> = [
    { value: 'claude', label: AGENT_PROVIDER_LABELS.claude },
    { value: 'antigravity', label: agyFound ? AGENT_PROVIDER_LABELS.antigravity : `${AGENT_PROVIDER_LABELS.antigravity} (not found)` },
    { value: 'codex', label: codexFound ? AGENT_PROVIDER_LABELS.codex : `${AGENT_PROVIDER_LABELS.codex} (not found)` },
  ];
  return (
    <Row setting="spawn.defaultProvider" title="Agent CLI for new agents" desc={desc ?? 'Which CLI Spawn picks first. You can still choose another one for each agent. Claude Code is used when the chosen CLI is not found.'} badge={badge}>
      {() => <Pills label="Agent CLI for new agents" options={providers} value={settings.spawn.defaultProvider} onChange={(v) => save({ spawn: { defaultProvider: v } }, onSaved)} />}
    </Row>
  );
}

/** Settings › Agents › Fix pull requests on their own: conflicts with the base branch, failing CI. */
export function AutoFixPrsSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const fix = settings.agents.autoFixPrs;
  return (
    <Row setting="agents.autoFixPrs"
      title="Fix pull requests on their own"
      desc={desc ?? "When an agent's open pull request conflicts with its base branch or fails CI, oIDE sends the agent the problem and pushes its fix to the PR once it submits. At most 3 tries in a row per PR."}
      badge={badge}
    >
      {({ titleId }) => (
        <fieldset aria-labelledby={titleId} className="m-0 p-0 border-0 flex flex-col gap-1.5">
          {(
            [
              ['conflicts', 'Resolve merge conflicts'],
              ['ci', 'Fix failing CI'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex gap-2 items-center touch:min-h-11 cursor-pointer">
              <input type="checkbox" className="accent-accent" checked={fix[key]} onChange={(e) => save({ agents: { autoFixPrs: { [key]: e.target.checked } } }, onSaved)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}
    </Row>
  );
}

/**
 * Keep branches current (ADR 0038): main is merged into waiting branches after each background fetch
 * round when the merge is clean. Off by default and local.
 */
export function KeepCurrentSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  return (
    <ToggleSetting setting="agents.landing.keepCurrent"
      title="Keep waiting branches current with main"
      desc={desc ?? "After each background fetch, oIDE merges main (origin's, for a pull request) into the branch of every agent that waits for review, is Verified or has a pull request open, when the merge is clean. Then the checks run again, and a pull request branch is pushed only once it is Verified again. A conflict changes nothing: the agent shows Conflicts with main and Review offers Ask to resolve. Never a rebase or force-push, never while the agent works, never in an untrusted project. In a project where work lands with Merge into main, a clean merge is left to the merge queue, which merges main in and checks it once when the work lands: no checks run again here; conflicts still go to the agent at once."}
      badge={badge}
      checked={settings.agents.landing.keepCurrent}
      onChange={(v) => save({ agents: { landing: { keepCurrent: v } } }, onSaved)}
    />
  );
}

// ------------------------------------------------------------------------------------- verification

export function RunChecksSetting({ settings, onSaved, desc, badge, alsoDescribedBy }: SuggestedRowProps & { alsoDescribedBy?: string }) {
  return (
    <ToggleSetting setting="agents.verification.checks"
      title="Run the project's checks when an agent submits"
      desc={desc ?? "oIDE runs the commands in the project's .oide/checks.json in the agent's worktree and shows the results in Review. Trusted projects only, once you accept the list. You can always run them from Review."}
      badge={badge}
      checked={settings.agents.verification.checks}
      {...(alsoDescribedBy ? { alsoDescribedBy } : {})}
      onChange={(on) => save({ agents: { verification: { checks: on } } }, onSaved)}
    />
  );
}

export function RerunFailedChecksSetting({ settings, onSaved }: RowProps) {
  const v = settings.agents.verification;
  return (
    <ToggleSetting setting="agents.verification.rerunFailedChecks"
      title="Rerun a failed check once"
      desc="Before oIDE sends failed checks back to the agent, it runs those checks once more on the same work. One that passes then is marked Flaky, counts as passed, and nothing is sent. Checks you run from Review never rerun."
      checked={v.rerunFailedChecks}
      disabled={!v.checks}
      onChange={(on) => save({ agents: { verification: { rerunFailedChecks: on } } }, onSaved)}
    />
  );
}

export function RerunOnlyFailedSetting({ settings, onSaved }: RowProps) {
  const v = settings.agents.verification;
  return (
    <ToggleSetting setting="agents.verification.rerunOnlyFailed"
      title="After a fix, rerun only the checks that failed"
      desc="When an agent submits again after its checks failed, oIDE runs only the checks that failed; the whole list runs if it merged main. After a review or a conflict round, oIDE runs only what the change since the checks last passed affects: a docs-only change runs only the checks that read docs, and a check that declares related files runs on the changed files only. The others keep their pass. The whole list runs when the checks list, the setup or a lockfile changed (after a review or conflicts, a config file too). The full list always runs before work lands."
      checked={v.rerunOnlyFailed}
      disabled={!v.checks}
      onChange={(on) => save({ agents: { verification: { rerunOnlyFailed: on } } }, onSaved)}
    />
  );
}

export function ReviewerSetting({ settings, onSaved, desc, badge, alsoDescribedBy }: SuggestedRowProps & { alsoDescribedBy?: string }) {
  return (
    <ToggleSetting setting="agents.verification.reviewer"
      title="Ask an independent reviewer"
      desc={desc ?? "After the checks, a read-only reviewer agent reads the work and gives a verdict. It uses your plan. The Adversarial review technique does a similar job inside the builder's own session."}
      badge={badge}
      checked={settings.agents.verification.reviewer}
      {...(alsoDescribedBy ? { alsoDescribedBy } : {})}
      onChange={(on) => save({ agents: { verification: { reviewer: on } } }, onSaved)}
    />
  );
}

export function ReviewWhileCheckingSetting({ settings, onSaved }: RowProps) {
  const v = settings.agents.verification;
  return (
    <ToggleSetting setting="agents.verification.reviewWhileChecking"
      title="Review while the checks wait"
      desc="When a submission's checks wait in the queue or run together with others, the reviewer starts right away instead of after them. Work gets to Verified sooner, but some of your plan goes to reviewing work the checks then send back."
      checked={v.reviewWhileChecking}
      disabled={!v.checks || !v.reviewer}
      onChange={(on) => save({ agents: { verification: { reviewWhileChecking: on } } }, onSaved)}
    />
  );
}

/**
 * Settings › Agents › Reviewer (cross-vendor review): the five choices with one line each. A CLI that is not found
 * cannot be pinned (its option is disabled with the reason); `other` and `same` always work, falling back.
 */
export function reviewerCliOptions(found: { claudeFound: boolean; agyFound: boolean; codexFound?: boolean }): Array<{ value: ReviewerCli; label: string; desc: string; disabled: boolean; why?: string }> {
  const missing = (name: string) => `${name} is not found on this computer. Install it, or set its path in Settings › ${name}.`;
  const codexFound = found.codexFound ?? true;
  return [
    { value: 'other', label: 'Another CLI', desc: "The first CLI in the order below that is not the one that did the work, and is signed in and not out of quota: a second model with other blind spots.", disabled: false },
    { value: 'same', label: 'The same CLI', desc: 'The CLI that did the work reviews it, in a new, independent session.', disabled: false },
    { value: 'claude', label: AGENT_PROVIDER_LABELS.claude, desc: 'Claude Code reviews all work, on your default Claude Code account for Antigravity and Codex work.', disabled: !found.claudeFound, ...(found.claudeFound ? {} : { why: missing(AGENT_PROVIDER_LABELS.claude) }) },
    {
      value: 'antigravity',
      label: AGENT_PROVIDER_LABELS.antigravity,
      desc: 'Antigravity reviews all work, in Plan mode. agy edits without asking, so it reviews in a throwaway worktree that is deleted afterwards.',
      disabled: !found.agyFound,
      ...(found.agyFound ? {} : { why: missing(AGENT_PROVIDER_LABELS.antigravity) }),
    },
    {
      value: 'codex',
      label: AGENT_PROVIDER_LABELS.codex,
      desc: 'Codex reviews all work, in its read-only sandbox, with oIDE declining every file change. It reviews in a throwaway worktree that is deleted afterwards.',
      disabled: !codexFound,
      ...(codexFound ? {} : { why: missing(AGENT_PROVIDER_LABELS.codex) }),
    },
  ];
}

/** The preference order with `provider` moved one place up (`-1`) or down (`1`). */
export function movedReviewerOrder(order: readonly AgentProvider[] | undefined, provider: AgentProvider, by: -1 | 1): AgentProvider[] {
  const list = reviewerOrder(order);
  const i = list.indexOf(provider);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j]!, list[i]!];
  return list;
}

/** Settings › Agents › Reviewer: which CLI gives the independent review. */
export function ReviewerCliSetting({ settings, onSaved, found }: RowProps & { found: Record<AgentProvider, boolean> }) {
  const name = useId();
  const options = reviewerCliOptions({ claudeFound: found.claude, agyFound: found.antigravity, codexFound: found.codex });
  const v = settings.agents.verification;
  return (
    <Row setting="agents.verification.reviewerCli"
      title="Reviewer"
      desc="Which agent CLI gives the independent review (Review › Request a review, and the reviewer above). When the chosen CLI is not found, signed out or out of quota, the CLI that did the work reviews it, and the verdict says why. A reviewer reads your code with that CLI's vendor."
    >
      {({ titleId, descId }) => (
        <fieldset className="flex flex-col gap-2 m-0 p-0 border-0" aria-labelledby={titleId} aria-describedby={descId}>
          {options.map((o) => (
            <label key={o.value} className={cn('flex gap-2 items-start touch:min-h-11 touch:py-1.5 box-border', o.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
              <input
                type="radio"
                name={`reviewer-cli-${name}`}
                className="accent-accent mt-[3px]"
                value={o.value}
                checked={v.reviewerCli === o.value}
                disabled={o.disabled}
                aria-describedby={`${name}-reviewer-cli-${o.value}`}
                onChange={() => save({ agents: { verification: { reviewerCli: o.value } } }, onSaved)}
              />
              <span className="flex flex-col">
                <span className="text-[13px] text-ink">{o.label}</span>
                <span id={`${name}-reviewer-cli-${o.value}`} className="text-[12px] text-ink-3 leading-[1.45]">
                  {o.why ?? o.desc}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </Row>
  );
}

/** Settings › Agents › Reviewer order: the order "Another CLI" tries the CLIs in (the builder's own is skipped). */
export function ReviewerOrderSetting({ settings, onSaved, found }: RowProps & { found: Record<AgentProvider, boolean> }) {
  const v = settings.agents.verification;
  const order = reviewerOrder(v.reviewerOrder);
  const off = v.reviewerCli !== 'other';
  return (
    <Row setting="agents.verification.reviewerOrder"
      title="Order to try"
      desc="For Another CLI: oIDE skips the CLI that did the work and asks the first one here that is found, signed in and not out of quota. When none can, the CLI that did the work reviews it, and the verdict says why."
    >
      {({ titleId, descId }) => (
        <ol className={cn('flex flex-col gap-1 m-0 p-0 list-none min-w-[220px]', off && 'opacity-60')} aria-labelledby={titleId} aria-describedby={descId}>
          {order.map((p, i) => {
            const label = AGENT_PROVIDER_LABELS[p];
            return (
              <li key={p} className="flex items-center gap-2 rounded-[6px] border border-line bg-card px-2 py-1">
                <span className="text-[12px] text-ink-3 font-mono w-4 text-right">{i + 1}</span>
                <span className="text-[13px] text-ink flex-1">
                  {label}
                  {!found[p] && <span className="text-ink-3"> (not found)</span>}
                </span>
                <IconButton icon="arrow-up" aria-label={`Move ${label} up`} title="Move up" disabled={i === 0} onClick={() => save({ agents: { verification: { reviewerOrder: movedReviewerOrder(order, p, -1) } } }, onSaved)} />
                <IconButton
                  icon="arrow-down"
                  aria-label={`Move ${label} down`}
                  title="Move down"
                  disabled={i === order.length - 1}
                  onClick={() => save({ agents: { verification: { reviewerOrder: movedReviewerOrder(order, p, 1) } } }, onSaved)}
                />
              </li>
            );
          })}
        </ol>
      )}
    </Row>
  );
}

/** Settings › Agents › Send back at most: rounds in a row before the work is handed to the person. */
export function MaxRoundsSetting({ settings, onSaved }: RowProps) {
  const rounds = settings.agents.verification.maxRounds;
  return (
    <Row setting="agents.verification.maxRounds" title="Send back at most" desc="How many times in a row oIDE sends failures back to the agent. Then the work is handed to you.">
      {({ titleId, descId }) => (
        <span className="flex items-center gap-2">
          <select aria-labelledby={titleId} aria-describedby={descId} className={cn(inp, 'w-20')} value={rounds} onChange={(e) => save({ agents: { verification: { maxRounds: Number(e.target.value) } } }, onSaved)}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span className="text-[12.5px] text-ink-3">{rounds === 1 ? 'round' : 'rounds'}</span>
        </span>
      )}
    </Row>
  );
}

// ---------------------------------------------------------------------------------------- autopilot

/**
 * Settings › Agents › Autopilot › Accounts Autopilot uses: the account pool and how Autopilot picks from it,
 * the same picker as the readiness panel's Accounts station (wiki autopilot.md › Account pool).
 */
export function PoolSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const info = usePoolInfo();
  return (
    <Row setting="agents.autopilot.pool"
      title="Accounts Autopilot uses"
      desc={desc ?? "Which Claude Code accounts and other agent CLIs Autopilot starts agents on, and how it picks one for each start. Only CLIs oIDE found are listed. The board's Autopilot readiness shows the same choice."}
      badge={badge}
    >
      {({ titleId }) => <AutopilotPoolPicker settings={settings} info={info} labelledBy={titleId} onSaved={onSaved} />}
    </Row>
  );
}

export function UsageCeilingSetting({ id, settings, onSaved }: RowProps & { id?: string }) {
  return (
    <NumberSetting id={id} setting="agents.autopilot.usageCeiling"
      title="Hold starts at plan usage"
      desc="No Autopilot or scheduled start while the plan's tightest usage window is at or above this: your Claude Code plan, or Codex's when agents start on Codex. Antigravity reports no plan usage, so only the other limits apply to it."
      value={Math.round((settings.agents.autopilot?.usageCeiling ?? 0.8) * 100)}
      min={10}
      max={100}
      suffix="%"
      validate={(n) => (n < 10 || n > 100 ? 'Choose between 10 and 100' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { usageCeiling: n / 100 } } }, onSaved)}
    />
  );
}

export function StartsPerDaySetting({ id, settings, onSaved }: RowProps & { id?: string }) {
  return (
    <NumberSetting id={id} setting="agents.autopilot.startsPerDay"
      title="Starts per board per day"
      desc="At most this many Autopilot starts from one board each day."
      value={settings.agents.autopilot?.startsPerDay ?? 20}
      min={1}
      max={200}
      validate={(n) => (n < 1 || n > 200 ? 'Choose between 1 and 200' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { startsPerDay: n } } }, onSaved)}
    />
  );
}

export function ReviewWipSetting({ id, settings, onSaved }: RowProps & { id?: string }) {
  return (
    <NumberSetting id={id} setting="agents.autopilot.reviewWip"
      title="Hold starts when agents wait for you"
      desc="No Autopilot start while this many Autopilot agents wait for your review, an answer or a permission."
      value={settings.agents.autopilot?.reviewWip ?? 5}
      min={1}
      max={50}
      suffix="agents"
      validate={(n) => (n < 1 || n > 50 ? 'Choose between 1 and 50' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { reviewWip: n } } }, onSaved)}
    />
  );
}

export function GateReserveSetting({ id, settings, onSaved }: RowProps & { id?: string }) {
  return (
    <NumberSetting id={id} setting="agents.autopilot.gateReserve"
      title="Keep running slots free for work being verified"
      desc="While work waits for its checks with the reviewer on, Autopilot keeps this many running slots free, so the reviewer or the agent's fix starts at once instead of waiting behind a new card. Only with Max running 3 or more; 0 turns it off. A busy board runs one agent fewer: raise Max running by one to keep the same number."
      value={settings.agents.autopilot?.gateReserve ?? 1}
      min={0}
      max={4}
      suffix="slots"
      validate={(n) => (n < 0 || n > 4 ? 'Choose between 0 and 4' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { gateReserve: n } } }, onSaved)}
    />
  );
}

export function HoldWhileMainFailsSetting({ settings, onSaved }: RowProps) {
  return (
    <ToggleSetting setting="agents.autopilot.holdWhileMainFails"
      title="Hold starts while main fails a check"
      desc="When the verification gate finds that one of the project's checks fails on main too, Autopilot starts no new agent for that project until it passes there again. A new agent would start from a broken base."
      checked={settings.agents.autopilot?.holdWhileMainFails ?? true}
      onChange={(on) => save({ agents: { autopilot: { holdWhileMainFails: on } } }, onSaved)}
    />
  );
}

/** Triage before dispatch (ADR 0057, `agents.autopilot.triage`): the board's triage agent checks approved cards first. */
export function TriageSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  return (
    <ToggleSetting setting="agents.autopilot.triage"
      title="Triage approved cards before an agent starts them"
      desc={desc ?? "The board's triage agent checks each approved card in the board's chat (paths, criteria, blockers) and marks it ready or sends it back to you; its edits keep your approval, and the card shows what it changed."}
      badge={badge}
      checked={settings.agents.autopilot?.triage ?? true}
      onChange={(on) => save({ agents: { autopilot: { triage: on } } }, onSaved)}
    />
  );
}

export function TokensPerCardSetting({ settings, onSaved }: RowProps) {
  return (
    <NumberSetting setting="agents.autopilot.maxTokens"
      title="Tokens per card"
      desc="The builder's and its reviewers' input, output and cache-write tokens (cache reads are not counted), in thousands."
      value={Math.round((settings.agents.autopilot?.maxTokens ?? 2_000_000) / 1000)}
      min={100}
      max={1_000_000}
      suffix="thousand"
      validate={(n) => (n < 100 || n > 1_000_000 ? 'Choose between 100 and 1,000,000' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { maxTokens: n * 1000 } } }, onSaved)}
    />
  );
}

export function WorkingTimeSetting({ settings, onSaved }: RowProps) {
  return (
    <NumberSetting setting="agents.autopilot.maxHours"
      title="Working time per card"
      desc="Time the builder and its reviewers spend running turns. Waiting for you or for a slot does not count."
      value={Math.max(1, Math.round(settings.agents.autopilot?.maxHours ?? 3))}
      min={1}
      max={72}
      suffix="hours"
      validate={(n) => (n < 1 || n > 72 ? 'Choose between 1 and 72' : undefined)}
      onSave={(n) => save({ agents: { autopilot: { maxHours: n } } }, onSaved)}
    />
  );
}

export function BudgetHandStartedSetting({ settings, onSaved }: RowProps) {
  return (
    <ToggleSetting setting="agents.autopilot.budgetHandStarted"
      title="Budget agents you start by hand too"
      desc="Off: only agents started by Autopilot or a schedule have a budget per card. On: agents you start from Spawn get the same one."
      checked={settings.agents.autopilot?.budgetHandStarted ?? false}
      onChange={(on) => save({ agents: { autopilot: { budgetHandStarted: on } } }, onSaved)}
    />
  );
}
