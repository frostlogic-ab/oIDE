import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OideMcpServer } from '@oide/mcp-server';
import { CliInfo, type AgentEvent, type AgentSpecInput } from '@oide/protocol';
import { REPO, fakeCli, tempDir, testSettings, waitFor } from '../test/helpers.js';
import type { EventSink, SettingsProvider, WorktreeProvider } from './ports.js';
import { Supervisor } from './supervisor.js';

/**
 * Stopping one background command of a Codex agent (ADR 0054) through the supervisor: the Codex driver against the
 * replayer of the real codex 0.172.0 recording real-background-terminate.jsonl. Claude Code's stop is covered in
 * supervisor.test.ts (fake-claude replaying real-background-stop-task.jsonl).
 */

const REPLAY = join(REPO, 'tools', 'codex-fixtures', 'bin', 'codex-replay.mjs');
const codexCli = CliInfo.parse({ provider: 'codex', found: true, path: REPLAY, version: '0.172.0', inTestedRange: true, signedIn: 'yes' });

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function harness(fixture: string) {
  const log = join(tempDir('codex-sup-log-'), 'replay.log');
  const settings = testSettings();
  settings.codex.allowBypass = true;
  settings.codex.extraFlags = `--enable=replay-fixture:${fixture} --enable=replay-log:${JSON.stringify(log)}`;
  const mcp = new OideMcpServer({ appDataDir: tempDir('oide-app-') });
  await mcp.start();
  const events: AgentEvent[] = [];
  const worktrees: WorktreeProvider = {
    create: async ({ slug }) => {
      const path = tempDir(`oide-wt-${slug}-`);
      writeFileSync(join(path, 'README.md'), '# fixture\n');
      return { path, branch: `oide/${slug}`, baseRef: 'main' };
    },
  };
  const sink: EventSink = { append: (e) => void events.push(e) };
  const provider: SettingsProvider = {
    get: () => settings,
    cli: () => fakeCli,
    providerCli: () => codexCli,
    project: () => ({ path: '/repo', trusted: true, rules: { allow: [], deny: [] } }),
  };
  const sup = new Supervisor({ worktrees, sink, settings: provider, broker: mcp });
  cleanups.push(async () => {
    await sup.shutdown();
    await mcp.close();
  });
  const sent = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { in?: string })
      .filter((x) => x.in)
      .map((x) => JSON.parse(x.in!) as { method?: string; params?: Record<string, unknown> });
  return { sup, events, sent };
}

const spec = (patch: Partial<AgentSpecInput> = {}): AgentSpecInput => ({
  provider: 'codex',
  projectId: 'p1',
  title: 'Codex',
  goal: 'Start the watcher.',
  mode: 'bypassPermissions',
  strategy: { kind: 'single', lead: { model: 'default' } },
  ...patch,
});

describe('Supervisor: stopping a Codex background command (real recording)', () => {
  it('terminates it, the entry becomes stopped, and oIDE tells the agent in its next message (Codex does not)', async () => {
    const h = await harness('background-terminate');
    const [a] = await h.sup.spawn(spec());
    const running = () => h.sup.get(a!.id)!.backgroundCommands.find((c) => c.status === 'running');
    await waitFor(() => running(), 15_000, 'the watcher runs in the background');
    const cmd = running()!;
    expect(cmd).toMatchObject({ id: '29384', command: 'node tick.js' });
    expect(await h.sup.stopBackgroundCommand(a!.id, 'no-such-command')).toBeUndefined();
    const r = await h.sup.stopBackgroundCommand(a!.id, cmd.id);
    expect(r).toMatchObject({ outcome: 'stopped', provider: 'codex' });
    expect(h.sup.get(a!.id)!.backgroundCommands.find((c) => c.id === cmd.id)).toMatchObject({ status: 'stopped', exitCode: -1, stopRequested: true });
    expect(await h.sup.stopBackgroundCommand(a!.id, cmd.id)).toBeUndefined();
    // The agent's process lives on and takes the next message, with oIDE's line about the stop.
    const results = () => h.events.filter((e) => e.agentId === a!.id && e.type === 'result').length;
    await waitFor(() => results() >= 1, 15_000, 'first turn done');
    const before = results();
    h.sup.send(a!.id, { kind: 'text', text: 'In one line: what happened to the watcher you started, and how do you know? Do not start it again.' });
    await waitFor(() => results() > before, 15_000, 'the agent answered after the stop');
    expect(h.events.some((e) => e.agentId === a!.id && e.type === 'exit')).toBe(false);
    const turns = h.sent().filter((m) => m.method === 'turn/start');
    const last = (turns.at(-1)!.params!.input as Array<{ text: string }>)[0]!.text;
    expect(last).toContain('[Sent by oIDE] The user stopped the background command node tick.js. Do not start it again unless asked.');
    // Only once.
    expect(turns.filter((t) => JSON.stringify(t).includes('[Sent by oIDE] The user stopped')).length).toBe(1);
  });
});

describe('Supervisor.renewSession on Codex (replayed real recording)', () => {
  it('opens a new thread without the old goal; the next message is its first turn', async () => {
    const h = await harness('basic');
    const [a] = await h.sup.spawn(spec({ kind: 'orchestrator', title: 'Orchestrator', workIn: 'artifact-folder', mode: 'default', goal: 'The first request.' }));
    const id = a!.id;
    const results = () => h.events.filter((e) => e.type === 'result').length;
    await waitFor(() => results() === 1, 15_000, 'first turn done');
    expect(await h.sup.renewSession(id)).toMatchObject({ renewed: true });
    expect(h.sup.get(id)).toMatchObject({ status: 'turn-ended', contextUsed: 0 });
    expect(h.events.filter((e) => e.type === 'session-renewed')).toHaveLength(1);
    // The replayer starts its log anew with each process: only the new one's messages.
    expect(h.sent().map((m) => m.method)).toEqual(['initialize', 'initialized', 'thread/start']);
    h.sup.send(id, { kind: 'text', text: 'Go on.' });
    await waitFor(() => results() === 2, 15_000, 'the reply');
    expect(h.sent().filter((m) => m.method === 'turn/start').map((m) => (m.params!.input as Array<{ text: string }>)[0]!.text)).toEqual(['Go on.']);
  });
});
