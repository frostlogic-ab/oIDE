import { domainToASCII } from 'node:url';
import type { VaultEntryKind, VaultEntrySummary, VaultLogTarget, VaultUse } from '@oide/protocol';

/**
 * Where an entry of the Vault may be used: hosts and commands. Each is saved in one form, and what an agent asks for is
 * read the same way before the two are compared, so `GitHub.com:443` is `github.com` and nothing else is.
 */

/** The port a host has when it names none: SSH for a key, HTTPS for the rest. */
const usualPort = (kind: VaultEntryKind): number => (kind === 'ssh-key' ? 22 : 443);

const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
const FULL_NAME = new RegExp(`^(?=.{1,253}$)(?:localhost|(?:${LABEL}\\.)+${LABEL})$`);
const IPV4 = /^\d+(?:\.\d+){3}$/;

/**
 * The host in lower case and ASCII, with its port unless that is the usual one. Undefined for anything but a full host
 * name or an IPv4 address: a wildcard, a path, a user name, a URL or a name without a dot (only `localhost` has none).
 */
export function readHost(text: string, kind: VaultEntryKind): string | undefined {
  const [, typed, digits] = /^([^\s:/\\@*?#%[\]]+)(?::(\d{1,5}))?$/.exec(text.trim()) ?? [];
  if (!typed) return undefined;
  const name = domainToASCII(typed).toLowerCase().replace(/\.$/, '');
  if (!FULL_NAME.test(name)) return undefined;
  // Other ways to write an address, such as `0x7f.1`, would be saved as something the person did not type.
  if (IPV4.test(name) && name !== typed) return undefined;
  if (digits === undefined) return name;
  const port = Number(digits);
  if (port < 1 || port > 65_535) return undefined;
  return port === usualPort(kind) ? name : `${name}:${port}`;
}

/** Whether the entry may be used at this host, given as `name` or `name:port`. Exactly that host, and that port. */
export function allowsHost(entry: Pick<VaultEntrySummary, 'kind' | 'hosts'>, host: string): boolean {
  const wanted = readHost(host, entry.kind);
  return wanted !== undefined && entry.hosts.includes(wanted);
}

/** Control characters (a line break starts another command) and characters nobody sees. */
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
/** What makes a shell run another command or send the output elsewhere. */
const SHELL = /[;&|<>()`]/;

const wordsOf = (text: string): string[] => text.trim().split(/\s+/);

/**
 * A program and its first words, with one space between them. Undefined when it holds what a shell would read as more than
 * words: quotes, wildcards, variables, another command. Undefined too when it does not begin with a program.
 */
export function readCommand(text: string): string | undefined {
  const words = wordsOf(text);
  if (HIDDEN.test(text) || SHELL.test(text) || /["'*?$]/.test(text) || !/^[^-=][^=]*$/.test(words[0]!)) return undefined;
  return words.join(' ');
}

/**
 * Whether the entry may be used in this command: its first words are all the words of one the entry has. Never for a line
 * that could run a second command, also when the sign for it is in quotes. Whoever runs it still does so without a shell.
 */
export function allowsCommand(entry: Pick<VaultEntrySummary, 'commands'>, command: string): boolean {
  if (HIDDEN.test(command) || SHELL.test(command)) return false;
  const wanted = wordsOf(command);
  return entry.commands.some((c) => wordsOf(c).every((word, i) => word === wanted[i]));
}

/**
 * What an agent asks for, in one form: a host as entries keep it, a command as it is. Undefined for a host that is none, and
 * for a command with characters the person would not see when they are asked.
 */
export function readUse(use: VaultUse, kind: VaultEntryKind): VaultUse | undefined {
  if ('host' in use) {
    const host = readHost(use.host, kind);
    return host === undefined ? undefined : { ...use, host };
  }
  const command = use.command.trim();
  return !command || HIDDEN.test(command) ? undefined : { command, ...(use.secretIn ? { secretIn: use.secretIn } : {}) };
}

export const allowsUse = (entry: Pick<VaultEntrySummary, 'kind' | 'hosts' | 'commands'>, use: VaultUse): boolean =>
  'host' in use ? allowsHost(entry, use.host) : allowsCommand(entry, use.command);

/** What the log keeps of a use: of a web request the path, without its query. */
export const logTarget = (use: VaultUse): VaultLogTarget => ('url' in use ? { host: use.host, method: use.method, path: new URL(use.url).pathname } : use);
