import { useEffect, useRef } from 'react';
import type { SetupStep } from '@oide/protocol';
import { setupRecording } from '../../lib/setup/open';
import { SETUP_STEPS, doneCount, stepsDone, type SetupFacts, type SetupPage, type StepsDone } from '../../lib/setup/steps';
import { trackSetupLeft, trackSetupStepDone } from '../../lib/telemetry';
import { useRouter } from '../../stores/router';
import { useSetup } from '../../stores/setup';

/** The same facts once `step` counts as gone through. */
function withVisited(facts: SetupFacts, step: SetupStep): SetupFacts {
  return facts.setup ? { ...facts, setup: { ...facts.setup, visited: [...facts.setup.visited, step] } } : facts;
}

/**
 * What is kept of a visit to setup: a step the person goes away from is visited, and setup is left when another screen
 * opens, whichever way (Skip setup, Back, the orchestrator). Only while the screen is drawn: before it has loaded, or after
 * it failed, Skip setup saves it instead (`leaveSetup`). Also sends `setup_step_done` and `setup_left`.
 */
export function useSetupVisit(page: SetupPage, facts: SetupFacts): void {
  const latest = useRef(facts);
  latest.current = facts;
  /** What each step was when last known: only a step seen as not done can become done. */
  const seen = useRef<Partial<Record<SetupStep, boolean>>>({});
  const report = useRef((done: StepsDone) => {
    for (const step of SETUP_STEPS) {
      const now = done[step];
      if (now === undefined) continue;
      if (now && seen.current[step] === false) trackSetupStepDone(step);
      seen.current[step] = now;
    }
  }).current;

  useEffect(() => report(stepsDone(facts)));

  useEffect(() => {
    setupRecording(true);
    return () => {
      setupRecording(false);
      const { route } = useRouter.getState();
      // Still here: React ran the effect twice (development), or the screen is drawn again after an error.
      if (route.screen === 'setup' && route.params.step === page) return;
      const left = route.screen !== 'setup';
      const visited = page === 'finish' ? [] : [page];
      void useSetup
        .getState()
        .update({ visited, ...(left ? { left: true } : {}) })
        // Only the mark of this step is lost; nothing the person can act on.
        .catch(() => undefined);
      if (!left) return;
      const done = stepsDone(page === 'finish' ? latest.current : withVisited(latest.current, page));
      report(done);
      trackSetupLeft(page, doneCount(done));
    };
  }, [page, report]);
}
