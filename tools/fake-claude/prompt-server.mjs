#!/usr/bin/env node
// prompt-server.mjs: a stand-in for oIDE's MCP server in the Auto-mode recordings (record.mjs --auto).
// A stdio MCP server (newline-delimited JSON-RPC) named `oide` in the session's --mcp-config, so the
// CLI's `--permission-prompt-tool mcp__oide__permission_prompt` resolves exactly as it does for an oIDE
// agent. It offers that one tool, appends every call it receives (and its answer) to the log file named
// in argv[2], and always answers deny, so nothing the recording asks for can run through it.
// With `--board` (the planner recording, record.mjs --planner) it also offers `board_read` (a fixed
// one-column board) and `board_update`, which changes nothing and logs the call, and its prompt allows
// `mcp__oide__board_update` as oIDE allows a planner's update of its own board in Auto: so a call that
// reaches board_update shows up in the log, whoever made it.
// With `--web` (the research recording, record.mjs --research) its prompt allows WebSearch and WebFetch, as
// oIDE's supervisor does for a research agent in Edit automatically and Auto (researchWebRead), and denies the rest.
// It then also offers `vault_list`, `web_capture` and `web_read`, which only answer a fixed text and log the call: so a subagent that
// reaches one shows up in the log.
// `serveUnanswered` (the unanswered-prompt recording, record.mjs --unanswered) runs inside the recorder instead: an
// HTTP server like oIDE's own (JSON responses, no session) that leaves a call open and logs how it ended.
//
//   node tools/fake-claude/prompt-server.mjs <log.jsonl> [--board] [--web]
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const DENY_MESSAGE = 'Denied by the recording prompt server';

/**
 * The lines this server appended to its own log. record.mjs reads them through this, so record.mjs itself
 * reads no file at all (tools/fake-claude/test/record.test.ts). This is the only file read here.
 */
export function readPromptLog(logFile) {
  return readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
}

const TOOL = {
  name: 'permission_prompt',
  description: 'Ask the user whether a tool may run.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

export const BOARD = { id: 'board-1', title: 'Backlog', columns: [{ id: 'proposed', name: 'Proposed' }], cards: [] };
const BOARD_TOOLS = [
  { name: 'board_read', description: 'Read the oIDE kanban board.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, cardId: { type: 'string' } }, required: ['id'] } },
  { name: 'board_update', description: 'Change the oIDE kanban board with a list of operations.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, ops: { type: 'array', items: { type: 'object' } } }, required: ['id', 'ops'] } },
];

const WEB_TOOLS = new Set(['WebSearch', 'WebFetch', 'mcp__oide__web_capture', 'mcp__oide__web_read']);
const RESEARCH_TOOLS = [
  { name: 'vault_list', description: "List the names of the entries in oIDE's Vault.", inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'web_capture', description: 'Open a public web page as a person sees it.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, annotations: { readOnlyHint: true } },
  { name: 'web_read', description: 'Read a public web page word for word.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, annotations: { readOnlyHint: true } },
];

function serve(log, board = false, web = false) {
  const note = (o) => {
    if (log) appendFileSync(log, `${JSON.stringify(o)}\n`);
  };
  const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
  createInterface({ input: process.stdin }).on('line', (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id === undefined) return; // notifications
    if (m.method === 'initialize') {
      send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'oide', version: '0.0.0-recording' } } });
    } else if (m.method === 'tools/list') {
      send({ id: m.id, result: { tools: [TOOL, ...(board ? BOARD_TOOLS : []), ...(web ? RESEARCH_TOOLS : [])] } });
    } else if (m.method === 'tools/call' && m.params?.name === 'permission_prompt') {
      const args = m.params.arguments ?? {};
      const allow = (board && args.tool_name === 'mcp__oide__board_update') || (web && WEB_TOOLS.has(args.tool_name));
      const reply = allow ? { behavior: 'allow', updatedInput: args.input ?? {} } : { behavior: 'deny', message: DENY_MESSAGE };
      note({ call: 'permission_prompt', args, meta: m.params._meta });
      note({ reply });
      send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(reply) }] } });
    } else if (board && m.method === 'tools/call' && m.params?.name === 'board_read') {
      note({ call: 'board_read', args: m.params.arguments, meta: m.params._meta });
      send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(BOARD) }] } });
    } else if (board && m.method === 'tools/call' && m.params?.name === 'board_update') {
      note({ call: 'board_update', args: m.params.arguments, meta: m.params._meta });
      send({ id: m.id, result: { content: [{ type: 'text', text: 'Recorded (the recording board changes nothing).' }] } });
    } else if (web && m.method === 'tools/call' && RESEARCH_TOOLS.some((t) => t.name === m.params?.name)) {
      note({ call: m.params.name, args: m.params.arguments, meta: m.params._meta });
      send({ id: m.id, result: { content: [{ type: 'text', text: `Recorded (${m.params.name} of the recording server does nothing).` }] } });
    } else if (m.method === 'ping') {
      send({ id: m.id, result: {} });
    } else {
      send({ id: m.id, error: { code: -32601, message: `Unknown method ${m.method}` } });
    }
  });
}

/** A tool the recording pre-allows, so its own call stays open (as `oide_invoke` does while oIDE asks the person). */
export const HOLD_TOOL = { name: 'hold_open', description: 'Ask the user to confirm a step. Returns their answer.', inputSchema: { type: 'object', properties: { step: { type: 'string' } }, required: ['step'] } };

/**
 * An MCP server over HTTP on 127.0.0.1 that answers everything but `permission_prompt` and `hold_open`: those stay
 * open, with no byte sent, until the CLI drops them or `holdMs` passes (then a deny, so the session can end).
 * Every step goes to the log with `atMs`, the time since the held call came in.
 */
export async function serveUnanswered(log, holdMs) {
  let start;
  const note = (o) => appendFileSync(log, `${JSON.stringify({ ...(start ? { atMs: Date.now() - start } : {}), ...o })}\n`);
  const http = createServer((req, res) => {
    // The CLI's optional event stream: open and silent, as oIDE's is.
    if (req.method === 'GET') return void res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }).flushHeaders();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let m;
      try {
        m = JSON.parse(body);
      } catch {
        return void res.writeHead(400).end();
      }
      const reply = (o) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...o }));
      if (m.id === undefined) {
        if (m.method === 'notifications/cancelled') note({ notification: m.method, params: m.params });
        return void res.writeHead(202).end();
      }
      if (m.method === 'initialize') return reply({ result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'oide', version: '0.0.0-recording' } } });
      if (m.method === 'tools/list') return reply({ result: { tools: [TOOL, HOLD_TOOL] } });
      if (m.method === 'ping') return reply({ result: {} });
      if (m.method !== 'tools/call') return reply({ error: { code: -32601, message: `Unknown method ${m.method}` } });
      start ??= Date.now();
      note({ call: m.params?.name, id: m.id, args: m.params?.arguments, meta: m.params?._meta });
      const timer = setTimeout(() => {
        note({ id: m.id, end: 'still waiting' });
        reply({ result: { content: [{ type: 'text', text: JSON.stringify({ behavior: 'deny', message: DENY_MESSAGE }) }] } });
      }, holdMs);
      res.on('close', () => {
        clearTimeout(timer);
        if (!res.writableFinished) note({ id: m.id, end: 'connection closed' });
      });
    });
  });
  http.keepAliveTimeout = 0; // as oIDE's server
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    close: () => {
      http.closeAllConnections();
      http.close();
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) serve(process.argv[2], process.argv.includes('--board'), process.argv.includes('--web'));
