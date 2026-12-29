/**
 * Board changes that reach the running agent: the notes Focus and Review show about the agent's card.
 * `CardChangeNote`: the card changed since the agent last had it, with Send the changes when the person
 * made the change. `StoppedForNote`: oIDE stopped the agent because the person closed or deleted its card.
 */
import { useState } from 'react';
import type { AgentCardChange, AgentStoppedFor, AgentSummary } from '@oide/protocol';
import { Button } from '@oide/ui';
import { ipcErrorMessage, oide } from '../lib/bridge';
import { toast } from '../stores/ui';

const PART_LABEL: Record<AgentCardChange['parts'][number], string> = { title: 'title', body: 'description', criteria: 'criteria' };

/** "title", "title and criteria", "title, description and criteria". */
export function cardChangeParts(parts: AgentCardChange['parts']): string {
  const names = parts.map((p) => PART_LABEL[p]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/** "Stopped because you moved its card to Won't do" / "Stopped because you deleted its card". */
export function stoppedForLine(s: AgentStoppedFor): string {
  return s.reason === 'card-deleted' ? 'Stopped because you deleted its card' : `Stopped because you moved its card to ${s.column ?? 'a done column'}`;
}

export function CardChangeNote({ agent }: { agent: Pick<AgentSummary, 'id' | 'cardChange'> }) {
  const change = agent.cardChange;
  const [busy, setBusy] = useState(false);
  if (!change) return null;
  const send = async () => {
    setBusy(true);
    try {
      await oide.invoke('agents.sendCardChanges', { agentId: agent.id });
      toast("Sent the card's changes to the agent.", 'success');
    } catch (err) {
      toast(`Couldn't send the card's changes: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const parts = cardChangeParts(change.parts);
  return (
    <div role="note" aria-label="Card changed" className="flex flex-col gap-1.5 px-3.5 py-2.5 rounded-lg border border-review-line bg-card text-[12.5px] leading-normal">
      <span className="text-ink-2">
        The card changed since this agent started{parts ? ` · ${parts}` : ''}
      </span>
      {change.canSend ? (
        <span className="flex">
          <Button size={28} variant="review-outline" disabled={busy} onClick={() => void send()}>
            {busy ? 'Sending…' : 'Send the changes'}
          </Button>
        </span>
      ) : (
        <span className="text-ink-3">An agent or a pull changed it, so oIDE won't send it. Edit the card yourself to send it.</span>
      )}
    </div>
  );
}

export function StoppedForNote({ agent }: { agent: Pick<AgentSummary, 'status' | 'stoppedFor'> }) {
  const s = agent.stoppedFor;
  if (!s || agent.status !== 'stopped') return null;
  return (
    <div role="note" aria-label="Stopped for its card" className="flex flex-col gap-1 px-3.5 py-2.5 rounded-lg border border-line-2 bg-card text-[12.5px] leading-normal">
      <span className="text-ink-2">
        {stoppedForLine(s)}
        {s.cardTitle ? <span className="text-ink-3"> · "{s.cardTitle}"</span> : null}
      </span>
      <span className="text-ink-3">Its worktree is kept. Resume it to carry on, or discard it from the Agents screen.</span>
    </div>
  );
}
