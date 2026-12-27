import { useEffect } from 'react';
import { Button, Dialog } from '@oide/ui';
import { projectName, useProjects } from '../../../stores/projects';
import { useMergePredictions } from '../../../stores/mergePrediction';
import { MainDirtyNote } from '../../Review/MergeDialog';
import { mergeLabel, type MergeGroup } from './asks';

/** The confirm of the "3 branches are ready" card: what merges, into which branch. Nothing merges before its button. */
export function MergeReadyDialog({ group, onClose, onMerge }: { group: MergeGroup; onClose(): void; onMerge(): void }) {
  const { agents, projectId, target } = group;
  const n = agents.length;
  const project = useProjects((s) => projectName(s.list, projectId));
  // The main checkout's uncommitted files are the same whichever branch merges.
  const first = agents[0]!.id;
  useEffect(() => void useMergePredictions.getState().load(first, { refresh: true, withMainStatus: true }), [first]);
  const mainDirty = useMergePredictions((s) => s.byAgent[first]?.prediction?.mainDirty);
  return (
    <Dialog
      open
      onClose={onClose}
      title={n === 1 ? `Merge into ${target}?` : `Merge ${n} branches into ${target}?`}
      description={
        n === 1
          ? `Runs git merge --no-ff in the main checkout of ${project}. If it conflicts, ${target} stays as it was.`
          : `Runs git merge --no-ff in the main checkout of ${project}, one after another. A branch that conflicts with the ones before it is left out.`
      }
      width={480}
      footer={
        <>
          <Button variant="secondary" size={32} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size={32} onClick={onMerge}>
            {mergeLabel(n)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5 wrap-anywhere">
        <ol aria-label="Branches to merge" className="list-none m-0 p-0 flex flex-col gap-1.5 max-h-[240px] overflow-auto">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-col">
              <span className="text-[13px] text-ink">{a.title}</span>
              <span className="font-mono text-[11.5px] text-ink-3">{a.branch}</span>
            </li>
          ))}
        </ol>
        <MainDirtyNote files={mainDirty} />
      </div>
    </Dialog>
  );
}
