import { createHash, createPublicKey, verify, type KeyObject, type webcrypto } from 'node:crypto';
import { mpint, padTo, string, stripZeros, WireError, WireReader } from './wire.js';

/** A public key as SSH sends it: a user's key, or a server's host key. */
export interface SshPublicKey {
  /** `ssh-ed25519`, `ecdsa-sha2-nistp256` (384, 521) or `ssh-rsa`. */
  type: string;
  bits: number;
  /** The key in SSH's wire format (what the base64 in `known_hosts` and `authorized_keys` holds). */
  blob: Buffer;
  /** `SHA256:…`, as `ssh-keygen -l` and GitHub show it. */
  fingerprint: string;
}

interface Curve {
  /** The name in SSH, the one in JWK and the one Node gives a key. */
  ssh: string;
  jwk: string;
  node: string;
  hash: string;
  bits: number;
  /** Bytes of a coordinate. */
  size: number;
}

const CURVES: readonly Curve[] = [
  { ssh: 'nistp256', jwk: 'P-256', node: 'prime256v1', hash: 'sha256', bits: 256, size: 32 },
  { ssh: 'nistp384', jwk: 'P-384', node: 'secp384r1', hash: 'sha384', bits: 384, size: 48 },
  { ssh: 'nistp521', jwk: 'P-521', node: 'secp521r1', hash: 'sha512', bits: 521, size: 66 },
];

/** OpenSSH's own limit; past it one signature takes seconds. */
export const RSA_MAX_BITS = 16384;
/** The smallest RSA host key OpenSSH accepts. Whether to trust a host key is the caller's decision. */
const RSA_HOST_MIN_BITS = 1024;

export const ecdsaType = (curve: Curve): string => `ecdsa-sha2-${curve.ssh}`;
export const curveOfType = (type: string): Curve | undefined => CURVES.find((c) => ecdsaType(c) === type);
export const curveOfNode = (name: string | undefined): Curve | undefined => CURVES.find((c) => c.node === name);

const b64u = (b: Buffer): string => b.toString('base64url');
const unb64u = (s: string | undefined): Buffer => Buffer.from(s ?? '', 'base64url');

export function bitLength(n: Buffer): number {
  const m = stripZeros(n);
  return m.length ? m.length * 8 - Math.clz32(m[0]!) + 24 : 0;
}

function describe(type: string, bits: number, blob: Buffer): SshPublicKey {
  const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
  return { type, bits, blob, fingerprint };
}

/** The SSH form of a Node public key; undefined for a kind this module does not use. */
export function sshPublicKey(key: KeyObject): SshPublicKey | undefined {
  const jwk = key.export({ format: 'jwk' });
  if (key.asymmetricKeyType === 'ed25519') {
    return describe('ssh-ed25519', 256, Buffer.concat([string('ssh-ed25519'), string(unb64u(jwk.x))]));
  }
  if (key.asymmetricKeyType === 'rsa') {
    const n = unb64u(jwk.n);
    return describe('ssh-rsa', bitLength(n), Buffer.concat([string('ssh-rsa'), mpint(unb64u(jwk.e)), mpint(n)]));
  }
  const curve = key.asymmetricKeyType === 'ec' ? curveOfNode(key.asymmetricKeyDetails?.namedCurve) : undefined;
  if (!curve) return undefined;
  const point = Buffer.concat([Buffer.from([4]), padTo(unb64u(jwk.x), curve.size), padTo(unb64u(jwk.y), curve.size)]);
  return describe(ecdsaType(curve), curve.bits, Buffer.concat([string(ecdsaType(curve)), string(curve.ssh), string(point)]));
}

/** An uncompressed point (`04 || x || y`) as JWK members. */
export function ecPointJwk(curve: Curve, point: Buffer): webcrypto.JsonWebKey {
  if (point.length !== 1 + 2 * curve.size || point[0] !== 4) throw new WireError();
  return { kty: 'EC', crv: curve.jwk, x: b64u(point.subarray(1, 1 + curve.size)), y: b64u(point.subarray(1 + curve.size)) };
}

const CERT = /^(.+)-cert-v01@openssh\.com$/;

export interface HostKey extends SshPublicKey {
  /** The bytes the server sent, which differ from `blob` for a host certificate. */
  sent: Buffer;
  key: KeyObject;
}

/**
 * Reads a server's host key. For a host certificate (OpenSSH `PROTOCOL.certkeys`) the result is the plain key inside:
 * the server proves that one with its signature. Who signed the certificate is not checked, so nothing else in it is used.
 */
export function readHostKey(sent: Buffer): HostKey {
  const r = new WireReader(sent);
  const sentType = r.text();
  const type = CERT.exec(sentType)?.[1] ?? sentType;
  const cert = type !== sentType;
  if (cert) r.string(); // the certificate's nonce
  let jwk: webcrypto.JsonWebKey;
  const curve = curveOfType(type);
  if (type === 'ssh-ed25519') {
    const x = r.string();
    if (x.length !== 32) throw new WireError();
    jwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(x) };
  } else if (curve) {
    if (r.text() !== curve.ssh) throw new WireError();
    jwk = ecPointJwk(curve, r.string());
  } else if (type === 'ssh-rsa') {
    const e = r.mpint();
    const n = r.mpint();
    const bits = bitLength(n);
    if (bits < RSA_HOST_MIN_BITS || bits > RSA_MAX_BITS || bitLength(e) > 64) throw new WireError();
    jwk = { kty: 'RSA', e: b64u(e), n: b64u(n) };
  } else throw new WireError();
  if (!cert) r.end();
  let key: KeyObject;
  try {
    key = createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new WireError(); // not a point on the curve
  }
  return { ...sshPublicKey(key)!, sent, key };
}

const RSA_HASHES: Readonly<Record<string, string>> = { 'rsa-sha2-256': 'sha256', 'rsa-sha2-512': 'sha512' };

/** Checks an SSH signature (RFC 4253, 5656, 8332, 8709). RSA with SHA-1 is not accepted. */
export function verifySshSignature(key: HostKey, signature: Buffer, data: Buffer): boolean {
  const r = new WireReader(signature);
  const algorithm = r.text();
  const sig = r.string();
  r.end();
  if (key.type === 'ssh-rsa') {
    const hash = Object.hasOwn(RSA_HASHES, algorithm) ? RSA_HASHES[algorithm] : undefined;
    return !!hash && verify(hash, data, key.key, padTo(sig, Math.ceil(key.bits / 8)));
  }
  if (algorithm !== key.type) return false;
  const curve = curveOfType(key.type);
  if (!curve) return verify(null, data, key.key, sig);
  const inner = new WireReader(sig);
  const rs = Buffer.concat([padTo(inner.mpint(), curve.size), padTo(inner.mpint(), curve.size)]);
  inner.end();
  return verify(curve.hash, data, { key: key.key, dsaEncoding: 'ieee-p1363' }, rs);
}
