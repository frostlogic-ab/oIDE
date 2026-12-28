import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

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
