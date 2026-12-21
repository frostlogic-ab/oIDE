import { promises as dns } from 'node:dns';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect as netConnect, isIP, isIPv4, isIPv6, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * The research proxy (ADR 0062, security.md › Research browser): the only way out of the `oide-research`
 * session that renders a public page for a research agent's `web_capture`. A forward proxy in main,
 * bound to 127.0.0.1 on a random port, that:
 *
 * - accepts only `CONNECT <host>:443` (a TLS tunnel); a plain http request, another port or a malformed
 *   target is refused, so the page reaches nothing over cleartext and no local service on another port;
 * - resolves the host itself and refuses unless every address it resolves to is public (not loopback,
 *   private, link-local, shared, unique-local, multicast, unspecified, documentation or reserved, nor an
 *   IPv4-mapped or NAT64 form of one), so a public name that points inside (DNS rebinding, a name set to
 *   127.0.0.1, the cloud metadata address) is refused;
 * - connects to the very address it checked (no second lookup between the check and the connect);
 * - refuses everything while no web capture runs (`active`), and drops its tunnels when a capture ends.
 *
 * It only ever reaches public addresses on port 443, so another program on this computer that found the
 * port gains nothing it could not do itself. Lookup and connect are injectable for tests.
 */

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface ResearchProxyOptions {
  /** Every address a host name resolves to. Default: the system resolver (`dns.lookup`, all, verbatim). */
  lookup?: (host: string) => Promise<ResolvedAddress[]>;
  /** Open a TCP connection to a checked address. Default: `net.connect`. */
  connect?: (address: string, port: number) => Socket;
  /** True while a web capture runs; otherwise every request is refused. Default: always. */
  active?: () => boolean;
  /** Longest a lookup plus connect may take. Default 10 s. */
  timeoutMs?: number;
  /** Most tunnels open at once. Default 64. */
  maxTunnels?: number;
  log?: { warn(msg: string, err?: unknown): void };
}

/** The only port a research page may reach. */
export const RESEARCH_PROXY_PORT = 443;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_TUNNELS = 64;
/** A host name as Chromium writes it in a CONNECT line (lower case, punycode). */
const HOST_NAME = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*$/;

/** `host:port` of a CONNECT line, or undefined when it is not one (`[v6]:port` for an IPv6 literal). */
export function parseConnectTarget(target: string | undefined): { host: string; port: number } | undefined {
  if (!target || target.length > 300) return undefined;
  const m = /^(?:\[([0-9a-fA-F:.]+)\]|([^\s:/[\]@]+)):(\d{1,5})$/.exec(target);
  if (!m) return undefined;
  const port = Number(m[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  const host = (m[1] ?? m[2] ?? '').toLowerCase().replace(/\.$/, '');
  if (m[1] !== undefined ? !isIPv6(host) : !(isIPv4(host) || HOST_NAME.test(host))) return undefined;
  return { host, port };
}

function v4Bytes(ip: string): number[] | undefined {
  if (!isIPv4(ip)) return undefined;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : undefined;
}

/** An IPv4 address that is public: not 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, multicast or reserved. */
function publicV4(b: readonly number[]): boolean {
  const [a, c] = [b[0]!, b[1]!];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this network, private, loopback, multicast 224/4, reserved 240/4
  if (a === 100 && c >= 64 && c <= 127) return false; // shared address space 100.64/10
  if (a === 169 && c === 254) return false; // link-local, the cloud metadata address
  if (a === 172 && c >= 16 && c <= 31) return false; // private 172.16/12
  if (a === 192 && c === 168) return false; // private 192.168/16
  if (a === 192 && c === 0 && (b[2] === 0 || b[2] === 2)) return false; // IETF protocol assignments, TEST-NET-1
  if (a === 198 && (c === 18 || c === 19)) return false; // benchmarking 198.18/15
  if (a === 198 && c === 51 && b[2] === 100) return false; // TEST-NET-2
  if (a === 203 && c === 0 && b[2] === 113) return false; // TEST-NET-3
  return true;
}

/** The 16 bytes of an IPv6 address (an embedded dotted IPv4 tail included), or undefined. No zone ids. */
function v6Bytes(ip: string): number[] | undefined {
  if (!isIPv6(ip) || ip.includes('%')) return undefined;
  let s = ip;
  const tail: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    const v4 = v4Bytes(s.slice(lastColon + 1));
    if (!v4) return undefined;
    tail.push(...v4);
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const [head, rest] = s.includes('::') ? (s.split('::') as [string, string]) : [s, undefined];
  const groups = (x: string) => (x ? x.split(':') : []);
  const h = groups(head);
  const r = rest === undefined ? [] : groups(rest);
  const fill = rest === undefined ? 0 : 8 - h.length - r.length;
  const all = [...h, ...Array<string>(fill).fill('0'), ...r];
  if (all.length !== 8) return undefined;
  const bytes = all.flatMap((g) => {
    const n = parseInt(g, 16);
    return [(n >> 8) & 0xff, n & 0xff];
  });
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

/**
 * True when `ip` is a public address the research proxy may connect to. IPv6: global unicast (2000::/3)
 * only, without documentation (2001:db8::/32), Teredo (2001::/32) or a 6to4 address of a non-public IPv4;
 * an IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) address is judged by its IPv4 address. Everything
 * else (::, ::1, fc00::/7, fe80::/10, ff00::/8, ::/96, a zone id) is not public.
 */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const b = v4Bytes(ip);
    return !!b && publicV4(b);
  }
  if (kind !== 6) return false;
  const b = v6Bytes(ip);
  if (!b) return false;
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // ::ffff:a.b.c.d (IPv4-mapped) and 64:ff9b::a.b.c.d (NAT64): the IPv4 address decides.
  if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return publicV4(b.slice(12));
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(4, 12)) return publicV4(b.slice(12));
  // Global unicast only.
  if ((b[0]! & 0xe0) !== 0x20) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false; // Teredo
  if (b[0] === 0x20 && b[1] === 0x02) return publicV4(b.slice(2, 6)); // 6to4
  return true;
}

async function systemLookup(host: string): Promise<ResolvedAddress[]> {
  return dns.lookup(host, { all: true, verbatim: true });
}

export class ResearchProxy {
  private server: Server | undefined;
  private starting: Promise<number> | undefined;
  private readonly tunnels = new Set<Duplex>();

  constructor(private readonly o: ResearchProxyOptions = {}) {}

  /** Listen on 127.0.0.1 (a random port) once; returns the port. */
  start(): Promise<number> {
    this.starting ??= new Promise<number>((resolve, reject) => {
      const server = createServer((_req, res) => {
        // A plain http request (GET http://…): never forwarded.
        res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' }).end('oIDE research proxy: https only');
      });
      server.on('connect', (req: IncomingMessage, client: Duplex, head: Buffer) => void this.onConnect(req, client, head));
      server.on('clientError', (_err, socket) => socket.destroy());
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        resolve((server.address() as AddressInfo).port);
      });
    });
    return this.starting;
  }

  /** The port, once started. */
  get port(): number | undefined {
    const a = this.server?.address();
    return a && typeof a === 'object' ? a.port : undefined;
  }

  /** Drop every open tunnel (a capture ended). */
  closeTunnels(): void {
    for (const t of [...this.tunnels]) t.destroy();
    this.tunnels.clear();
  }

  /** Stop listening and drop every tunnel (quit, tests). */
  async close(): Promise<void> {
    this.closeTunnels();
    const s = this.server;
    this.server = undefined;
    this.starting = undefined;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }

  private refuse(client: Duplex, status: 403 | 502 | 503 | 504, why: string): void {
    if (client.destroyed) return;
    const text = status === 403 ? 'Forbidden' : status === 502 ? 'Bad Gateway' : status === 503 ? 'Service Unavailable' : 'Gateway Timeout';
    client.end(`HTTP/1.1 ${status} ${text}\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(why)}\r\nconnection: close\r\n\r\n${why}`);
  }

  private async onConnect(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    client.on('error', () => client.destroy());
    if (this.o.active && !this.o.active()) return this.refuse(client, 403, 'no web capture is running');
    const target = parseConnectTarget(req.url);
    if (!target) return this.refuse(client, 403, 'not a host and port');
    if (target.port !== RESEARCH_PROXY_PORT) return this.refuse(client, 403, 'only port 443');
    if (this.tunnels.size >= (this.o.maxTunnels ?? DEFAULT_MAX_TUNNELS)) return this.refuse(client, 503, 'too many connections');
    this.tunnels.add(client);
    client.once('close', () => this.tunnels.delete(client));
    const timeoutMs = this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timeout'>((r) => (timer = setTimeout(() => r('timeout'), timeoutMs)));
    try {
      let addresses: ResolvedAddress[];
      if (isIP(target.host)) addresses = [{ address: target.host, family: isIP(target.host) }];
      else {
        if (target.host === 'localhost' || target.host.endsWith('.localhost') || !target.host.includes('.')) return this.refuse(client, 403, 'not a public host');
        const found = await Promise.race([(this.o.lookup ?? systemLookup)(target.host).catch(() => [] as ResolvedAddress[]), deadline]);
        if (found === 'timeout') return this.refuse(client, 504, 'lookup timed out');
        addresses = found;
      }
      // Every address must be public: a name with one public and one private address is refused whole.
      if (!addresses.length) return this.refuse(client, 502, 'host not found');
      if (!addresses.every((a) => isPublicAddress(a.address))) return this.refuse(client, 403, 'not a public address');
      if (client.destroyed || (this.o.active && !this.o.active())) return this.refuse(client, 403, 'no web capture is running');
      // The very address checked above: no second lookup between the check and the connect.
      const address = addresses[0]!.address;
      const upstream = (this.o.connect ?? ((a: string, p: number) => netConnect({ host: a, port: p })))(address, RESEARCH_PROXY_PORT);
      this.tunnels.add(upstream);
      upstream.once('close', () => {
        this.tunnels.delete(upstream);
        client.destroy();
      });
      client.once('close', () => upstream.destroy());
      const connected = await Promise.race([
        new Promise<boolean>((r) => {
          upstream.once('connect', () => r(true));
          upstream.once('error', () => r(false));
        }),
        deadline,
      ]);
      if (connected !== true) {
        upstream.destroy();
        return this.refuse(client, connected === 'timeout' ? 504 : 502, 'could not connect');
      }
      upstream.on('error', () => upstream.destroy());
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    } catch (err) {
      this.o.log?.warn('research proxy: a tunnel failed', err);
      this.refuse(client, 502, 'could not connect');
    } finally {
      clearTimeout(timer);
    }
  }
}
