// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LOCAL_LANDING_HOLDS, localLandingHoldActions, localLandingHoldDetailText, localLandingHoldLine, type LocalLandingHold, type LocalLandingProjectStatus } from '@oide/protocol';
import { useLanding } from '../../../stores/landing';
import { oide } from '../../../lib/bridge';
import { showMainChanges } from '../../../lib/showChanges';
import { useRouter } from '../../../stores/router';
import { LandingHoldActions, LandingHoldBar } from './LandingHoldBar';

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
    render(<LandingHoldBar projectId="p1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: a merge is unfinished in the project folder, with conflicts in .oide/config.json: finish or abort it · 27 waiting');
    fireEvent.click(screen.getByRole('button', { name: /Show changes/ }));
    expect(showMainChanges).toHaveBeenCalledWith('p1');
  });

  it('a missing base branch is named', () => {
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'main_not_base', holdingSince: 1, holdingDetail: { branch: 'develop' }, queued: ['a1'] })] } });
    render(<LandingHoldBar projectId="p1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: the branch develop does not exist on this computer · 1 waiting');
  });

  it('shows nothing while the queue moves, is paused, or or for another project', () => {
    const { rerender } = render(<LandingHoldBar projectId="p1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: true, projects: [held({ holding: 'paused' })] } });
    rerender(<LandingHoldBar projectId="p1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [held({ projectId: 'p2', holding: 'main_dirty' })] } });
    rerender(<LandingHoldBar projectId="p1" />);
    expect(screen.queryByTestId('landing-hold')).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'no_checks', queued: ['a1'] })] } });
    rerender(<LandingHoldBar projectId="p1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: the project has no accepted checks: oIDE merges only after they pass · 1 waiting');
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
