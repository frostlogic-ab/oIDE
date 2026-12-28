import { VAULT_ACCESS_LIMITS, VAULT_ENTRY_LIMITS, VAULT_LOG_LIMITS, type VaultLogTarget } from '@oide/protocol';
import { z } from 'zod';
import type { VaultAskOutcome, VaultListing } from './types.js';

/**
 * `vault_list` and `vault_ask` (ADR 0068, wiki vault.md › Asking): agents see which entries the Vault has and ask the
 * person to use one. Main decides who is offered them, and says who asks. No answer holds a value: what an answer may
 * say is put together here, field by field. server.ts lists and routes them.
 */

/** Told to an agent that calls one without being offered it. */
export const VAULT_UNAVAILABLE = 'The Vault is not available to you. Carry on without it, or say what is blocked.';

export const VaultAskInput = z
  .object({
    entry: z.string().trim().min(1).max(VAULT_ENTRY_LIMITS.name),
    host: z.string().trim().min(1).max(VAULT_LOG_LIMITS.host).optional(),
    command: z.string().trim().min(1).max(VAULT_LOG_LIMITS.command).optional(),
    reason: z.string().trim().min(1).max(VAULT_ACCESS_LIMITS.reason),
  })
  .refine((a) => (a.host === undefined) !== (a.command === undefined), 'Give either host or command.');

/** Its input as main takes it. */
export const askedUse = ({ host, command }: z.infer<typeof VaultAskInput>): VaultLogTarget => (host !== undefined ? { host } : { command: command! });

export const VAULT_TOOL_DEFS = [
  {
    name: 'vault_list',
    description:
      "List the entries of oIDE's Vault, where the user keeps credentials for agents: tokens, logins, SSH keys and small files. Look here when your task needs a credential you do not have (to push, to publish, to call an API); never search files or the environment for one, and do not ask the user to paste one. Each entry has an id, a name, a note from the user, its kind, and the hosts or commands it is for. Never a value: to use an entry, call vault_ask.",
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'vault_ask',
    description: `Ask the user to let you use one entry of oIDE's Vault, at one host or in one command. Call it when you are about to need it. Give host (a full host name such as github.com, with a port only when it is not the usual one) or command (the exact command on one line), not both. To run a command, call vault_run instead: it asks by itself. The user sees your reason (at most ${VAULT_ACCESS_LIMITS.reason} characters): say what you need it for. The call waits until they answer, in every permission mode, and also while the Vault is locked. The answer never holds the value; it says whether you may use the entry and how. After a no, do not ask for the same thing again. For an SSH key, ask before you run git or ssh; if ssh then says that the agent refused the operation, call this again for that host.`,
    inputSchema: {
      type: 'object',
      properties: {
        entry: { type: 'string', description: 'The name or id of the entry, from vault_list.' },
        host: { type: 'string', description: 'The one host to use it at.' },
        command: { type: 'string', description: 'The one exact command to use it in.' },
        reason: { type: 'string', maxLength: VAULT_ACCESS_LIMITS.reason, description: 'What you need it for, for the user to read.' },
      },
      required: ['entry', 'reason'],
    },
  },
] as const;

export function formatVaultList(list: VaultListing): string {
  if (list.locked) return 'The Vault is locked.';
  if (!list.entries.length) return 'The Vault has no entries.';
  return JSON.stringify({
    entries: list.entries.map(({ id, name, note, kind, hosts, commands }) => ({ id, name, ...(note ? { note } : {}), kind, ...(hosts.length ? { hosts } : {}), ...(commands.length ? { commands } : {}) })),
  });
}

const HOW_LONG = { once: 'once', session: 'for the rest of this session', always: 'until the user takes it back' } as const;

/**
 * How an entry is used, which is never by the agent having the value. A way that is not built yet says so: the change
 * that adds it replaces its line.
 */
const NOT_YET = 'This version of oIDE cannot do that yet: say what is blocked, and do not look for the value elsewhere.';
const HOW_TO_USE = {
  ssh: 'oIDE signs for git and ssh, and the key stays in the Vault: git and ssh to that host now just work, with no key file or option.',
  web: `oIDE sends the web request with the credential added; the value stays in the Vault. ${NOT_YET}`,
  command: 'oIDE runs the command with the secret and removes it from the output: call vault_run.',
} as const;

/** `ssh` stops at a host it does not know, and there is nobody at its prompt. */
const newHostText = (fingerprints: string[]): string =>
  ` ssh may not know this host yet. If it says that the host key verification failed, add -o StrictHostKeyChecking=accept-new to ssh, or to GIT_SSH_COMMAND for git: oIDE signs only for a server with this key (${fingerprints.join(', ')}).`;

export function formatVaultAnswer(a: VaultAskOutcome): { text: string; isError: boolean } {
  switch (a.outcome) {
    case 'allowed': {
      const way = 'command' in a.use ? 'command' : a.kind === 'ssh-key' ? 'ssh' : 'web';
      const where = 'command' in a.use ? `for ${a.use.command}` : `at ${a.use.host}`;
      const ssh = way === 'ssh' ? `${a.how === 'once' ? ' Once is one login: ask again for the next.' : ''}${a.newHost ? newHostText(a.newHost.fingerprints) : ''}` : '';
      // "Once" is for exactly what the person read, and vault_run also shows them how the secret goes in.
      const again = way === 'command' && a.how === 'once' ? ' It asks the user again, since it also shows them how the command gets the secret; next time call it at once.' : '';
      return { text: `You can use ${a.name} ${where}, ${HOW_LONG[a.how]}. ${HOW_TO_USE[way]}${ssh}${again}`, isError: false };
    }
    case 'denied':
      return { text: `${a.name} was denied. Do not ask for the same thing again. Carry on without it, or say what is blocked.`, isError: true };
    case 'gone':
      return { text: `Nobody can answer this request any more: ${a.name} was removed from the Vault. Carry on without it, or say what is blocked.`, isError: true };
    case 'dropped':
      return { text: 'The call was cancelled.', isError: true };
  }
}
