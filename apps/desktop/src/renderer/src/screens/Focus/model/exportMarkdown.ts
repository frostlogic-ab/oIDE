/**
 * Pure transcript → Markdown export for Focus › More actions › Copy transcript as Markdown.
 * It reads the same rows the transcript draws (`buildRows`), so hidden or internal events
 * (init, usage, status, permission prompts, partial deltas, thinking) stay out, and only the lead's
 * own events are exported (a subagent shows as one line, its report is not repeated).
 */
import type { AgentEvent } from '@oide/protocol';
import { buildRows, clip, eventsFor, toolCommand, toolLineLabel, type ToolLine, type TranscriptRow } from './transcript';

export interface ExportMeta {
  title: string;
  project: string;
  branch?: string;
  model: string;
  /** Older messages were left out: the export holds only the newest this-many events. */
  truncatedTo?: number;
}

/** "45s", "2m 13s", "1h 05m". */
function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Prefix every line so a multi-line message stays inside one block quote. */
const quote = (text: string): string =>
  text
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');

/**
 * One tool line as a list item of the tools block quote. A command (Bash, PowerShell, agy's
 * run_command) is written in full in a fence under the item, not as the 120-character label.
 */
function toolLineToMarkdown(l: ToolLine): string {
  const failed = l.calls.some((c) => c.result?.isError) ? ' (failed)' : '';
  const call = l.calls.length === 1 ? l.calls[0]! : undefined;
  const command = call ? toolCommand(call.name, call.input) : undefined;
  if (!call || command === undefined) return `> - Tool: ${toolLineLabel(l)}${failed}`;
  const lines = command.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  // Longer than any backtick run in the command, so the command cannot close its own fence.
  const fence = '`'.repeat(Math.max(3, ...(command.match(/`+/g) ?? []).map((run) => run.length + 1)));
  const lang = call.name === 'PowerShell' ? 'powershell' : 'sh';
  return [`> - Tool: ${call.name === 'run_command' ? 'Run' : call.name}${failed}`, '>', `>   ${fence}${lang}`, ...lines.map((x) => `>   ${x}`.trimEnd()), `>   ${fence}`].join('\n');
}

/** One transcript row as Markdown (what Copy transcript as Markdown writes for it); null for rows it leaves out. */
export function rowToMarkdown(row: TranscriptRow): string | null {
  switch (row.kind) {
    case 'user': {
      const who = row.origin === 'oide' ? 'oIDE' : 'You';
      const n = row.attachments?.length ?? 0;
      const extra = n ? `\n\n_${n} ${n === 1 ? 'attachment' : 'attachments'}_` : '';
      return `**${who}:**\n\n${row.text.trim()}${extra}`;
    }
    case 'assistant':
      return row.text.trim();
    case 'tools':
      // A list, so consecutive tool lines stay separate lines instead of folding into one paragraph.
      return row.lines.map(toolLineToMarkdown).join('\n');
    case 'subagent':
      return `> Subagent: ${clip(row.description, 160)}${row.subagentType ? ` (${row.subagentType})` : ''}`;
    case 'result': {
      if (row.isError) return quote(`**Error:** ${(row.text?.trim() || row.subtype).trim()}`);
      if (row.localCommand) return row.text?.trim() ? `_${row.localCommand}: ${clip(row.text, 200)}_` : null;
      const parts = ['Turn finished'];
      if (row.numTurns) parts.push(`${row.numTurns} ${row.numTurns === 1 ? 'turn' : 'turns'}`);
      if (row.durationMs) parts.push(duration(row.durationMs));
      return `_${parts.join(' · ')}_`;
    }
    case 'error':
      return quote(`**Error:** ${row.message.trim()}`);
    case 'rate-limit':
      return quote(`**Rate limited:** ${row.message.trim()}`);
    case 'review':
      return quote(`**Submitted for review:** ${row.summary.trim()}`);
    case 'notice':
      return `_${row.text.trim()}_`;
    case 'oide-notice':
      return `**oIDE:**

${row.text.trim()}`;
    case 'thinking':
      return null;
  }
}

/** The whole transcript as Markdown: a header (title, project, branch, model), then one block per row. */
export function exportMarkdown(events: readonly AgentEvent[], meta: ExportMeta): string {
  const lead = eventsFor([...events].sort((a, b) => a.seq - b.seq));
  const head = [`# ${meta.title.replace(/\s+/g, ' ').trim()}`, '', `- Project: ${meta.project}`, ...(meta.branch ? [`- Branch: \`${meta.branch}\``] : []), `- Model: ${meta.model}`];
  const note = meta.truncatedTo === undefined ? [] : [`_Older messages left out (only the newest ${meta.truncatedTo} events)_`];
  const blocks = buildRows(lead)
    .map(rowToMarkdown)
    .filter((b): b is string => !!b);
  return `${[head.join('\n'), ...note, ...blocks].join('\n\n')}\n`;
}
