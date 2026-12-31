/** An agent's calls of the Vault's tools, as its transcript shows them: which entry, and what came of it. Pure. */
import { VAULT_WORDS } from '@oide/protocol';
import { visibleText } from '../../../lib/visibleText';
import type { ToolCall, ToolMeta } from './transcript';

/** The tools that wait for the person, as Claude Code and Codex name them and as Antigravity does. */
const ASKS = /^(?:mcp__oide__|mcp_oide_)vault_(?:ask|run|fetch|ssh)$/;
export const isVaultAsk = (toolName: string): boolean => ASKS.test(toolName);

/** An agent may name an entry by its id, which says nothing to a person. */
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function vaultCallLabel({ input, result }: Pick<ToolCall, 'input' | 'result'>): string {
  const entry = (input as { entry?: unknown } | undefined)?.entry;
  const asked = typeof entry === 'string' ? entry.trim() : '';
  if (asked && !ID.test(asked)) return `Vault ${visibleText(asked)}`;
  const name = result && nameIn(result.content);
  return name ? `Vault ${visibleText(name)}` : 'Vault entry';
}

const MARK = '\u0000';
const around = (text: string): [string, string] => text.split(MARK) as [string, string];
const DENIED = around(VAULT_WORDS.denied(MARK));
const NO_ANSWER = around(VAULT_WORDS.noAnswer(MARK));
const GONE = around(VAULT_WORDS.gone(MARK));

const between = (text: string, [before, after]: [string, string]): string | undefined =>
  text.length >= before.length + after.length && text.startsWith(before) && text.endsWith(after) ? text.slice(before.length, text.length - after.length) : undefined;

const nameIn = (text: string): string | undefined => between(text, DENIED) ?? between(text, NO_ANSWER) ?? between(text, GONE) ?? /^You can use (.+?) (?:for|at) /.exec(text)?.[1];

/** How a web request ends without an answer, in the words of `vault_fetch`. */
const FETCH_FAILED: ReadonlyArray<[words: string, text: string]> = [
  ['stopped the request.', 'allowed, then stopped'],
  ['Not sent: ', 'allowed, not sent'],
  ['No full answer came within ', 'allowed, no full answer'],
  ['The connection failed or broke off.', 'allowed, connection failed'],
];

/** What the call came to. Undefined while it has no result, and for one this does not know (a mistake in the call). */
export function vaultCallMeta({ result }: Pick<ToolCall, 'result'>): ToolMeta | undefined {
  const text = result?.content.trim();
  if (text === undefined) return undefined;
  if (between(text, DENIED) !== undefined) return { text: 'denied', tone: 'bad' };
  // Not a failure: the request stays open.
  if (between(text, NO_ANSWER) !== undefined) return { text: 'no answer yet', tone: 'blocked' };
  if (text === VAULT_WORDS.locked) return { text: 'the vault is locked', tone: 'blocked' };
  if (between(text, GONE) !== undefined) return { text: 'removed from the vault', tone: 'bad' };
  // `vault_fetch`: the status on the first line, then what the service said.
  const status = /^Answered (\d{3})(?:\n|$)/.exec(text)?.[1];
  if (status !== undefined) return { text: `allowed, answer ${status}`, tone: status < '400' ? 'ok' : 'bad' };
  // `vault_run` and `vault_ssh`: the command on the first line, how it ended on the second, then its output, which could say anything.
  const how = text.split('\n', 2)[1] ?? '';
  const code = /^It ended with exit code (-?\d+)\.$/.exec(how)?.[1];
  if (code !== undefined) return { text: `allowed, exit ${code}`, tone: code === '0' ? 'ok' : 'bad' };
  if (how.startsWith('oIDE stopped it: ')) return { text: 'allowed, then stopped', tone: 'bad' };
  if (how === 'ssh did not log in, so the command did not run.') return { text: 'allowed, not logged in', tone: 'bad' };
  if (how === 'It was ended by a signal.') return { text: 'allowed, ended by a signal', tone: 'bad' };
  const failed = result!.isError && FETCH_FAILED.find(([words]) => text.includes(words));
  if (failed) return { text: failed[1], tone: 'bad' };
  if (result!.isError || !text.startsWith('You can use ')) return undefined;
  const { once, session, always } = VAULT_WORDS.howLong;
  // The last of them: a command in the text before it may hold the same words.
  const at = [once, session, always].map((words) => text.lastIndexOf(`, ${words}. `));
  const last = at.indexOf(Math.max(...at));
  return at[last]! < 0 ? undefined : { text: ['allowed once', 'allowed for this session', 'always allowed'][last]!, tone: 'ok' };
}
