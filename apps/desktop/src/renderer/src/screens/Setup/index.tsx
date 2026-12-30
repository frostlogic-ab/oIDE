import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { Button } from '@oide/ui';
import { ScreenErrorBoundary } from '../../components/ErrorBoundary';
import { PhoneSheet } from '../../components/frame/PhoneSheet';
import { usePhone } from '../../lib/phone';
import { onResize } from '../../lib/roomAbove';
import { useSetupFacts } from '../../lib/setup/facts';
import { SETUP_PAGES, SETUP_STEPS, firstOpenPage, goesOn, stepsDone, type SetupFacts, type SetupPage } from '../../lib/setup/steps';
import { useKeyboardOpen } from '../../lib/viewport';
import { navigate, useRouter } from '../../stores/router';
import { StepList } from './StepList';
import { useSetupVisit } from './useSetupVisit';
import Agents from './steps/Agents';
import FirstProject from './steps/FirstProject';
import HowYouWork from './steps/HowYouWork';
import Ready, { ReadyActions } from './steps/Ready';
import Suggested from './steps/Suggested';
import VaultStep from './steps/VaultStep';
import Voice from './steps/Voice';

const PAGES: Record<SetupPage, ComponentType> = {
  how: HowYouWork,
  agents: Agents,
  voice: Voice,
  suggested: Suggested,
  vault: VaultStep,
  project: FirstProject,
  finish: Ready,
};

const open = (step: SetupPage) => navigate('setup', { step });

/**
 * First-run setup (ADR 0070, wiki setup.md): six steps the person can take in any order and each skip, then Ready. It fills
 * the window; its top bar with Skip setup is the frame's (SetupHeader.tsx). Each step is a file of its own in `steps/`.
 */
export default function SetupScreen() {
  const step = useRouter((s) => (s.route.screen === 'setup' ? s.route.params.step : undefined));
  const facts = useSetupFacts();
  // Opened without a step: a fixed one from here on, so that finishing a step does not move the person on.
  const first = firstOpenPage(stepsDone(facts));
  useEffect(() => {
    if (!step && useRouter.getState().route.screen === 'setup') useRouter.getState().replace('setup', { step: first });
  }, [step, first]);
  return step ? <SetupPages page={step} facts={facts} /> : null;
}

function SetupPages({ page, facts }: { page: SetupPage; facts: SetupFacts }) {
  const phone = usePhone();
  useSetupVisit(page, facts);
  const Page = PAGES[page];
  return (
    <div className="flex-1 min-w-0 min-h-0 flex">
      {!phone && (
        <nav aria-label="Setup steps" className="w-[230px] shrink-0 flex flex-col px-2.5 py-3.5 bg-panel border-r border-line overflow-y-auto">
          <StepList page={page} facts={facts} onOpen={open} />
          <p className="m-0 mt-auto px-2.5 py-2 text-[11.5px] leading-normal text-ink-3">Come back to any of this later from Settings › Setup.</p>
        </nav>
      )}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* A step starts at its top, and one that fails leaves the list and the bar: the others still open. */}
        <div key={page} className="relative flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable_both-edges] px-8 py-8 phone:px-4 phone:py-5">
          <div className="max-w-[740px] mx-auto flex flex-col">
            <ScreenErrorBoundary screen="setup">
              <Page />
            </ScreenErrorBoundary>
          </div>
        </div>
        <BottomBar page={page} facts={facts} />
      </main>
    </div>
  );
}

/**
 * Back, then Continue or Skip this step. On a phone also the step list, behind "Step 2 of 6"; there the bar gives way to
 * the on-screen keyboard, as the bar of the other screens does.
 */
function BottomBar({ page, facts }: { page: SetupPage; facts: SetupFacts }) {
  const phone = usePhone();
  const keyboard = useKeyboardOpen();
  const [listOpen, setListOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const at = SETUP_PAGES.indexOf(page);
  const previous = SETUP_PAGES[at - 1];
  const next = SETUP_PAGES[at + 1];

  // Toasts stand above the buttons.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const stop = onResize([bar.current], () => root.setProperty('--toast-lift', `${bar.current?.offsetHeight ?? 0}px`));
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, []);

  return (
    <div ref={bar} className="relative shrink-0 bg-ground">
      {phone && listOpen && (
        <PhoneSheet title="Setup steps" onClose={() => setListOpen(false)}>
          <StepList
            page={page}
            facts={facts}
            className="p-2"
            onOpen={(to) => {
              setListOpen(false);
              open(to);
            }}
          />
        </PhoneSheet>
      )}
      {!keyboard && (
        <div className="border-t border-line px-8 phone:px-2 pb-[env(safe-area-inset-bottom,0px)]">
          {/* On a phone Ready's two buttons go under the others. */}
          <div className="min-h-[60px] turned:min-h-12 py-2 turned:py-1 max-w-[740px] mx-auto flex flex-wrap items-center justify-between gap-2">
            {previous ? (
              <Button variant="ghost" size={36} onClick={() => open(previous)}>
                Back
              </Button>
            ) : (
              <span />
            )}
            {phone && (
              <Button variant="ghost" size={36} icon="chevron-up" aria-haspopup="dialog" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
                {page === 'finish' ? 'All steps' : `Step ${at + 1} of ${SETUP_STEPS.length}`}
              </Button>
            )}
            {page === 'finish' || !next ? (
              <ReadyActions />
            ) : goesOn(page, facts) ? (
              <Button variant="primary" size={36} onClick={() => open(next)}>
                Continue
              </Button>
            ) : (
              <Button size={36} onClick={() => open(next)}>
                Skip this step
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
