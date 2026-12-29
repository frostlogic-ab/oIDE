import { useRef, useState, type ComponentType } from 'react';
import type { Settings, SetupAnswers } from '@oide/protocol';
import { Badge, Button } from '@oide/ui';
import { usePoolInfo, type PoolInfo } from '../../../lib/autopilotPool';
import { patchOf, suggestions, type Suggestion, type SuggestionId } from '../../../lib/setup/suggestions';
import { trackSetupSuggestionUsed } from '../../../lib/telemetry';
import { navigate } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { OrchestratorAnnounceSwitch } from '../../Settings/OrchestratorSection';
import { AgentCliSetting, KeepCurrentSetting, PoolSetting, ReviewerSetting, RunChecksSetting, TriageSetting, type SuggestedRowProps } from '../../Settings/autopilotRows';
import { AllowBypassSetting, AutoFixPrsSwitch, DefaultFocusSetting, DesktopNotificationsSwitch, MaxRunningSetting } from '../../Settings/setupRows';
import { Sec, savePatch } from '../../Settings/ui';
import { StepIntro } from '../StepIntro';

/** Each suggestion is the setting's own row, so it reads and saves as in Settings. */
const ROWS: Record<SuggestionId, ComponentType<SuggestedRowProps>> = {
  provider: AgentCliSetting,
  reviewer: ReviewerSetting,
  max_running: MaxRunningSetting,
  autopilot_pick: PoolSetting,
  keep_current: KeepCurrentSetting,
  focus: DefaultFocusSetting,
  bypass: AllowBypassSetting,
};

/** Step 4 of setup: the settings that fit the answers of How you work. Nothing changes until the person uses one. */
export default function Suggested() {
  const answers = useSetup((s) => s.state?.answers);
  const settings = useSettings((s) => s.settings);
  return (
    <>
      <StepIntro title="Suggested for you">
        {answers && <Basis answers={answers} />} Each switch saves at once, and all of them are in Settings.
      </StepIntro>
      {answers && settings && <Suggestions answers={answers} settings={settings} />}
      {settings && <AlreadyOn settings={settings} />}
    </>
  );
}

/** What the suggestions go by. Without an answer on how agents work they are the ones for Autopilot, and it says so. */
function Basis({ answers }: { answers: SetupAnswers }) {
  if (answers.work) return 'Based on how you said you work.';
  const some = Boolean(answers.subs?.length || answers.land || answers.care);
  return (
    <>
      {some ? 'You did not say how agents should work for you' : 'You skipped the questions'}, so these suit working with Autopilot.{' '}
      <button
        type="button"
        onClick={() => navigate('setup', { step: 'how' })}
        className="p-0 border-0 bg-transparent text-link underline underline-offset-2 hover:text-link-hover touch:relative touch:after:absolute touch:after:-inset-3"
      >
        {some ? 'Answer that' : 'Answer them'}
      </button>
      .
    </>
  );
}

function Suggestions({ answers, settings }: { answers: SetupAnswers; settings: Settings }) {
  const info = usePoolInfo();
  const heading = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const list = suggestions(answers, settings, info);
  const open = list.filter((s) => !s.on);

  const takeAll = async () => {
    setSaving(true);
    const saved = await savePatch(patchOf(open));
    setSaving(false);
    if (!saved) return;
    for (const s of open) trackSetupSuggestionUsed(s.id, true);
    // The button is gone now: keep the keyboard where it was.
    heading.current?.focus({ preventScroll: true });
  };

  if (!list.length)
    return <p className="m-0 mt-5 px-3.5 py-3 rounded-[10px] border border-line-2 bg-card text-[12.5px] leading-[1.45] text-ink-2">Your answers match oIDE’s defaults, so there is nothing to change.</p>;
  return (
    <section aria-labelledby="setup-suggestions">
      <div className="mt-5 min-h-8 flex items-center gap-3">
        <h2 id="setup-suggestions" ref={heading} tabIndex={-1} className="m-0 flex-1 min-w-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3 outline-none">
          {open.length ? `${open.length} to consider` : 'Suggestions'}
        </h2>
        {open.length ? (
          <Button variant="primary" size={32} loading={saving} onClick={() => void takeAll()}>
            {open.length > 1 ? `Use all ${open.length}` : 'Use it'}
          </Button>
        ) : (
          <Badge tone="ok" icon="check">
            All in use
          </Badge>
        )}
      </div>
      {list.map((s) => (
        <SuggestionRow key={s.id} suggestion={s} settings={settings} onSaved={() => reportTaken(s, answers, info)} />
      ))}
    </section>
  );
}

function SuggestionRow({ suggestion, settings, onSaved }: { suggestion: Suggestion; settings: Settings; onSaved: () => void }) {
  const Setting = ROWS[suggestion.id];
  return <Setting settings={settings} desc={suggestion.why} badge={suggestion.on ? undefined : <Badge tone="accent">Suggested: {suggestion.want}</Badge>} onSaved={onSaved} />;
}

/** A row saved something: it counts as taken when the suggestion was open before and is in use now. */
function reportTaken(before: Suggestion, answers: SetupAnswers, info: PoolInfo): void {
  const { settings } = useSettings.getState();
  if (before.on || !settings) return;
  if (suggestions(answers, settings, info).some((s) => s.id === before.id && s.on)) trackSetupSuggestionUsed(before.id, false);
}

/** What oIDE does by itself, with the switch to stop it. */
function AlreadyOn({ settings }: { settings: Settings }) {
  return (
    <section aria-labelledby="setup-already-on">
      <Sec id="setup-already-on">Already on</Sec>
      <RunChecksSetting settings={settings} desc="Failures go back to the agent before you see the work." />
      <AutoFixPrsSwitch settings={settings} />
      <TriageSetting settings={settings} desc="Unclear cards come back to you instead of wasting a run." />
      <OrchestratorAnnounceSwitch settings={settings} desc="The orchestrator tells you, aloud when voice is on." />
      <DesktopNotificationsSwitch settings={settings} />
    </section>
  );
}
