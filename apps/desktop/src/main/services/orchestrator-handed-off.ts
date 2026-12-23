import { z } from 'zod';
import type { KvRepo } from '@oide/store';

/**
 * The work the orchestrator handed off (wiki orchestrator.md › Told now, or kept): the agents it started or wrote to,
 * by `artifact_agent_start`, `agent_send`, `agents_start` or `oide_invoke`. It told the person "I'll tell you when it's
 * ready", so OrchestratorHeardService sends it every event of these agents, and only the needed ones of the others.
 *
 * Kept in `ui_state` (`orchestrator-handed-off`), so a restart of oIDE does not forget them. Agent ids only. An id goes
 * when its agent is merged, archived or removed.
 */

export const ORCHESTRATOR_HANDED_OFF_KEY = 'orchestrator-handed-off';

export interface OrchestratorHandedOffDeps {
  kv: Pick<KvRepo, 'get' | 'set'>;
  log?(message: string, detail?: unknown): void;
}

export class OrchestratorHandedOff {
  private readonly ids: Set<string>;

  constructor(private readonly d: OrchestratorHandedOffDeps) {
    let saved: string[] | undefined;
    try {
      saved = d.kv.get(ORCHESTRATOR_HANDED_OFF_KEY, z.array(z.string()));
    } catch (err) {
      this.failed(err);
    }
    this.ids = new Set(saved);
  }

  has(agentId: string): boolean {
    return this.ids.has(agentId);
  }

  add(agentId: string): void {
    if (this.ids.has(agentId)) return;
    this.ids.add(agentId);
    this.save();
  }

  drop(agentId: string): void {
    if (this.ids.delete(agentId)) this.save();
  }

  /** Never throws: the tool call that handed the work off succeeded, whatever happens here. */
  private save(): void {
    try {
      this.d.kv.set(ORCHESTRATOR_HANDED_OFF_KEY, [...this.ids]);
    } catch (err) {
      this.failed(err);
    }
  }

  private failed(err: unknown): void {
    this.d.log?.('the list of handed-off agents failed', (err as Error).message);
  }
}
