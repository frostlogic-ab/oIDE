// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { localLandingHoldDetailText, localLandingHoldLine, type LocalLandingProjectStatus } from '@oide/protocol';
import { useLanding } from '../../../stores/landing';
import { showMainChanges } from '../../../lib/showChanges';
import { LandingHoldBar } from './LandingHoldBar';

vi.mock('../../../lib/showChanges', () => ({ showMainChanges: vi.fn() }));

const waiting = Array.from({ length: 27 }, (_, i) => `a${i}`);
const held = (p: Partial<LocalLandingProjectStatus>): LocalLandingProjectStatus => ({ projectId: 'p1', push: false, queued: waiting, ...p });

beforeEach(() => {
  vi.mocked(showMainChanges).mockClear();
  useLanding.setState({ status: { paused: false, projects: [] } });
});
afterEach(cleanup);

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

  it('shows nothing while the queue moves, is paused, or for another project; no Show changes without checks', () => {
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
    expect(screen.queryByRole('button', { name: /Show changes/ })).toBeNull();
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
