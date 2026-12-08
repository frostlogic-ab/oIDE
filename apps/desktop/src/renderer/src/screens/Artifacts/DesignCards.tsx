/**
 * A design's "On cards" (kanban-boards.md › Designs): the board cards that link it, each a link that
 * opens its board on that card. In the details pane (a section) and in the open view (a header strip).
 * Read from main (`artifacts.designCards`) and again when a board changes.
 */
import { useEffect, useState } from 'react';
import type { ArtifactMeta, CommandOutput } from '@oide/protocol';
import { invokeOr, oide } from '../../lib/bridge';
import { useRouter } from '../../stores/router';
import { ArtifactHeaderStrip } from './ArtifactHeader';

type DesignCard = CommandOutput<'artifacts.designCards'>[number];

const linkable = (meta: Pick<ArtifactMeta, 'kind'>) => meta.kind === 'design' || meta.kind === 'whiteboard';

/** The cards that link `meta` (empty for other kinds, and until main answers). */
export function useDesignCards(meta: Pick<ArtifactMeta, 'id' | 'kind'>): DesignCard[] {
  const [cards, setCards] = useState<DesignCard[]>([]);
  const on = linkable(meta);
  useEffect(() => {
    if (!on) return setCards([]);
    let live = true;
    const load = () => void invokeOr('artifacts.designCards', { id: meta.id }, [] as DesignCard[]).then((c) => live && setCards(c), () => undefined);
    load();
    // A card linked or unlinked is a board change; any artifact list change may be one.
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

const openCard = (c: DesignCard) => useRouter.getState().navigate('artifacts', { artifactId: c.boardId, open: true, cardId: c.cardId });

function CardLink({ card }: { card: DesignCard }) {
  return (
    <a
      href="#artifacts"
      className="min-w-0 truncate text-link hover:text-link-hover"
      title={`${card.cardTitle} (${card.boardTitle})`}
      onClick={(e) => {
        e.preventDefault();
        openCard(card);
      }}
    >
      {card.cardTitle} <span className="text-ink-3">({card.boardTitle})</span>
    </a>
  );
}

/** The details pane's section; nothing when no card links the design. */
export function DesignCardsSection({ meta }: { meta: Pick<ArtifactMeta, 'id' | 'kind'> }) {
  const cards = useDesignCards(meta);
  if (!cards.length) return null;
  return (
    <section aria-labelledby="art-on-cards" className="flex flex-col gap-2">
      <h3 id="art-on-cards" className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
        On cards
      </h3>
      <ul className="m-0 p-0 list-none flex flex-col gap-1 text-[12.5px]">
        {cards.map((c) => (
          <li key={`${c.boardId}/${c.cardId}`} className="flex min-w-0">
            <CardLink card={c} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The open view's strip under the header; nothing when no card links the design. */
export function DesignCardsStrip({ meta }: { meta: Pick<ArtifactMeta, 'id' | 'kind'> }) {
  const cards = useDesignCards(meta);
  if (!cards.length) return null;
  return (
    <ArtifactHeaderStrip label="On cards">
      <span className="text-ink-3 shrink-0">On cards:</span>
      <span className="flex-1 min-w-0 flex items-center gap-3 overflow-hidden">
        {cards.slice(0, 3).map((c) => (
          <CardLink key={`${c.boardId}/${c.cardId}`} card={c} />
        ))}
        {cards.length > 3 && <span className="text-ink-3 shrink-0">and {cards.length - 3} more</span>}
      </span>
    </ArtifactHeaderStrip>
  );
}
