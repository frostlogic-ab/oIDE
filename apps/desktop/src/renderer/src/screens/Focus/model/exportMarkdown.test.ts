import { describe, expect, it } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';
import { exportMarkdown } from './exportMarkdown';

const mk = (drafts: Array<AgentEventDraft>): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1000 + i }));
const meta = { title: 'Fix the  parser', project: 'oide', branch: 'oide/fix-parser', model: 'opus' };

describe('exportMarkdown', () => {
  it('writes a header with title, project, branch and model', () => {
    const md = exportMarkdown([], meta);
    expect(md).toBe('# Fix the parser\n\n- Project: oide\n- Branch: `oide/fix-parser`\n- Model: opus\n');
    expect(exportMarkdown([], { ...meta, branch: undefined })).not.toMatch(/Branch/);
  });

  it('maps user and assistant text, tool lines and the end of a turn', () => {
    const md = exportMarkdown(
      mk([
        { type: 'init', sessionId: 's', model: 'opus', cwd: '/w', tools: [], mcpServers: [] },
        { type: 'user-text', text: 'Fix the bug' },
        { type: 'thinking', text: 'secret plan' },
        { type: 'partial', kind: 'text', delta: 'partialdelta' },
        { type: 'assistant-text', text: 'Looking at it.' },
        { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'a.ts' } },
        { type: 'tool-use', toolUseId: 't2', name: 'Bash', input: { command: 'npm test' } },
        { type: 'tool-result', toolUseId: 't2', isError: true, content: 'boom' },
        { type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 } },
        { type: 'status', status: 'running' },
        { type: 'result', subtype: 'success', isError: false, numTurns: 3, durationMs: 133_000 },
      ]),
      meta,
    );
    expect(md).toContain('**You:**\n\nFix the bug');
    expect(md).toContain('\n\nLooking at it.\n\n');
    expect(md).toContain('> - Tool: Read a.ts\n> - Tool: Bash npm test (failed)');
    expect(md).toContain('_Turn finished · 3 turns · 2m 13s_');
    expect(md).not.toMatch(/secret plan|partialdelta|boom/);
  });

  it('keeps only lead events and orders them by seq', () => {
    const events = mk([
      { type: 'assistant-text', text: 'second' },
      { type: 'assistant-text', text: 'from a subagent', parentToolUseId: 'task-1' },
      { type: 'assistant-text', text: 'first' },
    ]).map((e, i) => ({ ...e, seq: [2, 1, 0][i]! }));
    const md = exportMarkdown(events, meta);
    expect(md).not.toContain('from a subagent');
    expect(md.indexOf('first')).toBeLessThan(md.indexOf('second'));
  });

  it('shows errors and rate limits as block-quote callouts and a subagent as one line', () => {
    const md = exportMarkdown(
      mk([
        { type: 'tool-use', toolUseId: 'ta', name: 'Task', input: { description: 'Write tests', prompt: 'long prompt', subagent_type: 'general' } },
        { type: 'tool-result', toolUseId: 'ta', isError: false, content: 'a long report' },
        { type: 'error', message: 'Spawn failed\nsecond line' },
        { type: 'rate-limit', message: 'Limit reached' },
        { type: 'result', subtype: 'error_during_execution', isError: true, text: 'It broke' },
      ]),
      meta,
    );
    expect(md).toContain('> Subagent: Write tests (general)');
    expect(md).not.toContain('a long report');
    expect(md).toContain('> **Error:** Spawn failed\n> second line');
    expect(md).toContain('> **Rate limited:** Limit reached');
    expect(md).toContain('> **Error:** It broke');
  });

  it('says when older messages were left out', () => {
    const md = exportMarkdown(mk([{ type: 'user-text', text: 'hi' }]), { ...meta, truncatedTo: 250000 });
    expect(md).toContain('- Model: opus\n\n_Older messages left out (only the newest 250000 events)_\n\n**You:**');
    expect(exportMarkdown(mk([{ type: 'user-text', text: 'hi' }]), meta)).not.toContain('left out');
  });

  it('marks messages oIDE wrote', () => {
    const md = exportMarkdown(mk([{ type: 'user-text', text: '[Sent by oIDE] Merge conflicts', origin: 'oide' }]), meta);
    expect(md).toContain('**oIDE:**');
  });
});
