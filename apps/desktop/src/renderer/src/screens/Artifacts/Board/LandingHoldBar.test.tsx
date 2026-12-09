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
    useLanding.setState({ status: { paused: false, projects: [held({ holding: 'main_dirty', holdingSince: 1, holdingDetail: { files: ['.oide/config.json'] } })] } });
    render(<LandingHoldBar projectId="p1" />);
    expect(screen.getByTestId('landing-hold-line').textContent).toBe('Landing holds: main has local changes in .oide/config.json · 27 waiting');
    fireEvent.click(screen.getByRole('button', { name: /Show changes/ }));
    expect(showMainChanges).toHaveBeenCalledWith('p1');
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
  it('names the files, how many more, and the branch', () => {
    expect(localLandingHoldDetailText('main_dirty', { files: ['a.ts', 'b.ts'] })).toBe('main has local changes in a.ts and b.ts');
    expect(localLandingHoldDetailText('main_dirty', { files: ['a', 'b', 'c', 'd', 'e'], more: 3 })).toBe('main has local changes in a, b, c, d, e and 3 more');
    expect(localLandingHoldDetailText('main_dirty', {})).toBe('main has local changes');
    expect(localLandingHoldDetailText('main_not_base', { branch: 'feature/x' })).toBe('the project folder is on feature/x, not the base branch');
    expect(localLandingHoldLine(held({ holding: 'main_behind', queued: [] }))).toBe('Landing holds: main is behind its remote: pull first · 0 waiting');
    expect(localLandingHoldLine(held({}))).toBeUndefined();
  });
});
