/**
 * The open card (right of the board, ADR 0022): title, column, every property (edited by type), the
 * agents started on it, its Markdown description, comments, "Start an agent" and Delete. Each edit
 * is a board operation, saved at once (text fields when they lose focus or on Enter). On a phone the panel is a
 * sheet over the whole screen (kanban-boards.md › On a phone).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { BOARD_LIMITS, CARD_IMAGE_LIMITS, parseBoard, blockersOf, cardContentHash, cardImageMarkdown, cardImageRefs, type CardImageUpload, cardIssueUrl, cardsBlockedBy, goalForCard, gateLineVerified, hasAcceptanceCriteriaHeading, latestGateComment, resolveRoles, type AgentSummary, type ArtifactMeta, type BoardCard, type BoardOp, type BoardOpResult, type BoardProperty, type BoardValueInput, type KanbanBoard } from '@oide/protocol';
import { Button, Checkbox, Dialog, Icon, IconButton, Select, StatusDot, Tooltip, cn } from '@oide/ui';
import { OnceTip } from '../../../components/OnceTip';
import { APPROVAL_TIPS } from '../../../lib/badgeTips';
import { ResizableAside } from '../../../components/ResizableAside';
import { PANELS } from '../../../lib/panels';
import { usePhone, useTouch } from '../../../lib/phone';
import { useSettings } from '../../../stores/settings';
import { isImeComposing } from '../../../lib/ime';
import { useRouter } from '../../../stores/router';
import { MarkdownView } from '../Preview';
import { relativeTime } from '../model';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { toast } from '../../../stores/ui';
import { issueLabel } from './issueSync';
import { CriteriaChecklist } from '../../Review/CriteriaChecklist';
import { approvalText, blockerCandidates, cardChanges, chipStyle, commentAuthorLabel, withAcceptanceCriteria, type CardApproval, type CardChanges, type CardTriage, type DiffLine } from './boardModel';
import { imageFiles, insertImageMarkdown, readCardImage, rememberCardImage, useCardImages, type PendingCardImage } from './cardImages';
import { AgentStateText } from './AgentStateText';
import { canOpenReview, cardAgentState } from './agentState';
import { DeleteCardDialog } from './DeleteCardDialog';
import { CardDesigns, designsForBuilder, useLinkableDesigns } from './CardDesigns';

export interface CardPanelProps {
  meta: ArtifactMeta;
  board: KanbanBoard;
  card: BoardCard;
  agents: Record<string, AgentSummary | undefined>;
  /** The person's approval of this card (ADR 0037): null when none, undefined while loading. */
  approval?: CardApproval | null;
  /**
   * The Approve button (main records it; refused unless the card is in the queue). `ready`: Approve as it is on a card
   * triage sent back (ADR 0057), which also gives it the verdict ready.
   */
  onApprove?: (cardId: string, ready?: boolean) => Promise<boolean>;
  /** Triage gates dispatch on this board (ADR 0057): the triage line under the approval. */
  triageOn?: boolean;
  /** Open another card (a blocker, or a card this one blocks). */
  onOpenCard?: (id: string) => void;
  /** `extra.images`: screenshots pasted into the description, saved with it (kanban-boards.md › Images). */
  apply: (ops: BoardOp[], extra?: { images?: CardImageUpload[] }) => Promise<BoardOpResult[] | null>;
  announce: (message: string) => void;
  onClose: () => void;
  /** Runs `action` now, or after the user agreed to drop what they typed in the card. */
  guard: (action: () => void) => void;
  /** Whether the panel holds typed text not saved yet (the description being edited, a comment). */
  onDirtyChange: (dirty: boolean) => void;
  onEditProperties: () => void;
  /** oIDE made this card from a GitHub issue (kanban-boards.md › Sources): Refresh from issue. */
  issueImported?: boolean;
  /** The issue changed on GitHub since the card's body was taken. */
  issueChanged?: boolean;
  /** Refresh from issue: the body becomes the issue's text (main reads it with the user's gh). */
  onRefreshIssue?: () => Promise<boolean>;
}

export function CardPanel({ meta, board, card, agents, approval, onApprove, triageOn = false, onOpenCard, apply, announce, onClose, guard, onDirtyChange, onEditProperties, issueImported = false, issueChanged = false, onRefreshIssue }: CardPanelProps) {
  const roles = resolveRoles(board);
  const inQueue = roles.queue === card.column;
  const queueColumn = board.columns.find((c) => c.id === roles.queue);
  // A card in a column without a role (a backlog) can be approved once it moves to the queue: say so.
  const roleColumns = new Set([roles.queue, roles.inProgress, roles.inReview, ...roles.done]);
  const showOutsideQueue = !inQueue && !!queueColumn && !!onApprove && !roleColumns.has(card.column);
  // The verification gate asks a reviewer, who answers each acceptance criterion (ADR 0036).
  const reviewerOn = useSettings((s) => s.settings?.agents.verification.reviewer === true);
  const headingId = useId();
  const columnRef = useRef<HTMLSelectElement>(null);
  const [descDirty, setDescDirty] = useState(false);
  const [commentDirty, setCommentDirty] = useState(false);
  useEffect(() => onDirtyChange(descDirty || commentDirty), [descDirty, commentDirty, onDirtyChange]);
  // Closing the panel leaves nothing typed behind.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const update = (patch: Omit<Extract<BoardOp, { op: 'update_card' }>, 'op' | 'cardId'>) => apply([{ op: 'update_card', cardId: card.id, ...patch }]);
  const setProp = (p: BoardProperty, v: BoardValueInput) => update({ props: { [p.id]: v } });

  // Linked designs (kanban-boards.md › Designs): shown here, and given to the agent Start an agent opens.
  const linkable = useLinkableDesigns(meta.projectId);
  const startAgent = () =>
    guard(() => {
      const designs = designsForBuilder(card, meta.projectId, linkable);
      useRouter.getState().navigate('spawn', {
        ...(meta.projectId ? { projectId: meta.projectId } : {}),
        goal: goalForCard(board, card, { boardId: meta.id, boardTitle: meta.title }, { designs }),
        context: [{ kind: 'artifact', id: meta.id, title: meta.title }, ...designs.map((d) => ({ kind: 'artifact' as const, id: d.id, title: d.title }))],
        card: { boardId: meta.id, cardId: card.id },
      });
    });
  const deleteButton = <IconButton icon="trash" aria-label={`Delete ${card.title}`} title="Delete card" onClick={() => setConfirmDelete(true)} />;
  const openDesign = (id: string) => guard(() => useRouter.getState().navigate('artifacts', { artifactId: id, open: true }));

  // On a phone it is read before the card is approved. One keyed element among the same siblings, so React moves it when
  // the phone is turned, with the text being typed and its focus.
  const phone = usePhone();
  const description = (
    <DescriptionField
      key={`body-${card.id}`}
      boardId={meta.id}
      version={meta.version}
      body={card.body}
      onSave={(body, images) => apply([{ op: 'update_card', cardId: card.id, body }], images.length ? { images } : {})}
      onDirty={setDescDirty}
      announce={announce}
      criteriaTip={inQueue && reviewerOn}
    />
  );

  return (
    <ResizableAside
      panel={PANELS.boardCard}
      aria-labelledby={headingId}
      sheet={{ open: true, onClose, title: 'Card', actions: deleteButton }}
      className="min-h-0 flex flex-col bg-panel border-l border-line box-border"
    >
      {/* A phone has the sheet's own header. */}
      <div className="phone:hidden flex items-center gap-2 px-4 h-11 border-b border-line shrink-0">
        <span id={headingId} className="text-[12px] font-semibold text-ink-3 uppercase tracking-[0.04em]">
          Card
        </span>
        <span className="flex-1" />
        {deleteButton}
        <IconButton icon="close" aria-label="Close the card" title="Close (Esc)" onClick={onClose} />
      </div>
      <div className="relative flex-1 min-h-0 overflow-y-auto px-4 py-4 flex flex-col gap-5">
        <TitleField key={card.id} title={card.title} onCommit={(title) => void update({ title })} />

        <dl className="m-0 grid grid-cols-[minmax(96px,34%)_1fr] gap-x-3 gap-y-2 items-center text-[12.5px]">
          <dt className="text-ink-3">Column</dt>
          <dd className="m-0">
            <Select
              ref={columnRef}
              label="Column"
              hideLabel
              size={28}
              value={card.column}
              onChange={(e) => {
                const to = e.target.value;
                void apply([{ op: 'move_card', cardId: card.id, column: to }]).then((r) => r && announce(`Moved ${card.title} to ${board.columns.find((c) => c.id === to)?.name ?? ''}.`));
              }}
              options={board.columns.map((c) => ({ value: c.id, label: c.name }))}
            />
          </dd>
          {board.properties.map((p) => (
            <PropertyRow key={p.id} property={p} value={card.props[p.id]} onChange={(v) => void setProp(p, v)} />
          ))}
        </dl>
        <div>
          <Button size={28} variant="ghost" icon="settings" onClick={onEditProperties}>
            Edit properties
          </Button>
        </div>

        {phone && description}

        <IssueRow board={board} card={card} imported={issueImported} changed={issueChanged} onRefresh={onRefreshIssue} announce={announce} guard={guard} />

        {inQueue && approval?.state === 'changed' && approval.by !== 'setting' && (
          <ChangesSection key={`changed-${card.id}`} since="approval" boardId={meta.id} version={approval.approvedVersion} hash={approval.approvedHash} board={board} card={card} />
        )}
        {inQueue && approval !== undefined && <ApprovalRow card={card} approval={approval} onApprove={onApprove} announce={announce} />}
        {inQueue && triageOn && approval?.state === 'approved' && approval.by !== 'setting' && <TriageRow card={card} triage={approval.triage} onApprove={onApprove} announce={announce} />}
        {inQueue && approval?.state === 'approved' && approval.triage && approval.triage.approvedVersion < meta.version && (
          <ChangesSection key={`triage-${card.id}`} since="triage" boardId={meta.id} version={approval.triage.approvedVersion} board={board} card={card} />
        )}
        {showOutsideQueue && (
          <OutsideQueueRow
            queueName={queueColumn!.name}
            onMove={() => {
              // The row (and its focused button) goes once the card is in the queue: keep keyboard focus in the panel.
              // On a phone Column is above the whole description: stay here, where the row says Approved next.
              columnRef.current?.focus({ preventScroll: phone });
              void apply([{ op: 'move_card', cardId: card.id, column: queueColumn!.id }]).then((r) => r && announce(`Moved ${card.title} to ${queueColumn!.name}.`));
            }}
          />
        )}

        <BlockersField board={board} card={card} apply={apply} announce={announce} onOpenCard={onOpenCard} />

        <FoundOnTheWay board={board} card={card} onOpenCard={onOpenCard} />

        <CardDesigns card={card} linkable={linkable} apply={apply} announce={announce} onOpenDesign={openDesign} />

        <section aria-label="Agents" className="flex flex-col gap-2">
          <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Agents</h4>
          {card.agents.length === 0 && <p className="m-0 text-[12.5px] text-ink-3">No agent has worked on this card yet.</p>}
          <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
            {[...card.agents].reverse().map((id) => {
              const a = agents[id];
              const state = a && cardAgentState(a);
              return (
                <li key={id} className="flex flex-wrap items-center gap-2 min-w-0 text-[12.5px]">
                  {a && state ? (
                    <>
                      <StatusDot color={state.color} />
                      <a
                        href="#focus"
                        className="flex-1 min-w-0 truncate touch:py-3.5 text-link hover:text-link-hover"
                        onClick={(e) => {
                          e.preventDefault();
                          useRouter.getState().navigate('focus', { agentId: a.id });
                        }}
                      >
                        {a.title}
                      </a>
                      <AgentStateText state={state} />
                      {canOpenReview(a) && (
                        <div className="basis-full pl-4">
                          <Button size={28} icon="eye" aria-label={`Open review of ${a.title}`} onClick={() => guard(() => useRouter.getState().navigate('review', { agentId: a.id }))}>
                            Open review
                          </Button>
                        </div>
                      )}
                      {a.reviewVerdict?.criteria?.length ? (
                        // The reviewer's answer for each acceptance criterion of the card.
                        <div className="basis-full pl-4 pt-1">
                          <CriteriaChecklist criteria={a.reviewVerdict.criteria} changed={a.reviewVerdict.criteriaChanged} compact />
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <StatusDot />
                      <span className="flex-1 min-w-0 truncate text-ink-3">An agent that is no longer on the Agents screen</span>
                      <Button size={28} variant="ghost" onClick={() => void apply([{ op: 'unlink_agent', cardId: card.id, agentId: id }])}>
                        Remove
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div>
            <Button size={32} variant="primary" icon="agents" onClick={startAgent}>
              Start an agent
            </Button>
          </div>
          <p className="m-0 text-[11.5px] text-ink-3 leading-[1.5]">The agent gets the card as its task and keeps it up to date on the board.</p>
        </section>

        {!phone && description}

        <Comments card={card} agents={agents} apply={apply} onDirty={setCommentDirty} />
      </div>
      {confirmDelete && (
        <DeleteCardDialog
          title={card.title}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            void apply([{ op: 'delete_card', cardId: card.id }]).then((r) => {
              if (!r) return;
              announce(`Deleted ${card.title}.`);
              // The card is gone: nothing typed in it is left to keep.
              onDirtyChange(false);
              onClose();
            });
          }}
        />
      )}
    </ResizableAside>
  );
}

const approvedDate = (ts: number) => new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * A card in the queue column: whether a person approved it (ADR 0037). Approvals live in oIDE's
 * database, never in the board file; an edit of the title, body or blockers after it needs a new one.
 */
/**
 * The card's GitHub issue (kanban-boards.md › Sources): the link (opened in the browser), and for a card
 * oIDE imported, Refresh from issue. The body changes only on that click, never on a sync.
 */
function IssueRow({ board, card, imported, changed, onRefresh, announce, guard }: { board: KanbanBoard; card: BoardCard; imported: boolean; changed: boolean; onRefresh?: (() => Promise<boolean>) | undefined; announce: (m: string) => void; guard: (action: () => void) => void }) {
  const [busy, setBusy] = useState(false);
  const url = cardIssueUrl(board, card);
  if (!url) return null;
  const refresh = () =>
    guard(() => {
      if (!onRefresh) return;
      setBusy(true);
      void onRefresh()
        .then((ok) => ok && announce(`Refreshed ${card.title} from its issue.`))
        .finally(() => setBusy(false));
    });
  return (
    <section aria-label="GitHub issue" className={cn('flex flex-col gap-2 rounded-lg border p-3', changed ? 'border-warn-line bg-warn-bg' : 'border-line-2 bg-card')}>
      <div className="flex items-center gap-2 min-w-0 text-[12.5px]">
        <Icon name="link" size={14} />
        <span className="text-ink-3 shrink-0">{imported ? 'Imported from' : 'Issue'}</span>
        <a
          href={url}
          className="min-w-0 truncate touch:py-3.5 text-link hover:text-link-hover font-mono text-[12px]"
          title={url}
          onClick={(e) => {
            e.preventDefault();
            void oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(`Could not open the issue: ${ipcErrorMessage(err)}`, 'error'));
          }}
        >
          {issueLabel(url)}
        </a>
      </div>
      {changed && <p className="m-0 text-[12px] text-warn">The issue changed on GitHub since this card was written from it.</p>}
      {imported && onRefresh && (
        <div>
          <Button size={28} variant={changed ? 'primary' : 'ghost'} icon="refresh" onClick={refresh} disabled={busy} title="Replace the description with the issue's text as it is on GitHub now">
            {busy ? 'Refreshing…' : 'Refresh from issue'}
          </Button>
        </div>
      )}
    </section>
  );
}

function ApprovalRow({ card, approval, onApprove, announce }: { card: BoardCard; approval: CardApproval | null; onApprove?: (cardId: string) => Promise<boolean>; announce: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const ok = approval?.state === 'approved';
  const lineRef = useRef<HTMLSpanElement>(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  return (
    <section aria-label="Approval" className={cn('flex items-center gap-2 flex-wrap rounded-lg border px-3 py-2 text-[12.5px]', ok ? 'border-ok-line bg-ok-bg' : 'border-warn-line bg-warn-bg')}>
      <Icon name={ok ? 'check' : 'warning'} size={14} className={ok ? 'text-ok' : 'text-warn'} />
      <span ref={lineRef} className={cn('flex-1 min-w-0', ok ? 'text-ink-2' : 'text-warn')}>{approvalText(approval ?? undefined, approvedDate)}</span>
      <OnceTip id="board.queue-approves" anchorRef={lineRef} when={ok && approval?.by !== 'setting'} placement="bottom" title={APPROVAL_TIPS.approved.title}>
        {APPROVAL_TIPS.approved.body}
      </OnceTip>
      <OnceTip id="board.changed-since-approved" anchorRef={approveRef} when={approval?.state === 'changed' && !!onApprove} placement="bottom" title={APPROVAL_TIPS.changed.title}>
        {APPROVAL_TIPS.changed.body}
      </OnceTip>
      {!ok && onApprove && (
        <Button
          ref={approveRef}
          size={28}
          variant="primary"
          disabled={busy}
          title="Approve this card as it is now, so agents may pick it up"
          onClick={async () => {
            setBusy(true);
            const done = await onApprove(card.id);
            setBusy(false);
            if (done) announce(`Approved ${card.title}.`);
          }}
        >
          Approve
        </Button>
      )}
    </section>
  );
}

/**
 * Autopilot triage of an approved card (ADR 0057), under "Approved by you": "Triaged: ready · <date>", or
 * "Triage: needs you — <note>" (the agent's note, as plain text) with Approve as it is, or waiting for triage.
 */
function TriageRow({ card, triage, onApprove, announce }: { card: BoardCard; triage: CardTriage | undefined; onApprove?: ((cardId: string, ready?: boolean) => Promise<boolean>) | undefined; announce: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const verdict = triage?.verdict;
  if (verdict === 'ready') {
    return (
      <section aria-label="Triage" className="flex items-center gap-2 rounded-lg border border-line-2 px-3 py-2 text-[12.5px]">
        <Icon name="check" size={14} className="text-ok" />
        <span className="flex-1 min-w-0 text-ink-2">Triaged: ready · {approvedDate(triage!.at)}</span>
      </section>
    );
  }
  if (verdict === 'needs_person') {
    return (
      <section aria-label="Triage" className="flex flex-col gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2 text-[12.5px]">
        <p className="m-0 flex items-start gap-2 text-warn">
          <Icon name="warning" size={14} className="mt-[2px] shrink-0" />
          {/* The note is untrusted text from the triage agent: plain text, never Markdown or HTML. */}
          <span className="min-w-0 break-words whitespace-pre-wrap" data-testid="triage-note">
            Triage: needs you{triage?.note ? ` — ${triage.note}` : ''}
          </span>
        </p>
        {onApprove && (
          <div>
            <Button
              size={28}
              variant="primary"
              disabled={busy}
              title="Approve this card as it is now, without another triage round, so Autopilot may start it"
              onClick={async () => {
                setBusy(true);
                const done = await onApprove(card.id, true);
                setBusy(false);
                if (done) announce(`Approved ${card.title} as it is. Autopilot may start it.`);
              }}
            >
              Approve as it is
            </Button>
          </div>
        )}
      </section>
    );
  }
  return (
    <section aria-label="Triage" className="flex items-center gap-2 rounded-lg border border-line-2 px-3 py-2 text-[12.5px]">
      <Icon name="history" size={14} className="text-ink-3" />
      <span className="flex-1 min-w-0 text-ink-3">Triage: waiting for the board's triage agent before an agent starts it</span>
    </section>
  );
}

/** Unchanged lines kept around each change of the description diff; longer runs fold into "…". */
const DIFF_CONTEXT = 2;

/** The description diff with long unchanged runs folded (a run of one line is shown, not folded). */
export function foldDiff(lines: readonly DiffLine[]): Array<DiffLine | { kind: 'fold'; count: number }> {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - DIFF_CONTEXT), i + DIFF_CONTEXT + 1).some((l) => l.kind !== 'same'));
  const out: Array<DiffLine | { kind: 'fold'; count: number }> = [];
  for (let i = 0; i < lines.length; ) {
    if (near[i]) {
      out.push(lines[i++]!);
      continue;
    }
    let j = i;
    while (j < lines.length && !near[j]) j++;
    if (j - i === 1) out.push(lines[i]!);
    else out.push({ kind: 'fold', count: j - i });
    i = j;
  }
  return out;
}

/** The words around a card's changes: `triage` edits keep the approval (ADR 0057); after any other edit (`approval`) it no longer holds. */
const CHANGES_COPY = {
  triage: {
    heading: 'What triage changed',
    lead: 'Since you approved it. Its edits keep your approval: read them before Autopilot starts it.',
    gone: "What triage changed can't be shown: the version you approved is no longer in this board's history.",
  },
  approval: {
    heading: 'What changed since you approved it',
    lead: 'The text you approved against the card as it is now.',
    gone: "The earlier text is not available, so what changed can't be shown. Read the whole card before you approve it again.",
  },
} as const;
type ChangesSince = keyof typeof CHANGES_COPY;

/**
 * The card's title, description, blockers and designs as the person approved them (the board version `version`, from
 * its history) against now. `hash`: the card in that version must still hash to it, as a pull can replace a repo
 * board's snapshots. Says so when the approved text cannot be read.
 */
export function ChangesSection({ since, boardId, version, hash, board, card }: { since: ChangesSince; boardId: string; version: number | undefined; hash?: string | undefined; board: KanbanBoard; card: BoardCard }) {
  const [then, setThen] = useState<{ board: KanbanBoard; card: BoardCard } | null | 'gone'>(null);
  useEffect(() => {
    if (version === undefined) return setThen('gone');
    let live = true;
    oide
      .invoke('artifacts.readVersion', { id: boardId, version })
      .then(({ content }) => {
        const old = parseBoard(content);
        const c = old.cards.find((x) => x.id === card.id);
        if (live) setThen(c && (hash === undefined || cardContentHash(c) === hash) ? { board: old, card: c } : 'gone');
      })
      .catch(() => live && setThen('gone'));
    return () => {
      live = false;
    };
  }, [boardId, version, hash, card.id]);
  if (then === null) return null;
  if (then === 'gone') {
    return (
      <section aria-label={CHANGES_COPY[since].heading} className="rounded-lg border border-line-2 px-3 py-2 text-[12px] text-ink-3">
        {CHANGES_COPY[since].gone}
      </section>
    );
  }
  const changes = cardChanges(then, { board, card });
  if (!changes) {
    if (since === 'triage') return null;
    // The approval no longer holds, yet nothing came or went: say so rather than show nothing above Approve.
    return (
      <section aria-label={CHANGES_COPY[since].heading} className="rounded-lg border border-line-2 px-3 py-2 text-[12px] text-ink-3">
        The title and description read the same. Only the order of its blockers or linked designs changed.
      </section>
    );
  }
  return <CardChangesView since={since} changes={changes} />;
}

function CardChangesView({ since, changes }: { since: ChangesSince; changes: CardChanges }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 rounded-lg border border-line-2 bg-card px-3 py-2.5 text-[12.5px]">
      <h3 id={headingId} className="m-0 text-[12.5px] font-semibold text-ink">
        {CHANGES_COPY[since].heading}
      </h3>
      <p className="m-0 text-[12px] text-ink-3">{CHANGES_COPY[since].lead}</p>
      {changes.title && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11.5px] text-ink-3">Title</span>
          <del className="text-bad break-words">{changes.title.before}</del>
          <ins className="text-ok no-underline break-words">{changes.title.after}</ins>
        </div>
      )}
      {changes.body && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11.5px] text-ink-3">Description</span>
          <ol aria-label="Description changes" className="list-none m-0 p-0 font-mono text-[11.5px] leading-[1.5] rounded-md border border-line-2 overflow-x-auto">
            {foldDiff(changes.body).map((l, i) =>
              l.kind === 'fold' ? (
                <li key={i} className="px-2 text-ink-3">
                  … {l.count} unchanged {l.count === 1 ? 'line' : 'lines'}
                </li>
              ) : (
                <li key={i} className={cn('px-2 whitespace-pre-wrap break-words', l.kind === 'removed' ? 'bg-bad-bg text-bad' : l.kind === 'added' ? 'bg-ok-bg text-ok' : 'text-ink-3')}>
                  <span aria-hidden="true">{l.kind === 'removed' ? '- ' : l.kind === 'added' ? '+ ' : '  '}</span>
                  <span className="sr-only">{l.kind === 'removed' ? 'Removed: ' : l.kind === 'added' ? 'Added: ' : ''}</span>
                  {l.text}
                </li>
              ),
            )}
          </ol>
        </div>
      )}
      {changes.blockers && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11.5px] text-ink-3">Blocked by</span>
          <ul className="list-none m-0 p-0">
            {changes.blockers.added.map((t) => (
              <li key={`+${t}`} className="text-ok break-words">
                Added: {t}
              </li>
            ))}
            {changes.blockers.removed.map((t) => (
              <li key={`-${t}`} className="text-bad break-words">
                Removed: {t}
              </li>
            ))}
          </ul>
        </div>
      )}
      {changes.designs && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11.5px] text-ink-3">Linked designs</span>
          {changes.designs.added > 0 && <span className="text-ok">Added: {changes.designs.added}</span>}
          {changes.designs.removed > 0 && <span className="text-bad">Removed: {changes.designs.removed}</span>}
        </div>
      )}
    </section>
  );
}

/**
 * A card outside the queue column (a backlog): only cards in the queue can be approved, and the user moving a card
 * there approves it (BoardViewer sends what the card looked like). So the row offers that move rather than an
 * Approve that cannot be pressed. The move applies at once and this row goes, so the panel moves focus to Column.
 */
function OutsideQueueRow({ queueName, onMove }: { queueName: string; onMove: () => void }) {
  const touch = useTouch();
  return (
    <section aria-label="Approval" className="flex items-center gap-2 flex-wrap rounded-lg border border-line-2 px-3 py-2 text-[12.5px]">
      <span className="flex-1 min-w-0 text-ink-3">Not in {queueName}, so no agent picks it up.{touch && ' Moving it there approves it for an agent.'}</span>
      <Tooltip content={`Moves this card to ${queueName}, which approves it for an agent.`} placement="top-end" portal className="whitespace-normal! w-max max-w-[300px]">
        <Button size={28} variant="secondary" onClick={onMove}>
          Move to {queueName}
        </Button>
      </Tooltip>
    </section>
  );
}

/** "Blocked by": the cards this one waits for (search by title, remove), and the read-only "Blocks". */
/**
 * Found on the way (kanban-boards.md): the card whose agent filed this one with propose_card, and the
 * cards this card's agents filed. Nothing to edit: the link only says where a problem was seen.
 */
function FoundOnTheWay({ board, card, onOpenCard }: { board: KanbanBoard; card: BoardCard; onOpenCard?: ((id: string) => void) | undefined }) {
  const from = card.foundOn ? board.cards.find((c) => c.id === card.foundOn) : undefined;
  const found = board.cards.filter((c) => c.foundOn === card.id);
  if (!from && !found.length) return null;
  const link = (c: BoardCard) =>
    onOpenCard ? (
      <a
        href="#card"
        className="min-w-0 truncate touch:py-3.5 text-link hover:text-link-hover"
        onClick={(e) => {
          e.preventDefault();
          onOpenCard(c.id);
        }}
      >
        {c.title}
      </a>
    ) : (
      <span className="min-w-0 truncate">{c.title}</span>
    );
  return (
    <section aria-label="Found on the way" className="flex flex-col gap-2">
      <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Found on the way</h4>
      {from && (
        <p className="m-0 flex items-center gap-1.5 min-w-0 text-[12.5px]">
          <span className="text-ink-3 shrink-0">Found while working on</span>
          {link(from)}
        </p>
      )}
      {found.length > 0 && (
        <>
          <p className="m-0 text-[12.5px] text-ink-3">{found.length === 1 ? 'A problem its agents found outside this card:' : `${found.length} problems its agents found outside this card:`}</p>
          <ul className="list-none m-0 p-0 flex flex-col gap-1.5 text-[12.5px]">
            {found.map((c) => (
              <li key={c.id} className="flex min-w-0">
                {link(c)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function BlockersField({
  board,
  card,
  apply,
  announce,
  onOpenCard,
}: {
  board: KanbanBoard;
  card: BoardCard;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  announce: (m: string) => void;
  onOpenCard?: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const listId = useId();
  const blockers = blockersOf(board, card);
  const blocks = cardsBlockedBy(board, card);
  const done = new Set(resolveRoles(board).done);
  const columnOf = (c: BoardCard) => board.columns.find((x) => x.id === c.column);
  const set = (ids: string[], said: string) => void apply([{ op: 'update_card', cardId: card.id, blockedBy: ids }]).then((r) => r && announce(said));
  const full = blockers.length >= BOARD_LIMITS.blockedBy;
  const matches = searching && !full ? blockerCandidates(board, card, query) : [];
  const chip = (c: BoardCard, remove?: () => void) => {
    const col = columnOf(c);
    return (
      <li key={c.id} className="flex items-center gap-2 min-w-0 rounded-md border border-line-2 bg-card px-2 py-1">
        {onOpenCard ? (
          <a
            href="#card"
            className="flex-1 min-w-0 truncate touch:py-3 text-link hover:text-link-hover"
            onClick={(e) => {
              e.preventDefault();
              onOpenCard(c.id);
            }}
          >
            {c.title}
          </a>
        ) : (
          <span className="flex-1 min-w-0 truncate">{c.title}</span>
        )}
        {col && (
          <span className="shrink-0 rounded-[4px] border px-1.5 text-[11px] leading-[18px]" style={chipStyle(col.color)} title={done.has(col.id) ? `${col.name} (done)` : col.name}>
            {col.name}
          </span>
        )}
        {remove && <IconButton icon="close" size={28} iconSize={12} aria-label={`Stop waiting for ${c.title}`} title="Remove" onClick={remove} />}
      </li>
    );
  };
  return (
    <section aria-label="Blocked by" className="flex flex-col gap-2">
      <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Blocked by</h4>
      {blockers.length > 0 ? (
        <ul className="list-none m-0 p-0 flex flex-col gap-1.5 text-[12.5px]">
          {blockers.map((b) =>
            chip(b, () =>
              set(
                (card.blockedBy ?? []).filter((x) => x !== b.id),
                `${card.title} no longer waits for ${b.title}.`,
              ),
            ),
          )}
        </ul>
      ) : (
        <p className="m-0 text-[12.5px] text-ink-3">Pick cards this one waits for.</p>
      )}
      {!full && (
        <div className="flex flex-col gap-1">
          <input
            type="search"
            aria-label="Add a card this one waits for"
            aria-controls={listId}
            placeholder="Add a blocker: search cards by title…"
            value={query}
            maxLength={200}
            onFocus={() => setSearching(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearching(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setQuery('');
                setSearching(false);
              }
            }}
            className="w-full h-7 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[12.5px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
          />
          {searching && (
            <ul id={listId} aria-label="Cards to wait for" className="list-none m-0 p-0 flex flex-col gap-0.5 text-[12.5px]">
              {matches.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      set([...(card.blockedBy ?? []), c.id], `${card.title} now waits for ${c.title}.`);
                      setQuery('');
                      setSearching(false);
                    }}
                    className="w-full touch:min-h-11 flex items-center gap-2 text-left rounded-md px-2 py-1 hover:bg-raised focus-visible:bg-raised outline-none"
                  >
                    <Icon name="plus" size={12} className="text-ink-3 shrink-0" />
                    <span className="flex-1 min-w-0 truncate text-ink">{c.title}</span>
                    <span className="shrink-0 text-[11px] text-ink-3">{columnOf(c)?.name}</span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && <li className="px-2 py-1 text-ink-3">{query.trim() ? 'No card matches.' : 'No other card to wait for.'}</li>}
            </ul>
          )}
        </div>
      )}
      {blocks.length > 0 && (
        <>
          <h4 className="m-0 mt-1 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Blocks</h4>
          <ul aria-label="Blocks" className="list-none m-0 p-0 flex flex-col gap-1.5 text-[12.5px]">
            {blocks.map((b) => chip(b))}
          </ul>
        </>
      )}
    </section>
  );
}

/** The title: saved on blur or Enter, put back on Esc; an agent's new title shows unless you are typing. */
function TitleField({ title, onCommit }: { title: string; onCommit: (title: string) => void }) {
  const [value, setValue] = useState(title);
  const editing = useRef(false);
  const cancelling = useRef(false);
  useEffect(() => {
    if (!editing.current) setValue(title);
  }, [title]);
  const commit = () => {
    editing.current = false;
    const t = value.trim();
    if (t && t !== title && !cancelling.current) onCommit(t);
    else setValue(title);
  };
  return (
    <textarea
      aria-label="Title"
      value={value}
      rows={Math.min(5, Math.max(1, Math.ceil(value.length / 34)))}
      maxLength={500}
      onFocus={() => (editing.current = true)}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          // The blur runs `commit` at once, before React renders the old title again.
          cancelling.current = true;
          (e.target as HTMLTextAreaElement).blur();
          cancelling.current = false;
        }
      }}
      className="w-full resize-none phone:field-sizing-content phone:shrink-0 bg-transparent border border-transparent rounded-md px-1 -mx-1 touch:py-[10px] text-[18px] font-semibold text-ink leading-[1.35] outline-none hover:border-line-2 focus:border-accent"
    />
  );
}

/** One property: a select, chips to toggle, or a field for its type. Text fields save on blur / Enter. */
function PropertyRow({ property: p, value, onChange }: { property: BoardProperty; value: BoardCard['props'][string] | undefined; onChange: (v: BoardValueInput) => void }) {
  const id = useId();
  return (
    <>
      {/* Each editor carries the property's name as its own label. */}
      <dt className="text-ink-3 truncate phone:whitespace-normal phone:break-words" title={p.name}>
        {p.name}
      </dt>
      <dd className="m-0 min-w-0">
        {p.type === 'select' ? (
          <Select
            id={id}
            label={p.name}
            hideLabel
            size={28}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value || null)}
            options={[{ value: '', label: 'Empty' }, ...(p.options ?? []).map((o) => ({ value: o.id, label: o.name }))]}
          />
        ) : p.type === 'multi_select' ? (
          <MultiSelect id={id} property={p} value={Array.isArray(value) ? value : []} onChange={onChange} />
        ) : p.type === 'checkbox' ? (
          <Checkbox id={id} checked={value === true} onChange={(on) => onChange(on)} label={<span className="sr-only">{p.name}</span>} />
        ) : (
          <TextValue id={id} property={p} value={value === undefined ? '' : String(value)} onChange={onChange} />
        )}
      </dd>
    </>
  );
}

function TextValue({ id, property: p, value, onChange }: { id: string; property: BoardProperty; value: string; onChange: (v: BoardValueInput) => void }) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  const commit = (next = draft) => {
    editing.current = false;
    if (next === value) return;
    if (!next.trim()) return onChange(null);
    onChange(p.type === 'number' ? Number(next) : next);
  };
  const type = p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : p.type === 'url' ? 'url' : 'text';
  return (
    <input
      id={id}
      aria-label={p.name}
      type={type}
      value={draft}
      placeholder="Empty"
      maxLength={2000}
      onFocus={() => (editing.current = true)}
      onChange={(e) => {
        setDraft(e.target.value);
        // A date picker has no typing to wait for.
        if (type === 'date') commit(e.target.value);
      }}
      onBlur={() => commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        else if (e.key === 'Escape') {
          e.stopPropagation();
          editing.current = false;
          setDraft(value);
        }
      }}
      className={cn('w-full h-7 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[12.5px] text-ink outline-none focus:border-accent placeholder:text-ink-4', p.type === 'url' && 'font-mono text-[12px]')}
    />
  );
}

function MultiSelect({ id, property: p, value, onChange }: { id: string; property: BoardProperty; value: string[]; onChange: (v: BoardValueInput) => void }) {
  const [adding, setAdding] = useState('');
  const toggle = (optionId: string) => onChange(value.includes(optionId) ? value.filter((x) => x !== optionId) : [...value, optionId]);
  return (
    <div className="flex flex-col gap-1.5">
      <ul id={id} aria-label={p.name} className="list-none m-0 p-0 flex flex-wrap gap-1">
        {(p.options ?? []).map((o) => {
          const on = value.includes(o.id);
          return (
            <li key={o.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => toggle(o.id)}
                className={cn('h-6 touch:min-h-11 touch:min-w-11 touch:justify-center touch:px-2.5 px-1.5 rounded-[5px] border text-[11.5px] inline-flex items-center gap-1', !on && 'opacity-60 border-dashed')}
                style={on ? chipStyle(o.color) : { borderColor: 'var(--color-line-3)', color: 'var(--color-ink-3)' }}
              >
                {on && <Icon name="check" size={11} />}
                {o.name}
              </button>
            </li>
          );
        })}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = adding.trim();
          if (!name) return;
          // A new name adds the option and selects it.
          onChange([...value, name]);
          setAdding('');
        }}
      >
        <input
          aria-label={`Add an option to ${p.name}`}
          value={adding}
          maxLength={100}
          placeholder="Add an option…"
          onChange={(e) => setAdding(e.target.value)}
          className="w-full h-7 touch:min-h-11 px-2 rounded-md border border-line-2 bg-transparent text-[12px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
        />
      </form>
    </div>
  );
}

/**
 * The card's Markdown description: rendered, with Edit (Ctrl/Cmd+Enter saves, Esc cancels).
 * `criteriaTip`: the card is in the queue and the reviewer is on, so teach Add acceptance criteria.
 * Images (kanban-boards.md › Images): paste or drop a screenshot into the text box, or Add image; each
 * becomes `![Screenshot](images/<hash>.png)` and goes to main with the save. Click one to see it large.
 */
function DescriptionField({
  boardId,
  version,
  body,
  onSave,
  onDirty,
  announce,
  criteriaTip = false,
}: {
  boardId: string;
  version: number;
  body: string;
  onSave: (body: string, images: CardImageUpload[]) => Promise<BoardOpResult[] | null>;
  onDirty: (dirty: boolean) => void;
  announce: (message: string) => void;
  criteriaTip?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const headingIdBase = useId();
  const [draft, setDraft] = useState(body);
  useEffect(() => onDirty(editing && draft !== startedFrom.current), [editing, draft, onDirty]);
  const [busy, setBusy] = useState(false);
  const startedFrom = useRef(body);
  /** An agent saved another text while you were editing (yours stays in the box until you save or cancel). */
  const changedMeanwhile = editing && body !== draft && body !== startedFrom.current;
  /** Leave editing; says "nothing typed" at once (the effect below would say it only after the next render). */
  const stop = () => {
    setEditing(false);
    onDirty(false);
  };
  const edit = () => {
    startedFrom.current = body;
    setDraft(body);
    setPending({});
    setEditing(true);
  };
  const textarea = useRef<HTMLTextAreaElement>(null);
  const addCriteriaRef = useRef<HTMLButtonElement>(null);
  /** Where to put the cursor once the text box shows the new draft (after "Add acceptance criteria"). */
  const [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    const el = textarea.current;
    if (cursor === null || !el) return;
    el.focus();
    el.setSelectionRange(cursor, cursor);
    el.scrollTop = el.scrollHeight;
    setCursor(null);
  }, [cursor, draft, editing]);
  const current = editing ? draft : body;
  const hasCriteria = hasAcceptanceCriteriaHeading(current);
  /** Appends the heading and one empty item (once: the button goes when the text has the heading). */
  const addCriteria = () => {
    const next = withAcceptanceCriteria(current);
    if (!editing) startedFrom.current = body;
    setDraft(next.body);
    setEditing(true);
    setCursor(next.cursor);
  };
  /** Images pasted or dropped since editing began, by path (sent with the save that shows them). */
  const [pending, setPending] = useState<Record<string, PendingCardImage>>({});
  const touch = useTouch();
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const shown = useCardImages(boardId, body, version);
  const draftSaved = useCardImages(boardId, editing ? draft : '', version);
  const draftRefs = editing ? cardImageRefs(draft) : [];
  const urlOf = (path: string) => pending[path]?.url ?? draftSaved[path];
  /** Read the images and put each one's Markdown where the cursor is. */
  const addImages = async (files: File[]) => {
    const el = textarea.current;
    let text = el?.value ?? draft;
    let at = el ? el.selectionEnd : text.length;
    const added: PendingCardImage[] = [];
    for (const f of files) {
      const img = await readCardImage(f);
      if (typeof img === 'string') {
        toast(img, 'error');
        continue;
      }
      added.push(img);
      const next = insertImageMarkdown(text, at, cardImageMarkdown(img.path));
      text = next.text;
      at = next.cursor;
    }
    if (!added.length) return;
    setPending((p) => ({ ...p, ...Object.fromEntries(added.map((i) => [i.path, i])) }));
    setDraft(text);
    setCursor(at);
    announce(added.length === 1 ? 'Added an image to the description.' : `Added ${added.length} images to the description.`);
  };
  const save = async () => {
    // Only the pasted images the text still shows go to main (a removed one is simply dropped).
    const uploads = cardImageRefs(draft).flatMap((r) => (pending[r.path] ? [{ path: r.path, data: pending[r.path]!.data }] : []));
    if (uploads.length > CARD_IMAGE_LIMITS.perSave) {
      toast(`Save at most ${CARD_IMAGE_LIMITS.perSave} new images at once: save, then add the rest.`, 'error');
      return;
    }
    setBusy(true);
    for (const u of uploads) rememberCardImage(boardId, u.path, pending[u.path]!.url);
    const res = draft === body ? [] : await onSave(draft, uploads);
    setBusy(false);
    if (res) {
      setPending({});
      stop();
    }
  };
  return (
    <section aria-label="Description" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Description</h4>
        <span className="flex-1" />
        {!editing && (
          <Button size={28} variant="ghost" icon="pencil" onClick={edit}>
            Edit
          </Button>
        )}
      </div>
      {editing ? (
        <>
          {changedMeanwhile && (
            <p role="status" className="m-0 text-[12px] text-warn">
              The description changed while you were editing. Saving keeps yours (the other text stays in History).
            </p>
          )}
          <textarea
            ref={textarea}
            aria-label="Description (Markdown)"
            aria-describedby={`${headingIdBase}-images`}
            autoFocus
            value={draft}
            rows={12}
            maxLength={50_000}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              // Spreadsheet cells come with a picture of them too: text on the clipboard stays a text paste.
              if (e.clipboardData?.getData?.('text/plain')) return;
              const files = imageFiles(e.clipboardData?.files);
              if (!files.length) return;
              e.preventDefault();
              void addImages(files);
            }}
            onDragOver={(e) => {
              if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file' && i.type.startsWith('image/'))) e.preventDefault();
            }}
            onDrop={(e) => {
              const files = imageFiles(e.dataTransfer?.files);
              if (!files.length) return;
              e.preventDefault();
              void addImages(files);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void save();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                stop();
              }
            }}
            // By touch it leaves room for Save under it when the keyboard scrolls it into view.
            className="w-full resize-y touch:max-h-[calc(var(--app-height)*0.45)] touch:scroll-mb-28 rounded-md border border-line-3 bg-card px-2.5 py-2 font-mono text-[12.5px] leading-[1.55] text-ink outline-none focus:border-accent"
          />
          {draftRefs.length > 0 && (
            <ul aria-label="Images in the description" className="list-none m-0 p-0 flex flex-wrap gap-2">
              {draftRefs.map((r) => {
                const url = urlOf(r.path);
                return (
                  <li key={r.path} className="w-[72px] h-[54px] rounded-md border border-line-2 bg-chrome overflow-hidden grid place-items-center">
                    {url ? <img src={url} alt={r.alt || 'Image'} className="max-w-full max-h-full object-contain" /> : <Icon name="warning" size={14} className="text-ink-3" aria-label="Image not found" />}
                  </li>
                );
              })}
            </ul>
          )}
          <p id={`${headingIdBase}-images`} className="m-0 text-[11.5px] text-ink-3">
            {touch ? 'Add a photo or a screenshot' : 'Paste or drop a screenshot'} to show it to the agent (PNG, JPEG, GIF or WebP).
          </p>
          <div className="flex gap-2">
            <Button size={28} variant="primary" onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button size={28} variant="ghost" onClick={stop}>
              Cancel
            </Button>
            <span className="flex-1" />
            <Button size={28} variant="ghost" icon="plus" onClick={() => fileInput.current?.click()} title="Add a screenshot or other image from a file">
              Add image
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              hidden
              aria-label="Image to add"
              onChange={(e) => {
                const files = imageFiles(e.target.files);
                e.target.value = '';
                if (files.length) void addImages(files);
              }}
            />
          </div>
        </>
      ) : body.trim() ? (
        <MarkdownView
          source={body}
          images={shown}
          className="text-[13px]"
          onClickCapture={(e) => {
            const img = (e.target as HTMLElement).closest('img[data-card-image]');
            if (!(img instanceof HTMLImageElement)) return;
            e.preventDefault();
            setZoom({ src: img.src, alt: img.alt });
          }}
        />
      ) : (
        <button type="button" onClick={edit} className="text-left text-[12.5px] text-ink-3 rounded-md border border-dashed border-line-3 px-3 py-2.5 hover:text-ink-2">
          Add a description: the spec an agent builds from (Markdown).
        </button>
      )}
      {!hasCriteria && (
        <div>
          <Button ref={addCriteriaRef} size={28} variant="ghost" icon="plus" onClick={addCriteria} title="Adds an Acceptance criteria list: the reviewer answers each item">
            Add acceptance criteria
          </Button>
        </div>
      )}
      <OnceTip id="board.add-criteria" anchorRef={addCriteriaRef} when={criteriaTip && !hasCriteria} placement="left" title="Tell the reviewer what done means">
        Add acceptance criteria as a checklist: the reviewer checks each one.
      </OnceTip>
      {zoom && (
        <Dialog open onClose={() => setZoom(null)} title={zoom.alt || 'Image'} width={1100} showClose>
          <img src={zoom.src} alt={zoom.alt || 'Image'} className="block max-w-full max-h-[75vh] mx-auto object-contain rounded-md" />
        </Dialog>
      )}
    </section>
  );
}

function Comments({
  card,
  agents,
  apply,
  onDirty,
}: {
  card: BoardCard;
  agents: Record<string, AgentSummary | undefined>;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => onDirty(text.trim() !== ''), [text, onDirty]);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    const res = await apply([{ op: 'add_comment', cardId: card.id, text: t }]);
    setBusy(false);
    if (res) {
      setText('');
      onDirty(false);
    }
  };
  const who = (author: string, name: string | undefined) => commentAuthorLabel(author, name, (id) => agents[id]?.title);
  // The current answer first: the newest gate state oIDE wrote, pinned above the comments (once there are others).
  const gate = card.comments.length > 1 ? latestGateComment(card) : undefined;
  const gateOk = gateLineVerified(gate?.line);
  return (
    <section aria-label="Comments" className="flex flex-col gap-2">
      <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Comments{card.comments.length ? ` (${card.comments.length})` : ''}</h4>
      {gate && (
        <div role="note" aria-label="Latest gate state" className="flex items-start gap-2 rounded-lg border border-line-3 bg-panel px-3 py-2">
          <Icon name={gateOk ? 'check' : 'warning'} size={14} className={cn('mt-0.5 shrink-0', gateOk ? 'text-ok' : 'text-warn')} />
          <div className="flex-1 min-w-0 flex flex-col gap-0.5">
            <span className="text-[11px] text-ink-3">Latest gate state · {relativeTime(gate.comment.ts)}</span>
            <span className="text-[12.5px] text-ink-2 leading-[1.5] break-words">{gate.line}</span>
          </div>
        </div>
      )}
      <ol className="list-none m-0 p-0 flex flex-col gap-2.5">
        {card.comments.map((m) => (
          <li key={m.id} className="group flex flex-col gap-1 rounded-lg border border-line-2 bg-card px-3 py-2">
            <div className="flex items-center gap-2 text-[11.5px]">
              {m.author !== 'user' && <Icon name="agents" size={12} className="text-ink-3" />}
              <span className="font-semibold text-ink-2 truncate">{who(m.author, m.authorName)}</span>
              <span className="text-ink-3 shrink-0">{relativeTime(m.ts)}</span>
              <span className="flex-1" />
              <button
                type="button"
                aria-label={`Delete comment by ${who(m.author, m.authorName)}`}
                title="Delete comment"
                onClick={() => void apply([{ op: 'delete_comment', cardId: card.id, commentId: m.id }])}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 touch:opacity-100 h-5 w-5 touch:min-h-11 touch:min-w-11 touch:-my-2 touch:-mr-3 grid place-items-center rounded text-ink-3 hover:text-bad"
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
            <p className="m-0 text-[12.5px] text-ink leading-[1.5] whitespace-pre-wrap break-words">{m.text}</p>
          </li>
        ))}
      </ol>
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          aria-label="Add a comment"
          rows={2}
          value={text}
          maxLength={5000}
          placeholder="Add a comment…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
          className="w-full resize-y touch:max-h-[calc(var(--app-height)*0.45)] touch:scroll-mb-16 rounded-md border border-line-3 bg-card px-2.5 py-2 text-[12.5px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
        />
        <div>
          <Button size={28} type="submit" disabled={!text.trim() || busy}>
            Comment
          </Button>
        </div>
      </form>
    </section>
  );
}
