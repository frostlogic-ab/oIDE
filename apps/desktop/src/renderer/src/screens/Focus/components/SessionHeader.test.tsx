// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary } from '@oide/protocol';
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
