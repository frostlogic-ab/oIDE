// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VaultLogEvent, type AgentSummary, type OideBridge, type VaultLogRow, type VaultSystemList } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { agents as mockAgents, projects } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import VaultScreen from './index';

/** The offer to move the model keys and what oIDE keeps in the Vault, against a stand-in for main (wiki vault.md › System entries). */

const GATEWAY = { id: 'model:gw', kind: 'model-keys' as const, name: 'Work gateway', at: 1 };
const NOTHING: VaultSystemList = { entries: [], damaged: [], movable: [] };
let list: VaultSystemList;
let rows: VaultLogRow[];
let sent: Array<[string, unknown]>;
let refused: Record<string, string>;
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown = {}) => act(async () => listeners.get(event)?.forEach((fn) => fn(payload)));

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (refused[command]) throw new Error(refused[command]);
  switch (command) {
    case 'vault.listRequests':
    case 'vault.listReasons':
    case 'vault.listUses':
      return [];
    case 'vault.listEntries':
      return { entries: [], damaged: [] };
    case 'vault.listAccess':
      return { access: [], damaged: [] };
    case 'vault.listSystem':
      return list;
    case 'vault.checkLog':
      return { problems: [] };
    case 'vault.readLog': {
      const { entryId } = input as { entryId?: string };
      return { rows: rows.filter(({ event: e }) => !entryId || ('entry' in e && e.entry?.id === entryId)).reverse(), existing: [], agents: [], projects: [] };
    }
  }
  sent.push([command, input]);
  if (command === 'vault.moveIn') {
    const moved = list.movable[0]!.names.length;
    list = { ...NOTHING, entries: list.movable[0]!.names.map((name, i) => ({ ...GATEWAY, id: `model:${i}`, name })) };
    return { moved };
  }
  if (command === 'vault.removeSystem') {
    const { id } = input as { id: string };
    list = { ...list, entries: list.entries.filter((e) => e.id !== id), damaged: list.damaged.filter((e) => e.id !== id) };
  }
  return {};
}

beforeEach(() => {
  [list, rows, sent, refused] = [NOTHING, [], [], {}];
  listeners.clear();
  useAgents.setState({ byId: {}, order: [], loaded: true });
  useProjects.setState({ list: projects });
  useUi.setState({ toasts: [] });
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 1 }, lockedByHand: false, dialog: null, confirm: null });
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (payload: unknown) => void) => {
      const all = listeners.get(event) ?? new Set();
      listeners.set(event, all.add(fn));
      return () => all.delete(fn);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
});
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done, 0));
});

const show = async () => {
  render(<VaultScreen />);
  await act(async () => {});
};
const section = () => screen.getByRole('region', { name: 'Used by oIDE' });
const press = (name: string | RegExp, scope: HTMLElement = document.body) => fireEvent.click(within(scope).getByRole('button', { name }));

describe('the offer to move the model keys', () => {
  it('is not there when there is nothing to move', async () => {
    await show();
    expect(screen.queryByRole('region', { name: 'Used by oIDE' })).toBeNull();
  });

  it('names the models and what it means, and moves nothing before the click', async () => {
    list = { ...NOTHING, movable: [{ kind: 'model-keys', names: ['Work gateway', 'Local proxy'] }] };
    await show();
    const offer = screen.getByRole('form', { name: 'Move your model keys here' });
    for (const text of ['Work gateway and Local proxy', 'After a restart of oIDE, agents on these models wait until you unlock the vault.', 'Agents on your normal Claude Code sign-in start as before.', 'Old backups of oIDE’s database may still hold the old copy.']) expect(offer.textContent).toContain(text);
    expect(sent).toEqual([]);
    press('Move 2 keys', offer);
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['2 model keys moved into the vault']));
    expect(sent).toEqual([['vault.moveIn', { kind: 'model-keys' }]]);
    await waitFor(() => expect(within(section()).getAllByText(/^Model key · used by oIDE · /)).toHaveLength(2));
    expect(screen.queryByRole('form', { name: /^Move your model/ })).toBeNull();
  });

  it('says why nothing was moved, and stays', async () => {
    list = { ...NOTHING, movable: [{ kind: 'model-keys', names: ['Work gateway'] }] };
    refused = { 'vault.moveIn': '[unreadable] The key of Work gateway cannot be read.' };
    await show();
    press('Move the key');
    expect((await screen.findByRole('alert')).textContent).toBe('The key of Work gateway cannot be read.');
    expect(screen.getByRole('button', { name: 'Move the key' })).toBeTruthy();
  });

  it('on a server asks for the passphrase first, then moves', async () => {
    list = { ...NOTHING, movable: [{ kind: 'model-keys', names: ['Work gateway'] }] };
    refused = { 'vault.moveIn': '[needs_proof] Enter your passphrase.' };
    await show();
    press('Move the key');
    await waitFor(() => expect(useVault.getState().confirm).toBeTruthy());
    expect(sent).toEqual([]);
    refused = {};
    act(() => useVault.getState().confirm!(true));
    await waitFor(() => expect(sent).toEqual([['vault.moveIn', { kind: 'model-keys' }]]));
  });
});

describe('what oIDE keeps in the vault', () => {
  it('is its own kind of row, apart from the entries, with its own log', async () => {
    list = { ...NOTHING, entries: [GATEWAY] };
    const entry = { id: GATEWAY.id, name: GATEWAY.name };
    const events = [
      { kind: 'system', action: 'added', entry, rev: 'r1' },
      { kind: 'system', action: 'moved', what: 'model-keys' },
      { kind: 'system', action: 'used', entry, agent: { id: 'a1', name: 'Fix login' } },
      { kind: 'system', action: 'used', entry },
    ];
    rows = events.map((event, i) => ({ seq: i + 1, at: i + 1, event: VaultLogEvent.parse(event) }));
    await show();
    expect(section().textContent).toContain('Agents do not see them here and cannot ask for them.');
    press('Log of Work gateway', section());
    await waitFor(() => expect(section().textContent).toContain('oIDE started Fix login with it'));
    for (const text of ['A key that oIDE uses was saved', 'You tested the connection with it']) expect(section().textContent).toContain(text);
    expect(section().textContent).not.toContain('You moved');
    fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
    expect(await screen.findByText('You moved the model keys into the vault')).toBeTruthy();
    // It is none of the person's entries, but it is there.
    expect(document.body.textContent).not.toMatch(/removed\)/);
  });

  it('is removed after a question that says what it means', async () => {
    list = { ...NOTHING, entries: [GATEWAY] };
    await show();
    press('Remove the key of Work gateway');
    const dialog = await screen.findByRole('dialog', { name: 'Remove the key of Work gateway?' });
    expect(dialog.textContent).toContain('Older backups of oIDE’s database may still hold it.');
    expect(sent).toEqual([]);
    press('Remove key', dialog);
    await waitFor(() => expect(sent).toEqual([['vault.removeSystem', { id: GATEWAY.id }]]));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Used by oIDE' })).toBeNull());
  });

  it('that is damaged says so with the model it is for, and can be removed', async () => {
    list = { ...NOTHING, damaged: [{ id: 'model:gw', name: 'Work gateway' }, { id: 'model:old' }] };
    await show();
    expect(section().textContent).toContain('The key of Work gateway is damaged and cannot be read.');
    expect(section().textContent).toContain('The key of a model that is gone is damaged');
    press('Remove the key of Work gateway');
    press('Remove key', await screen.findByRole('dialog'));
    await waitFor(() => expect(sent).toEqual([['vault.removeSystem', { id: 'model:gw' }]]));
  });

  it('is read again when it changed, and says when it cannot be read', async () => {
    await show();
    list = { ...NOTHING, entries: [GATEWAY] };
    await emit('vault.systemChanged');
    expect(within(section()).getByText('Work gateway')).toBeTruthy();
    refused = { 'vault.listSystem': '[unavailable] The oIDE server cannot be reached' };
    await emit('vault.systemChanged');
    expect(within(section()).getByRole('alert').textContent).toContain('The oIDE server cannot be reached');
    refused = {};
    press('Try again');
    expect(await screen.findByText('Work gateway')).toBeTruthy();
  });
});

describe('the tokens of MCP servers', () => {
  const LINEAR = { id: 'mcp:s1', kind: 'mcp-tokens' as const, name: 'linear', at: 1 };

  it('have their own offer, next to that of the model keys, with what it means for agents', async () => {
    list = { ...NOTHING, movable: [{ kind: 'mcp-tokens', names: ['linear', 'search'] }, { kind: 'model-keys', names: ['Work gateway'] }] };
    await show();
    expect(screen.getByRole('form', { name: 'Move your model key here' })).toBeTruthy();
    const offer = screen.getByRole('form', { name: 'Move your MCP tokens here' });
    for (const text of ['linear and search', 'After a restart of oIDE, agents that use one of these MCP servers wait until you unlock the vault.', 'Agents in projects without such a server start as before.', 'Old backups of oIDE’s database may still hold the old copy.']) expect(offer.textContent).toContain(text);
    expect(offer.textContent).not.toMatch(/model/);
    press('Move 2 servers’ tokens', offer);
    await waitFor(() => expect(sent).toEqual([['vault.moveIn', { kind: 'mcp-tokens' }]]));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['The tokens of 2 MCP servers moved into the vault']));
  });

  it('are rows with their own log, and removing one says that it signs out', async () => {
    list = { ...NOTHING, entries: [LINEAR, GATEWAY] };
    const entry = { id: LINEAR.id, name: LINEAR.name };
    const events = [
      { kind: 'system', action: 'added', entry, rev: 'r1' },
      { kind: 'system', action: 'moved', what: 'mcp-tokens' },
      { kind: 'system', action: 'used', entry, agent: { id: 'a1', name: 'Fix login' } },
    ];
    rows = events.map((event, i) => ({ seq: i + 1, at: i + 1, event: VaultLogEvent.parse(event) }));
    await show();
    expect(within(section()).getByText(/^MCP token · used by oIDE · /)).toBeTruthy();
    press('Log of linear', section());
    await waitFor(() => expect(section().textContent).toContain('oIDE started Fix login with it'));
    expect(section().textContent).toContain('A token that oIDE uses was saved');
    press('Remove the token of linear');
    const dialog = await screen.findByRole('dialog', { name: 'Remove the token of linear?' });
    expect(dialog.textContent).toContain('This signs oIDE out of the server.');
    press('Remove token', dialog);
    await waitFor(() => expect(sent).toEqual([['vault.removeSystem', { id: 'mcp:s1' }]]));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['Token removed']));
    fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
    expect(await screen.findByText('You moved the tokens of your MCP servers into the vault')).toBeTruthy();
  });

  it('that are damaged say so with the server they are for', async () => {
    list = { ...NOTHING, damaged: [{ id: 'mcp:s1', name: 'linear' }, { id: 'mcp:old' }] };
    await show();
    expect(section().textContent).toContain('The token of linear is damaged and cannot be read.');
    expect(section().textContent).toContain('The token of an MCP server that is gone is damaged');
    expect(section().textContent).not.toContain('Settings › Models');
  });

  it('that an agent waits for are named in the list of a locked vault', async () => {
    const waiting: AgentSummary = { ...mockAgents[0]!, id: 'a1', title: 'Fix login', projectId: 'oide', status: 'queued', pendingPermission: undefined, vaultWait: { since: 1, locked: true, mcpTokens: true } };
    useAgents.setState({ byId: { a1: waiting }, order: ['a1'], loaded: true });
    useVault.setState({ status: { state: 'locked', runningSince: 1 } });
    await show();
    expect(screen.getByText('The token of an MCP server it uses is in the vault. It starts once you unlock it.')).toBeTruthy();
  });
});

it('a locked vault lists the agents whose model key is in it, and says that they start', async () => {
  const waiting: AgentSummary = { ...mockAgents[0]!, id: 'a1', title: 'Fix login', projectId: 'oide', status: 'queued', pendingPermission: undefined, vaultWait: { since: 1, locked: true, modelKey: true } };
  useAgents.setState({ byId: { a1: waiting }, order: ['a1'], loaded: true });
  useVault.setState({ status: { state: 'locked', runningSince: 1 } });
  await show();
  expect(screen.getByText('Waiting for the vault · 1')).toBeTruthy();
  expect(screen.getByText('The key of its model is in the vault. It starts once you unlock it.')).toBeTruthy();
  // That is about agents that asked for an entry.
  expect(screen.queryByText(/^When you unlock, agents/)).toBeNull();
});
