import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUSH_DEVICES_MAX, PUSH_MESSAGES, type PushSubscriptionInput } from '@oide/protocol';
import { MemorySecretStore, openStore, secretKeys, type Store } from '@oide/store';
import type { ResolvedAddress } from '../main/security/research-proxy.js';
import { encryptPush, PUSH_PER_HOUR, pushAddress, PushService } from './push.js';

/** A browser that subscribed: its push address and keys, and what it reads in a message only it can decrypt. */
function browser(endpoint = `https://push.example.com/send/${randomBytes(6).toString('hex')}`) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const subscription: PushSubscriptionInput = { endpoint, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } };
  const read = (body: Buffer): string => {
    const [salt, keyLength] = [body.subarray(0, 16), body.readUInt8(20)];
    const sender = body.subarray(21, 21 + keyLength);
    const sealed = body.subarray(21 + keyLength);
    const hkdf = (ikm: Uint8Array, s: Uint8Array, info: string | Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, s, info, n));
    const ikm = hkdf(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender]), 32);
    const d = createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
    d.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
    expect(plain.at(-1)).toBe(2);
    return plain.subarray(0, -1).toString('utf8');
  };
  return { subscription, read };
}

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

const PUBLIC: ResolvedAddress = { address: '142.250.74.10', family: 4 };
const NOW = 1_800_000_000_000;

let store: Store;
let secrets: MemorySecretStore;
let service: Server;
let received: Received[];
let answer: number;
let addresses: ResolvedAddress[];
let snoozedUntil: number;
let now: number;
/** What the server connected to. */
let connected: Array<{ host: string; addresses: ResolvedAddress[] }>;
const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const make = () =>
  new PushService({
    devices: store.pushDevices,
    secrets,
    kv: store.ui.kv,
    notifications: () => ({ snoozedUntil }),
    log,
    now: () => now,
    lookup: async () => addresses,
    // The stand-in speaks plain HTTP: the real connection is TLS with the certificate checked.
    connect: (host, to) => {
      connected.push({ host, addresses: to });
      return connect((service.address() as AddressInfo).port, '127.0.0.1');
    },
  });

beforeEach(async () => {
  store = openStore(':memory:');
  secrets = new MemorySecretStore();
  [received, answer, addresses, snoozedUntil, now, connected] = [[], 201, [PUBLIC], 0, NOW, []];
  vi.clearAllMocks();
  service = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(answer, answer === 302 ? { location: 'http://127.0.0.1/' } : {}).end('some words');
    });
  });
  await new Promise<void>((ok) => service.listen(0, '127.0.0.1', ok));
});
afterEach(async () => {
  store.close();
  service.closeAllConnections();
  await new Promise((ok) => service.close(ok));
});

describe('encryptPush', () => {
  it('gives the example of RFC 8291, appendix A', () => {
    const b = (s: string) => Buffer.from(s, 'base64url');
    const out = encryptPush(
      Buffer.from('When I grow up, I want to be a watermelon'),
      { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
      { privateKey: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    expect(out.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });
});

describe('devices', () => {
  it('subscribes a device, says which one asks, and never gives out its address or keys', async () => {
    const push = make();
    const phone = browser();
    const device = await push.subscribe('My phone', phone.subscription);
    expect(device).toEqual({ id: expect.any(String), name: 'My phone', createdAt: NOW });
    expect(push.status()).toEqual({ publicKey: expect.stringMatching(/^B[\w-]{86}$/), devices: [device] });
    expect(push.status(phone.subscription.endpoint).thisDevice).toBe(device.id);
    push.remove(device.id);
    expect(push.status(phone.subscription.endpoint)).toMatchObject({ devices: [] });
  });

  it('keeps one entry for a browser that is turned on twice, with the new name', async () => {
    const push = make();
    const phone = browser();
    const first = await push.subscribe('Phone', phone.subscription);
    expect(await push.subscribe('Work phone', phone.subscription)).toEqual({ ...first, name: 'Work phone' });
    expect(push.status().devices).toHaveLength(1);
  });

  it(`takes at most ${PUSH_DEVICES_MAX}`, async () => {
    const push = make();
    for (let i = 0; i < PUSH_DEVICES_MAX; i++) await push.subscribe(`Phone ${i}`, browser().subscription);
    await expect(push.subscribe('One more', browser().subscription)).rejects.toThrow('Remove one first');
  });

  it('refuses keys that are no point on the curve', async () => {
    const { subscription } = browser();
    const p256dh = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');
    await expect(make().subscribe('Phone', { ...subscription, keys: { ...subscription.keys, p256dh } })).rejects.toThrow('keys are not valid');
  });
});

describe('push addresses', () => {
  it('takes only HTTPS on the usual port of a host name', () => {
    expect(pushAddress('https://web.push.apple.com/abc')?.hostname).toBe('web.push.apple.com');
    for (const bad of [
      'http://push.example.com/a',
      'https://push.example.com:8443/a',
      'https://user:pw@push.example.com/a',
      'https://127.0.0.1/a',
      'https://0x7f000001/a',
      'https://2130706433/a',
      'https://[::1]/a',
      'https://142.250.74.10/a',
      'https://localhost/a',
      'https://oide/a',
      'file:///etc/passwd',
      'nothing',
    ])
      expect(pushAddress(bad), bad).toBeUndefined();
  });

  it('refuses plain HTTP and names with a private address, also when only one of them is', async () => {
    const push = make();
    await expect(push.subscribe('Phone', browser('http://push.example.com/a').subscription)).rejects.toThrow('not a public HTTPS address');
    for (const list of [['10.0.0.5'], ['169.254.169.254'], ['::1'], ['fd00::1'], [PUBLIC.address, '192.168.1.2']]) {
      addresses = list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
      await expect(push.subscribe('Phone', browser().subscription), list.join()).rejects.toThrow('not a public HTTPS address');
    }
    expect(push.status().devices).toEqual([]);
  });

  it('checks again at every send: a name that moved to a private address gets no connection', async () => {
    const push = make();
    const { id } = await push.subscribe('Phone', browser().subscription);
    addresses = [{ address: '127.0.0.1', family: 4 }];
    expect(await push.test(id)).toEqual({ outcome: 'refused' });
    expect(connected).toEqual([]);
    expect(received).toEqual([]);
  });

  it('connects to the very addresses it checked', async () => {
    const push = make();
    const { id } = await push.subscribe('Phone', browser().subscription);
    await push.test(id);
    expect(connected).toEqual([{ host: 'push.example.com', addresses: [PUBLIC] }]);
  });
});

describe('sending', () => {
  it('sends a message only the device can read, signed by this server, with nothing of the work in it', async () => {
    const push = make();
    const phone = browser();
    const { id } = await push.subscribe('Phone', phone.subscription);
    expect(await push.test(id)).toEqual({ outcome: 'sent' });

    const [m] = received;
    expect(m!.path).toBe(new URL(phone.subscription.endpoint).pathname);
    expect(m!.headers).toMatchObject({ host: 'push.example.com', 'content-encoding': 'aes128gcm', ttl: '3600', urgency: 'high', topic: 'test' });
    expect(JSON.parse(phone.read(m!.body))).toEqual({ kind: 'test', ...PUSH_MESSAGES.test });
    expect(() => browser().read(m!.body)).toThrow();

    const { publicKey, devices } = push.status();
    const [, jwt, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(m!.headers.authorization!)!;
    expect(k).toBe(publicKey);
    const [head, claims, signature] = jwt!.split('.');
    const point = Buffer.from(publicKey, 'base64url');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({ aud: 'https://push.example.com', exp: NOW / 1000 + 12 * 3600, sub: expect.stringMatching(/^https:/) });
    expect(devices[0]!.lastSuccessAt).toBe(NOW);
  });

  it.each([404, 410])('removes a device whose push service answers %i, and keeps the others', async (status) => {
    const push = make();
    const { id } = await push.subscribe('Old phone', browser().subscription);
    await push.subscribe('Phone', browser().subscription);
    answer = status;
    expect(await push.test(id)).toEqual({ outcome: 'gone' });
    expect(push.status().devices.map((d) => d.name)).toEqual(['Phone']);
  });

  it.each([302, 403, 429, 500])('keeps the device after %i, tries once and follows nothing', async (status) => {
    const push = make();
    const { id } = await push.subscribe('Phone', browser().subscription);
    answer = status;
    expect(await push.test(id)).toEqual({ outcome: 'failed' });
    expect(received).toHaveLength(1);
    expect(push.status().devices).toEqual([expect.not.objectContaining({ lastSuccessAt: expect.anything() })]);
  });

  it('a push service that cannot be reached: failed, and no log line names the address', async () => {
    const push = make();
    const phone = browser();
    const { id } = await push.subscribe('Phone', phone.subscription);
    addresses = [];
    expect(await push.test(id)).toEqual({ outcome: 'failed' });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('example.com');
  });

  it('sends one message to every device', async () => {
    const push = make();
    const [a, b] = [browser(), browser()];
    await push.subscribe('A', a.subscription);
    await push.subscribe('B', b.subscription);
    expect(await push.send('test')).toEqual({ outcomes: ['sent', 'sent'] });
    expect(received).toHaveLength(2);
  });

  it('sends nothing during Do not disturb, not later either, and does not count it', async () => {
    const push = make();
    const { id } = await push.subscribe('Phone', browser().subscription);
    snoozedUntil = NOW + 60_000;
    expect(await push.test(id)).toEqual({ outcome: 'paused', until: NOW + 60_000 });
    expect(await push.send('test')).toEqual({ held: 'paused', outcomes: [] });
    now = NOW + 60_001;
    expect(received).toEqual([]);
    for (let i = 0; i < PUSH_PER_HOUR; i++) expect((await push.test(id)).outcome).toBe('sent');
  });

  it(`sends at most ${PUSH_PER_HOUR} an hour, also after a restart`, async () => {
    const { id } = await make().subscribe('Phone', browser().subscription);
    for (let i = 0; i < PUSH_PER_HOUR; i++) {
      now = NOW + i * 1000;
      expect((await make().test(id)).outcome).toBe('sent');
    }
    expect(await make().test(id)).toEqual({ outcome: 'limited', until: NOW + 3_600_000 });
    expect(await make().send('test')).toEqual({ held: 'limited', outcomes: [] });
    expect(received).toHaveLength(PUSH_PER_HOUR);
    now = NOW + 3_600_000;
    expect((await make().test(id)).outcome).toBe('sent');
  });
});

describe("the server's key", () => {
  it('is made once and kept', async () => {
    const { publicKey } = make().status();
    expect(make().status().publicKey).toBe(publicKey);
    expect(secrets.keys()).toEqual([secretKeys.pushVapid]);
  });

  it('is made again when it cannot be read, and the devices of the old one go', async () => {
    const push = make();
    const { publicKey } = push.status();
    await push.subscribe('Phone', browser().subscription);
    vi.spyOn(secrets, 'get').mockImplementationOnce(() => {
      throw new Error('Unsupported state or unable to authenticate data');
    });
    const after = push.status();
    expect(after.publicKey).not.toBe(publicKey);
    expect(after.devices).toEqual([]);
  });
});
