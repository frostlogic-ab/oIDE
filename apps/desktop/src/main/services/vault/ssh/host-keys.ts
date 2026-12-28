import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { VaultHostKey } from '@oide/protocol';
import { opensshProgram, output } from './openssh.js';
import { readHostKey, type SshPublicKey } from './public-key.js';

/** The host keys of SSH servers: from the person's `known_hosts`, or else from the server itself (wiki vault-ssh.md › Host keys). */

export function knownHostsFiles(): string[] {
  const system = process.platform === 'win32' ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'ssh') : '/etc/ssh';
  return [
    ...['known_hosts', 'known_hosts2'].map((f) => join(homedir(), '.ssh', f)),
    ...['ssh_known_hosts', 'ssh_known_hosts2'].map((f) => join(system, f)),
  ];
}

/** An entry's host is `name` or `name:port`, without the port when it is 22. */
function split(host: string): { name: string; port: string } {
  const [name = '', port = '22'] = host.split(':');
  return { name, port };
}

/** `field` is the first field of a `known_hosts` line: a hashed name, or patterns with commas between them. */
function matches(field: string, name: string): boolean {
  const [, salt, hash] = /^\|1\|([^|]+)\|([^|]+)$/.exec(field) ?? [];
  if (salt && hash) return createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest('base64') === hash;
  let found = false;
  for (const pattern of field.toLowerCase().split(',')) {
    const not = pattern.startsWith('!');
    if (!fits(not ? pattern.slice(1) : pattern, name)) continue;
    if (not) return false;
    found = true;
  }
  return found;
}

/** `*` and `?` as in a file name. Not a RegExp: many `*` in one would take for ever on a name that does not fit. */
function fits(pattern: string, name: string): boolean {
  let [p, n, star, from] = [0, 0, -1, 0];
  while (n < name.length) {
    if (pattern[p] === '*') [star, from] = [p++, n];
    else if (pattern[p] === '?' || pattern[p] === name[n]) [p, n] = [p + 1, n + 1];
    else if (star < 0) return false;
    else [p, n] = [star + 1, ++from];
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Undefined for a kind of key that `readHostKey` does not know. */
function readKey(type: string | undefined, base64: string | undefined): SshPublicKey | undefined {
  try {
    const key = readHostKey(Buffer.from(base64 ?? '', 'base64'));
    return key.type === type ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a `known_hosts` text says of a host. Lines for a certificate authority are passed over: the agent does not check
 * who signed a host's certificate.
 */
export function readKnownHosts(text: string, host: string): { keys: SshPublicKey[]; revoked: SshPublicKey[] } {
  const { name, port } = split(host);
  const wanted = port === '22' ? name : `[${name}]:${port}`;
  const found = { keys: [] as SshPublicKey[], revoked: [] as SshPublicKey[] };
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/);
    const marker = fields[0]?.startsWith('@') ? fields.shift() : undefined;
    const [names, type, base64] = fields;
    if (!names || names.startsWith('#') || (marker && marker !== '@revoked') || !matches(names, wanted)) continue;
    const key = readKey(type, base64);
    if (key) found[marker ? 'revoked' : 'keys'].push(key);
  }
  return found;
}

/** Asks the server for its keys. Nothing proves that they are its own: the person compares the fingerprint. */
async function scan(host: string): Promise<SshPublicKey[]> {
  const { name, port } = split(host);
  const { stdout } = await output(opensshProgram('ssh-keyscan'), ['-T', '5', '-p', port, '-t', 'ed25519,ecdsa,rsa', name]);
  return stdout.split('\n').flatMap((line) => {
    const [, type, base64] = line.trim().split(/\s+/);
    return readKey(type, base64) ?? [];
  });
}

export interface HostKeySources {
  files?: string[];
  scan?: (host: string) => Promise<SshPublicKey[]>;
}

/** The keys of a host, as an entry names it. Empty when it is not known and cannot be reached. */
export async function findHostKeys(host: string, sources: HostKeySources = {}): Promise<VaultHostKey[]> {
  const texts = await Promise.all((sources.files ?? knownHostsFiles()).map((f) => readFile(f, 'utf8').catch(() => '')));
  const all = texts.map((t) => readKnownHosts(t, host));
  const revoked = new Set(all.flatMap((a) => a.revoked).map((k) => k.fingerprint));
  const mine = all.flatMap((a) => a.keys);
  const keys = mine.length ? mine : await (sources.scan ?? scan)(host);
  const good = new Map(keys.filter((k) => !revoked.has(k.fingerprint)).map((k) => [k.fingerprint, k]));
  return [...good.values()].map((k) => ({ host, type: k.type, key: k.blob.toString('base64'), fingerprint: k.fingerprint, known: mine.length > 0 }));
}
