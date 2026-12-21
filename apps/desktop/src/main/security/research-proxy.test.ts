import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isPublicAddress, parseConnectTarget, ResearchProxy, type ResolvedAddress } from './research-proxy.js';

/**
 * The research proxy (ADR 0062). Nothing here reaches the network: lookups are a fixed table and every
 * "public" connection goes to a local echo server instead (the test records the address it was asked for).
 */

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

/** A TCP echo server on loopback: the stand-in for a public host's port 443. */
async function echoServer(): Promise<number> {
  const server: Server = createServer((s) => s.pipe(s));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  closers.push(() => new Promise<void>((r) => server.close(() => r())));
  return (server.address() as AddressInfo).port;
}

const DNS: Record<string, ResolvedAddress[]> = {
  'example.com': [{ address: '93.184.215.14', family: 4 }],
  'v6.example.com': [{ address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 }],
  'loop.example.com': [{ address: '127.0.0.1', family: 4 }],
  'lan.example.com': [{ address: '10.0.0.5', family: 4 }],
  'metadata.example.com': [{ address: '169.254.169.254', family: 4 }],
  'v6loop.example.com': [{ address: '::1', family: 6 }],
  'mapped.example.com': [{ address: '::ffff:192.168.1.10', family: 6 }],
  'mixed.example.com': [
    { address: '93.184.215.14', family: 4 },
    { address: '192.168.0.1', family: 4 },
  ],
};

async function setup(opts: { active?: () => boolean } = {}) {
  const echo = await echoServer();
  const connected: Array<{ address: string; port: number }> = [];
  const looked: string[] = [];
  const proxy = new ResearchProxy({
    lookup: async (host) => (looked.push(host), DNS[host] ?? []),
    connect: (address, port) => {
      connected.push({ address, port });
      return connect({ host: '127.0.0.1', port: echo });
    },
    timeoutMs: 2000,
    ...opts,
  });
  const port = await proxy.start();
  closers.push(() => proxy.close());
  return { proxy, port, connected, looked };
}

/** Send `head` to the proxy; resolve with what it answered first (and the socket, still open on a 200). */
function ask(port: number, head: string): Promise<{ status: number; socket: Socket; text: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    closers.push(() => void socket.destroy());
    let buf = '';
    socket.on('data', (d) => {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.removeAllListeners('data');
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1] ?? 0), socket, text: buf });
    });
    socket.on('error', reject);
    socket.on('close', () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1] ?? 0), socket, text: buf }));
    socket.write(head);
  });
}

const connectTo = (target: string) => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`;

describe('ResearchProxy (ADR 0062)', () => {
  it('tunnels to the very address it checked for a host that resolves to a public address', async () => {
    const { port, connected, looked } = await setup();
    const r = await ask(port, connectTo('example.com:443'));
    expect(r.status).toBe(200);
    expect(looked).toEqual(['example.com']);
    expect(connected).toEqual([{ address: '93.184.215.14', port: 443 }]);
    // Bytes go through the tunnel both ways.
    const echoed = new Promise<string>((res) => r.socket.once('data', (d) => res(d.toString())));
    r.socket.write('hello');
    expect(await echoed).toBe('hello');
  });

  it('tunnels to a public IPv6 address', async () => {
    const { port, connected } = await setup();
    expect((await ask(port, connectTo('v6.example.com:443'))).status).toBe(200);
    expect(connected).toEqual([{ address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', port: 443 }]);
  });

  it.each(['loop.example.com', 'lan.example.com', 'metadata.example.com', 'v6loop.example.com', 'mapped.example.com'])('refuses %s (resolves to an address that is not public)', async (host) => {
    const { port, connected } = await setup();
    const r = await ask(port, connectTo(`${host}:443`));
    expect(r.status).toBe(403);
    expect(connected).toEqual([]);
  });

  it('refuses a host with one public and one private address', async () => {
    const { port, connected } = await setup();
    expect((await ask(port, connectTo('mixed.example.com:443'))).status).toBe(403);
    expect(connected).toEqual([]);
  });

  it('refuses IP literals that are not public without a lookup', async () => {
    const { port, connected, looked } = await setup();
    for (const t of ['127.0.0.1:443', '10.0.0.5:443', '169.254.169.254:443', '[::1]:443', '[::ffff:10.0.0.1]:443', '[fe80::1]:443']) {
      expect((await ask(port, connectTo(t))).status, t).toBe(403);
    }
    expect(looked).toEqual([]);
    expect(connected).toEqual([]);
  });

  it('refuses localhost and single-label names before any lookup', async () => {
    const { port, looked } = await setup();
    expect((await ask(port, connectTo('localhost:443'))).status).toBe(403);
    expect((await ask(port, connectTo('intranet:443'))).status).toBe(403);
    expect(looked).toEqual([]);
  });

  it('refuses a port other than 443', async () => {
    const { port, connected, looked } = await setup();
    for (const p of [80, 8443, 22]) expect((await ask(port, connectTo(`example.com:${p}`))).status).toBe(403);
    expect(looked).toEqual([]);
    expect(connected).toEqual([]);
  });

  it('refuses a plain http request (no CONNECT)', async () => {
    const { port, connected, looked } = await setup();
    const r = await ask(port, 'GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n');
    expect(r.status).toBe(403);
    expect(looked).toEqual([]);
    expect(connected).toEqual([]);
  });

  it('refuses a host it cannot resolve', async () => {
    const { port, connected } = await setup();
    expect((await ask(port, connectTo('nowhere.example.com:443'))).status).toBe(502);
    expect(connected).toEqual([]);
  });

  it('refuses everything while no web capture runs, and drops its tunnels when told', async () => {
    let active = false;
    const { proxy, port, connected } = await setup({ active: () => active });
    expect((await ask(port, connectTo('example.com:443'))).status).toBe(403);
    expect(connected).toEqual([]);
    active = true;
    const r = await ask(port, connectTo('example.com:443'));
    expect(r.status).toBe(200);
    const closed = new Promise<void>((res) => r.socket.once('close', () => res()));
    proxy.closeTunnels();
    await closed;
  });

  it('listens on loopback only', async () => {
    const { proxy } = await setup();
    expect(proxy.port).toBeGreaterThan(0);
    expect(((proxy as unknown as { server: Server }).server.address() as AddressInfo).address).toBe('127.0.0.1');
  });
});

describe('isPublicAddress', () => {
  it.each(['93.184.215.14', '1.1.1.1', '8.8.8.8', '2606:2800:21f:cb07:6820:80da:af6b:8b2c', '2a00:1450:4001:82a::200e', '::ffff:93.184.215.14', '64:ff9b::8.8.8.8'])('%s is public', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.127.255.255',
    '224.0.0.1',
    '239.255.255.250',
    '255.255.255.255',
    '192.0.2.1',
    '198.18.0.1',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '64:ff9b::10.0.0.1',
    '::127.0.0.1',
    '2001:db8::1',
    '2002:c0a8:0101::1',
    'fe80::1%eth0',
    'not an ip',
  ])('%s is not public', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
  it('keeps 172.15 and 172.32 public (just outside 172.16/12)', () => {
    expect(isPublicAddress('172.15.0.1')).toBe(true);
    expect(isPublicAddress('172.32.0.1')).toBe(true);
  });
});

describe('parseConnectTarget', () => {
  it('reads host and port, IPv6 in brackets', () => {
    expect(parseConnectTarget('Example.COM:443')).toEqual({ host: 'example.com', port: 443 });
    expect(parseConnectTarget('[::1]:443')).toEqual({ host: '::1', port: 443 });
    expect(parseConnectTarget('example.com.:443')).toEqual({ host: 'example.com', port: 443 });
  });
  it.each(['example.com', 'example.com:0', 'example.com:99999', 'a b:443', 'user@example.com:443', '/path:443', '[nothex]:443', undefined])('refuses %s', (t) => {
    expect(parseConnectTarget(t)).toBeUndefined();
  });
});
