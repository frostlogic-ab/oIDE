import { serverCommandText } from '@oide/protocol';
import { visibleText } from './visibleText';

/**
 * All of what a planning agent's `vault_ssh` runs, where the person allows it: `user@host:port`, then the whole command from
 * the next line on, with its own line breaks. A request's `summary` is one line and cut, which can hide a second command.
 * Undefined for another tool, and for a call without these fields, which oIDE refuses.
 */
export function serverCommand(toolName: string, input: unknown): string | undefined {
  const text = serverCommandText(toolName, input);
  return text === undefined ? undefined : visibleText(text);
}
