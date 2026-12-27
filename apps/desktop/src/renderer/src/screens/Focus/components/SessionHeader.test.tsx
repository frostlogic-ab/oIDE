// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary } from '@oide/protocol';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { useUi } from '../../../stores/ui';
import { LeadHeader, type LeadHeaderProps } from './SessionHeader';

afterEach(cleanup);

const REASON = 'Its worktree was deleted, so this session cannot be resumed.';

function header(over: Record<string, unknown>, props: Partial<LeadHeaderProps> = {}) {
  const agent = AgentSummary.parse({ id: 'a-1', projectId: 'oide', title: 'Fix it', status: 'running', mode: 'auto', model: 'opus', branch: 'oide/fix-it', createdAt: 1, updatedAt: 2, ...over });
  const fns = { onPause: vi.fn(), onResume: vi.fn(), onStop: vi.fn() };
  render(<LeadHeader agent={agent} project="oide" now={10} modeShortcut="Shift+Tab" modes={[]} onSetMode={() => {}} onCompact={() => {}} onRawTerminal={() => {}} {...fns} {...props} />);
  return fns;
}

describe('LeadHeader Pause / Resume', () => {
  it('offers Pause while the agent is running', () => {
    const { onPause } = header({ status: 'running' });
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    expect(onPause).toHaveBeenCalled();
  });

  it('shows a disabled Resume that explains itself when the session cannot be resumed', () => {
    const { onResume } = header({ status: 'stopped', resumeBlocked: REASON });
    expect(screen.queryByRole('button', { name: /pause/i })).toBeNull();
    const resume = screen.getByRole('button', { name: /resume/i });
    expect(resume.getAttribute('aria-disabled')).toBe('true');
    const tip = document.getElementById(resume.getAttribute('aria-describedby') ?? '');
    expect(tip?.getAttribute('role')).toBe('tooltip');
    expect(tip?.textContent).toBe(REASON);
    fireEvent.click(resume);
    expect(onResume).not.toHaveBeenCalled();
  });

  it('offers no Pause once there is nothing to pause', () => {
    for (const status of ['ready-for-review', 'has-question', 'done']) {
      header({ status });
      expect(screen.queryByRole('button', { name: /pause|resume/i })).toBeNull();
      cleanup();
    }
  });
});

describe('LeadHeader: status, step and Next that needs you', () => {
  const MIN = 60_000;

  it('says the status next to the title, with a time only where one is recorded', () => {
    header({ status: 'needs-permission', pendingPermission: { requestId: 'r', agentId: 'a-1', toolName: 'Bash', input: {}, summary: 'Run it', createdAt: MIN } }, { now: 4 * MIN });
    expect(screen.getByText('Needs permission · 3m')).toBeTruthy();
    cleanup();
    header({ status: 'running' }, { now: 20 * MIN });
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText('created 19m ago')).toBeTruthy();
    cleanup();
    header({ status: 'running', runningSince: 18 * MIN }, { now: 20 * MIN });
    expect(screen.getByText('Running · 2m')).toBeTruthy();
  });

  it('keeps every action, with the step under them', () => {
    header({ status: 'error', resumable: true, worktreePath: '/w/fix-it' }, { modes: [{ mode: 'auto' }], onArchive: vi.fn(), onRename: vi.fn(), onRunAgain: vi.fn(), onCopyTranscript: vi.fn(), onWorktreeAction: vi.fn() });
    for (const name of [/^Rename agent/, /^Permission mode: Auto/, /^Context/, /^Raw terminal/, /^Resume/, /^Run again/, /^Archive/, /^Stop/, /^More actions/]) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Where it is in the line' }).querySelector('[aria-current="step"]')!.textContent).toBe('Working');
  });

  it('an agent that is not on the line has no step, and its status stays in the meta line', () => {
    header({ reviewOf: 'b-1' });
    expect(screen.queryByRole('list', { name: 'Where it is in the line' })).toBeNull();
    expect(screen.getByText('running')).toBeTruthy();
    cleanup();
    header({ reviewOf: 'b-1', runningSince: 18 * MIN }, { now: 20 * MIN });
    expect(screen.getByText('running 2m')).toBeTruthy();
  });

  it('offers the next agent that needs you, also on an archived one; hidden when there is none', () => {
    const onNext = vi.fn();
    const archived = { at: 5, reason: 'merged', worktreeRemoved: true };
    for (const over of [{}, { archived }]) {
      header(over, { needs: { count: 4, shortcut: 'G', onNext } });
      const next = screen.getByRole('button', { name: /^Next that needs you · 4/ });
      expect(next.querySelector('kbd')!.textContent).toBe('G');
      fireEvent.click(next);
      cleanup();
    }
    expect(onNext).toHaveBeenCalledTimes(2);
    header({}, { needs: { count: 0, shortcut: 'N', onNext } });
    expect(screen.queryByRole('button', { name: /needs you/ })).toBeNull();
  });
});

describe('LeadHeader on a phone: one action for the state, the rest in More', () => {
  beforeEach(() => stubMedia({ phone: true, touch: true }));
  afterEach(() => vi.unstubAllGlobals());

  const every = () => ({
    onFind: vi.fn(),
    onReview: vi.fn(),
    onCompact: vi.fn(),
    onRawTerminal: vi.fn(),
    onArchive: vi.fn(),
    onUnarchive: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onRunAgain: vi.fn(),
    onCopyTranscript: vi.fn(),
    onWorktreeAction: vi.fn(),
  });
  const COPIES = ['Copy transcript as Markdown', 'Copy branch name', 'Copy worktree path', 'Reveal worktree folder', 'Open worktree in Files'];
  const more = () => screen.getByRole('button', { name: 'More actions' });
  const openMore = () => {
    fireEvent.click(more());
    return screen.getByRole('menu', { name: 'More actions' });
  };
  const labels = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((i) => i.querySelector('span')!.textContent);
  /** The buttons of the header beside the mode menu. */
  const buttons = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent).filter((n) => !n!.startsWith('Permission mode'));

  it.each([
    ['running', {}, 'Stop', ['Find in transcript', 'Raw terminal', 'Pause', 'Compact…', 'Rename…', ...COPIES]],
    ['stopped', {}, 'Resume', ['Find in transcript', 'Raw terminal', 'Compact…', 'Run again', 'Rename…', 'Archive', ...COPIES]],
    ['error', {}, 'Resume', ['Find in transcript', 'Raw terminal', 'Compact…', 'Run again', 'Rename…', 'Archive', ...COPIES]],
    ['ready-for-review', {}, 'Review', ['Find in transcript', 'Raw terminal', 'Compact…', 'Rename…', 'Archive', ...COPIES]],
    ['stopped', { archived: { at: 5, reason: 'archived-by-user' } }, 'Unarchive', ['Find in transcript', 'Run again', 'Rename…', ...COPIES, 'Delete permanently…']],
  ])('%s %o: %s', (status, over, action, items) => {
    header({ status, worktreePath: '/w/fix-it', ...over }, every());
    expect(buttons()).toEqual([action, 'More actions']);
    expect(labels(openMore())).toEqual(items);
  });

  it('each does what its button does on a desktop', () => {
    const fns = every();
    const { onStop, onPause } = header({ status: 'running', worktreePath: '/w/fix-it' }, fns);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    for (const [name, fn] of [['Pause', onPause], ['Find in transcript', fns.onFind], ['Raw terminal', fns.onRawTerminal], [/^Compact…/, fns.onCompact], ['Copy transcript as Markdown', fns.onCopyTranscript]] as const) {
      fireEvent.click(within(openMore()).getByRole('menuitem', { name }));
      expect(fn).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Copy worktree path' }));
    expect(fns.onWorktreeAction).toHaveBeenCalledWith('copy-path');
  });

  it('Rename… turns the title into its field, and the focus comes back to the header', () => {
    const fns = every();
    header({ status: 'running' }, fns);
    expect(screen.queryByRole('button', { name: 'Rename agent' })).toBeNull();
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Rename…' }));
    const field = screen.getByRole('textbox', { name: 'Agent title' });
    fireEvent.change(field, { target: { value: 'Fix that' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(fns.onRename).toHaveBeenCalledWith('Fix that');
  });

  it('the pull request and its checks are in More', () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    window.oide = { invoke, on: () => () => {}, platform: 'linux' } as unknown as typeof window.oide;
    const pr = { number: 12, url: 'https://github.com/o/r/pull/12', state: 'open', checks: { state: 'pending', total: 9, completed: 7, failed: 0 } };
    header({ status: 'ready-for-review', pr }, every());
    expect(screen.queryByRole('button', { name: /PR #12/ })).toBeNull();
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: /^View PR #12/ }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: pr.url });
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: /7 of 9|7\/9/ }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: `${pr.url}/checks` });
    delete window.oide;
  });

  it('a session that cannot be resumed offers Run again, and More says why', () => {
    const fns = every();
    const { onResume } = header({ status: 'stopped', resumeBlocked: REASON }, fns);
    expect(buttons()).toEqual(['Run again', 'More actions']);
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Why it cannot be resumed' }));
    expect(useUi.getState().toasts.map((t) => t.message)).toContain(REASON);
    expect(onResume).not.toHaveBeenCalled();
  });

  it('Next that needs you is first in More, without its key', () => {
    const onNext = vi.fn();
    header({}, { ...every(), needs: { count: 2, shortcut: 'G', onNext } });
    const next = within(openMore()).getAllByRole('menuitem')[0]!;
    expect(next.textContent).toBe('Next that needs you · 2');
    fireEvent.click(next);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('a tablet keeps the buttons, without key hints and with Find in More; with a mouse More has no Find', () => {
    stubMedia({ touch: true });
    header({}, { ...every(), needs: { count: 2, shortcut: 'G', onNext: vi.fn() } });
    expect(screen.getByRole('button', { name: /^Next that needs you/ }).querySelector('kbd')).toBeNull();
    expect(screen.getByRole('button', { name: 'Raw terminal' })).toBeTruthy();
    expect(labels(openMore())[0]).toBe('Find in transcript');
    cleanup();
    stubMedia({});
    header({ worktreePath: '/w/fix-it' }, every());
    expect(labels(openMore())).toEqual(COPIES);
  });
});
