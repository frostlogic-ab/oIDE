import { z } from 'zod';
import { Id } from './id.js';

/**
 * The Vault's audit log (ADR 0068, wiki vault.md): one row for each request, decision, use and action of the person.
 *
 * No field may hold a secret value, so every object here is strict: a field that is not listed is refused, not dropped.
 * Hosts and commands go in as the agent gave them, before any secret is filled in. A result is a yes or no and a number,
 * never output, which could contain the value.
 */

export const VAULT_LOG_LIMITS = { reason: 4000, host: 500, command: 64 * 1024, page: 200 } as const;

const Name = z.string().min(1);
/** An id and the name it had when the row was written. The row keeps both after the thing itself is gone. */
const Named = z.strictObject({ id: Id, name: Name });

/** The name is missing only when it was not known: names are encrypted too, so a locked Vault cannot give one. */
export const VaultLogEntryRef = z.strictObject({ id: Id, name: Name.optional() });
export type VaultLogEntryRef = z.infer<typeof VaultLogEntryRef>;

/** What the agent was working on, when it was started for a board card or by a schedule. */
export const VaultLogWork = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('card'), boardId: Id, id: Id, name: Name }),
  z.strictObject({ kind: z.literal('schedule'), id: Id, name: Name }),
]);
export type VaultLogWork = z.infer<typeof VaultLogWork>;

/** Who started the agent. `agent` names the other agent. */
export const VaultLogStarter = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['person', 'autopilot', 'schedule']) }),
  z.strictObject({ kind: z.literal('agent'), id: Id, name: Name }),
]);
export type VaultLogStarter = z.infer<typeof VaultLogStarter>;

export const VaultLogTarget = z.union([
  z.strictObject({ host: z.string().min(1).max(VAULT_LOG_LIMITS.host) }),
  z.strictObject({ command: z.string().min(1).max(VAULT_LOG_LIMITS.command) }),
]);
export type VaultLogTarget = z.infer<typeof VaultLogTarget>;

export const VaultLogDecision = z.enum(['once', 'session', 'always', 'denied', 'no-answer', 'revoked']);
export type VaultLogDecision = z.infer<typeof VaultLogDecision>;

/** `code`: an HTTP status or an exit code. */
export const VaultLogResult = z.strictObject({ ok: z.boolean(), code: z.number().int().optional() });
export type VaultLogResult = z.infer<typeof VaultLogResult>;

/** What the person does with the Vault itself, and with one of its entries. */
export const VaultLogVaultAction = z.enum(['create', 'unlock', 'lock', 'recovery-code-used', 'recovery-code-replaced']);
export type VaultLogVaultAction = z.infer<typeof VaultLogVaultAction>;
export const VaultLogEntryAction = z.enum(['add', 'edit', 'replace', 'remove', 'show', 'copy']);
export type VaultLogEntryAction = z.infer<typeof VaultLogEntryAction>;

export const VaultLogEvent = z.union([
  /** An agent's request, what was decided about it, or a use. Without `decision`: it asked and nothing is decided yet. */
  z
    .strictObject({
      kind: z.literal('access'),
      /** Missing when a decision is about all agents of the project. */
      agent: Named.optional(),
      project: Named.optional(),
      work: VaultLogWork.optional(),
      startedBy: VaultLogStarter.optional(),
      entry: VaultLogEntryRef.optional(),
      /** The agent's own words. */
      reason: z.string().max(VAULT_LOG_LIMITS.reason).optional(),
      target: VaultLogTarget.optional(),
      decision: VaultLogDecision.optional(),
      /** The person now, or a grant they gave before. Set with every decision but `no-answer`. */
      decidedBy: z.enum(['person', 'grant']).optional(),
      /** Set once the entry was used. */
      result: VaultLogResult.optional(),
    })
    .refine((e) => (e.decision === undefined || e.decision === 'no-answer') === (e.decidedBy === undefined), { path: ['decidedBy'], message: 'Say who decided' }),
  z.strictObject({ kind: z.literal('person'), action: VaultLogVaultAction }),
  z.strictObject({ kind: z.literal('person'), action: VaultLogEntryAction, entry: VaultLogEntryRef }),
  /** oIDE started again, which leaves the Vault locked. */
  z.strictObject({ kind: z.literal('oide'), action: z.literal('restarted') }),
]);
export type VaultLogEvent = z.infer<typeof VaultLogEvent>;

/** `seq` counts up from 1 in the order the rows were written; `at` is when it happened (epoch ms). */
export const VaultLogRow = z.strictObject({ seq: z.number().int().positive(), at: z.number().int(), event: VaultLogEvent });
export type VaultLogRow = z.infer<typeof VaultLogRow>;

/** A page of the log, newest first. The filters combine; `before` is the last page's `next`. */
export const VaultLogQuery = z.strictObject({
  entryId: Id.optional(),
  agentId: Id.optional(),
  projectId: Id.optional(),
  before: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(VAULT_LOG_LIMITS.page).default(50),
});
export type VaultLogQuery = z.infer<typeof VaultLogQuery>;
export type VaultLogQueryInput = z.input<typeof VaultLogQuery>;

export const VaultLogPage = z.strictObject({
  rows: z.array(VaultLogRow),
  /** Set when older rows match too. */
  next: z.number().int().positive().optional(),
  /** Rows passed on the way that cannot be read, so no filter could be applied to them. */
  unreadable: z.number().int().nonnegative(),
});
export type VaultLogPage = z.infer<typeof VaultLogPage>;

/**
 * Something is wrong between two times: rows were changed, removed, added or moved there. `from` is the last good row
 * before it (missing: from the start of the log), `to` the first good one after it, or the time of a cut-off newest row
 * (missing: up to the end of the log).
 */
export const VaultLogProblem = z.strictObject({ from: z.number().int().optional(), to: z.number().int().optional() });
export type VaultLogProblem = z.infer<typeof VaultLogProblem>;
