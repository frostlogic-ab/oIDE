import type { FlowLanding, LandingState, LocalLandingHold } from '@oide/protocol';

/** Where an agent of the landing queue is at one moment; `hold`: why, for `holding`. */
export type LandingPhase = { state: Exclude<LandingState, 'holding'> } | { state: 'holding'; hold: LocalLandingHold };

interface Entry {
  phase: LandingPhase;
  /** When the phase began. */
  since: number;
  landing: FlowLanding;
}

const same = (a: LandingPhase, b: LandingPhase) => a.state === b.state && (a.state !== 'holding' || b.state !== 'holding' || a.hold === b.hold);

/**
 * How long each agent of the landing queue spent in each state, from its first Verified to its merge (Usage ›
 * Flow, wiki verification.md). `LocalLandingService` says which phase an agent is in whenever something changes;
 * the time since the last change goes to the phase it was in, so the parts always add up to the whole. In memory
 * only: an agent still in the queue when oIDE restarts starts again at its latest Verified.
 */
export class LandingClock {
  private readonly entries = new Map<string, Entry>();

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * The agent is in `phase` now. The first time, its clock starts at `verifiedAt`: the time before the queue looked
   * at it counts as the hold the queue is in, or as waiting its turn.
   */
  enter(agentId: string, phase: LandingPhase, now: number, verifiedAt = now): void {
    let e = this.entries.get(agentId);
    if (!e) {
      const first: LandingPhase = phase.state === 'holding' ? phase : { state: 'waiting' };
      this.entries.set(agentId, (e = { phase: first, since: Math.min(verifiedAt, now), landing: { ms: {}, holds: {}, checkRuns: 0 } }));
    }
    if (same(e.phase, phase)) return;
    this.settle(e, now);
    e.phase = phase;
    if (phase.state === 'checking') e.landing.checkRuns++;
  }

  /** The gate did not start after all (busy, rate-limited): entering `checking` counted a run that never was. */
  notChecked(agentId: string): void {
    const e = this.entries.get(agentId);
    if (e?.phase.state === 'checking') e.landing.checkRuns--;
  }

  /** The agent left the queue without landing (archived, removed). */
  drop(agentId: string): void {
    this.entries.delete(agentId);
  }

  /** The agent landed: its times, and its clock is gone. */
  finish(agentId: string, now: number): FlowLanding | undefined {
    const e = this.entries.get(agentId);
    if (!e) return undefined;
    this.settle(e, now);
    this.entries.delete(agentId);
    return e.landing;
  }

  private settle(e: Entry, now: number): void {
    const ms = Math.max(0, Math.round(now - e.since));
    e.since = now;
    if (!ms) return;
    const { ms: parts, holds } = e.landing;
    parts[e.phase.state] = (parts[e.phase.state] ?? 0) + ms;
    if (e.phase.state === 'holding') holds[e.phase.hold] = (holds[e.phase.hold] ?? 0) + ms;
  }
}
