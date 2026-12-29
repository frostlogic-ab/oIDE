/**
 * "Open" for a kanban board (ADR 0022): the Agent panel on the left (the board's own artifact agent,
 * which changes it with board_update), the columns in the middle and the open card on the right.
 *
 * Every change is a list of board operations sent with `artifacts.boardApply` and applied by main
 * under the artifact's lock, so a drag here and an agent's update never overwrite each other. The
 * change shows at once (applied locally first); main's answer replaces it, and a refusal puts the
 * board back and says why. Calls go one after another, in the order they were made. When an agent
 * changes the board, `artifacts.changed` reloads `detail` and the board follows.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { applyBoardOps, cardContentHash, parseBoard, resolveRoles, serializeBoard, type AgentSummary, type ArtifactMeta, type ResearchSource, type BoardCard, type BoardOp, type CardImageUpload, type BoardOpResult, type BoardPlanSource, type CommandOutput, type KanbanBoard } from '@oide/protocol';
import { Button, Dialog, Icon, IconButton, Menu, Tooltip, cn, type MenuItem } from '@oide/ui';
import { useBackStep } from '../../../lib/backStep';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { boardFlowLine, plural } from '../../../lib/format';
import { MAIN_MIN_CLASS, PANELS } from '../../../lib/panels';
import { usePhone, useTurned, useWritingLow } from '../../../lib/phone';
import { useKeymapScope } from '../../../lib/useKeymap';
import { useAgents } from '../../../stores/agents';
import { useAutopilot } from '../../../stores/autopilot';
import { useSettings } from '../../../stores/settings';
import { toast } from '../../../stores/ui';
import { ArtifactHeader, ArtifactHeaderStrip, STRIP_ROW, STRIP_TEXT } from '../ArtifactHeader';
import { useArtifactFeedback } from '../feedbackStore';
import { AgentSide, ArtifactPartSwitch, useArtifactPart } from '../phone';
import { authorLabel, relativeTime } from '../model';
import { ApproveCardsDialog } from './ApproveCardsDialog';
import { AutopilotBar } from './AutopilotBar';
import { LandingHoldBar, LandingHoldRow } from './LandingHoldBar';
import { approvalsAfterUserMove, cardsToApprove, filterCards, liveProposedTriage, type CardApproval } from './boardModel';
import { BoardSettings } from './BoardSettings';
import { BoardView } from './BoardView';
import { CardPanel } from './CardPanel';
import { issueSyncLine, syncNowTitle, useIssueSync, type IssueSync } from './issueSync';
import { ReadinessPanel, useReadiness, useReadinessPanel } from './ReadinessPanel';
import { readyCount } from './readiness';
import { trackReadinessOpened } from '../../../lib/telemetry';
import { mergeClosed, StopAgentsDialog, type ClosedCard } from './StopAgentsDialog';
import { PlanDialog } from './PlanDialog';
import { ResearchDialog } from '../Research/ResearchDialog';
import { moveMenuItems, placeLabel } from '../move';

type Detail = CommandOutput<'artifacts.get'>;

export interface BoardViewerProps {
  detail: Detail;
  projectName: string;
  onClose: () => void;
  onSaved: (meta: ArtifactMeta, content: string) => void;
  onRename: () => void;
  /** More actions › Move to repository… / Move to Personal… (move.ts). */
  onMove?: () => void;
  onDelete: () => void;
  /** Open this card at once (a design's "On cards" link, kanban-boards.md › Designs). */
  initialCardId?: string | undefined;
  /** Research with an agent… started from this board: show its record (default: openArtifactAgent). */
  onResearchStarted?: (meta: ArtifactMeta, agent: AgentSummary) => void | Promise<void>;
}

export function BoardViewer({ detail, projectName, onClose, onSaved, onRename, onMove, onDelete, initialCardId, onResearchStarted }: BoardViewerProps) {
  const { meta } = detail;
  const agents = useAgents((s) => s.byId);
  const agentTitle = (id: string) => agents[id]?.title;
  const phone = usePhone();
  const turned = useTurned();
  const writingLow = useWritingLow();
  const part = useArtifactPart(meta.id);
  /** With Autopilot on: the queue card that starts first (ADR 0039). */
  const nextCardId = useAutopilot((s) => (s.boards[meta.id]?.enabled ? s.boards[meta.id]?.next : undefined));
  const nextHolding = useAutopilot((s) => (s.paused ? 'paused' : s.boards[meta.id]?.holding));
  /** Triage gates dispatch here (ADR 0057): Autopilot on for the board and Triage approved cards on. */
  const autopilotOn = useAutopilot((s) => !!s.boards[meta.id]?.enabled);
  const triageSetting = useSettings((s) => s.settings?.agents.autopilot.triage !== false);
  const triageOn = autopilotOn && triageSetting;
  const nextStarts = useAutopilot((s) => {
    const holding = s.boards[meta.id]?.holding;
    return !s.paused && holding !== 'paused' && holding !== 'untrusted' && holding !== 'signed_out';
  });

  const saved = useMemo((): { board: KanbanBoard } | { error: string } => {
    try {
      return { board: parseBoard(detail.content) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }, [detail.content]);
  /** The board with changes not yet confirmed by main (null when everything is saved). */
  const [local, setLocal] = useState<KanbanBoard | null>(null);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef<KanbanBoard | null>(null);
  const board = local ?? ('board' in saved ? saved.board : null);
  latest.current = board;

  const search = useBoardSearch();
  const { query } = search;
  const [openCard, setOpenCard] = useState<string | null>(initialCardId ?? null);
  /** The open card has text typed and not saved (description or comment). */
  const cardDirty = useRef(false);
  const setCardDirty = useCallback((d: boolean) => {
    cardDirty.current = d;
  }, []);
  /** What to do once the user agreed to drop that text: open another card, close it, leave the board, start an agent. */
  const [leaving, setLeaving] = useState<{ run: () => void } | null>(null);
  const guard = (run: () => void) => {
    if (cardDirty.current) return setLeaving({ run });
    // The title and the properties save when they lose the focus, which the browser's Back does not take from them
    // (nor does a tap on an iPhone), and a field that is removed gets no blur. The question above takes it by itself.
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.closest(`[data-panel="${PANELS.boardCard.id}"]`)) field.blur();
    run();
  };
  const goTo = (to: string | null) => {
    if (to !== openCard) guard(() => setOpenCard(to));
  };
  const close = () =>
    guard(() => {
      // Leaving the board closes its readiness panel; a trip to Settings (not a close) keeps it open.
      if (useReadinessPanel.getState().boardId === meta.id) useReadinessPanel.getState().close();
      onClose();
    });
  const [settings, setSettings] = useState<false | 'properties' | 'columns' | 'sources'>(false);
  /** Plan with an agent… is open, and where it was opened from (the header or the Agent panel). */
  const [planning, setPlanning] = useState<false | BoardPlanSource>(false);
  /** Research with an agent… is open (research.md), and where it was opened from (the header or the Agent panel's intro). */
  const [researching, setResearching] = useState<false | ResearchSource>(false);
  /** Cards this person closed or deleted while an agent still works on them: "Stop the agent working on this card?". */
  const [closedCards, setClosedCards] = useState<ClosedCard[]>([]);
  /** GitHub issues as cards (kanban-boards.md › Sources): the sync status, Sync now, Refresh from issue. */
  const issues = useIssueSync(meta.id, meta.version);
  /** Autopilot readiness (ReadinessPanel.tsx): open for this board, and its stations (also the header's "Ready: 7 of 9"). */
  const readinessOpen = useReadinessPanel((s) => s.boardId === meta.id);
  const readiness = useReadiness(meta, 'board' in saved ? saved.board : null);
  const readyNow = useRef(0);
  readyNow.current = readyCount(readiness.stations).ready;
  // Opened from outside the board (openReadiness.ts): counted here, once its stations are read.
  const openedFrom = useReadinessPanel((s) => (s.boardId === meta.id ? s.from : null));
  const readinessRead = readiness.stations.length > 0 && !readiness.stations.some((s) => s.state === 'loading');
  useEffect(() => {
    if (!openedFrom || !readinessRead) return;
    trackReadinessOpened(openedFrom, readyNow.current);
    useReadinessPanel.setState({ from: null });
  }, [openedFrom, readinessRead]);
  const openReadiness = useCallback(
    (from: 'header' | 'switch' | 'board_settings' | 'menu') => {
      if (useReadinessPanel.getState().boardId !== meta.id) trackReadinessOpened(from, readyNow.current);
      useReadinessPanel.getState().open(meta.id);
    },
    [meta.id],
  );
  const [message, setMessage] = useState('');
  const announce = useCallback((m: string) => setMessage(m), []);

  /**
   * A person's approvals of the cards in the queue column (ADR 0037): kept by main in its database,
   * never in board.json. Null until loaded (no "Not approved" chips flash meanwhile).
   */
  const [approvals, setApprovals] = useState<Record<string, CardApproval> | null>(null);
  /** Bumped by every load and every local change: an answer older than the newest is dropped. */
  const approvalsSeq = useRef(0);
  const loadApprovals = useCallback(async () => {
    const seq = ++approvalsSeq.current;
    try {
      const out = await oide.invoke('artifacts.boardApprovals', { id: meta.id });
      if (seq === approvalsSeq.current) setApprovals(out.cards);
    } catch {
      // Older main, or the board can't be read: no approval chips.
    }
  }, [meta.id]);
  // Again whenever the board's content changes (a new version, or a pull the store re-read).
  useEffect(() => {
    void loadApprovals();
  }, [loadApprovals, meta.version, detail.content]);
  useEffect(
    () =>
      oide.on('artifacts.changed', (e) => {
        if (e.id === meta.id && e.change === 'approval') void loadApprovals();
      }),
    [loadApprovals, meta.id],
  );
  /**
   * The quiet flow line (the board's cards merged in the last 30 days): local numbers from main's
   * `flow_events`, never sent. Absent until loaded, and when nothing shipped.
   */
  const [flowLine, setFlowLine] = useState<string | undefined>();
  /** Bumped when an agent is archived (a merge may have shipped one of the board's cards). */
  const [flowTick, setFlowTick] = useState(0);
  useEffect(() => oide.on('agents.archived', () => setFlowTick((n) => n + 1)), []);
  useEffect(() => {
    let live = true;
    oide
      .invoke('usage.boardFlow', { id: meta.id })
      .then((f) => live && setFlowLine(boardFlowLine(f)))
      .catch(() => live && setFlowLine(undefined));
    return () => {
      live = false;
    };
  }, [meta.id, meta.version, flowTick]);
  /**
   * Approves `card` as the person read it (main refuses it when it changed since), or throws the refusal.
   * `ready`: Approve as it is (ADR 0057): the card triage sent back is approved with the verdict ready.
   */
  const approveShown = useCallback(
    async (card: BoardCard, via: 'button' | 'menu' | 'list', ready = false): Promise<void> => {
      try {
        const out = await oide.invoke('artifacts.boardApprove', { id: meta.id, cardId: card.id, seen: cardContentHash(card), ...(via !== 'button' ? { via } : {}), ...(ready ? { ready: true as const } : {}) });
        approvalsSeq.current++;
        setApprovals((a) => ({ ...(a ?? {}), [card.id]: { at: out.at, state: 'approved', ...(ready ? { triage: { at: out.at, verdict: 'ready' as const, approvedVersion: meta.version } } : {}) } }));
      } catch (err) {
        void loadApprovals();
        throw err;
      }
    },
    [meta.id, meta.version, loadApprovals],
  );
  const approve = useCallback(
    async (cardId: string, ready = false, via: 'button' | 'menu' = 'button'): Promise<boolean> => {
      // What the user is looking at: main refuses if the card changed since.
      const seenCard = ('board' in saved ? saved.board : null)?.cards.find((c) => c.id === cardId);
      try {
        if (!seenCard) throw new Error('The card is not saved yet.');
        await approveShown(seenCard, via, ready);
        return true;
      } catch (err) {
        toast(`Couldn't approve the card: ${ipcErrorMessage(err)}`, 'error');
        return false;
      }
    },
    [saved, approveShown],
  );
  /** The queue cards that wait for the person's approval, as saved: "Approve 3 cards…" beside the Autopilot line, and its dialog. */
  const toApprove = useMemo(() => ('board' in saved ? cardsToApprove(saved.board, approvals) : []), [saved, approvals]);
  const [approving, setApproving] = useState(false);

  const apply = useCallback(
    /** `extra.images`: screenshots pasted into a card's description, saved with the batch that shows them. */
    (ops: BoardOp[], extra: { images?: CardImageUpload[] } = {}): Promise<BoardOpResult[] | null> => {
      const current = latest.current;
      if (!current) return Promise.resolve(null);
      /** Each existing card this batch moves into the queue, as the screen shows it now (main approves it only if it still reads so). */
      const seen: Record<string, string> = {};
      try {
        // Shown at once; the ids made here are stand-ins until main answers.
        const out = applyBoardOps(current, ops, { author: 'user' });
        setLocal(out.board);
        const queue = resolveRoles(out.board).queue;
        for (const m of out.moves) {
          const was = m.to === queue && m.from !== null ? current.cards.find((c) => c.id === m.cardId) : undefined;
          if (was) seen[m.cardId] = cardContentHash(was);
        }
        // A card moved into the queue here is approved by this move (main records it); one moved out is not.
        if (out.moves.length) {
          approvalsSeq.current++;
          setApprovals((a) => (a ? approvalsAfterUserMove(a, out.board, out.moves) : a));
        }
      } catch (err) {
        toast((err as Error).message, 'error');
        return Promise.resolve(null);
      }
      pending.current++;
      const run = queue.current.then(async () => {
        try {
          const images = extra.images?.length ? { images: extra.images } : {};
          const out = await oide.invoke('artifacts.boardApply', { id: meta.id, ops, ...(Object.keys(seen).length ? { seen } : {}), ...images });
          onSaved(out.meta, serializeBoard(out.board));
          if (out.closed?.length) setClosedCards((list) => mergeClosed(list, out.closed!));
          return out.results as BoardOpResult[];
        } catch (err) {
          toast(`Couldn't change the board: ${ipcErrorMessage(err)}`, 'error');
          // The approvals shown at once were a guess: take main's.
          void loadApprovals();
          return null;
        } finally {
          pending.current--;
          // The last answer in: show what main saved (the next detail), not the local guess.
          if (pending.current === 0) setLocal(null);
        }
      });
      queue.current = run.catch(() => undefined);
      return run;
    },
    [meta.id, onSaved, loadApprovals],
  );

  // A card that is gone (deleted here, by an agent, or a restore) closes its panel.
  useEffect(() => {
    if (openCard && board && !board.cards.some((c) => c.id === openCard) && pending.current === 0) setOpenCard(null);
  }, [board, openCard]);

  useKeymapScope('artifact-viewer', {
    'view.back': () => {
      if (settings || leaving) return;
      if (openCard) goTo(null);
      else close();
    },
  });

  const addCard = async () => {
    if (!board) return;
    const res = await apply([{ op: 'add_card', title: 'Untitled', column: board.columns[0]!.id, index: 0 }]);
    const id = res?.[0]?.cardId;
    if (id) {
      goTo(id);
      announce(`Added a card to ${board.columns[0]!.name}. Its details are open.`);
    }
  };

  const cards = useMemo(() => (board ? filterCards(board, query) : []), [board, query]);
  // Cards shown but not saved yet (added here, waiting for main): their ids are stand-ins.
  const pendingIds = useMemo(() => {
    if (!local || !('board' in saved)) return new Set<string>();
    const known = new Set(saved.board.cards.map((c) => c.id));
    return new Set(local.cards.filter((c) => !known.has(c.id)).map((c) => c.id));
  }, [local, saved]);
  const card = board && openCard ? board.cards.find((c) => c.id === openCard) : undefined;
  const last = detail.versions[0];
  const showReadiness = !!board && readinessOpen;

  /** Start triage under the plan column (kanban-boards.md › Triage proposed cards): the conversation it started here, and a click main has not answered. */
  const [startedTriage, setStartedTriage] = useState<string | null>(null);
  const [triageStarting, setTriageStarting] = useState(false);
  const liveTriage = useMemo(() => liveProposedTriage(Object.values(agents), meta.id, startedTriage), [agents, meta.id, startedTriage]);
  const openConversation = (agent: AgentSummary) => {
    useAgents.getState().applySummary(agent);
    useArtifactFeedback.getState().selectConversation(meta.id, agent.id);
    useArtifactFeedback.getState().setPanelOpen(meta.id, true);
  };
  const startTriage = async () => {
    if (liveTriage) {
      openConversation(liveTriage);
      return;
    }
    setTriageStarting(true);
    try {
      const agent = await oide.invoke('artifacts.triageProposed', { id: meta.id });
      setStartedTriage(agent.id);
      openConversation(agent);
      toast('The triage agent is reading the proposed cards…', 'success');
    } catch (err) {
      // busy (one is already triaging, or the board has its most conversations), conflict (nothing to triage), needs_project.
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setTriageStarting(false);
    }
  };
  const planTriage = {
    live: !!liveTriage,
    blocked: meta.projectId ? undefined : 'This board is in no project, and triage runs in one: move it to a repository first (More actions).',
    starting: triageStarting,
    onClick: () => void startTriage(),
  };

  const metaLine = [
    'Board',
    placeLabel(meta, projectName),
    `v${meta.version}`,
    ...(board ? [plural(board.cards.length, 'card')] : []),
    ...(last ? [`last change by ${authorLabel(last.author, agentTitle)} ${relativeTime(last.ts)}`] : []),
  ].join(' · ');
  const hasSync = !!issues.status?.sources;
  // Boards of a project (Autopilot), boards that read GitHub issues, and boards that shipped cards get the strip.
  const showStrip = !!meta.projectId || hasSync || !!flowLine;
  /** On a phone the open search has row 1, and the strip gives its room to the cards. */
  const phoneSearch = phone && search.expanded;
  const moreItems: MenuItem[] = [
    ...(phone
      ? [
          { id: 'new-card', label: 'New card', icon: 'plus' as const, disabled: !board, onSelect: () => void addCard() },
          { id: 'plan', label: 'Plan with an agent…', icon: 'agents' as const, disabled: !board, onSelect: () => setPlanning('header') },
          { id: 'research', label: 'Research…', icon: 'research' as const, onSelect: () => setResearching('board_header') },
          { id: 'settings', label: 'Columns and properties', icon: 'settings' as const, disabled: !board, onSelect: () => setSettings('properties') },
        ]
      : []),
    { id: 'sources', label: 'Sources (GitHub issues)', onSelect: () => setSettings('sources') },
    ...(meta.projectId ? [{ id: 'readiness', label: 'Autopilot readiness', onSelect: () => openReadiness('menu') }] : []),
    { id: 'rename', label: 'Rename', onSelect: onRename },
    ...(onMove ? moveMenuItems(meta, Object.values(agents), onMove) : []),
    { id: 'delete', label: 'Delete', danger: true, icon: 'trash', onSelect: onDelete },
  ];

  const switches = phone && <ArtifactPartSwitch meta={meta} label="Board" part={part} inHeader={turned} />;

  return (
    <section aria-label={`${meta.title} (open)`} className="flex-1 min-w-0 flex flex-col">
      <ArtifactHeader
        title={meta.title}
        meta={metaLine}
        metaTitle={metaLine}
        onBack={close}
        hidden={writingLow && part === 'agent'}
        switches={turned && switches}
        instead={phoneSearch && <PhoneBoardSearch search={search} />}
        actions={
          <>
            {phone ? <IconButton ref={search.button} size={32} variant="outline" icon="search" aria-label="Search cards" onClick={search.reveal} /> : <BoardSearch search={search} />}
            {!phone && (
              <>
                <Tooltip content="Plan with an agent…" placement="bottom" className="@min-[900px]:hidden!">
                  <Button size={32} icon="agents" onClick={() => setPlanning('header')} disabled={!board} aria-label="Plan with an agent…" className="@max-[900px]:w-8 @max-[900px]:px-0">
                    <span className="@max-[900px]:sr-only">Plan with an agent…</span>
                  </Button>
                </Tooltip>
                <Tooltip content="Research…" placement="bottom" className="@min-[900px]:hidden!">
                  <Button size={32} icon="research" onClick={() => setResearching('board_header')} aria-label="Research…" className="@max-[900px]:w-8 @max-[900px]:px-0">
                    <span className="@max-[900px]:sr-only">Research…</span>
                  </Button>
                </Tooltip>
                <Button size={32} variant="primary" icon="plus" onClick={() => void addCard()} disabled={!board}>
                  New card
                </Button>
                <Tooltip content="Columns and properties" placement="bottom-end">
                  <IconButton size={32} variant="outline" icon="settings" aria-label="Columns and properties" onClick={() => setSettings('properties')} disabled={!board} />
                </Tooltip>
              </>
            )}
            <Menu
              label={`More actions for ${meta.title}`}
              align="end"
              trigger={<Icon name="more" size={16} />}
              triggerClassName="h-8 w-8 rounded-md border border-line-3 text-ink-2 hover:bg-raised"
              items={moreItems}
            />
          </>
        }
        strip={
          showStrip &&
          !phoneSearch &&
          !(turned && part === 'agent') && (
            // On a phone its rows scroll before they take the room of the board.
            <ArtifactHeaderStrip label="Board status" className="phone:relative phone:max-h-[calc(var(--app-height)*0.45)] turned:max-h-[calc(var(--app-height)*0.25)] phone:overflow-y-auto">
              {meta.projectId && <AutopilotBar meta={meta} board={'board' in saved ? saved.board : null} onOpenSettings={() => setSettings('columns')} readiness={readiness.stations} onOpenReadiness={openReadiness} toApprove={toApprove.length} onApproveCards={() => setApproving(true)} />}
              {meta.projectId && <LandingHoldBar projectId={meta.projectId} boardId={meta.id} />}
              {phone ? (
                <>
                  {meta.projectId && <LandingHoldRow projectId={meta.projectId} />}
                  {hasSync && (
                    <div className={cn('flex items-center', STRIP_ROW)}>
                      <IssueSyncBar issues={issues} phone />
                    </div>
                  )}
                  {flowLine && (
                    <div className={cn('flex items-center text-ink-3', STRIP_ROW)} data-testid="board-flow">
                      <span className={STRIP_TEXT}>{flowLine}</span>
                    </div>
                  )}
                </>
              ) : (
                // The Autopilot side keeps its width; this side takes what is left (basis 0), so its lines give way
                // first: the flow line, then the sync line. Sync now (and the flow icon) always keep their room.
                <div className={`flex-1 basis-0 flex items-center justify-end gap-2 ${hasSync ? (flowLine ? 'min-w-[128px]' : 'min-w-[96px]') : 'min-w-6'}`}>
                  <IssueSyncBar issues={issues} />
                  {flowLine && <FlowLine line={flowLine} />}
                </div>
              )}
            </ArtifactHeaderStrip>
          )
        }
      />
      {!phone && meta.projectId && <LandingHoldRow projectId={meta.projectId} />}
      <div role="status" aria-live="polite" className="sr-only">
        {message}
      </div>
      {!turned && switches}
      {/* The box that a phone's board and agent fill. An open card or the readiness sheet takes the whole screen area instead, over the header too. */}
      <div className={cn('flex-1 min-h-0 flex', !card && !showReadiness && 'phone:relative')}>
        <AgentSide part={part} meta={meta} version={meta.version} versions={detail.versions} board={board} onPlan={() => setPlanning('agent_panel')} onResearch={() => setResearching('board_panel')} />
        <main aria-label={`${meta.title} board`} className={cn('flex-1 min-h-0 flex flex-col p-4 phone:p-2', MAIN_MIN_CLASS, phone && part === 'agent' && 'invisible')}>
          {board ? (
            <BoardView
              boardId={meta.id}
              board={board}
              cards={cards}
              searching={query.trim() !== ''}
              pendingIds={pendingIds}
              selectedCardId={openCard}
              agents={agents}
              approvals={approvals}
              nextCardId={nextCardId}
              nextStarts={nextStarts}
              nextHolding={nextHolding}
              triageOn={triageOn}
              planTriage={planTriage}
              onOpenCard={goTo}
              onApprove={(id) => approve(id, false, 'menu')}
              apply={apply}
              announce={announce}
            />
          ) : (
            <div role="alert" className="max-w-[560px] rounded-lg border border-bad-line bg-bad-bg px-4 py-3 text-[12.5px] text-ink-2">
              <strong className="text-bad">Can't read this board.</strong> {'error' in saved ? saved.error : ''} Restore an earlier version from History in the
              Artifacts list.
            </div>
          )}
        </main>
        {showReadiness && (
          <ReadinessPanel
            meta={meta}
            stations={readiness.stations}
            checks={readiness.checks}
            onRefresh={readiness.refresh}
            onClose={() => useReadinessPanel.getState().close()}
            onOpenRoles={() => setSettings('columns')}
            onOpenCard={goTo}
          />
        )}
        {board && card && (
          <CardPanel
            key={card.id}
            meta={meta}
            board={board}
            card={card}
            agents={agents}
            approval={approvals ? (approvals[card.id] ?? null) : undefined}
            onApprove={approve}
            triageOn={triageOn}
            onOpenCard={goTo}
            apply={apply}
            announce={announce}
            onClose={() => goTo(null)}
            guard={guard}
            onDirtyChange={setCardDirty}
            onEditProperties={() => setSettings('properties')}
            issueImported={issues.status?.importedCards.includes(card.id) ?? false}
            issueChanged={issues.status?.changedCards.includes(card.id) ?? false}
            onRefreshIssue={() => issues.refreshCard(card.id)}
          />
        )}
      </div>
      {leaving && (
        <Dialog
          open
          onClose={() => setLeaving(null)}
          title="Discard what you typed?"
          width={420}
          description="The card has a description or comment you have not saved."
          footer={
            <>
              <Button size={32} variant="ghost" onClick={() => setLeaving(null)}>
                Keep editing
              </Button>
              <Button
                size={32}
                variant="danger"
                onClick={() => {
                  const l = leaving;
                  setLeaving(null);
                  cardDirty.current = false;
                  l.run();
                }}
              >
                Discard
              </Button>
            </>
          }
        />
      )}
      {planning && board && (
        <PlanDialog
          meta={meta}
          board={board}
          source={planning}
          onClose={() => setPlanning(false)}
          onStarted={(agent, alongside) => {
            setPlanning(false);
            // The planning agent is one of the board's conversations: the Agent panel selects it and shows
            // what it reads and adds. The others keep going in their tabs.
            useAgents.getState().applySummary(agent);
            useArtifactFeedback.getState().selectConversation(meta.id, agent.id);
            useArtifactFeedback.getState().setPanelOpen(meta.id, true);
            toast(
              `The planning agent is reading the project. Its cards appear here as it adds them.${alongside.length ? ' Your other conversations keep going: switch at the top of the Agent panel.' : ''}`,
              'success',
            );
          }}
        />
      )}
      {researching && (
        <ResearchDialog
          source={researching}
          projectId={meta.projectId}
          from={{ id: meta.id, title: meta.title }}
          onClose={() => setResearching(false)}
          {...(onResearchStarted ? { onStarted: onResearchStarted } : {})}
        />
      )}
      {approving && 'board' in saved && approvals && (
        <ApproveCardsDialog boardId={meta.id} board={saved.board} cards={toApprove} approvals={approvals} onApprove={(c) => approveShown(c, 'list')} announce={announce} onClose={() => setApproving(false)} />
      )}
      {closedCards.length > 0 && <StopAgentsDialog boardId={meta.id} items={closedCards} onClose={(done) => setClosedCards((list) => list.filter((c) => !done.some((d) => d.cardId === c.cardId)))} />}
      {settings && board && (
        <BoardSettings
          board={board}
          apply={apply}
          onClose={() => setSettings(false)}
          initialTab={settings}
          issues={issues}
          {...(meta.projectId
            ? {
                onOpenReadiness: () => {
                  setSettings(false);
                  // On a phone the open card would lie over it.
                  if (phone) goTo(null);
                  openReadiness('board_settings');
                },
              }
            : {})}
        />
      )}
    </section>
  );
}

interface BoardSearchState {
  query: string;
  setQuery: (q: string) => void;
  input: RefObject<HTMLInputElement | null>;
  button: RefObject<HTMLButtonElement | null>;
  expanded: boolean;
  /** Opens the field and puts the focus in it. */
  reveal: () => void;
  /** Leaves an empty field: the button stands in for it again. */
  leave: () => void;
  /** Drops the text and closes the field, with the focus on the button. */
  close: () => void;
}

/** Search cards: "/" (`board.search`) focuses the field, whichever of the forms below shows it. With text in it, the field stays open. */
function useBoardSearch(): BoardSearchState {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Narrow header: the field is open (its button or "/" opened it). */
  const [open, setOpen] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!focusTick) return;
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);
  const reveal = () => {
    setOpen(true);
    setFocusTick((n) => n + 1);
  };
  useKeymapScope('board-search', { 'board.search': reveal });
  const [closed, setClosed] = useState(0);
  useEffect(() => {
    if (closed) button.current?.focus({ preventScroll: true });
  }, [closed]);
  const close = () => {
    setQuery('');
    setOpen(false);
    setClosed((n) => n + 1);
  };
  const leave = () => {
    if (!query) setOpen(false);
  };
  return { query, setQuery, input, button, expanded: open || query !== '', reveal, leave, close };
}

/** On a phone the open field has the whole of row 1; Close, or the browser's Back, drops the search. */
function PhoneBoardSearch({ search }: { search: BoardSearchState }) {
  useBackStep(true, search.close);
  return (
    <>
      <label className="flex-1 min-w-0 flex items-center gap-1.5 h-9 touch:min-h-11 ml-1 px-2.5 rounded-md border border-line-3 bg-card text-ink-3 focus-within:border-accent box-border">
        <Icon name="search" size={14} />
        <span className="sr-only">Search cards</span>
        <input
          ref={search.input}
          type="search"
          enterKeyHint="search"
          value={search.query}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={(e) => {
            // The cards are filtered already: the keyboard's Search key gives them its room.
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={search.leave}
          placeholder="Search cards"
          className="flex-1 min-w-0 touch:h-[42px] bg-transparent border-0 outline-none text-ink text-[12.5px] placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      {/* The press keeps the focus in the field: an empty one that lost it would be gone before the click. */}
      <IconButton size={32} icon="close" aria-label="Close search" onMouseDown={(e) => e.preventDefault()} onClick={search.close} />
    </>
  );
}

/** Search cards, in row 1 of the header: a 200px field, or below 760px of header width an icon button that opens it. */
function BoardSearch({ search }: { search: BoardSearchState }) {
  const { query, expanded } = search;
  return (
    <>
      {!expanded && (
        <Tooltip content="Search cards" placement="bottom" anchorClassName="hidden! @max-[760px]:inline-flex!">
          <IconButton ref={search.button} size={32} variant="outline" icon="search" aria-label="Search cards" onClick={search.reveal} />
        </Tooltip>
      )}
      <label className={`flex items-center gap-1.5 h-8 w-[200px] px-2.5 rounded-md border border-line-3 bg-card text-ink-3 focus-within:border-accent box-border${expanded ? '' : ' @max-[760px]:hidden'}`}>
        <Icon name="search" size={14} />
        <span className="sr-only">Search cards</span>
        <input
          ref={search.input}
          type="search"
          value={query}
          onChange={(e) => search.setQuery(e.target.value)}
          onBlur={search.leave}
          placeholder="Search cards"
          className="flex-1 min-w-0 bg-transparent border-0 outline-none text-ink text-[12.5px] placeholder:text-ink-3"
        />
      </label>
    </>
  );
}

/**
 * The quiet flow line, at the strip's right end. Below 1040px of header width it gives way to an info
 * icon whose tooltip (and accessible name) is the same line.
 */
function FlowLine({ line }: { line: string }) {
  return (
    <>
      <span className="ml-2 min-w-0 shrink-[10000] truncate text-ink-3 @max-[1040px]:hidden" title={line} data-testid="board-flow">
        {line}
      </span>
      <span role="img" tabIndex={0} aria-label={line} title={line} className="hidden! @max-[1040px]:inline-flex! ml-2 shrink-0 text-ink-3 rounded-sm">
        <Icon name="info" size={14} />
      </span>
    </>
  );
}

/**
 * The strip's issue line (kanban-boards.md › Sources): "12 issues · synced 3m ago" or why the board does
 * not sync, then Sync now. Below 820px of header width the line hides and Sync now's tooltip says it
 * (amber when it is a warning).
 * On a phone the line shows in full, and under it why Sync now waits.
 * Nothing for a board without a source.
 */
function IssueSyncBar({ issues, phone = false }: { issues: IssueSync; phone?: boolean }) {
  const s = issues.status;
  // Re-render each minute so "synced 3m ago" and the 2-minute limit stay true.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!s?.sources) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    // Sync now comes back the moment the 2-minute limit ends, not on the next tick.
    const wait = s.nextAt ? s.nextAt - Date.now() : 0;
    const once = wait > 0 ? setTimeout(() => setNow(Date.now()), wait + 50) : undefined;
    return () => {
      clearInterval(t);
      if (once) clearTimeout(once);
    };
  }, [s]);
  if (!s?.sources) return null;
  const line = issueSyncLine(s, now);
  const blocked = !!s.reason || s.syncing || (!!s.nextAt && s.nextAt > now);
  const why = syncNowTitle(s, now);
  const warn = !!s.reason || s.last?.outcome === 'error';
  return (
    <>
      {line && (
        <span role="status" className={cn(phone ? STRIP_TEXT : 'min-w-0 truncate @max-[820px]:hidden', warn ? 'text-warn' : 'text-ink-3')} title={line}>
          {line}
          {phone && !s.reason && !s.syncing && blocked && <span className="block text-ink-3">{why}</span>}
        </span>
      )}
      <Button size={28} icon="refresh" className={`shrink-0${warn ? ' @max-[820px]:border-warn-line @max-[820px]:text-warn' : ''}`} onClick={() => void issues.syncNow()} disabled={blocked} title={line ? `${line}. ${why}` : why}>
        Sync now
      </Button>
    </>
  );
}
