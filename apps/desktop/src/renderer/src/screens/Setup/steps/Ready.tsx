import { useSetupFacts } from '../../../lib/setup/facts';
import { SETUP_STEPS, agentsUsable, doneCount, stepsDone } from '../../../lib/setup/steps';
import { StepIntro } from '../StepIntro';

/** The last page of setup: what works now and what is left. */
export default function Ready() {
  const facts = useSetupFacts();
  const done = doneCount(stepsDone(facts));
  const all = done === SETUP_STEPS.length;
  return (
    <StepIntro title={all ? 'oIDE is ready' : done === 0 ? 'Nothing is set up yet' : agentsUsable(facts) ? 'You can start now' : 'Add an agent to start'}>
      {all ? 'The orchestrator is the circle at the top right, on every screen.' : 'What is left waits in the status bar and in Settings › Setup.'}
    </StepIntro>
  );
}
