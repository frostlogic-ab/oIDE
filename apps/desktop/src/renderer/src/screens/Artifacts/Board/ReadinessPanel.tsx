/**
 * Autopilot readiness (wiki autopilot.md › Setup): one panel per board listing the stations of the line
 * (Project, Board, Cards, Checks, Gate, Human paths, Landing, Merge, Main CI, Accounts, Limits), each with its state
 * and the one action that fixes it. Opened from the header's "Ready: 7 of 9", from the Autopilot switch (when
 * something is missing), from Columns and properties, and from outside the board (openReadiness.ts: the Autopilot
 * screen's switch, the orchestrator).
 *
 * It reads existing IPC only and adds no switch: every action opens the place a person already changes it
 * (Settings, Columns and properties, the card, a CLI's own sign-in in a terminal), with two exceptions. Accept for the project's checks asks
 * main (main confirms in a native dialog). Accounts' Choose… opens the account pool picker inline (which
 * CLIs and Claude Code accounts Autopilot starts on, Spawn's default, round robin or least usage), the same
 * component as Settings › Agents › Autopilot, saving to the same local settings, so the choice is made where
 * the person checks readiness. Nothing here is read from a repository file or an agent: the panel
 * is open or closed on this screen only, and its states come from the person's local settings, trust and
 * the checks they accepted.
 *
 * Above the stations, while a part of the project's setup list is not done, a note opens that list (`ProjectSetupNote`).
 *
 * It stays open while Settings is visited (Back returns to the board with the panel open) and refreshes
 * when settings, trust, the board or the window's focus change, so each fix shows without reopening it.
 */
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { landingModeOf, type AgentProvider, type ArtifactMeta, type KanbanBoard, type Project } from '@oide/protocol';
import { AutopilotPoolPicker } from '../../../components/AutopilotPoolPicker';
import { Button, Icon, IconButton, cn } from '@oide/ui';
import { ResizableAside } from '../../../components/ResizableAside';
import { invokeOr } from '../../../lib/bridge';
import { usePoolInfo } from '../../../lib/autopilotPool';
import { PANELS } from '../../../lib/panels';
import { useReadyWorktrees } from '../../../lib/readyWorktrees';
import { openProjectSettings, returnToBoard } from '../../../lib/projectSettings';
import { PROJECT_PARTS, projectParts } from '../../../lib/setup/projectParts';
import { trackReadinessAction } from '../../../lib/telemetry';
import { useProjects } from '../../../stores/projects';
import { navigate, type SettingsAnchor } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useTerminals } from '../../../stores/terminals';
import { useQueueBoards } from '../../Autopilot/ProjectSettings';
import { useAcceptChecks } from '../../Review/ProjectChecks';
import { readinessStations, readyCount, type AutoMergeGuard, type ChecksInfo, type HumanPathsInfo, type MainCiInfo, type PrAvailable, type ReadinessAction, type Station, type StationAction, type StationState } from './readiness';

export { useReadinessPanel } from './openReadiness';

/** The board's project as the panel needs it: `undefined` while the list loads, `null` when not open. */
function useBoardProject(projectId: string | undefined) {
  return useProjects((s) => (s.loaded && projectId ? (s.list.find((p) => p.id === projectId) ?? null) : undefined));
}

/**
 * The stations for one board, kept current: settings, trust and the board are live; what main reads on
 * request (checks, human paths, gh and the remote, the base branch rules) is read again on a change of
 * those and whenever the window gets focus back (a file edited outside oIDE). A refresh keeps the last
 * answer on screen until the new one arrives, so the panel does not flicker.
 */
export function useReadiness(meta: Pick<ArtifactMeta, 'projectId'>, board: KanbanBoard | null) {
  const projectId = meta.projectId;
  const project = useBoardProject(projectId);
  const settings = useSettings((s) => s.settings);
  const trusted = project?.trusted === true;
  // Pull request is the only landing mode that needs gh; "Merge into main" runs no gh call.
  const landingOn = !!projectId && !!settings && landingModeOf(settings, projectId) === 'pull_request';
  const mergeOn = !!projectId && settings?.agents.landing.autoMerge[projectId]?.on === true;
  const globalPaths = settings?.permissions.humanPaths;
  const pool = usePoolInfo();
  const readyWorktrees = useReadyWorktrees(trusted ? projectId : undefined);

  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const [checks, setChecks] = useState<ChecksInfo | null | undefined>();
  const [humanPaths, setHumanPaths] = useState<HumanPathsInfo | null | undefined>();
  const [pr, setPr] = useState<PrAvailable | null | undefined>();
  const [guard, setGuard] = useState<AutoMergeGuard | null | undefined>();
  const [mainCi, setMainCi] = useState<MainCiInfo | null | undefined>();
  // Another project: nothing read for this one yet.
  useEffect(() => {
    setMainCi(undefined);
    setChecks(undefined);
    setHumanPaths(undefined);
    setPr(undefined);
    setGuard(undefined);
  }, [projectId]);

  useEffect(() => {
    if (!projectId || !trusted) return;
    return readInto<ChecksInfo>(() => invokeOr('checks.forProject', { projectId }, null), setChecks);
  }, [projectId, trusted, tick]);
  useEffect(() => {
    return readInto<HumanPathsInfo>(() => invokeOr('settings.humanPaths', projectId ? { projectId } : {}, null), setHumanPaths);
  }, [projectId, trusted, globalPaths, tick]);
  useEffect(() => {
    if (!projectId || !trusted || !landingOn) return;
    return readInto<PrAvailable>(() => invokeOr('git.prAvailable', { projectId }, null), setPr);
  }, [projectId, trusted, landingOn, tick]);
  useEffect(() => {
    // The rules are read through gh (cached an hour by main), only while auto-merge is on, as Settings does.
    if (!projectId || !trusted || !landingOn || !mergeOn) return;
    return readInto<AutoMergeGuard>(() => invokeOr('git.autoMergeGuard', { projectId }, null), setGuard);
  }, [projectId, trusted, landingOn, mergeOn, tick]);

  useEffect(() => {
    // What main's last look found (it looks after each background fetch); reading it runs no gh call but the sign-in check.
    if (!projectId || !trusted) return;
    return readInto<MainCiInfo>(() => invokeOr('git.mainCi', { projectId }, null), setMainCi);
  }, [projectId, trusted, tick]);

  const stations = useMemo(
    () => (board ? readinessStations({ board, project, settings, projectId, checks, humanPaths, pr, guard, mainCi, pool, readyWorktrees }) : []),
    [board, project, settings, projectId, checks, humanPaths, pr, guard, mainCi, pool, readyWorktrees],
  );
  return { stations, checks, refresh };
}

/** Runs one read and stores its answer (null on failure) unless a newer read replaced it. Returns the cleanup. */
function readInto<T>(read: () => Promise<T | null>, set: (v: T | null) => void): () => void {
  let live = true;
  read().then(
    (v) => live && set(v),
    () => live && set(null),
  );
  return () => {
    live = false;
  };
}

/** A station's line with its `backticked` parts (a command) in the code font; the backticks are not shown. */
function withCode(text: string): ReactNode {
  const parts = text.split('`');
  if (parts.length < 3) return text;
  return parts.map((p, i) =>
    i % 2 === 1 && i < parts.length - 1 ? (
      <code key={i} className="font-mono text-[11.5px] text-ink">
        {p}
      </code>
    ) : (
      // An unpaired last backtick stays as typed.
      (i % 2 === 1 ? '`' : '') + p
    ),
  );
}

/** "Ready: 7 of 9", or undefined while the board can't be read. */
export function readinessLabel(stations: readonly Station[]): string | undefined {
  if (!stations.length) return undefined;
  const { ready, total } = readyCount(stations);
  return `Ready: ${ready} of ${total}`;
}

const STATE_LABEL: Record<StationState, string> = { ready: 'Ready', off: 'Off', missing: 'Missing', waiting: 'Waiting', loading: 'Reading', unknown: 'Not known yet' };
const STATE_STYLE: Record<StationState, { icon: 'check' | 'warning' | 'minimize' | 'more'; className: string }> = {
  ready: { icon: 'check', className: 'text-ok' },
  off: { icon: 'minimize', className: 'text-ink-3' },
  missing: { icon: 'warning', className: 'text-warn' },
  waiting: { icon: 'more', className: 'text-ink-3' },
  loading: { icon: 'more', className: 'text-ink-4' },
  unknown: { icon: 'more', className: 'text-ink-3' },
};

const SETTINGS_FOR: Partial<Record<ReadinessAction['kind'], { section: string; anchor: SettingsAnchor; withProject?: boolean }>> = {
  trust: { section: 'projects', anchor: 'project', withProject: true },
  checks: { section: 'projects', anchor: 'checks', withProject: true },
  setup: { section: 'projects', anchor: 'setup', withProject: true },
  merge: { section: 'projects', anchor: 'landing', withProject: true },
  gate: { section: 'agents', anchor: 'verify' },
  landing: { section: 'projects', anchor: 'landing', withProject: true },
  limits: { section: 'agents', anchor: 'autopilot' },
  accounts: { section: 'agents', anchor: 'autopilot' },
  'human-paths': { section: 'perms', anchor: 'human-paths', withProject: true },
};

/** Each agent CLI's own Settings section (how to install it, its path, its sign-in). */
const CLI_SECTION: Record<AgentProvider, string> = { claude: 'cli', codex: 'codex', antigravity: 'antigravity' };

/**
 * Opens Settings on a block; Back, and Back to the board in Settings › Projects, return to this board with the panel
 * still open (its open state lives in `useReadinessPanel`).
 */
export function openSettingsFor(boardId: string, projectId: string | undefined, kind: ReadinessAction['kind']): boolean {
  const target = SETTINGS_FOR[kind];
  if (!target) return false;
  returnToBoard(boardId);
  navigate('settings', { section: target.section, anchor: target.anchor, ...(target.withProject && projectId ? { projectId } : {}), from: { boardId } });
  return true;
}

/**
 * While one of the project's five parts (its setup list, setup.md) is known not to be done: the way to that list,
 * where they are together. It reads what the list reads, so the two agree; nothing while a part is still read.
 */
function ProjectSetupNote({ project, boardId, checks }: { project: Project; boardId: string; checks: ChecksInfo | null | undefined }) {
  const settings = useSettings((s) => s.settings);
  const { boards, error } = useQueueBoards(project.id);
  const parts = projectParts({ project, checks: checks ?? null, settings, queueBoards: error ? undefined : boards });
  if (!PROJECT_PARTS.some((p) => parts[p] === false)) return null;
  return (
    <div className="px-3.5 py-3 rounded-[10px] border border-line-2 bg-card text-[12.5px] leading-[1.45] text-ink-2" data-testid="project-setup-note">
      <strong className="font-semibold text-ink [overflow-wrap:anywhere]">{project.name} is not fully set up</strong>
      <p className="m-0 mt-1 text-ink-3">Its setup list has what is left in one place.</p>
      <Button
        className="mt-2"
        onClick={() => {
          trackReadinessAction('project-setup');
          openProjectSettings(project.id, 'project-setup', { boardId });
        }}
      >
        Go on with project setup
      </Button>
    </div>
  );
}

export function ReadinessPanel({
  meta,
  stations,
  checks,
  onRefresh,
  onClose,
  onOpenRoles,
  onOpenCard,
}: {
  meta: Pick<ArtifactMeta, 'id' | 'projectId'>;
  stations: readonly Station[];
  /** The project's checks as `useReadiness` read them. */
  checks: ChecksInfo | null | undefined;
  onRefresh: () => void;
  onClose: () => void;
  onOpenRoles: () => void;
  onOpenCard: (cardId: string) => void;
}) {
  const headingId = useId();
  const project = useBoardProject(meta.projectId);
  // Accepted, declined or changed on disk meanwhile: the stations are read again.
  const { busy, accept } = useAcceptChecks(meta.projectId ?? '', onRefresh);
  // Accounts' Choose… opens the pool picker on the station itself, not in Settings.
  const [poolOpen, setPoolOpen] = useState(false);
  const settings = useSettings((s) => s.settings);
  const poolInfo = usePoolInfo();
  const { ready, total } = readyCount(stations);
  const run = async (station: Station, a: ReadinessAction) => {
    trackReadinessAction(station.id);
    if (a.kind === 'roles') return onOpenRoles();
    if (a.kind === 'card') return onOpenCard(a.cardId);
    if (a.kind === 'accounts') return setPoolOpen((o) => !o);
    // The CLI's own sign-in, in the sign-in dialog's terminal (hard rule 2).
    if (a.kind === 'sign-in') return void useTerminals.getState().openSignIn(a.account, a.label, a.provider === 'claude' ? undefined : a.provider);
    if (a.kind === 'cli') {
      returnToBoard(meta.id);
      return navigate('settings', { section: CLI_SECTION[a.provider], from: { boardId: meta.id } });
    }
    if (a.kind === 'accept-checks') {
      if (meta.projectId) await accept(a.hash);
      return;
    }
    openSettingsFor(meta.id, meta.projectId, a.kind);
  };
  const refresh = <IconButton icon="refresh" aria-label="Read the stations again" title="Read again" onClick={onRefresh} />;
  return (
    <ResizableAside panel={PANELS.boardReadiness} aria-labelledby={headingId} sheet={{ open: true, onClose, title: 'Autopilot readiness', actions: refresh }} className="min-h-0 flex flex-col bg-panel border-l border-line box-border" data-testid="readiness-panel">
      {/* A phone has the sheet's own header. */}
      <div className="phone:hidden flex items-center gap-2 px-4 h-11 border-b border-line shrink-0">
        <span id={headingId} className="text-[12px] font-semibold text-ink-3 uppercase tracking-[0.04em]">
          Autopilot readiness
        </span>
        <span className="flex-1" />
        {refresh}
        <IconButton icon="close" aria-label="Close Autopilot readiness" title="Close" onClick={onClose} />
      </div>
      <div className="relative flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-3">
        <p role="status" className="m-0 text-[12.5px] text-ink-2 leading-[1.45]">
          <strong className="font-semibold text-ink">
            Ready: {ready} of {total}
          </strong>
          {ready === total ? '. Every station is set.' : '. Each station below says what is missing and opens the place that fixes it.'}
        </p>
        {project && <ProjectSetupNote project={project} boardId={meta.id} checks={checks} />}
        <ol className="list-none m-0 p-0 flex flex-col" aria-label="Stations">
          {stations.map((s, i) => {
            const st = STATE_STYLE[s.state];
            const actions = [s.action, s.also].filter((a): a is StationAction => !!a);
            return (
              <li key={s.id} className="flex gap-2.5 py-2.5 border-b border-line-6 last:border-b-0" data-station={s.id} data-state={s.state}>
                <span className={cn('mt-[2px] shrink-0', st.className)} aria-hidden>
                  <Icon name={st.icon} size={14} />
                </span>
                <div className="flex-1 min-w-0 flex flex-col gap-[3px]">
                  <span className="flex items-baseline gap-2">
                    <span className="text-[13px] font-semibold text-ink">
                      <span className="sr-only">{`${i + 1}. `}</span>
                      {s.name}
                    </span>
                    <span className={cn('text-[11px]', s.state === 'missing' ? 'text-warn' : 'text-ink-3')}>{STATE_LABEL[s.state]}</span>
                  </span>
                  <span className="text-[12px] text-ink-2 leading-[1.45] break-words">{withCode(s.text)}</span>
                  {s.detail && <span className="text-[12px] text-ink-3 leading-[1.45]">{s.detail}</span>}
                  {s.hint && <span className="text-[12px] text-ink-3 leading-[1.45]">{s.hint}</span>}
                  {actions.length > 0 && (
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-0.5">
                      {actions.map((a) => (
                        <button
                          key={a.do.kind}
                          type="button"
                          disabled={busy && a.do.kind === 'accept-checks'}
                          onClick={() => void run(s, a.do)}
                          {...(a.do.kind === 'accounts' ? { 'aria-expanded': poolOpen, 'aria-controls': `${headingId}-pool` } : {})}
                          className="touch:min-h-11 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px] text-left disabled:opacity-50"
                        >
                          {a.do.kind === 'accounts' && poolOpen ? 'Done' : a.label}
                        </button>
                      ))}
                    </span>
                  )}
                  {actions.some((a) => a.do.kind === 'accounts') && poolOpen && settings && (
                    <div id={`${headingId}-pool`} className="mt-1.5 p-3 rounded-lg border border-line bg-card flex flex-col gap-3">
                      <AutopilotPoolPicker settings={settings} info={poolInfo} />
                      <button
                        type="button"
                        onClick={() => openSettingsFor(meta.id, meta.projectId, 'accounts')}
                        className="self-start touch:min-h-11 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px]"
                      >
                        Edit in Settings
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="m-0 text-[11.5px] text-ink-3 leading-[1.45]">
          Settings open on the right block; Back returns here. Off stations are optional: you do that step by hand.
        </p>
      </div>
    </ResizableAside>
  );
}
