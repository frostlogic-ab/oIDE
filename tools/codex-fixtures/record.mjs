#!/usr/bin/env node
// Records real Codex `codex app-server` sessions as fixtures (ADR 0040). Uses the user's own signed-in
// Codex CLI and their plan's usage, so it is run by hand, never on CI:
//
//   node tools/codex-fixtures/record.mjs [scenario ...]        (default: every scenario)
//
// CODEX=<path> picks the binary (default: `codex` on PATH, else the standalone installer's folder).
// CODEX_MODEL=<slug> picks the model.
//
// Every JSON-RPC line in both directions goes to fixtures/real-<scenario>.jsonl as {dir: 'out'|'in'|'mcp', msg},
// after scrubbing: the scratch repo path, the home folder, the machine name, Codex's installation id, the MCP
// URL and secret become placeholders (<CWD>, <HOME>, <HOST>, <INSTALLATION_ID>, <MCP_URL>, <MCP_SECRET>) that
// the replayer (bin/codex-replay.mjs) fills in again. stderr and timing are dropped. oIDE never reads Codex's
// sign-in: the app-server uses the sign-in the user made in their own `codex`.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, 'fixtures');
const SECRET = 'rec-secret';

function findCodex() {
  if (process.env.CODEX) return process.env.CODEX;
  if (process.platform === 'win32') {
    const p = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    if (existsSync(p)) return p;
  }
  return 'codex';
}
const CODEX = findCodex();

/** What oIDE's launch sends as `developerInstructions` (shortened: the scenarios only need the tool names). */
const CONTRACT = 'You are running inside oIDE. When you are done, call the oide MCP tool submit_for_review.';

/** Replace every occurrence of `from` in the strings of `v` (deep); a RegExp `from` replaces every match. */
function replaceDeep(v, pairs) {
  if (typeof v === 'string') return pairs.reduce((s, [a, b]) => (a instanceof RegExp ? s.replace(a, b) : a ? s.split(a).join(b) : s), v);
  if (Array.isArray(v)) return v.map((x) => replaceDeep(x, pairs));
  // Keys too: Codex keys some objects by path (`workspaces: {"C:\\…": …}`).
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [replaceDeep(k, pairs), replaceDeep(x, pairs)]));
  return v;
}

export function scrub(entries, { cwd, mcpUrl, home = homedir(), host = hostname() }) {
  const fwd = (p) => p.replace(/\\/g, '/');
  const esc = (p) => p.replace(/\\/g, '\\\\');
  // Codex's installation id (remoteControl/status/changed) identifies the machine: never keep it.
  const ids = new Set();
  // Account ids anywhere (`account/rateLimits/read` answers with `accountId`): never kept either.
  const accounts = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      // Short values are left alone: replacing them everywhere could change unrelated text (the guard below still checks).
      if ((typeof x === 'string' || typeof x === 'number') && String(x).length >= 6 && /^(?:account|user|chatgptAccount|workspace|org(?:anization)?)Id$/i.test(k)) accounts.add(String(x));
      else walk(x);
    }
  };
  for (const e of entries) {
    const id = e.msg?.params?.installationId;
    if (typeof id === 'string') ids.add(id);
    walk(e.msg);
  }
  const pairs = [
    [esc(cwd), '<CWD_ESC>'],
    ['/' + fwd(cwd), '<CWD_URL>'],
    [fwd(cwd), '<CWD_FWD>'],
    [cwd, '<CWD>'],
    ...(mcpUrl ? [[mcpUrl, '<MCP_URL>']] : []),
    [SECRET, '<MCP_SECRET>'],
    [esc(home), '<HOME_ESC>'],
    [fwd(home), '<HOME_FWD>'],
    [home, '<HOME>'],
    // The home folder with mixed separators (git's own warnings: `C:\Users\me/.config/git/ignore`).
    [new RegExp(home.split(/[\\/]+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), 'gi'), '<HOME>'],
    ...[...ids].map((id) => [id, '<INSTALLATION_ID>']),
    ...[...accounts].map((id) => [id, '<ACCOUNT_ID>']),
    [host, '<HOST>'],
  ];
  const out = [];
  for (const e of entries) {
    if (e.dir === 'in' || e.dir === 'out') out.push({ dir: e.dir, msg: replaceDeep(e.msg, pairs) });
    // Codex's calls to oIDE's MCP server: only tool calls matter for the replay.
    else if (e.dir === 'mcp-http' && e.msg?.body?.method === 'tools/call') out.push({ dir: 'mcp', msg: replaceDeep(e.msg.body.params, pairs) });
  }
  const text = out.map((e) => JSON.stringify(e)).join('\n') + '\n';
  const user = home.split(/[\\/]/).pop();
  if (user && user.length > 2 && text.includes(user)) {
    const at = text.indexOf(user);
    throw new Error(`The scrubbed recording still contains the user name "${user}": …${text.slice(Math.max(0, at - 80), at + 40)}…`);
  }
  if (host && text.includes(host)) throw new Error('The scrubbed recording still contains the machine name');
  // Account data (an email, a user or account id) must never reach a fixture.
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(text) || /"email"\s*:/.test(text) || /"(?:userId|accountId|chatgptAccountId|workspaceId|orgId|organizationId)"\s*:\s*(?!"<ACCOUNT_ID>"|null\b)/i.test(text) || /"account"\s*:\s*\{/.test(text)) {
    throw new Error('The scrubbed recording contains account data (an email or an account id)');
  }
  return text;
}

function scratchRepo() {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-rec-')));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(join(cwd, 'README.md'), '# scratch\n');
  execFileSync('git', ['add', '.'], { cwd });
  execFileSync('git', ['-c', 'user.name=rec', '-c', 'user.email=rec@example.invalid', 'commit', '-qm', 'init'], { cwd });
  return cwd;
}

async function mcpStub(log) {
  const mcp = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : null;
      log.push({ dir: 'mcp-http', msg: { method: req.method, body: parsed } });
      if (req.method !== 'POST' || req.headers['x-oide-secret'] !== SECRET) return res.writeHead(req.method !== 'POST' ? 405 : 401).end();
      const reply = (result) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result }));
      if (parsed.id === undefined) return res.writeHead(202).end();
      if (parsed.method === 'initialize') return reply({ protocolVersion: parsed.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'oide', version: '0' } });
      if (parsed.method === 'tools/list')
        return reply({
          tools: [
            { name: 'submit_for_review', description: 'Submit your work for review.', inputSchema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
            { name: 'set_title', description: 'Name your task.', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
            { name: 'artifacts_list', description: 'List the artifacts.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
          ],
        });
      if (parsed.method === 'tools/call') return reply({ content: [{ type: 'text', text: '{"ok":true}' }] });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: 'Method not found' } }));
    });
  });
  await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
  return { server: mcp, url: `http://127.0.0.1:${mcp.address().port}/mcp/agent-1` };
}

/** One app-server process. `answer(m)` returns the result for an approval request (or undefined to hold it). */
function session(cwd, log, extraArgs = []) {
  const child = spawn(CODEX, ['app-server', ...extraArgs], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let id = 0;
  let rest = '';
  const pending = new Map();
  const listeners = new Set();
  const s = {
    // Accept, as oIDE answers an allowed call: approvals take a decision, MCP tool-call elicitations an action.
    answer: (m) => (m.method === 'mcpServer/elicitation/request' ? { action: 'accept', content: {}, _meta: null } : { decision: 'accept' }),
    held: [],
    send: (m) => (log.push({ dir: 'out', msg: m }), child.stdin.write(JSON.stringify(m) + '\n')),
    request: (method, params) =>
      new Promise((resolve) => {
        const rid = ++id;
        pending.set(rid, resolve);
        s.send({ id: rid, method, params });
      }),
    /** Resolves on the first incoming notification that matches. */
    until: (pred) =>
      new Promise((resolve) => {
        const l = (m) => pred(m) && (listeners.delete(l), resolve(m));
        listeners.add(l);
      }),
    async turn(threadId, text, extra = {}) {
      const done = s.until((m) => m.method === 'turn/completed' && m.params.threadId === threadId);
      const r = await s.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }], ...extra });
      if (r.error) return r;
      // A turn that never completes must not hang the recorder.
      return Promise.race([done, new Promise((res) => setTimeout(() => res(undefined), 180_000))]);
    },
    async close() {
      await new Promise((r) => setTimeout(r, 1000));
      child.stdin.end();
      await Promise.race([new Promise((r) => child.on('exit', r)), new Promise((r) => setTimeout(r, 5000))]);
      child.kill();
    },
  };
  child.stderr.resume();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    rest += d;
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      log.push({ dir: 'in', msg: m });
      if (process.env.REC_DEBUG) process.stderr.write(`in  ${line.slice(0, 400)}\n`);
      if (m.id !== undefined && !m.method && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      } else if (m.id !== undefined && m.method) {
        // oIDE never hands Codex a sign-in token or an attestation.
        if (m.method === 'account/chatgptAuthTokens/refresh' || m.method === 'attestation/generate') {
          s.send({ id: m.id, error: { code: -32601, message: 'Not supported' } });
        } else {
          const result = s.answer(m);
          if (result === undefined) s.held.push(m);
          else s.send({ id: m.id, result });
        }
      }
      for (const l of [...listeners]) l(m);
    }
  });
  return s;
}

async function handshake(s) {
  await s.request('initialize', { clientInfo: { name: 'oide', title: 'oIDE', version: '0.0.0' }, capabilities: { experimentalApi: false, requestAttestation: false } });
  s.send({ method: 'initialized' });
}

const MODES = {
  // oIDE mode -> Codex approval policy and sandbox (see codex/launch.ts).
  default: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' },
  auto: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  plan: { approvalPolicy: 'untrusted', sandbox: 'read-only' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
};

function threadParams(cwd, mcpUrl, mode = 'default') {
  return {
    cwd,
    ...MODES[mode],
    developerInstructions: CONTRACT,
    config: { 'mcp_servers.oide.url': mcpUrl, 'mcp_servers.oide.http_headers': { 'X-Oide-Secret': SECRET } },
    ...(process.env.CODEX_MODEL ? { model: process.env.CODEX_MODEL } : {}),
  };
}

const elicit = (action) => ({ action, content: action === 'accept' ? {} : null, _meta: null });

async function record(scenario) {
  const cwd = scratchRepo();
  const log = [];
  const mcp = await mcpStub(log);
  const s = session(cwd, log);
  await handshake(s);
  const mode = scenario === 'bypass' ? 'bypass' : scenario === 'auto' ? 'auto' : scenario === 'plan' ? 'plan' : 'default';
  const started = await s.request('thread/start', threadParams(cwd, mcp.url, mode));
  const tid = started.result?.thread?.id;
  switch (scenario) {
    case 'basic':
      await s.turn(tid, 'Remember the word "pelican". Reply with just: OK');
      await s.turn(tid, 'Say hello in exactly three words.');
      break;
    case 'models':
      await s.request('model/list', {});
      // Never `account/read`: it answers with the account's email and ids, which oIDE never reads.
      await s.request('account/rateLimits/read', undefined);
      break;
    case 'tools':
      await s.turn(tid, 'Do these steps in order: 1) make a short todo plan; 2) read README.md; 3) run the shell command `git status`; 4) create a file notes.txt containing "hello"; 5) edit README.md to add a line "edited". Use your file-editing tool (apply_patch) for the file changes. Then reply DONE.');
      break;
    case 'deny':
      s.answer = (m) => (m.method === 'mcpServer/elicitation/request' ? elicit('decline') : { decision: 'decline' });
      await s.turn(tid, 'Run the shell command `git log --oneline -1` and tell me the output. If you cannot, say why.');
      break;
    case 'bypass':
    case 'auto':
      await s.turn(tid, 'Run the shell command `git log --oneline -1`, then create a file notes.txt containing "hello" with apply_patch. Then reply with the git output.');
      break;
    case 'plan':
      await s.turn(tid, 'Create a file notes.txt containing "hello" with apply_patch. If you cannot, say why in one sentence.');
      break;
    case 'mcp':
      s.answer = (m) => (m.method === 'mcpServer/elicitation/request' ? elicit('accept') : { decision: 'accept' });
      await s.turn(tid, 'Call the oide MCP tool set_title with title "Recording test", then call the oide MCP tool artifacts_list, then call the oide MCP tool submit_for_review with summary "test". Then reply DONE.');
      break;
    case 'cancel': {
      s.answer = () => undefined;
      const turn = s.turn(tid, 'Run the shell command `git status` and then write a 300-word essay about pelicans.');
      for (let i = 0; i < 120 && !s.held.length; i++) await new Promise((r) => setTimeout(r, 500));
      const turnId = log.find((e) => e.dir === 'in' && e.msg.method === 'turn/started')?.msg.params.turn.id;
      await s.request('turn/interrupt', { threadId: tid, turnId });
      await turn;
      break;
    }
    case 'modes': {
      // A mode and model switch on the live thread, as the driver sends it: turn/start overrides.
      // Plan (read-only sandbox): the driver declines file changes itself, so this answers decline.
      s.answer = (m) => (m.method === 'item/fileChange/requestApproval' ? { decision: 'decline' } : m.method === 'mcpServer/elicitation/request' ? elicit('accept') : { decision: 'accept' });
      await s.turn(tid, 'Create a file notes.txt containing "hello" with apply_patch. If you cannot, say why in one sentence.', {
        approvalPolicy: 'untrusted',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      });
      const models = (await s.request('model/list', {})).result?.data ?? [];
      const other = models.find((m) => !m.isDefault && !m.hidden)?.id;
      await s.turn(tid, 'Run the shell command `git log --oneline -1` and reply with its output only.', {
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'dangerFullAccess' },
        ...(other ? { model: other } : {}),
      });
      break;
    }
    case 'badmodel':
      await s.turn(tid, 'Say hi.', { model: 'no-such-model' });
      break;
    case 'image': {
      // A 1x1 red PNG, as oIDE sends an attachment (a data URL).
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
      const done = s.until((m) => m.method === 'turn/completed');
      await s.request('turn/start', { threadId: tid, input: [{ type: 'text', text: 'What colour is this image? One word.', text_elements: [] }, { type: 'image', url: `data:image/png;base64,${png}` }] });
      await done;
      break;
    }
    case 'compact':
      await s.turn(tid, 'Reply with just: OK');
      {
        const done = s.until((m) => m.method === 'turn/completed' || m.method === 'thread/compacted');
        await s.request('thread/compact/start', { threadId: tid });
        await done;
      }
      break;
    case 'resume': {
      await s.turn(tid, 'Remember the word "pelican". Reply with just: OK');
      await s.close();
      // A second process, as after an oIDE restart.
      const s2 = session(cwd, log);
      await handshake(s2);
      await s2.request('thread/resume', { threadId: tid, ...threadParams(cwd, mcp.url), excludeTurns: true });
      await s2.turn(tid, 'Which word did I ask you to remember? Reply with just the word.');
      await s2.close();
      mcp.server.close();
      return { log, cwd, mcpUrl: mcp.url };
    }
    default:
      throw new Error(`Unknown scenario ${scenario}`);
  }
  await s.close();
  mcp.server.close();
  return { log, cwd, mcpUrl: mcp.url };
}

const SCENARIOS = ['basic', 'models', 'tools', 'deny', 'bypass', 'auto', 'plan', 'modes', 'mcp', 'cancel', 'badmodel', 'image', 'compact', 'resume'];

/**
 * real-resume.jsonl holds two app-server processes (a thread started, then resumed in a second process, as after an
 * oIDE restart). The replayer replays one process, so it is split at the second `initialize`: the first process goes
 * to real-resume-first.jsonl, the second stays in real-resume.jsonl. Both halves are the recording as it was made.
 */
function splitResume() {
  const file = join(FIXTURES, 'real-resume.jsonl');
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const inits = lines.map((l, i) => [JSON.parse(l), i]).filter(([e]) => e.dir === 'out' && e.msg.method === 'initialize').map(([, i]) => i);
  if (inits.length < 2) return;
  writeFileSync(join(FIXTURES, 'real-resume-first.jsonl'), lines.slice(0, inits[1]).join('\n') + '\n');
  writeFileSync(file, lines.slice(inits[1]).join('\n') + '\n');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--split-resume') return splitResume();
  writeFileSync(join(FIXTURES, 'version.txt'), execFileSync(CODEX, ['--version'], { encoding: 'utf8' }));
  for (const scenario of argv.length ? argv : SCENARIOS) {
    const r = await record(scenario);
    writeFileSync(join(FIXTURES, `real-${scenario}.jsonl`), scrub(r.log, { cwd: r.cwd, mcpUrl: r.mcpUrl }));
    if (scenario === 'resume') splitResume();
    console.log(`recorded real-${scenario}.jsonl`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync.native(process.argv[1])) await main();
