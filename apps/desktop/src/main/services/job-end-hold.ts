/**
 * An agent `waiting-on-job` whose last command ended becomes `turn-ended`, and its CLI usually wakes it a moment later
 * (Claude Code takes the task off its list just before it does). So the news that its turn ended waits this long, and is
 * told only when nothing changed meanwhile (ADR 0064). Used for the person's notifications (AgentsService) and the
 * orchestrator's notices (OrchestratorHeardService).
 */
export const JOB_END_HOLD_MS = 5_000;

export class JobEndHold {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Tell it in `JOB_END_HOLD_MS`, unless `cancel` is called first. */
  hold(agentId: string, tell: () => void): void {
    this.cancel(agentId);
    const timer = setTimeout(() => {
      this.timers.delete(agentId);
      tell();
    }, JOB_END_HOLD_MS);
    timer.unref?.();
    this.timers.set(agentId, timer);
  }

  /** The agent's status changed, or it is gone: there is nothing to tell any more. */
  cancel(agentId: string): void {
    clearTimeout(this.timers.get(agentId));
    this.timers.delete(agentId);
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
