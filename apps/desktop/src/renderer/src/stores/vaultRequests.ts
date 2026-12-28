import { useEffect } from 'react';
import { create } from 'zustand';
import { startsAfterUnlock, waitsOnVault, type AgentSummary, type VaultAccessInfo, type VaultEntrySummary, type VaultRequest } from '@oide/protocol';
import { ipcErrorCode, ipcErrorMessage, oide } from '../lib/bridge';
import { onWebResumed } from '../lib/web/bridge';
import { useVault } from './vault';

/**
 * What agents ask of the Vault, for the screens that show an agent (wiki screen-focus.md › The Vault request). Read only
 * while such a screen is open and the Vault is unlocked, and forgotten after: the names are secret while it is locked.
 */
export interface VaultRequests {
  /** Open ones, oldest first. */
  requests: VaultRequest[];
  entries: VaultEntrySummary[];
  access: VaultAccessInfo[];
}

interface State {
  /** Null until main has answered, and while the Vault is locked. */
  data: VaultRequests | null;
  error?: string | undefined;
}

export const useVaultRequestsStore = create<State>()(() => ({ data: null }));

let users = 0;
/** Only the newest answer counts. */
let asked = 0;
let stop: (() => void) | undefined;

const isOpen = (): boolean => {
  const { status } = useVault.getState();
  return status?.state === 'unlocked' && !status.refused;
};

function forget(): void {
  asked++;
  useVaultRequestsStore.setState({ data: null, error: undefined });
}

export async function reloadVaultRequests(): Promise<void> {
  if (!users || !isOpen()) return;
  const mine = ++asked;
  try {
    const [requests, { entries }, { access }] = await Promise.all([oide.invoke('vault.listRequests', undefined), oide.invoke('vault.listEntries', undefined), oide.invoke('vault.listAccess', undefined)]);
    // Answered ones wait only for oIDE to tell the agent.
    if (mine === asked) useVaultRequestsStore.setState({ data: { requests: requests.filter((r) => !r.untold), entries, access }, error: undefined });
  } catch (err) {
    // Locked meanwhile: `vault.changed` says so.
    if (mine === asked && ipcErrorCode(err) !== 'locked') useVaultRequestsStore.setState({ error: ipcErrorMessage(err) });
  }
}

/** Takes an answered request away at once: the list from main comes later. */
export function dropVaultRequest(id: string): void {
  useVaultRequestsStore.setState((s) => (s.data ? { data: { ...s.data, requests: s.data.requests.filter((r) => r.id !== id) } } : s));
  void reloadVaultRequests();
}

function start(): () => void {
  const reload = () => void reloadVaultRequests();
  let open = isOpen();
  reload();
  const offs = [
    oide.on('vault.accessChanged', reload),
    oide.on('vault.entryChanged', reload),
    onWebResumed(reload),
    useVault.subscribe(() => {
      if (open === isOpen()) return;
      open = !open;
      if (open) reload();
      else forget();
    }),
  ];
  return () => {
    offs.forEach((off) => off());
    forget();
  };
}

/** The requests, entries and access, kept up to date while the component is there. `enabled: false` asks for nothing. */
export function useVaultRequests(enabled = true): State {
  useEffect(() => {
    if (!enabled) return;
    if (users++ === 0) stop = start();
    return () => {
      if (--users === 0) stop?.();
    };
  }, [enabled]);
  return useVaultRequestsStore();
}

/** The agent waits for the person's answer, or for the Vault to be unlocked; not while only its answer waits. */
export const waitsForVault = (agent: Pick<AgentSummary, 'vaultWait'>): boolean => !!agent.vaultWait && !agent.vaultWait.notWoken;

/** Its call of a Vault tool has no answer yet. After ten minutes it has one, and the request alone stays open. */
export const vaultCallWaits = (agent: Pick<AgentSummary, 'vaultWait'>): boolean => !!agent.vaultWait && !agent.vaultWait.noAnswer && !startsAfterUnlock(agent.vaultWait);

/** Statuses of a turn that is over, with nothing submitted. */
const TURN_OVER: ReadonlySet<AgentSummary['status']> = new Set(['has-question', 'turn-ended']);

/** It is queued and cannot start before the unlock: something it starts with is in the Vault (`startNeeds`). */
export const waitsToStart = (agent: Pick<AgentSummary, 'status' | 'vaultWait'>): boolean => agent.status === 'queued' && startsAfterUnlock(agent.vaultWait);

/** What in the vault an agent cannot start without. `whose`: the agent as the text around it calls it. */
export function startNeeds({ vaultWait }: Pick<AgentSummary, 'vaultWait'>, whose: 'its' | "this agent's" = 'its'): string {
  const token = `the token of an MCP server ${whose === 'its' ? 'it' : 'this agent'} uses`;
  if (!vaultWait?.modelKey) return `T${token.slice(1)} is`;
  return vaultWait.mcpTokens ? `The key of ${whose} model and ${token} are` : `The key of ${whose} model is`;
}

/** The Vault is what the agent stands still for: its call waits, its turn ended without the answer, or it cannot start. */
export const heldByVault = (agent: Pick<AgentSummary, 'status' | 'vaultWait' | 'pendingPermission'>): boolean =>
  waitsToStart(agent) ||
  (waitsForVault(agent) && ((agent.status === 'needs-permission' && !agent.pendingPermission) || (!!agent.vaultWait?.noAnswer && TURN_OVER.has(agent.status))));

/** Every agent an unlock or an answer moves on, whatever project or screen it is on, the longest wait first. */
export const vaultWaiters = (byId: Record<string, AgentSummary>): AgentSummary[] =>
  Object.values(byId)
    .filter(waitsOnVault)
    .sort((x, y) => x.vaultWait!.since - y.vaultWait!.since || (x.id < y.id ? -1 : 1));

/** The request the agent waits with, else its oldest open one, and how many more it has. */
export function requestOf(data: VaultRequests | null, agent: Pick<AgentSummary, 'id' | 'vaultWait'>): { request: VaultRequest; more: number } | undefined {
  const own = data?.requests.filter((r) => r.agent.id === agent.id) ?? [];
  const request = own.find((r) => r.id === agent.vaultWait?.requestId) ?? own[0];
  return request && { request, more: own.length - 1 };
}

/** The agent's request, kept up to date while the component is there. */
export function useVaultRequest(agent: Pick<AgentSummary, 'id' | 'vaultWait'>): ReturnType<typeof requestOf> {
  const { data } = useVaultRequests(waitsForVault(agent));
  return requestOf(data, agent);
}
