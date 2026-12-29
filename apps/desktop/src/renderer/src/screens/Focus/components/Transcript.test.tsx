// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentEvent, type AgentEventDraft, type AgentSummary, type SubagentInfo } from '@oide/protocol';

const toolMetaCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../model/transcript', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../model/transcript')>();
  return {
    ...orig,
    toolMeta: (...args: Parameters<typeof orig.toolMeta>) => {
      toolMetaCalls.n++;
      return orig.toolMeta(...args);
    },
  };
});

import { buildRows } from '../model/transcript';
import { clearDraft, getDraft, onDraftChange, setDraft } from '../composerDrafts';
import { useAgents } from '../../../stores/agents';
import { useRouter } from '../../../stores/router';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { Transcript } from './Transcript';
import type { RowContext } from './rows';

afterEach(cleanup);

// jsdom has no layout: give every element a size so the virtualizer renders all (few) rows.
for (const prop of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth']) {
  Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 800 });
}
HTMLElement.prototype.getBoundingClientRect = () => ({ width: 800, height: 80, top: 0, left: 0, right: 800, bottom: 80, x: 0, y: 0, toJSON: () => ({}) });

const mk = (drafts: AgentEventDraft[]): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1000 + i }));

const events = mk([
  { type: 'user-text', text: 'go' },
  { type: 'tool-use', toolUseId: 't1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } },
  { type: 'tool-result', toolUseId: 't1', isError: false, content: 'ok' },
  { type: 'tool-use', toolUseId: 't2', name: 'Bash', input: { command: 'pnpm test' } },
  { type: 'tool-use', toolUseId: 'sa-1', name: 'Agent', input: { description: 'Scout', prompt: 'look around' } },
]);
const rows = buildRows(events);

const sub = (over: Partial<SubagentInfo> = {}): SubagentInfo => ({ id: 'sa-1', agentId: 'a1', name: 'Scout', task: 'look around', status: 'running', startedAt: 60_000, ...over });

const SUBS = { 'sa-1': sub() };

function ctxOf(over: Partial<RowContext> = {}): RowContext {
  return {
    agentId: 'a1',
    subagents: SUBS,
    subEvents: new Map(),
    now: 180_000,
    onOpenSubagent: () => {},
    onOpenReview: () => {},
    ...over,
  };
}

const view = (ctx: RowContext) => <Transcript rows={rows} ctx={ctx} resetKey="a1" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />;

describe('Transcript row context split', () => {
  it('does not re-render tool rows when only subEvents / now / callbacks change, but updates the subagent card', () => {
    const { rerender } = render(view(ctxOf()));
    expect(screen.getByText('Running 2m')).toBeTruthy();
    const afterFirst = toolMetaCalls.n;
    expect(afterFirst).toBeGreaterThan(0);

    // A new batch: fresh subEvents Map, later clock, fresh callback closures.
    rerender(view(ctxOf({ subEvents: new Map(), now: 420_000, onOpenSubagent: () => {}, onOpenReview: () => {} })));
    expect(screen.getByText('Running 6m')).toBeTruthy();
    expect(toolMetaCalls.n).toBe(afterFirst);
  });

  it('shows the subagent card its own events as they arrive', () => {
    const subEv = mk([{ type: 'tool-use', toolUseId: 'x1', name: 'Read', input: { file_path: 'src/a.ts' }, parentToolUseId: 'sa-1' }]);
    const { rerender } = render(view(ctxOf()));
    expect(screen.getByText('No tool calls yet')).toBeTruthy();
    rerender(view(ctxOf({ subEvents: new Map([['sa-1', subEv]]) })));
    expect(screen.queryByText('No tool calls yet')).toBeNull();
    expect(screen.getByText(/Read.*a.ts/)).toBeTruthy();
  });

  it('re-renders the affected tool line when the pending permission moves to it', () => {
    const { rerender } = render(view(ctxOf()));
    expect(screen.queryByText('waiting for you')).toBeNull();
    const before = toolMetaCalls.n;
    rerender(view(ctxOf({ pendingToolUseId: 't2' })));
    expect(screen.getByText('waiting for you')).toBeTruthy();
    expect(toolMetaCalls.n).toBeGreaterThan(before);
    rerender(view(ctxOf()));
    expect(screen.queryByText('waiting for you')).toBeNull();
  });

  describe('the call Auto mode blocked last, from the summary alone (no auto-denied event)', () => {
    const blockedRows = buildRows(
      mk([
        { type: 'tool-use', toolUseId: 'b1', name: 'Bash', input: { command: 'sh install.sh' } },
        { type: 'tool-result', toolUseId: 'b1', isError: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight].' },
        { type: 'tool-use', toolUseId: 'b2', name: 'Bash', input: { command: 'git status' } },
        { type: 'tool-result', toolUseId: 'b2', isError: false, content: 'On branch main' },
      ]),
    );
    const blockedView = (autoBlockedToolUseId?: string) => <Transcript rows={blockedRows} ctx={ctxOf({ autoBlockedToolUseId })} resetKey="blocked" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />;

    it('marks that line, and only that line, on the first render', () => {
      render(blockedView('b1'));
      expect(screen.getAllByText('Blocked by Auto mode')).toHaveLength(1);
      expect(screen.getByRole('button', { name: /^Bash sh install\.sh, Blocked by Auto mode: Undermining Oversight/ })).toBeTruthy();
    });

    it('marks the line when the id comes in later, and unmarks it when the id goes away', () => {
      const { rerender } = render(blockedView());
      expect(screen.queryByText('Blocked by Auto mode')).toBeNull();
      rerender(blockedView('b1'));
      expect(screen.getByText('Blocked by Auto mode')).toBeTruthy();
      rerender(blockedView());
      expect(screen.queryByText('Blocked by Auto mode')).toBeNull();
    });
  });

  it('re-renders subagent cards when the subagent infos change', () => {
    const { rerender } = render(view(ctxOf()));
    rerender(view(ctxOf({ subagents: { 'sa-1': sub({ status: 'done', endedAt: 600_000 }) } })));
    expect(screen.getByText('Done in 9m')).toBeTruthy();
  });

  it('routes the stable callbacks to the latest ctx', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(view(ctxOf({ onOpenSubagent: first })));
    rerender(view(ctxOf({ onOpenSubagent: second })));
    screen.getByRole('button', { name: 'Open subagent Scout' }).click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('sa-1');
  });
});

describe('a running command line shows its elapsed time', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('advances once a second on the running line only; finished lines do not re-render', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const ev = [
      { type: 'tool-use', toolUseId: 'f1', name: 'Bash', input: { command: 'git status' } },
      { type: 'tool-result', toolUseId: 'f1', isError: false, content: 'On branch main' },
      { type: 'tool-use', toolUseId: 'f2', name: 'Bash', input: { command: 'node fail.js' } },
      { type: 'tool-result', toolUseId: 'f2', isError: true, content: 'Exit code 2\nfailing\nbad input' },
      { type: 'tool-use', toolUseId: 'r1', name: 'Bash', input: { command: 'node build.js', timeout: 300_000 } },
    ].map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1_000_000 - 72_000 }));
    render(<Transcript rows={buildRows(ev)} ctx={ctxOf()} resetKey="clock" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />);
    expect(screen.getByText('running 1m 12s · times out in 3m 48s')).toBeTruthy();
    expect(screen.getByText('exit 2').className).toContain('text-bad');
    expect(screen.getByText('On branch main')).toBeTruthy();

    const before = toolMetaCalls.n;
    for (let i = 0; i < 3; i++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(screen.getByText('running 1m 15s · times out in 3m 45s')).toBeTruthy();
    // Three ticks, each computing the running line's meta once: the finished lines did not re-render.
    expect(toolMetaCalls.n - before).toBe(3);
  });
});

describe('a tool line shows the full command it ran', () => {
  const long = 'cd "C:/Users/someone/AppData/Roaming/oIDE/worktrees/agt-f45bb519-ad22-4886-939d-fdb9c0000000/ready-2" && ls -la --color=never apps/desktop/src/renderer';
  const cmdEvents = mk([
    { type: 'tool-use', toolUseId: 'c1', name: 'Bash', input: { command: long, description: 'List the renderer', timeout: 120_000 } },
    { type: 'tool-result', toolUseId: 'c1', isError: false, content: 'total 51172\ndrwxr-xr-x src' },
    { type: 'tool-use', toolUseId: 'c2', name: 'Bash', input: { command: 'pnpm --filter @oide/desktop exec vitest run src/renderer', run_in_background: true } },
  ]);
  const cmdView = () => <Transcript rows={buildRows(cmdEvents)} ctx={ctxOf()} resetKey="cmd" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />;
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  it('expanding a finished Bash line shows its whole command above its output', () => {
    expect(long.length).toBeGreaterThan(120);
    render(cmdView());
    const line = screen.getByRole('button', { name: /^Bash cd .*, total 51172$/ });
    expect(screen.queryByRole('group', { name: 'Command' })).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const block = screen.getByRole('group', { name: 'Command' });
    expect(within(block).getByText(long)).toBeTruthy();
    expect(within(block).getByText('List the renderer')).toBeTruthy();
    expect(within(block).getByText('timeout 2m')).toBeTruthy();
    const output = screen.getAllByText(/total 51172/).find((el) => el.tagName === 'PRE')!;
    expect(output.textContent).toContain('drwxr-xr-x src');
    // The command block comes before the output.
    expect(block.compareDocumentPosition(output) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a running Bash line with no output can be expanded and shows its command', () => {
    render(cmdView());
    const line = screen.getByRole('button', { name: /^Bash pnpm --filter.*, running$/ });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(line);
    const blocks = screen.getAllByRole('group', { name: 'Command' });
    const block = blocks.find((b) => within(b).queryByText('pnpm --filter @oide/desktop exec vitest run src/renderer'));
    expect(block).toBeTruthy();
    expect(within(block!).getByText('in the background')).toBeTruthy();
  });

  it('Copy copies the exact command text', async () => {
    writeText.mockClear();
    render(cmdView());
    const block = screen.getAllByRole('group', { name: 'Command' }).find((b) => within(b).queryByText(long))!;
    fireEvent.click(within(block).getByRole('button', { name: 'Copy command' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(long));
    await waitFor(() => expect(within(block).getByText('Copied')).toBeTruthy());
  });

  it('hovering a truncated tool line shows its full label', () => {
    render(cmdView());
    const label = screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent?.startsWith('Bash cd ') === true && el.classList.contains('truncate'));
    expect(label.textContent!.length).toBe(120);
    expect(label.getAttribute('title')).toBe(`Bash ${long}`);
  });

  it('a Read line, which has no input detail and no output yet, is not expandable', () => {
    const ev = mk([{ type: 'tool-use', toolUseId: 'r1', name: 'Read', input: { file_path: 'src/a.ts' } }]);
    render(<Transcript rows={buildRows(ev)} ctx={ctxOf()} resetKey="read" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />);
    expect(screen.getByRole('button', { name: /^Read src\/a.ts/ }).getAttribute('aria-expanded')).toBeNull();
  });
});

describe('the Bash line that launched a background command', () => {
  it('has an Open link that opens the command view', () => {
    const ev = mk([
      { type: 'tool-use', toolUseId: 'bg1', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } },
      { type: 'tool-result', toolUseId: 'bg1', isError: false, content: 'Command running in background with ID: b7x' },
      { type: 'tool-use', toolUseId: 'f1', name: 'Bash', input: { command: 'git status' } },
    ]);
    const onOpenCommand = vi.fn();
    render(<Transcript rows={buildRows(ev)} ctx={ctxOf({ commandByToolUse: { bg1: 'b7x' }, onOpenCommand })} resetKey="bg" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />);
    const open = screen.getAllByRole('button', { name: /^Open background command/ });
    expect(open).toHaveLength(1);
    fireEvent.click(open[0]!);
    expect(onOpenCommand).toHaveBeenCalledWith('b7x');
  });
});

describe('right-click menus on transcript rows', () => {
  // The clipboard mock the block above installed.
  const writeText = vi.mocked(navigator.clipboard.writeText);
  const at = (ev: AgentEvent[]) => <Transcript rows={buildRows(ev)} ctx={ctxOf()} resetKey="menu" hasMore={false} loading={false} onLoadOlder={() => {}} label="Transcript" />;
  const pick = (name: string) => fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));

  it('a Bash line offers Copy command, which copies exactly the command', async () => {
    writeText.mockClear();
    const command = 'pnpm --filter @oide/desktop exec vitest run "src/a b.test.ts" && echo $?';
    render(at(mk([{ type: 'tool-use', toolUseId: 'b1', name: 'Bash', input: { command, description: 'Run one test' } }, { type: 'tool-result', toolUseId: 'b1', isError: false, content: 'passed' }])));
    fireEvent.contextMenu(screen.getByRole('button', { name: /^Bash / }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Copy command', 'Copy output', 'Expand']);
    pick('Copy command');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it("an agy write_file line offers Copy path and Open in Files, which opens the file from the agent's worktree", async () => {
    writeText.mockClear();
    const root = String.raw`C:\wt\agent`;
    useAgents.setState({ byId: { a1: { id: 'a1', worktreePath: root } as AgentSummary } });
    // As agy 1.5 sends it (tools/agy-fixtures): an absolute Windows Path and the Content.
    const path = String.raw`C:\wt\agent\docs\notes.txt`;
    render(at(mk([{ type: 'tool-use', toolUseId: 'w1', name: 'write_file', input: { Path: path, Content: 'hello' } }])));
    const line = screen.getByRole('button', { name: /notes\.txt/ });
    fireEvent.contextMenu(line);
    pick('Copy path');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(path));
    fireEvent.contextMenu(line);
    pick('Open in Files');
    expect(useRouter.getState().route).toMatchObject({ screen: 'files', params: { root, path: 'docs/notes.txt' } });
  });

  it('an Edit line outside the worktree offers Copy path, and Open in Files is disabled', () => {
    useAgents.setState({ byId: { a1: { id: 'a1', worktreePath: '/wt/agent' } as AgentSummary } });
    render(at(mk([{ type: 'tool-use', toolUseId: 'e1', name: 'Edit', input: { file_path: '/etc/hosts', old_string: 'a', new_string: 'b' } }])));
    fireEvent.contextMenu(screen.getByRole('button', { name: /hosts/ }));
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Copy path' })).toBeTruthy();
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Open in Files' }).hasAttribute('disabled')).toBe(true);
  });

  it("the user's message offers Put in composer, which fills the draft without sending", () => {
    clearDraft('a1');
    const shown = vi.fn();
    const off = onDraftChange(shown);
    render(at(mk([{ type: 'user-text', text: 'Fix the flaky\ntest please' }])));
    fireEvent.contextMenu(screen.getByText(/Fix the flaky/));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Copy text', 'Copy as Markdown', 'Put in composer']);
    pick('Put in composer');
    // The draft is filled and the open Composer told (it shows it); nothing is sent.
    expect(getDraft('a1')).toBe('Fix the flaky\ntest please');
    expect(shown).toHaveBeenCalledWith('a1', 'Fix the flaky\ntest please');
    // A draft already typed is kept: the message goes after it.
    setDraft('a1', 'First this');
    fireEvent.contextMenu(screen.getByText(/Fix the flaky/));
    pick('Put in composer');
    expect(getDraft('a1')).toBe('First this\n\nFix the flaky\ntest please');
    off();
    clearDraft('a1');
  });

  it("the agent's message offers Copy text and Copy as Markdown, not Put in composer", async () => {
    writeText.mockClear();
    render(at(mk([{ type: 'assistant-text', text: 'Done: **all** tests pass.' }])));
    fireEvent.contextMenu(screen.getByText(/tests pass/));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Copy text', 'Copy as Markdown']);
    pick('Copy as Markdown');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Done: **all** tests pass.'));
  });

  it('with text selected in a message, a right-click is left to the native menu', () => {
    render(at(mk([{ type: 'user-text', text: 'select some of this' }])));
    const bubble = screen.getByText('select some of this');
    const range = document.createRange();
    range.selectNodeContents(bubble);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    bubble.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    window.getSelection()!.removeAllRanges();
  });

  it('by touch a "…" under each message opens its menu: Copy text, Copy as Markdown, Put in composer', async () => {
    const messages = mk([{ type: 'user-text', text: 'Fix the flaky test' }, { type: 'assistant-text', text: 'Done: **all** tests pass.' }]);
    render(at(messages));
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    cleanup();
    stubMedia({ phone: true, touch: true });
    try {
      writeText.mockClear();
      clearDraft('a1');
      render(at(messages));
      const mine = screen.getByRole('button', { name: 'Actions for your message' });
      fireEvent.click(mine);
      expect(mine.getAttribute('aria-expanded')).toBe('true');
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Copy text', 'Copy as Markdown', 'Put in composer']);
      pick('Copy text');
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('Fix the flaky test'));
      fireEvent.click(mine);
      pick('Put in composer');
      expect(getDraft('a1')).toBe('Fix the flaky test');
      fireEvent.click(screen.getByRole('button', { name: 'Actions for this message' }));
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Copy text', 'Copy as Markdown']);
      pick('Copy as Markdown');
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('Done: **all** tests pass.'));
    } finally {
      vi.unstubAllGlobals();
      clearDraft('a1');
    }
  });
});
