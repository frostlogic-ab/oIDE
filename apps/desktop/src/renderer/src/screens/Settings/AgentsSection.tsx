import { AGENT_START_LIMITS, type Settings } from '@oide/protocol';
import { Button, Toggle, cn } from '@oide/ui';
import { useProjects } from '../../stores/projects';
import { navigate, settingsAnchorId, useRouter } from '../../stores/router';
import {
  AgentCliSetting,
  AutoFixPrsSetting,
  BudgetHandStartedSetting,
  GateReserveSetting,
  HoldWhileMainFailsSetting,
  TriageSetting,
  KeepCurrentSetting,
  MaxRoundsSetting,
  NumberSetting,
  PoolSetting,
  RerunFailedChecksSetting,
  RerunOnlyFailedSetting,
  ReviewWhileCheckingSetting,
  ReviewWipSetting,
  ReviewerCliSetting,
  ReviewerOrderSetting,
  ReviewerSetting,
  RunChecksSetting,
  StartsPerDaySetting,
  TokensPerCardSetting,
  UsageCeilingSetting,
  WorkingTimeSetting,
  useCliFound,
} from './autopilotRows';
import { H1, Rd, Row, Sec, fullOnPhone, inp, outlineBtn, savePatch } from './ui';
import { SchedulesBlock } from './SchedulesBlock';

// Moved to autopilotRows.tsx (shared with the Autopilot screen); kept here for the callers that import them from Settings.
export { movedReviewerOrder, reviewerCliOptions } from './autopilotRows';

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

export function AgentsSection({ settings }: { settings: Settings }) {
  const a = settings.agents;
  const warnPct = Math.round(a.contextWarnAt * 100);
  const compactPct = Math.round(a.contextSuggestCompactAt * 100);
  // The gate runs in trusted projects only: with none open, the checks and reviewer switches apply nowhere yet.
  const noTrusted = useProjects((s) => s.loaded && !s.list.some((p) => p.trusted));
  const noProjects = useProjects((s) => s.loaded && s.list.length === 0);
  const found = useCliFound();

  return (
    <>
      <H1>Agents</H1>
      <Rd>How oIDE runs many sessions at once.</Rd>
      <Sec>Running</Sec>
      <AgentCliSetting settings={settings} />
      <NumberSetting
        id={settingsAnchorId('max-running')}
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
            className={cn(inp, 'w-[260px]', fullOnPhone)}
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
        title="Agents can start agents"
        desc={`When you ask, an agent (an artifact or board agent too) can start new agents in its own project: each in its own worktree, queued behind Max running, never in Bypass or a mode looser than its own, at most ${AGENT_START_LIMITS.live} at a time. Agents it starts cannot start more.`}
      >
        {({ titleId, descId }) => (
          <label className="flex gap-2 items-center touch:min-h-11 cursor-pointer">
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

      <Sec id={settingsAnchorId('agent-landing')}>Landing</Sec>
      <AutoFixPrsSetting settings={settings} />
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
      <RunChecksSetting settings={settings} {...(noTrusted ? { alsoDescribedBy: 'verify-applies-nowhere' } : {})} />
      <RerunFailedChecksSetting settings={settings} />
      <RerunOnlyFailedSetting settings={settings} />
      <ReviewerSetting settings={settings} {...(noTrusted ? { alsoDescribedBy: 'verify-applies-nowhere' } : {})} />
      <ReviewWhileCheckingSetting settings={settings} />
      <ReviewerCliSetting settings={settings} found={found} />
      <ReviewerOrderSetting settings={settings} found={found} />
      <MaxRoundsSetting settings={settings} />

      <Sec id={settingsAnchorId('autopilot')}>Autopilot</Sec>
      <Rd className="block mt-1.5">
        With Autopilot on for a board (its switch in the board's header, on this computer only), oIDE starts an agent for each card you
        approve into the board's queue column, one at a time, within Max running. These limits hold it back. Trusted projects only.
      </Rd>
      <PoolSetting settings={settings} />
      <UsageCeilingSetting id={settingsAnchorId('usage-ceiling')} settings={settings} />
      <StartsPerDaySetting id={settingsAnchorId('starts-per-day')} settings={settings} />
      <ReviewWipSetting id={settingsAnchorId('review-wip')} settings={settings} />
      <GateReserveSetting id={settingsAnchorId('gate-reserve')} settings={settings} />
      <HoldWhileMainFailsSetting settings={settings} />
      <TriageSetting settings={settings} />
      <FixMainSetting settings={settings} />
      <Rd className="block mt-3">
        <span className="text-ink-2 font-semibold">Per card.</span> What one agent started by Autopilot or a schedule may use, its
        reviewers included. Past either limit, oIDE lets the current turn finish, pauses the agent and hands it to you under Needs
        you. Continue gives it one more budget.
      </Rd>
      <TokensPerCardSetting settings={settings} />
      <WorkingTimeSetting settings={settings} />
      <BudgetHandStartedSetting settings={settings} />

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
      <Row title="Notify me when an agent" desc="Desktop notifications while oIDE is in the background. The bell in the status bar pauses them for a while.">
        {({ titleId }) => (
          <fieldset aria-labelledby={titleId} className="m-0 p-0 border-0 flex flex-col gap-1.5">
            {(
              [
                ['needsPermission', 'needs permission'],
                ['hasQuestion', 'has a question'],
                ['readyForReview', 'is ready for review or ends its turn'],
                ['error', 'hits an error'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex gap-2 items-center touch:min-h-11 cursor-pointer">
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
          <label className="flex gap-2 items-center touch:min-h-11 cursor-pointer">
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
