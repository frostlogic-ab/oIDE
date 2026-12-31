import type { SetupStep } from '@oide/protocol';
import { useWall } from '../../screens/Wall/wallState';
import { navigate, useRouter } from '../../stores/router';
import { useSetup } from '../../stores/setup';
import { trackSetupOpened, type SetupOpenedFrom } from '../telemetry';
import { readSetupFacts } from './facts';
import { firstOpenPage, stepsDone } from './steps';

/** Opens setup at `step`, else at the first step that is not done, or at Ready. Where it is open already, the person stays on their step. */
export function openSetup(from: SetupOpenedFrom, step?: SetupStep): void {
  if (useRouter.getState().route.screen === 'setup') return;
  trackSetupOpened(from);
  navigate('setup', { step: step ?? firstOpenPage(stepsDone(readSetupFacts())) });
}

/** Go on with setup, from the settings of a project just added: adding one is the last step, so what follows is Ready. */
export function goOnWithSetup(): void {
  trackSetupOpened('project');
  navigate('setup', { step: 'finish' });
}

/** Whether setup's screen is drawn, and so saves that it is left. */
let recording = false;

/** `useSetupVisit` says when it starts and stops recording the visit. */
export function setupRecording(on: boolean): void {
  recording = on;
}

/**
 * Skip setup, and Go to Agents on Ready. The screen records that it is left (`useSetupVisit`); while it has not loaded, or
 * after it failed, this saves the same: the step the route is on as visited, and `left`.
 */
export function leaveSetup(): void {
  const { route } = useRouter.getState();
  if (route.screen === 'setup' && !recording) {
    const { step } = route.params;
    void useSetup
      .getState()
      .update({ visited: step && step !== 'finish' ? [step] : [], left: true })
      // As in `useSetupVisit`: nothing the person can act on.
      .catch(() => undefined);
  }
  useWall.getState().showLive();
  navigate('wall');
}
