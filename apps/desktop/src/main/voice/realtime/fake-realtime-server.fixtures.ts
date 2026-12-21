import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * A fake cloud realtime provider for tests (wiki realtime-voice.md): a WebSocket server on localhost (RFC 6455 text
 * frames only, enough for both providers' JSON), plus the REST probe the service calls after a failed handshake.
 * Tests drive it: they read what oIDE sent and push provider messages back. Nothing reaches the network.
 */

export interface FakeConnection {
  /** The upgrade request (its URL and subprotocols carry the key). */
  url: string;
  protocols: string[];
  /** Every JSON message oIDE sent, in order. */
  received: Record<string, unknown>[];
  send(msg: unknown): void;
  /** Close from the server side with a code and reason. */
  close(code: number, reason?: string): void;
  closed: boolean;
}

export interface FakeRealtimeServer {
  /** `ws://127.0.0.1:<port>/realtime` and `http://127.0.0.1:<port>/v1`. */
  endpoint: { ws: string; http: string };
  connections: FakeConnection[];
  /** Keys the server accepts; any other is refused (handshake 401 and probe 401, or Gemini's close). */
  validKeys: Set<string>;
  /** How a refused key is refused: an HTTP 401 on the upgrade (OpenAI) or a 1008 close after it (Gemini). */
  refuse: 'handshake' | 'close';
  /** Called with each new connection (after the upgrade). */
  onConnection?: (c: FakeConnection) => void;
  /** Every request the server saw, as text (the tests check the key never lands where it should not). */
  requests: string[];
  waitFor<T>(fn: () => T | undefined, ms?: number): Promise<T>;
  close(): Promise<void>;
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function keyOf(req: IncomingMessage): string {
  const url = new URL(req.url ?? '/', 'http://x');
  const fromQuery = url.searchParams.get('key');
  if (fromQuery) return fromQuery;
  const proto = String(req.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((p) => p.trim())
    .find((p) => p.startsWith('openai-insecure-api-key.'));
  if (proto) return proto.slice('openai-insecure-api-key.'.length);
  const auth = String(req.headers.authorization ?? '');
  return auth.startsWith('Bearer ') ? auth.slice(7) : '';
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]) : Buffer.alloc(10);
  if (len >= 65536) {
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

export async function startFakeRealtimeServer(): Promise<FakeRealtimeServer> {
  const connections: FakeConnection[] = [];
  const requests: string[] = [];
  const sockets = new Set<Duplex>();
  const fake: FakeRealtimeServer = {
    endpoint: { ws: '', http: '' },
    connections,
    validKeys: new Set(),
    refuse: 'handshake',
    requests,
    async waitFor<T>(fn: () => T | undefined, ms = 3000): Promise<T> {
      const start = Date.now();
      for (;;) {
        const v = fn();
        if (v !== undefined && v !== false) return v;
        if (Date.now() - start > ms) throw new Error('fake realtime server: timed out waiting');
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };

  const server: Server = createServer((req, res) => {
    // The REST probe: 401 for a key the server does not know.
    requests.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
    res.statusCode = fake.validKeys.has(keyOf(req)) ? 200 : 401;
    res.end('{}');
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    requests.push(`UPGRADE ${req.url} ${req.headers['sec-websocket-protocol'] ?? ''}`);
    const key = keyOf(req);
    if (!fake.validKeys.has(key) && fake.refuse === 'handshake') {
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = createHash('sha1')
      .update(String(req.headers['sec-websocket-key']) + GUID)
      .digest('base64');
    const offered = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`];
    // Answer with the first subprotocol offered ("realtime"), as OpenAI does.
    if (offered.length) lines.push(`Sec-WebSocket-Protocol: ${offered[0]}`);
    socket.write(lines.join('\r\n') + '\r\n\r\n');

    const conn: FakeConnection = {
      url: req.url ?? '',
      protocols: offered,
      received: [],
      closed: false,
      send: (msg) => {
        if (!conn.closed) socket.write(frame(0x1, Buffer.from(JSON.stringify(msg))));
      },
      close: (code, reason = '') => {
        if (conn.closed) return;
        conn.closed = true;
        const body = Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason)]);
        socket.write(frame(0x8, body));
        setTimeout(() => socket.end(), 20);
      },
    };
    connections.push(conn);

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const opcode = buf[0]! & 0x0f;
        let len = buf[1]! & 0x7f;
        let at = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          at = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          at = 10;
        }
        const masked = (buf[1]! & 0x80) !== 0;
        const maskAt = at;
        if (masked) at += 4;
        if (buf.length < at + len) return;
        const payload = Buffer.from(buf.subarray(at, at + len));
        if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= buf[maskAt + (i % 4)]!;
        buf = buf.subarray(at + len);
        if (opcode === 0x1) {
          try {
            conn.received.push(JSON.parse(payload.toString('utf8')) as Record<string, unknown>);
          } catch {
            /* not JSON */
          }
        } else if (opcode === 0x8) {
          if (!conn.closed) {
            conn.closed = true;
            socket.write(frame(0x8, payload.subarray(0, 2)));
          }
          socket.end();
          return;
        } else if (opcode === 0x9) socket.write(frame(0xa, payload));
      }
    });
    socket.on('close', () => (conn.closed = true));

    // Gemini accepts the upgrade, then closes with 1008 when the key is wrong.
    if (!fake.validKeys.has(key)) {
      setTimeout(() => conn.close(1008, 'API key not valid. Please pass a valid API key.'), 10);
      return;
    }
    fake.onConnection?.(conn);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  fake.endpoint = { ws: `ws://127.0.0.1:${port}/realtime`, http: `http://127.0.0.1:${port}/v1` };
  return fake;
}
