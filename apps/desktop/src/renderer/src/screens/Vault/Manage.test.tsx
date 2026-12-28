// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Commands, holdsClaudeSignIn, type OideBridge, type VaultAccessInfo, type VaultEditEntryInput, type VaultEntrySummary, type VaultReplaceValueInput, type VaultRevealInput, type VaultValue } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useUi } from '../../stores/ui';
import { unlockVault, useVault } from '../../stores/vault';
import { CLEAR_MS } from './clipboard';
import VaultScreen from './index';
import { VaultDialogs } from './VaultDialogs';
import { SHOWN_MS } from './useShown';

/** What is done with an entry, against a stand-in for main that answers as `VaultEntries` does (wiki vault.md › Entries). */

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../lib/web/bridge')>()), isWebMode: () => web.on }));

const PASS = 'the passphrase';
const MARKER = 'MARKER-secret';
const base = { note: '', hosts: [], commands: [], createdAt: 1, updatedAt: 1 };
const DEPLOY: VaultEntrySummary = { ...base, id: 'e-key', kind: 'ssh-key', name: 'GitHub deploy key', note: 'Pushes.', hosts: ['github.com'], publicKey: 'ssh-ed25519 OLD oide-vault' };
const NPM: VaultEntrySummary = { ...base, id: 'e-npm', kind: 'token', name: 'npm publish token', commands: ['npm publish', 'npm view'] };
const STAGING: VaultEntrySummary = { ...base, id: 'e-login', kind: 'login', name: 'Staging login', hosts: ['staging.example.com'] };
const ACCOUNT: VaultEntrySummary = { ...base, id: 'e-file', kind: 'file', name: 'Service account', commands: ['gcloud storage cp'] };
const VALUES: Record<string, VaultValue> = {
  'e-key': { kind: 'ssh-key', privateKey: `-----BEGIN\n${MARKER}` },
  'e-npm': { kind: 'token', token: MARKER },
  'e-login': { kind: 'login', username: `${MARKER}-user`, password: MARKER },
  'e-file': { kind: 'file', content: `{"key":"${MARKER}"}` },
};
const holder = { kind: 'agent', id: 'a', name: 'Publish', projectId: 'p' } as const;
const given = (entry: string): VaultAccessInfo[] => [
  { id: `${entry}1`, at: 1, entry, how: 'always', holder: { kind: 'project', id: 'p', name: 'oide', unattended: false } },
  { id: `${entry}2`, at: 1, entry, how: 'session', holder },
];

let entries: VaultEntrySummary[];
let access: VaultAccessInfo[];
let sent: Array<[string, unknown]>;
let fail: { code: string; message: string } | undefined;
let hold: Promise<void> | undefined;
let clears: boolean;
/** On a server: this tab gave the passphrase. */
let proven: boolean;
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown) => act(() => listeners.get(event)?.forEach((fn) => fn(payload)));

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (!command.startsWith('vault.')) return {};
  if (command === 'vault.listRequests') return [];
  if (command === 'vault.listEntries') return { entries, damaged: [] };
  if (command === 'vault.listAccess') return { access, damaged: [] };
  if (command === 'vault.listUses') return [];
  if (command === 'vault.listSystem') return { entries: [], damaged: [], movable: [] };
  // As the router does: what the schema does not take never reaches the Vault.
  Commands[command as 'vault.editEntry'].input.parse(input);
  sent.push([command, input]);
  await hold;
  if (fail) throw new Error(`[${fail.code}] ${fail.message}`);
  if (command === 'vault.clearCopied') return { clears };
  const { id, passphrase } = input as VaultRevealInput;
  if (passphrase !== undefined && passphrase !== PASS) throw new Error('[wrong_passphrase] That is not the passphrase.');
  if (command === 'vault.unlock') return { state: 'unlocked', runningSince: 1, unlockedSince: 1, agents: { carryOn: 0, needAnswer: 0 } };
  if (command === 'vault.confirmTab') {
    proven = true;
    return { proof: 'p', validUntil: 1 };
  }
  if (command === 'vault.reveal') return VALUES[id];
  if (!proven && passphrase === undefined) throw new Error("[needs_proof] Enter the Vault's passphrase in this tab first.");
  if (command === 'vault.removeEntry') {
    entries = entries.filter((e) => e.id !== id);
    return { ok: true };
  }
  const old = entries.find((e) => e.id === id)!;
  let next = old;
  if (command === 'vault.editEntry') {
    const { name = old.name, note = old.note, hosts = old.hosts, commands = old.commands } = input as VaultEditEntryInput;
    if (passphrase === undefined && [...hosts, ...commands].some((p) => ![...old.hosts, ...old.commands].includes(p))) throw new Error('[needs_passphrase] It needs the passphrase.');
    next = { ...old, name, note, hosts, commands };
  } else if (command === 'vault.replaceValue' && Object.values((input as VaultReplaceValueInput).value).some(holdsClaudeSignIn)) throw new Error('[claude_sign_in] This is a Claude sign-in.');
  if (command === 'vault.replaceSshKey') next = { ...old, publicKey: 'ssh-ed25519 NEW oide-vault' };
  next = { ...next, updatedAt: old.updatedAt + 1 };
  entries = entries.map((e) => (e.id === id ? next : e));
  return next;
}

let board: string;
let mayRead: PermissionState;
beforeEach(() => {
  entries = [DEPLOY, NPM, STAGING, ACCOUNT];
  [access, sent] = [[], []];
  [fail, hold, clears, board, mayRead] = [undefined, undefined, true, '', 'granted'];
  web.on = false;
  proven = true;
  listeners.clear();
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (payload: unknown) => void) => {
      const all = listeners.get(event) ?? new Set();
      listeners.set(event, all.add(fn));
      return () => all.delete(fn);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  const clipboard = { writeText: async (t: string) => void (board = t), readText: async () => board };
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard, permissions: { query: async () => ({ state: mayRead }) } }));
  useUi.setState({ toasts: [] });
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 1 }, lockedByHand: false, dialog: null });
});
afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  // A dialog that closed has a timer left (the browser's Back, lib/backStep.ts), which needs the page.
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const panel = () => screen.getByTestId('vault-panel');
const button = (name: string | RegExp, scope: HTMLElement = panel()) => within(scope).getByRole('button', { name });
const press = (name: string | RegExp, scope?: HTMLElement) => fireEvent.click(button(name, scope));
const dialog = () => screen.getByRole('dialog');
const field = (name: string, scope: HTMLElement) => within(scope).getByLabelText(name, { selector: 'input, textarea' }) as HTMLInputElement;
const type = (name: string, value: string, scope: HTMLElement) => fireEvent.change(field(name, scope), { target: { value } });
const send = (scope: HTMLElement) => fireEvent.submit(scope.querySelector('form')!);
const shows = () => document.body.textContent!.includes('MARKER');
/** Lets what is waiting for the stand-in go on, also with a fake clock. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

async function open(entry: VaultEntrySummary) {
  render(<VaultScreen />);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${entry.name}`) }));
}
/** Opens Show, gives the passphrase, and waits until the dialog is gone. */
async function reveal(entry: VaultEntrySummary) {
  await open(entry);
  press('Show…');
  type('Passphrase', PASS, dialog());
  send(dialog());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

async function expectWrongPassphrase(scope: HTMLElement) {
  type('Passphrase', 'not it', scope);
  send(scope);
  const alert = await within(scope).findByText('That is not the passphrase. Try again.');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(field('Passphrase', scope).getAttribute('aria-invalid')).toBe('true');
  await waitFor(() => expect(document.activeElement).toBe(field('Passphrase', scope)));
}

describe('Show', () => {
  it('asks for the passphrase and says that it is logged; a wrong one shows nothing', async () => {
    await open(NPM);
    press('Show…');
    expect(screen.getByRole('dialog', { name: 'Show npm publish token?' })).toBeTruthy();
    expect(within(dialog()).getByText('This is written to the log.')).toBeTruthy();
    send(dialog());
    expect(await within(dialog()).findByText('Enter the passphrase.')).toBeTruthy();
    expect(sent).toEqual([]);
    await expectWrongPassphrase(dialog());
    expect(shows()).toBe(false);
    type('Passphrase', PASS, dialog());
    send(dialog());
    expect(await screen.findByText(MARKER)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent.at(-1)).toEqual(['vault.reveal', { id: 'e-npm', how: 'show', passphrase: PASS }]);
    expect(within(panel()).queryByRole('img', { name: 'Hidden' })).toBeNull();
    press('Hide');
    expect(shows()).toBe(false);
  });

  it.each([DEPLOY, STAGING, ACCOUNT])('shows every part of $name', async (entry) => {
    await reveal(entry);
    const { kind: _kind, ...parts } = VALUES[entry.id]!;
    const text = screen.getByTestId('vault-value').textContent!;
    for (const part of Object.values(parts)) expect(text).toContain(part);
  });

  it('hides again when the panel closes', async () => {
    await reveal(NPM);
    expect(shows()).toBe(true);
    press('Close');
    expect(shows()).toBe(false);
    // Nor is it there when the entry opens again.
    fireEvent.click(screen.getByRole('button', { name: /^npm publish token/ }));
    expect(within(panel()).getByRole('img', { name: 'Hidden' })).toBeTruthy();
    expect(shows()).toBe(false);
  });

  it('hides again when the vault locks', async () => {
    await reveal(NPM);
    expect(shows()).toBe(true);
    act(() => useVault.setState({ status: { state: 'locked', runningSince: 1 } }));
    expect(shows()).toBe(false);
    act(() => useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 2 } }));
    await screen.findByRole('button', { name: /^npm publish token/ });
    expect(shows()).toBe(false);
  });

  it('hides again when the window loses the focus, or the page is hidden', async () => {
    await reveal(NPM);
    expect(shows()).toBe(true);
    fireEvent.blur(window);
    expect(shows()).toBe(false);
    cleanup();
    await reveal(NPM);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(shows()).toBe(false);
  });

  it('hides again after 30 seconds, not before', async () => {
    await open(NPM);
    vi.useFakeTimers();
    press('Show…');
    type('Passphrase', PASS, dialog());
    send(dialog());
    await settle();
    expect(shows()).toBe(true);
    expect(SHOWN_MS).toBe(30_000);
    act(() => void vi.advanceTimersByTime(SHOWN_MS - 1));
    expect(shows()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(shows()).toBe(false);
  });

  it('hides when the value is replaced elsewhere', async () => {
    await reveal(NPM);
    entries = entries.map((e) => (e.id === NPM.id ? { ...e, updatedAt: 9 } : e));
    emit('vault.entryChanged', { id: NPM.id });
    await waitFor(() => expect(shows()).toBe(false));
  });

  it('shows nothing when the window lost the focus while the passphrase was checked', async () => {
    let answer!: () => void;
    hold = new Promise((r) => (answer = r));
    await open(NPM);
    press('Show…');
    type('Passphrase', PASS, dialog());
    send(dialog());
    fireEvent.blur(window);
    answer();
    expect(await within(dialog()).findByText(/^This window lost the focus/)).toBeTruthy();
    expect(shows()).toBe(false);
  });
});

describe('Copy', () => {
  const copy = async (entry: VaultEntrySummary) => {
    await open(entry);
    press('Copy…');
    type('Passphrase', PASS, dialog());
    send(dialog());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  const said = () => useUi.getState().toasts.map((t) => t.message);

  it('asks for the passphrase and says that it is logged; a wrong one copies nothing', async () => {
    await open(STAGING);
    press('Copy…');
    expect(screen.getByRole('dialog', { name: 'Copy Staging login?' })).toBeTruthy();
    expect(within(dialog()).getByText('It copies the password, not the user name. This is written to the log.')).toBeTruthy();
    await expectWrongPassphrase(dialog());
    expect(board).toBe('');
    type('Passphrase', PASS, dialog());
    send(dialog());
    await waitFor(() => expect(board).toBe(MARKER));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.at(-2)).toEqual(['vault.reveal', { id: 'e-login', how: 'copy', passphrase: PASS }]);
    expect(shows()).toBe(false);
  });

  it('on the desktop main clears it after a minute, and the message says so', async () => {
    await copy(NPM);
    expect(sent.at(-1)).toEqual(['vault.clearCopied', { text: MARKER }]);
    expect(said()).toEqual(['Copied. It is cleared from the clipboard after 60 seconds.']);
  });

  it('says that it stays when main cannot clear it', async () => {
    clears = false;
    await copy(NPM);
    expect(said()).toEqual(['Copied. It stays on the clipboard until you copy something else.']);
  });

  it('in a browser that does not let the page look it stays, and the server never gets it', async () => {
    web.on = true;
    mayRead = 'prompt';
    await copy(NPM);
    expect(said()).toEqual(['Copied. It stays on the clipboard until you copy something else.']);
    expect(sent.map(([c]) => c)).toEqual(['vault.reveal']);
  });

  it.each([
    ['clears it after 60 seconds', MARKER, true, ''],
    ['leaves what was copied since', 'other', true, 'other'],
    ['waits for the focus to clear it', MARKER, false, ''],
  ])('in a browser that lets the page look it %s', async (_what, now, focused, after) => {
    web.on = true;
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
    await open(NPM);
    vi.useFakeTimers();
    press('Copy…');
    type('Passphrase', PASS, dialog());
    send(dialog());
    await settle();
    expect(said()).toEqual(['Copied. It is cleared from the clipboard after 60 seconds, if this page is still open.']);
    expect(board).toBe(MARKER);
    board = now;
    await act(async () => void (await vi.advanceTimersByTimeAsync(CLEAR_MS - 1)));
    expect(board).toBe(now);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    if (!focused) {
      expect(board).toBe(now);
      focus.mockReturnValue(true);
      fireEvent.focus(window);
      await settle();
    }
    expect(board).toBe(after);
  });

  it('gives the browser the promise at once, as an iPhone needs, and says when it refuses', async () => {
    const items: Array<Record<string, Promise<Blob>>> = [];
    vi.stubGlobal('ClipboardItem', class { constructor(item: Record<string, Promise<Blob>>) { items.push(item); } });
    const write = vi.fn(async () => {
      throw new Error('NotAllowedError');
    });
    Object.assign(navigator.clipboard, { write });
    await open(NPM);
    press('Copy…');
    type('Passphrase', PASS, dialog());
    let answer!: () => void;
    hold = new Promise((r) => (answer = r));
    send(dialog());
    expect(write).toHaveBeenCalledTimes(1);
    answer();
    expect(await within(dialog()).findByText(/^The browser did not let oIDE copy it\./)).toBeTruthy();
    expect((await items[0]!['text/plain']!).size).toBe(MARKER.length);
    expect(said()).toEqual([]);
  });
});

describe('Edit', () => {
  const edit = async (entry: VaultEntrySummary) => {
    await open(entry);
    press('Edit');
    expect(within(panel()).getByRole('heading', { name: `Edit ${entry.name}` })).toBeTruthy();
  };
  const chip = (label: string, text: string) => {
    type(label, text, panel());
    fireEvent.keyDown(field(label, panel()), { key: 'Enter' });
  };
  const asksPassphrase = () => within(panel()).queryByLabelText('Passphrase') !== null;

  it('asks for the passphrase when a host is added, and says who can then use it there', async () => {
    access = given('e-key');
    await edit(DEPLOY);
    expect(asksPassphrase()).toBe(false);
    chip('Only these addresses', 'ssh.github.com');
    expect(within(panel()).getByText(/^oide and 1 agent already have access\./).textContent).toBe('oide and 1 agent already have access. They can also use the key for ssh.github.com once you save.');
    expect(within(panel()).getByText('Needed because you added an address.')).toBeTruthy();
    send(panel());
    expect(await within(panel()).findByText('Enter the passphrase.')).toBeTruthy();
    expect(sent).toEqual([]);
    await expectWrongPassphrase(panel());
    type('Passphrase', PASS, panel());
    send(panel());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
    expect(sent.at(-1)).toEqual(['vault.editEntry', { id: 'e-key', hosts: ['github.com', 'ssh.github.com'], passphrase: PASS }]);
    expect(within(panel()).getByText('ssh.github.com')).toBeTruthy();
  });

  it('does not ask when only the note changes', async () => {
    await edit(DEPLOY);
    type('Note for agents', 'Only docs.', panel());
    expect(asksPassphrase()).toBe(false);
    send(panel());
    expect(await within(panel()).findByText('Only docs.')).toBeTruthy();
    expect(sent).toEqual([['vault.editEntry', { id: 'e-key', note: 'Only docs.' }]]);
  });

  it('does not ask when a host is removed', async () => {
    entries = [{ ...DEPLOY, hosts: ['github.com', 'ssh.github.com'] }];
    await edit(DEPLOY);
    press('Remove ssh.github.com');
    expect(asksPassphrase()).toBe(false);
    send(panel());
    await within(panel()).findByText('Saved.');
    expect(sent).toEqual([['vault.editEntry', { id: 'e-key', hosts: ['github.com'] }]]);
  });

  it('counts an address that is no chip yet when it is saved, and not one in another case', async () => {
    await edit(DEPLOY);
    chip('Only these addresses', 'GitHub.com');
    expect(asksPassphrase()).toBe(false);
    press('Remove GitHub.com');
    type('Only these addresses', 'a.example', panel());
    expect(asksPassphrase()).toBe(false);
    send(panel());
    expect(await within(panel()).findByText('Enter the passphrase.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field('Passphrase', panel())));
    expect(sent).toEqual([]);
  });

  it('asks for an added command too; without access it says so, and access for one use does not count', async () => {
    access = [{ ...given('e-npm')[1]!, how: 'once', use: { command: 'npm publish' } }];
    await edit(NPM);
    chip('Only these commands', 'npm dist-tag');
    expect(within(panel()).getByText(/^Nobody has access yet\./).textContent).toBe('Nobody has access yet. Agents you give it to can then use the token for npm dist-tag too.');
    expect(within(panel()).getByText('Needed because you added a command.')).toBeTruthy();
  });

  it('says what is wrong at its field: no name, no place left, and what main refuses', async () => {
    await edit(DEPLOY);
    type('Name', ' ', panel());
    send(panel());
    expect(await within(panel()).findByText('Give it a name.')).toBeTruthy();
    type('Name', 'Key', panel());
    press('Remove github.com');
    send(panel());
    expect(await within(panel()).findByText('Add at least one address.')).toBeTruthy();
    chip('Only these addresses', 'x/y');
    type('Passphrase', PASS, panel());
    fail = { code: 'invalid_host', message: 'A host is a full name.' };
    send(panel());
    expect(await within(panel()).findByText('A host is a full name.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field('Only these addresses', panel())));
  });

  describe('while another window changes the entry', () => {
    /** What another window saved, and this one has read. `seen`: a field that shows it. */
    const elsewhere = async (change: Partial<VaultEntrySummary>, seen: () => boolean) => {
      entries = entries.map((e) => (e.id === DEPLOY.id ? { ...e, ...change, updatedAt: 9 } : e));
      emit('vault.entryChanged', { id: DEPLOY.id });
      await waitFor(() => expect(seen()).toBe(true));
    };
    const hosts = () => within(panel()).getAllByRole('listitem').map((c) => c.textContent);
    const save = async (input: unknown) => {
      send(panel());
      await within(panel()).findByText('Saved.');
      expect(sent).toEqual([['vault.editEntry', input]]);
    };

    it('a host added there stays when only the note is changed here', async () => {
      await edit(DEPLOY);
      await elsewhere({ hosts: ['github.com', 'ssh.github.com'] }, () => hosts().includes('ssh.github.com'));
      expect(asksPassphrase()).toBe(false);
      type('Note for agents', 'Only docs.', panel());
      await save({ id: 'e-key', note: 'Only docs.' });
      expect(entries.find((e) => e.id === 'e-key')!.hosts).toEqual(['github.com', 'ssh.github.com']);
    });

    it('a host removed there is not put back, nor called one that was added here', async () => {
      entries = [{ ...DEPLOY, hosts: ['github.com', 'ssh.github.com'] }];
      await edit(DEPLOY);
      type('Name', 'Mine', panel());
      await elsewhere({ hosts: ['github.com'] }, () => hosts().length === 1);
      expect(asksPassphrase()).toBe(false);
      await save({ id: 'e-key', name: 'Mine' });
    });

    it('a name and a note saved there are not put back, but what is typed here stays', async () => {
      await edit(DEPLOY);
      type('Note for agents', 'Mine.', panel());
      await elsewhere({ name: 'Renamed', note: 'Theirs.' }, () => field('Name', panel()).value === 'Renamed');
      expect(field('Note for agents', panel()).value).toBe('Mine.');
      await save({ id: 'e-key', note: 'Mine.' });
    });

    it('what is added and removed here is done to the list as it is there now', async () => {
      entries = [{ ...DEPLOY, hosts: ['github.com', 'old.example'] }];
      await edit(DEPLOY);
      press('Remove old.example');
      chip('Only these addresses', 'mine.example');
      await elsewhere({ hosts: ['github.com', 'old.example', 'theirs.example'] }, () => hosts().includes('theirs.example'));
      expect(hosts()).toEqual(['github.com', 'theirs.example', 'mine.example']);
      expect(within(panel()).getByText(/^Nobody has access yet\./).textContent).toContain('for mine.example too.');
      type('Passphrase', PASS, panel());
      await save({ id: 'e-key', hosts: ['github.com', 'theirs.example', 'mine.example'], passphrase: PASS });
    });
  });

  it('Cancel goes back to the entry; with changes it asks first', async () => {
    await edit(DEPLOY);
    expect(document.activeElement).toBe(field('Name', panel()));
    press('Cancel');
    expect(document.activeElement).toBe(button('Edit'));
    press('Edit');
    type('Name', 'Other', panel());
    press('Cancel');
    expect(screen.getByRole('dialog', { name: 'Discard your changes?' })).toBeTruthy();
    press('Keep editing', dialog());
    expect(field('Name', panel()).value).toBe('Other');
    press('Cancel');
    press('Discard', dialog());
    expect(within(panel()).getByRole('heading', { name: 'GitHub deploy key' })).toBeTruthy();
    expect(sent).toEqual([]);
  });
});

describe('Replace', () => {
  const start = async (entry: VaultEntrySummary) => {
    await open(entry);
    press('Replace value…');
    expect(screen.getByRole('dialog', { name: `Replace ${entry.name}` })).toBeTruthy();
  };

  it('says that access stays and where to revoke the old value, and leaves no trace of the new one', async () => {
    await start(NPM);
    expect(within(dialog()).getByText('Access stays as it is. Agents with access use the new value from their next request.')).toBeTruthy();
    expect(within(dialog()).getByText('The old value is deleted from the vault. Revoke it at npm too.')).toBeTruthy();
    send(dialog());
    expect(await within(dialog()).findByText('Paste the token.')).toBeTruthy();
    type('New value', `sk-ant-${'oat01'}-${MARKER}`, dialog());
    send(dialog());
    expect(await within(dialog()).findByText(/^This is a Claude sign-in credential\./)).toBeTruthy();
    type('New value', MARKER, dialog());
    send(dialog());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Replaced. Access stays as it was.'));
    expect(sent.at(-1)).toEqual(['vault.replaceValue', { id: 'e-npm', value: { kind: 'token', token: MARKER } }]);
    expect(document.documentElement.outerHTML).not.toContain('MARKER');
  });

  it('replaces a login and a file', async () => {
    await start(STAGING);
    expect(within(dialog()).getByText('The old ones are deleted from the vault. Change the password at staging.example.com too.')).toBeTruthy();
    type('New user name', 'me', dialog());
    type('New password', 'new', dialog());
    send(dialog());
    await within(panel()).findByText(/^Replaced\./);
    fireEvent.click(screen.getByRole('button', { name: /^Service account/ }));
    press('Replace value…');
    expect(within(dialog()).getByText(/The old text is deleted from the vault\. Revoke it at its provider too\.$/)).toBeTruthy();
    type('New text', '{}', dialog());
    send(dialog());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(([, i]) => (i as VaultReplaceValueInput).value)).toEqual([{ kind: 'login', username: 'me', password: 'new' }, { kind: 'file', content: '{}' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('generates a new SSH key and shows its public half, or takes a pasted one', async () => {
    await start(DEPLOY);
    expect(within(dialog()).getByText('The old key is deleted from the vault. Delete it on GitHub too.')).toBeTruthy();
    expect(within(dialog()).getByRole('radio', { name: 'Generate a new key' }).getAttribute('aria-checked')).toBe('true');
    send(dialog());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('New key made. Copy its public half to the server.'));
    expect(sent).toEqual([['vault.replaceSshKey', { id: 'e-key' }]]);
    expect(within(panel()).getAllByTestId('vault-public-key').map((k) => k.textContent)).toEqual(['ssh-ed25519 NEW oide-vault']);

    press('Replace value…');
    fireEvent.click(within(dialog()).getByRole('radio', { name: 'Paste a key' }));
    type('New private key', 'x', dialog());
    fail = { code: 'not_a_key', message: 'This is not a private key.' };
    send(dialog());
    expect(await within(dialog()).findByText('This is not a private key.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field('New private key', dialog())));
  });

  it('a click beside the dialog does not lose what was pasted', async () => {
    await start(NPM);
    type('New value', 'x', dialog());
    fireEvent.mouseDown(dialog().parentElement!);
    expect(field('New value', dialog()).value).toBe('x');
    press('Cancel', dialog());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Remove', () => {
  it('names who loses access, and says what stays and what to revoke', async () => {
    access = given('e-key');
    await open(DEPLOY);
    press('Remove…');
    expect(screen.getByRole('dialog', { name: 'Remove GitHub deploy key?' })).toBeTruthy();
    expect(within(dialog()).getByText('oide and 1 agent lose access at once. The log is kept.')).toBeTruthy();
    expect(within(dialog()).getByText('Older backups of oIDE’s database may still hold the encrypted key. Delete it on GitHub too, so it stops working everywhere.')).toBeTruthy();
    fail = { code: 'unavailable', message: 'The oIDE server cannot be reached' };
    send(dialog());
    expect((await within(dialog()).findByText('The oIDE server cannot be reached')).getAttribute('role')).toBe('alert');
    fail = undefined;
    send(dialog());
    await waitFor(() => expect(screen.queryByTestId('vault-panel')).toBeNull());
    expect(sent.at(-1)).toEqual(['vault.removeEntry', { id: 'e-key' }]);
    expect(screen.queryByRole('button', { name: /^GitHub deploy key/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add entry' })));
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['Entry removed']);
  });

  it('says so when nobody has access, and Cancel keeps the entry', async () => {
    access = given('e-key').slice(0, 1);
    await open(NPM);
    press('Remove…');
    expect(within(dialog()).getByText('Nobody has access to it. The log is kept.')).toBeTruthy();
    press('Cancel', dialog());
    fireEvent.click(screen.getByRole('button', { name: /^GitHub deploy key/ }));
    press('Remove…');
    expect(within(dialog()).getByText('oide loses access at once. The log is kept.')).toBeTruthy();
    expect(sent).toEqual([]);
  });
});

describe('on a server, in a tab that has not given the passphrase', () => {
  const confirm = () => screen.findByRole('dialog', { name: 'Confirm that it is you' });
  beforeEach(() => {
    web.on = true;
    proven = false;
  });

  it('a change asks for it once, over what is open, and then goes on', async () => {
    render(<VaultDialogs />);
    await open(NPM);
    press('Edit');
    type('Name', 'Release token', panel());
    fireEvent.submit(panel().querySelector('form')!);
    const ask = await confirm();
    type('Passphrase', 'not it', ask);
    send(ask);
    await within(ask).findByText('That is not the passphrase. Try again.');
    type('Passphrase', PASS, ask);
    send(ask);
    await waitFor(() => expect(entries.find((e) => e.id === NPM.id)!.name).toBe('Release token'));
    expect(screen.queryByRole('dialog', { name: 'Confirm that it is you' })).toBeNull();
    expect(sent.map(([c]) => c)).toEqual(['vault.editEntry', 'vault.confirmTab', 'vault.confirmTab', 'vault.editEntry']);
  });

  it('Cancel changes nothing and says so', async () => {
    render(<VaultDialogs />);
    await open(NPM);
    press('Edit');
    type('Name', 'Release token', panel());
    fireEvent.submit(panel().querySelector('form')!);
    fireEvent.click(within(await confirm()).getByRole('button', { name: 'Cancel' }));
    expect(await within(panel()).findByText('Nothing was changed: this needs your passphrase first.')).toBeTruthy();
    expect(entries).toContain(NPM);
  });

  it('unlocking gives it too, so nothing asks again', async () => {
    await act(() => unlockVault(PASS));
    expect(sent.map(([c]) => c)).toEqual(['vault.unlock', 'vault.confirmTab']);
    expect(proven).toBe(true);
  });
});
