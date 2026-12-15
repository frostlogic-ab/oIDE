// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { setupMockApp } from '../../SourceControl/testing';
import { useWall } from '../wallState';
import { ProjectSidebar } from './ProjectSidebar';

afterEach(cleanup);

describe('Projects sidebar Pull button', () => {
  it('offers Pull on a project behind its upstream (after the background fetch) and pulls from the sidebar', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);

    // Mock data: oide's main is 2 behind origin/main; billing-api is up to date.
    const oide = await screen.findByRole('group', { name: 'oide' });
    const pull = await within(oide).findByRole('button', { name: 'Pull 2 new commits into oide' });
    expect(pull.title).toMatch(/main is 2 behind origin\/main/);
    expect(within(screen.getByRole('group', { name: 'billing-api' })).queryByRole('button', { name: /^Pull/ })).toBeNull();

    await act(async () => {
      fireEvent.click(pull);
    });
    expect(invoke).toHaveBeenCalledWith('git.pull', { projectId: 'oide', from: 'sidebar' });
    await waitFor(() => expect(within(oide).queryByRole('button', { name: /^Pull/ })).toBeNull());
  });

  it('shows Pull once a background fetch reports new commits (git.changed)', async () => {
    const { bridge, real } = await setupMockApp();
    render(<ProjectSidebar />);
    const billing = await screen.findByRole('group', { name: 'billing-api' });
    await waitFor(() => expect(within(billing).queryByRole('button', { name: /^Pull/ })).toBeNull());

    vi.mocked(bridge.invoke).mockImplementation(((cmd: string, input: unknown) =>
      cmd === 'git.sync' && (input as { projectId: string }).projectId === 'billing-api'
        ? Promise.resolve({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 1, dirtyFiles: [] })
        : real(cmd as never, input as never)) as never);
    await act(async () => {
      bridge.emit('git.changed', { projectId: 'billing-api' });
    });
    expect(await within(billing).findByRole('button', { name: 'Pull 1 new commit into billing-api' })).toBeTruthy();
  });
});

describe('Projects sidebar agent rows: the agent menu', () => {
  const agentRow = async (title: string) => within(await screen.findByRole('group', { name: 'oide' })).getByRole('button', { name: title });

  it('a right-click opens the agent menu for that agent, and Stop stops it', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.contextMenu(await agentRow('Build the window shell layout'));
    const menu = screen.getByRole('menu', { name: 'Actions for Build the window shell layout' });
    const labels = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Open in Focus', 'Rename…', 'Pause', 'Stop', 'Compact…']));
    // A running agent cannot be archived, and the project's own actions are not here.
    expect(labels).not.toContain('Archive');
    expect(labels).not.toContain('New agent…');
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.stop', { agentId: 'a-shell' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens from the keyboard (Menu key) and Compact… asks first through the Wall', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.keyDown(await agentRow('Draft the extension manifest schema'), { key: 'ContextMenu' });
    const menu = screen.getByRole('menu', { name: 'Actions for Draft the extension manifest schema' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Compact…' }));
    expect(useWall.getState().compactFor).toBe('a-manifest');
  });
});

describe('Projects sidebar right-click menu', () => {
  const openMenu = async (name: string) => {
    const group = await screen.findByRole('group', { name });
    fireEvent.contextMenu(within(group).getByRole('button', { name: new RegExp(`^${name}`) }));
    return screen.getByRole('menu', { name: `Actions for ${name}` });
  };
  const item = (menu: HTMLElement, name: string | RegExp) => within(menu).getByRole('menuitem', { name });

  it('offers git, folder and remove actions; Fetch and Push run on the main checkout', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' }); // sync state loaded
    let menu = await openMenu('oide');
    const labels = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(labels).toEqual([
      'New agent…',
      'Fetch',
      'Pull2',
      'Commit…1',
      'Push',
      'Open in Source control',
      'Open terminal',
      expect.stringMatching(/^(Reveal in|Open containing)/),
      'Copy path',
      'Remove from oIDE…',
      'Remove & delete folder…',
    ]);
    await act(async () => {
      fireEvent.click(item(menu, 'Fetch'));
    });
    expect(invoke).toHaveBeenCalledWith('git.fetch', { projectId: 'oide' });
    expect(screen.queryByRole('menu')).toBeNull();

    menu = await openMenu('oide');
    await act(async () => {
      fireEvent.click(item(menu, 'Push'));
    });
    // Diverged-or-not decides between git.push and the dialog; oide is only behind, so it pushes.
    expect(invoke).toHaveBeenCalledWith('git.push', { projectId: 'oide' });
  });

  it('opens the Commit dialog with the uncommitted files, and Commit is off when there are none', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' });
    expect((item(await openMenu('billing-api'), /^Commit/) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(item(await openMenu('oide'), /^Commit/));
    const dialog = await screen.findByRole('dialog', { name: 'Commit to main' });
    expect(within(dialog).getByText('CLAUDE.md')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Commit message'), { target: { value: 'Update notes' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Commit' }));
    });
    expect(invoke).toHaveBeenCalledWith('git.commit', { projectId: 'oide', message: 'Update notes', files: undefined });
  });

  it('New agent opens Spawn on the project', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.click(item(await openMenu('billing-api'), 'New agent…'));
    expect(useRouter.getState().route).toEqual({ screen: 'spawn', params: { projectId: 'billing-api' } });
  });

  it('opens from the keyboard (Shift+F10)', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const group = await screen.findByRole('group', { name: 'oide' });
    fireEvent.keyDown(within(group).getByRole('button', { name: /^oide/ }), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Actions for oide' })).toBeTruthy();
  });

  it('Remove from oIDE asks first when the project has agents, then removes it only from oIDE', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.click(item(await openMenu('oide'), 'Remove from oIDE…'));
    const dialog = await screen.findByRole('dialog', { name: 'Remove oide from oIDE?' });
    expect(within(dialog).getByText(/worktree folders and branches stay on disk/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    });
    expect(invoke).toHaveBeenCalledWith('projects.remove', { projectId: 'oide' });
    expect(invoke).not.toHaveBeenCalledWith('projects.delete', expect.anything());
    await waitFor(() => expect(screen.queryByRole('group', { name: 'oide' })).toBeNull());
    expect(useProjects.getState().list.some((p) => p.id === 'oide')).toBe(false);
  });

  it('Remove & delete needs the project name typed before it deletes', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' });
    fireEvent.click(item(await openMenu('oide'), 'Remove & delete folder…'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete oide?' });
    expect(within(dialog).getByText('1 uncommitted file.')).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: 'Delete folder' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const field = within(dialog).getByLabelText('Type oide to confirm');
    fireEvent.change(field, { target: { value: 'oid' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'oide' } });
    expect(confirm.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(invoke).toHaveBeenCalledWith('projects.delete', { projectId: 'oide', confirmName: 'oide' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('group', { name: 'oide' })).toBeNull();
  });
});
