/**
 * "Stop the agent working on this card?": asked after the person closes a card (moves it into a done
 * column that is not the merged one, e.g. Won't do) or deletes it while an agent still works on it.
 * Stop calls `agents.stopForCard` (main keeps the worktree and records why); Keep leaves it running.
 * With an Autopilot agent on the card, Stop is the preselected answer.
 */
import { useRef, useState } from 'react';
import type { CommandOutput } from '@oide/protocol';
import { Button, Dialog } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { toast } from '../../../stores/ui';

export type ClosedCard = NonNullable<CommandOutput<'artifacts.boardApply'>['closed']>[number];

/** Adds `more` to the cards already waiting for an answer: a card seen again keeps one entry with all its agents. */
export function mergeClosed(list: ClosedCard[], more: ClosedCard[]): ClosedCard[] {
  const out = list.map((c) => ({ ...c, agents: [...c.agents] }));
  for (const m of more) {
    const have = out.find((c) => c.cardId === m.cardId);
    if (!have) {
      out.push({ ...m, agents: [...m.agents] });
      continue;
    }
    have.how = m.how;
    have.cardTitle = m.cardTitle;
    if (m.column !== undefined) have.column = m.column;
    else delete have.column;
    for (const a of m.agents) if (!have.agents.some((x) => x.id === a.id)) have.agents.push(a);
  }
  return out;
}

const cardLine = (c: ClosedCard) => (c.how === 'deleted' ? `"${c.cardTitle}" was deleted` : `"${c.cardTitle}" is in ${c.column ?? 'a done column'}`);

export function StopAgentsDialog({ boardId, items, onClose }: { boardId: string; items: ClosedCard[]; /** Answered: these cards are done with (a card added meanwhile stays). */ onClose: (answered: ClosedCard[]) => void }) {
  const [busy, setBusy] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const agentCount = items.reduce((n, c) => n + c.agents.length, 0);
  const autopilot = items.some((c) => c.agents.some((a) => a.autopilot));
  const many = agentCount > 1;

  const run = async () => {
    setBusy(true);
    const stopped: string[] = [];
    for (const c of items) {
      for (const a of c.agents) {
        try {
          await oide.invoke('agents.stopForCard', { agentId: a.id, boardId, cardId: c.cardId, cardTitle: c.cardTitle });
          stopped.push(a.title);
        } catch (err) {
          toast(`Couldn't stop ${a.title}: ${ipcErrorMessage(err)}`, 'error');
        }
      }
    }
    if (stopped.length) toast(`Stopped ${stopped.join(', ')}.`, 'success');
    setBusy(false);
    onClose(items);
  };

  return (
    <Dialog
      open
      onClose={() => onClose(items)}
      title={many ? 'Stop the agents working on these cards?' : 'Stop the agent working on this card?'}
      description={many ? 'Stopping keeps their worktrees; discard them from the Agents screen when you are done with them.' : 'Stopping keeps its worktree; discard it from the Agents screen when you are done with it.'}
      width={440}
      position="center"
      initialFocus={autopilot ? stop : keep}
      footer={
        <>
          <Button ref={keep} size={32} variant={autopilot ? 'secondary' : 'primary'} disabled={busy} onClick={() => onClose(items)}>
            Keep
          </Button>
          <Button ref={stop} size={32} variant={autopilot ? 'primary' : 'danger'} disabled={busy} onClick={() => void run()}>
            {busy ? 'Stopping…' : 'Stop'}
          </Button>
        </>
      }
    >
      <ul className="list-none m-0 p-0 flex flex-col gap-2 max-h-[40vh] overflow-auto">
        {items.map((c) => (
          <li key={c.cardId} className="flex flex-col gap-0.5 text-[12.5px] leading-normal">
            <span className="text-ink wrap-anywhere">{cardLine(c)}.</span>
            <span className="text-ink-3 wrap-anywhere">
              Still working on it: {c.agents.map((a) => (a.autopilot ? `${a.title} (Autopilot)` : a.title)).join(', ')}.
            </span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
