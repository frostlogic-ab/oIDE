// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY } from '@oide/ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { OideBridge, WebBrowseResult, WebDialogRequest } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { WebDialogs, matchesFilters } from './WebDialogs';

/** Web mode's dialogs (wiki web-mode.md) against a fake bridge with a small folder tree; the layout is in e2e/phone-dialogs.spec.ts. */

const TREE: Record<string, Array<{ name: string; dir: boolean }>> = {
  '/code': [
    { name: 'clients', dir: true },
    { name: 'notes.txt', dir: false },
    { name: 'logo.png', dir: false },
  ],
  '/code/clients': [{ name: 'shop', dir: true }],
  '/code/clients/shop': [],
};

const listeners = new Map<string, (payload: never) => void>();
const answered = vi.fn(async (_input: unknown): Promise<unknown> => ({ ok: true }));

function browse(path = '/code'): WebBrowseResult {
  const entries = TREE[path];
  if (!entries) throw new Error('[not_found] That folder does not exist');
  return { path, parent: path === '/code' ? null : path.slice(0, path.lastIndexOf('/')), root: '/code', entries, truncated: false };
}

beforeEach(() => {
  listeners.clear();
  answered.mockClear();
  installFallbackBridge({
    invoke: async (command: string, input: unknown) => (command === 'web.browse' ? browse((input as { path?: string }).path) : answered(input)),
    on: (event: string, listener: (payload: never) => void) => {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    platform: 'linux',
  } as unknown as OideBridge);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function ask(request: Omit<WebDialogRequest, 'id'>): void {
  render(<WebDialogs />);
  act(() => listeners.get('web.dialog')!({ id: 'd1', ...request } as never));
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
/** Looked up on the page each time: every folder has a list of its own. */
const row = (name: string) => screen.findByRole('button', { name });

describe('the folder and file picker', () => {
  it('opens folder after folder by its rows, shows the whole path, and answers with the folder on screen', async () => {
    ask({ kind: 'pickFolder', title: 'Open a project folder' });
    fireEvent.click(await row('clients'));
    fireEvent.click(await row('shop'));
    await waitFor(() => expect(screen.getByTestId('picker-path').textContent).toBe('/code/clients/shop'));
    expect(screen.getByText('Nothing here.')).toBeTruthy();
    fireEvent.click(button('Select this folder'));
    await waitFor(() => expect(answered).toHaveBeenCalledWith({ id: 'd1', answer: { kind: 'paths', paths: ['/code/clients/shop'] } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lists only folders for a folder, goes up, and starts each folder at the top of its list', async () => {
    ask({ kind: 'pickFolder', title: 'Open a project folder' });
    const list = (await row('clients')).closest('ul')!;
    expect(within(list).queryByRole('button', { name: 'notes.txt' })).toBeNull();
    expect(button('Up one folder').disabled).toBe(true);
    list.scrollTop = 120;
    fireEvent.click(await row('clients'));
    await row('shop');
    expect(screen.getByRole('list', { name: 'Folder contents' }).scrollTop).toBe(0);
    fireEvent.click(button('Up one folder'));
    expect(await row('clients')).toBeTruthy();
  });

  it('goes to a typed path, and says why it cannot', async () => {
    ask({ kind: 'pickFolder', title: 'Open a project folder' });
    await row('clients');
    const path = screen.getByLabelText('Path');
    // A phone's keyboard would otherwise write "/Code".
    expect(path.getAttribute('autocapitalize')).toBe('none');
    fireEvent.change(path, { target: { value: '/nowhere' } });
    fireEvent.click(button('Go'));
    expect((await screen.findByRole('alert')).textContent).toContain('That folder does not exist');
    fireEvent.change(path, { target: { value: '/code/clients' } });
    fireEvent.submit(path.closest('form')!);
    expect(await row('shop')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('picks files that match the filter, and waits for one', async () => {
    ask({ kind: 'pickFiles', title: 'Add images', filters: [{ name: 'Images', extensions: ['png'] }] });
    const logo = await row('logo.png');
    expect(screen.queryByRole('button', { name: 'notes.txt' })).toBeNull();
    expect(button('Choose files').disabled).toBe(true);
    fireEvent.click(logo);
    fireEvent.click(button('Choose 1 file'));
    await waitFor(() => expect(answered).toHaveBeenCalledWith({ id: 'd1', answer: { kind: 'paths', paths: ['/code/logo.png'] } }));
    expect(matchesFilters('photo.PNG', [{ name: 'Images', extensions: ['png'] }])).toBe(true);
  });
});

describe('a question', () => {
  const question = { kind: 'confirm' as const, title: 'Trust this project?', message: 'Do you trust shop?', detail: 'A trusted project may run its setup.', confirmLabel: 'Trust project' };
  let reach: (() => void) | undefined;

  /** A window where the end of the text is out of sight until `reach()`. */
  function smallWindow(query: string): void {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  }
  beforeEach(() => {
    reach = undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(tell: (entries: Array<{ isIntersecting: boolean }>) => void) {
          reach = () => tell([{ isIntersecting: true }]);
          tell([{ isIntersecting: false }]);
        }
        observe() {}
        disconnect() {}
      },
    );
  });

  it.each([PHONE_QUERY, '(pointer: coarse)'])('where %s, its button waits until the text was read to the end; Cancel does not', async (query) => {
    smallWindow(query);
    ask(question);
    expect(screen.getByText(question.detail)).toBeTruthy();
    expect(button('Trust project').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(false);
    const body = screen.getByText(question.message).parentElement!.parentElement!;
    const scrollBy = vi.fn();
    body.scrollBy = scrollBy as never;
    fireEvent.click(button('Read on'));
    expect(scrollBy).toHaveBeenCalledOnce();
    act(() => reach!());
    expect(screen.queryByRole('button', { name: 'Read on' })).toBeNull();
    fireEvent.click(button('Trust project'));
    await waitFor(() => expect(answered).toHaveBeenCalledWith({ id: 'd1', answer: { kind: 'confirm', ok: true } }));
  });

  it('each question is read for itself', () => {
    smallWindow(PHONE_QUERY);
    ask(question);
    act(() => reach!());
    expect(button('Trust project').disabled).toBe(false);
    act(() => {
      listeners.get('web.dialog')!({ ...question, id: 'd2', confirmLabel: 'Accept checks' } as never);
      listeners.get('web.dialogClosed')!({ id: 'd1' } as never);
    });
    expect(button('Accept checks').disabled).toBe(true);
  });

  it('with a mouse in a wide window it can be answered at once; closing it is Cancel', async () => {
    smallWindow('none');
    ask(question);
    expect(button('Trust project').disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Read on' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(answered).toHaveBeenCalledWith({ id: 'd1', answer: { kind: 'cancel' } }));
  });
});
