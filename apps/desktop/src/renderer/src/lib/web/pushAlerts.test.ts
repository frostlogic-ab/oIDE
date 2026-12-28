// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, OideBridge, VaultStatus } from '@oide/protocol';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useVault } from '../../stores/vault';
import { installFallbackBridge } from '../bridge';
import { connectPushAlerts, connectPushOpens } from './push';

const resumed = vi.hoisted(() => new Set<() => void>());
vi.mock('./bridge', async (original) => ({ ...(await original<typeof import('./bridge')>()), onWebResumed: (fn: () => void) => (resumed.add(fn), () => resumed.delete(fn)) }));

const LOCKED: VaultStatus = { state: 'locked', runningSince: 1 };
const OPEN: VaultStatus = { state: 'unlocked', runningSince: 1, unlockedSince: 2 };
const asks = (id: string, since: number, patch: Partial<AgentSummary> = {}) => ({ id, status: 'needs-permission', updatedAt: since, vaultWait: { since, locked: false, requestId: `r-${id}` }, ...patch }) as AgentSummary;

/** What main says. */
let status: VaultStatus;
let agents: AgentSummary[];
let off: () => void;
let shown: Array<{ tag: string; close(): void }>;
const tags = () => shown.map((n) => n.tag);
const notify = (...names: string[]) => {
  shown = names.map((tag) => ({ tag, close: () => void (shown = shown.filter((n) => n.tag !== tag)) }));
};
const list = (all: AgentSummary[]) => useAgents.setState({ loaded: true, byId: Object.fromEntries(all.map((a) => [a.id, a])) });
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  [status, agents, off] = [LOCKED, [], () => undefined];
  notify();
  installFallbackBridge({
    invoke: (async (command: string) => (command === 'vault.status' ? status : command === 'agents.list' ? agents : undefined)) as unknown as OideBridge['invoke'],
    on: () => () => {},
    platform: 'linux',
  });
  const worker = Object.assign(new EventTarget(), { getRegistration: async () => ({ getNotifications: async () => shown }), startMessages: () => undefined });
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  useVault.setState({ status: null, dialog: null });
  useAgents.setState({ loaded: false, byId: {} });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  off();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('a tap on an alert', () => {
  const tap = async (open: string) => {
    off = connectPushOpens();
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'oide-open', open } }));
    await settle();
  };
  const route = () => useRouter.getState().route;

  it('waits for what a new page does not know yet, then opens the unlock dialog', async () => {
    await tap('vault-unlock');
    expect(useVault.getState().dialog).toBeNull();
    useVault.setState({ status: LOCKED });
    await settle();
    expect(useVault.getState().dialog).toBe('unlock');
  });

  it('asks main first when the page slept: unlocked elsewhere opens the Vault', async () => {
    useVault.setState({ status: LOCKED });
    status = OPEN;
    await tap('vault-unlock');
    expect([useVault.getState().dialog, route().screen]).toEqual([null, 'vault']);
  });

  it('opens the agent that asked last in Focus, also one this page has not heard of', async () => {
    list([]);
    agents = [asks('new', 9), asks('old', 1)];
    await tap('vault-request');
    expect(route()).toMatchObject({ screen: 'focus', params: { agentId: 'new' } });
  });

  it('opens the Vault when the request was answered meanwhile', async () => {
    list([]);
    await tap('vault-request');
    expect(route().screen).toBe('vault');
  });
});

describe('alerts on this device', () => {
  beforeEach(() => {
    notify('vault-locked', 'vault-request', 'test');
    off = connectPushAlerts();
  });

  it('stay while they are true, and before this page knows', async () => {
    useVault.setState({ status: LOCKED });
    list([asks('a', 1)]);
    await settle();
    expect(tags()).toEqual(['vault-locked', 'vault-request', 'test']);
  });

  it('go once the Vault is unlocked, and once nothing is asked', async () => {
    useVault.setState({ status: OPEN });
    await settle();
    expect(tags()).toEqual(['vault-request', 'test']);
    list([asks('a', 1)]);
    await settle();
    expect(tags()).toEqual(['vault-request', 'test']);
    list([]);
    await settle();
    expect(tags()).toEqual(['test']);
  });

  it('that came while the page slept go when it is back and they are over, and only then', async () => {
    useVault.setState({ status: OPEN });
    list([]);
    await settle();
    notify('vault-locked', 'vault-request');
    [status, agents] = [OPEN, [asks('b', 5)]];
    for (const fn of resumed) fn();
    await settle();
    expect(tags()).toEqual(['vault-request']);
  });
});
