/**
 * A design's Plan the build… (screen-artifacts.md › Plan the build): one click from a design to the
 * Plan with an agent dialog of a board of the design's project, with the design as an Artifact context
 * chip and a goal to build it filled in (both editable). The planning agent's brief asks it to link the
 * design on every card that builds part of it (`boardPlanBrief`), so the builders get it as context.
 *
 * In the open view's header (and its More actions) and in the details pane. A board select when the
 * project has several boards (the most recently changed first); disabled with the reason when the design
 * has no project or the project has no board, and then New board creates one and opens the dialog on it.
 *
 * The planner reads the saved design, so unsaved edits come first: in the open view the button becomes
 * Save and plan… (it saves, then opens the dialog); in the details pane it is off with the reason.
 *
 * A design already on cards (its "On cards") says so in the dialog: "Already on N cards", with Plan only
 * what's not covered (the default: main lists those cards in the planner's brief), Plan the whole design
 * again, or Open the board, so a second run does not duplicate the cards.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { parseBoard, type AgentSummary, type ArtifactMeta, type ContextChip, type DesignCardLink, type KanbanBoard } from '@oide/protocol';
import { Button, Select } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { projectName, useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { toast } from '../../stores/ui';
import { PlanDialog } from './Board/PlanDialog';
import { designCardsProgress, useDesignCardList } from './DesignCards';
import { hasDesignEdits, useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';

/** The goal Plan the build… opens with. */
export function planBuildGoal(title: string): string {
  return `Build the design ${title} in this project: split it into cards a builder can finish, each linking the design.`;
}

/** The goal of "Plan only what's not covered" (main lists the `count` cards in the planner's brief). */
export function planMissingGoal(title: string, count: number): string {
  const cards = count === 1 ? 'one card' : `${count} cards`;
  return `Build what the design ${title} still needs in this project. It is already on ${cards} (listed for you below): plan only what they don't cover, each new card linking the design.`;
}

/** Why Plan the build waits for a save: the planner reads the saved version. */
export const PLAN_BUILD_SAVE_FIRST = 'Save the design first: the planner reads the saved version.';

/** The open view's unsaved edits, so Plan the build can save them first (Save and plan…). */
export interface PlanBuildEdits {
  /** Edits to the entry, another file or in the Design panel that are not saved. */
  unsaved: boolean;
  /** False while saving can't run as is (a conflict to settle first). */
  canSave: boolean;
  /** Save them (the open view's Save). */
  save: () => Promise<void>;
}

/** The title of the board New board creates. */
export const PLAN_BUILD_NEW_BOARD = 'Backlog';

export interface PlanBuild {
  /** False for anything but a design: no Plan the build… at all. */
  available: boolean;
  /** Why it can't run, or undefined when it can. */
  blocked?: string;
  /** The button's label: Plan the build…, or Save and plan… with unsaved edits in the open view. */
  label: string;
  /** The button's tooltip: why it can't run, or that it saves first. */
  hint?: string;
  /** The project's boards are still being read (the reason is not worth showing yet). */
  loading: boolean;
  /** The project has no board: offer New board. */
  canCreateBoard: boolean;
  creating: boolean;
  /** Open the dialog (on the most recently changed board); saves the open view's edits first. */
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

/**
 * `edits`: the open view's unsaved edits (Save and plan…). Without it (the details pane), a draft or
 * Design panel edits kept for the design turn Plan the build off with the reason.
 */
export function usePlanBuild(meta: ArtifactMeta, edits?: PlanBuildEdits): PlanBuild {
  const available = meta.kind === 'design';
  const projects = useProjects((s) => s.list);
  const [boards, reload] = useProjectBoards(meta.projectId, available);
  const cards = useDesignCardList(available ? meta : { id: meta.id, kind: meta.kind === 'whiteboard' ? 'doc' : meta.kind });
  const [openOn, setOpenOn] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [openAfterSave, setOpenAfterSave] = useState(false);
  const kept = useArtifactDrafts((s) => !!s.drafts[meta.id] || hasDesignEdits(s, meta.id));
  const unsaved = available && (edits ? edits.unsaved : kept);
  const project = meta.projectId ? projectName(projects, meta.projectId) : '';

  const reason = !available
    ? undefined
    : !meta.projectId
      ? 'This design belongs to no project, so there is no code to build it in. Plan the build needs a design in a project.'
      : boards === null
        ? "Looking for the project's boards…"
        : boards.length === 0
          ? `${project} has no kanban board to plan on. Create one with New board.`
          : undefined;
  // Unsaved edits: the open view saves them first; elsewhere (or with a conflict to settle) it waits.
  const blocked =
    reason ??
    (!unsaved
      ? undefined
      : !edits
        ? `${PLAN_BUILD_SAVE_FIRST} Open it to save or discard your edits.`
        : !edits.canSave
          ? `${PLAN_BUILD_SAVE_FIRST} Settle the newer version first (Keep mine or Use theirs).`
          : saving
            ? 'Saving the design…'
            : undefined);
  const saveFirst = !blocked && unsaved && !!edits;
  const hint = blocked ?? (saveFirst ? `${PLAN_BUILD_SAVE_FIRST} Save and plan saves your edits, then opens the plan.` : undefined);

  const open = () => {
    if (blocked || !boards?.[0]) return;
    if (!saveFirst) return setOpenOn(boards[0].id);
    setSaving(true);
    void edits!
      .save()
      .then(() => setOpenAfterSave(true))
      .finally(() => setSaving(false));
  };
  // After Save and plan's save: open on the newest board once nothing is unsaved (a failed save shows its error).
  useEffect(() => {
    if (!openAfterSave) return;
    setOpenAfterSave(false);
    if (!unsaved && boards?.[0]) setOpenOn(boards[0].id);
  }, [openAfterSave, unsaved, boards]);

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
    available && openOn && boards && cards ? (
      <PlanBuildDialog design={meta} boards={boards} cards={cards} initialBoardId={openOn} onClose={() => setOpenOn(null)} />
    ) : null;

  return {
    available,
    blocked,
    label: saving ? 'Saving…' : saveFirst ? 'Save and plan…' : 'Plan the build…',
    ...(hint ? { hint } : {}),
    loading: available && !!meta.projectId && boards === null,
    canCreateBoard: available && !!meta.projectId && boards?.length === 0,
    creating,
    open,
    createBoard,
    dialog,
  };
}

type Covered = 'missing' | 'all';

/**
 * The board's Plan with an agent dialog, opened from a design. Reads the chosen board (it may have
 * changed since the list came) and keeps the goal and context the person edited when they pick another.
 * `cards`: the cards that already link the design; with any, it opens on Plan only what's not covered.
 */
function PlanBuildDialog({
  design,
  boards,
  cards,
  initialBoardId,
  onClose,
}: {
  design: ArtifactMeta;
  boards: ArtifactMeta[];
  cards: readonly DesignCardLink[];
  initialBoardId: string;
  onClose: () => void;
}) {
  const [boardId, setBoardId] = useState(initialBoardId);
  const [loaded, setLoaded] = useState<{ meta: ArtifactMeta; board: KanbanBoard } | null>(null);
  const [covered, setCovered] = useState<Covered | undefined>(() => (cards.length ? 'missing' : undefined));
  const [goal] = useState(() => (cards.length ? planMissingGoal(design.title, cards.length) : planBuildGoal(design.title)));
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

  const notice = (setGoal: (goal: string) => void) =>
    covered && (
      <AlreadyOnCards
        cards={cards}
        covered={covered}
        onCovered={(c) => {
          setCovered(c);
          setGoal(c === 'missing' ? planMissingGoal(design.title, cards.length) : planBuildGoal(design.title));
        }}
        onOpenBoard={(id) => {
          onClose();
          navigate('artifacts', { artifactId: id, open: true });
        }}
      />
    );

  return (
    <PlanDialog
      meta={loaded.meta}
      board={loaded.board}
      source="design"
      initialGoal={goal}
      initialContext={context}
      boardField={boardField}
      notice={notice}
      {...(covered ? { covered } : {})}
      onClose={onClose}
      onStarted={onStarted}
    />
  );
}

/** The board most of the design's cards are on (the first one's on a tie). */
function mainBoard(cards: readonly DesignCardLink[]): DesignCardLink | undefined {
  const count = new Map<string, number>();
  for (const c of cards) count.set(c.boardId, (count.get(c.boardId) ?? 0) + 1);
  return [...cards].sort((a, b) => (count.get(b.boardId) ?? 0) - (count.get(a.boardId) ?? 0))[0];
}

/**
 * "Already on N cards (3 of 7 done)": planning the whole design again would duplicate them. Plan only
 * what's not covered (the goal says so and main lists the cards in the brief), plan everything again,
 * or Open the board instead.
 */
function AlreadyOnCards({
  cards,
  covered,
  onCovered,
  onOpenBoard,
}: {
  cards: readonly DesignCardLink[];
  covered: Covered;
  onCovered: (c: Covered) => void;
  onOpenBoard: (boardId: string) => void;
}) {
  const board = mainBoard(cards);
  const n = cards.length === 1 ? 'one card' : `${cards.length} cards`;
  const options: Array<{ v: Covered; label: string; desc: string }> = [
    { v: 'missing', label: "Plan only what's not covered", desc: 'The planner gets the existing cards and adds only what they miss.' },
    { v: 'all', label: 'Plan the whole design again', desc: 'A fresh plan; it may repeat the cards already there.' },
  ];
  return (
    <div role="group" aria-labelledby="plan-build-covered" className="flex flex-col gap-2 rounded-md border border-line-2 bg-card px-3 py-2.5">
      <div className="flex items-start gap-3">
        <p id="plan-build-covered" className="m-0 flex-1 text-[12.5px] text-ink-2">
          <strong className="font-semibold text-warn">Already on {n}</strong> ({designCardsProgress(cards)}
          {board ? <>, on {board.boardTitle}</> : null}). Planning all of it again adds cards that repeat them.
        </p>
        {board && (
          <Button size={28} className="shrink-0 rounded-md" onClick={() => onOpenBoard(board.boardId)}>
            Open the board
          </Button>
        )}
      </div>
      <fieldset className="m-0 p-0 border-0 flex flex-col gap-1.5">
        <legend className="sr-only">What to plan</legend>
        {options.map((o) => (
          <label key={o.v} className="flex items-start gap-2 text-[12.5px] cursor-pointer">
            <input type="radio" name="plan-build-covered" value={o.v} checked={covered === o.v} onChange={() => onCovered(o.v)} className="accent-accent mt-[3px]" />
            <span className="flex flex-col gap-0.5">
              <span className="text-ink">{o.label}</span>
              <span className="text-[12px] text-ink-3">{o.desc}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** The details pane's Plan the build… with its reason (and New board) when it can't run. */
export function PlanBuildSection({ plan }: { plan: PlanBuild }) {
  if (!plan.available) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-2 flex-wrap items-center">
        <Button size={32} icon="agents" className="rounded-md" onClick={plan.open} disabled={plan.blocked !== undefined} title={plan.hint}>
          {plan.label}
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
