/**
 * The board header's Autopilot switch and state line (ADR 0039). On or off is kept by main on this
 * machine only; the first switch-on asks in a native dialog (main's), so a click here can be declined
 * there. The line says what Autopilot does next: "Next: <card> · waiting for a free slot",
 * "Holding: plan usage above 80%", "3 cards are not approved by a person".
 */
import { useEffect, useRef } from 'react';
import { autopilotHoldText, resolveRoles, type AutopilotBoardStatus, type ArtifactMeta, type KanbanBoard } from '@oide/protocol';
import { Toggle } from '@oide/ui';
import { ipcErrorMessage } from '../../../lib/bridge';
import { plural } from '../../../lib/format';
import { useAutopilot } from '../../../stores/autopilot';
import { useSettings } from '../../../stores/settings';
import { toast } from '../../../stores/ui';
import { OnceTip } from '../../../components/OnceTip';

/** The state line for a board with Autopilot on. */
export function autopilotLine(status: AutopilotBoardStatus, board: KanbanBoard, opts: { paused?: boolean; usageCeiling?: number } = {}): string {
  const next = status.next ? board.cards.find((c) => c.id === status.next) : undefined;
  const reason = opts.paused ? 'paused' : status.holding;
  if (reason === 'paused') return next ? `Paused · next: ${next.title}` : 'Paused';
  if (reason === 'untrusted') return 'Holding: the project is not trusted';
  if (!next || reason === 'nothing_eligible') {
    if (status.unapproved > 0) return `${plural(status.unapproved, 'card')} ${status.unapproved === 1 ? 'is' : 'are'} not approved by a person`;
    const queue = board.columns.find((c) => c.id === resolveRoles(board).queue);
    if (status.waiting > 0) return `${plural(status.waiting, 'card')} in ${queue?.name ?? 'the queue'} ${status.waiting === 1 ? 'waits' : 'wait'} for a blocker or an agent`;
    return queue ? `Nothing to start: approve cards into ${queue.name}` : 'Choose a queue column in Columns and properties';
  }
  if (!reason) return `Next: ${next.title} · starting`;
  if (reason === 'no_slot') return `Next: ${next.title} · ${autopilotHoldText('no_slot')}`;
  return `Holding: ${autopilotHoldText(reason, opts)}`;
}

/**
 * The state line gives a reason Autopilot is holding back that clears on its own (a slot, the plan, the
 * day's starts, the review queue, trust, sign-in), not "Paused" (the person resumes) nor "nothing to start".
 * Mirrors `autopilotLine`: only the lines that read "Holding: …" or "Next: … · waiting for a free slot".
 */
export function autopilotHolding(status: AutopilotBoardStatus, board: KanbanBoard, paused = false): boolean {
  if (!status.enabled || paused || !status.holding || status.holding === 'paused' || status.holding === 'nothing_eligible') return false;
  if (status.holding === 'untrusted') return true;
  return !!status.next && board.cards.some((c) => c.id === status.next);
}

export function AutopilotBar({ meta, board }: { meta: ArtifactMeta; board: KanbanBoard | null }) {
  const status = useAutopilot((s) => s.boards[meta.id]);
  const paused = useAutopilot((s) => s.paused);
  const ceiling = useSettings((s) => s.settings?.agents.autopilot?.usageCeiling);
  useEffect(() => {
    void useAutopilot.getState().refresh(meta.id);
  }, [meta.id]);
  const enabled = status?.enabled ?? false;
  const hasQueue = !!board && !!resolveRoles(board).queue;
  const why = !meta.projectId ? 'Autopilot needs a board of a project' : !hasQueue ? 'Choose a queue column in Columns and properties first' : undefined;
  const toggle = async (on: boolean) => {
    try {
      await useAutopilot.getState().setEnabled(meta.id, on);
    } catch (err) {
      toast(on ? `Autopilot is still off: ${ipcErrorMessage(err)}` : `Couldn't switch Autopilot off: ${ipcErrorMessage(err)}`, on ? 'info' : 'error');
    }
  };
  const lineRef = useRef<HTMLSpanElement>(null);
  const holding = enabled && !!status && !!board && autopilotHolding(status, board, paused);
  const line = enabled && status && board ? autopilotLine(status, board, { paused, ...(ceiling !== undefined ? { usageCeiling: ceiling } : {}) }) : undefined;
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Toggle
        checked={enabled}
        disabled={!enabled && !!why}
        onChange={(on) => void toggle(on)}
        label={<span className="text-[12.5px] text-ink-2">Autopilot</span>}
        title={why ?? (enabled ? 'Autopilot starts agents for cards you approve into the queue. Click to switch it off.' : 'Start agents for cards you approve into the queue, on their own')}
      />
      {line && (
        <span ref={lineRef} role="status" className="text-[12px] text-ink-3 truncate max-w-[340px]" title={line}>
          {line}
        </span>
      )}
      <OnceTip id="board.autopilot-holding" anchorRef={lineRef} when={holding} placement="bottom" title="Waiting, not stuck">
        This line says why Autopilot is holding. It starts again on its own when that changes.
      </OnceTip>
    </div>
  );
}
