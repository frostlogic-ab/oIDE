// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '../../../stores/ui';
import { Markdown } from './Markdown';

const invokeOr = vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve({ opened: true, asked: false }));
vi.mock('../../../lib/bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/bridge')>()), invokeOr: (...args: unknown[]) => invokeOr(...args) }));

afterEach(() => {
  cleanup();
  invokeOr.mockReset();
  invokeOr.mockImplementation(() => Promise.resolve({ opened: true, asked: false }));
  useUi.setState({ toasts: [] });
});

const TEXT = 'See [the docs](https://example.com/docs), [local](http://localhost:5173/), https://github.com/o/r and [bad](javascript:alert(1)) or [anchor](#x).';

describe('chat Markdown links', () => {
  it('sends http(s) link clicks to main (shell.openLink), not only allow-listed hosts', () => {
    render(<Markdown text={TEXT} />);
    fireEvent.click(screen.getByRole('link', { name: 'the docs' }));
    fireEvent.click(screen.getByRole('link', { name: 'local' }));
    fireEvent.click(screen.getByRole('link', { name: 'https://github.com/o/r' }));
    expect(invokeOr.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['shell.openLink', { url: 'https://example.com/docs' }],
      ['shell.openLink', { url: 'http://localhost:5173/' }],
      ['shell.openLink', { url: 'https://github.com/o/r' }],
    ]);
  });

  it('never navigates the window and ignores other schemes', () => {
    render(<Markdown text={TEXT} />);
    const anchor = screen.getByRole('link', { name: 'anchor' });
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(invokeOr).not.toHaveBeenCalled();
  });

  it('says so when main refuses the link', async () => {
    invokeOr.mockImplementation(() => Promise.reject(new Error('[forbidden] Only http and https links can be opened')));
    render(<Markdown text={TEXT} />);
    fireEvent.click(screen.getByRole('link', { name: 'the docs' }));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['Could not open https://example.com/docs: Only http and https links can be opened']));
  });
});
