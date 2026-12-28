import { expect, type Locator } from '@playwright/test';
import type { Invoke } from './autopilot-setup';

/** What the tests of a Vault request share: a Vault with entries, and agents of the fake CLI that ask for one. */

export const PASSPHRASE = 'four quiet random words';
export const TOKEN = 'npm publish token';
export const KEY = 'staging deploy key';

export async function makeEntries(invoke: Invoke): Promise<void> {
  await invoke('vault.create', { passphrase: PASSPHRASE });
  await invoke('vault.addEntry', { name: TOKEN, note: 'For releases', hosts: ['registry.npmjs.org'], commands: ['npm publish'], value: { kind: 'token', token: 'MARKER-value' } });
  await invoke('vault.makeSshKey', { name: KEY, hosts: ['staging.example.com'] });
}

export interface Asked {
  entry?: string;
  host?: string;
  command?: string;
  reason?: string;
  program?: string;
  secretIn?: { way: string; variable?: string };
}

/** Starts an agent whose only step is this call: `vault_run` with a program, else `vault_ask`. Resolves to its id. */
export async function askAs(invoke: Invoke, projectId: string, title: string, asked: Asked, more: Record<string, unknown> = {}): Promise<string> {
  const args = { entry: TOKEN, reason: 'Version 1.14.1 is tagged and all checks passed. Publishing it is the last step.', ...asked };
  const tool = asked.program ? 'mcp__oide__vault_run' : 'mcp__oide__vault_ask';
  const [agent] = (await invoke('agents.spawn', {
    projectId,
    title,
    goal: `[fake-scenario:mcp-tool] [fake-tool:${tool}] [fake-args:${JSON.stringify(args)}]`,
    mode: 'default',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
    ...more,
  })) as Array<{ id: string }>;
  return agent!.id;
}

/** The last thing the agent said, once its turn is over: what the tool answered. */
export async function saidBy(invoke: Invoke, id: string): Promise<string> {
  const agent = async () => ((await invoke('agents.list', undefined)) as Array<{ id: string; status: string; lastMessage?: string }>).find((a) => a.id === id);
  await expect.poll(async () => (await agent())?.status, { timeout: 30_000 }).toMatch(/turn-ended|has-question|ready-for-review/);
  return (await agent())!.lastMessage ?? '';
}

/** Runs in main: the ten minutes an agent waits for an answer are two seconds. Every other timer stays as it is. */
export const SHORT_WAIT = 'const t = globalThis.setTimeout; globalThis.setTimeout = Object.assign((fn, ms, ...a) => t(fn, ms === 600000 ? 2000 : ms, ...a), t);';

/** Playwright waits for a button that is `aria-disabled`, which it is until the card has settled. */
export const press = async (card: Locator, name: string | RegExp, tap = false): Promise<void> => {
  const button = card.getByRole('button', { name });
  await (tap ? button.tap() : button.click());
};
