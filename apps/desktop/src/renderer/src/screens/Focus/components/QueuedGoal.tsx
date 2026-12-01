/**
 * Focus, above the composer, while an agent waits in the queue and has never started (`goalEditable`):
 * the goal it will start with, and "Edit goal" to change it before it starts (`agents.setGoal`).
 * Once it starts, main refuses the edit and this card goes away; the goal is then the first message.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { AGENT_GOAL_MAX, type AgentSummary } from '@oide/protocol';
import { Button, TextArea } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, isMac, oide } from '../../../lib/bridge';
import { toast } from '../../../stores/ui';

type Goal = { state: 'loading' } | { state: 'ready'; goal: string } | { state: 'failed'; message: string };

export function QueuedGoal({ agent }: { agent: Pick<AgentSummary, 'id' | 'title'> }) {
  const id = useId();
  const [goal, setGoal] = useState<Goal>({ state: 'loading' });
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  // The latest draft, for the unmount check below (the agent started while it was being edited).
  const pending = useRef<{ draft: string | null; goal: string | null }>({ draft: null, goal: null });
  pending.current = { draft, goal: goal.state === 'ready' ? goal.goal : null };

  useEffect(() => {
    let cancelled = false;
    oide.invoke('agents.goal', { agentId: agent.id }).then(
      (r) => !cancelled && setGoal({ state: 'ready', goal: r.goal }),
      (err: unknown) => !cancelled && setGoal({ state: 'failed', message: ipcErrorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [agent.id]);

  // Unmounted with unsaved changes because the agent got its slot: say so, the edit was not applied.
  const title = useRef(agent.title);
  title.current = agent.title;
  useEffect(
    () => () => {
      const { draft: d, goal: g } = pending.current;
      if (d !== null && d.trim() && d.trim() !== g) toast(`${title.current} started before your edit was saved. Send the change as a message instead.`, 'info');
    },
    [],
  );

  useEffect(() => {
    if (draft !== null) field.current?.focus();
  }, [draft !== null]); // eslint-disable-line react-hooks/exhaustive-deps -- focus only when the editor opens

  const current = goal.state === 'ready' ? goal.goal : '';
  const trimmed = draft?.trim() ?? '';
  const unchanged = trimmed === current.trim();

  const close = () => {
    setDraft(null);
    requestAnimationFrame(() => editButton.current?.focus());
  };

  const save = async () => {
    if (draft === null || !trimmed || saving) return;
    if (unchanged) return close();
    setSaving(true);
    try {
      await oide.invoke('agents.setGoal', { agentId: agent.id, goal: trimmed });
      setGoal({ state: 'ready', goal: trimmed });
      close();
      toast('Goal updated. The agent starts with it once it gets a free slot.', 'success');
    } catch (err) {
      if (ipcErrorCode(err) === 'conflict') setDraft(null);
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2 px-3.5 py-3 rounded-lg border border-line bg-card text-[12.5px] leading-normal">
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <h2 id={`${id}-title`} className="text-[12.5px] font-semibold text-ink">
            Waiting for a free slot
          </h2>
          <p className="text-ink-3">It starts with this goal. You can change it until it starts.</p>
        </div>
        {draft === null && (
          <Button ref={editButton} size={28} icon="pencil" disabled={goal.state !== 'ready'} onClick={() => setDraft(current)}>
            Edit goal
          </Button>
        )}
      </div>
      {draft === null ? (
        goal.state === 'loading' ? (
          <p className="text-ink-3">Loading the goal…</p>
        ) : goal.state === 'failed' ? (
          <p role="alert" className="text-bad">
            Could not load the goal: {goal.message}
          </p>
        ) : (
          <p aria-label="Goal" className="max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words text-ink-2">
            {goal.goal}
          </p>
        )
      ) : (
        <div
          className="flex flex-col gap-2"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            }
          }}
        >
          <TextArea
            ref={field}
            label="Goal"
            hideLabel
            surface="chrome"
            rows={6}
            resizable
            maxLength={AGENT_GOAL_MAX}
            className="max-h-[50vh] text-[13px]"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            hint={`${isMac() ? '⌘ Enter' : 'Ctrl+Enter'} saves, Esc cancels. Files attached at Spawn stay attached.`}
          />
          <div className="flex items-center justify-end gap-2">
            <Button size={28} variant="ghost" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button size={28} variant="primary" onClick={() => void save()} loading={saving} disabled={!trimmed || unchanged}>
              Save goal
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
