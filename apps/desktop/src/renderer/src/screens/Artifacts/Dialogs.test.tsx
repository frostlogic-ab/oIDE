// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ArtifactMeta, Project, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { DeleteDialog, NewArtifactDialog, RenameDialog } from './Dialogs';

const now = Date.now();
const projects = ['oide', 'billing-api'].map((id) => Project.parse({ id, name: id, path: `/code/${id}`, trusted: true, createdAt: now }));

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  throw new Error(`[not_implemented] ${command}`);
});

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    throw new Error(`[not_implemented] ${command}`);
  });
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: (() => () => {}) as OideBridge['on'],
    platform: 'win32',
  });
});
afterEach(cleanup);

/** The scrim is the dialog's parent: a mousedown whose target is the scrim itself. */
const scrim = () => screen.getByRole('dialog').parentElement as HTMLElement;

function setup() {
  const onClose = vi.fn();
  render(<NewArtifactDialog open onClose={onClose} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
  return { onClose };
}

describe('NewArtifactDialog scrim dismissal', () => {
  it('closes on a scrim click while the form is pristine', () => {
    const { onClose } = setup();
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click once a name is typed, and Esc, x and Cancel still close', () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Checkout flow' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).value).toBe('Checkout flow');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('keeps the dialog open after the project is changed, and closes again once it is back at the default', () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'billing-api' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'oide' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click after a link is typed', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'A claude.ai or Figma link' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: 'https://claude.ai/public/artifacts/abc' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes on a scrim click when only the import was opened', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click when files were dropped in', () => {
    const onClose = vi.fn();
    render(
      <NewArtifactDialog
        open
        onClose={onClose}
        projects={projects}
        defaultProjectId="oide"
        onCreated={() => {}}
        initialDrop={{ files: [{ path: 'C:\\Downloads\\index.html', name: 'index.html' }], images: [], problems: [] }}
      />,
    );
    expect(screen.getByText('1 file')).toBeTruthy();
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
  });
});

const meta = ArtifactMeta.parse({ id: 'art-1', slug: 'checkout', title: 'Checkout flow', kind: 'design', location: 'repo', version: 2, entry: 'index.html', createdAt: now, updatedAt: now });

/** A command that stays pending until the test settles it. */
function pendingCommand(name: string) {
  let resolve!: (v: unknown) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  invoke.mockImplementation(async (command: string) => {
    if (command === name) return promise;
    throw new Error(`[not_implemented] ${command}`);
  });
  return { resolve, reject };
}

describe('DeleteDialog', () => {
  it('waits for the delete: Cancel is disabled, Esc does not close, the button says Deleting…', async () => {
    const pending = pendingCommand('artifacts.delete');
    const onClose = vi.fn();
    const onDeleted = vi.fn();
    render(<DeleteDialog open meta={meta} onClose={onClose} onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const busy = (await screen.findByRole('button', { name: 'Deleting…' })) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([c]) => c === 'artifacts.delete')).toEqual([['artifacts.delete', { id: 'art-1' }]]);

    await act(async () => pending.resolve({ ok: true }));
    expect(onDeleted).toHaveBeenCalledWith('art-1');
  });

  it('shows the error in the dialog when the delete is refused, and Cancel works again', async () => {
    const pending = pendingCommand('artifacts.delete');
    const onClose = vi.fn();
    render(<DeleteDialog open meta={meta} onClose={onClose} onDeleted={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await act(async () => pending.reject(new Error('[failed] The folder is in use')));

    expect(await screen.findByText('The folder is in use')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('RenameDialog', () => {
  it('waits for the rename (Cancel disabled, Esc ignored) and shows its error in the dialog', async () => {
    const pending = pendingCommand('artifacts.rename');
    const onClose = vi.fn();
    render(<RenameDialog open meta={meta} onClose={onClose} onRenamed={() => {}} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Checkout v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(((await screen.findByRole('button', { name: 'Renaming…' })) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => pending.reject(new Error('[failed] Name is taken')));
    expect(await screen.findByText('Name is taken')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
