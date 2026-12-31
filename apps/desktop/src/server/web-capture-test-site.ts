import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo } from 'node:net';
import type { ResearchProxyOptions } from '../main/security/research-proxy.js';
import { launchChromium, findChromium } from './chromium.js';
import { chromiumSandboxUnusable } from './design-render.js';

/**
 * Tests only: a "public" web for `web_capture` in a real Chromium (web-capture.test.ts, test/integration/web-capture.test.ts)
 * without the network. Names resolve from a table, and every connection to a public address goes to one local HTTPS server.
 */

/** A public address (example.com's): the test's connections to it go to the local server. */
export const PUBLIC_ADDRESS = '93.184.215.14';

/* A self-signed certificate for *.example.com, in DER by hand: Node cannot make one, and a key in the repo looks like a leak. */
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
function selfSigned(): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const ecdsaSha256 = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
  const name = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('*.example.com')))));
  const time = (ms: number) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
  const serial = Buffer.concat([Buffer.from([1]), createHash('sha256').update(spki).digest().subarray(0, 8)]);
  const altName = der(0x30, der(0x06, Buffer.from('551d11', 'hex')), der(0x04, der(0x30, der(0x82, Buffer.from('*.example.com')))));
  const tbs = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ecdsaSha256, name, der(0x30, time(Date.now() - 864e5), time(Date.now() + 864e5)), name, spki, der(0xa3, der(0x30, altName)));
  const cert = der(0x30, tbs, ecdsaSha256, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n` };
}

export interface TestSite {
  proxy: Pick<ResearchProxyOptions, 'lookup' | 'connect'>;
  /** `<host><path>` of every request the site got. */
  requests: string[];
  /** Every address the research proxy connected to. */
  connected: string[];
  /** What reached this computer or a private address: always empty. */
  leaks: string[];
  /** A TCP and a UDP port on loopback that write every contact to `leaks`. */
  probe: { tcp: number; udp: number };
  close(): Promise<void>;
}

/** `respond` answers for every host; `names` adds to the table (any other `*.example.com` is public). */
export async function startTestSite(respond: (host: string, path: string, res: ServerResponse, req: IncomingMessage) => void, names: Record<string, string> = {}): Promise<TestSite> {
  const requests: string[] = [];
  const connected: string[] = [];
  const leaks: string[] = [];
  const server: Server = createServer(selfSigned(), (req, res) => {
    const host = req.headers.host ?? '';
    requests.push(`${host}${req.url}`);
    respond(host, req.url ?? '/', res, req);
  });
  const tcp = createTcpServer((s) => {
    leaks.push('tcp');
    s.on('error', () => undefined);
    s.destroy();
  });
  const udp = createSocket('udp4');
  udp.on('message', () => void leaks.push('udp'));
  await Promise.all([
    new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => tcp.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => udp.bind(0, '127.0.0.1', () => r())),
  ]);
  const port = (server.address() as AddressInfo).port;
  return {
    proxy: {
      lookup: async (host) => {
        const address = names[host] ?? (host.endsWith('.example.com') ? PUBLIC_ADDRESS : undefined);
        return address ? [{ address, family: address.includes(':') ? 6 : 4 }] : [];
      },
      connect: (address) => {
        connected.push(address);
        if (address !== PUBLIC_ADDRESS) leaks.push(`proxy to ${address}`);
        return connect({ host: '127.0.0.1', port });
      },
    },
    requests,
    connected,
    leaks,
    probe: { tcp: (tcp.address() as AddressInfo).port, udp: udp.address().port },
    close: async () => {
      server.closeAllConnections();
      await Promise.all([new Promise<void>((r) => server.close(() => r())), new Promise<void>((r) => tcp.close(() => r())), new Promise<void>((r) => udp.close(() => r()))]);
    },
  };
}

export interface TestChromium {
  path: string;
  /** Whether Chromium's own sandbox runs on this machine. */
  sandboxed: boolean;
  /**
   * `launchChromium` for the tests: it accepts the site's certificate, and runs without the sandbox only where this machine
   * cannot sandbox Chromium (root; Ubuntu 23.10+ for a binary without its own AppArmor profile, so GitHub's ubuntu-latest).
   */
  launch: typeof launchChromium;
}

/** `OIDE_TEST_CHROMIUM`, or the first installed one, started once to see whether it can sandbox itself; undefined without one. */
export async function testChromium(): Promise<TestChromium | undefined> {
  let path: string | undefined;
  try {
    path = findChromium(process.env.OIDE_TEST_CHROMIUM, process.platform);
  } catch {
    path = undefined;
  }
  if (!path) return undefined;
  let stderr = '';
  const probe = await launchChromium({ path, hosts: [], noSandbox: false, onStderr: (c) => void (stderr += c) });
  await probe.cdp.send('Browser.getVersion').catch(() => undefined);
  await probe.dispose();
  const sandboxed = !chromiumSandboxUnusable(stderr);
  return {
    path,
    sandboxed,
    launch: async (o) => {
      const browser = await launchChromium({ ...o, noSandbox: !sandboxed });
      void browser.cdp.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => undefined);
      return browser;
    },
  };
}
