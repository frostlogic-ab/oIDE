import { useEffect, useState } from 'react';
import { AGENT_PROVIDER_LABELS, AGENT_START_LIMITS, reviewerOrder, type AgentProvider, type ReviewerCli, type Settings } from '@oide/protocol';
import { Button, IconButton, Toggle, cn } from '@oide/ui';
import { AutopilotPoolPicker } from '../../components/AutopilotPoolPicker';
import { usePoolInfo } from '../../lib/autopilotPool';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useCli } from '../../stores/cli';
import { useProjects } from '../../stores/projects';
import { navigate, settingsAnchorId, useRouter } from '../../stores/router';
import { H1, Pills, Rd, Row, Sec, describedBy, inp, inpInvalid, outlineBtn, savePatch } from './ui';
import { SchedulesBlock } from './SchedulesBlock';

/**
 * Settings › Agents › Autopilot › Fix main on its own, per trusted project (on unless turned off): when main
 * fails a declared check, oIDE adds a fixer card at the top of the Autopilot board's queue and starts it
 * despite the hold (ADR 0039 amendment 2026-12-07).
 */
function FixMainSetting({ settings }: { settings: Settings }) {
  const projects = useProjects((s) => s.list).filter((p) => p.trusted);
  const fix = settings.agents.autopilot?.fixMain ?? {};
  return (
    <Row
      title="Fix main on its own"
      desc="When main fails one of the project's checks, oIDE adds a card at the top of the Autopilot board's queue and starts an agent on it, despite the hold. Your setting approves that card; its fix lands the way the project's work lands, then Autopilot goes on. Only for projects whose board has Autopilot on."
    >
      {({ titleId, descId }) =>
        projects.length ? (
          <ul aria-labelledby={titleId} className="m-0 p-0 list-none flex flex-col gap-1.5">
            {projects.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <Toggle aria-label={`Fix main on its own in ${p.name}`} aria-describedby={descId} checked={fix[p.id] !== false} onChange={(on) => void savePatch({ agents: { autopilot: { fixMain: { [p.id]: on } } } })} />
                <span className="truncate max-w-[220px]">{p.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-[12.5px] text-ink-3">No trusted project open</span>
        )
      }
    </Row>
  );
}

/**
 * A number field that saves on every valid change and shows why an invalid value is not saved.
 * `validate` returns an error message or undefined.
 */
/**
 * Settings › Agents › Autopilot › Accounts Autopilot uses: the account pool and how Autopilot picks from it,
 * the same picker as the readiness panel's Accounts station (wiki autopilot.md › Account pool).
 */
function PoolSetting({ settings }: { settings: Settings }) {
  const info = usePoolInfo();
  return (
    <Row
      title="Accounts Autopilot uses"
      desc="Which Claude Code accounts and other agent CLIs Autopilot starts agents on, and how it picks one for each start. Only CLIs oIDE found are listed. The board's Autopilot readiness shows the same choice."
    >
      {({ titleId }) => <AutopilotPoolPicker settings={settings} info={info} labelledBy={titleId} />}
    </Row>
  );
}

function NumberSetting({
  title,
  desc,
  value,
  validate,
  onSave,
  suffix,
  min,
  max,
}: {
  title: string;
  desc: string;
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
    <Row title={title} desc={desc} error={error}>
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

/** Settings › Agents › Reviewer order: the order "Another CLI" tries the CLIs in (the builder's own is skipped). */
function ReviewerOrderSetting({ settings, found }: { settings: Settings; found: Record<AgentProvider, boolean> }) {
  const v = settings.agents.verification;
  const order = reviewerOrder(v.reviewerOrder);
  const off = v.reviewerCli !== 'other';
  return (
    <Row
      title="Order to try"
      desc="For Another CLI: oIDE skips the CLI that did the work and asks the first one here that is found, signed in and not out of quota. When none can, the CLI that did the work reviews it, and the verdict says why."
    >
      {({ titleId, descId }) => (
        <ol className={cn('flex flex-col gap-1 m-0 p-0 list-none min-w-[220px]', off && 'opacity-60')} aria-labelledby={titleId} aria-describedby={descId}>
          {order.map((p, i) => {
            const name = AGENT_PROVIDER_LABELS[p];
            return (
              <li key={p} className="flex items-center gap-2 rounded-[6px] border border-line bg-card px-2 py-1">
                <span className="text-[12px] text-ink-3 font-mono w-4 text-right">{i + 1}</span>
                <span className="text-[13px] text-ink flex-1">
                  {name}
                  {!found[p] && <span className="text-ink-3"> (not found)</span>}
                </span>
                <IconButton icon="arrow-up" aria-label={`Move ${name} up`} title="Move up" disabled={i === 0} onClick={() => void savePatch({ agents: { verification: { reviewerOrder: movedReviewerOrder(order, p, -1) } } })} />
                <IconButton icon="arrow-down" aria-label={`Move ${name} down`} title="Move down" disabled={i === order.length - 1} onClick={() => void savePatch({ agents: { verification: { reviewerOrder: movedReviewerOrder(order, p, 1) } } })} />
              </li>
            );
          })}
        </ol>
      )}
    </Row>
  );
}

/**
 * Keep branches current (ADR 0038): main is merged into waiting branches after each background fetch
 * round when the merge is clean. Off by default and local.
 */
function KeepCurrentSetting({ settings }: { settings: Settings }) {
  const on = settings.agents.landing.keepCurrent;
  return (
    <Row
      title="Keep waiting branches current with main"
      desc="After each background fetch, oIDE merges main (origin's, for a pull request) into the branch of every agent that waits for review, is Verified or has a pull request open, when the merge is clean. Then the checks run again, and a pull request branch is pushed only once it is Verified again. A conflict changes nothing: the agent shows Conflicts with main and Review offers Ask to resolve. Never a rebase or force-push, never while the agent works, never in an untrusted project. In a project where work lands with Merge into main, a clean merge is left to the merge queue, which merges main in and checks it once when the work lands: no checks run again here; conflicts still go to the agent at once."
    >
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={on} onChange={(v) => void savePatch({ agents: { landing: { keepCurrent: v } } })} />}
    </Row>
  );
}

export function AgentsSection({ settings }: { settings: Settings }) {
  const a = settings.agents;
  const warnPct = Math.round(a.contextWarnAt * 100);
  const compactPct = Math.round(a.contextSuggestCompactAt * 100);
  const agyFound = useAgy((s) => Boolean(s.info?.found));
  const agyDetected = useAgy((s) => s.detected);
  const codexFound = useCodex((s) => Boolean(s.info?.found));
  const codexDetected = useCodex((s) => s.detected);
  const claudeInfo = useCli((s) => s.info);
  const claudeDetected = useCli((s) => s.detected);
  // The gate runs in trusted projects only: with none open, the checks and reviewer switches apply nowhere yet.
  const noTrusted = useProjects((s) => s.loaded && !s.list.some((p) => p.trusted));
  const noProjects = useProjects((s) => s.loaded && s.list.length === 0);
  const found = { claude: !claudeDetected || Boolean(claudeInfo?.found), antigravity: !agyDetected || agyFound, codex: !codexDetected || codexFound };
  const reviewerOptions = reviewerCliOptions({ claudeFound: found.claude, agyFound: found.antigravity, codexFound: found.codex });
  const providers: Array<{ value: AgentProvider; label: string }> = [
    { value: 'claude', label: AGENT_PROVIDER_LABELS.claude },
    { value: 'antigravity', label: agyFound ? AGENT_PROVIDER_LABELS.antigravity : `${AGENT_PROVIDER_LABELS.antigravity} (not found)` },
    { value: 'codex', label: codexFound ? AGENT_PROVIDER_LABELS.codex : `${AGENT_PROVIDER_LABELS.codex} (not found)` },
  ];

  return (
    <>
      <H1>Agents</H1>
      <Rd>How oIDE runs many sessions at once.</Rd>
      <Sec>Running</Sec>
      <Row title="Agent CLI for new agents" desc="Which CLI Spawn picks first. You can still choose another one for each agent. Claude Code is used when the chosen CLI is not found.">
        {() => (
          <Pills label="Agent CLI for new agents" options={providers} value={settings.spawn.defaultProvider} onChange={(v) => void savePatch({ spawn: { defaultProvider: v } })} />
        )}
      </Row>
      <NumberSetting
        title="Max agents running at once"
        desc="For this whole computer: agents on every Claude Code account, Codex and Antigravity count toward one limit, however many accounts Autopilot or Spawn use. Extra agents wait in a queue on the wall. Agents you talk to in an artifact don't count."
        value={a.maxRunning}
        min={1}
        max={32}
        validate={(n) => (n < 1 || n > 32 ? 'Choose between 1 and 32' : undefined)}
        onSave={(n) => void savePatch({ agents: { maxRunning: n } })}
      />
      <Row title="Worktree location" desc="Where each agent's git worktree is created.">
        {({ titleId, descId }) => (
          <select
            aria-labelledby={titleId}
            aria-describedby={descId}
            className={cn(inp, 'w-[260px]')}
            value={a.worktreeLocation}
            onChange={(e) => void savePatch({ agents: { worktreeLocation: e.target.value } })}
          >
            <option value="app-data">App data folder (outside the repo)</option>
            <option value="sibling">Next to the repo (&lt;repo&gt;.worktrees)</option>
          </select>
        )}
      </Row>
      <Row title="Clean up worktrees" desc="After an agent is archived: merged, done or archived by hand. A worktree with uncommitted changes is kept; unmerged commits stay on their branch.">
        {({ titleId, descId }) => (
          <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={a.cleanup} onChange={(e) => void savePatch({ agents: { cleanup: e.target.value } })}>
            <option value="after-7-days">After 7 days</option>
            <option value="right-away">Right away</option>
            <option value="never">Never</option>
          </select>
        )}
      </Row>
      <NumberSetting
        title="Fetch from remotes every"
        desc="How often oIDE runs git fetch for each open project. 0 turns it off."
        value={a.fetchIntervalMinutes}
        min={0}
        suffix="minutes"
        validate={(n) => (n < 0 || n > 1440 ? 'Choose between 0 and 1440' : undefined)}
        onSave={(n) => void savePatch({ agents: { fetchIntervalMinutes: n } })}
      />
      <Row
        title="Fix pull requests on their own"
        desc="When an agent's open pull request conflicts with its base branch or fails CI, oIDE sends the agent the problem and pushes its fix to the PR once it submits. At most 3 tries in a row per PR."
      >
        {({ titleId }) => (
          <fieldset aria-labelledby={titleId} className="m-0 p-0 border-0 flex flex-col gap-1.5">
            {(
              [
                ['conflicts', 'Resolve merge conflicts'],
                ['ci', 'Fix failing CI'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex gap-2 items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="accent-accent"
                  checked={a.autoFixPrs[key]}
                  onChange={(e) => void savePatch({ agents: { autoFixPrs: { [key]: e.target.checked } } })}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}
      </Row>
      <Row
        title="How work lands"
        desc="Whether Verified work becomes a pull request, is merged into main, or waits for your click is chosen per project, in Settings › Projects."
      >
        {() => (
          <button type="button" className={outlineBtn} onClick={() => navigate('settings', { section: 'projects' })}>
            Open Projects
          </button>
        )}
      </Row>
      <KeepCurrentSetting settings={settings} />
      <Row
        title="Agents can start agents"
        desc={`When you ask, an agent (an artifact or board agent too) can start new agents in its own project: each in its own worktree, queued behind Max running, never in Bypass or a mode looser than its own, at most ${AGENT_START_LIMITS.live} at a time. Agents it starts cannot start more.`}
      >
        {({ titleId, descId }) => (
          <label className="flex gap-2 items-center cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-labelledby={titleId}
              aria-describedby={descId}
              checked={a.agentsCanStartAgents}
              onChange={(e) => void savePatch({ agents: { agentsCanStartAgents: e.target.checked } })}
            />
            Allow
          </label>
        )}
      </Row>
      <Row
        title="Tell agents when they change the same files"
        desc="When two agents of one project start changing the same file, oIDE tells the one that is working, once, with a short note in its turn: who else changes it and which files. It never wakes an agent that is waiting, and sends at most 3 notes to an agent. Trusted projects only."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.collaboration.overlapNotices}
            onChange={(v) => void savePatch({ agents: { collaboration: { overlapNotices: v } } })}
          />
        )}
      </Row>

      <Sec id={settingsAnchorId('verify')}>Verify work before review</Sec>
      <Rd className="block mt-1.5">
        When a branch agent submits for review, oIDE checks the work first and sends failures back to the agent, before it tells you the work
        is ready. Trusted projects only.
      </Rd>
      {noTrusted && (
        <div className="flex items-center gap-3 flex-wrap mt-2.5 px-3 py-2 rounded-lg bg-card border border-line-2 text-[12.5px] text-ink-3 leading-[1.45]">
          <span id="verify-applies-nowhere" className="flex-1 min-w-[240px]">
            {noProjects ? 'No project is open, so these steps check nothing yet: open a project and trust it.' : 'No open project is trusted, so these steps check nothing yet: trust a project to use them.'}
          </span>
          {!noProjects && (
            <Button size={28} variant="secondary" onClick={() => useRouter.getState().replace('settings', { section: 'projects' })}>
              Trust a project…
            </Button>
          )}
        </div>
      )}
      <Row
        title="Run the project's checks when an agent submits"
        desc="oIDE runs the commands in the project's .oide/checks.json in the agent's worktree and shows the results in Review. Trusted projects only, once you accept the list. You can always run them from Review."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={noTrusted ? `${descId} verify-applies-nowhere` : descId}
            checked={a.verification.checks}
            onChange={(on) => void savePatch({ agents: { verification: { checks: on } } })}
          />
        )}
      </Row>
      <Row
        title="Rerun a failed check once"
        desc="Before oIDE sends failed checks back to the agent, it runs those checks once more on the same work. One that passes then is marked Flaky, counts as passed, and nothing is sent. Checks you run from Review never rerun."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.verification.rerunFailedChecks}
            disabled={!a.verification.checks}
            onChange={(on) => void savePatch({ agents: { verification: { rerunFailedChecks: on } } })}
          />
        )}
      </Row>
      <Row
        title="After a fix, rerun only the checks that failed"
        desc="When an agent submits again after its checks failed, oIDE runs only the checks that failed; the whole list runs if it merged main. After a review or a conflict round, oIDE runs only what the change since the checks last passed affects: a docs-only change runs only the checks that read docs, and a check that declares related files runs on the changed files only. The others keep their pass. The whole list runs when the checks list, the setup or a lockfile changed (after a review or conflicts, a config file too). The full list always runs before work lands."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.verification.rerunOnlyFailed}
            disabled={!a.verification.checks}
            onChange={(on) => void savePatch({ agents: { verification: { rerunOnlyFailed: on } } })}
          />
        )}
      </Row>
      <Row
        title="Ask an independent reviewer"
        desc="After the checks, a read-only reviewer agent reads the work and gives a verdict. It uses your plan. The Adversarial review technique does a similar job inside the builder's own session."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={noTrusted ? `${descId} verify-applies-nowhere` : descId}
            checked={a.verification.reviewer}
            onChange={(on) => void savePatch({ agents: { verification: { reviewer: on } } })}
          />
        )}
      </Row>
      <Row
        title="Review while the checks wait"
        desc="When a submission's checks wait in the queue or run together with others, the reviewer starts right away instead of after them. Work gets to Verified sooner, but some of your plan goes to reviewing work the checks then send back."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.verification.reviewWhileChecking}
            disabled={!a.verification.checks || !a.verification.reviewer}
            onChange={(on) => void savePatch({ agents: { verification: { reviewWhileChecking: on } } })}
          />
        )}
      </Row>
      <Row
        title="Reviewer"
        desc="Which agent CLI gives the independent review (Review › Request a review, and the reviewer above). When the chosen CLI is not found, signed out or out of quota, the CLI that did the work reviews it, and the verdict says why. A reviewer reads your code with that CLI's vendor."
      >
        {({ titleId, descId }) => (
          <fieldset className="flex flex-col gap-2 m-0 p-0 border-0" aria-labelledby={titleId} aria-describedby={descId}>
            {reviewerOptions.map((o) => (
              <label key={o.value} className={cn('flex gap-2 items-start', o.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
                <input
                  type="radio"
                  name="reviewer-cli"
                  className="accent-accent mt-[3px]"
                  value={o.value}
                  checked={a.verification.reviewerCli === o.value}
                  disabled={o.disabled}
                  aria-describedby={`reviewer-cli-${o.value}`}
                  onChange={() => void savePatch({ agents: { verification: { reviewerCli: o.value } } })}
                />
                <span className="flex flex-col">
                  <span className="text-[13px] text-ink">{o.label}</span>
                  <span id={`reviewer-cli-${o.value}`} className="text-[12px] text-ink-3 leading-[1.45]">
                    {o.why ?? o.desc}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
      </Row>
      <ReviewerOrderSetting settings={settings} found={found} />
      <Row title="Send back at most" desc="How many times in a row oIDE sends failures back to the agent. Then the work is handed to you.">
        {({ titleId, descId }) => (
          <span className="flex items-center gap-2">
            <select
              aria-labelledby={titleId}
              aria-describedby={descId}
              className={cn(inp, 'w-20')}
              value={a.verification.maxRounds}
              onChange={(e) => void savePatch({ agents: { verification: { maxRounds: Number(e.target.value) } } })}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="text-[12.5px] text-ink-3">{a.verification.maxRounds === 1 ? 'round' : 'rounds'}</span>
          </span>
        )}
      </Row>

      <Sec id={settingsAnchorId('autopilot')}>Autopilot</Sec>
      <Rd className="block mt-1.5">
        With Autopilot on for a board (its switch in the board's header, on this computer only), oIDE starts an agent for each card you
        approve into the board's queue column, one at a time, within Max running. These limits hold it back. Trusted projects only.
      </Rd>
      <PoolSetting settings={settings} />
      <NumberSetting
        title="Hold starts at plan usage"
        desc="No Autopilot or scheduled start while the plan's tightest usage window is at or above this: your Claude Code plan, or Codex's when agents start on Codex. Antigravity reports no plan usage, so only the other limits apply to it."
        value={Math.round((a.autopilot?.usageCeiling ?? 0.8) * 100)}
        min={10}
        max={100}
        suffix="%"
        validate={(n) => (n < 10 || n > 100 ? 'Choose between 10 and 100' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { usageCeiling: n / 100 } } })}
      />
      <NumberSetting
        title="Starts per board per day"
        desc="At most this many Autopilot starts from one board each day."
        value={a.autopilot?.startsPerDay ?? 20}
        min={1}
        max={200}
        validate={(n) => (n < 1 || n > 200 ? 'Choose between 1 and 200' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { startsPerDay: n } } })}
      />
      <NumberSetting
        title="Hold starts when agents wait for you"
        desc="No Autopilot start while this many Autopilot agents wait for your review, an answer or a permission."
        value={a.autopilot?.reviewWip ?? 5}
        min={1}
        max={50}
        suffix="agents"
        validate={(n) => (n < 1 || n > 50 ? 'Choose between 1 and 50' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { reviewWip: n } } })}
      />
      <NumberSetting
        title="Keep running slots free for work being verified"
        desc="While work waits for its checks with the reviewer on, Autopilot keeps this many running slots free, so the reviewer or the agent's fix starts at once instead of waiting behind a new card. Only with Max running 3 or more; 0 turns it off. A busy board runs one agent fewer: raise Max running by one to keep the same number."
        value={a.autopilot?.gateReserve ?? 1}
        min={0}
        max={4}
        suffix="slots"
        validate={(n) => (n < 0 || n > 4 ? 'Choose between 0 and 4' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { gateReserve: n } } })}
      />
      <Row
        title="Hold starts while main fails a check"
        desc="When the verification gate finds that one of the project's checks fails on main too, Autopilot starts no new agent for that project until it passes there again. A new agent would start from a broken base."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.autopilot?.holdWhileMainFails ?? true}
            onChange={(on) => void savePatch({ agents: { autopilot: { holdWhileMainFails: on } } })}
          />
        )}
      </Row>
      <FixMainSetting settings={settings} />
      <Rd className="block mt-3">
        <span className="text-ink-2 font-semibold">Per card.</span> What one agent started by Autopilot or a schedule may use, its
        reviewers included. Past either limit, oIDE lets the current turn finish, pauses the agent and hands it to you under Needs
        you. Continue gives it one more budget.
      </Rd>
      <NumberSetting
        title="Tokens per card"
        desc="The builder's and its reviewers' input, output and cache-write tokens (cache reads are not counted), in thousands."
        value={Math.round((a.autopilot?.maxTokens ?? 2_000_000) / 1000)}
        min={100}
        max={1_000_000}
        suffix="thousand"
        validate={(n) => (n < 100 || n > 1_000_000 ? 'Choose between 100 and 1,000,000' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { maxTokens: n * 1000 } } })}
      />
      <NumberSetting
        title="Working time per card"
        desc="Time the builder and its reviewers spend running turns. Waiting for you or for a slot does not count."
        value={Math.max(1, Math.round(a.autopilot?.maxHours ?? 3))}
        min={1}
        max={72}
        suffix="hours"
        validate={(n) => (n < 1 || n > 72 ? 'Choose between 1 and 72' : undefined)}
        onSave={(n) => void savePatch({ agents: { autopilot: { maxHours: n } } })}
      />
      <Row
        title="Budget agents you start by hand too"
        desc="Off: only agents started by Autopilot or a schedule have a budget per card. On: agents you start from Spawn get the same one."
      >
        {({ titleId, descId }) => (
          <Toggle
            aria-labelledby={titleId}
            aria-describedby={descId}
            checked={a.autopilot?.budgetHandStarted ?? false}
            onChange={(on) => void savePatch({ agents: { autopilot: { budgetHandStarted: on } } })}
          />
        )}
      </Row>

      <SchedulesBlock />

      <Sec>Context</Sec>
      <NumberSetting
        title="Context ring turns amber at"
        desc="The ring on each tile changes colour as context fills."
        value={warnPct}
        min={1}
        max={99}
        suffix="%"
        validate={(n) => (n < 1 || n > 99 ? 'Choose between 1 and 99' : n >= compactPct ? `Must be below the /compact level (${compactPct}%)` : undefined)}
        onSave={(n) => void savePatch({ agents: { contextWarnAt: n / 100 } })}
      />
      <NumberSetting
        title="Suggest /compact at"
        desc="The tile shows a compact hint. oIDE never compacts without you confirming."
        value={compactPct}
        min={2}
        max={100}
        suffix="%"
        validate={(n) => (n < 2 || n > 100 ? 'Choose between 2 and 100' : n <= warnPct ? `Must be above the amber level (${warnPct}%)` : undefined)}
        onSave={(n) => void savePatch({ agents: { contextSuggestCompactAt: n / 100 } })}
      />

      <Sec>Notifications</Sec>
      <Row title="Notify me when an agent" desc="Desktop notifications while oIDE is in the background.">
        {({ titleId }) => (
          <fieldset aria-labelledby={titleId} className="m-0 p-0 border-0 flex flex-col gap-1.5">
            {(
              [
                ['needsPermission', 'needs permission'],
                ['hasQuestion', 'has a question'],
                ['readyForReview', 'is ready for review'],
                ['error', 'hits an error'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex gap-2 items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="accent-accent"
                  checked={a.notifications[key]}
                  onChange={(e) => void savePatch({ agents: { notifications: { [key]: e.target.checked } } })}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}
      </Row>
      <Row title="App icon badge" desc="Show how many agents need you on the dock icon (macOS) or launcher (Linux); on Windows, flash the taskbar button when one starts to.">
        {({ titleId }) => (
          <label className="flex gap-2 items-center cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-labelledby={titleId}
              checked={a.notifications.badge}
              onChange={(e) => void savePatch({ agents: { notifications: { badge: e.target.checked } } })}
            />
            Count agents that need you
          </label>
        )}
      </Row>
    </>
  );
}
