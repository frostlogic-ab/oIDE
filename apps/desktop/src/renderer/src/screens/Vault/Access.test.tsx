// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Commands, VaultAccessList, type AgentSummary, type OideBridge, type Project, type VaultAccessInfo, type VaultAccessListed, type VaultEntrySummary, type VaultGiveAccessInput } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import { revokedText } from './access';
import { OPEN_POLL_MS } from './AccessTab';
import VaultScreen from './index';
import { sinceDay, usedWhen } from './time';

/** Who has access to an entry, against a stand-in for main that answers as `VaultAccess` does (wiki vault.md › Access). */

const PASS = 'seven green kettles';
const base = { note: '', hosts: [], commands: [], createdAt: 1, updatedAt: 1 };
const DEPLOY: VaultEntrySummary = { ...base, id: 'e-key', kind: 'ssh-key', name: 'GitHub deploy key', hosts: ['github.com'], publicKey: 'ssh-ed25519 KEY' };
const NPM: VaultEntrySummary = { ...base, id: 'e-npm', kind: 'token', name: 'npm publish token', hosts: ['registry.npmjs.org'], commands: ['npm publish'] };
const PROJECTS = [
  { id: 'p-oide', name: 'oide' },
  { id: 'p-docs', name: 'docs-site' },
  { id: 'p-bill', name: 'billing-api' },
] as Project[];
const agent = (id: string, title: string, projectId: string, more: Partial<AgentSummary> = {}) => ({ id, title, projectId, createdAt: 1, status: 'running', ...more }) as AgentSummary;
const AGENTS = [
  agent('a-guide', 'Rewrite the guide', 'p-docs', { createdAt: 5 }),
  agent('a-stripe', 'Retry webhooks', 'p-bill', { createdAt: 4 }),
  agent('x1', 'Orchestrator', 'p-oide', { kind: 'orchestrator' }),
  agent('x2', 'Reviewer', 'p-oide', { reviewOf: 'a-guide' }),
  agent('a-planner', 'Plan: add SSO', 'p-oide', { boardPlan: true, artifactId: 'board-1', createdAt: 2 }),
  agent('x4', 'Triage', 'p-oide', { boardTriage: true }),
  agent('x5', 'Video export', 'p-oide', { purpose: 'video-export' }),
  agent('a-research', 'Research sync engines', 'p-oide', { purpose: 'research', artifactId: 'rec-1', createdAt: 3 }),
];
const today = (h: number, m: number) => new Date().setHours(h, m, 0, 0);
const project = (more: Partial<VaultAccessListed> = {}, unattended = true): VaultAccessListed => ({ id: 'g-oide', at: new Date(2025, 11, 12).getTime(), entry: 'e-key', how: 'always', holder: { kind: 'project', id: 'p-oide', name: 'oide', unattended }, ...more });
const guide = (more: Partial<VaultAccessListed> = {}): VaultAccessListed => ({ id: 'g-guide', at: today(0, 20), entry: 'e-key', how: 'session', holder: { kind: 'agent', id: 'a-guide', name: 'Rewrite the guide', projectId: 'p-docs' }, ...more });

let access: VaultAccessListed[];
let sent: Array<[string, unknown]>;
let fail: { command: string; code: string; message: string } | undefined;
let closed: number;
/** On a server, whether the passphrase was given in this tab. */
let tab: { confirmed: boolean } | undefined;
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown) => act(() => listeners.get(event)?.forEach((fn) => fn(payload)));

async function invoke(command: string, input: unknown): Promise<unknown> {
  if (!command.startsWith('vault.')) return {};
  if (command === 'vault.listEntries') return { entries: [DEPLOY, NPM], damaged: [] };
  if (command === 'vault.listAccess') return VaultAccessList.parse({ access, damaged: [] });
  if (command === 'vault.listUses') return [];
  if (command === 'vault.listSystem') return { entries: [], damaged: [], movable: [] };
  if (command === 'vault.listRequests') return [];
  sent.push([command, input]);
  Commands[command as 'vault.giveAccess'].input.parse(input);
  if (fail?.command === command) throw new Error(`[${fail.code}] ${fail.message}`);
  const { passphrase } = input as { passphrase?: string };
  if (passphrase !== undefined && passphrase !== PASS) throw new Error('[wrong_passphrase] That is not the passphrase.');
  if (command === 'vault.confirmTab') {
    tab!.confirmed = true;
    return { proof: 'x', validUntil: 1 };
  }
  if (command === 'vault.revokeAccess') {
    access = access.filter((a) => a.id !== (input as { id: string }).id);
    return { closed };
  }
  const i = input as VaultGiveAccessInput;
  if (i.how === 'session' && tab && !tab.confirmed) throw new Error("[needs_proof] Enter the Vault's passphrase in this tab first.");
  const to = i.how === 'session' ? { kind: 'agent' as const, id: i.agent } : i.to;
  const a = AGENTS.find((x) => x.id === to.id);
  const holder: VaultAccessInfo['holder'] = to.kind === 'project' ? { ...to, name: PROJECTS.find((p) => p.id === to.id)!.name } : { ...to, name: a!.title, projectId: a!.projectId };
  const given = { id: `g${sent.length}`, at: Date.now(), entry: i.entry, how: i.how, holder };
  access = [...access.filter((x) => x.holder.id !== to.id || x.how !== i.how), given];
  return given;
}

beforeEach(() => {
  [access, sent, fail, closed, tab] = [[], [], undefined, 0, undefined];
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
  useUi.setState({ toasts: [] });
  useProjects.setState({ list: PROJECTS, loaded: true });
  useAgents.setState({ byId: Object.fromEntries(AGENTS.map((a) => [a.id, a])) });
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 1 }, lockedByHand: false, dialog: null });
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
});

const panel = () => screen.getByTestId('vault-panel');
const button = (name: string | RegExp, scope = panel()) => within(scope).getByRole('button', { name });
const press = (name: string | RegExp, scope?: HTMLElement) => fireEvent.click(button(name, scope));
const pick = (name: RegExp | string) => fireEvent.click(within(panel()).getByRole('radio', { name }));
const field = (name: string) => within(panel()).getByLabelText(name) as HTMLInputElement;
const choose = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const options = (name: string) => [...field(name).querySelectorAll('option')].map((o) => o.textContent);
const tick = () => within(panel()).getByRole('checkbox', { name: /^Autopilot and scheduled agents too/ }) as HTMLInputElement;
const send = () => fireEvent.submit(panel().querySelector('form')!);
const toasts = () => useUi.getState().toasts.map((t) => [t.level, t.message]);
const rows = () => within(within(panel()).getByRole('list', { name: 'Who has access' })).getAllByRole('listitem');
const inList = (name: string) => within(screen.getByTestId('vault-screen')).getByRole('button', { name: new RegExp(`^${name}`) }).textContent;

async function open(name = 'GitHub deploy key') {
  render(<VaultScreen />);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
  fireEvent.click(within(panel()).getByRole('tab', { name: 'Access' }));
}
const openForm = async (name?: string) => {
  await open(name);
  press('Give access');
};

describe('who has access', () => {
  it('lists an agent and a project: since when, last used, connected now, and each mark', async () => {
    access = [project({ usedAt: today(0, 5) }), guide({ open: 1 })];
    await open();
    expect(rows().map((r) => r.textContent)).toEqual([
      `All agents in oideSince ${sinceDay(access[0]!.at)} · used today 00:05RevokeAlwaysAutopilot and scheduled agents too`,
      'Rewrite the guideAgent in docs-site · since 00:20 · connected nowRevokeThis session',
    ]);
    expect(within(panel()).getByText('Who has access · 2')).toBeTruthy();
    expect(within(panel()).getByText(/^Everyone here can use it only for/).textContent).toBe('Everyone here can use it only for github.com.');
    expect(within(panel()).getByText(/closes open SSH connections\. It cannot undo/)).toBeTruthy();
    // The actions of the tab Details are not here.
    expect(within(panel()).queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('a project without the mark has none; access for one use says what for; other kinds are in use, not connected', async () => {
    const npm = { entry: 'e-npm' };
    access = [project(npm, false), guide({ ...npm, how: 'once', use: { command: 'npm publish --tag next' } }), guide({ ...npm, id: 'g2', how: 'always', open: 2 })];
    await open('npm publish token');
    const [p, once, always] = rows().map((r) => r.textContent!);
    expect(p).toMatch(/not used yetRevokeAlways$/);
    expect(once).toMatch(/Only for npm publish --tag nextRevokeOnce$/);
    expect(always).toMatch(/in use nowRevokeAlways$/);
    expect(within(panel()).getByText(/^Everyone here/).textContent).toBe('Everyone here can use it only for registry.npmjs.org and npm publish.');
  });

  it('every Revoke button names whose access it ends, also when one agent has two', async () => {
    access = [project(), guide(), guide({ id: 'g2', how: 'always' })];
    await open();
    expect(within(panel()).getAllByRole('button', { name: /^Revoke/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Revoke access for All agents in oide',
      'Revoke access for Rewrite the guide, this session',
      'Revoke access for Rewrite the guide, always',
    ]);
  });

  it('nobody: says that agents can ask, with Give access', async () => {
    await open();
    expect(within(panel()).getByText('Nobody has access')).toBeTruthy();
    expect(within(panel()).getByText('Agents can ask for it, and you decide each time.')).toBeTruthy();
    press('Give access');
    press('Back to access');
    await waitFor(() => expect(document.activeElement).toBe(button('Give access')));
  });

  it('reads the list again while someone is connected, since nothing tells when that ends', async () => {
    access = [guide({ open: 1 })];
    await open();
    // The clock that counts is the one the tab started, so it starts again on this one.
    vi.useFakeTimers();
    fireEvent.click(within(panel()).getByRole('tab', { name: 'Details' }));
    fireEvent.click(within(panel()).getByRole('tab', { name: 'Access' }));
    access = [guide({ usedAt: today(0, 30) })];
    await act(() => vi.advanceTimersByTimeAsync(OPEN_POLL_MS));
    expect(rows()[0]!.textContent).toContain('used today 00:30');
  });
});

describe('Give access', () => {
  it('to a project: always, with the passphrase; the tick is off, and those that have access are marked', async () => {
    access = [project()];
    await openForm();
    expect(document.activeElement).toBe(within(panel()).getByRole('radio', { name: /^A project/ }));
    expect(options('Project')).toEqual(['oide (has access)', 'docs-site', 'billing-api']);
    // Not the one that has it.
    expect(field('Project').value).toBe('p-docs');
    expect(tick().checked).toBe(false);
    expect(within(panel()).queryByRole('radiogroup', { name: 'How long' })).toBeNull();
    choose('Project', 'p-bill');
    choose('Passphrase', PASS);
    send();
    await within(panel()).findByText('Who has access · 2');
    expect(sent).toEqual([['vault.giveAccess', { how: 'always', entry: 'e-key', to: { kind: 'project', id: 'p-bill', unattended: false }, passphrase: PASS }]]);
    expect(rows()[1]!.textContent).not.toContain('Autopilot');
    expect(toasts()).toEqual([['success', 'All agents in billing-api can now use GitHub deploy key.']]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Who has access · 2'));
    expect(inList('GitHub deploy key')).toContain('2 projects');
    expect(document.body.innerHTML).not.toContain(PASS);
    // The next message about this access takes the place of that one.
    press('Revoke access for All agents in billing-api');
    await waitFor(() => expect(toasts()).toEqual([['success', 'All agents in billing-api can no longer use GitHub deploy key.']]));
  });

  it('with the tick, also to Autopilot and scheduled agents; a project that has access starts with the mark it has', async () => {
    access = [project()];
    await openForm();
    choose('Project', 'p-oide');
    expect(tick().checked).toBe(true);
    expect(within(panel()).getByText(/^It has access already\./)).toBeTruthy();
    choose('Project', 'p-docs');
    expect(tick().checked).toBe(false);
    fireEvent.click(tick());
    choose('Passphrase', PASS);
    send();
    await within(panel()).findByText('Who has access · 2');
    expect(sent[0]![1]).toMatchObject({ to: { id: 'p-docs', unattended: true } });
    expect(rows()[1]!.textContent).toMatch(/AlwaysAutopilot and scheduled agents too$/);
  });

  it('to one agent for this session: no passphrase on the desktop, and only agents that can use the Vault', async () => {
    await openForm();
    pick(/^One agent/);
    expect(options('Agent')).toEqual(['Rewrite the guide (docs-site)', 'Retry webhooks (billing-api)', 'Research sync engines (oide)', 'Plan: add SSO (oide)']);
    expect(within(panel()).queryByLabelText('Passphrase')).toBeNull();
    expect(within(panel()).getByText('Ends when the agent is archived, when oIDE restarts or when you revoke it.')).toBeTruthy();
    send();
    await within(panel()).findByText('Who has access · 1');
    expect(sent).toEqual([['vault.giveAccess', { how: 'session', entry: 'e-key', agent: 'a-guide' }]]);
    expect(rows()[0]!.textContent).toMatch(/This session$/);
    expect(inList('GitHub deploy key')).toContain('1 agent');
  });

  it('to one agent always takes the passphrase; a wrong one is said at the field and gives nothing', async () => {
    await openForm();
    pick(/^One agent/);
    pick('Always');
    send();
    expect((await within(panel()).findByText('Enter the passphrase.')).getAttribute('role')).toBe('alert');
    expect(sent).toEqual([]);
    choose('Passphrase', 'wrong');
    send();
    const alert = await within(panel()).findByText('That is not the passphrase. Try again.');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(field('Passphrase').getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(field('Passphrase')));
    expect([access, toasts()]).toEqual([[], []]);
    choose('Passphrase', PASS);
    send();
    await within(panel()).findByText('Who has access · 1');
    expect(sent.at(-1)![1]).toEqual({ how: 'always', entry: 'e-key', to: { kind: 'agent', id: 'a-guide' }, passphrase: PASS });
  });

  it('on a server, This session takes the passphrase once in this tab', async () => {
    tab = { confirmed: false };
    await openForm();
    pick(/^One agent/);
    send();
    expect(await within(panel()).findByText(/^oIDE runs on a server, so this needs your passphrase\./)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field('Passphrase')));
    choose('Passphrase', 'wrong');
    send();
    await within(panel()).findByText('That is not the passphrase. Try again.');
    choose('Passphrase', PASS);
    send();
    await within(panel()).findByText('Who has access · 1');

    press('Give access');
    pick(/^One agent/);
    expect(field('Agent').value).toBe('a-stripe');
    send();
    await within(panel()).findByText('Who has access · 2');
    expect(sent.map(([c]) => c)).toEqual(['vault.giveAccess', 'vault.confirmTab', 'vault.confirmTab', 'vault.giveAccess', 'vault.giveAccess']);
  });

  it('an agent that goes away while the form is open is not replaced by another one', async () => {
    await openForm();
    pick(/^One agent/);
    act(() => useAgents.setState({ byId: { 'a-stripe': AGENTS[1]! } }));
    expect(options('Agent')).toEqual(['Choose an agent', 'Retry webhooks (billing-api)']);
    send();
    expect(await within(panel()).findByText('Choose an agent.')).toBeTruthy();
    expect(sent).toEqual([]);
  });
});

describe('Revoke', () => {
  it('works at once, says who lost access and what was closed, and the list of entries follows', async () => {
    access = [project(), guide({ open: 1 })];
    closed = 1;
    await open();
    expect(inList('GitHub deploy key')).toContain('oide and 1 agent');
    press('Revoke access for Rewrite the guide');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([['vault.revokeAccess', { id: 'g-guide' }]]);
    expect(toasts()).toEqual([['success', 'Rewrite the guide can no longer use GitHub deploy key. 1 SSH connection was closed.']]);
    expect(inList('GitHub deploy key')).toMatch(/github\.comoideNever used$/);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Who has access · 1'));
    press('Revoke access for All agents in oide');
    await within(panel()).findByText('Nobody has access');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Nobody has access'));
    expect(inList('GitHub deploy key')).toContain('No access given');
    // The name of an entry does not stay on the screen of a locked Vault.
    act(() => useUi.getState().pushToast({ level: 'info', message: 'Another' }));
    const { connectVault } = await import('../../stores/vault');
    const off = connectVault();
    emit('vault.changed', { state: 'locked', runningSince: 1 });
    off();
    expect(toasts()).toEqual([['info', 'Another']]);
  });

  it('when it fails the row stays, and the message says so', async () => {
    access = [project()];
    fail = { command: 'vault.revokeAccess', code: 'unavailable', message: 'The oIDE server cannot be reached' };
    await open();
    press('Revoke access for All agents in oide');
    await waitFor(() => expect(toasts()).toEqual([['error', 'All agents in oide can still use GitHub deploy key. Access could not be revoked: The oIDE server cannot be reached']]));
    expect(rows()).toHaveLength(1);
    expect(inList('GitHub deploy key')).toContain('oide');
    fail = undefined;
    press('Revoke access for All agents in oide');
    await within(panel()).findByText('Nobody has access');
  });

  it('access that ended meanwhile goes from the list', async () => {
    access = [guide()];
    await open();
    fail = { command: 'vault.revokeAccess', code: 'not_found', message: 'There is no such access any more.' };
    access = [];
    press('Revoke access for Rewrite the guide');
    await within(panel()).findByText('Nobody has access');
    expect(toasts()).toEqual([['info', 'This access of Rewrite the guide to GitHub deploy key had ended already.']]);
  });

  it('does not say that an agent lost access while other access lets it in', () => {
    const docs = project({ id: 'g-docs', holder: { kind: 'project', id: 'p-docs', name: 'docs-site', unattended: false } });
    const always = guide({ id: 'g2', how: 'always' });
    const text = (gone: VaultAccessInfo, all: VaultAccessInfo[], n = 0) => revokedText(DEPLOY, gone, all, n);
    expect(text(guide(), [guide(), always], 2)).toBe('This access of Rewrite the guide to GitHub deploy key is revoked. It still has access: always. 2 SSH connections were closed.');
    expect(text(guide(), [guide(), docs])).toBe('This access of Rewrite the guide to GitHub deploy key is revoked. All agents in docs-site still have access.');
    expect(text(docs, [guide(), docs])).toBe('All agents in docs-site can no longer use GitHub deploy key. Agents with access of their own keep it.');
    expect(text(guide(), [guide(), project()])).toBe('Rewrite the guide can no longer use GitHub deploy key.');
    expect(revokedText(NPM, project(), [], 1)).toBe('All agents in oide can no longer use npm publish token. 1 use under way was stopped.');
    expect(revokedText(NPM, project(), [], 3)).toMatch(/3 uses under way were stopped\.$/);
  });
});

it('since when and when it was used, in a sentence', () => {
  const now = new Date(2026, 11, 28, 9, 0).getTime();
  const at = (d: number) => new Date(2026, 11, d, 8, 20).getTime();
  expect([at(28), at(27)].map((t) => sinceDay(t, now))).toEqual(['08:20', 'yesterday']);
  expect(sinceDay(at(12), now)).toMatch(/^\D*12\D*$/);
  expect([at(28), at(27)].map((t) => usedWhen(t, now))).toEqual(['today 08:20', 'yesterday 08:20']);
});
