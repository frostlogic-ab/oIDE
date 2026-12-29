/**
 * The rows first-run setup suggests that are not in autopilotRows.tsx (wiki screen-settings.md › The rows setup
 * suggests). Max running, Default focus and Allow Bypass are drawn by Settings too; the two switches over several
 * settings are for setup only. All of them save at once, like every settings row.
 */
import { SegmentedControl } from '@oide/ui';
import { NumberSetting, ToggleSetting, save, type SuggestedRowProps } from './autopilotRows';
import { Row, describedBy } from './ui';

/** Settings › Agents › Max agents running at once (`agents.maxRunning`), one limit for the whole computer. */
export function MaxRunningSetting({ id, settings, onSaved, desc, badge }: SuggestedRowProps & { id?: string }) {
  return (
    <NumberSetting
      id={id}
      title="Max agents running at once"
      desc={
        desc ??
        "For this whole computer: agents on every Claude Code account, Codex and Antigravity count toward one limit, however many accounts Autopilot or Spawn use. Extra agents wait in a queue on the wall. Agents you talk to in an artifact don't count."
      }
      badge={badge}
      value={settings.agents.maxRunning}
      min={1}
      max={32}
      validate={(n) => (n < 1 || n > 32 ? 'Choose between 1 and 32' : undefined)}
      onSave={(n) => save({ agents: { maxRunning: n } }, onSaved)}
    />
  );
}

/** Settings › Claude Code › Models › Default focus (`models.defaultPresetId`): the presets, or the last custom choice. */
export function DefaultFocusSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const options = [...settings.models.presets.map((p) => ({ value: p.id, label: p.name })), { value: 'custom', label: 'Custom (last used)' }];
  return (
    <Row title="Default focus" desc={desc ?? 'Preselected when you spawn an agent.'} badge={badge}>
      {() => (
        <SegmentedControl
          label="Default focus"
          variant="inset"
          size={28}
          options={options}
          value={settings.models.defaultPresetId}
          onChange={(v) => save({ models: { defaultPresetId: v } }, onSaved)}
        />
      )}
    </Row>
  );
}

/**
 * Settings › Claude Code › Allow Bypass permissions (`claude.allowBypass`). Turning it off also moves a Bypass default
 * mode back to Auto, so no new agent starts in a mode that is no longer allowed.
 */
export function AllowBypassSetting({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const { allowBypass, defaultMode } = settings.claude;
  return (
    <Row
      title="Allow Bypass permissions"
      desc={
        desc ?? (
          <>
            Shows Bypass in the mode list. Agents in this mode never ask before running commands, in their own worktree or, if you pick it, in the project folder itself.
            {allowBypass && (
              <span className="block mt-1 text-warn">Bypass agents can run any command without asking. Only use it for work you would let run unattended.</span>
            )}
          </>
        )
      }
      badge={badge}
    >
      {({ titleId, descId }) => (
        <label className="flex items-center gap-2 touch:min-h-11 cursor-pointer">
          <input
            type="checkbox"
            className="accent-accent"
            aria-describedby={describedBy(titleId, descId)}
            checked={allowBypass}
            onChange={(e) => {
              const on = e.target.checked;
              save({ claude: { allowBypass: on, ...(!on && defaultMode === 'bypassPermissions' ? { defaultMode: 'auto' } : {}) } }, onSaved);
            }}
          />
          Allowed
        </label>
      )}
    </Row>
  );
}

// --------------------------------------------------------------------------------------- setup only

/**
 * Setup's one switch over the four desktop notifications Settings › Agents lists as checkboxes: on when at least one
 * is on, and a flip sets all four. The app icon badge and Do not disturb (`snoozedUntil`) are not part of it.
 */
export function DesktopNotificationsSwitch({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const n = settings.agents.notifications;
  return (
    <ToggleSetting
      title="Notify me when an agent…"
      desc={desc ?? 'Needs permission, has a question, is ready or hits an error.'}
      badge={badge}
      checked={n.needsPermission || n.hasQuestion || n.readyForReview || n.error}
      onChange={(on) => save({ agents: { notifications: { needsPermission: on, hasQuestion: on, readyForReview: on, error: on } } }, onSaved)}
    />
  );
}

/** Setup's one switch over the two settings of `AutoFixPrsSetting`: on when either is on, and a flip sets both. */
export function AutoFixPrsSwitch({ settings, onSaved, desc, badge }: SuggestedRowProps) {
  const fix = settings.agents.autoFixPrs;
  return (
    <ToggleSetting
      setting="agents.autoFixPrs"
      title="Fix pull requests on their own"
      desc={desc ?? 'Merge conflicts and failing CI go back to the agent, at most 3 tries in a row.'}
      badge={badge}
      checked={fix.conflicts || fix.ci}
      onChange={(on) => save({ agents: { autoFixPrs: { conflicts: on, ci: on } } }, onSaved)}
    />
  );
}
