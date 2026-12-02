import { useCallback, useEffect, useState } from 'react';
import type { CommandOutput, ForgeMergeMethod, Project, Settings } from '@oide/protocol';
import { Toggle } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { Pills, Rd, Row, outlineBtn, savePatch } from './ui';

type Guard = CommandOutput<'git.autoMergeGuard'>;
type BaseRules = Guard['bases'][number];

const METHODS: ReadonlyArray<{ value: ForgeMergeMethod; label: string }> = [
  { value: 'squash', label: 'Squash' },
  { value: 'merge', label: 'Merge commit' },
  { value: 'rebase', label: 'Rebase' },
];

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One line per base branch: what oIDE found about its rules, and what that means for auto-merge. */
export function rulesLine(r: BaseRules, withoutRequiredChecks: boolean): string {
  if (r.state === 'protected') {
    const parts = [r.requiredChecks ? plural(r.requiredChecks, 'required check') : '', r.requiredReviews ? plural(r.requiredReviews, 'required review') : ''].filter(Boolean);
    return `${r.base} has ${parts.join(' and ')}: GitHub merges once they pass.`;
  }
  const then = withoutRequiredChecks ? 'oIDE asks anyway (Merge even without required checks is on).' : 'oIDE does not ask.';
  if (r.state === 'unprotected') return `${r.base} has no required checks: GitHub would merge at once. ${then}`;
  return `oIDE could not read the rules of ${r.base}${r.error ? ` (${r.error})` : ''}. ${then}`;
}

/**
 * Settings › Projects › Ask the forge to merge verified pull requests (ADR 0038). Per project, on this
 * computer, off by default; trusted projects only. Turning it on the first time, and turning on "Merge
 * even without required checks", ask for a confirmation in main.
 */
export function ProjectAutoMerge({ project, settings }: { project: Project; settings: Settings }) {
  const cfg = settings.agents.landing.autoMerge[project.id];
  const on = cfg?.on === true;
  const withoutRequiredChecks = cfg?.withoutRequiredChecks === true;
  const [busy, setBusy] = useState(false);
  const [guard, setGuard] = useState<Guard | null>(null);
  const [checking, setChecking] = useState(false);

  const look = useCallback(
    async (refresh: boolean) => {
      setChecking(true);
      setGuard(await invokeOr('git.autoMergeGuard', { projectId: project.id, refresh }, null));
      setChecking(false);
    },
    [project.id],
  );
  // The base branch rules are read (through gh) only while the switch is on.
  useEffect(() => {
    if (on && project.trusted) void look(false);
    else setGuard(null);
  }, [on, project.trusted, look]);

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    await savePatch({ agents: { landing: { autoMerge: { [project.id]: patch } } } });
    setBusy(false);
  };

  if (!project.trusted) {
    return <Rd className="block py-2 text-ink-4">Trust this project to let oIDE ask GitHub to merge its verified pull requests.</Rd>;
  }
  return (
    <>
      <Row
        title="Ask the forge to merge verified pull requests"
        desc="oIDE asks GitHub to merge a pull request it opened once its latest commit is the verified work and touches no path that always needs a person. GitHub does the merge when its required checks and reviews pass; oIDE never merges by itself. A new unverified commit turns it off again. On this computer only."
      >
        {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={on} onChange={(v) => void save({ on: v })} />}
      </Row>
      {on && (
        <>
          <Row title="Merge method" desc="How GitHub merges the pull request.">
            {() => <Pills label="Merge method" options={METHODS} value={cfg?.method ?? 'squash'} onChange={(method) => void save({ method })} />}
          </Row>
          <Row
            title="Merge even without required checks"
            desc="When the base branch requires no check and no review, GitHub merges the moment oIDE asks. Off: oIDE does not ask then. For repositories only you work in."
          >
            {({ titleId, descId }) => (
              <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={withoutRequiredChecks} onChange={(v) => void save({ withoutRequiredChecks: v })} />
            )}
          </Row>
          <Row
            title="Hold while main is red"
            desc="While the latest CI run on the default branch fails, oIDE asks GitHub to merge nothing new; it asks again once main is green. The failing run becomes a card on the project's board either way."
          >
            {({ titleId, descId }) => (
              <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={cfg?.holdWhileMainRed !== false} onChange={(v) => void save({ holdWhileMainRed: v })} />
            )}
          </Row>
          <div className="py-3 border-b border-line-6 flex items-start gap-3">
            <div className="flex-1 min-w-0 flex flex-col gap-1" aria-live="polite">
              {checking && !guard ? (
                <Rd>Reading the base branch rules…</Rd>
              ) : guard?.reason ? (
                <Rd className="text-warn">{guard.reason}</Rd>
              ) : guard && guard.bases.length > 0 ? (
                guard.bases.map((r) => (
                  <Rd key={r.base} className={r.state === 'protected' ? '' : 'text-warn'}>
                    {rulesLine(r, withoutRequiredChecks)}
                  </Rd>
                ))
              ) : (
                <Rd>oIDE reads the base branch rules before it first asks.</Rd>
              )}
            </div>
            <button type="button" className={outlineBtn} disabled={checking} onClick={() => void look(true)}>
              Check again
            </button>
          </div>
        </>
      )}
    </>
  );
}
