import { useState } from 'react';
import { localLandingHoldText, type Project, type Settings } from '@oide/protocol';
import { Toggle } from '@oide/ui';
import { useLanding } from '../../stores/landing';
import { Rd, Row, savePatch } from './ui';

/**
 * Settings › Projects › Merge Verified work into main on this machine (ADR 0038 amendment 2026-12-02).
 * Per project, on this computer, off by default; trusted projects only. Turning it on the first time, and
 * turning "and push" on, ask for a confirmation in main.
 */
export function ProjectLocalMerge({ project, settings }: { project: Project; settings: Settings }) {
  const cfg = settings.agents.landing.localMerge[project.id];
  const on = cfg?.on === true;
  const push = cfg?.push === true;
  const [busy, setBusy] = useState(false);
  const hold = useLanding((s) => s.status.projects.find((p) => p.projectId === project.id)?.holding);
  const forge = settings.agents.landing.openPr === 'verified';

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    await savePatch({ agents: { landing: { localMerge: { [project.id]: patch } } } });
    setBusy(false);
  };

  if (!project.trusted) {
    return <Rd className="block py-2 text-ink-4">Trust this project to let oIDE merge its Verified work into main.</Rd>;
  }
  return (
    <>
      <Row
        title="Merge Verified work into main on this machine"
        desc="For projects that land with Merge: oIDE merges Verified work into main, one at a time, after the checks pass again."
        info="For projects that land work with Merge rather than pull requests. One at a time, oldest first: oIDE merges main into the agent's branch, runs the checks again on that merged tree, and merges into the branch checked out in the project folder only if they pass and the work is still exactly what was verified. Never for work that needs a person, failed or changed, a card in Won't do, or a project folder with local changes. Each merge's notice offers Revert this merge. On this computer only."
      >
        {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={on} onChange={(v) => void save({ on: v })} />}
      </Row>
      {on && (
        <div className="pl-6">
          <Row
            title="And push main"
            desc="After each merge, push main to its upstream. Never a force-push."
            info="After each merge, push the project folder's branch to its upstream. Only when main is not behind it and holds no commits that are not pushed yet, so your own commits are never published. Never a force-push."
          >
            {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={push} onChange={(v) => void save({ push: v })} />}
          </Row>
          {(hold || forge) && (
            <div className="py-3 border-b border-line-6 flex flex-col gap-1" aria-live="polite">
              {hold && <Rd className="text-warn">The queue is holding: {localLandingHoldText(hold)}.</Rd>}
              {forge && <Rd>Open pull requests on their own does not open pull requests for this project while this is on: Verified work lands here.</Rd>}
            </div>
          )}
        </div>
      )}
    </>
  );
}
