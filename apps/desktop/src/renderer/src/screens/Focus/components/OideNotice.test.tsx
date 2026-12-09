// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';
import { buildRows } from '../model/transcript';
import { exportMarkdown } from '../model/exportMarkdown';
import { RowView, type StableRowContext } from './rows';

afterEach(cleanup);

const mk = (drafts: AgentEventDraft[]): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1000 + i }));
const ctx: StableRowContext = { agentId: 'a1', subagents: {}, onOpenSubagent: () => {}, onOpenReview: () => {} };

const TEXT = '[Heads-up from oIDE, not from the user] Another agent in this project, "Agent B", is changing files you change too: src/x.ts.';
const LINE = 'oIDE told the agent that "Agent B" also changes src/x.ts';

describe('Focus: an oide-notice', () => {
  it('is one small oIDE line, not a user message bubble', () => {
    const rows = buildRows(mk([{ type: 'user-text', text: TEXT, origin: 'oide', notice: LINE }]));
    expect(rows.map((r) => r.kind)).toEqual(['oide-notice']);
    render(<RowView row={rows[0]!} ctx={ctx} />);
    const note = screen.getByRole('note', { name: 'Heads-up sent by oIDE' });
    expect(note.textContent).toContain(LINE);
    // Not the "Sent by oIDE" message bubble, and the message itself is behind a disclosure.
    expect(screen.queryByText('Sent by oIDE')).toBeNull();
    expect(screen.queryByText(TEXT)).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show message' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByText(TEXT)).toBeTruthy();
  });

  it('other oIDE messages still show as the "Sent by oIDE" message', () => {
    const rows = buildRows(mk([{ type: 'user-text', text: 'Merge conflicts…', origin: 'oide' }]));
    expect(rows.map((r) => r.kind)).toEqual(['user']);
  });

  it('exports as oIDE, never as You', () => {
    const md = exportMarkdown(mk([{ type: 'user-text', text: TEXT, origin: 'oide', notice: LINE }]), { title: 't', project: 'p', model: 'opus' });
    expect(md).toContain('**oIDE:**');
    expect(md).not.toContain('**You:**');
  });
});
