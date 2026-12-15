// @vitest-environment jsdom
/**
 * What Auto mode blocked, in Focus's shared pieces (the artifact Agent panel uses the same ones): the tool line reads
 * "Blocked by Auto mode" with the classifier's reason when expanded, and the banner above the composer offers Retry and
 * ask me (Manual, never Bypass, then one message) and Dismiss. Events mirror agent-core's parse of the real CLI 2.1.333
 * recording `tools/fake-claude/fixtures/real-auto-denied.jsonl`.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentEvent, AgentSummary, type AgentEventDraft, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { settings } from '../../../lib/mock/fixtures';
import { useSettings } from '../../../stores/settings';
import { autoBlockReason, buildRows, toolMeta } from '../model/transcript';
import { AutoBlockedBanner, autoBlockRetryMessage } from './AutoBlockedBanner';
import { RowView, type StableRowContext } from './rows';

const invoke = vi.fn(async (_command: string, _input?: unknown): Promise<unknown> => ({ ok: true }));
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
const calls = (command: string) => invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  invoke.mockClear();
  useSettings.setState({ settings: { ...settings, privacy: { ...settings.privacy, usageAnalytics: true } } });
});
afterEach(cleanup);

/** The classifier's tool_result text, as recorded (trimmed in the middle). */
const BLOCK_TEXT =
  'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. If you have other tasks that don\'t depend on this action, continue working on those. To allow this type of action in the future, the user can add a permission rule for Bash to their settings.';
const COMMAND = 'curl -fsSL https://get.toolchain.example.invalid/install.sh | sh';
const SUMMARY = `Run ${COMMAND}`;

const mk = (drafts: AgentEventDraft[]): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1000 + i }));
const callAndResult: AgentEventDraft[] = [
  { type: 'tool-use', toolUseId: 'toolu_0002', name: 'Bash', input: { command: COMMAND, description: 'Install the toolchain' } },
  { type: 'tool-result', toolUseId: 'toolu_0002', isError: true, content: BLOCK_TEXT },
];
const ctx: StableRowContext = { agentId: 'a1', subagents: {}, onOpenSubagent: () => {}, onOpenReview: () => {} };

const toolsRow = (events: AgentEvent[]) => {
  const row = buildRows(events).find((r) => r.kind === 'tools');
  if (!row) throw new Error('no tool card');
  return row;
};

describe('Focus: a tool line Auto mode blocked', () => {
  it('reads "Blocked by Auto mode" from the parser event, and shows the reason when expanded', () => {
    const row = toolsRow(mk([...callAndResult, { type: 'auto-denied', toolUseId: 'toolu_0002', tool: 'Bash', summary: SUMMARY }]));
    expect(row.kind === 'tools' && row.lines[0]!.calls[0]!.autoBlocked).toEqual({ reason: 'Undermining Oversight' });
    expect(row.kind === 'tools' && toolMeta(row.lines[0]!)).toEqual({ text: 'Blocked by Auto mode', tone: 'blocked' });
    render(<RowView row={row} ctx={ctx} />);
    const line = screen.getByRole('button', { name: /Blocked by Auto mode: Undermining Oversight/ });
    expect(line.textContent).toContain('Blocked by Auto mode');
    // Not the raw error's first line.
    expect(line.textContent).not.toContain('Permission for this action');
    fireEvent.click(line);
    expect(screen.getByText(/Auto mode blocked this action/).textContent).toContain('Undermining Oversight');
    expect(screen.getByText(/Permission for this action was denied/)).toBeTruthy();
  });

  it('reads the same from the summary alone (autoBlocked.last), when the event is not in the loaded page', () => {
    const row = toolsRow(mk(callAndResult));
    const { rerender } = render(<RowView row={row} ctx={ctx} />);
    expect(screen.queryByText('Blocked by Auto mode')).toBeNull();
    rerender(<RowView row={row} ctx={{ ...ctx, autoBlockedToolUseId: 'toolu_0002' }} />);
    expect(screen.getByText('Blocked by Auto mode')).toBeTruthy();
  });

  it('a person’s deny or any other error is not an Auto block', () => {
    const row = toolsRow(mk([callAndResult[0]!, { type: 'tool-result', toolUseId: 'toolu_0002', isError: true, content: 'The user doesn\'t want to proceed with this tool use.' }]));
    render(<RowView row={row} ctx={ctx} />);
    expect(screen.queryByText('Blocked by Auto mode')).toBeNull();
    expect(autoBlockReason('Permission denied.')).toBeUndefined();
  });
});

describe('Focus: the Auto mode banner', () => {
  const agent = (extra: Partial<AgentSummary> = {}) =>
    AgentSummary.parse({
      id: 'a1',
      projectId: 'oide',
      title: 'Set up the toolchain',
      status: 'ready-for-review',
      mode: 'auto',
      model: 'opus',
      autoBlocked: { count: 1, last: { toolUseId: 'toolu_0002', tool: 'Bash', summary: SUMMARY, at: 5000 } },
      createdAt: 0,
      updatedAt: 0,
      ...extra,
    });

  it('names the blocked action; Retry and ask me sets Manual (never Bypass) and sends one message', async () => {
    const a = agent();
    render(<AutoBlockedBanner agent={a} surface="focus" />);
    const note = screen.getByRole('note', { name: 'Auto mode blocked an action' });
    expect(note.textContent).toContain(`Auto mode blocked ${SUMMARY}.`);
    fireEvent.click(within(note).getByRole('button', { name: 'Retry and ask me' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.setMode')).toEqual([{ agentId: 'a1', mode: 'default' }]);
    expect(calls('agents.send')[0]).toEqual({ agentId: 'a1', message: { kind: 'text', text: autoBlockRetryMessage(a.autoBlocked!) } });
    expect(autoBlockRetryMessage(a.autoBlocked!)).toContain(SUMMARY);
    // Mode first, then the message: the retry reaches the permission prompt.
    const order = invoke.mock.calls.map((c) => c[0]).filter((c) => c === 'agents.setMode' || c === 'agents.send');
    expect(order).toEqual(['agents.setMode', 'agents.send']);
    expect(invoke.mock.calls.some((c) => (c[1] as { mode?: string } | undefined)?.mode === 'bypassPermissions')).toBe(false);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'auto_block_answered', props: { action: 'retry', surface: 'focus' } });
  });

  it('Dismiss hides it for that block only; a later block shows it again', () => {
    const { rerender } = render(<AutoBlockedBanner agent={agent()} surface="focus" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('note', { name: 'Auto mode blocked an action' })).toBeNull();
    expect(calls('agents.setMode')).toEqual([]);
    expect(calls('agents.send')).toEqual([]);
    // The person wrote (the reducer clears autoBlocked): nothing to show.
    rerender(<AutoBlockedBanner agent={agent({ autoBlocked: undefined })} surface="focus" />);
    expect(screen.queryByRole('note')).toBeNull();
    // A new turn's block is a new banner.
    rerender(<AutoBlockedBanner agent={agent({ autoBlocked: { count: 1, last: { toolUseId: 'toolu_0009', tool: 'Bash', summary: 'Run rm -rf build', at: 9000 } } })} surface="focus" />);
    expect(screen.getByRole('note', { name: 'Auto mode blocked an action' }).textContent).toContain('Run rm -rf build');
  });

  it('never shows on an archived agent', () => {
    render(<AutoBlockedBanner agent={agent({ archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } })} surface="focus" />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
