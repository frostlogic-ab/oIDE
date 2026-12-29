// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupState, applySetupUpdate, type OideBridge, type SetupUpdateInput, type VaultStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useRouter } from '../../../stores/router';
import { useSetup } from '../../../stores/setup';
import { connectVault, useVault } from '../../../stores/vault';
import VaultScreen from '../../Vault';
import { VaultDialogs } from '../../Vault/VaultDialogs';
import SetupScreen from '../index';

/** The Vault step in the setup screen, with the app's one dialog host, against a stand-in for main (wiki setup.md › Vault). */

const PASSPHRASE = 'four quiet random words';
const runningSince = 1;
const NONE: VaultStatus = { state: 'none', runningSince };
const LOCKED: VaultStatus = { state: 'locked', runningSince };
const UNLOCKED: VaultStatus = { state: 'unlocked', runningSince, unlockedSince: 2 };

let status: VaultStatus;
let sent: string[];
let updates: SetupUpdateInput[];
const listeners = new Set<(s: VaultStatus) => void>();
const tell = (next: VaultStatus) => {
  status = next;
  act(() => listeners.forEach((fn) => fn(next)));
  return next;
};

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (command === 'setup.update') {
    updates.push(input as SetupUpdateInput);
    return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
  }
  if (command.startsWith('vault.')) sent.push(command);
  switch (command) {
    case 'vault.status':
      return status;
    case 'vault.create':
      return { recoveryCode: 'EXMP-4K7T-9QWD-2MRV-H6XC-PZ3N-8YLF-J5BA', status: tell(UNLOCKED) };
    case 'vault.unlock':
      return { ...tell(UNLOCKED), agents: { carryOn: 0, needAnswer: 0 } };
    case 'vault.listEntries':
    case 'vault.listAccess':
      return { entries: [], access: [], damaged: [] };
    case 'vault.listSystem':
      return { entries: [], damaged: [], movable: [] };
    case 'vault.listUses':
    case 'vault.listRequests':
    case 'vault.listReasons':
      return [];
  }
  return null;
}

let off = () => {};
beforeEach(() => {
  sent = [];
  updates = [];
  listeners.clear();
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (s: VaultStatus) => void) => {
      if (event === 'vault.changed') listeners.add(fn);
      return () => listeners.delete(fn);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useVault.setState({ status: null, lockedByHand: false, dialog: null });
  useRouter.setState({ route: { screen: 'setup', params: { step: 'vault' } }, back: [], forward: [] });
  off = connectVault();
});
afterEach(async () => {
  cleanup();
  off();
  // A dialog that closed has a timer left (the browser's Back, lib/backStep.ts), which needs the page.
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
});

/** The app in short: the screen of the route, and the dialogs over it. */
function App() {
  const at = useRouter((s) => s.route.screen);
  return (
    <>
      {at === 'setup' ? <SetupScreen /> : at === 'vault' ? <VaultScreen /> : null}
      <VaultDialogs />
    </>
  );
}
async function show(at: VaultStatus) {
  status = at;
  render(<App />);
  await act(() => useVault.getState().refresh());
}
const button = (name: string) => screen.getByRole('button', { name });
/** As a browser does: the button that is pressed has the focus. */
const press = (name: string) =>
  act(async () => {
    button(name).focus();
    fireEvent.click(button(name));
  });
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name, { exact: true, selector: 'input' }), { target: { value } });
const row = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('button', { name: /^Vault/ });

/** Through the dialog and the recovery code, wherever it was opened. */
async function create() {
  await press('Create vault…');
  await screen.findByRole('dialog', { name: 'Create the vault' });
  type('Passphrase', PASSPHRASE);
  type('Passphrase again', PASSPHRASE);
  await press('Continue');
  await screen.findByRole('dialog', { name: 'Save your recovery code' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'I have saved the code somewhere else' }));
  await press('Done');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('the Vault step', () => {
  it('no vault: says what it asks for, makes one here, and moves the focus to what changed', async () => {
    await show(NONE);
    expect(screen.getByText('No vault yet')).toBeTruthy();
    expect(screen.getByText('You choose a passphrase and enter it after every restart of oIDE.')).toBeTruthy();
    expect(screen.getByText(/^Agents work without a vault\./)).toBeTruthy();
    expect(button('Skip this step')).toBeTruthy();
    await create();
    expect(screen.getByText('Your vault is ready')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Your vault is ready'));
    expect(screen.queryByText(/^Agents work without a vault/)).toBeNull();
    expect(button('Continue')).toBeTruthy();
  });

  it('created: Add entry opens the form on the Vault screen, and setup keeps where the person was', async () => {
    await show(UNLOCKED);
    expect(screen.getByText('It stays open until oIDE restarts, then asks for your passphrase.')).toBeTruthy();
    await press('Add entry');
    expect(await screen.findByRole('complementary', { name: 'Add an entry' })).toBeTruthy();
    expect(useRouter.getState().route).toEqual({ screen: 'vault', params: {} });
    expect(updates).toEqual([{ visited: ['vault'], left: true }]);
    act(() => useRouter.getState().goBack());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Give agents credentials safely');
  });

  it('locked, so made earlier: Unlock opens it, and the step counts as done already', async () => {
    await show(LOCKED);
    expect(screen.getByText('Your vault is locked')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create vault…' })).toBeNull();
    expect(button('Continue')).toBeTruthy();
    await press('Unlock');
    const dialog = await screen.findByRole('dialog', { name: 'Unlock the vault' });
    type('Passphrase', PASSPHRASE);
    await act(async () => void fireEvent.submit(dialog.querySelector('form')!));
    expect(await screen.findByText('Your vault is ready')).toBeTruthy();
  });

  it.each([NONE, LOCKED])('without HTTPS it says so in place of the button ($state)', async (at) => {
    await show({ ...at, refused: 'insecure' });
    expect(screen.getByText('The vault needs HTTPS')).toBeTruthy();
    for (const name of ['Create vault…', 'Unlock', 'Add entry']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByTestId('vault-example')).toBeTruthy();
  });

  it('says nothing of the vault before main has answered', () => {
    render(<App />);
    expect(screen.getByTestId('vault-example')).toBeTruthy();
    expect(screen.queryByText(/No vault yet|is locked|is ready|needs HTTPS/)).toBeNull();
  });

  it('a vault made on the Vault screen makes this step done', async () => {
    await show(NONE);
    act(() => useRouter.getState().navigate('vault', {}));
    await create();
    act(() => useRouter.getState().navigate('setup', { step: 'vault' }));
    expect(screen.getByText('Your vault is ready')).toBeTruthy();
    await press('Continue');
    expect(row().textContent).toBe('Vault, done');
  });
});

describe('the example request', () => {
  it('is a picture: nothing in it takes the focus or a press, and a screen reader gets one sentence', async () => {
    await show(NONE);
    const example = screen.getByTestId('vault-example');
    expect(example.textContent).toBe('Wants to use npm publish tokennpm publish --access publicAllow onceThis sessionAlways…Deny');
    expect(example.querySelectorAll('button, a, input, select, textarea, [tabindex], [role], [contenteditable]')).toHaveLength(0);
    expect(example.getAttribute('aria-hidden')).toBe('true');
    expect(example.className).toContain('pointer-events-none');
    for (const name of ['Allow once', 'This session', 'Always…', 'Deny']) expect(screen.queryByRole('button', { name })).toBeNull();
    const before = document.activeElement;
    const [asked, route] = [[...sent], useRouter.getState().route];
    for (const el of example.querySelectorAll<HTMLElement>('*')) {
      el.focus();
      fireEvent.click(el);
    }
    expect(document.activeElement).toBe(before);
    expect(sent).toEqual(asked);
    expect(useRouter.getState().route).toBe(route);
    expect(useVault.getState().dialog).toBeNull();
    expect(screen.getAllByText(/^Example: an agent wants to use “npm publish token”/)).toHaveLength(1);
  });
});
