import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator } from '@playwright/test';
import type { Invoke } from './autopilot-setup';

/** What the tests of a Vault request share: a Vault with entries, and agents of the fake CLI that ask for one. */

export const PASSPHRASE = 'four quiet random words';
export const TOKEN = 'npm publish token';
export const KEY = 'staging deploy key';

/** The environment for a home folder in `dir` whose `known_hosts` has the server of `KEY`, so that oIDE asks no server for it. */
export function knownServer(dir: string): Record<string, string> {
  const home = join(dir, 'home');
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'known_hosts'), 'staging.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA5y3sLMXcTKAgZV9niTj/tzLC8F+t/hDz23opAGrlIx\n');
  return { [process.platform === 'win32' ? 'USERPROFILE' : 'HOME']: home };
}

/** `server`: only a tab that gave the passphrase may add entries there. It keeps that until it is loaded again. */
export async function makeEntries(invoke: Invoke, { server = false } = {}): Promise<void> {
  await invoke('vault.create', { passphrase: PASSPHRASE });
  if (server) await invoke('vault.confirmTab', { passphrase: PASSPHRASE });
  await invoke('vault.addEntry', { name: TOKEN, note: 'For releases', hosts: ['registry.npmjs.org'], commands: ['npm publish'], value: { kind: 'token', token: 'MARKER-value' } });
  await invoke('vault.makeSshKey', { name: KEY, hosts: ['staging.example.com'] });
}

export interface Asked {
  entry?: string;
  host?: string;
  method?: string;
  url?: string;
  command?: string;
  reason?: string;
  program?: string;
  secretIn?: { way: string; variable?: string };
}

/** For a goal or a question typed in a dialog: the fake CLI then makes this one call and says what it answered. */
export const toolCall = (tool: string, args: Record<string, unknown>): string => `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__${tool}] [fake-args:${JSON.stringify(args)}]`;

/** The id of the live agent of a research record or a board, once it is there: the one whose title begins with this. */
export async function artifactAgent(invoke: Invoke, title: string): Promise<string> {
  const find = async () => ((await invoke('agents.list', undefined)) as Array<{ id: string; title: string; artifactId?: string }>).find((a) => a.artifactId && a.title.startsWith(title))?.id;
  await expect.poll(find, { timeout: 30_000 }).toBeTruthy();
  return (await find())!;
}

/** Starts an agent whose only step is this call: `vault_run` with a program, `vault_fetch` with a url, else `vault_ask`. Resolves to its id. */
export async function askAs(invoke: Invoke, projectId: string, title: string, asked: Asked, more: Record<string, unknown> = {}): Promise<string> {
  const args = { entry: TOKEN, reason: 'Version 1.14.1 is tagged and all checks passed. Publishing it is the last step.', ...asked };
  const tool = `vault_${asked.program ? 'run' : asked.url ? 'fetch' : 'ask'}`;
  const [agent] = (await invoke('agents.spawn', {
    projectId,
    title,
    goal: toolCall(tool, args),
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

/** The same for the web server, once the file `short-wait` is in its user data. */
const LATER = SHORT_WAIT.replace('ms === 600000', "ms === 600000 && existsSync(process.env.OIDE_USER_DATA + '/short-wait')");
export const SHORT_WAIT_ENV = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(`import { existsSync } from 'node:fs'; ${LATER}`)}` };

/** Playwright waits for a button that is `aria-disabled`, which it is until the card has settled. */
export const press = async (card: Locator, name: string | RegExp, tap = false): Promise<void> => {
  const button = card.getByRole('button', { name });
  await (tap ? button.tap() : button.click());
};
