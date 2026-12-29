import { AGENT_PROVIDER_LABELS, ORCHESTRATOR_REALTIME_LABELS, listing, type Project, type SetupStep } from '@oide/protocol';
import { Button, Icon, cn } from '@oide/ui';
import { OrchestratorOrb } from '../../../components/orchestrator/OrchestratorOrb';
import { usePoolInfo } from '../../../lib/autopilotPool';
import { comboLabel, keymap } from '../../../lib/keymap';
import { usePhone, useTouch } from '../../../lib/phone';
import { openProjectSettings } from '../../../lib/projectSettings';
import { useSetupFacts } from '../../../lib/setup/facts';
import { leaveSetup } from '../../../lib/setup/open';
import { PROJECT_PARTS, projectParts, projectPartsDone } from '../../../lib/setup/projectParts';
import { SETUP_LABELS, SETUP_STEPS, agentsUsable, doneCount, readyClis, stepsDone, voicePercent, voiceRuns, type SetupFacts, type StepDone } from '../../../lib/setup/steps';
import { suggestions } from '../../../lib/setup/suggestions';
import { microphoneNeedsHttps } from '../../../lib/voice/microphone';
import { isWebMode } from '../../../lib/web/bridge';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useQueueBoards } from '../../Autopilot/ProjectSettings';
import { useProjectChecks } from '../../Review/ProjectChecks';
import { StepIntro } from '../StepIntro';

/** The project Ready speaks of: the one added last. */
const useNewestProject = (): Project | undefined => useProjects((s) => s.list.reduce<Project | undefined>((a, b) => (a && a.createdAt >= b.createdAt ? a : b), undefined));

/** The last page of setup: what works now, what each skipped step leaves the person without, and what to say first (wiki setup.md › Ready). */
export default function Ready() {
  const project = useNewestProject();
  return project ? <WithProject key={project.id} project={project} /> : <Page />;
}

/** A project and how far its setup list is; `done` is undefined while a part is being read, or can't be. */
interface ProjectState {
  project: Project;
  done: number | undefined;
}

function WithProject({ project }: { project: Project }) {
  const settings = useSettings((s) => s.settings);
  const { info } = useProjectChecks(project.id, project.trusted);
  const { boards, error } = useQueueBoards(project.id);
  const parts = projectParts({ project, checks: info, settings, queueBoards: error ? undefined : boards });
  const known = PROJECT_PARTS.every((part) => parts[part] !== undefined);
  return <Page at={{ project, done: known ? projectPartsDone(parts) : undefined }} />;
}

function Page({ at }: { at?: ProjectState }) {
  const facts = useSetupFacts();
  const phone = usePhone();
  const done = stepsDone(facts);
  const count = doneCount(done);
  const usable = agentsUsable(facts);
  const all = count === SETUP_STEPS.length;
  const left = at?.done === undefined ? 0 : PROJECT_PARTS.length - at.done;
  // The tab of unfinished setup, which a phone has no status bar for.
  const tab = facts.setup?.tabShown && !phone;
  return (
    <>
      <StepIntro title={all ? 'oIDE is ready' : count === 0 ? 'Nothing is set up yet' : usable ? 'You can start now' : usable === false ? 'Add an agent to start' : 'Looking for your agents…'}>
        <span className="[overflow-wrap:anywhere]">
          {!all
            ? `What is left waits in ${tab ? 'the status bar and in ' : ''}Settings › Setup.`
            : at && left > 0
              ? `${at.project.name} still has ${left} of ${PROJECT_PARTS.length} parts to set up before Autopilot has all it needs.`
              : 'The orchestrator is the circle at the top right, on every screen.'}
        </span>
      </StepIntro>
      {/* Without a CLI nothing would answer. */}
      {facts.orchestrator?.enabled && usable !== false && <FirstWords facts={facts} project={at?.project} />}
      <Steps facts={facts} done={done} at={at} />
    </>
  );
}

/** How a person talks to the orchestrator here: the keys that are set, or the microphone button by touch. `null`: only by typing. */
function useTalk(facts: SetupFacts): { hold: string } | { tap: true } | null {
  const combo = useSettings((s) => s.settings?.orchestrator.pushToTalk ?? 'Ctrl+Space');
  const touch = useTouch();
  if (facts.setup?.voice === 'type' || !voiceRuns(facts) || facts.voice?.available === false || (isWebMode() && microphoneNeedsHttps())) return null;
  return touch ? { tap: true } : { hold: comboLabel(combo, keymap.mac) };
}

/** Something to say first, or to type. */
function FirstWords({ facts, project }: { facts: SetupFacts; project: Project | undefined }) {
  const talk = useTalk(facts);
  const touch = useTouch();
  const how = !talk ? `${touch ? 'Tap' : 'Click'} the circle and type` : 'hold' in talk ? `Hold ${talk.hold} and say` : 'Tap the microphone and say';
  const examples = project
    ? [`Start an agent that fixes the failing tests in ${project.name}`, 'Create a design for this brief', 'What needs me right now?']
    : ['What can you do for me?', 'Create a design for this brief'];
  return (
    <section aria-labelledby="setup-first-words" className="mt-5 px-4 py-3.5 flex items-center gap-6 phone:gap-4 rounded-[10px] border border-line-2 bg-card text-[13px]">
      <OrchestratorOrb look="idle" size={52} />
      <div className="flex-1 min-w-0">
        <h2 id="setup-first-words" className="m-0 text-[13px] font-semibold">
          {how}
        </h2>
        <ul className="m-0 mt-1.5 p-0 list-none flex flex-col gap-1.5 leading-normal text-ink-2 [overflow-wrap:anywhere]">
          {examples.map((words) => (
            <li key={words}>“{words}”</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Steps({ facts, done, at }: { facts: SetupFacts; done: Readonly<Record<SetupStep, StepDone>>; at: ProjectState | undefined }) {
  const text: Record<SetupStep, string> = {
    how: howText(facts, done.how),
    agents: agentsText(facts, done.agents),
    voice: useVoiceText(facts, done.voice),
    suggested: useSuggestedText(facts, done.suggested),
    vault: !done.vault ? 'Agents have no stored credentials to ask for.' : facts.vault?.state === 'locked' ? 'Created. It is locked now and asks for your passphrase.' : 'Created',
    project: !at ? 'Agents need a project to work in.' : at.done === undefined ? at.project.name : `${at.project.name}, ${at.done} of ${PROJECT_PARTS.length} parts set up`,
  };
  return (
    <ul aria-label="Setup steps, done and left" className="m-0 mt-4 p-0 list-none">
      {SETUP_STEPS.map((step) => {
        const is = done[step];
        return (
          <li key={step} data-setup-line={step} data-done={is} className="flex items-start gap-2.5 py-2.5 border-t border-line-6 first:border-t-0">
            <span className={cn('mt-0.5 size-4 shrink-0 flex items-center justify-center rounded-full', is ? 'text-ok' : 'border-[1.5px] border-dashed border-line-hover')}>{is && <Icon name="check" size={14} />}</span>
            <div className="flex-1 min-w-0 flex flex-col gap-[3px]">
              <span className="text-[13px] font-semibold">
                {SETUP_LABELS[step]}
                {is !== undefined && <span className="sr-only">{is ? ': done' : ': not done'}</span>}
              </span>
              <span className="text-[12.5px] leading-[1.45] text-ink-3 [overflow-wrap:anywhere]">{is === undefined ? 'Checking…' : text[step]}</span>
            </div>
            {is === false && (
              <Button aria-label={`Set up: ${SETUP_LABELS[step]}`} onClick={() => navigate('setup', { step })}>
                Set up
              </Button>
            )}
            {is && step === 'project' && at?.done !== undefined && at.done < PROJECT_PARTS.length && (
              <Button aria-label={`Go on setting up ${at.project.name}`} onClick={() => openProjectSettings(at.project.id, 'project-setup', 'setup')}>
                Go on
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function howText({ setup }: SetupFacts, done: StepDone): string {
  if (done) return 'Answered';
  return setup?.answers.work ? 'You did not say which subscriptions you have.' : 'Suggestions assume you want Autopilot.';
}

function agentsText(facts: SetupFacts, done: StepDone): string {
  const names = listing(readyClis(facts).map((cli) => AGENT_PROVIDER_LABELS[cli]));
  if (done) return names;
  // Found, but neither its sign-in nor the step was looked at.
  return names ? `${names} found. Nobody checked the sign-in yet.` : 'No agent can start without one.';
}

function useVoiceText(facts: SetupFacts, done: StepDone): string {
  const talk = useTalk(facts);
  if (!done) {
    if (!facts.orchestrator?.enabled) return 'The orchestrator is off.';
    const percent = voicePercent(facts.voice);
    return percent === undefined ? 'The orchestrator has no voice yet. Typing to it works.' : `Voice is downloading (${percent}%). Typing to the orchestrator works.`;
  }
  if (facts.setup?.voice === 'type') return 'Typing only';
  const runs = voiceRuns(facts);
  const where = runs && runs !== 'local' ? `${ORCHESTRATOR_REALTIME_LABELS[runs]}, on your own API key.` : isWebMode() ? 'On the server.' : 'On this computer.';
  if (!talk) return `${where} ${isWebMode() && microphoneNeedsHttps() ? 'The microphone needs HTTPS; typing works.' : 'Talking is not available here; typing works.'}`;
  return `${where} ${'hold' in talk ? `Hold ${talk.hold} to talk.` : 'Tap the microphone to talk.'}`;
}

function useSuggestedText({ setup }: SetupFacts, done: StepDone): string {
  const settings = useSettings((s) => s.settings);
  const info = usePoolInfo();
  if (!done) return 'Not looked at yet.';
  const list = setup && settings ? suggestions(setup.answers, settings, info) : [];
  return list.length ? `${list.filter((s) => s.on).length} of ${list.length} in use` : 'Your answers match oIDE’s defaults.';
}

/** Ready's own buttons in the bar: both leave setup (`useSetupVisit` records it). Open the board comes first when there is one. */
export function ReadyActions() {
  const project = useNewestProject();
  return project ? <BoardActions key={project.id} projectId={project.id} /> : <GoToAgents />;
}

function BoardActions({ projectId }: { projectId: string }) {
  const board = useQueueBoards(projectId).boards?.[0];
  if (!board) return <GoToAgents />;
  return (
    <div className="flex items-center gap-2 phone:grow turned:grow-0 phone:[&>*]:flex-1">
      <GoToAgents variant="secondary" />
      <Button variant="primary" size={36} onClick={() => navigate('artifacts', { artifactId: board.meta.id, open: true })}>
        Open the board
      </Button>
    </div>
  );
}

function GoToAgents({ variant = 'primary' }: { variant?: 'primary' | 'secondary' }) {
  return (
    <Button variant={variant} size={36} onClick={leaveSetup}>
      Go to Agents
    </Button>
  );
}
