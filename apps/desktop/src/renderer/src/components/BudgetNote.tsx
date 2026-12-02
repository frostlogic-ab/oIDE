/**
 * Budget per card for unattended work (ADR 0039): what an Autopilot or schedule agent (or one started by
 * hand, with Settings › Agents › Autopilot › Budget hand-started agents on) spent so far, and the hand-over
 * when it went over: "Over its budget: 2.1M tokens / 3 h" with Continue (one more budget). Focus and Review.
 */
import { useState } from 'react';
import { budgetHeld, budgetLimitText, budgetSpendText, overBudgetText, type AgentSummary } from '@oide/protocol';
import { Button } from '@oide/ui';
import { resumeAgent } from '../screens/Wall/actions';

/** What Continue does to the verification gate the hit stopped (`regate`: it was on submitted work). */
export function budgetGateLine(b: NonNullable<AgentSummary['budget']>): string {
  return b.regate
    ? 'Continue gives it one more budget and runs the verification gate again on the work it submitted.'
    : 'Continue gives it one more budget; the verification gate runs again when it next submits.';
}

export function BudgetNote({ agent, compact = false }: { agent: Pick<AgentSummary, 'id' | 'status' | 'budget' | 'resumeBlocked'>; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const b = agent.budget;
  if (!b) return null;
  // Held over its budget whatever its status (a turn that went over can also end in an error).
  if (!budgetHeld(agent)) {
    // Only the spend line: Review always, Focus not (the tile and header tooltips carry it there).
    if (compact) return null;
    return (
      <div role="note" aria-label="Budget per card" className="flex flex-col gap-1 px-3.5 py-2.5 rounded-lg border border-line-2 bg-card text-[12.5px] leading-normal">
        <span className="text-ink-2">Budget per card</span>
        <span className="text-ink-3">Spent so far: {budgetSpendText(b)}{b.budgets > 1 ? ` (budget ${b.budgets})` : ''}.</span>
      </div>
    );
  }
  const what = b.over?.kind === 'time' ? 'working time' : 'token cap';
  const paused = agent.status === 'paused' || agent.status === 'stopped';
  return (
    <div role="note" aria-label="Over its budget" className="flex flex-col gap-1.5 px-3.5 py-2.5 rounded-lg border border-warn-line bg-card text-[12.5px] leading-normal">
      <span className="text-warn">{overBudgetText(b)}</span>
      <span className="text-ink-3">
        It went past its {what} ({budgetLimitText(b)}){paused ? ', so oIDE paused it after its turn' : ''} and stopped the verification gate. {budgetGateLine(b)} Or
        review what it has, or archive it.
      </span>
      {!agent.resumeBlocked && (
        <span className="flex">
          <Button
            size={28}
            icon="play"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await resumeAgent(agent.id);
              setBusy(false);
            }}
          >
            Continue
          </Button>
        </span>
      )}
    </div>
  );
}
