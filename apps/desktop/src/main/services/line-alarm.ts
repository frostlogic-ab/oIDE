/**
 * One alarm for the line (wiki verification.md › Overloaded machine): when two or more agents' gate runs
 * fail in the same test files within an hour, the cause is likely main or the machine, not each agent's
 * work. The gate then holds the work for one "The line has a problem" under Needs you instead of sending
 * each builder its failures. Pure bookkeeping, in memory only (a restart forgets it).
 */

/** Failures further apart than this are not the same problem. */
export const LINE_WINDOW_MS = 60 * 60_000;
/** Failing files kept per failure and per alarm. */
const FILES_MAX = 20;

interface Failure {
  agentId: string;
  projectId: string;
  files: string[];
  at: number;
}

export interface LineAlarm {
  /** Stable while agents keep joining the same problem. */
  id: string;
  /** The agents whose runs failed in these files within the window, this one included. */
  agents: string[];
  /** The failing test files they share. */
  files: string[];
  /** True when this failure raised the alarm (the first time it has two agents). */
  raised: boolean;
}

export class LineAlarms {
  private failures: Failure[] = [];
  /** Agent → the alarm it belongs to. */
  private readonly alarmOf = new Map<string, string>();
  private seq = 0;

  /**
   * A gate run of `agentId` failed in `files` (test files, relative to its worktree). Returns the alarm
   * it is part of when another agent of the same project failed in at least one of the same files within
   * the window; undefined otherwise (send it to the builder as usual).
   */
  note(agentId: string, projectId: string, files: readonly string[], now: number): LineAlarm | undefined {
    this.prune(now);
    this.failures = this.failures.filter((f) => f.agentId !== agentId);
    if (!files.length) return undefined;
    const mine = [...new Set(files)].slice(0, FILES_MAX);
    const others = this.failures.filter((f) => f.projectId === projectId && f.files.some((x) => mine.includes(x)));
    this.failures.push({ agentId, projectId, files: mine, at: now });
    if (!others.length) return undefined;
    const shared = mine.filter((x) => others.some((f) => f.files.includes(x)));
    const existing = [agentId, ...others.map((f) => f.agentId)].map((a) => this.alarmOf.get(a)).find((id): id is string => !!id);
    const id = existing ?? `line-${now.toString(36)}-${(++this.seq).toString(36)}`;
    const agents = [agentId, ...others.map((f) => f.agentId)];
    for (const a of agents) this.alarmOf.set(a, id);
    // Every agent ever in this alarm, still within the window, counts.
    const all = [...new Set([...this.failures.filter((f) => this.alarmOf.get(f.agentId) === id).map((f) => f.agentId)])];
    return { id, agents: all, files: shared, raised: existing === undefined };
  }

  /** The agent's work changed or it left (a new submit, archived, removed): it no longer counts. */
  forget(agentId: string): void {
    this.failures = this.failures.filter((f) => f.agentId !== agentId);
    this.alarmOf.delete(agentId);
  }

  private prune(now: number): void {
    this.failures = this.failures.filter((f) => now - f.at <= LINE_WINDOW_MS);
    const live = new Set(this.failures.map((f) => f.agentId));
    for (const a of [...this.alarmOf.keys()]) if (!live.has(a)) this.alarmOf.delete(a);
  }
}
