import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import { notificationsPausedUntil, PUSH_DEVICES_MAX, pushMessage, type PushDevice, type PushKind, type PushMessage, type PushOutcome, type PushStatus, type PushSubscriptionInput, type PushTag, type PushTestResult } from '@oide/protocol';
import { secretKeys, type KvRepo, type PushDeviceRecord, type PushDevicesRepo, type SecretStore } from '@oide/store';
import { z } from 'zod';
import { IpcError, type Logger } from '../main/ipc/router.js';
import { isPublicAddress, type ResolvedAddress } from '../main/security/research-proxy.js';

/**
 * Web Push from the web server (ADR 0069, docs/wiki/pages/web-mode.md › Notifications): messages to the browsers a person
 * turned on in Settings › Notifications, each encrypted for one device (RFC 8291, `aes128gcm`) and signed with this
 * server's own key (VAPID, RFC 8292), on Node's crypto. They travel through the push service of the browser's maker, which
 * sees when, how large and to which device, not what.
 *
 * The page names the address the server then calls, so the address must be HTTPS on port 443 of a host name, every address
 * that name has must be public, and the connection goes to exactly the addresses that were checked. No redirects.
 */

const HOUR_MS = 3_600_000;
/** Most messages of one kind in an hour, tests included. Each kind has its own count, so tests never use up an alert's. */
export const PUSH_PER_HOUR = 10;
/** How long a push service keeps a message for a device that is off. */
const TTL_SECONDS = 3_600;
/** A signature is valid this long; push services refuse more than 24 hours. */
const JWT_SECONDS = 12 * 3_600;
/** Whom a push service may contact about this software: a public address of the project, nothing of the person's. */
const VAPID_SUBJECT = 'https://github.com/frostlogic-ab/oIDE';
const TIMEOUT_MS = 10_000;
/** The only record of a message; every message is far smaller. */
const RECORD_SIZE = 4_096;
const SENT_KEY = 'push:sent';
const Sent = z.record(z.string(), z.array(z.number()));

const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

/** One message for one device: RFC 8291 over the `aes128gcm` coding of RFC 8188. `fixed`: the values of the RFC's example (tests). */
export function encryptPush(plain: Uint8Array, keys: PushSubscriptionInput['keys'], fixed?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const device = Buffer.from(keys.p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const own = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const ikm = hkdf(ecdh.computeSecret(device), Buffer.from(keys.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), device, own]), 32);
  const cipher = createCipheriv('aes-128-gcm', hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const header = Buffer.alloc(5);
  header.writeUInt32BE(RECORD_SIZE, 0);
  header.writeUInt8(own.length, 4);
  // 2 marks the last record.
  return Buffer.concat([salt, header, own, cipher.update(plain), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

const VapidJwk = z.object({ kty: z.literal('EC'), crv: z.literal('P-256'), x: z.string(), y: z.string(), d: z.string() });
type VapidJwk = z.infer<typeof VapidJwk>;

const publicKeyOf = (k: VapidJwk) => Buffer.concat([Buffer.from([4]), Buffer.from(k.x, 'base64url'), Buffer.from(k.y, 'base64url')]).toString('base64url');

/** The `Authorization` header that says which server a message is from. */
function vapidHeader(key: VapidJwk, audience: string, now: number): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const text = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: Math.floor(now / 1000) + JWT_SECONDS, sub: VAPID_SUBJECT })}`;
  const signature = sign('sha256', Buffer.from(text), { key: createPrivateKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${text}.${signature.toString('base64url')}, k=${publicKeyOf(key)}`;
}

/** A push address the server may call, before its name is looked up: HTTPS, the usual port, a host name with a dot, no user. */
export function pushAddress(endpoint: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return undefined;
  // `[::1]`, `10.0.0.1` (also written `0xa000001`: URL has normalised it). A push service always has a name.
  if (url.hostname.startsWith('[') || isIP(url.hostname) || !url.hostname.includes('.')) return undefined;
  return url;
}

export interface PushServiceOptions {
  devices: PushDevicesRepo;
  secrets: SecretStore;
  /** Where the times of the last hour's messages are kept, so a server that restarts again and again cannot flood either. */
  kv: KvRepo;
  /** Settings › Do not disturb (`agents.notifications`). */
  notifications: () => { snoozedUntil?: number | undefined };
  log: Logger;
  now?: () => number;
  /** Every address of a host name. Default: the system resolver. */
  lookup?: (host: string) => Promise<ResolvedAddress[]>;
  /** Opens the connection to one of the checked `addresses`. Default: TLS on port 443, with the certificate checked for `host`. */
  connect?: (host: string, addresses: ResolvedAddress[]) => Duplex;
}

const systemLookup = (host: string): Promise<ResolvedAddress[]> => dnsLookup(host, { all: true, verbatim: true });

function tlsTo(host: string, addresses: ResolvedAddress[]): Duplex {
  return tlsConnect({
    host,
    port: 443,
    servername: host,
    ALPNProtocols: ['http/1.1'],
    // The checked addresses instead of a second lookup, which could answer something else.
    lookup: (_host, opts, done) => (opts.all ? done(null, addresses) : done(null, addresses[0]!.address, addresses[0]!.family)),
  });
}

/** Safari on every Apple device: it ends the subscription of a site whose messages show nothing, so none may only take an alert away. */
const showsEveryMessage = (d: PushDeviceRecord): boolean => pushAddress(d.endpoint)?.hostname.endsWith('.push.apple.com') ?? false;

/** Every kind but the test is about the Vault, which each device can turn off. */
const wants = (d: PushDeviceRecord, kind: PushKind): boolean => kind === 'test' || d.vaultAlerts;

const forList = ({ id, name, createdAt, vaultAlerts, lastSuccessAt }: PushDeviceRecord): PushDevice => ({ id, name, createdAt, vaultAlerts, ...(lastSuccessAt !== undefined ? { lastSuccessAt } : {}) });

export class PushService {
  constructor(private readonly o: PushServiceOptions) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  status(endpoint?: string): PushStatus {
    const publicKey = publicKeyOf(this.key());
    const me = endpoint ? this.o.devices.byEndpoint(endpoint) : undefined;
    return { publicKey, devices: this.o.devices.list().map(forList), ...(me ? { thisDevice: me.id } : {}) };
  }

  async subscribe(name: string, s: PushSubscriptionInput): Promise<PushDevice> {
    // A new key removes every device, so it is there before this one is added.
    this.key();
    const url = pushAddress(s.endpoint);
    // A name that cannot be looked up now is no reason to refuse: every send checks it again.
    const found = url && (await this.resolve(url.hostname).catch(() => []));
    if (!found?.every((a) => isPublicAddress(a.address))) throw new IpcError("This browser's push address is not a public HTTPS address, so oIDE will not send to it.", 'bad_request');
    try {
      encryptPush(Buffer.alloc(0), s.keys);
    } catch {
      throw new IpcError("This browser's push keys are not valid.", 'bad_request');
    }
    if (!this.o.devices.byEndpoint(s.endpoint) && this.o.devices.list().length >= PUSH_DEVICES_MAX) throw new IpcError(`${PUSH_DEVICES_MAX} devices already get notifications. Remove one first.`, 'limit');
    return forList(this.o.devices.put(name, s, this.now()));
  }

  remove(id: string): void {
    this.o.devices.remove(id);
  }

  setVaultAlerts(id: string, on: boolean): void {
    if (!this.o.devices.setVaultAlerts(id, on)) throw new IpcError('That device is not in the list any more.', 'not_found');
  }

  /** The test of Settings › Notifications, to one device. */
  async test(id: string): Promise<PushTestResult> {
    const device = this.o.devices.get(id);
    if (!device) throw new IpcError('That device is not in the list any more.', 'not_found');
    const held = this.hold('test');
    return held ?? { outcome: await this.deliver(device, 'test', pushMessage('test')) };
  }

  /**
   * One message to every device that wants its kind. `agents`: how many it is about, the only thing a caller can fill in.
   * `held`: not sent, because of Do not disturb or the hourly limit; it is not sent later either.
   */
  async send(kind: PushKind, agents?: number): Promise<{ held?: 'paused' | 'limited'; outcomes: PushOutcome[] }> {
    const devices = this.o.devices.list().filter((d) => wants(d, kind));
    if (!devices.length) return { outcomes: [] };
    const held = this.hold(kind);
    if (held) return { held: held.outcome, outcomes: [] };
    const message = pushMessage(kind, agents);
    return { outcomes: await Promise.all(devices.map((d) => this.deliver(d, message.tag, message))) };
  }

  /**
   * Takes the notification with this tag off the devices, and out of the push service when it is still there. Not on Apple's
   * (`showsEveryMessage`), and not during Do not disturb, as another browser may show something for it. Call it once for an
   * alert that was sent: it is not counted.
   */
  async clear(tag: PushTag): Promise<void> {
    if (notificationsPausedUntil(this.o.notifications(), this.now()) !== undefined) return;
    const devices = this.o.devices.list().filter((d) => d.vaultAlerts && !showsEveryMessage(d));
    await Promise.all(devices.map((d) => this.deliver(d, tag, { clear: tag })));
  }

  /** Why a message of this kind must not go out now; else it is counted. */
  private hold(kind: PushKind): { outcome: 'paused' | 'limited'; until: number } | undefined {
    const now = this.now();
    const paused = notificationsPausedUntil(this.o.notifications(), now);
    if (paused !== undefined) return { outcome: 'paused', until: paused };
    const all = this.o.kv.get(SENT_KEY, Sent) ?? {};
    // A time in the future (the clock was set back) does not count, or it could block for longer than an hour.
    const sent = (all[kind] ?? []).filter((t) => t > now - HOUR_MS && t <= now);
    if (sent.length >= PUSH_PER_HOUR) return { outcome: 'limited', until: sent[0]! + HOUR_MS };
    this.o.kv.set(SENT_KEY, { ...all, [kind]: [...sent, now] });
    return undefined;
  }

  private async deliver(device: PushDeviceRecord, tag: PushTag, message: PushMessage | { clear: PushTag }): Promise<PushOutcome> {
    let status: number | 'refused';
    try {
      status = await this.post(device, tag, message);
    } catch (err) {
      // Only the kind of error: its text can name the address, which is private to the device.
      this.o.log.warn('[push] the push service could not be reached', { device: device.id, code: (err as NodeJS.ErrnoException).code ?? (err as Error).name });
      return 'failed';
    }
    if (status === 'refused') {
      this.o.log.warn('[push] refused an address that is not public HTTPS', { device: device.id });
      return 'refused';
    }
    if (status === 404 || status === 410) {
      this.o.devices.remove(device.id);
      this.o.log.warn('[push] removed a device that no longer takes notifications', { device: device.id, status });
      return 'gone';
    }
    if (status < 200 || status > 299) {
      this.o.log.warn('[push] the push service refused a message', { device: device.id, status });
      return 'failed';
    }
    this.o.devices.succeeded(device.id, this.now());
    return 'sent';
  }

  private async post(device: PushDeviceRecord, tag: PushTag, message: PushMessage | { clear: PushTag }): Promise<number | 'refused'> {
    const url = pushAddress(device.endpoint);
    if (!url) return 'refused';
    const addresses = await this.resolve(url.hostname);
    if (!addresses.length) throw new Error('No address');
    if (!addresses.every((a) => isPublicAddress(a.address))) return 'refused';
    const body = encryptPush(Buffer.from(JSON.stringify(message)), device.keys);
    const headers = {
      authorization: vapidHeader(this.key(), url.origin, this.now()),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      'content-length': body.length,
      ttl: TTL_SECONDS,
      urgency: 'high',
      // A device that was off gets only the newest message with a tag.
      topic: tag,
    };
    return new Promise((resolve, reject) => {
      // `defaultPort`: with a connection of our own Node would write `:80` into the Host header.
      const req = request(url, { method: 'POST', headers, defaultPort: 443, signal: AbortSignal.timeout(TIMEOUT_MS), createConnection: () => (this.o.connect ?? tlsTo)(url.hostname, addresses) }, (res) => {
        resolve(res.statusCode ?? 0);
        // Its words are of no use here, and there is no saying how many there are.
        res.destroy();
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  /** `lookup` in time. */
  private async resolve(host: string): Promise<ResolvedAddress[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Lookup timed out')), TIMEOUT_MS)));
    try {
      return await Promise.race([(this.o.lookup ?? systemLookup)(host), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** This server's key pair, made once. Browsers subscribe to exactly this key: with a new one every device must be turned on again. */
  private key(): VapidJwk {
    let stored: string | undefined;
    try {
      stored = this.o.secrets.get(secretKeys.pushVapid);
      if (stored) return VapidJwk.parse(JSON.parse(stored));
    } catch {
      this.o.log.warn('[push] the push key could not be read (web-secrets.key was replaced?): a new one is made and every device must be turned on again');
    }
    const key = VapidJwk.parse(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }));
    this.o.secrets.set(secretKeys.pushVapid, JSON.stringify(key));
    this.o.devices.clear();
    return key;
  }
}
