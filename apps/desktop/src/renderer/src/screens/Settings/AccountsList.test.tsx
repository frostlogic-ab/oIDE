// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { AccountsList } from './AccountsList';

const invoke = vi.fn(async (command: string): Promise<unknown> => {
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
});
