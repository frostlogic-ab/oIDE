/**
 * A design's "On cards" (kanban-boards.md › Designs): the board cards that link it, each a link that
 * opens its board on that card, with the column it sits in, and how much of the design is built ("3 of
 * 7 done": the cards in a done column). In the details pane (a section) and in the open view (a header
 * strip whose "and N more" opens the full list; on a phone the whole strip does). Read from main (`artifacts.designCards`) and again
 * when a board changes.
 */
import { useEffect, useState } from 'react';
import type { ArtifactMeta, DesignCardLink, DesignCardLinks } from '@oide/protocol';
import { Button, Dialog, Icon } from '@oide/ui';
import { invokeOr, oide } from '../../lib/bridge';
import { usePhone } from '../../lib/phone';
import { useRouter } from '../../stores/router';
import { ArtifactHeaderStrip } from './ArtifactHeader';

type DesignCard = DesignCardLink;

const linkable = (meta: Pick<ArtifactMeta, 'kind'>) => meta.kind === 'design' || meta.kind === 'whiteboard';

const NONE: DesignCardLinks = { cards: [], total: 0, done: 0 };

/**
 * The cards that link `meta` (the first 50) and the counts over all of them: null until main answers;
 * none for other kinds. A failed read counts as none (a later read that fails keeps what was there).
 */
export function useDesignCardList(meta: Pick<ArtifactMeta, 'id' | 'kind'>): DesignCardLinks | null {
  const [cards, setCards] = useState<DesignCardLinks | null>(null);
  const on = linkable(meta);
  useEffect(() => {
    if (!on) return setCards(NONE);
    setCards(null);
    let live = true;
    const load = () =>
      void invokeOr('artifacts.designCards', { id: meta.id }, NONE).then(
        (c) => live && setCards(c),
        () => live && setCards((had) => had ?? NONE),
      );
    load();
    // A card linked, unlinked or moved is a board change; any artifact list change may be one.
    const off = oide.on('artifacts.changed', (e) => {
      if (e.change !== 'approval') load();
    });
    return () => {
      live = false;
      off();
    };
  }, [meta.id, on]);
  return cards;
}

/** The cards that link `meta` (none for other kinds, and until main answers). */
export function useDesignCards(meta: Pick<ArtifactMeta, 'id' | 'kind'>): DesignCardLinks {
  return useDesignCardList(meta) ?? NONE;
}

/** "3 of 7 done" (the cards in a done column, of every card that links the design, past the list's cap). */
export function designCardsProgress(links: Pick<DesignCardLinks, 'total' | 'done'>): string {
  return `${links.done} of ${links.total} done`;
}

export const openDesignCard = (c: Pick<DesignCard, 'boardId' | 'cardId'>) => useRouter.getState().navigate('artifacts', { artifactId: c.boardId, open: true, cardId: c.cardId });

function CardLink({ card, onOpen }: { card: DesignCard; onOpen?: () => void }) {
  return (
    <a
      href="#artifacts"
      className="min-w-0 truncate text-link hover:text-link-hover"
      title={`${card.cardTitle} (${card.boardTitle}): ${card.column || 'no column'}`}
      onClick={(e) => {
        e.preventDefault();
        onOpen?.();
        openDesignCard(card);
      }}
    >
      {card.cardTitle} <span className="text-ink-3">({card.boardTitle})</span>
    </a>
  );
}

/** The card's column; in the status green when it is done. */
export function CardStatus({ card }: { card: Pick<DesignCard, 'column' | 'done'> }) {
  if (!card.column) return null;
  return <span className={`shrink-0 text-[11.5px] ${card.done ? 'text-ok' : 'text-ink-3'}`}>{card.done ? `${card.column} (done)` : card.column}</span>;
}

/** Every linked card with its status: the details pane's list and the strip's full list. */
function CardList({ cards, onOpen }: { cards: readonly DesignCard[]; onOpen?: () => void }) {
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-1 touch:gap-0 text-[12.5px] touch:leading-[44px]">
      {cards.map((c) => (
        <li key={`${c.boardId}/${c.cardId}`} className="flex min-w-0 items-baseline gap-2">
          <CardLink card={c} onOpen={onOpen} />
          <CardStatus card={c} />
        </li>
      ))}
    </ul>
  );
}

/** The details pane's section; nothing when no card links the design. */
export function DesignCardsSection({ meta }: { meta: Pick<ArtifactMeta, 'id' | 'kind'> }) {
  const links = useDesignCards(meta);
  const { cards } = links;
  if (!cards.length) return null;
  return (
    <section aria-labelledby="art-on-cards" className="flex flex-col gap-2">
      <h3 id="art-on-cards" className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
        On cards <span className="normal-case tracking-normal font-normal">· {designCardsProgress(links)}</span>
      </h3>
      <CardList cards={cards} />
      {links.total > cards.length && <p className="m-0 text-[12px] text-ink-3">Showing the first {cards.length} of {links.total}.</p>}
    </section>
  );
}

/**
 * The open view's strip under the header; nothing when no card links the design. On a phone it is one button that opens
 * the full list: links side by side in a thin bar are too small for a finger.
 */
export function DesignCardsStrip({ meta }: { meta: Pick<ArtifactMeta, 'id' | 'kind'> }) {
  const links = useDesignCards(meta);
  const { cards } = links;
  const [all, setAll] = useState(false);
  const phone = usePhone();
  if (!cards.length) return null;
  const progress = (
    <span className="text-ink-3 shrink-0">
      On cards: <span className="text-ink-2">{designCardsProgress(links)}</span>
    </span>
  );
  return (
    <ArtifactHeaderStrip label="On cards" className="phone:p-0!">
      {phone ? (
        <button type="button" aria-haspopup="dialog" className="w-full min-h-11 px-3 flex items-center justify-between gap-2 text-left" onClick={() => setAll(true)}>
          {progress}
          <Icon name="chevron-right" size={14} className="shrink-0 text-ink-3" />
        </button>
      ) : (
        <>
          {progress}
          <span className="flex-1 min-w-0 flex items-center gap-3 overflow-hidden">
            {cards.slice(0, 3).map((c) => (
              <span key={`${c.boardId}/${c.cardId}`} className="flex min-w-0 items-baseline gap-1.5">
                <CardLink card={c} />
                <CardStatus card={c} />
              </span>
            ))}
            {links.total > 3 && (
              <button type="button" className="shrink-0 text-link hover:text-link-hover" onClick={() => setAll(true)}>
                and {links.total - 3} more
              </button>
            )}
          </span>
        </>
      )}
      {all && <DesignCardsDialog links={links} onClose={() => setAll(false)} />}
    </ArtifactHeaderStrip>
  );
}

/** Every card that links the design, with its status: the strip's "and N more", and the strip itself on a phone. */
function DesignCardsDialog({ links, onClose }: { links: DesignCardLinks; onClose: () => void }) {
  const { cards, total } = links;
  return (
    <Dialog
      open
      onClose={onClose}
      title="On cards"
      width={560}
      position="top"
      description={`${total === 1 ? 'One card links' : `${total} cards link`} this design: ${designCardsProgress(links)}.${total > cards.length ? ` Showing the first ${cards.length}.` : ''}`}
      footer={
        <Button size={32} onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="px-5 pt-4 pb-5">
        <CardList cards={cards} onOpen={onClose} />
      </div>
    </Dialog>
  );
}
