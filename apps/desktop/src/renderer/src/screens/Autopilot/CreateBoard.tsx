import { Button } from '@oide/ui';
import { openNewBoard } from '../Artifacts/newArtifactStore';

/** Shown where Autopilot has no board to work through: what a board is for, and New artifact with Board chosen. */
export function CreateBoard({ projectId }: { projectId?: string | undefined }) {
  return (
    <div className="flex flex-col items-start gap-2" data-testid="create-board">
      <p className="m-0 text-[12.5px] text-ink-2 leading-normal">Autopilot works through the cards you approve on a board.</p>
      <Button size={28} variant="secondary" onClick={() => openNewBoard('autopilot', projectId)}>
        Create a board…
      </Button>
    </div>
  );
}
