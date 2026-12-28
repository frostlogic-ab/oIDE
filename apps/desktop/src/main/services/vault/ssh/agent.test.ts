import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CONNECTIONS, MAX_MESSAGE, startSshAgent, type SshAgent, type SshAgentOptions } from './agent.js';
import { generateSshKey, readSshPrivateKey, signSsh, type SshKey } from './keys.js';
import { bindsSessions, noPenalties, openssh, run } from './openssh.fixtures.js';
import { readHostKey, verifySshSignature } from './public-key.js';
import { string, uint32 } from './wire.js';

const windows = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'oide-agent-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeKey(kind: 'P-256' | 'P-384' | 'P-521' | 'rsa'): SshKey {
  const { privateKey } = kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: kind });
  return readSshPrivateKey(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
}

/** Each test's agent, what it was asked and what it logged. */
const key = generateSshKey().key;
const rsa = makeKey('rsa');
let agent: SshAgent;
let logged: string[] = [];
let asked: Array<{ key: string; hostKey: string }> = [];
let allow: SshAgentOptions['maySign'] = () => true;
let keys: SshKey[] = [];

beforeEach(async () => {
  logged = [];
  asked = [];
  allow = () => true;
  keys = [key, rsa];
  agent = await startSshAgent({
    keys: () => keys,
    maySign: (k, hostKey) => {
      asked.push({ key: k.fingerprint, hostKey: hostKey.fingerprint });
      return allow(k, hostKey);
    },
    log: (message) => logged.push(message),
  });
});
afterEach(async () => {
  await agent.close();
  // Fixed words only, whatever a test sent.
  for (const line of logged) expect(line).toMatch(/^ssh agent: [a-z0-9 ,-]+$/);
});

/** A client that speaks the raw protocol. */
class Client {
  private received = Buffer.alloc(0);
  private wake = () => {};
  closed = false;
  private constructor(readonly socket: Socket) {
    socket.on('data', (d: Buffer) => {
      this.received = Buffer.concat([this.received, d]);
      this.wake();
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.closed = true;
      this.wake();
    });
  }

  static open(): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = connect(agent.path);
      const client = new Client(socket);
      socket.once('connect', () => resolve(client));
      socket.once('error', reject);
    });
  }

  /** The next answer, or 'closed'. */
  async next(): Promise<Buffer | 'closed'> {
    for (;;) {
      const length = this.received.length >= 4 ? this.received.readUInt32BE() : Infinity;
      if (this.received.length >= 4 + length) {
        const answer = this.received.subarray(4, 4 + length);
        this.received = this.received.subarray(4 + length);
        return answer;
      }
      if (this.closed) return 'closed';
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }

  send(...message: Array<Buffer | number>): Promise<Buffer | 'closed'> {
    this.socket.write(string(Buffer.concat(message.map((m) => (typeof m === 'number' ? Buffer.from([m]) : m)))));
    return this.next();
  }
}

const FAILURE = Buffer.from([5]);
const SUCCESS = Buffer.from([6]);
const BIND_FAILURE = Buffer.from([28]);
const LIST = 11;

const sessionId = Buffer.alloc(32, 7);
const host = generateSshKey().key;

interface Bind {
  hostKey?: SshKey;
  sent?: Buffer;
  sid?: Buffer;
  signature?: Buffer;
  forwarding?: number;
}
async function bind(client: Client, o: Bind = {}) {
  const hostKey = o.hostKey ?? host;
  const sid = o.sid ?? sessionId;
  const signature = o.signature ?? (await signSsh(hostKey, sid, hostKey.type === 'ssh-rsa' ? 4 : 0))!;
  return client.send(27, string('session-bind@openssh.com'), string(o.sent ?? hostKey.blob), string(sid), string(signature), o.forwarding ?? 0);
}

interface Login {
  key?: SshKey;
  sid?: Buffer;
  type?: number;
  service?: string;
  method?: string;
  signed?: number;
  algorithm?: string;
  hostKey?: Buffer;
  tail?: Buffer;
}
function login(o: Login = {}): Buffer {
  const k = o.key ?? key;
  const head = [string(o.sid ?? sessionId), Buffer.from([o.type ?? 50]), string('git'), string(o.service ?? 'ssh-connection')];
  const method = [string(o.method ?? 'publickey-hostbound-v00@openssh.com'), Buffer.from([o.signed ?? 1]), string(o.algorithm ?? k.type), string(k.blob)];
  return Buffer.concat([...head, ...method, ...(o.method === 'publickey' ? [] : [string(o.hostKey ?? host.blob)]), o.tail ?? Buffer.alloc(0)]);
}
const sign = (client: Client, data: Buffer, k = key, flags = 0) => client.send(13, string(k.blob), string(data), uint32(flags));

function expectSigned(answer: Buffer | 'closed', k: SshKey, data: Buffer) {
  if (answer === 'closed') throw new Error('closed');
  expect(answer[0]).toBe(14);
  expect(answer.readUInt32BE(1)).toBe(answer.length - 5);
  expect(verifySshSignature(readHostKey(k.blob), answer.subarray(5), data)).toBe(true);
}

describe('SSH agent: what it answers', () => {
  it('lists the keys the caller gives, with a fixed comment', async () => {
    const client = await Client.open();
    const entry = (k: SshKey) => Buffer.concat([string(k.blob), string('oide-vault')]);
    expect(await client.send(LIST)).toEqual(Buffer.concat([Buffer.from([12]), uint32(2), entry(key), entry(rsa)]));
    keys = [];
    expect(await client.send(LIST)).toEqual(Buffer.concat([Buffer.from([12]), uint32(0)]));
  });

  it('answers every other request with a failure and goes on', async () => {
    const client = await Client.open();
    for (let type = 0; type < 256; type++) {
      if ([11, 13, 27].includes(type)) continue;
      expect(await client.send(type, Buffer.from('anything'))).toEqual(FAILURE);
    }
    expect(await client.send(27, string('query'))).toEqual(FAILURE);
    expect((await client.send(LIST))[0]).toBe(12);
  });

  it('answers requests sent together in order', async () => {
    const client = await Client.open();
    client.socket.write(Buffer.concat([string(Buffer.from([11])), string(Buffer.from([19])), string(Buffer.from([11]))]));
    expect([(await client.next())[0], (await client.next())[0], (await client.next())[0]]).toEqual([12, 5, 12]);
  });

  it.skipIf(windows)('has a socket that only this user can open, and removes it', async () => {
    expect(statSync(agent.path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(agent.path)).mode & 0o777).toBe(0o700);
    await agent.close();
    expect(existsSync(dirname(agent.path))).toBe(false);
  });
});

describe('SSH agent: what it signs', () => {
  it.each(['publickey', 'publickey-hostbound-v00@openssh.com'])('signs the login of the bound session (%s) and says for which server', async (method) => {
    const client = await Client.open();
    expect(await bind(client)).toEqual(SUCCESS);
    const data = login({ method });
    expectSigned(await sign(client, data), key, data);
    expect(asked).toEqual([{ key: key.fingerprint, hostKey: host.fingerprint }]);
  });

  it('takes each kind of host key', async () => {
    for (const hostKey of [makeKey('P-256'), makeKey('P-384'), makeKey('P-521'), rsa]) {
      const client = await Client.open();
      expect(await bind(client, { hostKey })).toEqual(SUCCESS);
      const data = login({ hostKey: hostKey.blob });
      expectSigned(await sign(client, data), key, data);
      expect(asked.at(-1)!.hostKey).toBe(hostKey.fingerprint);
    }
  });

  it('signs with SHA-2 for an RSA key and never with SHA-1', async () => {
    const client = await Client.open();
    await bind(client);
    const data = login({ key: rsa, algorithm: 'rsa-sha2-512' });
    expectSigned(await sign(client, data, rsa, 4), rsa, data);
    expect(await sign(client, login({ key: rsa }), rsa, 0)).toEqual(FAILURE);
  });

  it('refuses without a binding', async () => {
    const client = await Client.open();
    expect(await sign(client, login())).toEqual(FAILURE);
    expect(asked).toEqual([]);
    expect(logged).toEqual(['ssh agent: refused, the connection is not bound to a session']);
  });

  it('refuses after a binding with a wrong signature, for good', async () => {
    const other = generateSshKey().key;
    const cases: Bind[] = [
      { signature: (await signSsh(other, sessionId, 0))! }, // another key's
      { signature: (await signSsh(host, Buffer.alloc(32, 8), 0))! }, // of another session
      { signature: Buffer.concat([(await signSsh(host, sessionId, 0))!, Buffer.from([0])]) },
      { signature: Buffer.alloc(0) },
      { hostKey: rsa, signature: Buffer.concat([string('ssh-rsa'), string(Buffer.alloc(256, 1))]) },
      { sent: string('ssh-dss') },
      { sid: Buffer.alloc(0) },
      { sid: Buffer.alloc(129) },
    ];
    for (const wrong of cases) {
      const client = await Client.open();
      expect(await bind(client, wrong)).toEqual(BIND_FAILURE);
      expect(await sign(client, login())).toEqual(FAILURE);
      expect(await bind(client)).toEqual(BIND_FAILURE);
      expect(await sign(client, login())).toEqual(FAILURE);
    }
    expect(asked).toEqual([]);
  });

  it('refuses on a forwarded connection, also once the far end binds it, and lists nothing there', async () => {
    const client = await Client.open();
    expect(await bind(client, { forwarding: 1 })).toEqual(BIND_FAILURE);
    expect(await sign(client, login())).toEqual(FAILURE);
    const far = Buffer.alloc(32, 9);
    expect(await bind(client, { sid: far })).toEqual(BIND_FAILURE);
    expect(await sign(client, login({ sid: far }))).toEqual(FAILURE);
    expect(await client.send(LIST)).toEqual(Buffer.concat([Buffer.from([12]), uint32(0)]));
    expect(asked).toEqual([]);
  });

  it('refuses once a connection is bound a second time', async () => {
    const client = await Client.open();
    expect(await bind(client)).toEqual(SUCCESS);
    expect(await bind(client, { sid: Buffer.alloc(32, 9) })).toEqual(BIND_FAILURE);
    expect(await sign(client, login())).toEqual(FAILURE);
  });

  it('refuses when maySign says no, throws, or answers with something else', async () => {
    const answers: Array<SshAgentOptions['maySign']> = [
      () => false,
      async () => false,
      () => Promise.reject(new Error('a secret name')),
      () => {
        throw new Error('a secret name');
      },
      () => 'yes' as unknown as boolean,
    ];
    const client = await Client.open();
    await bind(client);
    for (allow of answers) expect(await sign(client, login())).toEqual(FAILURE);
    expect(asked).toHaveLength(answers.length);
  });

  it('refuses any data that is not exactly the login for this session and key', async () => {
    const client = await Client.open();
    await bind(client);
    const good = login();
    const wrong: Buffer[] = [
      Buffer.alloc(0),
      Buffer.from('tree 1234\nauthor someone\n'),
      Buffer.concat([Buffer.from('SSHSIG'), string('git'), string(''), string('sha512'), string(Buffer.alloc(64))]),
      login({ sid: Buffer.alloc(32, 8) }),
      login({ type: 51 }),
      login({ service: 'ssh-userauth' }),
      login({ method: 'hostbased' }),
      login({ signed: 0 }),
      login({ algorithm: 'ssh-rsa' }),
      login({ key: rsa }),
      login({ hostKey: rsa.blob }),
      login({ tail: Buffer.from([0]) }),
      ...Array.from({ length: good.length }, (_, i) => good.subarray(0, i)),
    ];
    for (const data of wrong) expect(await sign(client, data)).toEqual(FAILURE);
    const stranger = generateSshKey().key;
    expect(await sign(client, login({ key: stranger }), stranger)).toEqual(FAILURE);
    expect(asked).toEqual([]);
    expectSigned(await sign(client, good), key, good);
  });

  it('closes every connection at once, and a login that waited for an answer gets no signature', async () => {
    let answer!: (yes: boolean) => void;
    const waiting = new Promise<void>((started) => {
      allow = () => {
        started();
        return new Promise((resolve) => (answer = resolve));
      };
    });
    const [client, idle] = [await Client.open(), await Client.open()];
    await idle.send(LIST);
    await bind(client);
    const signed = sign(client, login());
    await waiting;
    agent.closeConnections();
    answer(true);
    expect(await signed).toBe('closed');
    expect(await idle.next()).toBe('closed');
    expect((await (await Client.open()).send(LIST))[0]).toBe(12);
  });
});

describe('SSH agent: bad clients', () => {
  /** Runs `attack` beside a bound connection, which must still get its signature afterwards. */
  async function besides(attack: () => Promise<void>) {
    const second = await Client.open();
    await bind(second);
    await attack();
    const data = login();
    expectSigned(await sign(second, data), key, data);
    expect((await (await Client.open()).send(LIST))[0]).toBe(12);
  }

  it('closes a connection that is cut off in the middle of a message', () =>
    besides(async () => {
      const whole = string(Buffer.concat([Buffer.from([13]), string(key.blob), string(login()), uint32(0)]));
      for (let n = 1; n < whole.length; n += 5) {
        const client = await Client.open();
        client.socket.end(whole.subarray(0, n));
        expect(await client.next()).toBe('closed');
      }
    }));

  it('closes a connection whose message has fields that are cut off, too long or left over', () =>
    besides(async () => {
      const wrong = [
        Buffer.from([11, 0]),
        Buffer.from([13]),
        Buffer.concat([Buffer.from([13]), string(key.blob), string('data')]),
        Buffer.concat([Buffer.from([13]), string(key.blob), string('data'), uint32(0), Buffer.from([0])]),
        Buffer.concat([Buffer.from([13]), uint32(0xffffffff), key.blob]),
        Buffer.from([27]),
        Buffer.concat([Buffer.from([27]), string('session-bind@openssh.com'), string(host.blob)]),
      ];
      for (const message of wrong) expect(await (await Client.open()).send(message)).toBe('closed');
      expect(logged).toEqual(wrong.map(() => 'ssh agent: closed a connection after a malformed message'));
    }));

  it('closes a connection that announces an empty or oversized message, without waiting for it', () =>
    besides(async () => {
      for (const length of [0, MAX_MESSAGE + 1, 0x7fffffff, 0xffffffff]) {
        const client = await Client.open();
        client.socket.write(uint32(length));
        expect(await client.next()).toBe('closed');
      }
      // The largest one allowed is read.
      expect(await (await Client.open()).send(19, Buffer.alloc(MAX_MESSAGE - 1))).toEqual(FAILURE);
    }));

  it('survives random messages', () =>
    besides(async () => {
      let seed = 1; // the same bytes in every run
      const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
      const bytes = (n: number) => Buffer.from(Array.from({ length: n }, () => random(256)));
      for (let i = 0; i < 300; i++) {
        const client = await Client.open();
        const type = Buffer.from([[11, 13, 27, random(256)][i % 4]!]);
        const name = i % 4 === 2 ? string('session-bind@openssh.com') : Buffer.alloc(0);
        client.socket.end(i % 5 ? string(Buffer.concat([type, name, bytes(random(300))])) : bytes(random(300)));
        for (let answer = await client.next(); answer !== 'closed'; answer = await client.next()) expect([5, 12, 28]).toContain(answer[0]);
      }
      expect(asked).toEqual([]);
    }));

  it('limits how many connections are open', async () => {
    const open: Client[] = [];
    for (let i = 0; i < MAX_CONNECTIONS; i++) {
      open.push(await Client.open());
      expect((await open[i]!.send(LIST))[0]).toBe(12);
    }
    const extra = await Client.open().catch(() => undefined);
    if (extra) expect(await extra.next()).toBe('closed');
    const gone = new Promise((resolve) => open[0]!.socket.once('close', resolve));
    open[0]!.socket.end();
    await gone;
    expect((await open[1]!.send(LIST))[0]).toBe(12);
    await expect.poll(async () => (await (await Client.open()).send(LIST))[0]).toBe(12);
  });
});

describe('SSH agent with the real OpenSSH programs', () => {
  beforeEach((ctx) => ctx.skip(!openssh.add || !openssh.keygen, 'OpenSSH (ssh-add, ssh-keygen) is not installed'));
  const env = () => ({ SSH_AUTH_SOCK: agent.path });

  it('ssh-add -l lists each kind of key', async () => {
    keys = [key, makeKey('P-256'), makeKey('P-384'), makeKey('P-521'), rsa];
    const listed = await run(openssh.add!, ['-l'], { env: env() });
    const kinds = ['ED25519', 'ECDSA', 'ECDSA', 'ECDSA', 'RSA'];
    expect(listed.stdout.trim().split(/\r?\n/)).toEqual(keys.map((k, i) => `${k.bits} ${k.fingerprint} oide-vault (${kinds[i]})`));
    const full = await run(openssh.add!, ['-L'], { env: env() });
    expect(full.stdout.trim().split(/\r?\n/)).toEqual(keys.map((k) => k.publicLine));
  });

  it('ssh-add cannot add or remove keys', async () => {
    const file = join(dir, 'added');
    writeFileSync(file, generateSshKey().privateKeyText, { mode: 0o600 });
    expect((await run(openssh.add!, [file], { env: env() })).code).not.toBe(0);
    expect((await run(openssh.add!, ['-D'], { env: env() })).code).not.toBe(0);
    expect((await run(openssh.add!, ['-l'], { env: env() })).stdout).toContain(key.fingerprint);
  });

  it('refuses ssh-keygen -Y sign', async () => {
    const [pub, message] = [join(dir, 'sign.pub'), join(dir, 'message')];
    writeFileSync(pub, `${key.publicLine}\n`);
    writeFileSync(message, 'a commit');
    const signed = await run(openssh.keygen!, ['-Y', 'sign', '-f', pub, '-n', 'git', message], { env: env() });
    expect(signed.code).not.toBe(0);
    expect(existsSync(`${message}.sig`)).toBe(false);
    expect(logged).toContain('ssh agent: refused, the connection is not bound to a session');
    expect(asked).toEqual([]);
  });
});

const NO_SSHD = windows
  ? 'sshd needs an administrator on Windows'
  : !openssh.sshd || !openssh.ssh || !openssh.keygen
    ? 'OpenSSH (ssh, ssh-keygen, sshd) is not installed'
    : !bindsSessions
      ? 'this ssh is older than 8.9'
      : undefined;

describe('SSH agent: logging in to a local sshd', () => {
  const home = join(dir, 'sshd');
  const hostKinds = { ed25519: 'ssh-ed25519', ecdsa: 'ecdsa-sha2-nistp256', rsa: 'rsa-sha2-512' };
  const fingerprints: Record<string, string> = {};
  let sshd: ChildProcess | undefined;
  let port = 0;

  beforeAll(async () => {
    if (NO_SSHD) return;
    mkdirSync(home, { mode: 0o700 });
    const file = (name: string) => join(home, name);
    await run(openssh.keygen!, ['-q', '-t', 'ed25519', '-N', '', '-f', file('ca')]);
    const lines: string[] = [];
    for (const kind of Object.keys(hostKinds)) {
      await run(openssh.keygen!, ['-q', '-t', kind, '-N', '', '-f', file(kind)]);
      fingerprints[kind] = (await run(openssh.keygen!, ['-l', '-f', file(kind)])).stdout.split(' ')[1]!;
      lines.push(`HostKey ${file(kind)}`);
    }
    await run(openssh.keygen!, ['-q', '-s', file('ca'), '-I', 'host', '-h', '-n', '127.0.0.1', file('ed25519.pub')]);
    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => probe.once('listening', resolve));
    port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    lines.push(`HostCertificate ${file('ed25519-cert.pub')}`, `AuthorizedKeysFile ${file('authorized')}`, 'StrictModes no', 'PidFile none');
    lines.push(`Port ${port}`, 'ListenAddress 127.0.0.1', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'AllowAgentForwarding yes', ...noPenalties);
    writeFileSync(file('config'), `${lines.join('\n')}\n`);
    const known = Object.keys(hostKinds).map((kind) => `[127.0.0.1]:${port} ${readFileSync(file(`${kind}.pub`), 'utf8')}`);
    writeFileSync(file('known'), known.join(''));
    writeFileSync(file('known-ca'), `@cert-authority * ${readFileSync(file('ca.pub'), 'utf8')}`);
    const child = spawn(openssh.sshd!, ['-D', '-e', '-f', file('config')], { stdio: ['ignore', 'ignore', 'pipe'] });
    sshd = child;
    await new Promise<void>((resolve, reject) => {
      let said = '';
      child.stderr.on('data', (d) => {
        said += String(d);
        if (said.includes('Server listening')) resolve();
      });
      child.once('error', reject);
      child.once('exit', () => reject(new Error(`sshd stopped: ${said}`)));
    });
  }, 60_000);
  afterAll(() => void sshd?.kill());
  beforeEach((ctx) => ctx.skip(!!NO_SSHD, NO_SSHD));

  const sshArgs = (known = 'known', ...options: string[]) => {
    const fixed = ['BatchMode=yes', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${join(home, known)}`, 'GlobalKnownHostsFile=/dev/null', 'IdentityFile=/dev/null'];
    return ['-F', '/dev/null', '-p', String(port), ...[...fixed, ...options].flatMap((o) => ['-o', o]), `${userInfo().username}@127.0.0.1`];
  };
  const ssh = (args: string[]) => run(openssh.ssh!, args, { env: { SSH_AUTH_SOCK: agent.path } });
  const authorize = (...allowed: SshKey[]) => writeFileSync(join(home, 'authorized'), allowed.map((k) => `${k.publicLine}\n`).join(''), { mode: 0o600 });

  it.each([
    ['ed25519', () => key],
    ['ecdsa P-256', () => makeKey('P-256')],
    ['ecdsa P-384', () => makeKey('P-384')],
    ['ecdsa P-521', () => makeKey('P-521')],
    ['rsa', () => rsa],
  ])('logs in with an %s key that exists only in memory', async (_name, make) => {
    keys = [make()];
    authorize(...keys);
    const result = await ssh([...sshArgs(), 'echo logged in']);
    expect(result).toMatchObject({ code: 0, stdout: 'logged in\n' });
    expect(asked).toEqual([{ key: keys[0]!.fingerprint, hostKey: fingerprints.ed25519 }]);
  });

  it.each(Object.entries(hostKinds))('gives the host key of a server with an %s key', async (kind, algorithm) => {
    authorize(key);
    const result = await ssh([...sshArgs('known', `HostKeyAlgorithms=${algorithm}`), 'echo logged in']);
    expect(result).toMatchObject({ code: 0, stdout: 'logged in\n' });
    expect(asked).toEqual([{ key: key.fingerprint, hostKey: fingerprints[kind] }]);
  });

  it('gives the plain host key of a server with a host certificate', async () => {
    authorize(key);
    const result = await ssh([...sshArgs('known-ca', 'HostKeyAlgorithms=ssh-ed25519-cert-v01@openssh.com'), 'echo logged in']);
    expect(result).toMatchObject({ code: 0, stdout: 'logged in\n' });
    expect(asked).toEqual([{ key: key.fingerprint, hostKey: fingerprints.ed25519 }]);
  });

  it('logs in with the older login request, which does not name the host key', async () => {
    authorize(key);
    expect((await ssh([...sshArgs('known', 'PubkeyAuthentication=unbound'), 'echo logged in'])).stdout).toBe('logged in\n');
  });

  it('does not log in when maySign says no', async () => {
    authorize(key);
    allow = () => false;
    const result = await ssh([...sshArgs(), 'echo logged in']);
    expect(result.code).toBe(255);
    expect(result.stdout).toBe('');
    expect(asked[0]).toEqual({ key: key.fingerprint, hostKey: fingerprints.ed25519 });
  });

  it('signs nothing for the far machine over ssh -A', async () => {
    authorize(key);
    const quote = (args: string[]) => args.map((a) => `'${a}'`).join(' ');
    const hop = quote([openssh.ssh!, ...sshArgs(), 'echo second hop']);
    const result = await ssh(['-A', ...sshArgs(), `test -S "$SSH_AUTH_SOCK" && echo first hop; ${hop}`]);
    expect(result.stdout).toBe('first hop\n');
    expect(result.code).toBe(255);
    expect(asked).toHaveLength(1);
    expect(logged).toContain('ssh agent: refused, the connection is forwarded');
  });
});
