import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signSsh, type SshKey } from './keys.js';
import { readHostKey, verifySshSignature, type HostKey, type SshPublicKey } from './public-key.js';
import { string, uint32, WireError, WireReader } from './wire.js';

/**
 * An SSH agent for keys that exist only in oIDE's memory: `ssh` and `git` with `SSH_AUTH_SOCK=<path>` log in with them.
 * It answers two requests, list and sign, and signs one thing: the login request of the session its connection is bound to.
 *
 * Formats: RFC 9987 (the SSH agent protocol), OpenSSH's `PROTOCOL.agent` (`session-bind@openssh.com`) and `PROTOCOL`
 * (`publickey-hostbound-v00@openssh.com`), RFC 4252 section 7 (the login request). `ssh-agent.c` was read for the order
 * of the checks.
 *
 * **Needs OpenSSH 8.9 or later as the client** (`ssh -V`): older ones, and other clients that send no session binding,
 * can list keys but every signature is refused. The server's version does not matter.
 *
 * **Windows**: the path is a named pipe. Windows' own OpenSSH (`C:\Windows\System32\OpenSSH\ssh.exe`) opens one, going by its
 * source, and must be 8.9 or later too. The `ssh` inside Git for Windows is another program and is not expected to: set
 * git's `core.sshCommand` to Windows' own. No login has been tried on Windows yet.
 *
 * **Forwarding** (`ssh -A`): the local `ssh` says that a connection is forwarded, and nothing is signed on it. An `ssh`
 * older than 8.9 does not say so; then a login from the far machine looks like a local one, and `maySign` still gets the
 * host key of the server it really goes to.
 */

const FAILURE = 5;
const SUCCESS = 6;
const REQUEST_IDENTITIES = 11;
const IDENTITIES_ANSWER = 12;
const SIGN_REQUEST = 13;
const SIGN_RESPONSE = 14;
const EXTENSION = 27;
const EXTENSION_FAILURE = 28;

const USERAUTH_REQUEST = 50;

/** A login request is under 2 KB, with a 16384-bit key and a host certificate under 16 KB. */
export const MAX_MESSAGE = 64 * 1024;
/** Each `ssh` opens one connection. */
export const MAX_CONNECTIONS = 32;
/** OpenSSH's limit; real ones are 20 to 64 bytes. */
const MAX_SESSION_ID = 128;

/** Whether a login may be signed. A function is a yes that hears whether it was. */
export type SshVerdict = boolean | ((signed: boolean) => void);

export interface SshAgentOptions {
  /** The keys to list and to sign with, asked at every request. */
  keys(): readonly SshKey[];
  /**
   * Whether `key` may log in to the server with this host key. Asked after every other check; it may take its time, and
   * throwing means no. The server has proved that it holds the host key.
   */
  maySign(key: SshKey, hostKey: SshPublicKey): SshVerdict | Promise<SshVerdict>;
  /** Why something was refused, in fixed words: no key, user name or message content. */
  log?(message: string): void;
  /** Unix: the folder for the socket's own private folder (default: the temp folder). Keep it short: a socket path has at most about 100 characters. */
  dir?: string;
}

export interface SshAgent {
  /** The value for `SSH_AUTH_SOCK`. */
  path: string;
  /** Drops every open connection, also one that waits for `maySign`: it gets no signature. New ones are still accepted. */
  closeConnections(): void;
  /** Drops them, stops listening and removes the socket. */
  close(): Promise<void>;
}

export async function startSshAgent(options: SshAgentOptions): Promise<SshAgent> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {}); // the client is gone: `serve` ends too
    void serve(socket, options);
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.on('drop', () => options.log?.('ssh agent: too many connections'));

  // Only this OS user can enter the folder, so nobody else reaches the socket even before its own mode is set. On
  // Windows a pipe's default permissions let only this user, administrators and the system write to it.
  const windows = process.platform === 'win32';
  const folder = windows ? undefined : await mkdtemp(join(options.dir ?? tmpdir(), 'oide-ssh-'));
  const path = folder ? join(folder, 'agent') : `\\\\.\\pipe\\oide-ssh-${randomBytes(16).toString('hex')}`;
  const removeFolder = async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    if (folder) await chmod(path, 0o600);
  } catch (e) {
    server.close();
    await removeFolder();
    throw e;
  }
  server.on('error', () => options.log?.('ssh agent: a connection could not be accepted'));

  const closeConnections = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    path,
    closeConnections,
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      closeConnections();
      await closed;
      await removeFolder();
    },
  };
}

/** Answers one connection's requests in order, one at a time: nothing more is read while one waits. */
async function serve(socket: Socket, options: SshAgentOptions): Promise<void> {
  const connection = new Connection(options);
  try {
    let buffered: Buffer = Buffer.alloc(0);
    for await (const chunk of socket as AsyncIterable<Buffer>) {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 4) {
        const length = buffered.readUInt32BE();
        if (length < 1 || length > MAX_MESSAGE) throw new WireError();
        if (buffered.length < 4 + length) break;
        const answer = await connection.answer(buffered.subarray(4, 4 + length));
        buffered = buffered.subarray(4 + length);
        if (socket.destroyed) return; // closed while it waited: the signature goes nowhere
        await new Promise<void>((resolve, reject) => socket.write(string(answer), (e) => (e ? reject(e) : resolve())));
      }
    }
    if (buffered.length) throw new WireError();
  } catch (e) {
    if (e instanceof WireError) options.log?.('ssh agent: closed a connection after a malformed message');
  } finally {
    socket.destroy();
  }
}

type Binding = { state: 'none' } | { state: 'bound'; hostKey: HostKey; sessionId: Buffer } | { state: 'refused' };

class Connection {
  private binding: Binding = { state: 'none' };

  constructor(private readonly options: SshAgentOptions) {}

  /** The answer to one message; throws WireError for a malformed one. */
  async answer(message: Buffer): Promise<Buffer> {
    const r = new WireReader(message);
    switch (r.uint8()) {
      case REQUEST_IDENTITIES:
        r.end();
        return this.list();
      case SIGN_REQUEST: {
        const [blob, data, flags] = [r.string(), r.string(), r.uint32()];
        r.end();
        const signature = await this.sign(blob, data, flags);
        return signature ? Buffer.concat([Buffer.from([SIGN_RESPONSE]), string(signature)]) : Buffer.from([FAILURE]);
      }
      case EXTENSION:
        if (r.text() !== 'session-bind@openssh.com') return Buffer.from([FAILURE]);
        return Buffer.from([this.bind(r) ? SUCCESS : EXTENSION_FAILURE]);
      default:
        return Buffer.from([FAILURE]);
    }
  }

  private refuse(why: string): undefined {
    this.options.log?.(`ssh agent: refused, ${why}`);
    return undefined;
  }

  private list(): Buffer {
    // A connection that can never sign offers nothing, so a forwarded `ssh` goes on to its own keys.
    const keys = this.binding.state === 'refused' ? [] : this.options.keys();
    const entries = keys.flatMap((k) => [string(k.blob), string('oide-vault')]);
    return Buffer.concat([Buffer.from([IDENTITIES_ANSWER]), uint32(keys.length), ...entries]);
  }

  /**
   * `session-bind@openssh.com`: the server's host key, the session id and the server's signature of it, made when the
   * session began. One binding per connection, and any that fails is final: a program must not be able to try again
   * until one fits, or to move a connection to another server.
   */
  private bind(r: WireReader): boolean {
    const [sent, sessionId, signature, forwarding] = [r.string(), r.string(), r.string(), r.uint8()];
    r.end();
    const before = this.binding.state;
    this.binding = { state: 'refused' };
    if (before !== 'none') this.refuse('the connection was already bound');
    else if (forwarding) this.refuse('the connection is forwarded');
    else if (!sessionId.length || sessionId.length > MAX_SESSION_ID) this.refuse('the session id has a wrong length');
    else {
      const hostKey = provenHostKey(sent, sessionId, signature);
      if (hostKey) {
        this.binding = { state: 'bound', hostKey, sessionId };
        return true;
      }
      this.refuse('the host key did not sign this session');
    }
    return false;
  }

  private async sign(blob: Buffer, data: Buffer, flags: number): Promise<Buffer | undefined> {
    if (this.binding.state !== 'bound') return this.refuse('the connection is not bound to a session');
    const { hostKey, sessionId } = this.binding;
    const key = this.options.keys().find((k) => k.blob.equals(blob));
    if (!key) return this.refuse('the key is not in this agent');
    if (!isLogin(data, key, sessionId, hostKey)) return this.refuse('the data is not a login for this session');
    let signature: Buffer | undefined;
    let verdict: SshVerdict = false;
    try {
      // What the caller's callback throws is not logged: it may name anything.
      verdict = await this.options.maySign(key, hostKey);
      if (verdict !== true && typeof verdict !== 'function') return this.refuse('not allowed');
      signature = await signSsh(key, data, flags);
      return signature ?? this.refuse('the signature type is not supported');
    } catch {
      return this.refuse('signing failed');
    } finally {
      if (typeof verdict === 'function') verdict(signature !== undefined);
    }
  }
}

function provenHostKey(sent: Buffer, sessionId: Buffer, signature: Buffer): HostKey | undefined {
  try {
    const hostKey = readHostKey(sent);
    return verifySshSignature(hostKey, signature, sessionId) ? hostKey : undefined;
  } catch {
    return undefined; // a kind of host key this module does not know, or a signature that does not parse
  }
}

/** Whether `data` is exactly the SSH login request with this key, for this session (and host key, where it names one). */
function isLogin(data: Buffer, key: SshKey, sessionId: Buffer, hostKey: HostKey): boolean {
  try {
    const r = new WireReader(data);
    if (!r.string().equals(sessionId) || r.uint8() !== USERAUTH_REQUEST) return false;
    r.string(); // the user name on the server
    if (r.text() !== 'ssh-connection') return false;
    const method = r.text();
    const hostBound = method === 'publickey-hostbound-v00@openssh.com';
    if (!hostBound && method !== 'publickey') return false;
    if (r.uint8() !== 1) return false;
    const algorithm = r.text();
    const known = key.type === 'ssh-rsa' ? ['ssh-rsa', 'rsa-sha2-256', 'rsa-sha2-512'] : [key.type];
    if (!known.includes(algorithm) || !r.string().equals(key.blob)) return false;
    if (hostBound && !r.string().equals(hostKey.sent)) return false;
    r.end();
    return true;
  } catch {
    return false;
  }
}
