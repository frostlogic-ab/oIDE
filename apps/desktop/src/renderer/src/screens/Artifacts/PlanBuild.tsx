/**
 * A design's Plan the build… (screen-artifacts.md › Plan the build): one click from a design to the
 * Plan with an agent dialog of a board of the design's project, with the design as an Artifact context
 * chip and a goal to build it filled in (both editable). Changes since (Board/designSince.ts) starts at
 * the version the design was last planned from, so planning it again plans only what changed; the goal
 * then reads "Update the build of the design … to its v<to>" until the person edits it. The planning agent's brief asks it to link the
 * design on every card that builds part of it (`boardPlanBrief`), so the builders get it as context.
 *
 * In the open view's header (and its More actions) and in the details pane. A board select when the
 * project has several boards (the most recently changed first); disabled with the reason when the design
 * has no project or the project has no board, and then New board creates one and opens the dialog on it.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { parseBoard, type AgentSummary, type ArtifactMeta, type ContextChip, type KanbanBoard } from '@oide/protocol';
import { Button, Select } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { projectName, useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { toast } from '../../stores/ui';
import { PlanDialog } from './Board/PlanDialog';
import { useArtifactFeedback } from './feedbackStore';

/**
 * The goal Plan the build… opens with: build the whole design, or (with a Changes since version, from
 * < to) update the build to the design's current version.
 */
export function planBuildGoal(title: string, since?: { from: number; to: number }): string {
  if (since && since.from < since.to)
    return `Update the build of the design ${title} to its v${since.to}: plan every change since v${since.from} into cards, each linking the design.`;
  return `Build the design ${title} in this project: split it into cards a builder can finish, each linking the design.`;
}

/** The dialog's goal for a design's Changes since (`PlanDialog.designGoal`). */
const designGoal = (d: { title: string; version: number; since: number | null }) =>
  planBuildGoal(d.title, d.since === null ? undefined : { from: d.since, to: d.version });

/** The title of the board New board creates. */
export const PLAN_BUILD_NEW_BOARD = 'Backlog';

export interface PlanBuild {
  /** False for anything but a design: no Plan the build… at all. */
  available: boolean;
  /** Why it can't run, or undefined when it can. */
  blocked?: string;
  /** The project's boards are still being read (the reason is not worth showing yet). */
  loading: boolean;
  /** The project has no board: offer New board. */
  canCreateBoard: boolean;
  creating: boolean;
  /** Open the dialog (on the most recently changed board). */
  open: () => void;
  /** Create a board in the design's project and open the dialog on it. */
  createBoard: () => void;
  /** The dialog, when open: render it once. */
  dialog: ReactNode;
}

/** The boards of `projectId`, most recently changed first (null until main answers). */
function useProjectBoards(projectId: string | undefined, on: boolean): [ArtifactMeta[] | null, () => Promise<void>] {
  const [boards, setBoards] = useState<ArtifactMeta[] | null>(null);
  const load = useCallback(async () => {
    if (!on || !projectId) return setBoards([]);
    const list = await invokeOr('artifacts.list', { projectId, kind: 'board' }, [] as ArtifactMeta[]);
    setBoards(list.filter((a) => a.kind === 'board' && a.projectId === projectId && !a.brokenImport).sort((a, b) => b.updatedAt - a.updatedAt));
  }, [projectId, on]);
  useEffect(() => {
    if (!on) return;
    void load();
    // A board created, renamed or deleted anywhere.
    return oide.on('artifacts.changed', (e) => {
      if (e.change !== 'approval') void load();
    });
  }, [load, on]);
  return [boards, load];
}

export function usePlanBuild(meta: ArtifactMeta): PlanBuild {
  const available = meta.kind === 'design';
  const projects = useProjects((s) => s.list);
  const [boards, reload] = useProjectBoards(meta.projectId, available);
  const [openOn, setOpenOn] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const project = meta.projectId ? projectName(projects, meta.projectId) : '';

  const blocked = !available
    ? undefined
    : !meta.projectId
      ? 'This design belongs to no project, so there is no code to build it in. Plan the build needs a design in a project.'
      : boards === null
        ? "Looking for the project's boards…"
        : boards.length === 0
          ? `${project} has no kanban board to plan on. Create one with New board.`
          : undefined;

  const open = () => {
    if (!blocked && boards?.[0]) setOpenOn(boards[0].id);
  };

  const createBoard = () => {
    if (!meta.projectId || creating) return;
    setCreating(true);
    void oide
      .invoke('artifacts.create', { title: PLAN_BUILD_NEW_BOARD, kind: 'board', projectId: meta.projectId, location: 'repo' })
      .then(async (board) => {
        await reload();
        toast(`Created the board ${board.title} in ${project}.`, 'success');
        setOpenOn(board.id);
      })
      .catch((err) => toast(ipcErrorMessage(err), 'error'))
      .finally(() => setCreating(false));
  };

  const dialog =
    available && openOn && boards ? (
      <PlanBuildDialog design={meta} boards={boards} initialBoardId={openOn} onClose={() => setOpenOn(null)} />
    ) : null;

  return { available, blocked, loading: available && !!meta.projectId && boards === null, canCreateBoard: available && !!meta.projectId && boards?.length === 0, creating, open, createBoard, dialog };
}

/**
 * The board's Plan with an agent dialog, opened from a design. Reads the chosen board (it may have
 * changed since the list came) and keeps the goal and context the person edited when they pick another.
 */
function PlanBuildDialog({ design, boards, initialBoardId, onClose }: { design: ArtifactMeta; boards: ArtifactMeta[]; initialBoardId: string; onClose: () => void }) {
  const [boardId, setBoardId] = useState(initialBoardId);
  const [loaded, setLoaded] = useState<{ meta: ArtifactMeta; board: KanbanBoard } | null>(null);
  const [goal] = useState(() => planBuildGoal(design.title));
  // The goal follows Changes since (the default: the version the design was last planned from) until edited.
  const [context] = useState<ContextChip[]>(() => [{ kind: 'artifact', id: design.id, title: design.title }]);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let live = true;
    oide
      .invoke('artifacts.get', { id: boardId })
      .then((d) => {
        if (live) setLoaded({ meta: d.meta, board: parseBoard(d.content) });
      })
      .catch((err) => {
        if (!live) return;
        toast(`Can't read the board: ${ipcErrorMessage(err)}`, 'error');
        close.current();
      });
    return () => {
      live = false;
    };
  }, [boardId]);

  if (!loaded) return null;

  const onStarted = (agent: AgentSummary, alongside: readonly AgentSummary[]) => {
    const boardMeta = loaded.meta;
    onClose();
    // The planning agent is one of the board's conversations: the board opens with its Agent panel on it.
    useAgents.getState().applySummary(agent);
    useArtifactFeedback.getState().selectConversation(boardMeta.id, agent.id);
    useArtifactFeedback.getState().setPanelOpen(true);
    navigate('artifacts', { artifactId: boardMeta.id, open: true });
    toast(
      `The planning agent is reading the project. Its cards appear on ${boardMeta.title} as it adds them, each linking ${design.title}.${alongside.length ? ' Your other conversations on the board keep going.' : ''}`,
      'success',
    );
  };

  const boardField =
    boards.length > 1 ? (
      <Select
        label="Board"
        value={boardId}
        options={boards.map((b) => ({ value: b.id, label: b.title }))}
        hint="The board the cards go to."
        onChange={(e) => setBoardId(e.target.value)}
      />
    ) : (
      <p className="m-0 text-[12.5px] text-ink-3">
        Board: <strong className="text-ink-2 font-semibold">{loaded.meta.title}</strong>
      </p>
    );

  return (
    <PlanDialog
      meta={loaded.meta}
      board={loaded.board}
      source="design"
      initialGoal={goal}
      designGoal={designGoal}
      initialContext={context}
      boardField={boardField}
      onClose={onClose}
      onStarted={onStarted}
    />
  );
}

/** The details pane's Plan the build… with its reason (and New board) when it can't run. */
export function PlanBuildSection({ plan }: { plan: PlanBuild }) {
  if (!plan.available) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-2 flex-wrap items-center">
        <Button size={32} icon="agents" className="rounded-md" onClick={plan.open} disabled={plan.blocked !== undefined} title={plan.blocked}>
          Plan the build…
        </Button>
        {plan.canCreateBoard && (
          <Button size={32} className="rounded-md" onClick={plan.createBoard} disabled={plan.creating}>
            {plan.creating ? 'Creating…' : 'New board'}
          </Button>
        )}
      </div>
      {plan.blocked && !plan.loading && <span className="text-[12px] text-ink-3">{plan.blocked}</span>}
      {plan.dialog}
    </div>
  );
}
