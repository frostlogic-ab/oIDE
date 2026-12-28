/**
 * A research record's hand-over (research.md › Hand-over, screen-artifacts.md › Research records): one step from
 * the record to the work it calls for, the record handed to the agent that does it, as a design's Plan the
 * build… hands a design to the planner (PlanBuild.tsx).
 *
 * - **Plan cards…**: a board's Plan with an agent dialog (Board/PlanDialog.tsx) on a board of the record's
 *   project (a Board select with several, the most recently changed first, the board the research was started
 *   on preselected), with the record as an Artifact context chip and `researchPlanGoal` as the goal, both
 *   editable; `source: 'research'`. No board: New board. No project: off, with the reason.
 * - **Create design…** / **Write doc…**: a small dialog (the title; Personal or the repository; for a doc its
 *   Type), then `artifacts.create { from: 'research' }` filed in the record's folder, then
 *   `artifacts.startAgent` with `researchDesignBrief` / `researchDocBrief` and the record in its context; the
 *   new artifact opens on its Agent panel.
 *
 * The agents read the saved record, so unsaved edits come first: in the open view each action becomes
 * "Save and …" (it saves, then goes on; a failed save opens nothing); in the details pane, or with a newer
 * version to settle, they are off with the reason. While the research agent is on a turn, or the record is
 * still its skeleton (version 1), the dialogs say so in one line without blocking.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  parseBoard,
  researchDesignBrief,
  researchDocBrief,
  researchPlanGoal,
  type AgentStatus,
  type AgentSummary,
  type ArtifactMeta,
  type ContextChip,
  type KanbanBoard,
  type ResearchDocType,
} from '@oide/protocol';
import { Button, Dialog, Select, TextField } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { projectName, useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { toast } from '../../../stores/ui';
import { PlanDialog } from '../Board/PlanDialog';
import { LocationField } from '../Dialogs';
import { useArtifactDrafts } from '../draftStore';
import { useArtifactFeedback } from '../feedbackStore';
import { validateTitle } from '../model';
import { openArtifactAgent } from '../openArtifactAgent';
import { PLAN_BUILD_NEW_BOARD, useProjectBoards, type PlanBuildEdits } from '../PlanBuild';

/** Why the hand-over waits for a save: the agents read the saved version. */
export const RESEARCH_SAVE_FIRST = 'Save the record first: the agents read the saved version.';
/** The dialogs' line while the research agent is on a turn. */
export const RESEARCH_STILL_WRITING = 'The research agent is still writing: the record may change.';
/** The dialogs' line while the record is only its skeleton (version 1). */
export const RESEARCH_STILL_EMPTY = 'The record is still empty.';

/** Write doc…'s Type select, in order. */
export const RESEARCH_DOC_TYPES: ReadonlyArray<{ value: ResearchDocType; label: string }> = [
  { value: 'spec', label: 'Spec' },
  { value: 'prd', label: 'PRD' },
  { value: 'adr', label: 'ADR draft' },
  { value: 'summary', label: 'Summary' },
];

/** The title Create design… / Write doc… opens with. */
export function researchHandoffTitle(recordTitle: string, kind: 'design' | 'doc', docType: ResearchDocType = 'spec'): string {
  const what = kind === 'design' ? 'design' : RESEARCH_DOC_TYPES.find((t) => t.value === docType)!.label;
  return `${recordTitle} ${what}`;
}

/** The statuses of a conversation that is on a turn (it may still write the record). */
const ON_A_TURN: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission', 'has-question']);

type Action = 'plan' | 'design' | 'doc';

export interface HandoffAction {
  label: string;
  /** Why it can't run, or undefined when it can. */
  blocked?: string;
  /** The tooltip: why it can't run, or that it saves first. */
  hint?: string;
  open: () => void;
}

export interface ResearchHandoff {
  /** False for anything but a research record: no hand-over at all. */
  available: boolean;
  plan: HandoffAction & {
    /** The project's boards are still being read (the reason is not worth showing yet). */
    loading: boolean;
    /** The project has no board: offer New board. */
    canCreateBoard: boolean;
    creating: boolean;
    createBlocked?: string;
    createHint?: string;
    createBoard: () => void;
  };
  design: HandoffAction;
  doc: HandoffAction;
  /** The open dialog, if any: render it once. */
  dialog: ReactNode;
}

/**
 * `edits`: the open view's unsaved edits (Save and …). Without it (the details pane), a draft kept for the
 * record turns the hand-over off with the reason.
 */
export function useResearchHandoff(meta: ArtifactMeta, edits?: PlanBuildEdits): ResearchHandoff {
  const available = meta.kind === 'doc' && !!meta.research;
  const projects = useProjects((s) => s.list);
  const [boards, reload] = useProjectBoards(meta.projectId, available);
  const [opened, setOpened] = useState<{ action: Action; boardId?: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState<Action | 'create' | null>(null);
  const [afterSave, setAfterSave] = useState<Action | 'create' | null>(null);
  const kept = useArtifactDrafts((s) => !!s.drafts[meta.id]);
  const writing = useAgents((s) => Object.values(s.byId).some((a) => a.artifactId === meta.id && a.purpose === 'research' && !a.archived && ON_A_TURN.has(a.status)));
  const unsaved = available && (edits ? edits.unsaved : kept);
  const project = meta.projectId ? projectName(projects, meta.projectId) : '';

  const saveBlocked = !unsaved
    ? undefined
    : !edits
      ? `${RESEARCH_SAVE_FIRST} Open it to save or discard your edits.`
      : !edits.canSave
        ? `${RESEARCH_SAVE_FIRST} Settle the newer version first (Keep mine or Use theirs).`
        : saving
          ? 'Saving the record…'
          : undefined;
  const saveFirst = !saveBlocked && unsaved && !!edits;
  const planReason = !meta.projectId
    ? 'This research record belongs to no project, so there is no board to plan on. Plan cards needs a record in a project.'
    : boards === null
      ? "Looking for the project's boards…"
      : boards.length === 0
        ? `${project} has no kanban board to plan on. Create one with New board.`
        : undefined;

  /** The board Plan cards… opens on: the one the research was started on, else the most recently changed. */
  const firstBoard = () => boards?.find((b) => b.id === meta.research?.from) ?? boards?.[0];

  const go = (action: Action) => {
    if (action === 'plan') {
      const b = firstBoard();
      if (b) setOpened({ action, boardId: b.id });
    } else setOpened({ action });
  };

  const saveThen = (then: Action | 'create') => {
    setSaving(then);
    void edits!
      .save()
      .then(() => setAfterSave(then))
      .finally(() => setSaving(null));
  };

  const create = () => {
    if (!meta.projectId) return;
    setCreating(true);
    void oide
      .invoke('artifacts.create', { title: PLAN_BUILD_NEW_BOARD, kind: 'board', projectId: meta.projectId, location: 'repo' })
      .then(async (board) => {
        await reload();
        toast(`Created the board ${board.title} in ${project}.`, 'success');
        setOpened({ action: 'plan', boardId: board.id });
      })
      .catch((err) => toast(ipcErrorMessage(err), 'error'))
      .finally(() => setCreating(false));
  };

  // After the save: go on once nothing is unsaved (a failed save shows its error and opens nothing).
  useEffect(() => {
    if (!afterSave) return;
    setAfterSave(null);
    if (unsaved) return;
    if (afterSave === 'create') create();
    else go(afterSave);
    // `create` and `go` are rebuilt every render; this runs once per save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [afterSave, unsaved, boards]);

  const action = (which: Action, idle: string, saveLabel: string, reason?: string): HandoffAction => {
    const blocked = reason ?? saveBlocked;
    const hint = blocked ?? (saveFirst ? `${RESEARCH_SAVE_FIRST} ${saveLabel} saves your edits, then goes on.` : undefined);
    return {
      label: saving === which ? 'Saving…' : saveFirst ? `${saveLabel}…` : idle,
      ...(blocked ? { blocked } : {}),
      ...(hint ? { hint } : {}),
      open: () => {
        if (blocked || !available) return;
        if (saveFirst) return saveThen(which);
        go(which);
      },
    };
  };

  const createHint = saveBlocked ?? (saveFirst ? `${RESEARCH_SAVE_FIRST} New board saves your edits, then creates the board and opens the plan.` : undefined);
  const note = writing ? RESEARCH_STILL_WRITING : meta.version <= 1 ? RESEARCH_STILL_EMPTY : undefined;
  const close = () => setOpened(null);

  const dialog = !available || !opened ? null : opened.action === 'plan' ? (
    boards && opened.boardId ? <ResearchPlanDialog record={meta} boards={boards} initialBoardId={opened.boardId} note={note} onClose={close} /> : null
  ) : (
    <ResearchCreateDialog record={meta} kind={opened.action} note={note} onClose={close} />
  );

  return {
    available,
    plan: {
      ...action('plan', 'Plan cards…', 'Save and plan cards', planReason),
      loading: available && !!meta.projectId && boards === null,
      canCreateBoard: available && !!meta.projectId && boards?.length === 0,
      creating,
      ...(saveBlocked ? { createBlocked: saveBlocked } : {}),
      ...(createHint ? { createHint } : {}),
      createBoard: () => {
        if (!meta.projectId || creating || saveBlocked) return;
        if (saveFirst) return saveThen('create');
        create();
      },
    },
    design: action('design', 'Create design…', 'Save and create design'),
    doc: action('doc', 'Write doc…', 'Save and write doc'),
    dialog,
  };
}

/** The dialogs' one line on a record that may still change (never blocks). */
function RecordNote({ note }: { note?: string | undefined }) {
  if (!note) return null;
  return (
    <p role="status" className="m-0 text-[12.5px] text-warn">
      {note}
    </p>
  );
}

/**
 * Plan with an agent on a board of the record's project, the record as context. Reads the chosen board (it
 * may have changed since the list came); a picked board that can't be read leaves the dialog on the one
 * already read, with the reason.
 */
function ResearchPlanDialog({ record, boards, initialBoardId, note, onClose }: { record: ArtifactMeta; boards: ArtifactMeta[]; initialBoardId: string; note?: string | undefined; onClose: () => void }) {
  const [boardId, setBoardId] = useState(initialBoardId);
  const [loaded, setLoaded] = useState<{ meta: ArtifactMeta; board: KanbanBoard } | null>(null);
  const [boardError, setBoardError] = useState<{ id: string; message: string } | null>(null);
  const [context] = useState<ContextChip[]>(() => [{ kind: 'artifact', id: record.id, title: record.title }]);
  const close = useRef(onClose);
  close.current = onClose;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;

  useEffect(() => {
    if (loadedRef.current?.meta.id === boardId) return;
    let live = true;
    oide
      .invoke('artifacts.get', { id: boardId })
      .then((d) => {
        if (live) setLoaded({ meta: d.meta, board: parseBoard(d.content) });
      })
      .catch((err) => {
        if (!live) return;
        const previous = loadedRef.current;
        if (!previous) {
          toast(`Can't read the board: ${ipcErrorMessage(err)}`, 'error');
          close.current();
          return;
        }
        setBoardError({ id: boardId, message: ipcErrorMessage(err) });
        setBoardId(previous.meta.id);
      });
    return () => {
      live = false;
    };
  }, [boardId]);

  if (!loaded) return null;
  const boardLoading = loaded.meta.id !== boardId;

  const onStarted = (agent: AgentSummary, alongside: readonly AgentSummary[]) => {
    const boardMeta = loaded.meta;
    onClose();
    // The planning agent is one of the board's conversations: the board opens with its Agent panel on it.
    useAgents.getState().applySummary(agent);
    useArtifactFeedback.getState().selectConversation(boardMeta.id, agent.id);
    useArtifactFeedback.getState().setPanelOpen(boardMeta.id, true);
    navigate('artifacts', { artifactId: boardMeta.id, open: true });
    toast(
      `The planning agent is reading ${record.title} and the project. Its cards appear on ${boardMeta.title} as it adds them.${alongside.length ? ' Your other conversations on the board keep going.' : ''}`,
      'success',
    );
  };

  const failedTitle = boardError && (boards.find((b) => b.id === boardError.id)?.title ?? 'that board');
  const boardField =
    boards.length > 1 ? (
      <Select
        label="Board"
        value={boardId}
        options={boards.map((b) => ({ value: b.id, label: b.title }))}
        hint={<span aria-live="polite">{boardLoading ? 'Reading the board…' : 'The board the cards go to.'}</span>}
        {...(boardError && !boardLoading
          ? { error: <span role="alert">{`Can't read ${failedTitle}: ${boardError.message}. The cards go to ${loaded.meta.title}.`}</span> }
          : {})}
        onChange={(e) => {
          setBoardError(null);
          setBoardId(e.target.value);
        }}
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
      source="research"
      initialGoal={researchPlanGoal({ title: record.title })}
      initialContext={context}
      boardField={boardField}
      boardLoading={boardLoading}
      notice={() => <RecordNote note={note} />}
      onClose={onClose}
      onStarted={onStarted}
    />
  );
}

/**
 * Create design… / Write doc…: the new artifact's title, where it lives and (a doc) its type; Create makes it
 * in the record's folder and starts its agent with the record in context, then opens it on its Agent panel.
 */
function ResearchCreateDialog({ record, kind, note, onClose }: { record: ArtifactMeta; kind: 'design' | 'doc'; note?: string | undefined; onClose: () => void }) {
  const [docType, setDocType] = useState<ResearchDocType>('spec');
  const [typed, setTyped] = useState<string | null>(null);
  const title = typed ?? researchHandoffTitle(record.title, kind, docType);
  const [location, setLocation] = useState<'repo' | 'app-data'>(record.projectId ? record.location : 'app-data');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const what = kind === 'design' ? 'design' : 'doc';

  const submit = async () => {
    if (busy) return;
    const checked = validateTitle(title);
    if ('error' in checked) return setError(checked.error);
    setBusy(true);
    setError(null);
    let created: ArtifactMeta;
    try {
      created = await oide.invoke('artifacts.create', {
        title: checked.title,
        kind,
        ...(record.projectId ? { projectId: record.projectId } : {}),
        location: record.projectId ? location : 'app-data',
        from: 'research',
      });
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
      return;
    }
    // Filed next to the record: the folder it sits in (none at the root).
    const folders = await invokeOr('artifacts.folders', {}, null);
    const folderId = folders?.placement[record.id];
    if (folderId) await oide.invoke('artifacts.place', { ids: [created.id], folderId }).catch(() => undefined);
    const text = kind === 'design' ? researchDesignBrief({ id: record.id, title: record.title }) : researchDocBrief({ id: record.id, title: record.title, docType });
    let agent: AgentSummary | null = null;
    try {
      agent = await oide.invoke('artifacts.startAgent', {
        id: created.id,
        ...(record.projectId ? { projectId: record.projectId } : {}),
        text,
        context: [{ kind: 'artifact', id: record.id, title: record.title }],
      });
      useAgents.getState().applySummary(agent);
      toast(`Created ${created.title}. Its agent is reading ${record.title}.`, 'success');
    } catch (err) {
      toast(`Created ${created.title}, but its agent couldn't start: ${ipcErrorMessage(err)}`, 'error');
    }
    onClose();
    openArtifactAgent(created.id, agent?.id);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={kind === 'design' ? 'Create a design from the research' : 'Write a doc from the research'}
      width={480}
      position="top"
      initialFocus={titleRef}
      description={
        <>
          A new {what} whose agent reads <strong className="text-ink-2 font-semibold">{record.title}</strong> and{' '}
          {kind === 'design' ? 'designs what it recommends.' : 'writes it up.'}
        </>
      }
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Creating…' : kind === 'design' ? 'Create design' : 'Write doc'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5 px-5 pt-4 pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField ref={titleRef} label="Title" value={title} maxLength={200} onChange={(e) => setTyped(e.target.value)} />
        {kind === 'doc' && (
          <Select label="Type" value={docType} options={RESEARCH_DOC_TYPES} onChange={(e) => setDocType(e.target.value as ResearchDocType)} />
        )}
        <LocationField value={record.projectId ? location : 'app-data'} onChange={setLocation} hasProject={!!record.projectId} />
        <RecordNote note={note} />
        {error && (
          <p role="alert" className="m-0 text-[12.5px] text-bad">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** The details pane's three hand-over buttons, with Plan cards' reason (and New board) when it can't run. */
export function ResearchHandoffSection({ handoff }: { handoff: ResearchHandoff }) {
  if (!handoff.available) return null;
  const { plan, design, doc } = handoff;
  const saveReason = design.blocked;
  return (
    <div role="group" aria-label="Hand the research over" className="flex flex-col gap-1.5">
      <div className="flex gap-2 flex-wrap items-center">
        <Button size={32} icon="agents" className="rounded-md" onClick={plan.open} disabled={plan.blocked !== undefined} title={plan.hint}>
          {plan.label}
        </Button>
        {plan.canCreateBoard && (
          <Button size={32} className="rounded-md" onClick={plan.createBoard} disabled={plan.creating || plan.createBlocked !== undefined} title={plan.createHint}>
            {plan.creating ? 'Creating…' : 'New board'}
          </Button>
        )}
        <Button size={32} className="rounded-md" onClick={design.open} disabled={design.blocked !== undefined} title={design.hint}>
          {design.label}
        </Button>
        <Button size={32} className="rounded-md" onClick={doc.open} disabled={doc.blocked !== undefined} title={doc.hint}>
          {doc.label}
        </Button>
      </div>
      {plan.blocked && !plan.loading && <span className="text-[12px] text-ink-3">{plan.blocked}</span>}
      {saveReason && saveReason !== plan.blocked && <span className="text-[12px] text-ink-3">{saveReason}</span>}
      {handoff.dialog}
    </div>
  );
}
