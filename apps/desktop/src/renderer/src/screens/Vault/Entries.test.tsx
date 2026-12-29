// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Commands, holdsClaudeSignIn, VAULT_ENTRY_LIMITS, type OideBridge, type VaultAccessInfo, type VaultAddEntryInput, type VaultEntrySummary, type VaultLastUse } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { navigate, useRouter } from '../../stores/router';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import VaultScreen from './index';
import { VaultDialogs } from './VaultDialogs';
import { dayAndTime, usedText } from './time';
import { accessText } from './useEntries';

/** The entries and the form against a stand-in for main that answers as `VaultEntries` does (wiki vault.md › Entries). */

const MARKER = 'MARKER-secret';
const PUBLIC = 'ssh-ed25519 AAAAC3Example oide-vault';
const DEPLOY: VaultEntrySummary = { id: 'e-key', kind: 'ssh-key', name: 'GitHub deploy key', note: 'Pushes to our repositories.', hosts: ['github.com'], commands: [], createdAt: 1, updatedAt: 1, publicKey: PUBLIC };
const NPM: VaultEntrySummary = { id: 'e-npm', kind: 'token', name: 'npm publish token', note: '', hosts: [], commands: ['npm publish', 'npm view'], createdAt: 2, updatedAt: 2 };

let entries: VaultEntrySummary[];
let damaged: string[];
let access: VaultAccessInfo[];
let uses: VaultLastUse[];
let sent: Array<[string, unknown]>;
let refused: { command: string; code: string; message: string } | undefined;
let hold: Promise<void> | undefined;
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown) => act(() => listeners.get(event)?.forEach((fn) => fn(payload)));

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (!command.startsWith('vault.')) return {};
  if (refused?.command === command) throw new Error(`[${refused.code}] ${refused.message}`);
  if (command === 'vault.listRequests') return [];
  if (command === 'vault.listEntries') return { entries, damaged };
  if (command === 'vault.listAccess') return { access, damaged: [] };
  if (command === 'vault.listUses') return uses;
  if (command === 'vault.listSystem') return { entries: [], damaged: [], movable: [] };
  sent.push([command, input]);
  await hold;
  if (command === 'vault.lock') {
    const status = { state: 'locked', runningSince: 1 };
    emit('vault.changed', status);
    return status;
  }
  // As the router does: what the schema does not take never reaches the Vault.
  const i = Commands[command as 'vault.addEntry'].input.parse(input) as VaultAddEntryInput;
  if (Object.values(i.value ?? {}).concat(i.note).some(holdsClaudeSignIn)) throw new Error('[claude_sign_in] This is a Claude sign-in.');
  const entry: VaultEntrySummary = { id: `e-${sent.length}`, kind: i.value?.kind ?? 'ssh-key', name: i.name, note: i.note, hosts: i.hosts, commands: i.commands ?? [], createdAt: 3, updatedAt: 3, ...(i.value && i.value.kind !== 'ssh-key' ? {} : { publicKey: PUBLIC }) };
  entries = [...entries, entry];
  return entry;
}

beforeEach(() => {
  entries = [DEPLOY, NPM];
  [damaged, access, uses, sent] = [[], [], [], []];
  refused = undefined;
  hold = undefined;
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
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 1 }, lockedByHand: false, dialog: null });
  useRouter.setState({ route: { screen: 'vault', params: {} }, back: [], forward: [] });
});
afterEach(async () => {
  cleanup();
  // A dialog and a sheet that closed have a timer left (the browser's Back, lib/backStep.ts), which needs the page.
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show() {
  render(
    <>
      <VaultScreen />
      <VaultDialogs />
    </>,
  );
  if (entries.length) await screen.findByRole('button', { name: new RegExp(entries[0]!.name) });
}
const button = (name: string | RegExp, scope: HTMLElement = document.body) => within(scope).getByRole('button', { name });
const press = (name: string | RegExp, scope?: HTMLElement) => fireEvent.click(button(name, scope));
const field = (name: string) => within(screen.getByTestId('vault-panel')).getByLabelText(name, { selector: 'input, textarea' }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const send = () => fireEvent.submit(screen.getByTestId('vault-panel').querySelector('form')!);
const panel = (name: string) => screen.findByRole('complementary', { name });
const openForm = async () => {
  await show();
  press('Add entry');
  return panel('Add an entry');
};
const addHost = (host: string) => {
  type('Only these addresses', host);
  fireEvent.keyDown(field('Only these addresses'), { key: 'Enter' });
};

async function expectError(name: string, text: string | RegExp) {
  const alert = await screen.findByText(text);
  expect(alert.getAttribute('role')).toBe('alert');
  expect(field(name).getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(field(name).getAttribute('aria-describedby')!)!.contains(alert)).toBe(true);
  // An effect moves it, right after the text is there.
  await waitFor(() => expect(document.activeElement).toBe(field(name)));
}
/** Not in the text, the attributes or a field of the page, nor in anything kept beside it. */
function expectNoMarker() {
  const typed = [...document.querySelectorAll<HTMLInputElement>('input, textarea')].map((f) => f.value);
  const kept = [useVault, useUi, useRouter].map((store) => JSON.stringify(store.getState()));
  for (const text of [document.documentElement.outerHTML, ...typed, ...kept, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })]) expect(text).not.toContain('MARKER');
}

describe('the list', () => {
  it('says what each entry is, where it may be used, who has access and when it was last used', async () => {
    const holder = { kind: 'agent', id: 'a', name: 'Publish', projectId: 'p' } as const;
    access = [
      { id: '1', at: 1, entry: 'e-key', how: 'always', holder: { kind: 'project', id: 'p', name: 'oide', unattended: false } },
      { id: '2', at: 1, entry: 'e-key', how: 'session', holder },
      { id: '3', at: 1, entry: 'e-key', how: 'always', holder },
    ];
    uses = [{ entry: 'e-key', at: new Date().setHours(0, 5, 0, 0) }];
    await show();
    const rows = within(screen.getByRole('region', { name: 'Entries' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['GitHub deploy keySSH key · only github.comoide and 1 agentUsed 00:05', 'npm publish tokenToken · only npm publish, npm viewNo access givenNever used']);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Entries', 'Log']);
  });

  it('an empty one says what to do; damaged entries are counted', async () => {
    entries = [];
    await show();
    expect(await screen.findByText('No entries yet')).toBeTruthy();
    expect(screen.getByText(/^Choose Add entry to put in a token/)).toBeTruthy();
    damaged = ['x', 'y'];
    emit('vault.entryChanged', { id: 'x' });
    expect(await screen.findByText(/^2 entries are damaged/)).toBeTruthy();
    expect(screen.queryByText('No entries yet')).toBeNull();
  });

  it('is read again after an event, and says when it cannot be read', async () => {
    await show();
    refused = { command: 'vault.listUses', code: 'unavailable', message: 'The oIDE server cannot be reached' };
    emit('vault.accessChanged', { entry: 'e-npm' });
    expect(await screen.findByText('The oIDE server cannot be reached')).toBeTruthy();
    refused = undefined;
    entries = [NPM];
    press('Try again');
    expect(await screen.findByRole('button', { name: /npm publish token/ })).toBeTruthy();
    expect(screen.queryByText('GitHub deploy key')).toBeNull();
  });
});

describe('opened to add an entry (`add` in the route)', () => {
  const atVault = () => useRouter.setState({ route: { screen: 'setup', params: { step: 'vault' } }, back: [], forward: [] });
  const shownForm = () => screen.queryByRole('complementary', { name: 'Add an entry' });

  it('shows the form with the focus in it, once: a later visit does not', async () => {
    atVault();
    navigate('vault', { add: true });
    await show();
    expect(shownForm()).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Token' }));
    expect(useRouter.getState().route).toEqual({ screen: 'vault', params: {} });
    // Back goes to where the person came from, and forward again to the list.
    cleanup();
    useRouter.getState().goBack();
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'vault' } });
    useRouter.getState().goForward();
    await show();
    expect(shownForm()).toBeNull();
  });

  it('waits for the unlock when the vault was locked meanwhile', async () => {
    atVault();
    useVault.setState({ status: { state: 'locked', runningSince: 1 } });
    navigate('vault', { add: true });
    render(<VaultScreen />);
    expect(shownForm()).toBeNull();
    act(() => useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 2 } }));
    expect(await panel('Add an entry')).toBeTruthy();
    expect(useRouter.getState().route).toEqual({ screen: 'vault', params: {} });
  });

  it('asks before it takes the place of a half-changed entry', async () => {
    await show();
    press(/npm publish token/);
    press('Edit', await panel('npm publish token'));
    type('Name', 'npm token');
    act(() => navigate('vault', { add: true }));
    expect(shownForm()).toBeNull();
    press('Discard', await screen.findByRole('dialog', { name: 'Discard your changes?' }));
    expect(await panel('Add an entry')).toBeTruthy();
  });
});

describe('an entry', () => {
  it('shows its note, places, public key and last use beside the list, and its value only as hidden', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    uses = [{ entry: 'e-key', at: Date.now(), agent: { id: 'agt-1', name: 'Publish version 1.14.1', exists: true } }];
    await show();
    press(/GitHub deploy key/);
    const p = await panel('GitHub deploy key');
    expect(within(p).getByRole('tab', { name: 'Details' })).toBeTruthy();
    expect(button(/GitHub deploy key/, screen.getByTestId('vault-screen')).getAttribute('aria-current')).toBe('true');
    for (const text of ['Pushes to our repositories.', 'github.com', PUBLIC, 'Private key']) expect(within(p).getByText(text)).toBeTruthy();
    expect(within(p).getByRole('img', { name: 'Hidden' })).toBeTruthy();
    press('Copy', p);
    expect(writeText).toHaveBeenCalledWith(PUBLIC);
    press('Publish version 1.14.1', p);
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'agt-1' } });
  });

  it('an agent that is gone is named without a link; closing gives the focus back to the row', async () => {
    uses = [{ entry: 'e-npm', at: Date.now(), agent: { id: 'agt-1', name: 'Long gone', exists: false } }];
    await show();
    press(/npm publish token/);
    const p = await panel('npm publish token');
    expect(within(p).getByText('Long gone').tagName).toBe('SPAN');
    expect(within(p).getByText('No note.')).toBeTruthy();
    button('Close', p).focus();
    press('Close', p);
    expect(screen.queryByTestId('vault-panel')).toBeNull();
    expect(document.activeElement).toBe(button(/npm publish token/));
  });

  it('closes when the entry is removed elsewhere', async () => {
    await show();
    press(/npm publish token/);
    await panel('npm publish token');
    entries = [DEPLOY];
    emit('vault.entryChanged', { id: 'e-npm' });
    await waitFor(() => expect(screen.queryByTestId('vault-panel')).toBeNull());
  });
});

describe('the form for a new entry', () => {
  const KEY = `-----BEGIN KEY-----\n${MARKER}\n-----END KEY-----`;
  const CASES = [
    { kind: 'Token', fill: () => type('Value', MARKER), hidden: ['Value'], value: { kind: 'token', token: MARKER } },
    {
      kind: 'Login',
      fill: () => {
        type('User name', `${MARKER}-user`);
        type('Password', MARKER);
      },
      hidden: ['User name', 'Password'],
      value: { kind: 'login', username: `${MARKER}-user`, password: MARKER },
    },
    {
      kind: 'SSH key',
      fill: () => {
        pick('Paste a key');
        type('Private key', KEY);
      },
      hidden: ['Private key'],
      value: { kind: 'ssh-key', privateKey: KEY },
    },
    { kind: 'File', fill: () => type('Text', `{"key":"${MARKER}"}`), hidden: ['Text'], value: { kind: 'file', content: `{"key":"${MARKER}"}` } },
  ];

  it.each(CASES)('adds a $kind, shows the entry, and leaves no trace of its value', async ({ kind, fill, hidden, value }) => {
    await openForm();
    pick(kind);
    type('Name', 'Mine');
    type('Note for agents', 'For the tests');
    fill();
    for (const name of hidden) {
      const f = field(name);
      expect([f.autocomplete, f.getAttribute('spellcheck'), f.dataset['1pIgnore'], f.dataset.lpignore], name).toEqual(['off', 'false', 'true', 'true']);
    }
    const file = kind === 'File';
    // Typed and not a chip yet: it counts all the same.
    type(file ? 'Only these commands' : 'Only these addresses', file ? 'gcloud storage cp' : 'a.example');
    send();
    const p = await panel('Mine');
    expect(sent).toEqual([['vault.addEntry', { name: 'Mine', note: 'For the tests', hosts: file ? [] : ['a.example'], commands: file ? ['gcloud storage cp'] : [], value }]]);
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Added\./));
    expect(within(p).getByText(file ? 'gcloud storage cp' : 'a.example')).toBeTruthy();
    expect(button(/^Mine/, screen.getByTestId('vault-screen'))).toBeTruthy();
    expectNoMarker();
    // Nor when the form opens again.
    press('Add entry');
    await panel('Add an entry');
    expectNoMarker();
    expect(field('Name').value).toBe('');
  });

  it('lets oIDE make an SSH key, and shows its public half to copy', async () => {
    await openForm();
    pick('SSH key');
    expect(screen.getByRole('radio', { name: 'Generate a new key' }).getAttribute('aria-checked')).toBe('true');
    type('Name', 'Docs deploy key');
    addHost('github.com');
    send();
    const p = await panel('Docs deploy key');
    expect(sent).toEqual([['vault.makeSshKey', { name: 'Docs deploy key', note: '', hosts: ['github.com'] }]]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('New key made. Copy its public half to the server.'));
    expect(within(p).getAllByText(PUBLIC)).toHaveLength(1);
    expect(within(p).getByText(/^On GitHub: .*The private half stays in the vault\.$/)).toBeTruthy();
  });

  it('a token can have addresses and commands: the switch counts those that do not show, and both are sent', async () => {
    await openForm();
    type('Name', 'Mine');
    type('Value', 'x');
    addHost('a.example, b.example');
    pick('Commands');
    type('Only these commands', 'npm publish');
    fireEvent.blur(field('Only these commands'));
    expect(screen.getByRole('radio', { name: 'Web addresses (2)' })).toBeTruthy();
    send();
    await panel('Mine');
    expect(sent[0]![1]).toMatchObject({ hosts: ['a.example', 'b.example'], commands: ['npm publish'] });
  });

  it('what is missing or too big is said at its field, and nothing is sent', async () => {
    await openForm();
    send();
    await expectError('Name', 'Give it a name.');
    type('Name', 'Mine');
    expect(field('Name').getAttribute('aria-invalid')).toBeNull();
    send();
    await expectError('Value', 'Paste the token.');
    pick('Login');
    send();
    await expectError('User name', 'Enter the user name.');
    type('User name', 'x');
    send();
    await expectError('Password', 'Enter the password.');
    pick('File');
    type('Text', 'é'.repeat(VAULT_ENTRY_LIMITS.valueBytes / 2 + 1));
    send();
    await expectError('Text', 'At most 64 KB. This is 65 KB.');
    type('Text', 'x');
    send();
    await expectError('Only these commands', 'Add at least one command.');
    expect(sent).toEqual([]);
  });

  it('a Claude sign-in is refused at the field that holds it', async () => {
    await openForm();
    type('Name', 'Mine');
    const signIn = `sk-ant-${'oat01'}-${MARKER}`;
    type('Value', signIn);
    addHost('a.example');
    send();
    const text = 'This is a Claude sign-in credential. The vault does not store those. Sign in under Settings › Claude Code instead.';
    await expectError('Value', text);
    type('Value', 'x');
    type('Note for agents', signIn);
    send();
    await expectError('Note for agents', text);
  });

  it.each([
    ['invalid_host', 'A host is a full name such as github.com.', 'Only these addresses'],
    ['invalid_command', 'A command is a program and its first words.', 'Only these commands'],
    ['no_place', 'Name at least one host.', 'Only these addresses'],
  ])('main’s %s is said at its field, also when the other list shows', async (code, message, at) => {
    await openForm();
    type('Name', 'Mine');
    type('Value', 'x');
    addHost('a.example');
    refused = { command: 'vault.addEntry', code, message };
    send();
    await expectError(at, code === 'no_place' ? 'Add at least one address.' : message);
  });

  it('what is wrong with a pasted key is said at the key; no connection is about no field', async () => {
    await openForm();
    pick('SSH key');
    pick('Paste a key');
    type('Name', 'Mine');
    type('Private key', 'ssh-ed25519 AAAA');
    addHost('a.example');
    refused = { command: 'vault.addEntry', code: 'public_key', message: 'This is a public key.' };
    send();
    await expectError('Private key', 'This is a public key.');
    refused = { command: 'vault.addEntry', code: 'unavailable', message: 'The oIDE server cannot be reached' };
    send();
    expect((await screen.findByText('The oIDE server cannot be reached')).getAttribute('role')).toBe('alert');
    expect(field('Private key').getAttribute('aria-invalid')).toBeNull();
    expect(field('Private key').value).toBe('ssh-ed25519 AAAA');
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByTestId('vault-panel')).getByRole('button', { name: 'Add entry' })));
  });

  it('stays until main has answered', async () => {
    const p = await openForm();
    type('Name', 'Mine');
    type('Value', MARKER);
    addHost('a.example');
    let answer!: () => void;
    hold = new Promise((r) => (answer = r));
    send();
    await waitFor(() => expect((button('Cancel', p) as HTMLButtonElement).disabled).toBe(true));
    press('Close', p);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field('Name').readOnly).toBe(true);
    answer();
    await panel('Mine');
  });
});

describe('closing the form', () => {
  const question = () => screen.findByRole('dialog', { name: 'Discard this entry?' });

  it('an empty one closes at once, and gives the focus back to Add entry', async () => {
    const p = await openForm();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Token' }));
    press('Cancel', p);
    expect(screen.queryByTestId('vault-panel')).toBeNull();
    expect(document.activeElement).toBe(button('Add entry'));
  });

  it.each([
    ['a value', () => type('Value', MARKER)],
    ['a chip', () => addHost('a.example')],
    ['an address that is no chip yet', () => type('Only these addresses', 'a.ex')],
  ])('with %s it asks first; Keep editing keeps it all, Discard leaves nothing', async (_what, fill) => {
    const p = await openForm();
    type('Name', 'Half');
    fill();
    press('Close', p);
    press('Keep editing', await question());
    expect(field('Name').value).toBe('Half');
    press('Cancel', p);
    press('Discard', await question());
    expect(screen.queryByTestId('vault-panel')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectNoMarker();
    expect(sent).toEqual([]);
  });

  it('asks too before another entry opens or the vault is locked from here', async () => {
    await openForm();
    type('Value', MARKER);
    press(/npm publish token/);
    press('Keep editing', await question());
    press('Lock now');
    expect(sent).toEqual([]);
    press('Keep editing', await question());
    press(/npm publish token/);
    press('Discard', await question());
    await panel('npm publish token');
    press('Lock now');
    await waitFor(() => expect(sent).toEqual([['vault.lock', undefined]]));
  });
});

it('on a phone the panel is a sheet, and Escape asks about a half-filled form', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  await show();
  button('Add entry').focus();
  press('Add entry');
  const sheet = await screen.findByRole('dialog', { name: 'Add an entry' });
  type('Name', 'Half');
  fireEvent.keyDown(field('Name'), { key: 'Escape' });
  const question = await screen.findByRole('dialog', { name: 'Discard this entry?' });
  press('Discard', question);
  expect(document.contains(sheet)).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(button('Add entry')));
});

it('who has access and when it was used, in words', () => {
  const by = (kind: 'agent' | 'project', id: string): VaultAccessInfo => ({ id: `${kind}${id}`, at: 1, entry: 'e', how: 'always', holder: kind === 'agent' ? { kind, id, name: id, projectId: 'p' } : { kind, id, name: id, unattended: false } });
  expect(accessText([by('agent', 'a'), by('agent', 'b')])).toBe('2 agents');
  expect(accessText([by('project', 'a'), by('project', 'b')])).toBe('2 projects');
  expect(accessText([by('project', 'billing-api')])).toBe('billing-api');
  const now = new Date(2026, 11, 28, 9, 0).getTime();
  const at = (y: number, m: number, d: number) => new Date(y, m, d, 13, 48).getTime();
  expect([usedText(undefined), usedText(now, now), usedText(at(2026, 11, 27), now)]).toEqual(['Never used', 'Used 09:00', 'Used yesterday']);
  expect(usedText(at(2025, 11, 9), now)).toMatch(/^Used .*9.*2025/);
  expect(dayAndTime(at(2026, 11, 27), now)).toBe('Yesterday 13:48');
  expect(dayAndTime(at(2026, 11, 9), now)).toMatch(/9.* 13:48$/);
});
