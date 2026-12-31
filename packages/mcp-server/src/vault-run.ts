import { VAULT_ACCESS_LIMITS, VAULT_ENTRY_LIMITS, VaultSecretIn, type VaultUseStopped } from '@oide/protocol';
import { z } from 'zod';
import type { VaultRunOutcome } from './types.js';
import { formatVaultAnswer } from './vault.js';

/**
 * `vault_run` (ADR 0068, wiki vault.md › Commands with a secret): oIDE runs one command with a secret from the Vault and
 * answers with its output, from which main has removed the value. server.ts lists and routes it.
 */

const Text = z.string().max(16_384).refine((s) => !s.includes('\0'), 'No NUL characters.');

export const VaultRunInput = z.strictObject({
  entry: z.string().trim().min(1).max(VAULT_ENTRY_LIMITS.name),
  program: Text.min(1),
  args: z.array(Text).max(500).default([]),
  secretIn: VaultSecretIn,
  reason: z.string().trim().min(1).max(VAULT_ACCESS_LIMITS.reason),
});
export type VaultRunInput = z.infer<typeof VaultRunInput>;

const variable = (description: string) => ({ type: 'string', description });

export const VAULT_RUN_TOOL_DEF = {
  name: 'vault_run',
  description:
    'Run one command that needs a secret from oIDE\'s Vault, such as npm publish. oIDE runs it in your working folder, gives it the secret, and answers with its exit code and output, from which the secret is removed. You never get the value. Without access given before, the call waits up to 10 minutes for the user to allow exactly this command, in every permission mode; no vault_ask is needed first. Without an answer by then, go on with other work or end your turn: oIDE tells you when there is one, and you then make the same call again. There is no shell: give the program and each argument on its own; &&, ;, |, > and $(…) reach the program as plain text. The program is found on the PATH, or give its path. The command cannot ask questions, is stopped after 10 minutes, and what it leaves running ends with it. Not for SSH keys. After a no, do not ask for the same thing again.',
  inputSchema: {
    type: 'object',
    properties: {
      entry: { type: 'string', description: 'The name or id of the entry, from vault_list.' },
      program: { type: 'string', description: 'The program, such as npm.' },
      args: { type: 'array', items: { type: 'string' }, description: 'Its arguments, each on its own, such as ["publish", "--access", "public"].' },
      secretIn: {
        type: 'object',
        description:
          'How the command gets the secret. stdin: on its standard input. env: in the environment variable named by variable. login: the user name and password of a login in two variables. file: in a temporary file; its path goes in variable, in place of {file} in args, or both. Except with login, a login gives its password alone.',
        properties: {
          way: { type: 'string', enum: ['stdin', 'env', 'login', 'file'] },
          variable: variable('With env, and if you like with file: the name of the variable, such as NODE_AUTH_TOKEN.'),
          usernameVariable: variable('With login: the variable for the user name.'),
          passwordVariable: variable('With login: the variable for the password.'),
        },
        required: ['way'],
      },
      reason: { type: 'string', maxLength: VAULT_ACCESS_LIMITS.reason, description: 'What you need it for, for the user to read.' },
    },
    required: ['entry', 'program', 'secretIn', 'reason'],
  },
} as const;

const STOPPED: Record<VaultUseStopped, string> = {
  revoked: 'oIDE stopped it: the user took the access back. Do not run it again unless they ask you to.',
  removed: 'oIDE stopped it: the user removed the entry from the Vault.',
  archived: 'oIDE stopped it: this agent was archived.',
  locked: 'oIDE stopped it: the Vault was locked.',
  cancelled: 'oIDE stopped it: the call was cancelled.',
  'timed-out': 'oIDE stopped it: it ran longer than 10 minutes.',
  quit: 'oIDE stopped it: oIDE is closing.',
};

/** `how`: instead of how it ended. `note`: a line after that. */
export function formatVaultRun(r: VaultRunOutcome, over: { how?: string; note?: string } = {}): { text: string; isError: boolean } {
  if (r.outcome !== 'ran') return formatVaultAnswer(r);
  const how = over.how ? over.how : r.stopped ? STOPPED[r.stopped] : r.code === undefined ? 'It was ended by a signal.' : `It ended with exit code ${r.code}.`;
  const part = (name: string, { text, cut }: { text: string; cut: boolean }) => (text.trim() ? [`${name}${cut ? ' (only the end of it)' : ''}:\n${text.trimEnd()}`] : []);
  const output = [...part('Output', r.stdout), ...part('Errors', r.stderr)];
  return { text: [[r.command, how, ...(over.note ? [over.note] : [])].join('\n'), ...(output.length ? output : ['It printed nothing.'])].join('\n\n'), isError: r.code !== 0 || r.stopped !== undefined };
}
