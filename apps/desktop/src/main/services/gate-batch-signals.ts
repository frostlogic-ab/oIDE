import type { AgentStatus, AgentSummary, AutopilotBoardStatus, AutopilotStatus } from '@oide/protocol';

/**
 * What the whole computer says about the submissions a project may still get soon (ADR 0050 amendment 2026-12-11, wiki
 * verification.md › Gate batches): its builders at work, its approved Autopilot cards on any board, and the agent slots
 * those cards could start in. Check slots and Max running are shared by every project, so cards of another project do
 * not make this one wait, but they take the agent slots its own cards would need.
 *
 * Pure: the supervisor's agents, Autopilot's status and the limit are parameters.
 */

/** Statuses in which an agent works on a turn. */
export const WORKING: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);

/**
 * Holds under which a board's approved cards may still start within a minute: `no_slot` covers Autopilot's pace (one
 * start a minute), and the free agent slots are counted here. Any other hold: none of its cards is coming. `gate_reserve`
 * is one of those: the free slot is kept for a gate's next turn, so its cards start only once that work is verified.
 */
const STARTS_SOON: ReadonlySet<AutopilotBoardStatus['holding']> = new Set([undefined, 'no_slot']);

export interface GateSignalsInput {
  agents: readonly AgentSummary[];
  /** AutopilotService's last evaluation: every board with Autopilot on. Undefined: Autopilot is not up yet. */
  autopilot: AutopilotStatus | undefined;
  /** Settings › Agents › Max running: one limit for the whole computer. */
  maxRunning: number;
  /** Agents holding a running slot now, on every account and CLI (Supervisor.runningCount). */
  running: number;
}

export interface GateSignals {
  /** Builders of the project working on a turn. */
  buildersWorking: number;
  /** Its Autopilot cards about to start: approved ones, and started ones still queued for an agent slot. */
  cardsEligible: number;
  /** Agent slots left for them: Max running, less the agents running and the cards of other projects about to start. */
  agentSlots: number;
}

/** A builder whose submission the gate would check: in a worktree of its own, not a reviewer. */
function isBuilder(a: AgentSummary): boolean {
  return !a.reviewOf && !a.archived && a.workIn !== 'artifact-folder' && a.workIn !== 'project-folder';
}

/** Approved cards of the board that may start soon. While main fails, only its fixer may. */
function startable(b: AutopilotBoardStatus): number {
  if (!b.enabled || !STARTS_SOON.has(b.holding)) return 0;
  return b.mainFailing ? Math.min(1, b.eligible) : b.eligible;
}

export function gateSignals(projectId: string, i: GateSignalsInput): GateSignals {
  const working = new Map<string, number>();
  for (const a of i.agents) if (isBuilder(a) && WORKING.has(a.status)) working.set(a.projectId, (working.get(a.projectId) ?? 0) + 1);
  const eligible = new Map<string, number>();
  const started = new Map<string, number>();
  for (const b of i.autopilot?.boards ?? []) {
    if (!b.projectId) continue;
    if (!i.autopilot?.paused) eligible.set(b.projectId, (eligible.get(b.projectId) ?? 0) + startable(b));
    started.set(b.projectId, (started.get(b.projectId) ?? 0) + b.running);
  }
  // `running` counts started agents that still wait for a slot too: those beyond the builders at work.
  const coming = (id: string) => (eligible.get(id) ?? 0) + Math.max(0, (started.get(id) ?? 0) - (working.get(id) ?? 0));
  const elsewhere = [...started.keys()].reduce((n, id) => (id === projectId ? n : n + coming(id)), 0);
  return {
    buildersWorking: working.get(projectId) ?? 0,
    cardsEligible: coming(projectId),
    agentSlots: Math.max(0, i.maxRunning - i.running - elsewhere),
  };
}
