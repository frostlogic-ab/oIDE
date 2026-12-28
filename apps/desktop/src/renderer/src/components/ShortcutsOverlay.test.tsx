// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { Keymap, keymap } from '../lib/keymap';
import { shortcutGroups } from '../lib/shortcuts';
import { trackShortcutsOverlay } from '../lib/telemetry';
import { useKeymapScope } from '../lib/useKeymap';
import { useRouter } from '../stores/router';
import { useShortcutsOverlay } from '../stores/shortcutsOverlay';
import { ShortcutsOverlay } from './ShortcutsOverlay';

vi.mock('../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../lib/telemetry')>()), trackShortcutsOverlay: vi.fn() }));

installFallbackBridge({ invoke: async () => null, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);

let km: Keymap;
beforeEach(() => {
  km = new Keymap({ isMac: false });
  useShortcutsOverlay.setState({ open: false });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  vi.mocked(trackShortcutsOverlay).mockClear();
});
afterEach(cleanup);

const open = () => act(() => useShortcutsOverlay.getState().show('key'));
const headings = (dialog: HTMLElement) => within(dialog).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);

describe('shortcutGroups', () => {
  it('lists the current screen first and leaves out actions without a key', () => {
    const wall = shortcutGroups(km, 'wall').map((g) => g.id);
    expect(wall.slice(0, 2)).toEqual(['wall', 'global']);
    const files = shortcutGroups(km, 'files').map((g) => g.id);
    expect(files[0]).toBe('files');
    expect(shortcutGroups(km, 'focus').map((g) => g.id).slice(0, 3)).toEqual(['focus', 'wall', 'global']);
    km.setOverrides({ 'nav.back': [] });
    const global = shortcutGroups(km, 'wall').find((g) => g.id === 'global')!;
    expect(global.rows.map((r) => r.action)).not.toContain('nav.back');
  });

  it('applies rebinds and marks them', () => {
    km.setOverrides({ 'agent.next': ['Ctrl+ArrowDown'] });
    const row = shortcutGroups(km, 'wall').flatMap((g) => g.rows).find((r) => r.action === 'agent.next')!;
    expect(row).toMatchObject({ label: 'Next agent', combos: ['Ctrl ↓'], custom: true });
  });

  it('filters by name, key and group', () => {
    const actions = (q: string) => shortcutGroups(km, 'wall', q).flatMap((g) => g.rows.map((r) => r.action));
    // Both by their group, Agents.
    expect(actions('next agent')).toEqual(['agent.next', 'agent.nextNeedsYou']);
    expect(actions('next change')).toEqual(['review.nextHunk']);
    expect(actions('ctrl k')).toContain('commandBar.open');
    expect(actions('ctrl k')).not.toContain('agent.next');
    expect(actions('review')).toEqual(expect.arrayContaining(['review.nextFile', 'review.prevHunk']));
    expect(actions('zzz')).toEqual([]);
  });

  it('shows ? for the key that opens the overlay', () => {
    const row = shortcutGroups(km, 'wall').flatMap((g) => g.rows).find((r) => r.action === 'shortcuts.show')!;
    expect(row.combos).toEqual(['?']);
  });
});

describe('ShortcutsOverlay', () => {
  it('renders nothing until opened, then a labelled dialog with the groups, current screen first', () => {
    render(<ShortcutsOverlay km={km} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(headings(dialog).slice(0, 2)).toEqual(['Agents', 'Everywhere']);
    expect(within(dialog).getByText('Next agent')).toBeTruthy();
    expect(within(dialog).getByText('Search agents')).toBeTruthy();
    // Prefixes of the action names are dropped inside their group.
    expect(within(dialog).queryByText(/^Files: /)).toBeNull();
  });

  it('puts the group of the current screen first', () => {
    useRouter.setState({ route: { screen: 'files', params: {} }, back: [], forward: [] });
    render(<ShortcutsOverlay km={km} />);
    open();
    expect(headings(screen.getByRole('dialog'))[0]).toBe('Files');
  });

  it('shows the user\'s rebinds and follows later ones', () => {
    km.setOverrides({ 'commandBar.open': ['Mod+P'] });
    render(<ShortcutsOverlay km={km} />);
    open();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Ctrl P')).toBeTruthy();
    act(() => km.setOverrides({ 'commandBar.open': ['Mod+O'] }));
    expect(within(dialog).getByText('Ctrl O')).toBeTruthy();
    expect(within(dialog).queryByText('Ctrl P')).toBeNull();
  });

  it('filters, and says when nothing matches', async () => {
    render(<ShortcutsOverlay km={km} />);
    open();
    const dialog = screen.getByRole('dialog');
    const filter = within(dialog).getByRole('searchbox', { name: 'Filter shortcuts' });
    await waitFor(() => expect(document.activeElement).toBe(filter));
    fireEvent.change(filter, { target: { value: 'terminal' } });
    expect(headings(dialog)).toEqual(['Files']);
    fireEvent.change(filter, { target: { value: 'qqq' } });
    expect(within(dialog).getByRole('status').textContent).toContain('No shortcuts match');
  });

  it('closes with Esc and with the close button, and gives focus back', () => {
    render(
      <>
        <button type="button">Opener</button>
        <ShortcutsOverlay km={km} />
      </>,
    );
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    open();
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Filter shortcuts' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps Tab inside the dialog', () => {
    render(<ShortcutsOverlay km={km} />);
    open();
    const dialog = screen.getByRole('dialog');
    const close = within(dialog).getByRole('button', { name: 'Close' });
    const link = within(dialog).getByRole('button', { name: 'Edit in Settings' });
    link.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    close.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('Edit in Settings closes it and opens Settings › Keyboard shortcuts', () => {
    render(<ShortcutsOverlay km={km} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit in Settings' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'keys' } });
  });

  it('a modal scope keeps keys from the screen underneath while open', () => {
    const seen = vi.fn();
    function Screen() {
      useKeymapScope('test-screen', { 'agent.next': () => seen() });
      return null;
    }
    // The scopes live on the global keymap; the overlay pushes its own on top.
    render(
      <>
        <Screen />
        <ShortcutsOverlay km={km} />
      </>,
    );
    keymap.handleKeyDown({ key: 'j', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, preventDefault: () => {} });
    expect(seen).toHaveBeenCalledTimes(1);
    open();
    keymap.handleKeyDown({ key: 'j', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, preventDefault: () => {} });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('counts the opening once per open, by how it was opened', () => {
    render(<ShortcutsOverlay km={km} />);
    act(() => useShortcutsOverlay.getState().show('command'));
    act(() => useShortcutsOverlay.getState().show('key'));
    expect(trackShortcutsOverlay).toHaveBeenCalledTimes(1);
    expect(trackShortcutsOverlay).toHaveBeenCalledWith('command');
  });
});

describe('by touch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says first that shortcuts need a hardware keyboard, and does not open the on-screen one', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', addEventListener: () => undefined, removeEventListener: () => undefined }));
    render(<ShortcutsOverlay km={km} />);
    open();
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const line = within(dialog).getByText(/^Shortcuts need a hardware keyboard/);
    expect(line.compareDocumentPosition(within(dialog).getByRole('searchbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(within(dialog).getByRole('searchbox'));
  });

  it('with a mouse it says nothing of the kind', () => {
    render(<ShortcutsOverlay km={km} />);
    open();
    expect(screen.queryByText(/hardware keyboard/)).toBeNull();
  });
});
