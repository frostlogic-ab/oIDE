// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useUi } from '../../stores/ui';
import { AccountsList } from './AccountsList';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../lib/web/bridge')>()), isWebMode: () => web.on }));

const invoke = vi.fn(async (command: string): Promise<unknown> => {
  if (command === 'accounts.remove') return { ok: true };
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' };
const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} });
const addButton = () => screen.getByRole('button', { name: '+ Add account' });

beforeEach(() => installFallbackBridge(bridge));
afterEach(() => cleanup());

describe('AccountsList', () => {
  it('keeps the Add account form closed until + Add account is chosen', () => {
    render(<AccountsList settings={settings} />);
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(addButton().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(addButton());
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(addButton().getAttribute('aria-expanded')).toBe('true');
  });

  it('startAdding: the form is open from the start, and Cancel closes it for good', () => {
    const { rerender } = render(<AccountsList settings={settings} startAdding />);
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(addButton().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(<AccountsList settings={{ ...settings }} startAdding />);
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(addButton().getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    { mode: 'the app', on: false, computer: 'this computer' },
    { mode: 'web mode', on: true, computer: 'the computer oIDE’s server runs on' },
  ])('removing an account in $mode says that its sign-in folder stays on $computer', async ({ on, computer }) => {
    web.on = on;
    useUi.setState({ toasts: [] });
    render(<AccountsList settings={{ ...settings, accounts: { ...settings.accounts, list: [{ id: 'acc-work0001', label: 'Work' }] } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Work' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Remove Work?' }));
    expect(dialog.getByText(new RegExp(`Its sign-in folder stays on ${computer}, so you can sign out first`))).toBeTruthy();
    await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Remove' })));
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual([`Removed Work from oIDE. Its sign-in folder stays on ${computer}.`]);
  });
});
