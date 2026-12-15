import { z } from 'zod';

/**
 * What an agent's worktree last had its dependencies installed for (wiki verification.md › Dependencies before checks):
 * written when the agent's setup finishes (agents.ts, `setupKeyAt(path, 'HEAD', …)`) and when ChecksService ran the
 * setup again before a check run. ChecksService compares it with the worktree's key now (`setupKeyOfWorktree`): a merge
 * that changed the lockfile, or `node_modules` gone, runs the setup again first. Local state (`ui_state`): it outlives a
 * restart.
 */
export const SetupRecord = z.object({
  /** The worktree it is for: another folder is not covered by it. */
  path: z.string().min(1),
  /** `setupKeyAt`'s `<command>|<hash>`. */
  key: z.string().min(1),
  /** `node_modules` was at the worktree's root after the setup: when it is gone, the setup runs again. */
  modules: z.boolean(),
});
export type SetupRecord = z.infer<typeof SetupRecord>;

interface Kv {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): unknown;
}

const keyOf = (agentId: string): string => `agentSetupKey:${agentId}`;

export function noteSetupRecord(kv: Kv, agentId: string, record: SetupRecord): void {
  try {
    kv.set(keyOf(agentId), record);
  } catch {}
}

/** The agent's record, or undefined when none was kept (or it cannot be read). */
export function setupRecordOf(kv: Kv, agentId: string): SetupRecord | undefined {
  try {
    const r = SetupRecord.safeParse(kv.get(keyOf(agentId)));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

export function forgetSetupRecord(kv: Kv, agentId: string): void {
  try {
    kv.delete(keyOf(agentId));
  } catch {}
}
