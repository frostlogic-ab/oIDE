// @vitest-environment jsdom
/**
 * Comment on the plan (PlanComments.tsx, planComments.ts, model/planSelection.ts): select text in
 * the plan, Comment, write, repeat; Send sends every comment in one `plan-feedback` message and
 * clears them. Text offsets find the passage again (for the highlight and "Show in the plan").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { passageOf, rangeAt } from '../model/planSelection';
import { usePlanComments } from '../planComments';
import { PlanWithComments } from './PlanComments';

const PLAN = '# Plan\n\nAdd the **parser** first.\n\n- Wire it into the CLI\n- Write tests';

const agent = (extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({
    id: 'ag-1',
    projectId: 'p1',
    title: 'Parser',
    status: 'has-question',
    mode: 'plan',
    model: 'opus',
    contextUsed: 0,
    contextWindow: 200_000,
    createdAt: 1,
    updatedAt: 1,
    planText: PLAN,
    ...extra,
  });

const invoke = vi.fn(async (_command: string, _input: unknown): Promise<unknown> => ({ ok: true }));

beforeEach(() => {
  invoke.mockClear();
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => {}) as OideBridge['on'], platform: 'win32' });
  usePlanComments.getState().reset();
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

/** Select `text` (inside one text node) in the rendered plan and release the mouse; by touch no mouse event follows. */
function select(text: string, by: 'mouse' | 'touch' = 'mouse') {
  const md = document.querySelector('.oide-md')!;
  const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const at = n.nodeValue!.indexOf(text);
    if (at < 0) continue;
    const r = document.createRange();
    r.setStart(n, at);
    r.setEnd(n, at + text.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    if (by === 'mouse') fireEvent.mouseUp(md);
    else fireEvent(document, new Event('selectionchange'));
    return;
  }
  throw new Error(`"${text}" is not in the plan`);
}

async function comment(text: string, body: string) {
  select(text);
  fireEvent.click(await screen.findByRole('button', { name: 'Comment' }));
  const form = screen.getByRole('dialog', { name: 'Comment on the plan' });
  fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: body } });
  fireEvent.click(within(form).getByRole('button', { name: 'Add comment' }));
}

describe('planSelection', () => {
  it('maps a selection to text offsets and back, across elements', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Add the <strong>parser</strong> first.</p><ul><li>Wire it</li></ul>';
    const r = document.createRange();
    r.setStart(root.querySelector('strong')!.firstChild!, 2);
    r.setEnd(root.querySelector('li')!.firstChild!, 4);
    const p = passageOf(root, r)!;
    expect(p.quote).toBe('rser first.Wire');
    expect(rangeAt(root, p.start, p.end)!.toString()).toBe('rser first.Wire');
    expect(rangeAt(root, 0, 10_000)).toBeNull();
  });

  it('ignores a selection outside the plan or of whitespace only', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>One</p><p>   </p>';
    const outside = document.createElement('p');
    outside.textContent = 'elsewhere';
    const r = document.createRange();
    r.selectNodeContents(outside);
    expect(passageOf(root, r)).toBeNull();
    r.selectNodeContents(root.lastChild!);
    expect(passageOf(root, r)).toBeNull();
  });
});

describe('PlanWithComments', () => {
  it('collects comments on selected passages and sends them together as one plan-feedback message', async () => {
    render(<PlanWithComments agent={agent()} plan={PLAN} />);
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();

    await comment('Write tests', 'Name the test files.');
    await comment('parser', 'Reuse the tokenizer.');

    // Listed in plan order, not in the order they were written.
    const list = screen.getByRole('region', { name: 'Your comments on the plan' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([expect.stringContaining('Reuse the tokenizer.'), expect.stringContaining('Name the test files.')]);

    fireEvent.change(within(list).getByLabelText('Overall note (optional)'), { target: { value: 'Otherwise fine.' } });
    fireEvent.click(within(list).getByRole('button', { name: 'Send 2 comments' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.send', expect.anything()));
    expect(invoke.mock.calls.find((c) => c[0] === 'agents.send')![1]).toEqual({
      agentId: 'ag-1',
      message: {
        kind: 'plan-feedback',
        comments: [
          { quote: 'parser', body: 'Reuse the tokenizer.' },
          { quote: 'Write tests', body: 'Name the test files.' },
        ],
        note: 'Otherwise fine.',
      },
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Your comments on the plan' })).toBeNull());
    expect(usePlanComments.getState().byAgent['ag-1']).toBeUndefined();
  });

  it('edits and deletes a comment; Esc cancels the form', async () => {
    render(<PlanWithComments agent={agent()} plan={PLAN} />);
    select('Wire it');
    fireEvent.click(await screen.findByRole('button', { name: 'Comment' }));
    fireEvent.keyDown(screen.getByLabelText('What should change here?'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    await comment('Wire it', 'First thought');
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    fireEvent.change(screen.getByLabelText('What should change here?'), { target: { value: 'Second thought' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(usePlanComments.getState().byAgent['ag-1']![0]!.body).toBe('Second thought');

    fireEvent.click(screen.getByRole('button', { name: 'Delete comment' }));
    expect(screen.queryByRole('region', { name: 'Your comments on the plan' })).toBeNull();
  });

  it('says that sending keeps the agent planning while the plan waits for approval', async () => {
    const pending = { requestId: 'req-1', agentId: 'ag-1', toolName: 'ExitPlanMode', input: { plan: PLAN }, summary: 'Plan ready', createdAt: 1 };
    render(<PlanWithComments agent={agent({ status: 'needs-permission', pendingPermission: pending })} plan={PLAN} />);
    await comment('Write tests', 'Name the test files.');
    expect(screen.getByText(/waiting for plan approval: sending keeps it planning/)).toBeTruthy();
  });

  it('keeps the comments per agent and marks ones on an older plan', async () => {
    const { rerender } = render(<PlanWithComments agent={agent()} plan={PLAN} />);
    await comment('Write tests', 'Name the test files.');
    act(() => rerender(<PlanWithComments agent={agent({ id: 'ag-2' })} plan={PLAN} />));
    expect(screen.queryByRole('region', { name: 'Your comments on the plan' })).toBeNull();
    act(() => rerender(<PlanWithComments agent={agent()} plan={`${PLAN}\n- Ship it`} />));
    expect(screen.getByText('On an earlier version of the plan')).toBeTruthy();
  });
});

describe('PlanWithComments by touch', () => {
  beforeEach(() => stubMedia({ phone: true, touch: true }));
  afterEach(() => vi.unstubAllGlobals());

  it('offers Comment once the selection rests, at the lower edge of the panel, and sends the comment', async () => {
    render(<PlanWithComments agent={agent()} plan={PLAN} />);
    expect(screen.getByText('Press and hold text in the plan to comment on it.')).toBeTruthy();
    // The handles still move: the last selection counts.
    select('Add the', 'touch');
    select('parser', 'touch');
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();
    const button = await screen.findByRole('button', { name: 'Comment' });
    expect(button.parentElement!.className).toContain('sticky bottom-0');
    fireEvent.click(button);
    const form = screen.getByRole('dialog', { name: 'Comment on the plan' });
    fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Reuse the tokenizer.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.send', { agentId: 'ag-1', message: { kind: 'plan-feedback', comments: [{ quote: 'parser', body: 'Reuse the tokenizer.' }] } }));
  });

  it('takes Comment away with the selection', async () => {
    render(<PlanWithComments agent={agent()} plan={PLAN} />);
    select('parser', 'touch');
    await screen.findByRole('button', { name: 'Comment' });
    window.getSelection()!.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull());
  });
});
