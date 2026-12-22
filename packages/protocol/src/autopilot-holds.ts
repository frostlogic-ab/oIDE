import { z } from 'zod';

/** Why Autopilot starts nothing on a board: each is explained in autopilot.ts, which exports them. Here because agent.ts needs them too, and autopilot.ts imports agent.ts. */
export const AUTOPILOT_HOLD_REASONS = ['no_slot', 'rate_limited', 'usage_ceiling', 'daily_cap', 'review_wip', 'paused', 'nothing_eligible', 'untrusted', 'signed_out', 'main_failing', 'gate_reserve', 'triaging'] as const;
export const AutopilotHoldReason = z.enum(AUTOPILOT_HOLD_REASONS);
export type AutopilotHoldReason = z.infer<typeof AutopilotHoldReason>;
