import { useRef } from 'react';
import { ipcErrorMessage } from '../../lib/bridge';
import { usePhone } from '../../lib/phone';
import { useSetupFacts } from '../../lib/setup/facts';
import { openSetup } from '../../lib/setup/open';
import { SETUP_STEPS, setupTab } from '../../lib/setup/steps';
import { usePrivacyQuestion } from '../../stores/privacyQuestion';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { toast } from '../../stores/ui';
import { OnceTip } from '../OnceTip';
import { DockTab, TAB_NARROW_HIDDEN } from './DockTab';

/** The first tip, whichever of the two it is, waits this long, so the window settles from when the privacy question is over. */
export const SETTINGS_TIP_DELAY_MS = 1500;

const useTipSeen = (id: 'settings.intro' | 'setup.resume') => useSettings((s) => s.settings?.ui.tipsSeen.includes(id) ?? false);

/**
 * Whether the first tip is "Make oIDE yours": for who has no Setup tab. The tab's own tip takes its place, and a person who
 * saw either never gets the other (they may hide the tab, or switch it on much later).
 */
export function useSettingsTipDue(): boolean {
  const tab = setupTab(useSetupFacts());
  const questionOver = usePrivacyQuestion((s) => s.over);
  return !useTipSeen('setup.resume') && tab === null && questionOver;
}

function hide(): void {
  void useSetup
    .getState()
    .update({ tabShown: false })
    .then(
      () => toast('Setup stays in Settings › Setup'),
      (err: unknown) => toast(`Could not hide setup: ${ipcErrorMessage(err)}`, 'error'),
    );
}

/**
 * Unfinished setup, waiting as a tab in the status bar (wiki setup.md › The tab in the status bar): how many steps are done.
 * A click goes on at the first one that is not; × hides the tab in every window. It goes by itself once all are done.
 */
export function SetupTab() {
  const done = setupTab(useSetupFacts());
  const phone = usePhone();
  const oldTipSeen = useTipSeen('settings.intro');
  const questionOver = usePrivacyQuestion((s) => s.over);
  const tabRef = useRef<HTMLDivElement>(null);
  if (typeof done !== 'number') return null;
  const count = `${done} of ${SETUP_STEPS.length}`;
  return (
    <>
      <DockTab
        ref={tabRef}
        whole
        group="Setup, not finished"
        testId="setup-tab"
        title="Setup"
        detail={
          <>
            {count}
            <span className={TAB_NARROW_HIDDEN}> done</span>
          </>
        }
        open={{ name: `Setup, ${count} done`, hint: 'Go on with setup', run: () => openSetup('status_bar') }}
        close={{ name: phone ? 'Hide setup' : 'Hide setup from the status bar', hint: 'Hide. It stays in Settings › Setup.', run: hide }}
      />
      <OnceTip id="setup.resume" anchorRef={tabRef} when={!oldTipSeen && questionOver} placement="top" delayMs={SETTINGS_TIP_DELAY_MS} title="Finish setup any time">
        It waits here and in Settings › Setup.
      </OnceTip>
    </>
  );
}
