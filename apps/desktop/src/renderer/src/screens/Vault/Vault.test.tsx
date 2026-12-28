// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge, VaultStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { commands } from '../../lib/commands';
import { registerCoreCommands } from '../../lib/coreCommands';
import { connectVault, openVaultDialog, useVault } from '../../stores/vault';
import VaultScreen from './index';
import { VaultDialogs } from './VaultDialogs';
import { atTime, sinceTime } from './time';

/** The Vault's screen and dialogs against a stand-in for main that answers as `VaultService` does (wiki vault.md › Commands). */

const PASSPHRASE = 'four quiet random words';
const NEXT = 'another set of words';
const CODES = ['EXMP-4K7T-9QWD-2MRV-H6XC-PZ3N-8YLF-J5BA', 'NEWC-4K7T-9QWD-2MRV-H6XC-PZ3N-8YLF-J5BA'];
const started = new Date();
started.setHours(8, 12, 0, 0);
const runningSince = started.getTime();

let status: VaultStatus;
let passphrase: string | undefined;
let code: string;
let refused: { code: string; message: string } | undefined;
let sent: Array<[string, unknown]>;
/** Holds the next answer back until it is called. */
let hold: Promise<void> | undefined;
const listeners = new Set<(s: VaultStatus) => void>();
const fail = (c: string, message: string) => new Error(`[${c}] ${message}`);
const locked = (): VaultStatus => ({ state: 'locked', runningSince });
const unlocked = (): VaultStatus => ({ state: 'unlocked', runningSince, unlockedSince: runningSince + 19 * 60_000 });
/** As main does: the event goes out before the answer. */
const tell = (next: VaultStatus) => {
  status = next;
  act(() => listeners.forEach((fn) => fn(next)));
  return next;
};

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (!command.startsWith('vault.')) return {};
  if (command === 'vault.status') return status;
  // The entries of the unlocked screen: Entries.test.tsx.
  if (command === 'vault.listEntries' || command === 'vault.listAccess') return { entries: [], access: [], damaged: [] };
  if (command === 'vault.listUses') return [];
  sent.push([command, input]);
  await hold;
  if (refused) throw fail(refused.code, refused.message);
  const i = input as { passphrase: string; code: string };
  const check = () => {
    if (i.passphrase !== passphrase) throw fail('wrong_passphrase', 'That is not the passphrase.');
  };
  switch (command) {
    case 'vault.create':
      passphrase = i.passphrase;
      code = CODES[0]!;
      return { recoveryCode: code, status: tell(unlocked()) };
    case 'vault.unlock':
      check();
      return tell(unlocked());
    case 'vault.lock':
      return tell(locked());
    case 'vault.recover':
      if (i.code !== code) throw fail('wrong_code', 'That is not the recovery code.');
      passphrase = i.passphrase;
      return tell(unlocked());
    case 'vault.replaceRecoveryCode':
      check();
      code = CODES[1]!;
      return { recoveryCode: code };
  }
  throw new Error(`unexpected ${command}`);
}

let offs: Array<() => void> = [];
beforeEach(() => {
  status = locked();
  passphrase = PASSPHRASE;
  code = CODES[0]!;
  refused = undefined;
  hold = undefined;
  sent = [];
  listeners.clear();
  useVault.setState({ status: null, lockedByHand: false, dialog: null });
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (s: VaultStatus) => void) => {
      if (event === 'vault.changed') listeners.add(fn);
      return () => listeners.delete(fn);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  offs = [connectVault(), registerCoreCommands()];
});
afterEach(() => {
  cleanup();
  offs.forEach((off) => off());
  vi.restoreAllMocks();
});

/** The screen under the app's one dialog host, as App has them. */
async function show(at: VaultStatus) {
  status = at;
  render(
    <>
      <VaultScreen />
      <VaultDialogs />
    </>,
  );
  await act(() => useVault.getState().refresh());
}
const field = (name: string, scope: HTMLElement = document.body) => within(scope).getByLabelText(name, { exact: true, selector: 'input' }) as HTMLInputElement;
const type = (name: string, value: string, scope?: HTMLElement) => fireEvent.change(field(name, scope), { target: { value } });
const press = (name: string, scope: HTMLElement = document.body) => fireEvent.click(within(scope).getByRole('button', { name }));
const dialog = (name: string) => screen.findByRole('dialog', { name });
const gone = (name: string) => waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());

/** Marked wrong, linked to the text that says why, read out, and focused. */
async function expectError(input: () => HTMLInputElement, text: string) {
  const alert = await screen.findByText(text);
  expect(alert.getAttribute('role')).toBe('alert');
  expect(input().getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(input().getAttribute('aria-describedby')!)!.textContent).toBe(text);
  expect(document.activeElement).toBe(input());
}
/** Nothing secret in the store, whatever is on screen. */
const expectNoSecretKept = () => {
  const kept = JSON.stringify(useVault.getState());
  for (const secret of [PASSPHRASE, NEXT, ...CODES]) expect(kept).not.toContain(secret);
};

describe('no vault yet', () => {
  const start = async () => {
    passphrase = undefined;
    await show({ state: 'none', runningSince });
    press('Create vault…');
    return dialog('Create the vault');
  };

  it('asks for the passphrase twice, says when it is short or not the same, and sends nothing then', async () => {
    const d = await start();
    expect(within(d).getByText(/Four or more random words are strong/)).toBeTruthy();
    type('Passphrase', 'too short', d);
    press('Continue', d);
    await expectError(() => field('Passphrase'), 'Use at least 12 characters.');
    type('Passphrase', PASSPHRASE);
    // What was wrong is mended, or at least being mended.
    expect(field('Passphrase').getAttribute('aria-invalid')).toBeNull();
    type('Passphrase again', NEXT);
    press('Continue');
    await expectError(() => field('Passphrase again'), 'This is not the same passphrase.');
    expect(sent).toEqual([]);
  });

  it('shows the recovery code once: only the tick lets it close, and nothing keeps it', async () => {
    await start();
    type('Passphrase', PASSPHRASE);
    type('Passphrase again', PASSPHRASE);
    fireEvent.submit(field('Passphrase').form!);
    const d = await dialog('Save your recovery code');
    expect(within(d).getByTestId('vault-recovery-code').textContent).toBe(CODES[0]!.replace('2MRV-H6XC', '2MRVH6XC'));
    expectNoSecretKept();
    const done = within(d).getByRole('button', { name: 'Done' }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    fireEvent.keyDown(d, { key: 'Escape' });
    fireEvent.mouseDown(d.parentElement!);
    // Locked in another window meanwhile: the code stays.
    tell(locked());
    expect(screen.getByRole('dialog', { name: 'Save your recovery code' })).toBeTruthy();
    fireEvent.click(within(d).getByRole('checkbox', { name: 'I have saved the code somewhere else' }));
    fireEvent.click(done);
    await gone('Save your recovery code');
    expect(document.body.textContent).not.toContain('EXMP');
  });

  it('copies the code in one line', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    await start();
    type('Passphrase', PASSPHRASE);
    type('Passphrase again', PASSPHRASE);
    press('Continue');
    press('Copy', await dialog('Save your recovery code'));
    expect(writeText).toHaveBeenCalledWith(CODES[0]);
    vi.unstubAllGlobals();
  });

  it('cannot be closed while the vault is being made: its answer holds the code', async () => {
    const d = await start();
    let answer!: () => void;
    hold = new Promise((r) => (answer = r));
    type('Passphrase', PASSPHRASE);
    type('Passphrase again', PASSPHRASE);
    press('Continue');
    fireEvent.keyDown(d, { key: 'Escape' });
    expect((within(d).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    answer();
    await dialog('Save your recovery code');
  });
});

describe('locked', () => {
  it('says since when, unlocks with Enter, empties the field and moves the focus to what changed', async () => {
    await show(locked());
    expect(screen.getByText(/oIDE restarted at 08:12\. Names, values, access and the log are encrypted/)).toBeTruthy();
    type('Passphrase', PASSPHRASE);
    const input = field('Passphrase');
    input.focus();
    fireEvent.submit(input.form!);
    const state = await screen.findByText('Unlocked since 08:31');
    expect(sent).toEqual([['vault.unlock', { passphrase: PASSPHRASE }]]);
    await waitFor(() => expect(document.activeElement).toBe(state));
    expectNoSecretKept();
    press('Lock now');
    // Not because oIDE restarted, this time; and what was typed before is gone.
    await waitFor(() => expect(screen.getByText(/^Names, values, access/)).toBeTruthy());
    expect(field('Passphrase').value).toBe('');
  });

  it('a wrong passphrase: marked, linked, read out, and the focus stays; a wait says how long', async () => {
    await show(locked());
    press('Unlock');
    await expectError(() => field('Passphrase'), 'Enter the passphrase.');
    type('Passphrase', 'not this one');
    press('Unlock');
    await expectError(() => field('Passphrase'), 'That is not the passphrase. Try again.');
    refused = { code: 'wait', message: 'Too many wrong tries. Try again in 5 seconds.' };
    press('Unlock');
    await expectError(() => field('Passphrase'), 'Too many wrong tries. Try again in 5 seconds.');
    refused = { code: 'unavailable', message: 'The oIDE server cannot be reached' };
    press('Unlock');
    // Not the passphrase's fault: the field is not marked.
    expect((await screen.findByText('The oIDE server cannot be reached')).getAttribute('role')).toBe('alert');
    expect(field('Passphrase').getAttribute('aria-invalid')).toBeNull();
  });

  it('the recovery code opens it and sets a new passphrase', async () => {
    await show(locked());
    press('Forgot it? Use the recovery code');
    const d = await dialog('Use the recovery code');
    type('Recovery code', 'WRNG');
    type('New passphrase', NEXT);
    type('New passphrase again', NEXT);
    press('Open the vault', d);
    await expectError(() => field('Recovery code'), 'That is not the recovery code. Try again.');
    type('Recovery code', CODES[0]!);
    press('Open the vault', d);
    await gone('Use the recovery code');
    expect(sent.at(-1)).toEqual(['vault.recover', { code: CODES[0], passphrase: NEXT }]);
    expect(await screen.findByText('Unlocked since 08:31')).toBeTruthy();
    expectNoSecretKept();
  });
});

describe('the unlock dialog, from any screen', () => {
  it('opens with its command, which is there only while the vault is locked', async () => {
    const ids = () => commands.list().map((c) => c.id).filter((id) => /vault/.test(id));
    expect(ids()).toEqual([]);
    status = locked();
    await act(() => useVault.getState().refresh());
    expect(ids()).toEqual(['oide.go.vault', 'oide.vault.unlock']);
    render(<VaultDialogs />);
    act(() => openVaultDialog('unlock'));
    const d = await dialog('Unlock the vault');
    type('Passphrase', 'not this one', d);
    press('Unlock', d);
    await expectError(() => field('Passphrase'), 'That is not the passphrase. Try again.');
    type('Passphrase', PASSPHRASE);
    press('Unlock', d);
    await gone('Unlock the vault');
    expect(ids()).toEqual(['oide.go.vault']);
    expect(useVault.getState().dialog).toBeNull();
  });

  it('closes when the vault is unlocked elsewhere, and Escape empties it', async () => {
    await show(locked());
    act(() => openVaultDialog('unlock'));
    const d = await dialog('Unlock the vault');
    type('Passphrase', PASSPHRASE, d);
    fireEvent.keyDown(d, { key: 'Escape' });
    await gone('Unlock the vault');
    act(() => openVaultDialog('unlock'));
    expect(field('Passphrase', await dialog('Unlock the vault')).value).toBe('');
    tell(unlocked());
    await gone('Unlock the vault');
  });
});

it('unlocked: a new recovery code for the passphrase, shown once', async () => {
  await show(unlocked());
  press('Replace code…');
  const d = await dialog('Replace the recovery code');
  type('Passphrase', PASSPHRASE, d);
  press('Replace', d);
  const next = await dialog('Save your recovery code');
  expect(within(next).getByTestId('vault-recovery-code').textContent).toContain('NEWC');
  expectNoSecretKept();
});

describe('a server without HTTPS', () => {
  it('says so in place of the fields, also after an event, which never says it', async () => {
    await show({ ...locked(), refused: 'insecure' });
    expect(screen.getByText('The vault needs HTTPS')).toBeTruthy();
    expect(screen.queryByLabelText('Passphrase')).toBeNull();
    tell(unlocked());
    expect(screen.getByText('The vault needs HTTPS')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lock now' })).toBeNull();
    tell(locked());
    act(() => openVaultDialog('unlock'));
    expect(within(await dialog('The vault needs HTTPS')).queryByRole('textbox')).toBeNull();
  });
});

it('off: nothing to open', async () => {
  await show({ state: 'off', runningSince });
  expect(screen.getByText('The vault is not available yet')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('an event that came while the status was asked is not undone by the older answer', async () => {
  const answer = useVault.getState().refresh();
  tell(unlocked());
  status = locked();
  await act(() => answer);
  expect(useVault.getState().status?.state).toBe('unlocked');
});

it('times of another day say which day', () => {
  const now = new Date(2026, 11, 28, 9, 0).getTime();
  const at = new Date(2026, 11, 21, 8, 31).getTime();
  expect(sinceTime(now, now)).toBe('09:00');
  expect(atTime(now, now)).toBe('at 09:00');
  expect(sinceTime(at, now)).toMatch(/21.*, 08:31$/);
  expect(atTime(at, now)).toMatch(/^on .*21.* at 08:31$/);
});
