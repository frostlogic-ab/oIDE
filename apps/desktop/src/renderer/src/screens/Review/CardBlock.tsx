/**
 * Review › The card (screen-review.md): what was asked for. The title links to the card on its board; under it the
 * acceptance criteria, with the reviewer's result for each once there is a verdict on them, else as plain text.
 * Title and criteria are the card's text: plain text only.
 */
import { useEffect, useRef, useState } from 'react';
import type { AgentSummary, ReviewCard } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { CardLink } from '../../components/CardLink';
import { OnceTip } from '../../components/OnceTip';
import { CriteriaChecklist } from './CriteriaChecklist';

/** `loading`: not known yet. `none`: work without a card. `unreadable`: main could not read the board. */
export type CardState = ReviewCard | 'loading' | 'none' | 'unreadable';

/** Changes of an artifact that cannot change a card's text or whether it is there. */
const QUIET = new Set(['used', 'retrieval', 'approval', 'folders']);

/** The agent's card (`review.card`), read again when a board changes. */
export function useReviewCard(agent: AgentSummary): CardState {
  const [got, setGot] = useState<{ agentId: string; card: CardState }>();
  const agentId = agent.id;
  const boardId = got?.agentId === agentId && typeof got.card === 'object' ? got.card.boardId : undefined;
  const boardRef = useRef(boardId);
  boardRef.current = boardId;
  useEffect(() => {
    let live = true;
    /** Only the newest read counts: an older one may answer after it. */
    let newest = 0;
    const load = () => {
      const mine = ++newest;
      const current = () => live && mine === newest;
      oide.invoke('review.card', { agentId }).then(
        (card) => current() && setGot({ agentId, card: card ?? 'none' }),
        // A failed read later on keeps the card already shown.
        () => current() && setGot((was) => (was?.agentId === agentId && typeof was.card === 'object' ? was : { agentId, card: 'unreadable' })),
      );
    };
    load();
    const off = oide.on('artifacts.changed', (e) => {
      if (e.change && QUIET.has(e.change)) return;
      if (e.id && boardRef.current && e.id !== boardRef.current) return;
      load();
    });
    return () => {
      live = false;
      off();
    };
  }, [agentId]);
  return got?.agentId === agentId ? got.card : 'loading';
}

/** Whether Review has a card block for this agent: then the reviewer's criteria show there, not under the verdict. */
export function hasCardBlock(agent: AgentSummary, card: CardState): boolean {
  return typeof card === 'object' || (card !== 'none' && !!agent.autopilot);
}

/** The reviewer's answer to each acceptance criterion, with its one-time tip. Nothing without one. */
export function ReviewedCriteria({ agent }: { agent: AgentSummary }) {
  const ref = useRef<HTMLDivElement>(null);
  const verdict = agent.reviewVerdict;
  if (!verdict?.criteria?.length) return null;
  return (
    <div ref={ref}>
      {/* CardChangeNote already says it when the criteria are among what changed. */}
      <CriteriaChecklist criteria={verdict.criteria} changed={verdict.criteriaChanged && !agent.cardChange?.parts.includes('criteria')} />
      {/* Due together with the verdict's tip: after it. */}
      <OnceTip id="review.criteria" anchorRef={ref} when delayMs={1000} placement="left" closeOnAnchorClick={false} title="From the card">
        Each line comes from the card's acceptance criteria. Not met means the reviewer found no evidence for it.
      </OnceTip>
    </div>
  );
}

export function CardBlock({ agent, card }: { agent: AgentSummary; card: CardState }) {
  if (!hasCardBlock(agent, card)) return null;
  const known = typeof card === 'object' ? card : undefined;
  const mark = agent.autopilot;
  // Until main answers (or when it cannot), the card Autopilot started the agent for still opens.
  const link = known ? (known.status === 'available' ? { ...known, cardTitle: known.title } : undefined) : mark;
  const title = known ? known.title : mark?.cardTitle;
  return (
    <section aria-label="The card" className="flex flex-col gap-1.5 p-3 rounded-lg bg-card border border-line-2 leading-normal">
      <h2 className="m-0 text-[12px] font-semibold text-ink-2">The card</h2>
      {link ? (
        <CardLink card={link} from="review" className="self-start text-left">
          {title || 'Open the card'}
        </CardLink>
      ) : (
        <>
          {title && <span className="text-ink-2 break-words">{title}</span>}
          <span className="text-[12px] text-ink-3">This card was deleted.</span>
        </>
      )}
      {agent.reviewVerdict?.criteria?.length ? <ReviewedCriteria agent={agent} /> : <PlainCriteria card={card} />}
    </section>
  );
}

/** The card's criteria nobody has judged yet: a plain list, never met or unmet. */
function PlainCriteria({ card }: { card: CardState }) {
  if (card === 'unreadable') return <span className="text-[12px] text-ink-3">Couldn't read the card's acceptance criteria.</span>;
  if (typeof card !== 'object' || card.status !== 'available') return null;
  if (!card.criteria.length) return <span className="text-[12px] text-ink-3">No acceptance criteria on this card.</span>;
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-label="Acceptance criteria">
      <span className="text-[12px] font-semibold text-ink-2">Acceptance criteria</span>
      <ul className="list-disc m-0 pl-[18px] flex flex-col gap-1.5 text-[12.5px] leading-[1.45] text-ink marker:text-ink-3">
        {card.criteria.map((text, i) => (
          <li key={i} className="break-words">
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}
