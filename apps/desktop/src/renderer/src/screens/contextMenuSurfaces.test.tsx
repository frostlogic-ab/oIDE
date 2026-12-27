// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackContextMenuOpened } from '../lib/telemetry';
import { setupMockApp } from './SourceControl/testing';
import { useFiles } from './Files/filesStore';
import FilesScreen from './Files/index';
import ReviewScreen from './Review/index';
import { ProjectSidebar } from './Wall/components/ProjectSidebar';
import WallScreen from './Wall/index';
import { useWall } from './Wall/wallState';

// Each right-click menu reports its own surface (`useContextMenu`'s onOpen → context_menu_opened).
vi.mock('../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../lib/telemetry')>()), trackContextMenuOpened: vi.fn() }));
// Monaco does not run in jsdom.
vi.mock('./Files/EditorPane', () => ({ default: () => null }));

const tracked = vi.mocked(trackContextMenuOpened);
const menu = () => screen.getByRole('menu');
const closeMenu = () => fireEvent.keyDown(within(menu()).getAllByRole('menuitem')[0]!, { key: 'Escape' });

beforeEach(() => {
  tracked.mockClear();
  useWall.setState({ view: 'active' });
});
afterEach(cleanup);

describe('right-click menu surfaces', () => {
  it('Wall project rows report wall_project, by pointer and by key', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const row = within(await screen.findByRole('group', { name: 'oide' })).getByRole('button', { name: /^oide/ });
    fireEvent.contextMenu(row);
    expect(menu().getAttribute('aria-label')).toBe('Actions for oide');
    closeMenu();
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Actions for oide' })).toBeTruthy();
    expect(tracked.mock.calls).toEqual([
      ['wall_project', 'pointer'],
      ['wall_project', 'key'],
    ]);
  });

  it('Wall sidebar agent rows report wall_sidebar_agent, by pointer and by key', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const row = within(await screen.findByRole('group', { name: 'oide' })).getByRole('button', { name: 'Build the window shell layout' });
    fireEvent.contextMenu(row);
    expect(menu().getAttribute('aria-label')).toBe('Actions for Build the window shell layout');
    closeMenu();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(tracked.mock.calls).toEqual([
      ['wall_sidebar_agent', 'pointer'],
      ['wall_sidebar_agent', 'key'],
    ]);
  });

  it('Wall tiles report wall_tile, by pointer and by key', async () => {
    await setupMockApp();
    render(<WallScreen />);
    const tile = await screen.findByRole('article', { name: 'Build the window shell layout' });
    fireEvent.contextMenu(tile);
    expect(menu().getAttribute('aria-label')).toBe('Actions for Build the window shell layout');
    closeMenu();
    fireEvent.keyDown(tile, { key: 'ContextMenu' });
    expect(tracked.mock.calls).toEqual([
      ['wall_tile', 'pointer'],
      ['wall_tile', 'key'],
    ]);
  });

  it('a subagent chip on a Wall tile reports subagent only, by pointer and by key', async () => {
    await setupMockApp();
    render(<WallScreen />);
    const tile = await screen.findByRole('article', { name: 'Build the window shell layout' });
    const chip = within(tile).getByRole('button', { name: /^Subagent Grid tests · / });
    fireEvent.contextMenu(chip);
    expect(menu().getAttribute('aria-label')).toBe('Actions for subagent Grid tests');
    closeMenu();
    fireEvent.keyDown(chip, { key: 'ContextMenu' });
    expect(tracked.mock.calls).toEqual([
      ['subagent', 'pointer'],
      ['subagent', 'key'],
    ]);
  });

  it('Files tabs report files_tab, and the tree rows and project headers files_tree', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('oide', '/Users/you/code/oide', 'README.md');
    render(<FilesScreen />);

    const tab = await screen.findByRole('tab', { name: /README\.md/ });
    fireEvent.contextMenu(tab);
    expect(menu().getAttribute('aria-label')).toBe('Actions for README.md');
    closeMenu();
    fireEvent.keyDown(tab, { key: 'ContextMenu' });
    closeMenu();
    expect(tracked.mock.calls).toEqual([
      ['files_tab', 'pointer'],
      ['files_tab', 'key'],
    ]);

    tracked.mockClear();
    const tree = await screen.findByRole('tree', { name: 'oide (main)' });
    const row = (await within(tree).findAllByRole('treeitem'))[0]!;
    fireEvent.contextMenu(row);
    expect(menu().getAttribute('aria-label')).toMatch(/^Actions for /);
    closeMenu();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    closeMenu();
    // The project header (its name button sits in it): the folder actions.
    fireEvent.contextMenu(screen.getByRole('button', { name: /^oide/, expanded: true }));
    expect(menu().getAttribute('aria-label')).toBe('Actions for oide');
    expect(tracked.mock.calls).toEqual([
      ['files_tree', 'pointer'],
      ['files_tree', 'key'],
      ['files_tree', 'pointer'],
    ]);
  });

  it('Review file rows report review_file, by pointer and by key', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);
    const row = await screen.findByTitle('src/webhooks/handler.ts');
    fireEvent.contextMenu(row);
    expect(menu().getAttribute('aria-label')).toBe('Actions for src/webhooks/handler.ts');
    closeMenu();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(tracked.mock.calls).toEqual([
      ['review_file', 'pointer'],
      ['review_file', 'key'],
    ]);
  });
});
