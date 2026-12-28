/**
 * Focus, above the composer, while an agent waits in the queue and has never started (`goalEditable`):
 * the goal it will start with and Edit goal (`agents.setGoal`), and the model and effort it starts on
 * (`agents.setModel`). Title and mode are edited in the header as for any agent. Once it starts, main
 * refuses the edit and this card goes away; the goal is then the first message of its transcript.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { AGENT_GOAL_MAX, type AgentSummary, type ModelSlot } from '@oide/protocol';
import { Button, TextArea, modelFamily } from '@oide/ui';
import { ModelPickers } from '../../../components/ModelPickers';
import { ipcErrorCode, ipcErrorMessage, modEnterLabel, oide } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { toast } from '../../../stores/ui';
import { waitsForModelKey } from '../../../stores/vaultRequests';

type Goal = { state: 'loading' } | { state: 'ready'; goal: string } | { state: 'failed'; message: string };

/**
 * An open goal editor per agent (in memory, renderer lifetime): switching agents or leaving Focus
 * unmounts the card, and coming back reopens the editor with what was typed. Dropped on save or cancel,
 * with the agent, or once it started (see the subscription below). `base` is the goal the edit started
 * from; `saving` is set while `agents.setGoal` is in flight.
 */
const goalDrafts = new Map<string, { text: string; base: string; saving: boolean }>();

/** Forget every open goal editor (tests: the map is module-level). */
export function resetGoalDrafts(): void {
  goalDrafts.clear();
}

// An agent with an open goal editor that starts (or is gone) drops it. A real, unsaved change is not
// applied, so say so, whether its card is on screen or not.
useAgents.subscribe((state, prev) => {
  if (goalDrafts.size === 0 || state.byId === prev.byId) return;
  for (const [agentId, d] of goalDrafts) {
    const now = state.byId[agentId];
    if (!now) {
      goalDrafts.delete(agentId);
      continue;
    }
    if (now.status !== 'starting' && !now.worktreePath) continue;
    goalDrafts.delete(agentId);
    const text = d.text.trim();
    if (!d.saving && text && text !== d.base.trim()) toast(`${now.title} started before your goal edit was saved. Send the change as a message instead.`, 'info');
  }
});

type Props = { agent: Pick<AgentSummary, 'id' | 'title' | 'status' | 'model' | 'effort' | 'provider' | 'sessionId' | 'attemptGroup' | 'vaultWait'> };

export function QueuedGoal({ agent }: Props) {
  const id = useId();
  const [goal, setGoal] = useState<Goal>({ state: 'loading' });
  const [draft, setDraftState] = useState<string | null>(() => goalDrafts.get(agent.id)?.text ?? null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const setDraft = (next: string | null) => {
    const kept = goalDrafts.get(agent.id);
    if (next === null) goalDrafts.delete(agent.id);
    else goalDrafts.set(agent.id, { text: next, base: kept?.base ?? (goal.state === 'ready' ? goal.goal : next), saving: kept?.saving ?? false });
    setDraftState(next);
  };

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

  // Focus the field when the editor is opened by hand, not when a kept draft comes back on remount.
  const opened = draft !== null;
  const wasOpen = useRef(opened);
  useEffect(() => {
    if (opened && !wasOpen.current) field.current?.focus();
    wasOpen.current = opened;
  }, [opened]);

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
    const kept = goalDrafts.get(agent.id);
    if (kept) kept.saving = true;
    try {
      await oide.invoke('agents.setGoal', { agentId: agent.id, goal: trimmed });
      setGoal({ state: 'ready', goal: trimmed });
      close();
      toast('Goal updated. The agent starts with it.', 'success');
    } catch (err) {
      // It started meanwhile: the editor closes (the card goes once its summary arrives).
      if (ipcErrorCode(err) === 'conflict') close();
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setSaving(false);
      const left = goalDrafts.get(agent.id);
      if (left) left.saving = false;
    }
  };

  const setModel = (slot: ModelSlot) =>
    void oide.invoke('agents.setModel', { agentId: agent.id, model: slot.model, ...(slot.effort ? { effort: slot.effort } : {}) }).then(
      () => toast(`It starts on ${agent.provider === 'antigravity' ? slot.model : modelFamily(slot.model)}${slot.effort ? ` (${slot.effort})` : ''}.`, 'info'),
      (err: unknown) => toast(ipcErrorMessage(err), 'error'),
    );

  const paused = agent.status === 'paused';
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2 px-3.5 py-3 rounded-lg border border-line bg-card text-[12.5px] leading-normal">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-[200px]">
          <h2 id={`${id}-title`} className="text-[12.5px] font-semibold text-ink">
            {paused ? 'Paused before it started' : waitsForModelKey(agent) ? 'Waiting for the vault' : 'Waiting for a free slot'}
          </h2>
          <p id={`${id}-hint`} className="text-ink-3">
            You can change its goal, model and effort until it starts.{agent.attemptGroup ? ' Other attempts keep their own.' : ''}
          </p>
        </div>
        <div role="group" aria-label="Model it starts on" className="flex items-center gap-1.5">
          <ModelPickers
            provider={agent.provider ?? 'claude'}
            started={false}
            slot={{ model: agent.model, ...(agent.effort ? { effort: agent.effort } : {}) }}
            onChange={setModel}
            hintId={`${id}-hint`}
            hint="Model and effort it starts with."
          />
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
          <figure aria-labelledby={`${id}-goal`} className="m-0 flex flex-col gap-0.5">
            <figcaption id={`${id}-goal`} className="sr-only">Goal</figcaption>
            <p data-testid="queued-goal" className="max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words text-ink-2">
              {goal.goal}
            </p>
          </figure>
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
            hint={`${modEnterLabel()} saves, Esc cancels. Files attached at Spawn stay attached.`}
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
