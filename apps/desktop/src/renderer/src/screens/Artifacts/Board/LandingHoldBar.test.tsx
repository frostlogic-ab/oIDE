// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LOCAL_LANDING_HOLDS, localLandingHoldActions, localLandingHoldDetailText, localLandingHoldLine, type LocalLandingHold, type LocalLandingProjectStatus } from '@oide/protocol';
import { PHONE_QUERY } from '@oide/ui';
import { useLanding } from '../../../stores/landing';
import { oide } from '../../../lib/bridge';
import { backToBoard } from '../../../lib/projectSettings';
import { showMainChanges } from '../../../lib/showChanges';
import { useRouter } from '../../../stores/router';
import { formatResetTime } from '../../../lib/format';
import { useAgents } from '../../../stores/agents';
import { LandingHoldActions, LandingHoldBar, LandingHoldRow } from './LandingHoldBar';

vi.mock('../../../lib/showChanges', () => ({ showMainChanges: vi.fn() }));

const waiting = Array.from({ length: 27 }, (_, i) => `a${i}`);
const held = (p: Partial<LocalLandingProjectStatus>): LocalLandingProjectStatus => ({ projectId: 'p1', push: false, queued: waiting, ...p });

beforeEach(() => {
  vi.mocked(showMainChanges).mockClear();
  useLanding.setState({ status: { paused: false, projects: [] } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LandingHoldBar (the board strip says why landing holds)', () => {
  it('shows the hold, the first file and the waiting count; Show changes opens Source control on the project', () => {
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'main_dirty', holdingSince: 1, holdingDetail: { operation: 'merge', files: ['.oide/config.json'] } })] } });
    render(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: a merge is unfinished in the project folder, with conflicts in .oide/config.json: finish or abort it · 27 waiting');
    fireEvent.click(screen.getByRole('button', { name: /Show changes/ }));
    expect(showMainChanges).toHaveBeenCalledWith('p1');
  });

  it.each([
    ['no_checks', 'Review and accept checks', 'checks'],
    ['push_refused', 'Change how work lands', 'landing'],
  ] as const)('%s: %s opens Settings with the way back to the board', (holding, name, anchor) => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'b1' } }, back: [], forward: [] });
    useLanding.setState({ status: { paused: false, projects: [held({ holding, holdingSince: 1 })] } });
    render(<LandingHoldBar projectId="p1" boardId="b1" />);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor, projectId: 'p1', from: { boardId: 'b1' } } });
    backToBoard('b1');
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b1', open: true } });
    // The board was the step before: nothing is left in between.
    expect(useRouter.getState().back).toEqual([]);
  });

  it('a missing base branch is named', () => {
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'main_not_base', holdingSince: 1, holdingDetail: { branch: 'develop' }, queued: ['a1'] })] } });
    render(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: the branch develop does not exist on this computer · 1 waiting');
  });

  it('shows nothing while the queue moves, is paused, or or for another project', () => {
    const { rerender } = render(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: true, projects: [held({ holding: 'paused' })] } });
    rerender(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [held({ projectId: 'p2', holding: 'main_dirty' })] } });
    rerender(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'no_checks', queued: ['a1'] })] } });
    rerender(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: the project has no accepted checks: oIDE merges only after they pass · 1 waiting');
  });

  it('a missing git identity: the hold on the strip, and both commands in full in the row under it, to copy', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'no_identity', holdingSince: 1, queued: ['a1', 'a2'] })] } });
    render(
      <>
        <LandingHoldBar projectId="p1" boardId="b1" />
        <LandingHoldRow projectId="p1" />
      </>,
    );
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: git has no name and email for its merge commits: set user.name and user.email · 2 waiting');
    const row = screen.getByTestId('landing-hold-row');
    expect(row.textContent).toContain('on the computer oIDE runs on, as the user oIDE runs as');
    expect([...row.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['git config --global user.name "Your Name"', 'git config --global user.email you@example.com']);
    expect(row.querySelector('.truncate')).toBeNull();
    expect(screen.queryByRole('button', { name: /Show changes/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy commands' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('git config --global user.name "Your Name"\ngit config --global user.email you@example.com'));
    vi.unstubAllGlobals();
  });

  it('a hold with nothing to run has no row', () => {
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'main_dirty' })] } });
    render(<LandingHoldRow projectId="p1" />);
    expect(screen.queryByTestId('landing-hold-row')).toBeNull();
  });

  it('on a phone every wait can be read: the first, and the others after a tap', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const stopped = ['EBUSY', 'EPERM', 'ENOSPC'].map((error, i) => ({ agentId: `a${i}`, why: 'tries' as const, error, tries: 3 }));
      useLanding.setState({ status: { paused: false, projects: [held({ queued: [], stopped })] } });
      render(<LandingHoldBar projectId="p1" boardId="b1" />);
      const text = () => screen.getByTestId('landing-waits').textContent;
      expect(text()).toContain('EBUSY');
      expect(text()).not.toContain('EPERM');
      fireEvent.click(screen.getByRole('button', { name: 'and 2 more' }));
      for (const error of ['EBUSY', 'EPERM', 'ENOSPC']) expect(text()).toContain(error);
      fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
      expect(text()).not.toContain('EPERM');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('work that waits for its next try, and work the queue stopped landing, with the last error', () => {
    const nextAt = Date.now() + 10 * 60_000;
    const before = useAgents.getState().byId;
    useAgents.setState({ byId: { a1: { id: 'a1', title: 'Add login' }, a2: { id: 'a2', title: 'Fix totals' } } as never });
    const retrying = [{ agentId: 'a1', error: 'index.lock exists', tries: 1, maxTries: 3, nextAt }];
    useLanding.setState({ status: { paused: false, projects: [held({ queued: [], retrying })] } });
    const { rerender } = render(<LandingHoldBar projectId="p1" boardId="b1" />);
    const retry = `Add login: Try 1 of 3 failed: index.lock exists. Next try ${formatResetTime(nextAt)}, or when main moves`;
    expect(screen.getByTestId('landing-waits').textContent).toBe(retry);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [held({ queued: [], retrying, stopped: [{ agentId: 'a2', why: 'tries', error: 'EBUSY', tries: 3 }] })] } });
    rerender(<LandingHoldBar projectId="p1" boardId="b1" />);
    const stopped = 'Fix totals: oIDE stopped after 3 tries: EBUSY. Merge it from Review';
    expect(screen.getByTestId('landing-waits').textContent).toBe(`${stopped} · and 1 more`);
    expect(screen.getByTestId('landing-waits').title).toBe(`${stopped}\n${retry}`);
    // Paused, no try has a time.
    useLanding.setState({ status: { paused: true, projects: [held({ queued: [], retrying })] } });
    rerender(<LandingHoldBar projectId="p1" boardId="b1" />);
    expect(screen.getByTestId('landing-waits').textContent).toBe('Add login: Try 1 of 3 failed: index.lock exists. The next try waits until landing resumes');
    useAgents.setState({ byId: before });
  });
});

describe('LandingHoldActions (each hold has the button that fixes it)', () => {
  const buttons = (reason: LocalLandingHold) => {
    const view = render(<LandingHoldActions projectId="p1" reason={reason} className="" />);
    const names = screen.queryAllByRole('button').map((b) => b.textContent);
    view.unmount();
    return names;
  };

  // A new hold fails here until it has an action (or, when it ends by itself, a sentence that says so and a case here).
  it.each(LOCAL_LANDING_HOLDS.filter((h) => h !== 'paused'))('%s has an action', (reason) => {
    expect(localLandingHoldActions(reason).length).toBeGreaterThan(0);
    expect(buttons(reason)).toHaveLength(localLandingHoldActions(reason).length);
  });

  it('names what fixes each hold, and Show changes only where there is something to see', () => {
    expect(Object.fromEntries(LOCAL_LANDING_HOLDS.map((h) => [h, buttons(h)]))).toEqual({
      paused: [],
      main_dirty: ['Show changes'],
      main_not_base: ['Change how work lands'],
      no_upstream: ['Change how work lands'],
      main_behind: ['Show changes'],
      main_ahead: ['Show changes'],
      no_checks: ['Review and accept checks'],
      push_refused: ['Try again', 'Change how work lands'],
      no_identity: ['Copy commands'],
    });
  });

  it('Review and accept checks only opens the project’s Checks block: nothing is accepted from here', () => {
    const invoke = vi.spyOn(oide, 'invoke');
    render(<LandingHoldActions projectId="p1" reason="no_checks" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review and accept checks' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'checks', projectId: 'p1' } });
    expect(invoke).not.toHaveBeenCalledWith('checks.accept', expect.anything());
  });

  it('Try again asks main for this project only and shows its answer; Change how work lands opens that block', async () => {
    const answer = { paused: false, projects: [held({ push: true })] };
    const invoke = vi.spyOn(oide, 'invoke').mockResolvedValue(answer as never);
    render(<LandingHoldActions projectId="p1" reason="push_refused" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(useLanding.getState().status).toEqual(answer));
    expect(invoke.mock.calls).toEqual([['landing.retry', { projectId: 'p1' }]]);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Change how work lands' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Change how work lands' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'landing', projectId: 'p1' } });
  });
});

describe('landing hold text', () => {
  it('names the operation, the conflicted files, how many more, the worktree and the branch', () => {
    expect(localLandingHoldDetailText('main_dirty', { operation: 'rebase', files: ['a.ts', 'b.ts'] })).toBe('a rebase is unfinished in the project folder, with conflicts in a.ts and b.ts: finish or abort it');
    expect(localLandingHoldDetailText('main_dirty', { files: ['a', 'b', 'c', 'd', 'e'], more: 3 })).toBe('a merge or rebase is unfinished in the project folder, with conflicts in a, b, c, d, e and 3 more: finish or abort it');
    expect(localLandingHoldDetailText('main_dirty', {})).toBe('a merge or rebase is unfinished in the project folder: finish or abort it');
    expect(localLandingHoldDetailText('main_dirty', { operation: 'cherry-pick', folder: '/wt/main' })).toBe('a cherry-pick is unfinished in /wt/main: finish or abort it');
    expect(localLandingHoldDetailText('main_dirty', { operation: 'am' })).toBe('a patch (git am) is unfinished in the project folder: finish or abort it');
    expect(localLandingHoldDetailText('main_not_base', { branch: 'develop' })).toBe('the branch develop does not exist on this computer');
    expect(localLandingHoldDetailText('main_not_base')).toBe('the base branch does not exist on this computer');
    expect(localLandingHoldLine(held({ holding: 'main_behind', queued: [] }))).toBe('Landing holds: main is behind its remote: pull first · 0 waiting');
    expect(localLandingHoldLine(held({}))).toBeUndefined();
  });
});
