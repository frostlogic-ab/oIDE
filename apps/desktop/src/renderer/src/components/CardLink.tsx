/**
 * The way from an agent back to its board card, shared by Focus › Details and Review. `CardLink` opens the card on
 * its board; `BoardLink` is that link under the board's title, or "Deleted" once the board is gone.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { AutopilotMark } from '@oide/protocol';
import { cn } from '@oide/ui';
import { invokeOr } from '../lib/bridge';
import { trackAgentCardOpened } from '../lib/telemetry';
import { navigate } from '../stores/router';

export interface CardLinkProps {
  card: Pick<AutopilotMark, 'boardId' | 'cardId' | 'cardTitle'>;
  /** The screen the link is on (telemetry). */
  from: 'review' | 'focus';
  className?: string;
  children: ReactNode;
}

export function CardLink({ card: { boardId, cardId, cardTitle }, from, className, children }: CardLinkProps) {
  return (
    <button
      type="button"
      onClick={() => {
        trackAgentCardOpened(from);
        navigate('artifacts', { artifactId: boardId, open: true, cardId });
      }}
      title={cardTitle ? `Open the card "${cardTitle}"` : 'Open the card'}
      className={cn('p-0 border-0 bg-transparent font-[inherit] break-words text-link hover:text-link-hover hover:underline underline-offset-2', className)}
    >
      {children}
    </button>
  );
}

/** The board by its title; opens the card the agent was started for. */
export function BoardLink({ mark }: { mark: AutopilotMark }) {
  const { boardId } = mark;
  /** Null: the board is gone. Undefined: not known (yet), and the link still opens the card. */
  const [title, setTitle] = useState<string | null>();
  useEffect(() => {
    let cancelled = false;
    setTitle(undefined);
    invokeOr('artifacts.list', { kind: 'board' }, null).then(
      (boards) => !cancelled && boards && setTitle(boards.find((b) => b.id === boardId)?.title ?? null),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [boardId]);
  if (title === null) return <>Deleted</>;
  return (
    <CardLink card={mark} from="focus" className="text-right">
      {title ?? 'Open the card'}
    </CardLink>
  );
}
