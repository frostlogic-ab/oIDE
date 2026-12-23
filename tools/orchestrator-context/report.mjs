#!/usr/bin/env node
// Prints what fills the orchestrator's context, per source (docs/wiki/pages/orchestrator.md › What fills its context).
//
//   node tools/orchestrator-context/report.mjs --db <path to oide.db> [--agent <id>] [--json]
//
// Without --agent: the newest orchestrator. The database is opened read-only, so oIDE may be running. The output holds
// numbers, tool names and command names only: never message text, a title or a tool's input.
import '../marketplace-index/register-ts.mjs';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const { contextReport } = await import('../../packages/agent-core/src/context-report.ts');
const { AgentEvent } = await import('../../packages/protocol/src/index.ts');

const USAGE = 'Usage: node tools/orchestrator-context/report.mjs --db <path to oide.db> [--agent <id>] [--json]';

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** The agent's stored events, oldest first. Never through the store's own open, which migrates the database. */
function readEvents(file, agent) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const id = agent ?? db.prepare("SELECT id FROM agents WHERE json_extract(spec, '$.kind') = 'orchestrator' ORDER BY created_at DESC LIMIT 1").get()?.id;
    if (id === undefined) return undefined;
    const events = [];
    let unreadable = 0;
    for (const row of db.prepare('SELECT data FROM events WHERE agent_id = ? ORDER BY seq').iterate(id)) {
      const parsed = AgentEvent.safeParse(JSON.parse(row.data));
      if (parsed.success) events.push(parsed.data);
      else unreadable++;
    }
    const compacted = db.prepare('SELECT COUNT(*) AS n FROM event_summaries WHERE agent_id = ?').get(id).n > 0;
    return { events, unreadable, compacted };
  } finally {
    db.close();
  }
}

const n = (value) => Math.round(value).toLocaleString('en-US');
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '0%');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** The report as markdown, ready for the wiki. */
function markdown(r) {
  const g = r.growth;
  const growth = [
    ["The person's words", g.person],
    ['Notices', g.notices],
    ['Replies', g.replies],
    ['Thinking', g.thinking],
    ["oIDE's other lines", g.other],
    ...Object.entries(g.tools).map(([name, s]) => [`Tool \`${name}\``, s]),
  ].filter(([, s]) => s.count);
  const growthRows = growth.map(([label, s]) => [label, n(s.count), n(s.tokens), percent(s.tokens, g.total)]);
  if (g.unknown) growthRows.push(['Unknown', '', n(g.unknown), percent(g.unknown, g.total)]);
  const turns = r.turns.person + r.turns.notice + r.turns.other;
  const messages = r.messages.person + r.messages.notice + r.messages.other;
  const parts = [
    `From ${new Date(r.from).toISOString()} to ${new Date(r.to).toISOString()}`,
    table(
      ['Measure', 'Value'],
      [
        ['Context at the start', n(r.context.start)],
        ['Context at the end', n(r.context.end)],
        ['Context at its peak', n(r.context.peak)],
        ['Model calls', n(r.calls)],
        ['Tokens read from the cache', n(r.tokens.cacheRead)],
        ['Tokens written to the cache', n(r.tokens.cacheWritten)],
        ['Input tokens outside the cache', n(r.tokens.input)],
        ['Output tokens', n(r.tokens.output)],
        ['Messages in (person / notice / other)', `${n(messages)} (${n(r.messages.person)} / ${n(r.messages.notice)} / ${n(r.messages.other)})`],
        ['Turns started (person / notice / other)', `${n(turns)} (${n(r.turns.person)} / ${n(r.turns.notice)} / ${n(r.turns.other)})`],
        ['Notice turns that ended in the quiet reply', `${n(r.quietNoticeTurns)} (${percent(r.quietNoticeTurns, r.turns.notice)})`],
        ['Compactions', n(r.compactions)],
        ['Sessions renewed', n(r.renewals)],
        ['Full cache rewrites', `${n(r.cacheRewrites.length)} (${n(r.cacheRewrites.reduce((sum, c) => sum + c.written, 0))} tokens)`],
      ],
    ),
    `Growth per source: ${n(g.total)} tokens. ${g.note}`,
    table(['Source', 'Count', 'Tokens (estimate)', 'Share'], growthRows),
  ];
  const commands = Object.entries(g.commands);
  if (commands.length) {
    parts.push('Commands run with `oide_invoke` (already counted in its row above, also an estimate):', table(['Command', 'Calls', 'Tokens (estimate)', 'Share'], commands.map(([name, s]) => [`\`${name}\``, n(s.count), n(s.tokens), percent(s.tokens, g.total)])));
  }
  if (r.largestSteps.length) {
    parts.push('Largest single steps (the tokens are measured, the source is the largest share by the estimate):', table(['Call', 'Tokens', 'Mostly'], r.largestSteps.map((s) => [n(s.call), n(s.tokens), s.sources[0] ? `${s.sources[0].source} (${percent(s.sources[0].tokens, s.tokens)})` : 'unknown'])));
  }
  if (r.cacheRewrites.length) {
    parts.push('Full cache rewrites (the cache was cold, so one call wrote the context again):', table(['Call', 'Tokens written', 'Minutes since the call before'], r.cacheRewrites.map((c) => [n(c.call), n(c.written), n(c.idleMs / 60_000)])));
  }
  return parts.join('\n\n');
}

let args;
try {
  args = parseArgs({ options: { db: { type: 'string' }, agent: { type: 'string' }, json: { type: 'boolean', default: false } } }).values;
} catch {
  fail(USAGE);
}
if (!args.db) fail(USAGE);
if (!existsSync(args.db)) fail('No database at the path given with --db.');
const read = readEvents(args.db, args.agent);
if (!read?.events.length) fail(args.agent ? 'This agent has no stored events in this database.' : 'No orchestrator with stored events in this database.');
const report = contextReport(read.events);
if (args.json) console.log(JSON.stringify({ ...report, unreadableEvents: read.unreadable, olderEventsRemoved: read.compacted }, null, 2));
else {
  console.log(markdown(report));
  if (read.unreadable) console.log(`\n${n(read.unreadable)} stored events could not be read and are not counted.`);
  if (read.compacted) console.log('\nThe 30-day retention removed old events (of an orchestrator only bookkeeping, such as usage), so the start is not the first call, and messages and turns may go back further than calls and tokens.');
}
