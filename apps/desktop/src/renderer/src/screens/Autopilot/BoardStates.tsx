/**
 * Whether Autopilot is on for the scope's boards, and why it waits (wiki screen-autopilot.md, "Is it on"): under the
 * screen's heading. On: one line per board with it on, its name (opens the board) and its state in the board header's
 * own words (`autopilotLineFromStatus`), with Resume while paused. Off: says so, with the boards to choose from. It reads the Autopilot
 * store, which main keeps current (`autopilot.changed`), so the lines change without a reload. On a phone, which shows no
 * tooltip, each line's reason stands below it in full (paused: the line above them says it, with Resume).
 */
import { useEffect, useMemo, useState } from 'react';
import type { ArtifactMeta, AutopilotBoardStatus } from '@oide/protocol';
import { Button, Tooltip } from '@oide/ui';
import { autopilotGroups, holds } from '../../components/frame/AutopilotStatus';
import { TIP_TRIGGER, TipLines } from '../../components/TipLines';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { trackLineSetting } from '../../lib/telemetry';
import { enabledBoards, useAutopilot } from '../../stores/autopilot';
import { usePhone } from '../../lib/phone';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';
import { autopilotLineFromStatus, autopilotLineTip } from '../Artifacts/Board/AutopilotBar';
import { CreateBoard } from './CreateBoard';

const LINK = 'touch:min-h-11 p-0 bg-transparent border-0 font-[inherit] text-[12.5px] text-left text-link hover:text-link-hover hover:underline cursor-pointer';

const openBoard = (id: string) => navigate('artifacts', { artifactId: id, open: true });
const nameOf = (b: AutopilotBoardStatus) => b.title ?? 'Untitled board';

interface OnBoard {
  status: AutopilotBoardStatus;
  /** The board's project, by name. */
  project: string;
}

/** The scope's boards with Autopilot on, held ones first within a project, as in the status bar's popover. */
export function useOnBoards(projectId: string | undefined): OnBoard[] {
  const boards = useAutopilot((s) => s.boards);
  const paused = useAutopilot((s) => s.paused);
  const projects = useProjects((s) => s.list);
  return useMemo(() => {
    const on = enabledBoards(boards).filter((b) => !projectId || b.projectId === projectId);
    return autopilotGroups(on, projects, paused).flatMap((g) => g.boards.map((status) => ({ status, project: g.name })));
  }, [boards, paused, projects, projectId]);
}

/** The scope's boards that belong to a project (Autopilot needs one); `undefined` until known. Again when an artifact changes. */
function useProjectBoards(projectId: string | undefined): { list?: ArtifactMeta[]; error?: string } {
  const [state, setState] = useState<{ key?: string; list?: ArtifactMeta[]; error?: string }>({});
  const [tick, setTick] = useState(0);
  const key = projectId ?? 'all';
  useEffect(() => oide.on('artifacts.changed', () => setTick((t) => t + 1)), []);
  useEffect(() => {
    let live = true;
    void invokeOr('artifacts.list', { kind: 'board', ...(projectId ? { projectId } : {}) }, null).then(
      (list) => live && setState({ key, ...(list ? { list: list.filter((m) => !!m.projectId) } : {}) }),
      (err: unknown) => live && setState({ key, error: ipcErrorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [projectId, key, tick]);
  // Never another scope's boards while this one's load.
  return state.key === key ? state : {};
}

/** The limits the lines and their reasons name, from the live settings. */
function useLineOpts() {
  const paused = useAutopilot((s) => s.paused);
  const limits = useSettings((s) => s.settings?.agents.autopilot);
  const maxRunning = useSettings((s) => s.settings?.agents.maxRunning);
  return {
    paused,
    triage: limits?.triage !== false,
    ...(limits ? { usageCeiling: limits.usageCeiling, startsPerDay: limits.startsPerDay, reviewWip: limits.reviewWip } : {}),
    ...(maxRunning !== undefined ? { maxRunning } : {}),
  };
}

export function BoardStates({ projectId, on }: { projectId: string | undefined; on: OnBoard[] }) {
  const loaded = useAutopilot((s) => s.loaded);
  const [error, setError] = useState<string | undefined>();
  const { list, error: listError } = useProjectBoards(projectId);
  useEffect(() => {
    useAutopilot
      .getState()
      .refresh()
      .then(
        () => setError(undefined),
        (err: unknown) => setError(ipcErrorMessage(err)),
      );
  }, []);

  if (on.length) return <OnBoards on={on} withProject={!projectId} />;
  if (list?.length === 0) return <CreateBoard projectId={projectId} />;
  // Not "off" before main has said so.
  if (!loaded)
    return error ? (
      <p className="m-0 text-[12.5px] text-bad" role="alert">
        Couldn’t read whether Autopilot is on: {error}
      </p>
    ) : null;
  return <OffBoards list={list} error={listError} projectId={projectId} />;
}

function OnBoards({ on, withProject }: { on: OnBoard[]; withProject: boolean }) {
  const opts = useLineOpts();
  const phone = usePhone();
  const resume = () =>
    void useAutopilot
      .getState()
      .setPaused(false)
      .then(
        () => trackLineSetting('dispatch', 'pause'),
        (err: unknown) => toast(`Could not resume Autopilot: ${ipcErrorMessage(err)}`, 'error'),
      );
  return (
    <section aria-label="Autopilot by board" className="flex flex-col gap-1">
      <div className="flex items-center gap-3 min-h-7">
        <span className={`text-[12.5px] ${opts.paused ? 'text-warn' : 'text-ink-2'}`}>{opts.paused ? 'Autopilot is paused on every board' : 'Autopilot is on'}</span>
        {opts.paused && (
          <Button size={28} variant="secondary" title="Resumes every board" onClick={resume}>
            Resume
          </Button>
        )}
      </div>
      <ul aria-label="Boards with Autopilot on" className="m-0 p-0 list-none flex flex-col gap-1">
        {on.map(({ status, project }) => {
          const line = autopilotLineFromStatus(status, opts);
          const tip = autopilotLineTip(status, opts);
          return (
            <li key={status.boardId} className="flex items-baseline gap-2 flex-wrap text-[12.5px]" data-testid="autopilot-board-state">
              <button type="button" className={LINK} title="Open the board" onClick={() => openBoard(status.boardId)}>
                {nameOf(status)}
              </button>
              {withProject && <span className="text-[11.5px] text-ink-3">{project}</span>}
              <Tooltip content={<TipLines lines={tip} />} disabled={phone || !tip.length} placement="bottom-start" portal anchorClassName="min-w-0">
                <span role="status" tabIndex={tip.length && !phone ? 0 : undefined} className={`${TIP_TRIGGER} rounded-sm ${!opts.paused && holds(status) ? 'text-warn' : 'text-ink-2'}`}>
                  {line}
                </span>
              </Tooltip>
              {phone && !opts.paused && tip.length > 0 && (
                <span data-testid="autopilot-board-reason" className="basis-full text-ink-3 leading-normal">
                  {tip.join(' ')}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function OffBoards({ list, error, projectId }: { list: ArtifactMeta[] | undefined; error: string | undefined; projectId: string | undefined }) {
  const projects = useProjects((s) => s.list);
  return (
    <section aria-label="Autopilot by board" className="flex flex-col gap-1 text-[12.5px]">
      <p className="m-0 text-ink-2">
        Autopilot is off {projectId ? 'for this project' : 'for every project'}.{list ? ' Open a board to switch it on:' : ''}
      </p>
      {error && <p className="m-0 text-bad">Couldn’t list the boards: {error}</p>}
      {list && (
        <ul aria-label="Boards to switch Autopilot on for" className="m-0 p-0 list-none flex flex-wrap gap-x-4 gap-y-1">
          {list.map((m) => (
            <li key={m.id} className="flex items-baseline gap-2">
              <button type="button" className={LINK} title="Open the board" onClick={() => openBoard(m.id)}>
                {m.title}
              </button>
              {!projectId && <span className="text-[11.5px] text-ink-3">{projects.find((p) => p.id === m.projectId)?.name ?? 'A closed project'}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** With Autopilot on and no runs in the range: why nothing has started, in full (the lines above keep it in a tooltip). */
export function WhyNoRuns({ on }: { on: OnBoard[] }) {
  const opts = useLineOpts();
  if (opts.paused) return <span className="text-[12.5px] text-ink-2">Nothing starts while Autopilot is paused.</span>;
  const why = (b: AutopilotBoardStatus) => autopilotLineTip(b, opts).join(' ') || `${autopilotLineFromStatus(b, opts)}.`;
  return (
    <ul aria-label="Why nothing has started" className="m-0 p-0 list-none flex flex-col gap-1 text-[12.5px] text-ink-2 leading-normal">
      {on.map(({ status }) => (
        <li key={status.boardId}>
          {on.length > 1 && `${nameOf(status)}: `}
          {why(status)}
        </li>
      ))}
    </ul>
  );
}
