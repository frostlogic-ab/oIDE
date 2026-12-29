/**
 * A project's own settings in the Autopilot inspector (wiki screen-autopilot.md › A project's settings): with one
 * project in the screen's scope, the stages that are set per project change here, through Settings › Projects' own
 * blocks (`screens/Settings/Project*.tsx`, `HumanPathsBlock`). Nothing new goes to main: the Autopilot switch is
 * `autopilot.setEnabled` (main asks the first time, as from the board header), Accept is `checks.accept` (main
 * confirms natively), the rest saves through the settings store. An untrusted project shows Trust this project…
 * instead of what needs trust. With All projects each part asks to pick a project.
 */
import { useCallback, useEffect, useState } from 'react';
import { defaultBoard, fixMainOn, parseBoard, resolveRoles, type ArtifactMeta, type KanbanBoard, type LineNode, type LineSettingKey, type LineSettingPart, type Project, type Scope, type Settings } from '@oide/protocol';
import { Button, Toggle, Tooltip, cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { openProjectSettings } from '../../lib/projectSettings';
import { trackLineSetting } from '../../lib/telemetry';
import { useAutopilot } from '../../stores/autopilot';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';
import { autopilotBlocker } from '../Artifacts/Board/AutopilotBar';
import { openBoardReadiness } from '../Artifacts/Board/openReadiness';
import { readinessStations, type ChecksInfo } from '../Artifacts/Board/readiness';
import { useReadiness } from '../Artifacts/Board/ReadinessPanel';
import { useAcceptChecks, useProjectChecks } from '../Review/ProjectChecks';
import { HumanPathsBlock } from '../Settings/HumanPathsBlock';
import { ProjectAutopilotExtensions } from '../Settings/ProjectAutopilotExtensions';
import { ProjectAutopilotModels } from '../Settings/ProjectAutopilotModels';
import { ProjectGateBatch } from '../Settings/ProjectGateBatch';
import { ProjectKeepBoth } from '../Settings/ProjectKeepBoth';
import { ProjectLanding } from '../Settings/ProjectLanding';
import { ProjectReadyWorktrees } from '../Settings/ProjectReadyWorktrees';
import { CompactRows, Row, savePatch } from '../Settings/ui';
import { CreateBoard } from './CreateBoard';

/** The stages with a project part. */
export type ProjectPart = Extract<LineNode, 'approved' | 'setup' | 'build' | 'checks' | 'needs_you' | 'landing'>;
export const PROJECT_SETTING_NODES: ReadonlySet<LineNode> = new Set<LineNode>(['approved', 'setup', 'build', 'checks', 'needs_you', 'landing']);

/** The parts that need a trusted project; Needs you shows the project's list either way (read-only untrusted). */
const NEEDS_TRUST: ReadonlySet<ProjectPart> = new Set<ProjectPart>(['approved', 'setup', 'build', 'checks', 'landing']);

const NOTE = 'm-0 text-[12.5px] text-ink-3 leading-normal';
const LINK = 'touch:min-h-11 p-0 bg-transparent border-0 font-[inherit] text-[12.5px] text-link hover:text-link-hover hover:underline cursor-pointer';

/** The part of a stage for the project in scope, or the ask to pick one. */
export function ProjectSettings({ part, projectId }: { part: ProjectPart; projectId: string | undefined }) {
  const settings = useSettings((s) => s.settings);
  const project = useProjects((s) => (projectId ? s.list.find((p) => p.id === projectId) : undefined));
  if (!settings) return null;
  let body;
  if (!projectId || !project) body = <PickProject />;
  else if (!project.trusted && NEEDS_TRUST.has(part)) body = <TrustFirst project={project} />;
  else {
    const on = (setting: LineSettingKey) => () => trackLineSetting(part as LineSettingPart, setting);
    const p = { project, settings, on };
    body =
      part === 'approved' ? (
        <ApprovedPart {...p} />
      ) : part === 'setup' ? (
        <SetupPart {...p} />
      ) : part === 'build' ? (
        <>
          <ProjectAutopilotModels project={project} settings={settings} onSaved={on('builder_models')} />
          <ProjectAutopilotExtensions project={project} settings={settings} onSaved={on('builder_extensions')} />
        </>
      ) : part === 'checks' ? (
        <ChecksPart {...p} />
      ) : part === 'needs_you' ? (
        <HumanPathsBlock settings={settings} project={project} onSaved={on('human_paths')} />
      ) : (
        <LandingPart {...p} />
      );
  }
  return (
    <CompactRows.Provider value={true}>
      <section aria-label={project ? `${project.name} settings` : 'This project'} data-testid="project-settings" className="flex flex-col gap-2 text-[13px] text-ink">
        {body}
      </section>
    </CompactRows.Provider>
  );
}

type PartProps = { project: Project; settings: Settings; on: (setting: LineSettingKey) => () => void };

/** All projects in scope: the project settings need one. The picker sets the same scope as the header's switcher. */
function PickProject() {
  const projects = useProjects((s) => s.list);
  return (
    <div className="flex items-center gap-2 flex-wrap" role="status">
      <span className="text-[12.5px] text-ink-2">Pick a project to change this</span>
      {projects.length > 0 && (
        <select
          aria-label="Pick a project"
          className="h-7 touch:min-h-11 max-w-full px-2 rounded-md border border-line-3 bg-card text-ink text-[12.5px]"
          value=""
          onChange={(e) => e.target.value && void useScope.getState().setScope(e.target.value as Scope)}
        >
          <option value="">Project…</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function TrustFirst({ project }: { project: Project }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className={NOTE}>Autopilot, checks and landing work only in trusted projects. {project.name} is not trusted.</p>
      <Button size={28} variant="secondary" onClick={() => openProjectSettings(project.id, 'project')}>
        Trust this project…
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ Approved */

interface QueueBoard {
  meta: ArtifactMeta;
  board: KanbanBoard;
}

/** The project's boards that have a queue column (`artifacts.list`, then each board read), and whether it has no board at all; again when an artifact changes. */
type QueueBoards = { boards: QueueBoard[] | undefined; none?: boolean; error?: string };
export function useQueueBoards(projectId: string): QueueBoards {
  const [state, setState] = useState<QueueBoards>({ boards: undefined });
  const [tick, setTick] = useState(0);
  useEffect(() => oide.on('artifacts.changed', () => setTick((t) => t + 1)), []);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const metas = (await invokeOr('artifacts.list', { projectId, kind: 'board' }, [] as ArtifactMeta[])) ?? [];
        const read = await Promise.all(
          metas.map(async (meta): Promise<QueueBoard | undefined> => {
            try {
              const detail = await invokeOr('artifacts.get', { id: meta.id }, null);
              const board = detail ? parseBoard(detail.content) : undefined;
              return board && resolveRoles(board).queue ? { meta, board } : undefined;
            } catch {
              // A board that can't be read has no queue Autopilot could start from.
              return undefined;
            }
          }),
        );
        if (live) setState({ boards: read.filter((b): b is QueueBoard => !!b), none: metas.length === 0 });
      } catch (err) {
        if (live) setState({ boards: [], error: ipcErrorMessage(err) });
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId, tick]);
  return state;
}

function ApprovedPart({ project, on }: PartProps) {
  const { boards, none, error } = useQueueBoards(project.id);
  useEffect(() => {
    void useAutopilot.getState().refresh();
  }, [project.id]);
  if (error) return <p className="m-0 text-[12.5px] text-bad">Couldn’t list the boards: {error}</p>;
  if (!boards) return <p className={NOTE}>Reading the boards…</p>;
  if (none) return <CreateBoard projectId={project.id} />;
  if (boards.length === 0)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className={NOTE}>No board of {project.name} has a queue column: Autopilot starts cards from a board’s queue.</p>
        <Button size={28} variant="secondary" onClick={() => navigate('artifacts', {})}>
          Open Artifacts
        </Button>
      </div>
    );
  return (
    <ul aria-label={`Boards of ${project.name}`} className="m-0 p-0 list-none flex flex-col">
      {boards.map((b) => (
        <BoardRow key={b.meta.id} entry={b} project={project} onSaved={on('board_autopilot')} />
      ))}
    </ul>
  );
}

/** Autopilot was just switched on here: reads the board's readiness, and opens the board with its panel when a station is missing. */
function ReadinessAfterSwitch({ entry: { meta, board }, onDone }: { entry: QueueBoard; onDone: () => void }) {
  const { stations } = useReadiness(meta, board);
  const missing = stations.some((s) => s.state === 'missing');
  const read = !stations.some((s) => s.state === 'loading');
  useEffect(() => {
    if (missing) openBoardReadiness(meta.id, 'autopilot_screen');
    else if (read) onDone();
  }, [missing, read, meta.id, onDone]);
  return null;
}

/**
 * One board: its Autopilot switch, as the board header's (the reason and fix when it can't go on), and Open board.
 * Switched on while a readiness station is missing, the board opens with its readiness panel; not when it stayed off.
 */
function BoardRow({ entry, project, onSaved }: { entry: QueueBoard; project: Project; onSaved: () => void }) {
  const { meta, board } = entry;
  const [switchedOn, setSwitchedOn] = useState(false);
  const checked = useCallback(() => setSwitchedOn(false), []);
  const enabled = useAutopilot((s) => s.boards[meta.id]?.enabled ?? false);
  const [busy, setBusy] = useState(false);
  const blocker = autopilotBlocker(meta, board, project);
  const off = !enabled && !!blocker;
  const queue = board.columns.find((c) => c.id === resolveRoles(board).queue)?.name;
  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      // Main asks the person the first time (a native dialog); declined, it throws and the switch stays off.
      await useAutopilot.getState().setEnabled(meta.id, next);
      const saved = useAutopilot.getState().boards[meta.id]?.enabled === next;
      if (saved) onSaved();
      setSwitchedOn(next && saved);
    } catch (err) {
      toast(next ? `Autopilot is still off: ${ipcErrorMessage(err)}` : `Couldn't switch Autopilot off: ${ipcErrorMessage(err)}`, next ? 'info' : 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex items-center gap-2 phone:flex-wrap py-2 border-b border-line-6 min-w-0">
      {switchedOn && <ReadinessAfterSwitch entry={entry} onDone={checked} />}
      <Tooltip content={off ? blocker!.reason : enabled ? 'Autopilot starts agents for cards you approve into the queue.' : 'Start agents for cards you approve into the queue, on their own.'} placement="bottom" portal anchorClassName="shrink-0" className="whitespace-normal! w-max max-w-[300px]">
        <Toggle
          aria-label={`Autopilot on ${meta.title}`}
          checked={enabled}
          disabled={busy}
          {...(off ? { 'aria-disabled': true } : {})}
          className={off ? 'opacity-50 cursor-not-allowed' : undefined}
          onChange={(next) => {
            if (!off) void toggle(next);
          }}
        />
      </Tooltip>
      <span className="flex-1 min-w-0 phone:min-w-[150px] flex flex-col">
        <span className="text-[12.5px] text-ink truncate phone:whitespace-normal">{meta.title}</span>
        <span className="text-[11.5px] text-ink-3 truncate phone:whitespace-normal">{off ? blocker!.reason : `Queue: ${queue ?? '—'}`}</span>
      </span>
      {off && blocker?.fix === 'trust' && (
        <button type="button" className={LINK} onClick={() => openProjectSettings(project.id, 'project')}>
          Trust this project…
        </button>
      )}
      <Button size={28} variant="ghost" aria-label={`Open board ${meta.title}`} onClick={() => navigate('artifacts', { artifactId: meta.id, open: true })}>
        Open board
      </Button>
    </li>
  );
}

/* --------------------------------------------------------------------- Setup */

/**
 * How a fresh worktree gets its dependencies, in the words of the readiness panel's Checks station. That station
 * words the setup once the checks are accepted, so it is asked as if they were; its list of accepted checks is left out.
 */
function setupStation(project: Project, settings: Settings, info: ChecksInfo) {
  if (!info.setup || info.checks.length === 0) return undefined;
  const station = readinessStations({
    board: defaultBoard(),
    project,
    settings,
    projectId: project.id,
    checks: { ...info, accepted: true },
    humanPaths: null,
    pr: null,
    guard: null,
    mainCi: null,
  }).find((s) => s.id === 'checks');
  if (!station) return undefined;
  return { text: station.text, missing: station.state === 'missing', detail: station.state === 'missing' ? station.detail : undefined, hint: station.hint };
}

function SetupPart({ project, settings, on }: PartProps) {
  const { info, error } = useProjectChecks(project.id, project.trusted);
  const line = info ? setupStation(project, settings, info) : undefined;
  return (
    <>
      <ProjectReadyWorktrees project={project} settings={settings} onSaved={on('ready_worktrees')} />
      {error ? (
        <p className="m-0 text-[12.5px] text-bad">Couldn’t read this project’s setup: {error}</p>
      ) : !info ? (
        <p className={NOTE}>Reading the setup…</p>
      ) : line ? (
        <div className="flex flex-col gap-1" data-testid="setup-line">
          <p className={cn('m-0 text-[12.5px] leading-normal', line.missing ? 'text-warn' : 'text-ink-2')}>{line.text}</p>
          {line.detail && <p className={NOTE}>{line.detail}</p>}
          {line.hint && <p className={NOTE}>{line.hint}</p>}
        </div>
      ) : (
        <p className={NOTE}>The setup shows here once the project declares checks (.oide/checks.json).</p>
      )}
      <Button size={28} variant="secondary" className="self-start" onClick={() => openProjectSettings(project.id, 'setup')}>
        {info?.setup?.kind === 'declared' ? 'Change setup command…' : 'Set a setup command…'}
      </Button>
    </>
  );
}

/* -------------------------------------------------------------------- Checks */

function ChecksPart({ project, settings, on }: PartProps) {
  const { info, error, reload } = useProjectChecks(project.id, project.trusted);
  const { busy, accept: askAccept } = useAcceptChecks(project.id, reload);
  const accept = async (hash: string) => {
    if (await askAccept(hash)) on('checks_accept')();
  };
  const edit = (
    <Button size={28} variant="secondary" onClick={() => openProjectSettings(project.id, 'checks')}>
      Edit checks…
    </Button>
  );
  return (
    <>
      {error ? (
        <p className="m-0 text-[12.5px] text-bad">Couldn’t read this project’s checks: {error}</p>
      ) : !info ? (
        <p className={NOTE}>Reading the checks…</p>
      ) : (
        <div className="flex flex-col gap-2">
          {info.errors.length > 0 && <p className="m-0 text-[12.5px] text-warn">.oide/checks.json can’t be read: {info.errors[0]}</p>}
          {info.checks.length === 0 ? (
            <p className={NOTE}>No checks declared: nothing tests the work before you see it.</p>
          ) : (
            <>
              <p className={cn('m-0 text-[12.5px]', info.accepted ? 'text-ink-2' : 'text-warn')}>{info.accepted ? 'Accepted on this computer' : 'Declared, not accepted on this computer: oIDE runs none of them until you accept them. Read them first: they run with your permissions.'}</p>
              <ul aria-label={`Checks of ${project.name}`} className="m-0 p-0 list-none flex flex-col gap-1.5">
                {info.checks.map((c) => (
                  <li key={c.id} className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[12.5px] text-ink">{c.name}</span>
                    <code className="font-mono text-[11.5px] text-ink-2 bg-chrome rounded-sm px-1.5 py-1 break-all whitespace-pre-wrap">{c.command}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {info.checks.length > 0 && !info.accepted && (
              <Button size={28} variant="primary" disabled={busy} onClick={() => void accept(info.hash)}>
                Accept
              </Button>
            )}
            {edit}
          </div>
        </div>
      )}
      <ProjectGateBatch project={project} settings={settings} onSaved={on('gate_batch')} />
    </>
  );
}

/* ------------------------------------------------------------------- Landing */

const LANDING_KEYS = { mode: 'landing_mode', push: 'landing_push', batch: 'landing_batch', auto_merge: 'forge_auto_merge', checks_accept: 'checks_accept' } as const;

function LandingPart({ project, settings, on }: PartProps) {
  const checks = useProjectChecks(project.id, project.trusted);
  return (
    <>
      <ProjectLanding project={project} settings={settings} checks={checks} onSaved={(what) => on(LANDING_KEYS[what])()} />
      <ProjectKeepBoth project={project} settings={settings} onSaved={on('keep_both')} />
      <FixMainRow project={project} settings={settings} onSaved={on('fix_main')} />
    </>
  );
}

/** Settings › Agents › Autopilot › Fix main on its own, for this project (on unless turned off). */
function FixMainRow({ project, settings, onSaved }: { project: Project; settings: Settings; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const save = async (next: boolean) => {
    setBusy(true);
    const saved = await savePatch({ agents: { autopilot: { fixMain: { [project.id]: next } } } });
    setBusy(false);
    if (saved) onSaved();
  };
  return (
    <Row
      setting={`agents.autopilot.fixMain.${project.id}`}
      title="Fix main on its own"
      desc="When main fails one of the project's checks, oIDE adds a card at the top of the Autopilot board's queue and starts an agent on it, despite the hold. Your setting approves that card; its fix lands the way the project's work lands, then Autopilot goes on. Only for projects whose board has Autopilot on."
    >
      {({ descId }) => <Toggle aria-label={`Fix main on its own in ${project.name}`} aria-describedby={descId} disabled={busy} checked={fixMainOn(settings, project.id)} onChange={(v) => void save(v)} />}
    </Row>
  );
}
