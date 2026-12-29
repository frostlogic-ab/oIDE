import type { SetupStep } from '@oide/protocol';
import { useWall } from '../../screens/Wall/wallState';
import { navigate, useRouter } from '../../stores/router';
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

/** Skip setup, and Go to Agents on Ready. The screen itself records that it was left, whichever way it goes (`useSetupVisit`). */
export function leaveSetup(): void {
  useWall.getState().showLive();
  navigate('wall');
}
