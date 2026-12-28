// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TermSession } from '../../stores/terminals';

const invoke = vi.hoisted(() => vi.fn(async (_command: string, _input?: unknown): Promise<unknown> => ({})));
vi.mock('../../lib/bridge', () => ({ oide: { on: () => () => {}, invoke } }));
// xterm does not run in jsdom: the tab strip is what is tested here.
vi.mock('./TerminalView', () => ({ default: ({ label }: { label: string }) => <div>{label}</div> }));

const { useTerminals } = await import('../../stores/terminals');
const { TerminalTabs } = await import('./TerminalTabs');

const GROUP = 'files';

function seed(list: Array<Pick<TermSession, 'key' | 'title' | 'kind' | 'status'>>): void {
  const sessions = Object.fromEntries(list.map((s) => [s.key, { ...s, group: GROUP, cwd: '/code/app', terminalId: `t-${s.key}` } satisfies TermSession]));
  useTerminals.setState({ sessions, groups: { [GROUP]: { order: list.map((s) => s.key), active: list[0]?.key, open: true, seq: list.length } } });
}
const keys = () => useTerminals.getState().groups[GROUP]?.order ?? [];
const kills = () => invoke.mock.calls.filter(([c]) => c === 'terminal.kill').map(([, i]) => i);

beforeEach(() => invoke.mockClear());
afterEach(cleanup);

describe('Closing a terminal tab', () => {
  it('asks in the app before stopping a running script; Cancel keeps it running and focus where it was', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    seed([
      { key: 'dev', title: 'dev', kind: 'script', status: 'running' },
      { key: 'sh', title: 'Terminal 1', kind: 'shell', status: 'running' },
    ]);
    render(<TerminalTabs group={GROUP} label="Terminals" newCwd="/code/app" visible />);

    const closeDev = screen.getByRole('button', { name: 'Close dev' });
    closeDev.focus();
    fireEvent.click(closeDev);
    const dialog = screen.getByRole('dialog', { name: 'Stop dev?' });
    expect(dialog.textContent).toContain('Its process stops and the output in this tab is lost.');
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    // Esc is Cancel: the script keeps running, focus goes back to the close button.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(keys()).toEqual(['dev', 'sh']);
    expect(kills()).toEqual([]);
    expect(document.activeElement).toBe(closeDev);

    // Cancel does the same.
    fireEvent.click(closeDev);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(keys()).toEqual(['dev', 'sh']);
    expect(kills()).toEqual([]);

    // Delete on the tab asks too; Stop and close kills it and hands focus to the neighbour tab.
    fireEvent.keyDown(screen.getByRole('tab', { name: /dev/ }), { key: 'Delete' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop and close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(keys()).toEqual(['sh']);
    expect(kills()).toEqual([{ terminalId: 't-dev' }]);
    await waitFor(() => expect(document.activeElement?.id).toBe('term-tab-sh'));
    confirm.mockRestore();
  });

  it('closes an idle shell or a finished script without asking', () => {
    seed([
      { key: 'sh', title: 'Terminal 1', kind: 'shell', status: 'running' },
      { key: 'build', title: 'build', kind: 'script', status: 'exited' },
    ]);
    render(<TerminalTabs group={GROUP} label="Terminals" newCwd="/code/app" visible />);

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(keys()).toEqual(['build']);
    fireEvent.click(screen.getByRole('button', { name: 'Close build' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(keys()).toEqual([]);
  });
});

describe('Terminal tabs by touch', () => {
  it('every tab has a visible close button of 44px, the ones in the background too', () => {
    seed([
      { key: 'a', title: 'Terminal 1', kind: 'shell', status: 'running' },
      { key: 'b', title: 'Terminal 2', kind: 'shell', status: 'running' },
    ]);
    render(<TerminalTabs group={GROUP} label="Terminals" newCwd="/code/app" visible />);
    // jsdom has no layout: the classes say it here, e2e/phone-terminal.spec.ts measures it.
    const classes = (name: string) => [...screen.getByRole('button', { name }).classList];
    expect(classes('Close Terminal 1')).toEqual(expect.arrayContaining(['touch:w-11', 'touch:h-11', 'opacity-100']));
    // Hidden until hover with a mouse, always there by touch.
    expect(classes('Close Terminal 2')).toEqual(expect.arrayContaining(['touch:w-11', 'touch:h-11', 'opacity-0', 'touch:opacity-100']));
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 2' }));
    expect(keys()).toEqual(['a']);
  });
});
