/**
 * The Settings part of the Autopilot inspector (wiki screen-autopilot.md › Changing the line): the settings of
 * Settings › Agents and Techniques that shape the selected stage, edited in place. The rows are Settings' own
 * (`screens/Settings/autopilotRows.tsx`), drawn compact; each saves at once through the settings store, so the graph
 * redraws from the live settings and Settings shows the same values.
 */
import type { LineNode, LineSettingKey, LineSettingPart, Settings, Technique } from '@oide/protocol';
import { Button, Toggle } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackLineSetting } from '../../lib/telemetry';
import { useAutopilot } from '../../stores/autopilot';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';
import {
  AgentCliSetting,
  AutoFixPrsSetting,
  BudgetHandStartedSetting,
  GateReserveSetting,
  HoldWhileMainFailsSetting,
  TriageSetting,
  KeepCurrentSetting,
  MaxRoundsSetting,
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
} from '../Settings/autopilotRows';
import { CompactRows, Row } from '../Settings/ui';

/** The stages with a Settings part; the send-back edges have theirs too (`send_back`). */
export const LINE_SETTING_NODES: ReadonlySet<LineNode> = new Set<LineNode>(['dispatch', 'build', 'checks', 'review', 'landing']);

/** Pause / Resume every board (`autopilot.pause`): the same switch as the status bar's Autopilot item. */
function PauseSetting({ onSaved }: { onSaved: () => void }) {
  const paused = useAutopilot((s) => s.paused);
  const toggle = () =>
    void useAutopilot
      .getState()
      .setPaused(!paused)
      .then(onSaved, (err: unknown) => toast(`Could not ${paused ? 'resume' : 'pause'} Autopilot: ${ipcErrorMessage(err)}`, 'error'));
  return (
    <Row title="Pause every board" desc="While paused, Autopilot starts no agent on any board. Agents already running go on. Resume starts it again within the limits above.">
      {({ descId }) => (
        <Button size={28} variant="secondary" aria-label={paused ? 'Resume every board' : 'Pause every board'} aria-describedby={descId} onClick={toggle}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
      )}
    </Row>
  );
}

/**
 * One switch per global technique for On by default, saved the way Settings › Techniques saves it
 * (`settings.saveTechnique`). The saved list goes into the store at once; main's `settings.changed` follows.
 */
function TechniqueDefaults({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const techniques = settings.techniques.filter((t) => !t.extension);
  const set = async (t: Technique, on: boolean) => {
    try {
      const saved = await oide.invoke('settings.saveTechnique', { technique: { ...t, enabledByDefault: on } });
      const cur = useSettings.getState().settings;
      if (cur) useSettings.getState().apply({ ...cur, techniques: cur.techniques.map((x) => (x.id === saved.id ? { ...x, ...saved } : x)) });
      onSaved();
    } catch (err) {
      toast(`Could not save ${t.name}: ${ipcErrorMessage(err)}`, 'error');
    }
  };
  return (
    <Row title="Techniques on by default" desc="Instructions oIDE adds to a new agent's prompt: Autopilot's agents get the ones on by default. Settings › Techniques edits their text.">
      {({ titleId }) =>
        techniques.length ? (
          <ul aria-labelledby={titleId} className="m-0 p-0 list-none flex flex-col gap-1.5 w-full">
            {techniques.map((t) => (
              <li key={t.id} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <Toggle aria-label={`${t.name} on by default`} checked={t.enabledByDefault} onChange={(on) => void set(t, on)} />
                <span className="truncate phone:whitespace-normal">{t.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-[12.5px] text-ink-3">No techniques yet</span>
        )
      }
    </Row>
  );
}

/** The rows for a stage (or `send_back`, the send-back edges). Nothing for a stage without settings here. */
export function LineSettings({ part }: { part: LineSettingPart }) {
  const settings = useSettings((s) => s.settings);
  const found = useCliFound();
  if (!settings) return null;
  const on = (setting: LineSettingKey) => () => trackLineSetting(part, setting);
  const p = { settings };

  let rows;
  switch (part) {
    case 'dispatch':
      rows = (
        <>
          <UsageCeilingSetting {...p} onSaved={on('usage_ceiling')} />
          <StartsPerDaySetting {...p} onSaved={on('starts_per_day')} />
          <ReviewWipSetting {...p} onSaved={on('review_wip')} />
          <GateReserveSetting {...p} onSaved={on('gate_reserve')} />
          <HoldWhileMainFailsSetting {...p} onSaved={on('hold_while_main_fails')} />
          <TriageSetting {...p} onSaved={on('triage')} />
          <PoolSetting settings={settings} />
          <PauseSetting onSaved={on('pause')} />
        </>
      );
      break;
    case 'build':
      rows = (
        <>
          <AgentCliSetting {...p} onSaved={on('default_provider')} />
          <TechniqueDefaults settings={settings} onSaved={on('technique_default')} />
          <TokensPerCardSetting {...p} onSaved={on('max_tokens')} />
          <WorkingTimeSetting {...p} onSaved={on('max_hours')} />
          <BudgetHandStartedSetting {...p} onSaved={on('budget_hand_started')} />
        </>
      );
      break;
    case 'checks':
      rows = (
        <>
          <RunChecksSetting {...p} onSaved={on('checks')} />
          <RerunFailedChecksSetting {...p} onSaved={on('rerun_failed_checks')} />
          <RerunOnlyFailedSetting {...p} onSaved={on('rerun_only_failed')} />
        </>
      );
      break;
    case 'review':
      rows = (
        <>
          <ReviewerSetting {...p} onSaved={on('reviewer')} />
          <ReviewWhileCheckingSetting {...p} onSaved={on('review_while_checking')} />
          <ReviewerCliSetting {...p} found={found} onSaved={on('reviewer_cli')} />
          <ReviewerOrderSetting {...p} found={found} onSaved={on('reviewer_order')} />
        </>
      );
      break;
    case 'send_back':
      rows = <MaxRoundsSetting {...p} onSaved={on('max_rounds')} />;
      break;
    case 'landing':
      rows = (
        <>
          <KeepCurrentSetting {...p} onSaved={on('keep_current')} />
          <AutoFixPrsSetting {...p} onSaved={on('auto_fix_prs')} />
        </>
      );
      break;
  }
  return (
    <CompactRows.Provider value={true}>
      <div data-testid="line-settings" className="flex flex-col text-[13px] text-ink -mt-1">
        {rows}
      </div>
    </CompactRows.Provider>
  );
}
