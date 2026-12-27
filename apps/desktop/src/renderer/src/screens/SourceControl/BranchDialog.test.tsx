// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchList } from '@oide/protocol';
import SourceControlScreen from './index';
import { branchGroups, newBranchName } from './BranchDialog';
import { setupMockApp, stubPhone } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openSwitcher() {
  const oide = await screen.findByRole('region', { name: 'oide' });
  await within(oide).findByText('2 behind origin');
  fireEvent.click(within(oide).getByRole('button', { name: 'Switch branch in oide, now on main' }));
  const dialog = await screen.findByRole('dialog', { name: 'Switch branch' });
  await within(dialog).findByRole('region', { name: 'Branches' });
  return { oide, dialog };
}

describe('Switch branch (Source control branch chip)', () => {
  it('lists local, remote and agent branches and switches to a local one', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const { oide, dialog } = await openSwitcher();

    expect(within(dialog).getByText(/Your uncommitted change comes along/)).toBeTruthy();
    const local = within(dialog).getByRole('region', { name: 'Branches' });
    const current = within(local).getByRole('button', { name: /main/ });
    expect(current.getAttribute('aria-current')).toBe('true');
    expect((current as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByRole('region', { name: 'Remote branches' })).toBeTruthy();
    // Agent branches are checked out in their worktrees: listed, not pickable.
    const agentRow = within(within(dialog).getByRole('region', { name: 'Agent branches' })).getByRole('button', { name: /oide\/shell-layout/ });
    expect((agentRow as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      fireEvent.click(within(local).getByRole('button', { name: /release\/1\.1/ }));
    });
    expect(invoke).toHaveBeenCalledWith('git.switchBranch', { projectId: 'oide', branch: 'release/1.1', source: 'local' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch branch' })).toBeNull());
    expect(await within(oide).findByRole('button', { name: 'Switch branch in oide, now on release/1.1' })).toBeTruthy();
  });

  it('checks out a remote branch, and creates a new branch from what was typed', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    let { dialog } = await openSwitcher();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /origin\/fix\/windows-paths/ }));
    });
    expect(invoke).toHaveBeenCalledWith('git.switchBranch', { projectId: 'oide', branch: 'origin/fix/windows-paths', source: 'remote' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch branch' })).toBeNull());

    const oide = screen.getByRole('region', { name: 'oide' });
    fireEvent.click(await within(oide).findByRole('button', { name: 'Switch branch in oide, now on fix/windows-paths' }));
    dialog = await screen.findByRole('dialog', { name: 'Switch branch' });
    await within(dialog).findByRole('region', { name: 'Branches' });
    const filter = within(dialog).getByRole('textbox', { name: 'Find or create a branch' });
    fireEvent.change(filter, { target: { value: 'feature new thing' } });
    expect(within(dialog).getByRole('button', { name: /Create branch feature-new-thing/ })).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(filter, { key: 'Enter' });
    });
    expect(invoke).toHaveBeenCalledWith('git.switchBranch', { projectId: 'oide', branch: 'feature-new-thing', source: 'new' });
    expect(await within(oide).findByRole('button', { name: 'Switch branch in oide, now on feature-new-thing' })).toBeTruthy();
  });

  it('focuses the filter with a mouse, and not by touch: the keyboard would open over the list', async () => {
    await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const { dialog } = await openSwitcher();
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'Find or create a branch' })));

    cleanup();
    stubPhone();
    render(<SourceControlScreen />);
    const { dialog: byTouch } = await openSwitcher();
    await waitFor(() => expect(document.activeElement).toBe(within(byTouch).getByRole('button', { name: 'Cancel' })));
  });

  it('keeps the dialog open with git\'s reason when the switch fails', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'source-control', params: {} });
    invoke.mockImplementation(async (cmd: string, input: unknown) => {
      if (cmd === 'git.switchBranch') throw new Error('[git_failed] Your uncommitted changes to CLAUDE.md would be overwritten by release/1.1. Commit or revert them, then switch again.');
      return real(cmd as never, input as never);
    });
    render(<SourceControlScreen />);
    const { dialog } = await openSwitcher();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /release\/1\.1/ }));
    });
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/would be overwritten by release\/1\.1/);
    expect(screen.getByRole('dialog', { name: 'Switch branch' })).toBeTruthy();
  });
});

describe('branch switcher helpers', () => {
  const list: BranchList = {
    current: 'main',
    local: [
      { name: 'feature', current: false },
      { name: 'main', current: true, upstream: 'origin/main' },
      { name: 'oide/agent', current: false, worktree: '/wt/agent' },
    ],
    remote: [{ name: 'origin/remote-x', remote: 'origin', branch: 'remote-x' }],
  };

  it('groups and filters branches, current first', () => {
    const groups = branchGroups(list, '');
    expect(groups.map((g) => g.title)).toEqual(['Branches', 'Remote branches', 'Agent branches']);
    expect(groups[0]!.rows.map((r) => r.ref)).toEqual(['main', 'feature']);
    expect(groups[2]!.rows[0]!.blocked).toMatch(/\/wt\/agent/);
    expect(branchGroups(list, 'REMOTE').map((g) => g.title)).toEqual(['Remote branches']);
    expect(branchGroups(undefined, '')).toEqual([]);
  });

  it('offers a new branch only for a valid name that does not exist yet', () => {
    expect(newBranchName('  my fix ', list)).toBe('my-fix');
    expect(newBranchName('feature', list)).toBeUndefined();
    expect(newBranchName('a..b', list)).toBeUndefined();
    expect(newBranchName('-x', list)).toBeUndefined();
    expect(newBranchName('x.lock', list)).toBeUndefined();
    expect(newBranchName('', list)).toBeUndefined();
    // A remote-only name is fine: it becomes a new local branch from HEAD.
    expect(newBranchName('remote-x', list)).toBe('remote-x');
  });
});
