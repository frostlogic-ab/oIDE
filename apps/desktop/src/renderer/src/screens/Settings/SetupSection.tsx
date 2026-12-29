import { useId } from 'react';
import type { Project, Settings, SetupStep } from '@oide/protocol';
import { Button, Toggle } from '@oide/ui';
import { ipcErrorMessage } from '../../lib/bridge';
import { openProjectSettings } from '../../lib/projectSettings';
import { useSetupFacts } from '../../lib/setup/facts';
import { openSetup } from '../../lib/setup/open';
import { PROJECT_PARTS } from '../../lib/setup/projectParts';
import { SETUP_LABELS, SETUP_STEPS, doneCount, stepMark, stepsDone } from '../../lib/setup/steps';
import { useSetup } from '../../stores/setup';
import { toast } from '../../stores/ui';
import { useProjectChecks } from '../Review/ProjectChecks';
import { Mark } from '../Setup/StepList';
import { H1, Rd, Row, Sec } from './ui';
import { useProjectParts } from './useProjectParts';

const ABOUT: Record<SetupStep, string> = {
  how: 'Your answers decide the suggestions.',
  agents: 'Your agent CLIs and their sign-ins.',
  voice: 'The orchestrator, speech recognition and its voice.',
  suggested: 'Settings that fit how you work.',
  vault: 'Tokens, logins and SSH keys for agents.',
  project: 'A git repository for agents to work in.',
};

const SAID = { done: ': done', skipped: ': skipped', open: ': not done' } as const;

/** Settings › Setup: the way back to first-run setup, at any time (wiki setup.md › Settings › Setup). */
export function SetupSection({ projects, settings }: { projects: Project[]; settings: Settings }) {
  const facts = useSetupFacts();
  const done = stepsDone(facts);
  const all = doneCount(done) === SETUP_STEPS.length;
  return (
    <>
      <H1>Setup</H1>
      <Rd>{all ? 'Everything is set up. Open a step to change it.' : 'Go on where you left off. What you set elsewhere in Settings counts too.'}</Rd>
      {/* Only once a step is known to be open: main may still be answering. */}
      {SETUP_STEPS.some((step) => done[step] === false) && (
        <Button variant="primary" size={32} className="mt-4 self-start" onClick={() => openSetup('settings')}>
          Go on with setup
        </Button>
      )}
      <ul aria-label="Setup steps" className="m-0 mt-3 p-0 list-none">
        {SETUP_STEPS.map((step) => {
          const is = done[step];
          // No step is the current one here.
          const mark = stepMark(step, 'finish', done, facts.setup) as keyof typeof SAID;
          const action = is ? 'Change' : 'Set up';
          return (
            <li key={step} data-setup-line={step} data-mark={is === undefined ? undefined : mark} className="flex items-start gap-2.5 py-2.5 border-t border-line-6 first:border-t-0">
              <span className="mt-0.5 flex">
                <Mark mark={mark} />
              </span>
              <div className="flex-1 min-w-0 flex flex-col gap-[3px]">
                <span className="text-[13px] font-semibold">
                  {SETUP_LABELS[step]}
                  {is !== undefined && <span className="sr-only">{SAID[mark]}</span>}
                </span>
                <Rd>{ABOUT[step]}</Rd>
              </div>
              {is !== undefined && (
                <Button aria-label={`${action}: ${SETUP_LABELS[step]}`} onClick={() => openSetup('settings', step)}>
                  {action}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {projects.length > 0 && (
        <>
          <Sec>Projects</Sec>
          {projects.map((p) => (
            <ProjectRow key={p.id} project={p} settings={settings} />
          ))}
        </>
      )}
      <Sec>Reminder</Sec>
      <Reminder />
    </>
  );
}

/** How far a project's setup list is, and the way to it. */
function ProjectRow({ project: p, settings }: { project: Project; settings: Settings }) {
  const checks = useProjectChecks(p.id, p.trusted);
  const { done, all, reading } = useProjectParts(p, settings, checks);
  return (
    <Row title={<span className="wrap-anywhere">{p.name}</span>} desc={reading ? 'Reading its settings…' : `${done} of ${PROJECT_PARTS.length} parts set up`}>
      {() =>
        !reading && (
          <Button aria-label={all ? `Open the setup list of ${p.name}` : `Go on setting up ${p.name}`} onClick={() => openProjectSettings(p.id, 'project-setup')}>
            {all ? 'Open' : 'Go on'}
          </Button>
        )
      }
    </Row>
  );
}

/** Off for a profile that used oIDE before setup existed, until the person turns it on (`SetupState.tabShown`). */
function Reminder() {
  const shown = useSetup((s) => s.state?.tabShown);
  const save = (tabShown: boolean) =>
    void useSetup
      .getState()
      .update({ tabShown })
      .catch((err: unknown) => toast(`Could not save: ${ipcErrorMessage(err)}`, 'error'));
  return (
    <Row title="Show unfinished setup in the status bar" desc="The tab goes away by itself once every step is done.">
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={shown ?? false} disabled={shown === undefined} onChange={save} />}
    </Row>
  );
}

/** "4 of 6" beside Setup in the section list. It describes the button and is not part of its name; nothing until every step is known. */
export function useSetupCount(): { id: string; text: string | null } {
  const id = useId();
  const done = stepsDone(useSetupFacts());
  return { id, text: SETUP_STEPS.some((step) => done[step] === undefined) ? null : `${doneCount(done)} of ${SETUP_STEPS.length}` };
}
