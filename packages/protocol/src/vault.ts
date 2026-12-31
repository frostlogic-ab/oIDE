import { z } from 'zod';
import { Id } from './id.js';

/**
 * The `vault.*` commands (wiki vault.md › Commands). A passphrase and a recovery code only ever go in, in the commands
 * below; a new recovery code comes out once, in the answer that made it. An entry's value comes out only in the answer to
 * `vault.reveal`. No event and no error holds any of them.
 */

/**
 * Which agents may use the Vault, from the spec or the summary (wiki vault.md › Asking): not the orchestrator, a reviewer,
 * a board's triage agent, or an agent with a purpose, except research. The one rule for the tools and Give access. Retrieval agents may not either, but nothing here tells one: main and the MCP server check that.
 */
export function mayUseVault(x: { kind?: string | undefined; reviewOf?: string | undefined; /** Only `mayUseVaultSsh` reads it. */ boardPlan?: boolean | undefined; boardTriage?: boolean | undefined; purpose?: string | undefined }): boolean {
  return x.kind !== 'orchestrator' && x.reviewOf === undefined && !x.boardTriage && (x.purpose === undefined || x.purpose === 'research');
}

/** Which of them run `ssh` themselves, and so get the path of their SSH agent: not a board's planning agent, which has no shell to run `ssh` in: main runs it (`vault_ssh`). */
export function mayUseVaultSsh(x: Parameters<typeof mayUseVault>[0]): boolean {
  return mayUseVault(x) && !x.boardPlan;
}

export const VAULT_PASSPHRASE_LIMITS = { min: 12, max: 1024 } as const;

/** One that is being chosen. The length is counted as the Vault reads it (NFC), without spaces around it. */
export const VaultNewPassphrase = z
  .string()
  .max(VAULT_PASSPHRASE_LIMITS.max)
  .refine((p) => [...p.normalize('NFC').trim()].length >= VAULT_PASSPHRASE_LIMITS.min, `Use at least ${VAULT_PASSPHRASE_LIMITS.min} characters.`);
/** One that is checked: no rule but a bound, so a rule that changes later never keeps anyone out. */
export const VaultPassphrase = z.string().min(1).max(VAULT_PASSPHRASE_LIMITS.max);
/** As typed: case, spaces and dashes do not matter. */
export const VaultRecoveryCode = z.string().min(1).max(200);

export const VaultCreateInput = z.object({ passphrase: VaultNewPassphrase });
export const VaultUnlockInput = z.object({ passphrase: VaultPassphrase });
export const VaultRecoverInput = z.object({ code: VaultRecoveryCode, passphrase: VaultNewPassphrase });
export const VaultReplaceRecoveryCodeInput = z.object({ passphrase: VaultPassphrase });
/** `confirm`: the word the person typed. No passphrase: it is for a Vault nobody can open. */
export const VAULT_REMOVE_WORD = 'remove';
export const VaultRemoveInput = z.strictObject({ confirm: z.literal(VAULT_REMOVE_WORD) });
export const VaultConfirmTabInput = z.object({ passphrase: VaultPassphrase });

/** `runningSince`: when oIDE started, which is why the Vault is locked if nobody unlocked it since (epoch ms). */
const RunningSince = z.number().int();
/** Set after too many wrong passphrases or codes: until then every try is refused (epoch ms). */
const RetryAt = z.number().int().optional();
/**
 * On a server: every other `vault.*` command from this page is refused with the same code, because it came over plain HTTP.
 * Only in the answer to `vault.status`: `vault.changed` goes to every tab, and each may have come another way.
 */
const Refused = z.literal('insecure').optional();

export const VaultStatus = z.discriminatedUnion('state', [
  /** Nobody has made one yet. */
  z.strictObject({ state: z.literal('none'), runningSince: RunningSince, refused: Refused }),
  z.strictObject({ state: z.literal('locked'), runningSince: RunningSince, retryAt: RetryAt, refused: Refused }),
  z.strictObject({ state: z.literal('unlocked'), unlockedSince: z.number().int(), runningSince: RunningSince, retryAt: RetryAt, refused: Refused }),
]);
export type VaultStatus = z.infer<typeof VaultStatus>;

/**
 * The status after an unlock, with what it did for the agents that waited, each counted once. `needAnswer`: they need
 * the person's answer to use an entry. `carryOn`: every other agent that goes on now. An agent that oIDE may not wake
 * (`VaultNotWoken`) is in neither.
 */
export const VaultUnlocked = z.strictObject({
  state: z.literal('unlocked'),
  unlockedSince: z.number().int(),
  runningSince: RunningSince,
  retryAt: RetryAt,
  refused: Refused,
  agents: z.strictObject({ carryOn: z.number().int().nonnegative(), needAnswer: z.number().int().nonnegative() }),
});
export type VaultUnlocked = z.infer<typeof VaultUnlocked>;

/** The only time this recovery code is given. */
export const VaultCreated = z.strictObject({ recoveryCode: z.string(), status: VaultStatus });
export type VaultCreated = z.infer<typeof VaultCreated>;
export const VaultRecoveryCodeReplaced = z.strictObject({ recoveryCode: z.string() });
export type VaultRecoveryCodeReplaced = z.infer<typeof VaultRecoveryCodeReplaced>;

/** `copy`: the file name, in the `backups` folder of oIDE's data, of the copy of the database made before. */
export const VaultRemoved = z.strictObject({ status: VaultStatus, copy: z.string() });
export type VaultRemoved = z.infer<typeof VaultRemoved>;

/** On a server: `proof` says that the passphrase was given in this tab. For that tab alone, and only in its memory. */
export const VaultTabConfirmed = z.strictObject({ proof: z.string(), validUntil: z.number().int() });
export type VaultTabConfirmed = z.infer<typeof VaultTabConfirmed>;
/** `place`: one host or command as typed. `valueBytes`: a file, and the most of any other value, as UTF-8. */
export const VAULT_ENTRY_LIMITS = { name: 200, note: 4000, place: 500, places: 100, valueBytes: 64 * 1024 } as const;

export const VaultEntryKind = z.enum(['token', 'login', 'ssh-key', 'file']);
export type VaultEntryKind = z.infer<typeof VaultEntryKind>;

const Value = z
  .string()
  .min(1)
  .refine((v) => new TextEncoder().encode(v).length <= VAULT_ENTRY_LIMITS.valueBytes, 'At most 64 KB.');

/** What an entry keeps secret. Goes in when it is added or replaced, and comes out only from `vault.reveal`. */
export const VaultValue = z.discriminatedUnion('kind', [
  /** Without the spaces and line breaks that a paste brings along. */
  z.object({ kind: z.literal('token'), token: z.string().trim().pipe(Value) }),
  z.object({ kind: z.literal('login'), username: Value, password: Value }),
  z.object({ kind: z.literal('ssh-key'), privateKey: Value }),
  z.object({ kind: z.literal('file'), content: Value }),
]);
export type VaultValue = z.infer<typeof VaultValue>;

const EntryName = z.string().trim().min(1).max(VAULT_ENTRY_LIMITS.name);
/** Agents can read it. */
const EntryNote = z.string().max(VAULT_ENTRY_LIMITS.note);
/** As typed: main checks what a host and a command may look like, and saves them in one form. */
const EntryPlaces = z.array(z.string().min(1).max(VAULT_ENTRY_LIMITS.place)).max(VAULT_ENTRY_LIMITS.places);

export const VaultEntryIdInput = z.object({ id: Id });
export const VaultAddEntryInput = z.object({
  name: EntryName,
  note: EntryNote.default(''),
  hosts: EntryPlaces.default([]),
  commands: EntryPlaces.default([]),
  value: VaultValue,
});
export type VaultAddEntryInput = z.infer<typeof VaultAddEntryInput>;
export const VaultMakeSshKeyInput = z.object({ name: EntryName, note: EntryNote.default(''), hosts: EntryPlaces });
export type VaultMakeSshKeyInput = z.infer<typeof VaultMakeSshKeyInput>;
/** What is not given stays. `hosts` and `commands` are the whole new list; one that was not there needs the passphrase. */
export const VaultEditEntryInput = z.object({
  id: Id,
  name: EntryName.optional(),
  note: EntryNote.optional(),
  hosts: EntryPlaces.optional(),
  commands: EntryPlaces.optional(),
  passphrase: VaultPassphrase.optional(),
});
export type VaultEditEntryInput = z.infer<typeof VaultEditEntryInput>;
/** The value must be of the entry's kind. */
export const VaultReplaceValueInput = z.object({ id: Id, value: VaultValue });
export type VaultReplaceValueInput = z.infer<typeof VaultReplaceValueInput>;
/** `how`: what the person does with it, for the log. */
export const VaultRevealInput = z.object({ id: Id, how: z.enum(['show', 'copy']), passphrase: VaultPassphrase });
export type VaultRevealInput = z.infer<typeof VaultRevealInput>;

/** What was copied, so that nothing else is cleared. Main keeps only a hash of it. */
export const VaultClearCopiedInput = z.object({ text: Value });
/** `clears`: false on a server, where the clipboard is the browser's. */
export const VaultClipboardCleared = z.strictObject({ clears: z.boolean() });
export type VaultClipboardCleared = z.infer<typeof VaultClipboardCleared>;

/** The tokens of a Claude sign-in (access, refresh, web session). An API key has `api` or `admin` in that place. */
const CLAUDE_TOKEN = /sk-ant-(?:oat|ort|sid)\d/i;
/** The sign-in as JSON, by its fields, also when its tokens look different one day: a token, and what only Claude's has. */
const TOKEN_FIELD = /\b(?:access|refresh)Token\\?["']?:/;
const CLAUDE_FIELD = /\buser:inference\b|\b(?:subscriptionType|rateLimitTier)\\?["']?:/;

/** Whether a text holds a Claude sign-in, also when a paste broke its lines. Main refuses one; a form finds with it which field held it. */
export function holdsClaudeSignIn(text: string): boolean {
  const bare = text.replace(/[\s\p{Cf}]/gu, '');
  return CLAUDE_TOKEN.test(bare) || (TOKEN_FIELD.test(bare) && CLAUDE_FIELD.test(bare));
}

/**
 * A server's SSH host key that a person's yes covers. `host` as the entry or the request names it, `key` its base64.
 * `known`: it was in the person's `known_hosts`; otherwise oIDE fetched it from the server.
 */
export const VaultHostKey = z.strictObject({
  host: z.string().min(1).max(VAULT_ENTRY_LIMITS.place),
  type: z.string().min(1).max(100),
  key: z.string().min(1).max(8192),
  fingerprint: z.string().min(1).max(100),
  known: z.boolean(),
});
export type VaultHostKey = z.infer<typeof VaultHostKey>;

/** An entry without its value; an SSH key's public half is not secret. `hostKeys`: an SSH key signs for these servers only. */
export const VaultEntrySummary = z.strictObject({
  id: Id,
  kind: VaultEntryKind,
  name: z.string(),
  note: z.string(),
  hosts: z.array(z.string()),
  commands: z.array(z.string()),
  createdAt: z.number(),
  updatedAt: z.number(),
  publicKey: z.string().optional(),
  hostKeys: z.array(VaultHostKey).optional(),
});
export type VaultEntrySummary = z.infer<typeof VaultEntrySummary>;
/** `damaged`: the ids of entries that cannot be read, which can only be removed. */
export const VaultEntryList = z.strictObject({ entries: z.array(VaultEntrySummary), damaged: z.array(Id) });
export type VaultEntryList = z.infer<typeof VaultEntryList>;
/** Added, edited, replaced or removed: read it again. */
export const VaultEntryChanged = z.strictObject({ id: Id });

/**
 * The Vault's audit log (ADR 0068, wiki vault.md): one row for each request, decision, use and action of the person.
 *
 * No field may hold a secret value, so every object here is strict: a field that is not listed is refused, not dropped.
 * Hosts and commands go in as the agent gave them, before any secret is filled in. A result is a yes or no and a number,
 * never output, which could contain the value.
 */

export const VAULT_LOG_LIMITS = { reason: 4000, host: 500, url: 4000, command: 64 * 1024, page: 200 } as const;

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

const Host = z.string().min(1).max(VAULT_LOG_LIMITS.host);
/** The methods `vault_fetch` can send. Not TRACE, which sends the credential back, nor CONNECT. */
export const VaultFetchMethod = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
export type VaultFetchMethod = z.infer<typeof VaultFetchMethod>;

const VariableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,199}$/, 'A variable name has letters, digits and _ only.');
/**
 * How a command gets the secret (wiki vault.md › Commands with a secret). `login`: the user name and the password of a login
 * in two variables; the other ways give a login's password alone. `file`: a temporary file, whose path goes in the
 * variable, in place of `{file}` in the arguments, or both.
 */
export const VaultSecretIn = z.discriminatedUnion('way', [
  z.strictObject({ way: z.literal('stdin') }),
  z.strictObject({ way: z.literal('env'), variable: VariableName }),
  z.strictObject({ way: z.literal('login'), usernameVariable: VariableName, passwordVariable: VariableName }),
  z.strictObject({ way: z.literal('file'), variable: VariableName.optional() }),
]);
export type VaultSecretIn = z.infer<typeof VaultSecretIn>;

/**
 * `method` and `path`: of a web request that oIDE sent. The path is without its query, which may hold private things.
 * `secretIn`: set when oIDE runs the command itself, which is then written exactly as it runs. Show it with the command.
 */
const Command = z.strictObject({ command: z.string().min(1).max(VAULT_LOG_LIMITS.command), secretIn: VaultSecretIn.optional() });
export const VaultLogTarget = z.union([z.strictObject({ host: Host, method: VaultFetchMethod.optional(), path: z.string().max(VAULT_LOG_LIMITS.url).optional() }), Command]);
export type VaultLogTarget = z.infer<typeof VaultLogTarget>;

export const VaultLogDecision = z.enum(['once', 'session', 'always', 'denied', 'no-answer', 'revoked']);
export type VaultLogDecision = z.infer<typeof VaultLogDecision>;

/** Why oIDE ended a use before it was done. */
export const VaultUseStopped = z.enum(['revoked', 'removed', 'archived', 'locked', 'cancelled', 'timed-out', 'quit']);
export type VaultUseStopped = z.infer<typeof VaultUseStopped>;
/** Why a web request has no answer by itself. `not-sent`: the value does not fit where it should go. */
export const VaultFetchFailed = z.enum(['not-sent', 'connection', 'certificate']);
export type VaultFetchFailed = z.infer<typeof VaultFetchFailed>;

/** `code`: an HTTP status or an exit code. `signed`: an SSH login was signed; how it went on is not known. */
export const VaultLogResult = z.strictObject({ ok: z.boolean(), code: z.number().int().optional(), signed: z.literal(true).optional(), stopped: z.enum([...VaultUseStopped.options, ...VaultFetchFailed.options]).optional() });
export type VaultLogResult = z.infer<typeof VaultLogResult>;

/** What the person does with the Vault itself, and with one of its entries. */
export const VaultLogVaultAction = z.enum(['create', 'unlock', 'lock', 'recovery-code-used', 'recovery-code-replaced']);
export type VaultLogVaultAction = z.infer<typeof VaultLogVaultAction>;
export const VaultLogEntryAction = z.enum(['add', 'edit', 'replace', 'remove', 'show', 'copy']);
export type VaultLogEntryAction = z.infer<typeof VaultLogEntryAction>;
/** What an edit changed; never the text before or after it. */
export const VaultLogEditPart = z.enum(['name', 'note', 'hosts-added', 'hosts-removed', 'commands-added', 'commands-removed']);
export type VaultLogEditPart = z.infer<typeof VaultLogEditPart>;

/**
 * What oIDE keeps in the Vault for itself (wiki vault.md › System entries), by the kind that is moved there together.
 * No agent sees these entries or can ask for them.
 */
export const VaultSystemKind = z.enum(['model-keys', 'mcp-tokens']);
export type VaultSystemKind = z.infer<typeof VaultSystemKind>;
/** Not random, as an entry's: it says what the entry is for, also while the Vault is locked (`model:<id of the custom model>`, `mcp:<id of the MCP server>`). */
export const VaultSystemId = z.string().min(1).max(200);
export const VaultSystemRef = z.strictObject({ id: VaultSystemId, name: Name });
export type VaultSystemRef = z.infer<typeof VaultSystemRef>;

/** The access that let an agent in, or that a decision gave or ended: `at` is when the person gave it, `to` who has it. */
export const VaultLogAccess = z.strictObject({ id: Id, at: z.number().int(), to: Named.extend({ kind: z.enum(['agent', 'project']) }) });
export type VaultLogAccess = z.infer<typeof VaultLogAccess>;

export const VaultLogEvent = z.union([
  /** An agent's request, what was decided about it, or a use. Without `decision`: it asked and nothing is decided yet. */
  z
    .strictObject({
      kind: z.literal('access'),
      /** The rows of one ask have the same one: the request, no answer in time, the decision, and the use that followed. */
      ask: Id.optional(),
      /** Missing when access for a project was given in advance, or revoked. */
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
      access: VaultLogAccess.optional(),
      /** Set once the entry was used. */
      result: VaultLogResult.optional(),
      /** With `always` for all agents of the project: whether it holds for Autopilot and scheduled agents too. */
      unattended: z.boolean().optional(),
      /** With `no-answer`: the agent was told to go on without it, and can still get an answer. Else nobody can answer any more. */
      stillOpen: z.literal(true).optional(),
    })
    .refine((e) => (e.decision === undefined || e.decision === 'no-answer') === (e.decidedBy === undefined), { path: ['decidedBy'], message: 'Say who decided' }),
  z.strictObject({ kind: z.literal('person'), action: VaultLogVaultAction }),
  z.strictObject({ kind: z.literal('person'), action: VaultLogEntryAction.exclude(['edit']), entry: VaultLogEntryRef }),
  z.strictObject({ kind: z.literal('person'), action: VaultLogEntryAction.extract(['edit']), entry: VaultLogEntryRef, changed: z.array(VaultLogEditPart).min(1) }),
  /** oIDE started again, which leaves the Vault locked. */
  z.strictObject({ kind: z.literal('oide'), action: z.literal('restarted') }),
  /** An SSH key's entry now trusts these host keys of this host: read when it was saved, or after a yes to a request that showed them. */
  z.strictObject({ kind: z.literal('oide'), action: z.literal('host-keys-saved'), entry: VaultLogEntryRef, host: z.string().min(1).max(VAULT_LOG_LIMITS.host), fingerprints: z.array(z.string().max(100)).min(1) }),
  /** The person moved everything of this kind into the Vault: from now on it is kept there. */
  z.strictObject({ kind: z.literal('system'), action: z.literal('moved'), what: VaultSystemKind }),
  /** A system entry was written. `rev`: of what it holds now, so an older row that is put back does not count. */
  z.strictObject({ kind: z.literal('system'), action: z.enum(['added', 'replaced']), entry: VaultSystemRef, rev: Id }),
  z.strictObject({ kind: z.literal('system'), action: z.literal('removed'), entry: VaultSystemRef.partial({ name: true }) }),
  /** oIDE read it for this agent, which starts with it, or for the person's own test of it (no `agent`). */
  z.strictObject({ kind: z.literal('system'), action: z.literal('used'), entry: VaultSystemRef, agent: Named.optional() }),
]);
export type VaultLogEvent = z.infer<typeof VaultLogEvent>;

/** `seq` counts up from 1 in the order the rows were written; `at` is when it happened (epoch ms). */
export const VaultLogRow = z.strictObject({ seq: z.number().int().positive(), at: z.number().int(), event: VaultLogEvent });
export type VaultLogRow = z.infer<typeof VaultLogRow>;

/** A page of the log, newest first. The filters combine; `before` is the last page's `next`. */
export const VaultLogQuery = z.strictObject({
  /** Also of a system entry. */
  entryId: VaultSystemId.optional(),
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

/** `vault.readLog`: a page of the log for the person. */
export const VaultLogRead = z.strictObject({
  rows: z.array(VaultLogRow),
  next: z.number().int().positive().optional(),
  /** Those of the page's agents that are on the Wall or in the archive, so they can be opened. */
  existing: z.array(Id),
  /** Every agent and project of the whole log, by the name it had last, the newest first: what it can be filtered by. */
  agents: z.array(Named),
  projects: z.array(Named),
});
export type VaultLogRead = z.infer<typeof VaultLogRead>;

/**
 * Something is wrong between two times: rows were changed, removed, added or moved there. `from` is the last good row
 * before it (missing: from the start of the log), `to` the first good one after it, or the time of a cut-off newest row
 * (missing: up to the end of the log).
 */
export const VaultLogProblem = z.strictObject({ from: z.number().int().optional(), to: z.number().int().optional() });
export type VaultLogProblem = z.infer<typeof VaultLogProblem>;
/** `vault.checkLog`: every such place, oldest first. Empty: no row was changed or is missing. */
export const VaultLogCheck = z.strictObject({ problems: z.array(VaultLogProblem) });
export type VaultLogCheck = z.infer<typeof VaultLogCheck>;
/** A row was added: read the newest page again. It says nothing of the row. */
export const VaultLogChanged = z.strictObject({});

/**
 * Who may use an entry (wiki vault.md › Access). An agent asks inside main; the person answers with the commands below.
 * Nothing of this goes through the permission prompts or `.oide/permissions.json`.
 */

/** `openRequests`: for each agent. */
export const VAULT_ACCESS_LIMITS = { reason: 1000, openRequests: 5 } as const;

/** One use of an entry: at a host, in one web request (the full address, as the person sees it), or in a command. */
export const VaultUse = z.union([z.strictObject({ host: Host }), z.strictObject({ host: Host, method: VaultFetchMethod, url: z.string().min(1).max(VAULT_LOG_LIMITS.url) }), Command]);
export type VaultUse = z.infer<typeof VaultUse>;

/** What an agent asks: to use this entry at one host, in one web request or in one command, and why. */
export const VaultAsk = z.strictObject({
  agent: Id,
  entry: Id,
  use: VaultUse,
  reason: z.string().trim().min(1).max(VAULT_ACCESS_LIMITS.reason),
});
export type VaultAsk = z.infer<typeof VaultAsk>;

/** How long a `vault_ask` call waits before it tells the agent to go on without an answer. */
export const VAULT_ANSWER_WAIT_MS = 10 * 60_000;

/**
 * Why oIDE did not wake an agent to tell it the answer: its card is over its budget, the person stopped it, its plan
 * limit stopped it, or it cannot be resumed (its worktree is gone). It is told once it is back at work.
 */
export const VaultNotWoken = z.enum(['budget', 'stopped', 'limit', 'blocked']);
export type VaultNotWoken = z.infer<typeof VaultNotWoken>;

/** What oIDE says to an agent that asked: the same words in the answer of its call and in a later message. */
export const VAULT_WORDS = {
  use: (use: VaultUse): string => ('command' in use ? `for ${use.command}` : 'url' in use ? `for ${use.method} ${use.url}` : `at ${use.host}`),
  howLong: { once: 'once', session: 'for the rest of this session', always: 'until the user takes it back' },
  denied: (name: string): string => `${name} was denied. Do not ask for the same thing again. Carry on without it, or say what is blocked.`,
  gone: (name: string): string => `Nobody can answer this request any more: ${name} was removed from the Vault. Carry on without it, or say what is blocked.`,
  removed: 'Nobody can answer this any more: the Vault was removed, with everything in it. Carry on without it, or say what is blocked.',
  noAnswer: (name: string): string =>
    `There is no answer yet for ${name}. Carry on with work that does not need it. If nothing is left, end your turn and say what is blocked. The request stays open, and I will tell you when it is answered.`,
  locked: 'The Vault is still locked. Carry on with work that does not need it. If nothing is left, end your turn and say what is blocked. I will tell you when it is unlocked.',
  unlocked: 'The Vault is unlocked. Ask again for what you need and carry on.',
} as const;

/** An open request, as the person sees it. */
export const VaultRequest = z.strictObject({
  id: Id,
  at: z.number().int(),
  agent: Named,
  project: Named,
  work: VaultLogWork.optional(),
  startedBy: VaultLogStarter,
  /** Autopilot or a schedule started the agent, or the agent that started it. */
  unattended: z.boolean(),
  entry: z.strictObject({ id: Id, name: Name, kind: VaultEntryKind }),
  use: VaultUse,
  /** Not one of the entry's hosts or commands: it can only be allowed once, or denied. */
  outside: z.boolean(),
  /** The agent's own words. */
  reason: z.string(),
  /** For an SSH key: the keys of the server at `use.host`. A yes is for these only. */
  hostKeys: z.array(VaultHostKey).optional(),
  /** Answered already, and nothing is left to answer: it is listed only until oIDE can tell the agent. */
  untold: z.strictObject({ decision: z.enum(['once', 'session', 'always', 'denied']), why: VaultNotWoken }).optional(),
});
export type VaultRequest = z.infer<typeof VaultRequest>;

/** An agent that asked for something, and why, in its own words. From memory only: after a restart oIDE does not have it. */
export const VaultWaitReason = z.strictObject({ agent: Id, reason: z.string() });
export type VaultWaitReason = z.infer<typeof VaultWaitReason>;

/** `unattended`: also Autopilot's and scheduled agents, and those they started. */
const Unattended = z.boolean().default(false);

/** `always` is for the agent that asked, or for all agents of its project. */
export const VaultAnswerRequestInput = z.discriminatedUnion('decision', [
  z.strictObject({ id: Id, decision: z.enum(['once', 'session', 'denied']) }),
  z.strictObject({
    id: Id,
    decision: z.literal('always'),
    to: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('agent') }), z.strictObject({ kind: z.literal('project'), unattended: Unattended })]),
    passphrase: VaultPassphrase,
  }),
]);
export type VaultAnswerRequestInput = z.infer<typeof VaultAnswerRequestInput>;

export const VaultRequestAnswered = z.strictObject({ request: VaultRequest, decision: z.enum(['once', 'session', 'always', 'denied']) });
export type VaultRequestAnswered = z.infer<typeof VaultRequestAnswered>;

/** Access given in advance: `session` to one agent, `always` to one agent or to all agents of a project. */
export const VaultGiveAccessInput = z.discriminatedUnion('how', [
  z.strictObject({ how: z.literal('session'), entry: Id, agent: Id }),
  z.strictObject({
    how: z.literal('always'),
    entry: Id,
    to: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('agent'), id: Id }), z.strictObject({ kind: z.literal('project'), id: Id, unattended: Unattended })]),
    passphrase: VaultPassphrase,
  }),
]);
export type VaultGiveAccessInput = z.infer<typeof VaultGiveAccessInput>;

/** Who has access. An agent's project is kept too: the access ends with it. */
export const VaultAccessHolder = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('agent'), id: Id, name: Name, projectId: Id }),
  z.strictObject({ kind: z.literal('project'), id: Id, name: Name, unattended: z.boolean() }),
]);
export type VaultAccessHolder = z.infer<typeof VaultAccessHolder>;

/** Access the person gave to one entry. `use`: with `once`, the only use it is for; it is gone after that use. */
export const VaultAccessInfo = z.strictObject({
  id: Id,
  at: z.number().int(),
  entry: Id,
  how: z.enum(['once', 'session', 'always']),
  holder: VaultAccessHolder,
  use: VaultUse.optional(),
  /** With `once` for an SSH key at a host that is not one of the entry's: the server's keys. */
  hostKeys: z.array(VaultHostKey).optional(),
});
export type VaultAccessInfo = z.infer<typeof VaultAccessInfo>;
/** `usedAt`: its last use, missing before the first. `open`: how many uses with it are under way now, which a revoke would end; missing when none are. */
export const VaultAccessListed = VaultAccessInfo.extend({ usedAt: z.number().int().optional(), open: z.number().int().positive().optional() });
export type VaultAccessListed = z.infer<typeof VaultAccessListed>;
/** `damaged`: the ids of access that cannot be read. It lets nobody in and can only be revoked. */
export const VaultAccessList = z.strictObject({ access: z.array(VaultAccessListed), damaged: z.array(Id) });
export type VaultAccessList = z.infer<typeof VaultAccessList>;

export const VaultRevokeAccessInput = z.strictObject({ id: Id });
/** `closed`: how many uses under way were ended. */
export const VaultAccessRevoked = z.strictObject({ closed: z.number().int().nonnegative() });
export type VaultAccessRevoked = z.infer<typeof VaultAccessRevoked>;
/** The last use of an entry. `exists`: the agent is on the Wall or in the archive, so it can be opened. */
export const VaultLastUse = z.strictObject({ entry: Id, at: z.number().int(), agent: Named.extend({ exists: z.boolean() }).optional() });
export type VaultLastUse = z.infer<typeof VaultLastUse>;
/** A request for this entry was opened or closed, access to it given or ended, or it was used: read the lists again. */
export const VaultAccessChanged = z.strictObject({ entry: Id });

/** What oIDE keeps in the Vault for itself, without its values. `at`: when it was last written. */
export const VaultSystemEntry = z.strictObject({ id: VaultSystemId, kind: VaultSystemKind, name: z.string(), at: z.number().int(), lastUse: z.number().int().optional() });
export type VaultSystemEntry = z.infer<typeof VaultSystemEntry>;
/** A kind that can be moved into the Vault: the names of what oIDE still keeps outside it, the person's own words. */
export const VaultMovable = z.strictObject({ kind: VaultSystemKind, names: z.array(z.string()).min(1) });
export type VaultMovable = z.infer<typeof VaultMovable>;
/** `damaged`: system entries that cannot be read, which can only be removed or saved anew. No `name`: what it was for is gone. */
export const VaultSystemList = z.strictObject({ entries: z.array(VaultSystemEntry), damaged: z.array(z.strictObject({ id: VaultSystemId, name: z.string().optional() })), movable: z.array(VaultMovable) });
export type VaultSystemList = z.infer<typeof VaultSystemList>;
export const VaultMoveInput = z.strictObject({ kind: VaultSystemKind });
export type VaultMoveInput = z.infer<typeof VaultMoveInput>;
export const VaultMoved = z.strictObject({ moved: z.number().int().nonnegative() });
export type VaultMoved = z.infer<typeof VaultMoved>;
export const VaultSystemIdInput = z.strictObject({ id: VaultSystemId });
/** A system entry was written, moved, used or removed: read the list again. It says nothing of the entry. */
export const VaultSystemChanged = z.strictObject({});
