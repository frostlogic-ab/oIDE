import type { AgentStatus } from '@oide/protocol';

/** Wait kinds of Usage › Flow that main times in memory. */
export type FlowWaitKind = 'slot_wait' | 'review_done' | 'asked';

/** A wait shorter than this is not written. */
export const MIN_FLOW_WAIT_MS = 1_000;

/** The statuses that are a timed wait, and their kind. */
const WAIT_OF: Partial<Record<AgentStatus, 'slot_wait' | 'asked'>> = {
  queued: 'slot_wait',
  'needs-permission': 'asked',
  'has-question': 'asked',
};

export interface FlowWaitsOptions {
  /** Write one flow event (`AgentsService.noteFlow`: branch work only, reviewers and artifact agents left out). */
  note: (agentId: string, kind: FlowWaitKind, ms: number, at: number) => void;
  /** When this run of main started: a wait of an agent spawned before it was cut short by the restart. */
  bootAt: number;
  now?: () => number;
}

/**
 * Times the waits inside a session for Usage › Flow (`slot_wait`, `asked`, `review_done`), in memory only: a wait cut
 * short by a restart is never written, and one under a second is not either. `status` follows each status change
 * (`AgentsService.onSummary`); `reviewEnded` follows the reviewer's `onEnded`. A reviewer's wait for a slot is written
 * on its builder (reviewers stay out of the flow).
 */
export class FlowWaits {
  private readonly open = new Map<string, { kind: 'slot_wait' | 'asked'; since: number }>();

  constructor(private readonly o: FlowWaitsOptions) {}

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  /**
   * The agent's status changed from `prev` (undefined: the first summary this run saw) to `s.status`: end the wait it
   * was in, and start one when the new status is a wait. A first summary of an agent spawned before this run started
   * times nothing (its wait began before the restart).
   */
  status(
    s: { id: string; status: AgentStatus; createdAt: number; reviewOf?: string | undefined },
    prev: AgentStatus | undefined,
  ): void {
    if (prev === s.status) return;
    const now = this.now;
    const wait = this.open.get(s.id);
    if (wait) {
      this.open.delete(s.id);
      const ms = now - wait.since;
      // A reviewer's slot wait is its builder's; its other waits are none of the flow's (noteFlow leaves them out).
      const target = wait.kind === 'slot_wait' && s.reviewOf !== undefined ? s.reviewOf : s.id;
      if (ms >= MIN_FLOW_WAIT_MS) this.o.note(target, wait.kind, ms, now);
    }
    const kind = WAIT_OF[s.status];
    if (!kind) return;
    if (prev === undefined && s.createdAt < this.o.bootAt) return;
    this.open.set(s.id, { kind, since: now });
  }

  /** A review of `builderId` ended after `ms` (asked → verdict, or its end without one); a cancelled one is not written. */
  reviewEnded(e: { builderId: string; outcome: string; ms: number }): void {
    if (e.outcome === 'cancelled' || e.ms < MIN_FLOW_WAIT_MS) return;
    this.o.note(e.builderId, 'review_done', e.ms, this.now);
  }

  /** The agent left the Wall: a wait it was in is not written. */
  forget(agentId: string): void {
    this.open.delete(agentId);
  }
}
