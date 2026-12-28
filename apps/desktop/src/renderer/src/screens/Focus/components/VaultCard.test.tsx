// @vitest-environment jsdom
/** What an agent asks of the Vault, in Focus: the card, its two dialogs, its transcript line and the Details row. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, VAULT_WORDS, type AgentEvent, type OideBridge, type VaultAccessInfo, type VaultRequest, type VaultStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { projects, settings } from '../../../lib/mock/fixtures';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { useVault } from '../../../stores/vault';
import { useVaultRequestsStore } from '../../../stores/vaultRequests';
import FocusScreen from '../index';
import { VAULT_SETTLE_MS } from './VaultCard';

const ENTRIES = [
  { id: 'e-npm', kind: 'token' as const, name: 'npm publish token', note: '', hosts: ['api.npmjs.org'], commands: ['npm publish'], createdAt: 1, updatedAt: 1 },
  { id: 'e-key', kind: 'ssh-key' as const, name: 'staging key', note: '', hosts: ['staging.example.com'], commands: [], createdAt: 1, updatedAt: 1 },
];
const request = (patch: Partial<VaultRequest> = {}): VaultRequest => ({
  id: 'v1',
  at: 1,
  agent: { id: 'a1', name: 'Publish 1.14.1' },
  project: { id: 'oide', name: 'oide' },
  startedBy: { kind: 'person' },
  unattended: false,
  entry: { id: 'e-npm', name: 'npm publish token', kind: 'token' },
  use: { command: 'npm publish --access public', secretIn: { way: 'env', variable: 'NODE_AUTH_TOKEN' } },
  outside: false,
  reason: 'The last step of this card.',
  ...patch,
});

let requests: VaultRequest[];
let access: VaultAccessInfo[];
let events: AgentEvent[];
/** Answers to a command, in order: an error text, or what it resolves to. */
let answers: Record<string, unknown[]>;
let listeners: Array<[string, (p: unknown) => void]> = [];

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  const next = answers[command]?.shift();
  if (typeof next === 'string') throw new Error(next);
  switch (command) {
    case 'vault.listRequests':
      return requests;
    case 'vault.listEntries':
      return { entries: ENTRIES, damaged: [] };
    case 'vault.listAccess':
      return { access, damaged: [] };
    case 'vault.answerRequest':
      requests = requests.filter((r) => r.id !== (_input as { id: string }).id);
      return { request: request(), decision: 'once' };
    case 'vault.confirmTab':
      return { proof: 'p', validUntil: 1 };
    case 'agents.events':
      return events;
    case 'agents.goal':
      return { projectId: 'oide', goal: 'A goal' };
    case 'artifacts.uses':
      return {};
    case 'git.diff':
    case 'artifacts.list':
    case 'extensions.installed':
    case 'extensions.enabledFor':
      return [];
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
installFallbackBridge({
  invoke: invoke as unknown as OideBridge['invoke'],
  on: ((channel: string, fn: (p: unknown) => void) => {
    const entry: [string, (p: unknown) => void] = [channel, fn];
    listeners.push(entry);
    return () => void (listeners = listeners.filter((l) => l !== entry));
  }) as unknown as OideBridge['on'],
  platform: 'win32',
});
const emit = async (channel: string, payload: unknown) => act(async () => listeners.filter(([c]) => c === channel).forEach(([, fn]) => fn(payload)));

const UNLOCKED: VaultStatus = { state: 'unlocked', unlockedSince: 1, runningSince: 1 };
const LOCKED: VaultStatus = { state: 'locked', runningSince: 1 };
const agent = (patch: Partial<AgentSummary> = {}): AgentSummary =>
  AgentSummary.parse({ id: 'a1', projectId: 'oide', title: 'Publish 1.14.1', status: 'needs-permission', mode: 'default', model: 'opus', createdAt: 1, updatedAt: 1, vaultWait: { since: 1, locked: false, requestId: 'v1' }, ...patch });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const settle = () => wait(VAULT_SETTLE_MS);

/** Opens the agent in Focus, with its card just there. */
async function open(patch: Partial<AgentSummary> = {}, status: VaultStatus = UNLOCKED) {
  const a = agent(patch);
  useVault.setState({ status, dialog: null });
  useAgents.setState({ byId: { [a.id]: a }, order: [a.id], events: {}, loaded: true });
  useRouter.setState({ route: { screen: 'focus', params: { agentId: a.id } }, back: [], forward: [] });
  render(<FocusScreen />);
  await wait(0);
}
const card = () => screen.getByRole('group', { name: 'Vault request' });
const button = (name: string | RegExp) => within(card()).getByRole('button', { name });
const buttons = () => within(card()).getAllByRole('button').map((b) => b.textContent);
const click = async (el: HTMLElement) => {
  el.focus();
  await act(async () => void fireEvent.click(el));
  await wait(0);
};
const press = async (key: string, init: object = {}) => {
  await act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init }));
  await wait(0);
};
const type = (text: string) => fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: text } });
const sent = (command = 'vault.answerRequest') => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);

let detach: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  requests = [request()];
  access = [];
  events = [];
  answers = {};
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useUi.setState({ toasts: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
  vi.useRealTimers();
});

describe('what it shows', () => {
  it('a command: who asks, the whole command, how the secret goes in, the reason as the agent’s words, and what oIDE does', async () => {
    await open();
    const text = card().textContent!;
    expect(text).toContain('Wants to use npm publish token');
    expect(text).toContain('AgentPublish 1.14.1, started by you');
    expect(text).toContain('Projectoide');
    expect(text).toContain('Commandnpm publish --access public');
    expect(text).toContain('SecretIn the variable NODE_AUTH_TOKEN');
    expect(text).toContain('Reason, in the agent’s own words“The last step of this card.”');
    expect(text).toContain('oIDE runs the command and removes the token from its output. The command itself can still read it.');
    expect(buttons()).toEqual(['Allow onceY', 'This session', 'Always…', 'DenyD']);
  });

  it('a web request and an SSH host', async () => {
    requests = [request({ use: { host: 'api.npmjs.org', method: 'POST', url: 'https://api.npmjs.org/v1/packages?dry=1' }, startedBy: { kind: 'autopilot' } })];
    await open();
    expect(card().textContent).toContain('RequestPOST https://api.npmjs.org/v1/packages?dry=1');
    expect(card().textContent).toContain('started by Autopilot');
    expect(card().textContent).toContain('oIDE sends the request. The agent chose its headers and body, which are not shown here, and sees only the answer.');
    requests = [request({ id: 'v2', entry: { id: 'e-key', name: 'staging key', kind: 'ssh-key' }, use: { host: 'staging.example.com' } })];
    await emit('vault.accessChanged', { entry: 'e-key' });
    expect(card().textContent).toContain('Hoststaging.example.com');
    expect(card().textContent).toContain('oIDE signs the connection. The agent does not see the key.');
    expect(card().textContent).not.toContain('Server key');
  });

  it('shows the key of the SSH server that a yes is for, and whether it was known; another key is another request', async () => {
    const key = { host: 'staging.example.com', type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:first', known: false };
    const ssh = request({ entry: { id: 'e-key', name: 'staging key', kind: 'ssh-key' }, use: { host: 'staging.example.com' }, hostKeys: [key] });
    requests = [ssh];
    await open();
    expect(card().textContent).toContain('Server keySHA256:first ssh-ed25519Not in a known_hosts file: this is what the server says.');
    await settle();
    requests = [{ ...ssh, hostKeys: [{ ...key, fingerprint: 'SHA256:other', known: true }] }];
    await emit('vault.accessChanged', { entry: 'e-key' });
    expect(card().textContent).toContain('SHA256:other ssh-ed25519From a known_hosts file');
    await click(button(/^Allow once/));
    expect(sent()).toEqual([]);
  });

  it('a use outside the entry says so, and lasts for no longer than this once', async () => {
    requests = [request({ use: { host: 'evil.example.org' }, outside: true })];
    await open();
    expect(card().textContent).toContain('Not one of this entry’s addresses (api.npmjs.org).');
    expect(buttons()).toEqual(['Allow onceY', 'DenyD']);
  });

  it('writes out what is not visible in the agent’s text', async () => {
    requests = [request({ agent: { id: 'a1', name: 'Pub\u200Blish' }, use: { command: 'npm publish \u202Etxt.exe\u0007' }, reason: 'Fine\u2066 really' })];
    await open();
    const text = card().textContent!;
    expect(text).toContain('Pub[U+200B]lish');
    expect(text).toContain('npm publish [U+202E]txt.exe[U+0007]');
    expect(text).toContain('Fine[U+2066] really');
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u200B\u202E\u2066\u0007]/);
  });

  it('a very long command is all there, and opens in full when it does not fit', async () => {
    const command = `node ${'x'.repeat(9000)} --the-end`;
    requests = [request({ use: { command } })];
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent!.length > 5000 ? 900 : 0;
    });
    await open();
    expect(card().textContent).toContain(command);
    await click(button('Show all'));
    expect(within(screen.getByRole('dialog', { name: 'Command' })).getByRole('group', { name: 'Whole command' }).textContent).toBe(command);
    height.mockRestore();
  });

  it('an agent that cannot start because its model key is in the locked vault: says so, and offers Unlock', async () => {
    await open({ status: 'queued', vaultWait: { since: 1, locked: true, modelKey: true } }, LOCKED);
    expect(card().textContent).toContain("The key of this agent's model is in it. The agent starts once you unlock it.");
    expect(buttons()).toEqual(['Unlock']);
    expect(screen.getByRole('region', { name: 'Waiting for the vault' })).toBeTruthy();
  });

  it('an agent that cannot start because the token of an MCP server is in the locked vault: says so, and offers Unlock', async () => {
    await open({ status: 'queued', vaultWait: { since: 1, locked: true, mcpTokens: true } }, LOCKED);
    expect(card().textContent).toMatch(/token of an MCP server.*starts once you unlock it\./);
    expect(card().textContent).not.toMatch(/model/);
    expect(buttons()).toEqual(['Unlock']);
  });

  it('a locked vault offers Unlock, and asks main for no names', async () => {
    await open({ vaultWait: { since: 1, locked: true } }, LOCKED);
    expect(card().textContent).toContain('The vault is locked');
    expect(buttons()).toEqual(['Unlock']);
    expect(sent('vault.listRequests')).toEqual([]);
    await click(button('Unlock'));
    expect(useVault.getState().dialog).toBe('unlock');
  });

  it('locking takes the request away at once', async () => {
    await open();
    await act(async () => useVault.setState({ status: LOCKED }));
    expect(card().textContent).not.toContain('npm publish');
    expect(useVaultRequestsStore.getState().data).toBeNull();
  });

  it('stays after the agent ended its turn, and says what an answer then does', async () => {
    requests = [request({ unattended: true, startedBy: { kind: 'autopilot' } })];
    await open({ status: 'turn-ended', vaultWait: { since: 1, locked: false, requestId: 'v1', noAnswer: true } });
    expect(card().textContent).toContain('The agent has ended its turn and uses no running slot. If you allow this, oIDE tells it to carry on. To let every Autopilot card do this, choose Always for oide.');
    await settle();
    await click(button(/^Allow once/));
    expect(sent()).toEqual([{ id: 'v1', decision: 'once' }]);
  });

  it('finished work and an error keep their own card under it', async () => {
    await open({ status: 'error', error: 'It broke', vaultWait: { since: 1, locked: false, requestId: 'v1', noAnswer: true } });
    expect(card()).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Stopped with an error' })).toBeTruthy();
  });

  it('is gone once there is an answer that only waits to be told', async () => {
    await open({ status: 'stopped', vaultWait: { since: 1, locked: false, requestId: 'v1', noAnswer: true, notWoken: 'stopped' } });
    expect(screen.queryByRole('group', { name: 'Vault request' })).toBeNull();
  });

  it('a list that cannot be read says so, and can be read again', async () => {
    answers = { 'vault.listRequests': ['[internal] No connection.'] };
    await open();
    expect(card().textContent).toContain('No connection.');
    await click(button('Try again'));
    expect(card().textContent).toContain('npm publish token');
  });
});

describe('answering', () => {
  it('nothing right after it appears, by click or key; a key pressed meanwhile starts the wait again', async () => {
    await open();
    await click(button(/^Allow once/));
    await press('y');
    await wait(VAULT_SETTLE_MS - 50);
    await press('y');
    await wait(100);
    await press('y');
    expect(sent()).toEqual([]);
    await settle();
    await press('y', { repeat: true });
    expect(sent()).toEqual([]);
    await press('y');
    expect(sent()).toEqual([{ id: 'v1', decision: 'once' }]);
  });

  it('the next request takes no answer meant for the one before', async () => {
    requests = [request(), request({ id: 'v2', use: { command: 'npm publish --tag next' } })];
    await open();
    expect(card().textContent).toContain('One more request of this agent comes after this one.');
    await settle();
    await press('y');
    await press('y');
    expect(card().textContent).toContain('--tag next');
    expect(sent()).toEqual([{ id: 'v1', decision: 'once' }]);
  });

  it.each([
    ['This session', 'session'],
    ['Deny', 'denied'],
  ])('%s', async (name, decision) => {
    await open();
    await settle();
    await click(button(new RegExp(`^${name}`)));
    expect(sent()).toEqual([{ id: 'v1', decision }]);
    expect(screen.queryByRole('group', { name: 'Vault request' })).toBeNull();
  });

  it('D denies', async () => {
    await open();
    await settle();
    await press('d');
    expect(sent()).toEqual([{ id: 'v1', decision: 'denied' }]);
  });

  it('one answered elsewhere says so and goes away', async () => {
    await open();
    await settle();
    answers = { 'vault.answerRequest': ['[not_found] This request is not open any more.'] };
    requests = [];
    await click(button(/^Allow once/));
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['This request is not open any more.']);
    expect(screen.queryByRole('group', { name: 'Vault request' })).toBeNull();
  });

  it('on a server the first Allow asks for the passphrase, and repeats what it allows', async () => {
    await open();
    await settle();
    answers = { 'vault.answerRequest': ['[needs_proof] First the passphrase.'], 'vault.confirmTab': ['[wrong_passphrase] No.'] };
    await click(button('This session'));
    const dialog = screen.getByRole('dialog', { name: 'Confirm that it is you' });
    expect(dialog.textContent).toContain('Allow this session: npm publish token');
    expect(dialog.textContent).toContain('Publish 1.14.1 · oide');
    expect(dialog.textContent).toContain('npm publish --access public');
    type('wrong words here');
    await click(within(dialog).getByRole('button', { name: 'Allow this session' }));
    expect(dialog.textContent).toContain('That is not the passphrase. Try again.');
    expect(sent()).toHaveLength(1);
    type('four quiet random words');
    await click(within(dialog).getByRole('button', { name: 'Allow this session' }));
    expect(sent('vault.confirmTab').at(-1)).toEqual({ passphrase: 'four quiet random words' });
    expect(sent().at(-1)).toEqual({ id: 'v1', decision: 'session' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Always', () => {
  const always = async () => {
    await open();
    await settle();
    await click(button('Always…'));
    return within(screen.getByRole('dialog', { name: 'Always allow npm publish token?' }));
  };

  it('this agent, what it covers, and the passphrase', async () => {
    const dialog = await always();
    expect(dialog.getByRole('radio', { name: /This agent/ }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('Only for npm publish. Anything else asks again.');
    await click(dialog.getByRole('button', { name: 'Always allow' }));
    expect(screen.getByRole('dialog').textContent).toContain('Enter the passphrase.');
    expect(sent()).toEqual([]);
    type('four quiet random words');
    await click(dialog.getByRole('button', { name: 'Always allow' }));
    expect(sent()).toEqual([{ id: 'v1', decision: 'always', to: { kind: 'agent' }, passphrase: 'four quiet random words' }]);
  });

  it('all agents of the project; the tick for those nobody watches starts empty, also when one of them asks', async () => {
    requests = [request({ unattended: true, startedBy: { kind: 'schedule' } })];
    const dialog = await always();
    expect(dialog.getByRole('radio', { name: /All agents in oide/ }).getAttribute('aria-checked')).toBe('true');
    const tick = dialog.getByRole('checkbox', { name: /Autopilot and scheduled agents too/ }) as HTMLInputElement;
    expect(tick.checked).toBe(false);
    type('four quiet random words');
    answers = { 'vault.answerRequest': ['[unattended] This agent works with nobody watching.'] };
    await click(dialog.getByRole('button', { name: 'Always allow' }));
    expect(screen.getByRole('dialog').textContent).toContain('This agent works with nobody watching.');
    await click(tick);
    await click(dialog.getByRole('button', { name: 'Always allow' }));
    expect(sent().at(-1)).toEqual({ id: 'v1', decision: 'always', to: { kind: 'project', unattended: true }, passphrase: 'four quiet random words' });
  });
});

describe('the transcript and the Details', () => {
  // jsdom has no layout: without a size the virtualizer renders no rows.
  beforeEach(() => {
    for (const prop of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) vi.spyOn(HTMLElement.prototype, prop, 'get').mockReturnValue(800);
  });
  afterEach(() => vi.restoreAllMocks());

  const call = (name: string, result?: { content: string; isError?: boolean }): AgentEvent[] =>
    [
      { type: 'tool-use', agentId: 'a1', seq: 1, ts: 1, toolUseId: 't1', name, input: { entry: 'npm publish token' } },
      ...(result ? [{ type: 'tool-result', agentId: 'a1', seq: 2, ts: 2, toolUseId: 't1', isError: false, ...result }] : []),
    ] as unknown as AgentEvent[];
  const details = () => screen.getByText('Runs on').closest('dl')!.textContent!;

  it.each(['mcp__oide__vault_ask', 'mcp_oide_vault_run'])('%s waits for you, and the Details say that no access was given', async (name) => {
    events = call(name);
    await open();
    expect(screen.getByRole('button', { name: 'Vault npm publish token, running…, waiting for your permission' }).textContent).toContain('waiting for you');
    expect(details()).toContain('VaultNo access given');
  });

  it('a denied one says so', async () => {
    events = call('mcp__oide__vault_ask', { content: VAULT_WORDS.denied('npm publish token'), isError: true });
    await open({ status: 'running', vaultWait: undefined });
    expect(screen.getByRole('button', { name: 'Vault npm publish token, denied' })).toBeTruthy();
  });

  it('the Details name what the agent may use, and nothing for one that never asked', async () => {
    access = [
      { id: 'x1', at: 1, entry: 'e-npm', how: 'session', holder: { kind: 'agent', id: 'a1', name: 'Publish', projectId: 'oide' } },
      { id: 'x2', at: 1, entry: 'e-key', how: 'always', holder: { kind: 'project', id: 'oide', name: 'oide', unattended: false } },
      { id: 'x3', at: 1, entry: 'e-key', how: 'always', holder: { kind: 'agent', id: 'other', name: 'Other', projectId: 'oide' } },
    ];
    await open({ status: 'running', vaultWait: undefined });
    expect(details()).toContain('Vaultnpm publish token, this sessionstaging key, always, by oide’s access');
    access = [];
    await emit('vault.accessChanged', { entry: 'e-npm' });
    expect(details()).not.toContain('Vault');
  });
});
