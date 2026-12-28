import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, type Page } from '@playwright/test';

/** A project and an agent for the Vault specs, so that an entry has someone with access to it. */

/** `window.oide.invoke`, used only for this setup. */
export const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: (command: string, input: unknown) => Promise<unknown> } }).oide.invoke(c as string, i), [command, input] as const);

/** A repo called "oide" in a folder of its own, which the caller removes: `{ dir, repo }`. */
export function makeRepo(): { dir: string; repo: string } {
  const dir = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-repo-'));
  const repo = join(dir, 'oide');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return { dir, repo };
}

/** Gives the project, and one agent of it, access to the entry with this name for good. */
export async function giveAccess(page: Page, { entry, projectId, passphrase }: { entry: string; projectId: string; passphrase: string }): Promise<void> {
  const invoke = invoker(page);
  const [agent] = (await invoke('agents.spawn', { projectId, title: 'Publish version 1.14.1', goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  const { entries } = (await invoke('vault.listEntries', undefined)) as { entries: Array<{ id: string; name: string }> };
  const { id } = entries.find((e) => e.name === entry)!;
  await invoke('vault.giveAccess', { how: 'always', entry: id, to: { kind: 'project', id: projectId }, passphrase });
  await invoke('vault.giveAccess', { how: 'always', entry: id, to: { kind: 'agent', id: agent!.id }, passphrase });
}

export const RELEASE = 'Release token';
const PUBLISH = 'publish-release';
const WATCH = 'watch-release';

/** Two programs beside the repo, one that ends at once and one that runs until it is stopped. Resolves to a PATH with them. */
export function makePrograms(dir: string): string {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, PUBLISH), '#!/bin/sh\ntest -n "$NODE_AUTH_TOKEN" && echo published\n');
  writeFileSync(join(bin, WATCH), '#!/bin/sh\nexec sleep 300\n');
  for (const program of [PUBLISH, WATCH]) chmodSync(join(bin, program), 0o755);
  return `${bin}${delimiter}${process.env.PATH}`;
}

/** Adds a token for those two programs. */
export const addCommandToken = (page: Page) =>
  invoker(page)('vault.addEntry', { name: RELEASE, note: 'For releases.', hosts: [], commands: [PUBLISH, WATCH], value: { kind: 'token', token: 'MARKER-npm' } });

/** Starts an agent of the project whose one step is to run a command with that token. Resolves to its id. */
export async function runWithToken(page: Page, projectId: string, title: string, does: 'publish' | 'watch'): Promise<string> {
  const args = { entry: RELEASE, program: does === 'publish' ? PUBLISH : WATCH, secretIn: { way: 'env', variable: 'NODE_AUTH_TOKEN' }, reason: 'Publishing is the last step.' };
  const goal = `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__vault_run] [fake-args:${JSON.stringify(args)}]`;
  const [agent] = (await invoker(page)('agents.spawn', { projectId, title, goal, mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  return agent!.id;
}

/** What the agent said last holds this: what the tool answered it. */
export const expectSaid = (page: Page, id: string, text: string) =>
  expect
    .poll(async () => ((await invoker(page)('agents.list', undefined)) as Array<{ id: string; lastMessage?: string }>).find((a) => a.id === id)?.lastMessage ?? '', { timeout: 30_000 })
    .toContain(text);

type Request = { id: string; agent: { id: string } };
const requests = async (page: Page) => (await invoker(page)('vault.listRequests', undefined)) as Request[];

/** The agents that wait for the person's answer about an entry. */
export const asking = async (page: Page): Promise<string[]> => (await requests(page)).map((r) => r.agent.id);

/** This agent, and no other, asks the person; the answer is no. */
export async function expectAsksAndDeny(page: Page, agentId: string): Promise<void> {
  await expect.poll(() => asking(page), { timeout: 30_000 }).toEqual([agentId]);
  const [request] = await requests(page);
  await invoker(page)('vault.answerRequest', { id: request!.id, decision: 'denied' });
  await expect.poll(() => asking(page)).toEqual([]);
}

/** For a picture: closes the messages, or with `clear` false waits only until those there have come in. */
export async function settleToasts(page: Page, clear = true): Promise<void> {
  const all = page.getByRole('button', { name: /^Dismiss: / });
  // Another can still come in, such as that an agent's turn ended.
  if (clear) {
    await expect(async () => {
      if (await all.count()) await all.first().click({ timeout: 1000 });
      await expect(all).toHaveCount(0, { timeout: 500 });
    }).toPass({ timeout: 15_000 });
  }
  await page.getByTestId('toasts').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
}

/** A service on this computer that answers every request with 200. An entry that names `host` can be used at it over plain HTTP. */
export async function startService(): Promise<{ host: string; close(): void }> {
  const server = createServer((_req, res) => res.end('published'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { host: `127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => void server.close() };
}

export interface Use {
  projectId: string;
  /** Of the agent. */
  title: string;
  entry: string;
  host: string;
  reason: string;
  decision: 'once' | 'session' | 'denied';
}

/** An agent asks to send one web request with the entry, the person answers, and the agent's turn ends. Resolves to the agent's id. */
export async function useEntry(page: Page, { projectId, title, entry, host, reason, decision }: Use): Promise<string> {
  const invoke = invoker(page);
  const args = JSON.stringify({ entry, method: 'PUT', url: `http://${host}/packages/oide`, reason });
  const goal = `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__vault_fetch] [fake-args:${args}]`;
  const [agent] = (await invoke('agents.spawn', { projectId, title, goal, mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  const { id } = agent!;
  const request = async () => ((await invoke('vault.listRequests', undefined)) as Array<{ id: string; agent: { id: string } }>).find((r) => r.agent.id === id);
  await expect.poll(async () => Boolean(await request()), { timeout: 30_000 }).toBe(true);
  await invoke('vault.answerRequest', { id: (await request())!.id, decision });
  const status = async () => ((await invoke('agents.list', undefined)) as Array<{ id: string; status: string }>).find((a) => a.id === id)?.status;
  await expect.poll(status, { timeout: 30_000 }).toMatch(/turn-ended|has-question|ready-for-review/);
  return id;
}

/** Changes the newest but one row of the Vault's log in the database, as another program could. */
export function damageLog(userData: string): void {
  const db = new DatabaseSync(join(userData, 'oide.db'));
  try {
    const rows = db.prepare('SELECT seq, data FROM vault_log WHERE seq > 0 ORDER BY seq DESC LIMIT 2').all() as Array<{ seq: number; data: Uint8Array }>;
    const { seq, data } = rows[1]!;
    data[data.length - 1]! ^= 1;
    db.prepare('UPDATE vault_log SET data = ? WHERE seq = ?').run(data, seq);
  } finally {
    db.close();
  }
}
