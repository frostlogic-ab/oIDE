import { z } from 'zod';
import type { KvRepo } from '@oide/store';

/**
 * The work the orchestrator handed off (wiki orchestrator.md › Told now, or kept): the agents it started or wrote to,
 * by `artifact_agent_start`, `agent_send`, `agents_start` or `oide_invoke`. It told the person "I'll tell you when it's
 * ready", so OrchestratorHeardService sends it every event of these agents, and only the needed ones of the others.
 *
 * And the work it follows because the person asked to hear about it (`work_follow`): agents it did not start, and
 * boards. A board stands for every agent on it, looked up when an event comes (OrchestratorHeardService).
 *
 * Kept in `ui_state` (`orchestrator-handed-off`, `orchestrator-followed`), so a restart of oIDE does not forget them.
 * Ids only. An agent's id goes when it is merged, archived or removed; a board's when it is no longer followed or is
 * deleted.
 */

export const ORCHESTRATOR_HANDED_OFF_KEY = 'orchestrator-handed-off';
export const ORCHESTRATOR_FOLLOWED_KEY = 'orchestrator-followed';

/** One item the person asked to hear about. */
const FollowedItem = z.object({ kind: z.enum(['agent', 'board']), id: z.string() });
export type FollowedItem = z.infer<typeof FollowedItem>;

export interface OrchestratorHandedOffDeps {
  kv: Pick<KvRepo, 'get' | 'set'>;
  log?(message: string, detail?: unknown): void;
}

export class OrchestratorHandedOff {
  private readonly ids: Set<string>;
  /** In the order they were followed. */
  private items: FollowedItem[] = [];

  constructor(private readonly d: OrchestratorHandedOffDeps) {
    let saved: string[] | undefined;
    try {
      saved = d.kv.get(ORCHESTRATOR_HANDED_OFF_KEY, z.array(z.string()));
    } catch (err) {
      this.failed(err);
    }
    this.ids = new Set(saved);
    try {
      this.items = d.kv.get(ORCHESTRATOR_FOLLOWED_KEY, z.array(FollowedItem)) ?? [];
    } catch (err) {
      this.failed(err);
    }
  }

  /** Handed off, or followed by its own id (not by its board: `hasBoard`). */
  has(agentId: string): boolean {
    return this.ids.has(agentId) || this.follows({ kind: 'agent', id: agentId });
  }

  hasBoard(boardId: string): boolean {
    return this.follows({ kind: 'board', id: boardId });
  }

  add(agentId: string): void {
    if (this.ids.has(agentId)) return;
    this.ids.add(agentId);
    this.save();
  }

  /** The agent is gone, or the person no longer wants to hear about it. */
  drop(agentId: string): void {
    if (this.ids.delete(agentId)) this.save();
    this.unfollow({ kind: 'agent', id: agentId });
  }

  dropBoard(boardId: string): void {
    this.unfollow({ kind: 'board', id: boardId });
  }

  /** What the person asked to hear about, oldest first (not what was only handed off). */
  followed(): readonly FollowedItem[] {
    return this.items;
  }

  follow(item: FollowedItem): void {
    if (this.follows(item)) return;
    this.items = [...this.items, item];
    this.saveFollowed();
  }

  private follows(item: FollowedItem): boolean {
    return this.items.some((i) => i.kind === item.kind && i.id === item.id);
  }

  private unfollow(item: FollowedItem): void {
    if (!this.follows(item)) return;
    this.items = this.items.filter((i) => i.kind !== item.kind || i.id !== item.id);
    this.saveFollowed();
  }

  /** Never throws: the tool call that handed the work off succeeded, whatever happens here. */
  private save(): void {
    this.write(ORCHESTRATOR_HANDED_OFF_KEY, [...this.ids]);
  }

  private saveFollowed(): void {
    this.write(ORCHESTRATOR_FOLLOWED_KEY, this.items);
  }

  private write(key: string, value: unknown): void {
    try {
      this.d.kv.set(key, value);
    } catch (err) {
      this.failed(err);
    }
  }

  private failed(err: unknown): void {
    this.d.log?.('the list of handed-off agents failed', (err as Error).message);
  }
}
