import { useEffect, useId, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { landingModeOf, type LandingMode, type Project, type ProjectScript, type Settings } from '@oide/protocol';
import { Button, Icon, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, isDeclined, oide } from '../../lib/bridge';
import { readFlags, writeFlags } from '../../lib/localFlags';
import { PROJECT_PARTS, projectParts, projectPartsDone, type ProjectPart, type ProjectParts } from '../../lib/setup/projectParts';
import { trackProjectSetupPart } from '../../lib/telemetry';
import { useSetTrust } from '../../lib/useSetTrust';
import { usePrUnavailable } from '../../stores/prAvailability';
import { navigate, settingsAnchorId } from '../../stores/router';
import { useSetup } from '../../stores/setup';
import { toast } from '../../stores/ui';
import { openNewBoard } from '../Artifacts/newArtifactStore';
import { useQueueBoards } from '../Autopilot/ProjectSettings';
import { newChecks, suggestChecks } from '../Review/checks';
import { canAcceptChecks, useAcceptChecks } from '../Review/ProjectChecks';
import type { ProjectChecksState } from './ProjectChecksEditor';
import { LANDING_OPTIONS, prUnavailableText, saveLandingMode } from './ProjectLanding';
import { Rd } from './ui';

const STORAGE_KEY = 'oide.settings.projectSetupHidden';

/** Projects whose setup list a person put away, by id: on this computer, like the open panels. A link to `project-setup` shows it again. */
export const useSetupListHidden = create<{ hidden: Record<string, boolean>; setHidden(projectId: string, hidden: boolean): void }>((set) => ({
  hidden: readFlags(STORAGE_KEY),
  setHidden: (projectId, hide) =>
    set((s) => {
      const { [projectId]: _was, ...rest } = s.hidden;
      const hidden = hide ? { ...rest, [projectId]: true } : rest;
      writeFlags(STORAGE_KEY, hidden);
      return { hidden };
    }),
}));

/** What each project's parts were when last read. Outside the component: making a board leaves Settings, and it is done on the way back. */
const lastKnown = new Map<string, Partial<ProjectParts>>();

function useTrackParts(projectId: string, parts: ProjectParts): void {
  useEffect(() => {
    const before = lastKnown.get(projectId) ?? {};
    for (const part of PROJECT_PARTS) if (before[part] === false && parts[part]) trackProjectSetupPart(part);
    // A part being read keeps what it was.
    lastKnown.set(projectId, { ...before, ...Object.fromEntries(PROJECT_PARTS.filter((p) => parts[p] !== undefined).map((p) => [p, parts[p]])) });
  });
}

/** The checks oIDE finds in the project's own scripts; read only while it declares none. */
function useFoundChecks(project: Project, none: boolean): { found?: Array<{ name: string; command: string }>; error?: string } {
  const [state, setState] = useState<{ found?: Array<{ name: string; command: string }>; error?: string }>({});
  useEffect(() => {
    if (!none) return;
    let live = true;
    invokeOr('scripts.list', { root: project.path }, [] as ProjectScript[]).then(
      (scripts) => live && setState({ found: suggestChecks(scripts, []) }),
      (err: unknown) => live && setState({ error: ipcErrorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [none, project.path]);
  return state;
}

const names = (list: ReadonlyArray<{ name: string }>) => list.map((c) => c.name).join(', ');

/**
 * What Autopilot still needs from a project, on top of its settings (ADR 0070, wiki setup.md › A project's setup list):
 * trust, dependencies, checks, how work lands and a board, each with the button that does it. It keeps nothing of its
 * own but Hide: every part is read from, and saved to, the setting below it.
 */
export function ProjectSetupList({
  project: p,
  settings,
  checks,
  onReveal,
  onHide,
}: {
  project: Project;
  settings: Settings | null;
  checks: ProjectChecksState;
  /** Scrolls to and focuses a block of this panel, by DOM id. */
  onReveal(target: string): void;
  onHide(): void;
}) {
  const titleId = useId();
  const { info, error: checksError } = checks;
  const { boards, error: boardsError } = useQueueBoards(p.id);
  const parts = projectParts({ project: p, checks: info, settings, queueBoards: boardsError ? undefined : boards });
  useTrackParts(p.id, parts);
  const done = projectPartsDone(parts);
  const all = done === PROJECT_PARTS.length;
  const reading = PROJECT_PARTS.some((k) => parts[k] === undefined) && !checksError && !boardsError;
  const board = boards?.[0];

  return (
    <div id={settingsAnchorId('project-setup', p.id)} tabIndex={-1} className="pt-3.5 outline-none scroll-mt-4">
      <section aria-labelledby={titleId} className="px-3.5 pt-3 pb-1 rounded-lg border border-line-3 bg-panel">
        <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap">
          <h4 id={titleId} className="m-0 min-w-0 text-[14px] font-semibold text-ink [overflow-wrap:anywhere]">
            {all ? `${p.name} is ready for Autopilot` : `Set up ${p.name}`}
          </h4>
          <span role="status" className="text-[12.5px] text-ink-3">
            {!reading && `${done} of ${PROJECT_PARTS.length} done`}
          </span>
          <Button variant="ghost" className="ml-auto" aria-label={`Hide the setup list of ${p.name}`} onClick={onHide}>
            Hide
          </Button>
        </div>
        <ul aria-labelledby={titleId} className="m-0 mt-1.5 p-0 list-none">
          <TrustPart project={p} />
          <DependenciesPart project={p} checks={checks} done={parts.dependencies} onReveal={onReveal} />
          <ChecksPart project={p} checks={checks} done={parts.checks} onReveal={onReveal} />
          <LandingPart project={p} settings={settings} done={parts.landing} checksDone={parts.checks} />
          <Part
            part="board"
            done={parts.board}
            action={
              board ? (
                <Button variant={all ? 'primary' : 'secondary'} onClick={() => navigate('artifacts', { artifactId: board.meta.id, open: true })}>
                  Open the board
                </Button>
              ) : (
                parts.board === false && <Button onClick={() => openNewBoard('project_setup', p.id)}>Create a board…</Button>
              )
            }
          >
            {boardsError ? (
              <span className="text-bad">Couldn't list the boards: {boardsError}</span>
            ) : board ? (
              `${board.meta.title}. You switch Autopilot on there.`
            ) : (
              'Autopilot works through the cards you approve on a board with a queue column.'
            )}
          </Part>
        </ul>
      </section>
    </div>
  );
}

const TITLE: Record<ProjectPart, string> = { trust: 'Trust', dependencies: 'Dependencies', checks: 'Checks', landing: 'How work lands', board: 'Board' };

function Part({ part, done, action, children }: { part: ProjectPart; done: boolean | undefined; action?: ReactNode; children: ReactNode }) {
  return (
    <li data-setup-part={part} data-done={done} className="flex items-start gap-x-2.5 gap-y-2 flex-wrap py-2.5 border-t border-line-6 first:border-t-0">
      <span
        className={cn('mt-0.5 w-4 h-4 shrink-0 box-border inline-flex items-center justify-center rounded-full', done ? 'text-ok' : 'border-[1.5px] border-line-hover')}
      >
        {done && <Icon name="check" size={14} />}
      </span>
      <div className="flex-1 min-w-[200px] flex flex-col gap-[3px]">
        <span className="font-semibold text-ink">
          {TITLE[part]}
          {done !== undefined && <span className="sr-only">{done ? ': done' : ': not done'}</span>}
        </span>
        <Rd className="[overflow-wrap:anywhere]">{children}</Rd>
      </div>
      {action && <div className="flex items-center gap-2 flex-wrap phone:w-full phone:pl-[26px]">{action}</div>}
    </li>
  );
}

/** What the parts that need trust say before it. */
const AFTER_TRUST = 'After Trust.';

function TrustPart({ project: p }: { project: Project }) {
  const setTrust = useSetTrust();
  const [busy, setBusy] = useState(false);
  const trust = async () => {
    setBusy(true);
    await setTrust(p, true);
    setBusy(false);
  };
  return (
    <Part
      part="trust"
      done={p.trusted}
      action={
        !p.trusted && (
          <Button variant="primary" loading={busy} onClick={() => void trust()}>
            Trust this project…
          </Button>
        )
      }
    >
      {p.trusted ? 'Trusted. oIDE may run its setup command and checks.' : 'Checks, landing and Autopilot work only in trusted projects.'}
    </Part>
  );
}

type PartProps = { project: Project; checks: ProjectChecksState; done: boolean | undefined; onReveal(target: string): void };

function DependenciesPart({ project: p, checks: { info, error }, done, onReveal }: PartProps) {
  const setup = p.trusted ? info?.setup : undefined;
  return (
    <Part part="dependencies" done={done} action={p.trusted && done === false && <Button onClick={() => onReveal(settingsAnchorId('setup', p.id))}>Setup command</Button>}>
      {!p.trusted ? (
        AFTER_TRUST
      ) : error ? (
        <span className="text-bad">Couldn't read the project's setup command: {error}</span>
      ) : !setup ? (
        'Reading…'
      ) : setup.kind === 'declared' ? (
        'New worktrees run the setup command of this project.'
      ) : setup.kind === 'lockfile' ? (
        `New worktrees install from ${setup.lockfile} by themselves.`
      ) : setup.reason === 'opted-out' ? (
        'This project turned the install off: new worktrees start without dependencies.'
      ) : (
        'oIDE found no lockfile to install from, so new worktrees start without dependencies. Set a setup command.'
      )}
    </Part>
  );
}

function ChecksPart({ project: p, checks: { info, error, reload }, done, onReveal }: PartProps) {
  const [busy, setBusy] = useState(false);
  const { busy: accepting, accept } = useAcceptChecks(p.id, reload);
  const known = p.trusted && info?.trusted ? info : null;
  // A file that can't be read counts as empty: adding checks would write over it.
  const broken = !!known && known.errors.length > 0 && known.checks.length === 0;
  const none = !!known && known.checks.length === 0 && !broken;
  const { found, error: scriptsError } = useFoundChecks(p, none);
  const openEditor = () => onReveal(settingsAnchorId('checks', p.id));

  /** Adds, saves and accepts them: `checks.save` does all three with one question in main. */
  const addAll = async (rows: Array<{ name: string; command: string }>) => {
    setBusy(true);
    try {
      await oide.invoke('checks.save', { projectId: p.id, checks: newChecks(rows) });
      await reload();
      toast(`Saved the checks for ${p.name}`, 'success');
    } catch (err) {
      // Cancel in main's question is the person's choice: nothing was saved.
      if (!isDeclined(err)) toast(`Couldn't save the checks: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  let text: ReactNode = 'Reading…';
  let action: ReactNode;
  let list: ReadonlyArray<{ name: string; command: string }> = [];
  if (!p.trusted) text = AFTER_TRUST;
  else if (error) text = <span className="text-bad">Couldn't read the project's checks: {error}</span>;
  else if (known && done) text = `${known.checks.length} ${known.checks.length === 1 ? 'check' : 'checks'} accepted: ${names(known.checks)}.`;
  else if (known && canAcceptChecks(known)) {
    const n = known.checks.length;
    text = n === 1 ? "This project has 1 check. oIDE runs it on each agent's work once you accept it on this computer." : `This project has ${n} checks. oIDE runs them on each agent's work once you accept them on this computer.`;
    list = known.checks;
    action = (
      <Button variant="primary" loading={accepting} onClick={() => void accept(known.hash)}>
        {n === 1 ? 'Accept it…' : `Accept all ${n}…`}
      </Button>
    );
  } else if (broken || scriptsError || found?.length === 0) {
    text = broken ? (
      <span className="text-warn">oIDE can't read .oide/checks.json. The checks editor says why.</span>
    ) : scriptsError ? (
      <span className="text-bad">Couldn't read the project's scripts: {scriptsError}</span>
    ) : (
      'oIDE found no typecheck, lint, test or build script in your project. Add a check with the command you run yourself.'
    );
    action = <Button onClick={openEditor}>Open the checks editor</Button>;
  } else if (none && found) {
    text = `oIDE found ${found.length} in your project. It runs ${found.length === 1 ? 'it' : 'them'} on each agent's work before you see it.`;
    list = found;
    action = (
      <Button variant="primary" loading={busy} onClick={() => void addAll(found)}>
        {found.length === 1 ? 'Add it…' : `Add all ${found.length}…`}
      </Button>
    );
  }
  return (
    <Part part="checks" done={done} action={action}>
      {text}
      {list.length > 0 && (
        <span role="list" aria-label={none ? 'Checks oIDE found' : 'Checks to accept'} className="mt-1.5 flex flex-col gap-1">
          {list.map((c) => (
            <span role="listitem" key={c.name} className="flex items-baseline gap-2.5 text-[12px]">
              <span className="w-[80px] shrink-0 text-ink-2">{c.name}</span>
              <code className="flex-1 min-w-0 font-mono text-[11.5px] text-ink-2 break-all">{c.command}</code>
            </span>
          ))}
        </span>
      )}
    </Part>
  );
}

const label = (mode: LandingMode) => LANDING_OPTIONS.find((o) => o.value === mode)!.label;

function LandingPart({ project: p, settings, done, checksDone }: { project: Project; settings: Settings | null; done: boolean | undefined; checksDone: boolean | undefined }) {
  const said = useSetup((s) => s.state?.answers.land);
  const [busy, setBusy] = useState(false);
  const mergeId = useId();
  const offer = said === 'manual' ? undefined : said;
  const mode = settings ? landingModeOf(settings, p.id) : 'manual';
  const noPr = usePrUnavailable(p.trusted && (done ? mode : offer) === 'pull_request' ? p.id : undefined);
  const choose = async (next: LandingMode) => {
    setBusy(true);
    await saveLandingMode(p.id, next);
    setBusy(false);
  };
  // Main would take declared checks that nobody accepted, and then land nothing.
  const mergeWaits = offer === 'merge_main' && !checksDone;
  const open = p.trusted && done === false;
  return (
    <Part
      part="landing"
      done={done}
      action={
        open && (
          <>
            {offer && (
              <Button disabled={busy || mergeWaits} aria-describedby={mergeWaits ? mergeId : undefined} onClick={() => void choose(offer)}>
                Use {label(offer)}
              </Button>
            )}
            <Button disabled={busy} onClick={() => void choose('manual')}>
              Keep Manual
            </Button>
          </>
        )
      }
    >
      {done === undefined
        ? 'Reading…'
        : done
          ? `${label(mode)}.`
          : !p.trusted
            ? AFTER_TRUST
            : offer
              ? `Manual now. In setup you said ${label(offer).toLowerCase()}.`
              : 'Manual now: you open pull requests or merge by hand.'}
      {open && mergeWaits && (
        <span id={mergeId} className="block">
          Accept the checks first: oIDE merges only after they pass.
        </span>
      )}
      {noPr && <span className="block text-warn">{prUnavailableText(noPr)}</span>}
    </Part>
  );
}
