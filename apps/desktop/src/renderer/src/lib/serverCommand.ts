import { visibleText } from './visibleText';

/** `vault_ssh`, as Claude Code names it and as Antigravity does. */
const VAULT_SSH = /^(?:mcp__oide__|mcp_oide_)vault_ssh$/;

/**
 * All of what a planning agent's `vault_ssh` runs, where the person allows it: `user@host:port`, then the whole command from
 * the next line on, with its own line breaks. A request's `summary` is one line and cut, which can hide a second command.
 * Undefined for another tool, and for a call without these fields, which oIDE refuses.
 */
export function serverCommand(toolName: string, input: unknown): string | undefined {
  if (!VAULT_SSH.test(toolName) || !input || typeof input !== 'object') return undefined;
  const { user, host, port, command } = input as Record<string, unknown>;
  if (typeof user !== 'string' || typeof host !== 'string' || typeof command !== 'string') return undefined;
  // The host may have the port in it.
  const at = typeof port === 'number' ? `:${port}` : /:\d+$/.test(host) ? '' : ':22';
  return visibleText(`${user}@${host}${at}\n${command}`);
}
