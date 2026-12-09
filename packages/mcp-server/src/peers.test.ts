import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { cleanPeerNote, formatPeers, NO_PEERS, PEERS_LIMITS } from './peers.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, PeerInfo, PeersBackend } from './types.js';

const servers: OideMcpServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const handlers: AgentToolHandlers = { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} };
const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

async function connect(url: string, secret: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
  return client;
}

function peer(agentId: string, title: string, files: string[], overlap: string[] = []): PeerInfo {
  const shared = files.filter((f) => overlap.includes(f));
  const rest = files.filter((f) => !overlap.includes(f));
  const listed = [...shared.map((path) => ({ path, overlap: true })), ...rest.map((path) => ({ path, overlap: false }))].slice(0, PEERS_LIMITS.files);
  return { agentId, title, status: 'running', files: listed, total: files.length, overlapping: shared.length };
}

/** Two agents of project p1 that both change src/a.ts; a third agent (artifact agent) is not offered the tool. */
function backend(): PeersBackend & { reads: Array<{ agentId: string; noted: boolean }> } {
  const reads: Array<{ agentId: string; noted: boolean }> = [];
  const lists: Record<string, PeerInfo[]> = {
    'agent-1': [peer('agent-2', 'Retry loop', ['src/a.ts', 'src/b.ts'], ['src/a.ts'])],
    'agent-2': [peer('agent-1', 'Keep current', ['src/a.ts'], ['src/a.ts'])],
  };
  return {
    reads,
    available: (c) => c.agentId !== 'agent-art',
    list: async (c, o) => {
      reads.push({ agentId: c.agentId, noted: o.noted });
      return lists[c.agentId] ?? [];
    },
  };
}

async function setup() {
  const peers = backend();
  const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-peers-')), peers });
  servers.push(server);
  await server.start();
  const a = await server.registerAgent('agent-1', handlers, {}, { projectId: 'p1' });
  const b = await server.registerAgent('agent-2', handlers, {}, { projectId: 'p1' });
  const art = await server.registerAgent('agent-art', handlers, {}, { projectId: 'p1' });
  return { server, peers, a: await connect(a.url, a.secret), b: await connect(b.url, b.secret), art: await connect(art.url, art.secret) };
}

describe('peers tool', () => {
  it('stores a note cut to 200 characters and shows it on the other agent\'s next call', async () => {
    const { a, b, peers } = await setup();
    const long = `rewrites the retry loop in git.ts keepCurrent ${'x'.repeat(400)}`;
    const own = textOf(await a.callTool({ name: 'peers', arguments: { note: long } }));
    expect(own).toContain('Your note, shown to your peers:');
    expect(own).toMatch(/"Retry loop" \(agent-2, running\)/);
    expect(own).toContain('  * src/a.ts');
    expect(own).toContain('    src/b.ts');

    const seen = textOf(await b.callTool({ name: 'peers', arguments: {} }));
    const note = /Note: (.*)/.exec(seen)?.[1];
    expect(note).toBe(cleanPeerNote(long));
    expect([...note!].length).toBe(PEERS_LIMITS.note);
    expect(note!.startsWith('rewrites the retry loop in git.ts keepCurrent')).toBe(true);
    expect(peers.reads).toEqual([
      { agentId: 'agent-1', noted: true },
      { agentId: 'agent-2', noted: false },
    ]);

    // An empty note clears it.
    await a.callTool({ name: 'peers', arguments: { note: '  ' } });
    expect(textOf(await b.callTool({ name: 'peers', arguments: {} }))).not.toContain('Note:');
  });

  it('is offered only where main says so, and refused when called anyway', async () => {
    const { a, art } = await setup();
    expect((await a.listTools()).tools.map((t) => t.name)).toContain('peers');
    expect((await art.listTools()).tools.map((t) => t.name)).not.toContain('peers');
    expect((await art.callTool({ name: 'peers', arguments: {} })).isError).toBe(true);
  });

  it('drops the note when the agent is unregistered (archived or removed)', async () => {
    const { server, a, b } = await setup();
    await a.callTool({ name: 'peers', arguments: { note: 'touches git.ts' } });
    await server.unregisterAgent('agent-1');
    expect(textOf(await b.callTool({ name: 'peers', arguments: {} }))).not.toContain('touches git.ts');
  });
});

describe('formatPeers', () => {
  it('says so when the agent is alone', () => {
    expect(formatPeers([], new Map())).toBe(NO_PEERS);
  });

  it('stays under the size cap with 10 peers of 100 files each, overlapping peers and files first', () => {
    const peers = Array.from({ length: 10 }, (_, i) => {
      const files = Array.from({ length: 100 }, (_, j) => `packages/some-package/src/feature-${i}/deeply/nested/file-${String(j).padStart(3, '0')}.ts`);
      return peer(`agt-${i}`, `Agent number ${i} with a fairly long title that goes on`, files, i === 7 ? [files[50]!] : []);
    });
    const notes = new Map(peers.map((p) => [p.agentId, cleanPeerNote('n'.repeat(500))]));
    const out = formatPeers(peers, notes, { note: 'my own note' });
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(PEERS_LIMITS.outputBytes);
    // The one that shares a file comes first, with the shared file at the top of its list.
    const first = out.indexOf('"Agent number 7');
    expect(first).toBeGreaterThan(-1);
    expect(out.indexOf('"Agent number 0')).toBeGreaterThan(first);
    expect(out).toContain('* packages/some-package/src/feature-7/deeply/nested/file-050.ts');
    expect(out).toMatch(/\+\d+ more/);
  });

  it('lists every file of a small change and no "+N more"', () => {
    const out = formatPeers([peer('agt-1', 'Small', ['a.ts', 'b.ts'])], new Map());
    expect(out).toContain('2 changed files:');
    expect(out).not.toContain('more');
  });
});
