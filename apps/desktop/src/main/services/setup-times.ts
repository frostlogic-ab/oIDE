import { z } from 'zod';
import { AgentSetupHow, durationBucket, type DurationBucket, type SetupTypical } from '@oide/protocol';

/**
 * How long a project's agent setups take (wiki agent-supervisor.md › Setup): each successful setup's milliseconds and how
 * it ran, the last 5 per project, in local state (`setup:typical:<projectId>`, `ui_state`). The Autopilot readiness
 * panel shows their median ("Setup takes about 6 min per agent"). Times and an enum only: never the command, a path or
 * its output. Local, never sent (the `agent_setup` telemetry event carries a bucket of its own).
 */

/** The ui_state key of a project's recent setups. */
export const SETUP_TYPICAL_KEY = (projectId: string) => `setup:typical:${projectId}`;
/** How many recent setups the median is taken over. */
export const SETUP_TYPICAL_KEEP = 5;

const Sample = z.object({ ms: z.number().int().nonnegative(), how: AgentSetupHow, at: z.number().int().nonnegative() });
const Stored = z.object({ recent: z.array(Sample).max(SETUP_TYPICAL_KEEP), medianMs: z.number().int().nonnegative() });
type Stored = z.infer<typeof Stored>;

export interface SetupTimesKv {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

/** The stored setups of `projectId`, or undefined when none (or unreadable). */
function stored(kv: SetupTimesKv, projectId: string): Stored | undefined {
  const parsed = Stored.safeParse(kv.get(SETUP_TYPICAL_KEY(projectId)));
  return parsed.success ? parsed.data : undefined;
}

/** The median of `values` (the mean of the two middle ones for an even count), rounded. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2);
}

/** Keep one successful setup of `projectId`: the last 5 and their median. */
export function recordSetup(kv: SetupTimesKv, projectId: string, sample: { ms: number; how: AgentSetupHow; at: number }): void {
  const cur = stored(kv, projectId);
  const recent = [...(cur?.recent ?? []), { ms: Math.max(0, Math.round(sample.ms)), how: sample.how, at: Math.max(0, Math.round(sample.at)) }].slice(-SETUP_TYPICAL_KEEP);
  const next: Stored = { recent, medianMs: median(recent.map((r) => r.ms)) };
  kv.set(SETUP_TYPICAL_KEY(projectId), next);
}

/** The typical setup of `projectId` (median of its last 5), or undefined before the first one. */
export function typicalSetup(kv: SetupTimesKv, projectId: string): Omit<SetupTypical, 'warm'> | undefined {
  const cur = stored(kv, projectId);
  if (!cur?.recent.length) return undefined;
  return { ms: cur.medianMs, n: cur.recent.length };
}

/** Where one agent setup is noted: local state, the agent's flow (`setup` event) and telemetry. */
export interface NoteSetupDeps {
  kv: SetupTimesKv;
  /** `AgentsService.noteFlow(agentId, 'setup', { value: ms })`. */
  flow(agentId: string, ms: number): void;
  /** The telemetry service's `track`, when there is one. */
  track?: (event: 'agent_setup', props: { ms: DurationBucket; how: AgentSetupHow; outcome: 'ok' | 'failed' }) => void;
  log?: { warn(msg: string, ...args: unknown[]): void };
}

/**
 * One agent setup ran: a successful one joins the project's typical setup; every one (failed too) goes to the agent's
 * flow (Usage › Flow's setup time per week) and sends `agent_setup` once, with a bucket and enums only. Never throws.
 */
export function noteAgentSetup(deps: NoteSetupDeps, s: { agentId: string; projectId: string; ok: boolean; ms: number; how: AgentSetupHow; at: number }): void {
  try {
    if (s.ok) recordSetup(deps.kv, s.projectId, { ms: s.ms, how: s.how, at: s.at });
  } catch (err) {
    deps.log?.warn('setup time not kept', err instanceof Error ? err.name : 'error');
  }
  deps.flow(s.agentId, s.ms);
  deps.track?.('agent_setup', { ms: durationBucket(s.ms), how: s.how, outcome: s.ok ? 'ok' : 'failed' });
}
