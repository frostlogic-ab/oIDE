import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject, type webcrypto } from 'node:crypto';
import { promisify } from 'node:util';
import { bitLength, curveOfType, ecPointJwk, RSA_MAX_BITS, sshPublicKey, type SshPublicKey } from './public-key.js';
import { mpint, padTo, string, uint32, WireError, WireReader } from './wire.js';

/**
 * SSH keys for the Vault: generate one, read a pasted one, sign with one. Formats: OpenSSH's `PROTOCOL.key`, RFC 4253
 * (RSA), 5656 (ECDSA), 8332 (RSA with SHA-2), 8709 (Ed25519).
 */

const COMMENT = 'oide-vault';
const RSA_MIN_BITS = 2048;
/** The Vault's own limit for one value. A 16384-bit RSA key is about 13 KB. */
const MAX_TEXT = 64 * 1024;

/** A key oIDE can sign with. The private half is a KeyObject, which neither JSON nor `console.log` prints. */
export interface SshKey extends SshPublicKey {
  /** `<type> <base64> oide-vault`: the line for `authorized_keys` or GitHub. */
  publicLine: string;
  privateKey: KeyObject;
}

export type SshKeyErrorCode = 'not_a_key' | 'public_key' | 'has_passphrase' | 'unsupported' | 'rsa_too_small' | 'damaged';

/** Why a pasted key is refused, for people to read. Never quotes the paste and has no `cause`: Node's errors can quote a key. */
export class SshKeyError extends Error {
  constructor(
    readonly code: SshKeyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SshKeyError';
  }
}

const unsupported = () => new SshKeyError('unsupported', 'This kind of key is not supported. Use an Ed25519, ECDSA (P-256, P-384 or P-521) or RSA key.');
const damaged = () => new SshKeyError('damaged', 'This private key is damaged or incomplete. Copy the whole file again.');
const hasPassphrase = () => new SshKeyError('has_passphrase', 'This key has its own passphrase. Remove it from a copy with "ssh-keygen -p -f <copy>", then paste that copy.');

function toSshKey(privateKey: KeyObject): SshKey {
  const publicKey = createPublicKey(privateKey);
  const pub = sshPublicKey(publicKey);
  if (!pub) throw unsupported();
  if (pub.type === 'ssh-rsa' && pub.bits < RSA_MIN_BITS) {
    throw new SshKeyError('rsa_too_small', `This RSA key has ${pub.bits} bits. RSA keys need at least ${RSA_MIN_BITS}.`);
  }
  if (pub.type === 'ssh-rsa' && pub.bits > RSA_MAX_BITS) throw unsupported();
  // The two halves can disagree in a damaged file: a signature shows whether they belong together.
  const hash = pub.type === 'ssh-ed25519' ? null : 'sha256';
  const probe = Buffer.from(COMMENT);
  if (!verify(hash, probe, publicKey, sign(hash, probe, privateKey))) throw damaged();
  return { ...pub, publicLine: `${pub.type} ${pub.blob.toString('base64')} ${COMMENT}`, privateKey };
}

/** A new Ed25519 key, and its private half as the text of an OpenSSH key file (to keep in the Vault). */
export function generateSshKey(): { key: SshKey; privateKeyText: string } {
  const { privateKey } = generateKeyPairSync('ed25519');
  const key = toSshKey(privateKey);
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.from(jwk.x!, 'base64url');
  const check = randomBytes(4);
  const secret = Buffer.concat([
    ...[check, check, string(key.type), string(pub)],
    ...[string(Buffer.concat([Buffer.from(jwk.d!, 'base64url'), pub])), string(COMMENT)],
  ]);
  const padding = Buffer.from(Array.from({ length: (8 - (secret.length % 8)) % 8 }, (_, i) => i + 1));
  const file = Buffer.concat([
    ...[MAGIC, string('none'), string('none'), string(''), uint32(1), string(key.blob)],
    string(Buffer.concat([secret, padding])),
  ]);
  return { key, privateKeyText: pem('OPENSSH PRIVATE KEY', file.toString('base64'), 70) };
}

function pem(label: string, base64: string, width: number): string {
  return `-----BEGIN ${label}-----\n${base64.match(new RegExp(`.{1,${width}}`, 'g'))?.join('\n') ?? ''}\n-----END ${label}-----\n`;
}

/** Reads a pasted private key: OpenSSH's own format, or PEM (PKCS#8, `RSA PRIVATE KEY`, `EC PRIVATE KEY`). */
export function readSshPrivateKey(text: string): SshKey {
  if (text.length > MAX_TEXT) throw new SshKeyError('not_a_key', 'This text is too long to be a private key.');
  const blocks = [...text.matchAll(/-----BEGIN ([A-Z0-9 ]{1,40})-----([^-]*(?:-(?!----)[^-]*)*)-----END \1-----/g)];
  const found = blocks.filter((b) => b[1]!.endsWith('PRIVATE KEY'));
  if (!found.length) {
    if (/PuTTY-User-Key-File/.test(text)) {
      throw new SshKeyError('unsupported', 'This is a PuTTY key. Export it from PuTTYgen with Conversions > Export OpenSSH key, then paste that.');
    }
    if (/BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/.test(text)) throw damaged();
    if (/BEGIN [A-Z0-9 ]{0,40}PUBLIC KEY/.test(text) || /^\s*(ssh-|ecdsa-|sk-)[\w@.-]+ AAAA/.test(text)) {
      throw new SshKeyError('public_key', 'This is a public key. Paste the private key: the file without ".pub".');
    }
    throw new SshKeyError('not_a_key', 'This is not a private key. Paste the whole file, from "-----BEGIN" to "-----END".');
  }
  if (found.length > 1) throw new SshKeyError('not_a_key', 'This text holds more than one private key. Paste one.');
  const [, label, body] = found[0]! as unknown as [string, string, string];
  if (label === 'ENCRYPTED PRIVATE KEY' || /Proc-Type:[^\n]*ENCRYPTED/.test(body)) throw hasPassphrase();
  // Pasting on a phone can lose or add line breaks and spaces, so the lines are made anew.
  const base64 = body.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw damaged();
  try {
    if (label === 'OPENSSH PRIVATE KEY') return toSshKey(readOpenSsh(Buffer.from(base64, 'base64')));
    if (label === 'PRIVATE KEY' || label === 'RSA PRIVATE KEY' || label === 'EC PRIVATE KEY') {
      return toSshKey(createPrivateKey({ key: pem(label, base64, 64), format: 'pem' }));
    }
  } catch (e) {
    throw e instanceof SshKeyError ? e : damaged();
  }
  throw unsupported();
}

const MAGIC = Buffer.from('openssh-key-v1\0');

/** OpenSSH's `PROTOCOL.key`: one key, not encrypted. */
function readOpenSsh(file: Buffer): KeyObject {
  const r = new WireReader(file);
  if (!r.bytes(MAGIC.length).equals(MAGIC)) throw new WireError();
  const cipher = r.text();
  const kdf = r.text();
  r.string();
  if (cipher !== 'none' || kdf !== 'none') throw hasPassphrase();
  if (r.uint32() !== 1) throw new WireError();
  const publicBlob = r.string();
  const secret = new WireReader(r.string());
  r.end();
  if (secret.uint32() !== secret.uint32()) throw new WireError();

  const type = secret.text();
  const key = createPrivateKey({ key: readPrivateJwk(type, secret), format: 'jwk' });
  secret.string(); // the comment
  if (secret.rest().some((byte, i) => byte !== ((i + 1) & 0xff))) throw new WireError();
  if (!sshPublicKey(createPublicKey(key))?.blob.equals(publicBlob)) throw new WireError();
  return key;
}

function readPrivateJwk(type: string, r: WireReader): webcrypto.JsonWebKey {
  const b64u = (b: Buffer) => b.toString('base64url');
  if (type === 'ssh-ed25519') {
    const pub = r.string();
    const pair = r.string(); // the 32-byte seed, then the public half again
    if (pub.length !== 32 || pair.length !== 64 || !pair.subarray(32).equals(pub)) throw new WireError();
    return { kty: 'OKP', crv: 'Ed25519', d: b64u(pair.subarray(0, 32)), x: b64u(pub) };
  }
  if (type === 'ssh-rsa') {
    const [n, e, d, qi, p, q] = [r.mpint(), r.mpint(), r.mpint(), r.mpint(), r.mpint(), r.mpint()] as const;
    if (bitLength(n) > RSA_MAX_BITS) throw unsupported();
    const big = (b: Buffer) => BigInt(`0x${b.toString('hex') || '0'}`);
    // JWK wants the two exponents that OpenSSH's format leaves out.
    const exponent = (prime: Buffer) => {
      const hex = (big(d) % (big(prime) - 1n)).toString(16);
      return b64u(Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex'));
    };
    return { kty: 'RSA', n: b64u(n), e: b64u(e), d: b64u(d), p: b64u(p), q: b64u(q), dp: exponent(p), dq: exponent(q), qi: b64u(qi) };
  }
  const curve = curveOfType(type);
  if (!curve) throw unsupported();
  if (r.text() !== curve.ssh) throw new WireError();
  const point = r.string();
  return { ...ecPointJwk(curve, point), d: b64u(padTo(r.mpint(), curve.size)) };
}

/** SSH_AGENT_RSA_SHA2_256 and SSH_AGENT_RSA_SHA2_512 (RFC 9987): how the client asks for SHA-2 with an RSA key. */
const RSA_SHA2_256 = 2;
const RSA_SHA2_512 = 4;

const signAsync = promisify(sign);

/**
 * The signature in SSH's format, or undefined when the flags ask for something else: no flags on an RSA key mean SHA-1,
 * and other keys take no flags. Runs off the main thread, since a large RSA key takes a while.
 */
export async function signSsh(key: SshKey, data: Buffer, flags: number): Promise<Buffer | undefined> {
  if (key.type === 'ssh-rsa') {
    if (!flags || flags & ~(RSA_SHA2_256 | RSA_SHA2_512)) return undefined;
    // With both, the same choice as OpenSSH's own agent.
    const bits = flags & RSA_SHA2_256 ? 256 : 512;
    return Buffer.concat([string(`rsa-sha2-${bits}`), string(await signAsync(`sha${bits}`, data, key.privateKey))]);
  }
  if (flags) return undefined;
  const curve = curveOfType(key.type);
  if (!curve) return Buffer.concat([string(key.type), string(await signAsync(null, data, key.privateKey))]);
  const rs = await signAsync(curve.hash, data, { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  const pair = Buffer.concat([mpint(rs.subarray(0, curve.size)), mpint(rs.subarray(curve.size))]);
  return Buffer.concat([string(key.type), string(pair)]);
}
