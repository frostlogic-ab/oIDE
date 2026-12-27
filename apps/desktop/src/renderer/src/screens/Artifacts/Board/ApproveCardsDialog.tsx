/**
 * "Approve 3 cards…" beside the Autopilot line: every card in the queue without a person's valid approval, with its
 * text, and a checkbox each (kanban-boards.md › Approval by a person). Approve approves the ticked ones, one by one.
 *
 * ADR 0037: an approval covers what the person saw. Each row keeps the card as it was shown (`shown`), and that very
 * card is what `onApprove` hashes; main refuses it when the card changed since. A card that changes while the list is
 * open shows its new text, loses its tick and says so, so a tick never carries over to text nobody read.
 */
import { useEffect, useRef, useState, type Ref } from 'react';
import { blockersOf, cardContentHash, type BoardCard, type KanbanBoard } from '@oide/protocol';
import { Button, Checkbox, Dialog, Icon } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage } from '../../../lib/bridge';
import { plural } from '../../../lib/format';
import { MarkdownView } from '../Preview';
import { approvalText, type CardApproval } from './boardModel';
import { useCardImages } from './cardImages';
import { ChangesSection } from './CardPanel';

/** A card as the list shows it; `changed`: it changed after the list was opened. */
type Shown = { card: BoardCard; changed: boolean };

export interface ApproveCardsDialogProps {
  boardId: string;
  board: KanbanBoard;
  /** The queue cards without a valid approval, as saved now (`cardsToApprove`). */
  cards: readonly BoardCard[];
  approvals: Record<string, CardApproval>;
  /** Approves the card as given here, or throws main's refusal (`conflict`: it changed since). */
  onApprove: (card: BoardCard) => Promise<void>;
  announce: (message: string) => void;
  onClose: () => void;
}

/** The rows after the board changed: new cards come in, gone ones leave, a changed one shows its new text. The same object when nothing did. */
function follow(shown: Record<string, Shown>, cards: readonly BoardCard[]): Record<string, Shown> {
  const next: Record<string, Shown> = {};
  let same = Object.keys(shown).length === cards.length;
  for (const card of cards) {
    const was = shown[card.id];
    if (was && cardContentHash(was.card) === cardContentHash(card)) next[card.id] = was;
    else {
      next[card.id] = { card, changed: !!was };
      same = false;
    }
  }
  return same ? shown : next;
}

export function ApproveCardsDialog({ boardId, board, cards, approvals, onApprove, announce, onClose }: ApproveCardsDialogProps) {
  const [shown, setShown] = useState(() => follow({}, cards));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Array<{ id: string; title: string; why: string }>>([]);
  const first = useRef<HTMLInputElement>(null);
  /** Closed: a run still going stops before its next card. */
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  useEffect(() => {
    const next = follow(shown, cards);
    if (next === shown) return;
    setShown(next);
    setTicked((t) => new Set([...t].filter((id) => next[id] && next[id] === shown[id])));
  }, [cards, shown]);

  const rows = cards.flatMap((c) => shown[c.id] ?? []);
  const chosen = rows.filter((r) => ticked.has(r.card.id));
  const tick = (id: string, on: boolean) =>
    setTicked((t) => {
      const next = new Set(t);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const approve = async () => {
    setBusy(true);
    setRefused([]);
    const failed: typeof refused = [];
    let done = 0;
    for (const { card } of chosen) {
      if (closed.current) break;
      try {
        await onApprove(card);
        done++;
      } catch (err) {
        const conflict = ipcErrorCode(err) === 'conflict';
        failed.push({ id: card.id, title: card.title, why: conflict ? 'It changed after you opened this list. Read it again, then tick it.' : ipcErrorMessage(err) });
        tick(card.id, false);
        if (conflict) setShown((s) => (s[card.id] ? { ...s, [card.id]: { ...s[card.id]!, changed: true } } : s));
      }
    }
    if (done) announce(`Approved ${plural(done, 'card')}.`);
    if (closed.current) return;
    setBusy(false);
    if (failed.length) setRefused(failed);
    else onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Approve cards"
      description="Agents may start on the cards you approve. Read each one, then tick it."
      width={720}
      position="top"
      initialFocus={first}
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" disabled={busy || chosen.length === 0} onClick={() => void approve()}>
            {busy ? 'Approving…' : chosen.length ? `Approve ${plural(chosen.length, 'card')}` : 'Approve'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 px-5 py-4">
        {refused.length > 0 && (
          <div role="alert" className="rounded-lg border border-warn-line bg-warn-bg px-3 py-2 text-[12.5px] text-warn">
            <p className="m-0 font-semibold">Not approved:</p>
            <ul className="list-none m-0 p-0">
              {refused.map((r) => (
                <li key={r.id} className="wrap-anywhere">
                  {r.title}: {r.why}
                </li>
              ))}
            </ul>
          </div>
        )}
        {rows.length === 0 && <p className="m-0 text-[12.5px] text-ink-3">No card waits for your approval.</p>}
        {rows.length > 1 && (
          <Checkbox
            className="text-[12.5px]"
            label="Select all"
            checked={chosen.length === rows.length}
            disabled={busy}
            onChange={(on) => setTicked(new Set(on ? rows.map((r) => r.card.id) : []))}
          />
        )}
        <ul aria-label="Cards to approve" className="list-none m-0 p-0 flex flex-col gap-3">
          {rows.map((r, i) => (
            <CardRow
              key={r.card.id}
              boardId={boardId}
              board={board}
              row={r}
              approval={approvals[r.card.id]}
              checked={ticked.has(r.card.id)}
              disabled={busy}
              onChange={(on) => tick(r.card.id, on)}
              checkboxRef={i === 0 ? first : undefined}
            />
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

/** One card: everything its approval covers (title, description, blockers, linked designs). */
function CardRow({ boardId, board, row, approval, checked, disabled, onChange, checkboxRef }: { boardId: string; board: KanbanBoard; row: Shown; approval: CardApproval | undefined; checked: boolean; disabled: boolean; onChange: (on: boolean) => void; checkboxRef?: Ref<HTMLInputElement> | undefined }) {
  const { card, changed } = row;
  const images = useCardImages(boardId, card.body);
  const blockers = blockersOf(board, card);
  const designs = card.designs?.length ?? 0;
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line-2 bg-panel px-3 py-2.5 text-[12.5px]">
      <Checkbox ref={checkboxRef} className="text-[13px] font-semibold wrap-anywhere" label={card.title} checked={checked} disabled={disabled} onChange={onChange} />
      {changed && (
        <p className="m-0 flex items-start gap-1.5 text-warn">
          <Icon name="warning" size={14} className="mt-[2px] shrink-0" />
          This card changed after you opened this list, so it is not approved. Read it again.
        </p>
      )}
      {approval?.state === 'changed' && <p className="m-0 text-warn">{approvalText(approval, () => '')}</p>}
      {approval?.state === 'changed' && approval.by !== 'setting' && (
        <ChangesSection since="approval" boardId={boardId} version={approval.approvedVersion} hash={approval.approvedHash} board={board} card={card} />
      )}
      {blockers.length > 0 && <p className="m-0 text-ink-3 wrap-anywhere">Blocked by: {blockers.map((b) => b.title).join(', ')}</p>}
      {designs > 0 && <p className="m-0 text-ink-3">{plural(designs, 'linked design')}</p>}
      {card.body.trim() ? <MarkdownView source={card.body} images={images} className="text-[13px]" /> : <p className="m-0 text-ink-3">No description.</p>}
    </li>
  );
}
