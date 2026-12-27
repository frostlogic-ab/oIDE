import { localLandingRetryText, localLandingStoppedText, type LocalLandingProjectStatus } from '@oide/protocol';
import { formatResetTime } from './format';

/** Verified work of a project the merge queue is not landing now, and why, in one line without its title. */
export interface LandingWait {
  agentId: string;
  text: string;
}

/**
 * The work the queue stopped landing (a person's turn), then the work that waits for its next try: the same words in the
 * status bar, on the board and in Review.
 */
export function landingWaits(p: LocalLandingProjectStatus | undefined, paused: boolean): LandingWait[] {
  if (!p) return [];
  return [
    ...(p.stopped ?? []).map((s) => ({ agentId: s.agentId, text: localLandingStoppedText(s) })),
    ...(p.retrying ?? []).map((r) => ({ agentId: r.agentId, text: localLandingRetryText(r, paused ? undefined : formatResetTime(r.nextAt)) })),
  ];
}
