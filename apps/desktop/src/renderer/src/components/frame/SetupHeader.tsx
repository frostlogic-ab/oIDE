import { Button } from '@oide/ui';
import { leaveSetup } from '../../lib/setup/open';
import { useTouch } from '../../lib/phone';
import { useRouter } from '../../stores/router';
import { MicButton } from '../orchestrator/MicButton';
import { BrandButton } from './Header';
import { OrchestratorButton } from './OrchestratorButton';

/**
 * The top bar of first-run setup, which fills the window (`ScreenDef.fillsWindow`): the logo, its title, Skip setup and the
 * orchestrator's circle, with the microphone button on touch devices as in `Header`. Skip setup is here and not on the
 * screen, so there is a way out while that loads or after it failed. Ready has its own way out.
 */
export function SetupHeader({ title }: { title: string }) {
  const touch = useTouch();
  const finish = useRouter((s) => s.route.screen === 'setup' && s.route.params.step === 'finish');
  return (
    <header className="h-header shrink-0 flex items-center gap-4 px-4 phone:gap-1 phone:px-2 border-b border-line bg-chrome">
      <BrandButton />
      <span className="min-w-0 truncate phone:px-1 text-[12.5px] text-ink-2">{title}</span>
      <div className="flex-1" />
      {!finish && (
        <Button variant="ghost" size={32} className="shrink-0" onClick={leaveSetup}>
          Skip setup
        </Button>
      )}
      {touch && <MicButton className="self-start" />}
      <OrchestratorButton />
    </header>
  );
}
