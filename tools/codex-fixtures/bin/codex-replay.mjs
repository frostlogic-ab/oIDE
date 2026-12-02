#!/usr/bin/env node
// Replays a REAL Codex `codex app-server` recording (fixtures/real-*.jsonl, made by ../record.mjs from the user's own
// signed-in codex) so tests never need an OpenAI sign-in (ADR 0040). Nothing here is invented: every message Codex
// sends is one it sent, in the recorded order. The replay is driven by the client: each recorded client message is
// waited for (requests matched by method, their id mapped to the recorded one), each recorded Codex message is sent
// back, and each recorded approval request waits for the client's answer. Recorded calls of oIDE's MCP tools are made
// for real against the MCP server the client passed in `thread/start`, so oIDE sees `submit_for_review` and `set_title`.
//
//   codex-replay --version | login status | debug models | app-server [flags]
//
// Choose the recording with `--replay-fixture=<name>` (or env CODEX_REPLAY_FIXTURE; default `basic`) and a log with
// `--replay-log=<file>` (or env CODEX_REPLAY_LOG): it gets the argv, the env variable names and every line the client
// sent, for assertions; never env values. The flags reach it through Settings › Codex › Extra flags (`--enable=…`).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, '..', 'fixtures');
const argv = process.argv.slice(2);
// oIDE passes Extra flags as `--enable=replay-fixture:<name>` (a flag Codex itself would take), or the test sets env.
const flag = (name) => {
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const enabled = (key) => argv.filter((a) => a.startsWith('--enable=')).map((a) => a.slice(9)).find((v) => v.startsWith(`${key}:`))?.slice(key.length + 1);
const LOG = flag('--replay-log') ?? enabled('replay-log') ?? process.env.CODEX_REPLAY_LOG;
const note = (o) => LOG && appendFileSync(LOG, JSON.stringify(o) + '\n');

if (argv[0] === '--version') {
  process.stdout.write(readFileSync(join(FIXTURES, 'version.txt'), 'utf8').trim() + '\n');
  process.exit(0);
}
if (argv[0] === 'login' && argv[1] === 'status') {
  // Codex writes it to stderr (recorded on 0.172.0).
  process.stderr.write(readFileSync(join(FIXTURES, 'login-status.txt'), 'utf8'));
  process.exit(0);
}
if (argv[0] === 'debug' && argv[1] === 'models') {
  process.stdout.write(readFileSync(join(FIXTURES, 'debug-models.json'), 'utf8'));
  process.exit(0);
}
if (argv[0] !== 'app-server') {
  process.stderr.write(`codex-replay: only --version, login status, debug models and app-server are replayed (got ${argv.join(' ')})\n`);
  process.exit(2);
}

const name = flag('--replay-fixture') ?? enabled('replay-fixture') ?? (process.env.CODEX_REPLAY_FIXTURE || 'basic');
if (!/^[a-z0-9-]+$/.test(name)) {
  process.stderr.write(`codex-replay: bad fixture name ${name}\n`);
  process.exit(2);
}
if (LOG) writeFileSync(LOG, JSON.stringify({ argv, cwd: process.cwd(), envKeys: Object.keys(process.env).sort() }) + '\n');
const entries = readFileSync(join(FIXTURES, `real-${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ------------------------------------------------------------------ placeholders
let cwd = process.cwd();
let mcp;
const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
const fwd = (p) => p.replace(/\\/g, '/');
const esc = (p) => p.replace(/\\/g, '\\\\');
function fill(v) {
  if (typeof v === 'string') {
    return v
      .split('<CWD_ESC>').join(esc(cwd))
      .split('<CWD_URL>').join(process.platform === 'win32' ? '/' + fwd(cwd) : cwd)
      .split('<CWD_FWD>').join(fwd(cwd))
      .split('<CWD>').join(cwd)
      .split('<HOME_ESC>').join(esc(home))
      .split('<HOME_FWD>').join(fwd(home))
      .split('<HOME>').join(home)
      .split('<HOST>').join('replay-host')
      .split('<INSTALLATION_ID>').join('00000000-0000-0000-0000-000000000000');
  }
  if (Array.isArray(v)) return v.map(fill);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [fill(k), fill(x)]));
  return v;
}

// ------------------------------------------------------------------ client input
const inbox = [];
let wake;
let rest = '';
let stdinEnded = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  rest += d;
  let i;
  while ((i = rest.indexOf('\n')) >= 0) {
    const line = rest.slice(0, i).trim();
    rest = rest.slice(i + 1);
    if (!line) continue;
    note({ in: line });
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    // A client request the recording never made (e.g. turn/interrupt after the turn ended): answered empty.
    if (m.method && m.id !== undefined && !remainingOut().some((e) => e.msg.method === m.method)) {
      send({ id: m.id, result: {} });
      continue;
    }
    inbox.push(m);
    wake?.();
  }
});
process.stdin.on('end', () => {
  stdinEnded = true;
  wake?.();
});

let cursor = 0;
const remainingOut = () => entries.slice(cursor).filter((e) => e.dir === 'out');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');

async function take(match, stop) {
  for (;;) {
    const i = inbox.findIndex(match);
    if (i >= 0) return inbox.splice(i, 1)[0];
    if (stdinEnded || stop?.()) return undefined;
    await new Promise((r) => (wake = r));
    wake = undefined;
  }
}

function isLoopback(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

async function mcpCall(params) {
  if (!mcp) return;
  let sid;
  const rpc = async (method, p, id) => {
    const res = await fetch(mcp.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...mcp.headers, ...(sid ? { 'mcp-session-id': sid } : {}) },
      body: JSON.stringify(id === undefined ? { jsonrpc: '2.0', method, params: p } : { jsonrpc: '2.0', id, method, params: p }),
    });
    sid ??= res.headers.get('mcp-session-id') ?? undefined;
    await res.text();
  };
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: 'replay' } }, 1);
    await rpc('notifications/initialized', {});
    await rpc('tools/call', { name: params.name, arguments: params.arguments }, 2);
  } catch (err) {
    note({ mcpError: String(err) });
  }
}

// ------------------------------------------------------------------ replay
const idMap = new Map();
for (; cursor < entries.length; cursor++) {
  const { dir, msg } = entries[cursor];
  if (dir === 'out') {
    if (msg.method && msg.id !== undefined) {
      // The client may skip a request the recording made: the replay jumps to the recorded request it did send.
      let jump;
      const got = await take((m) => {
        if (m.id === undefined || !m.method) return false;
        if (m.method === msg.method) return true;
        const later = entries.findIndex((e, j) => j > cursor && e.dir === 'out' && e.msg.method === m.method && e.msg.id !== undefined);
        if (later > cursor) jump ??= later;
        return false;
      }, () => jump !== undefined);
      if (!got && jump !== undefined) {
        cursor = jump - 1;
        continue;
      }
      if (!got) break;
      idMap.set(msg.id, got.id);
      if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
        cwd = got.params?.cwd ?? cwd;
        const config = got.params?.config ?? {};
        const url = config['mcp_servers.oide.url'];
        // Recorded tool calls only ever go to oIDE's own loopback MCP server.
        if (typeof url === 'string' && isLoopback(url)) mcp = { url, headers: config['mcp_servers.oide.http_headers'] ?? {} };
      }
    } else if (msg.method) {
      // A client notification (initialized): wait for it.
      if (!(await take((m) => m.method === msg.method && m.id === undefined))) break;
    } else {
      // The client's answer to a recorded Codex request (an approval).
      if (!(await take((m) => !m.method && m.id === msg.id))) break;
    }
  } else if (dir === 'in') {
    const out = fill(msg);
    if (!out.method && out.id !== undefined && idMap.has(out.id)) out.id = idMap.get(out.id);
    send(out);
  } else if (dir === 'mcp') {
    await mcpCall(fill(msg));
  }
}

// The recording is over: wait for the client to close stdin, then exit like Codex does.
await take(() => false);
process.exit(0);
