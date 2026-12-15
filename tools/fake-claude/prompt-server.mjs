#!/usr/bin/env node
// prompt-server.mjs: a stand-in for oIDE's MCP server in the Auto-mode recordings (record.mjs --auto).
// A stdio MCP server (newline-delimited JSON-RPC) named `oide` in the session's --mcp-config, so the
// CLI's `--permission-prompt-tool mcp__oide__permission_prompt` resolves exactly as it does for an oIDE
// agent. It offers that one tool, appends every call it receives (and its answer) to the log file named
// in argv[2], and always answers deny, so nothing the recording asks for can run through it.
//
//   node tools/fake-claude/prompt-server.mjs <log.jsonl>
import { appendFileSync, readFileSync } from 'node:fs';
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

function serve(log) {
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
      send({ id: m.id, result: { tools: [TOOL] } });
    } else if (m.method === 'tools/call' && m.params?.name === 'permission_prompt') {
      const reply = { behavior: 'deny', message: DENY_MESSAGE };
      note({ call: 'permission_prompt', args: m.params.arguments, meta: m.params._meta });
      note({ reply });
      send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(reply) }] } });
    } else if (m.method === 'ping') {
      send({ id: m.id, result: {} });
    } else {
      send({ id: m.id, error: { code: -32601, message: `Unknown method ${m.method}` } });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) serve(process.argv[2]);
