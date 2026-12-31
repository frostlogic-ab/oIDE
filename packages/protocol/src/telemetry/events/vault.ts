import { z } from 'zod';
import { AgentProvider } from '../../agent.js';
import { VaultEntryKind, VaultFetchFailed, VaultNotWoken, VaultSystemKind, VaultUseStopped } from '../../vault.js';
import { CountBucket, DurationBucket } from '../buckets.js';
import { def } from '../define.js';

/** The Vault (ADR 0068). Never a passphrase, a code, an entry's name, note, host, command or value, an agent's reason, or how often a try was wrong. */
export const VAULT_EVENTS = {
  vault_created: def({
    from: 'main',
    question: 'Do people make a Vault? One per Vault made.',
    props: z.object({}),
  }),
  vault_unlocked: def({
    from: 'main',
    question: 'Do people who have a Vault go on using it, and how often do they need the recovery code because the passphrase is forgotten? One each time a locked Vault opens; never for the one just made.',
    props: z.object({ how: z.enum(['passphrase', 'code']) }),
  }),
  vault_removed: def({
    from: 'main',
    question: 'Do people have to remove a whole Vault because nobody can open it? One per Vault removed.',
    props: z.object({}),
  }),
  vault_entry_added: def({
    from: 'main',
    question: 'What do people keep in the Vault, and do they let oIDE make an SSH key or paste their own? One per entry added.',
    props: z.object({ kind: VaultEntryKind, made: z.boolean() }),
  }),
  vault_entry_managed: def({
    from: 'main',
    question: 'What do people come back to an entry for: a new value, other places or a note, to see or copy the value themselves, or to remove it? One per action that worked.',
    props: z.object({ action: z.enum(['edit', 'replace', 'new-key', 'remove', 'show', 'copy']) }),
  }),
  vault_system_moved: def({
    from: 'main',
    question: 'Do people take the offers to move the model keys and the MCP tokens that oIDE itself uses into the Vault, and how many do they have? One per move that worked.',
    props: z.object({ what: VaultSystemKind, moved: CountBucket }),
  }),
  vault_log_checked: def({
    from: 'main',
    question: "Do people read the Vault's audit log, and does its check ever find it damaged? One each time the log of an entry or of the whole Vault is opened.",
    props: z.object({ damaged: z.boolean() }),
  }),
  vault_request_decided: def({
    from: 'main',
    question: 'How do people answer an agent that asks for an entry: once, for the session, always or no, and does it differ for agents that work with nobody watching? One per request the person answered.',
    props: z.object({ kind: VaultEntryKind, decision: z.enum(['once', 'session', 'always', 'denied']), attended: z.boolean() }),
  }),
  vault_access_given: def({
    from: 'main',
    question: 'Do people give access before an agent asks: to one agent or a project, for how long, and also for agents that work with nobody watching? One each time access is given in the Vault; not for an answer to a request.',
    props: z.object({ to: z.enum(['agent', 'project']), how: z.enum(['session', 'always']), unattended: z.boolean() }),
  }),
  vault_access_revoked: def({
    from: 'main',
    question: 'Do people take access back, and while it is in use? One per access revoked.',
    props: z.object({ inUse: z.boolean() }),
  }),
  vault_ask_waited: def({
    from: 'main',
    question:
      'How long does an agent that asks for an entry wait, is a locked Vault the reason, how often is there no answer in time, and do the agent CLIs hold the call until then or drop it? One per call that had to wait; none when access given before allows it.',
    props: z.object({ provider: AgentProvider, outcome: z.enum(['allowed', 'denied', 'gone', 'dropped', 'no-answer']), locked: z.boolean(), waited: DurationBucket }),
  }),
  vault_agent_told: def({
    from: 'main',
    question:
      'How long after its request does an agent whose call was over hear the answer, or that the Vault is unlocked, and what keeps oIDE from waking it? One per message sent, and one more, with the reason, when it could not be sent at first.',
    props: z.object({
      provider: AgentProvider,
      what: z.enum(['vault-allowed', 'vault-denied', 'vault-gone', 'vault-unlocked']),
      woken: z.enum(['yes', ...VaultNotWoken.options]),
      waited: DurationBucket,
    }),
  }),
  vault_ssh_login: def({
    from: 'main',
    question:
      "Do agents push and log in with SSH keys from the Vault, and what stops them: a server whose host key the entry does not have, access that ended, or an ssh program oIDE cannot find? One per login that ssh asked the agent's own SSH agent to sign, also when oIDE ran that ssh for a planning agent (`vault_ssh`).",
    props: z.object({ provider: AgentProvider, outcome: z.enum(['signed', 'failed', 'host_key', 'no_access', 'no_process']) }),
  }),
  vault_fetch_ended: def({
    from: 'main',
    question:
      'Do web requests that oIDE sends with an entry work, which way does the credential go in, and what stops them: the service (`refused`: a 4xx), the connection, the time limit, or a revoke? One per request that was allowed.',
    props: z.object({
      provider: AgentProvider,
      kind: VaultEntryKind,
      as: z.enum(['bearer', 'header', 'basic', 'form', 'json']),
      result: z.enum(['ok', 'redirect', 'refused', 'server-error', ...VaultUseStopped.options, ...VaultFetchFailed.options]),
      took: DurationBucket,
    }),
  }),
  vault_command_run: def({
    from: 'main',
    question: 'Do agents run commands with a secret, how does the secret go in, and do the commands work or does oIDE have to stop them? One per command that ran.',
    props: z.object({
      provider: AgentProvider,
      kind: VaultEntryKind,
      way: z.enum(['stdin', 'env', 'login', 'file']),
      outcome: z.enum(['ok', 'failed', ...VaultUseStopped.options]),
      took: DurationBucket,
    }),
  }),
} as const;
