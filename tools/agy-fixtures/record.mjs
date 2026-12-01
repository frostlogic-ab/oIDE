#!/usr/bin/env node
// Records real Antigravity `agy acp` sessions as fixtures (ADR 0030). Uses the user's own signed-in
// agy and their Antigravity quota, so it is run by hand, never on CI:
//
//   node tools/agy-fixtures/record.mjs [scenario ...]        (default: every scenario)
//   node tools/agy-fixtures/record.mjs --scrub <raw.jsonl> <name>   (scrub a raw recording made by hand,
//     for example `session/resume` of an earlier session in a second process: real-resume.jsonl, or
//     `session/load` of a session an oIDE agent ran: real-load-subagents.jsonl)
//   node tools/agy-fixtures/record.mjs --assemble-wake   (real-wake.jsonl, see assembleWake)
//
// AGY_MODEL=<slug> picks the model (one whose quota is not used up). `quota` records agy's notice
// only while the quota is used up; with quota left, `subagent` and `search` record those tools.
//
// Every JSON-RPC line in both directions goes to fixtures/real-<scenario>.jsonl as
// {dir: 'out'|'in'|'mcp', msg}, after scrubbing: the scratch repo path, the home folder, the MCP URL
// and secret become placeholders (<CWD>, <HOME>, <MCP_URL>, <MCP_SECRET>) that the replayer
// (bin/agy-replay.mjs) fills in again. stderr and timing are dropped.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, 'fixtures');
const AGY = process.env.AGY ?? (process.platform === 'win32' ? join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe') : 'agy');
const SECRET = 'rec-secret';

/** Replace every occurrence of `from` in the strings of `v` (deep). */
function replaceDeep(v, pairs) {
  if (typeof v === 'string') return pairs.reduce((s, [a, b]) => (a ? s.split(a).join(b) : s), v);
  if (Array.isArray(v)) return v.map((x) => replaceDeep(x, pairs));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replaceDeep(x, pairs)]));
  return v;
}

export function scrub(entries, { cwd, mcpUrl, home = homedir() }) {
  const fwd = (p) => p.replace(/\\/g, '/');
  const pairs = [
    ['/' + fwd(cwd), '<CWD_URL>'],
    [fwd(cwd), '<CWD_FWD>'],
    [cwd, '<CWD>'],
    ...(mcpUrl ? [[mcpUrl, '<MCP_URL>']] : []),
    [SECRET, '<MCP_SECRET>'],
    [fwd(home), '<HOME_FWD>'],
    [home, '<HOME>'],
  ];
  const out = [];
  for (const e of entries) {
    if (e.dir === 'in' || e.dir === 'out') out.push({ dir: e.dir, msg: replaceDeep(e.msg, pairs) });
    // The agent's calls to oIDE's MCP server: only tool calls matter for the replay.
    else if (e.dir === 'mcp-http' && e.msg?.body?.method === 'tools/call') out.push({ dir: 'mcp', msg: replaceDeep(e.msg.body.params, pairs) });
  }
  const text = out.map((e) => JSON.stringify(e)).join('\n') + '\n';
  const user = home.split(/[\\/]/).pop();
  if (user && user.length > 2 && text.includes(user)) throw new Error(`The scrubbed recording still contains the user name "${user}"`);
  return text;
}

async function record(scenario) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'agy-rec-')));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(join(cwd, 'README.md'), '# scratch\n');
  execFileSync('git', ['add', '.'], { cwd });
  execFileSync('git', ['-c', 'user.name=rec', '-c', 'user.email=rec@example.invalid', 'commit', '-qm', 'init'], { cwd });
  const log = [];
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
        return reply({ tools: [
          { name: 'submit_for_review', description: 'Submit your work for review.', inputSchema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
          { name: 'set_title', description: 'Name your task.', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
        ] });
      if (parsed.method === 'tools/call') return reply({ content: [{ type: 'text', text: '{"ok":true}' }] });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: 'Method not found' } }));
    });
  });
  await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
  const mcpUrl = `http://127.0.0.1:${mcp.address().port}/mcp/agent-1`;
  const extra = scenario === 'bypass' ? ['--dangerously-skip-permissions'] : [];
  const child = spawn(AGY, ['acp', ...extra], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let id = 0;
  let rest = '';
  const pending = new Map();
  let policy = 'allow_once';
  let held;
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
      if (m.id !== undefined && !m.method && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
      else if (m.method === 'session/request_permission') {
        if (policy === 'hold') held = m;
        else send({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: (m.params.options.find((o) => o.kind === policy) ?? m.params.options[0]).optionId } } });
      } else if (m.id !== undefined && m.method) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
    }
  });
  const send = (m) => (log.push({ dir: 'out', msg: m }), child.stdin.write(JSON.stringify(m) + '\n'));
  const request = (method, params) => new Promise((resolve) => { const rid = ++id; pending.set(rid, resolve); send({ jsonrpc: '2.0', id: rid, method, params }); });
  const prompt = (sid, text) => request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text }] });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const mcpServers = [{ type: 'http', name: 'oide', url: mcpUrl, headers: [{ name: 'X-Oide-Secret', value: SECRET }] }];

  await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'oide', version: '1' } });
  const meta = { _meta: { antigravity: { systemPrompt: { append: 'You are running inside oIDE. When done, call mcp_oide_submit_for_review.' } } } };
  const s = await request('session/new', { cwd, mcpServers, ...meta });
  const sid = s.result.sessionId;
  // AGY_MODEL picks the model for a scenario (one whose quota is not used up).
  if (process.env.AGY_MODEL && scenario !== 'badmodel') await request('session/set_model', { sessionId: sid, modelId: process.env.AGY_MODEL });
  switch (scenario) {
    case 'basic':
      await prompt(sid, 'Remember the word "pelican". Reply with just: OK');
      await prompt(sid, 'Say hello in exactly three words.');
      break;
    case 'tools':
      await prompt(sid, 'Do these steps in order: 1) list the files in the current folder; 2) read README.md; 3) run the shell command `git status`; 4) create a file notes.txt containing "hello"; 5) edit README.md to add a line "edited". Make a short todo plan first. Then reply DONE.');
      break;
    case 'deny':
      policy = 'reject_once';
      await prompt(sid, 'Run the shell command `git log --oneline -1` and tell me the output. If you cannot, say why.');
      break;
    case 'bypass':
      await prompt(sid, 'Run the shell command `git log --oneline -1` and tell me the output.');
      break;
    case 'mcp':
      await prompt(sid, 'Call the oide MCP tool set_title with title "Recording test", then call the oide MCP tool submit_for_review with summary "test". Then reply DONE.');
      break;
    case 'cancel': {
      policy = 'hold';
      const p = prompt(sid, 'Run the shell command `git status` and then write a 300-word essay about pelicans.');
      for (let i = 0; i < 120 && !held; i++) await wait(500);
      send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: sid } });
      if (held) send({ jsonrpc: '2.0', id: held.id, result: { outcome: { outcome: 'cancelled' } } });
      await p;
      break;
    }
    case 'modes':
      await request('session/set_mode', { sessionId: sid, modeId: 'plan' });
      await request('session/set_model', { sessionId: sid, modelId: 'gemini-3.8-flash-low' });
      await prompt(sid, 'Which mode are you in? One sentence.');
      break;
    case 'badmodel':
      await request('session/set_model', { sessionId: sid, modelId: 'no-such-model' });
      await prompt(sid, 'Say hi.');
      break;
    case 'subagent':
      await prompt(sid, 'Use your invoke_subagent tool to hand this task to a subagent: "List the files in the current folder, read README.md and run `git status`, then report what you found." Wait for its result, then reply with one sentence summarising it.');
      break;
    case 'search':
      await prompt(sid, 'Without using the shell, use your own file tools to: list the directory contents; find files whose name ends in .md; search all files for the text "scratch". Then reply DONE.');
      break;
    case 'quota':
      // Recorded while the quota was used up: agy answers every prompt with its quota notice.
      await prompt(sid, '/credits');
      await prompt(sid, '/usage');
      break;
    default:
      throw new Error(`Unknown scenario ${scenario}`);
  }
  await wait(1000);
  child.stdin.end();
  await Promise.race([new Promise((r) => child.on('exit', r)), wait(5000)]);
  mcp.close();
  return { log, cwd, mcpUrl };
}

const SCENARIOS = ['basic', 'tools', 'deny', 'bypass', 'mcp', 'cancel', 'modes', 'badmodel', 'subagent', 'search', 'quota'];

const readFixture = (name) => readFileSync(join(FIXTURES, `real-${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

/**
 * real-wake.jsonl: the turn an oIDE agent ran live on agy 1.5.20. The lead called invoke_subagent three
 * times, wrote its text and agy's quota notice, the prompt ended, and then agy sent two more quota
 * notices with no prompt open: it woke the lead when the subagents reported back. oIDE kept that
 * session's events but not its raw lines, so this joins two real recordings in the order oIDE received
 * them: the handshake and prompt response of real-quota.jsonl, and the session's own updates from
 * real-load-subagents.jsonl (`session/load` replays them as agy sent them). Nothing is written by hand.
 */
function assembleWake() {
  const quota = readFixture('quota');
  const load = readFixture('load-subagents');
  const sid = quota.find((e) => e.dir === 'in' && e.msg.result?.sessionId).msg.result.sessionId;
  const loaded = load.findIndex((e) => e.dir === 'in' && e.msg.result?.sessionId);
  const updates = load.slice(0, loaded).filter((e) => e.dir === 'in' && e.msg.method === 'session/update');
  const first = updates.findIndex((e) => e.msg.params.update.name === 'invoke_subagent');
  const fromSubagents = updates.slice(first).map((e) => ({ dir: 'in', msg: { ...e.msg, params: { ...e.msg.params, sessionId: sid } } }));
  const isQuota = (e) => /quota reached/.test(e.msg.params.update.content?.text ?? '');
  const firstQuota = fromSubagents.findIndex(isQuota);
  const inTurn = fromSubagents.slice(0, firstQuota + 1);
  const afterTurn = fromSubagents.slice(firstQuota + 1);
  if (!afterTurn.length || !afterTurn.every(isQuota)) throw new Error('real-load-subagents.jsonl does not end with the notices agy sent after the turn');
  const prompt = quota.findIndex((e) => e.dir === 'out' && e.msg.method === 'session/prompt');
  const result = quota.findIndex((e, i) => i > prompt && e.dir === 'in' && e.msg.result?.stopReason);
  const out = [
    ...quota.slice(0, prompt + 1),
    // What agy sent during the turn besides its message (none for real-quota's prompt, kept if a re-recording has some).
    ...quota.slice(prompt + 1, result).filter((e) => e.msg.params?.update?.sessionUpdate !== 'agent_message_chunk'),
    ...inTurn,
    quota[result],
    ...afterTurn,
  ];
  writeFileSync(join(FIXTURES, 'real-wake.jsonl'), out.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--assemble-wake') return assembleWake();
  if (argv[0] === '--scrub') {
    const [, raw, name] = argv;
    const entries = readFileSync(raw, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const first = entries.find((e) => e.dir === 'out' && (e.msg.method === 'session/new' || e.msg.method === 'session/resume' || e.msg.method === 'session/load'));
    const cwd = first.msg.params.cwd;
    const mcpUrl = first.msg.params.mcpServers?.[0]?.url;
    writeFileSync(join(FIXTURES, `real-${name}.jsonl`), scrub(entries, { cwd, mcpUrl }));
    return;
  }
  writeFileSync(join(FIXTURES, 'version.txt'), execFileSync(AGY, ['--version'], { encoding: 'utf8' }));
  writeFileSync(join(FIXTURES, 'models.txt'), execFileSync(AGY, ['models'], { encoding: 'utf8' }));
  for (const scenario of argv.length ? argv : SCENARIOS) {
    const r = await record(scenario);
    writeFileSync(join(FIXTURES, `real-${scenario}.jsonl`), scrub(r.log, { cwd: r.cwd, mcpUrl: r.mcpUrl }));
    console.log(`recorded real-${scenario}.jsonl`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync.native(process.argv[1])) await main();
