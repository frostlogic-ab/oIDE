import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OideMcpServer } from '@oide/mcp-server';
import { CliInfo, type AgentEvent, type AgentSpecInput, type AgentSummary } from '@oide/protocol';
import { REPO, fakeCli, tempDir, testSettings, waitFor } from '../test/helpers.js';
import type { EventSink, SettingsProvider, WorktreeProvider } from './ports.js';
import { Supervisor } from './supervisor.js';
import type { AgentDriver, AgentHandle } from './driver.js';

/**
 * The supervisor with Antigravity agents (ADR 0030): the ACP driver against the replayer of real agy
 * 1.5.20 recordings, with oIDE's real MCP server as the permission broker.
 */

const REPLAY = join(REPO, 'tools', 'agy-fixtures', 'bin', 'agy-replay.mjs');
const agyCli = CliInfo.parse({ provider: 'antigravity', found: true, path: REPLAY, version: '1.5.20', inTestedRange: true });

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function harness(opts: { fixture: string; rules?: { allow: string[]; deny: string[] }; trusted?: boolean; agy?: CliInfo }) {
  const log = join(tempDir('agy-sup-log-'), 'replay.log');
  const settings = testSettings();
  settings.antigravity.extraFlags = `--replay-fixture=${opts.fixture} --replay-log=${JSON.stringify(log)}`;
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
    providerCli: () => opts.agy ?? agyCli,
    project: () => ({ path: '/repo', trusted: opts.trusted ?? true, rules: opts.rules ?? { allow: [], deny: [] } }),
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
      .map((x) => JSON.parse(x.in!) as { method?: string; params?: Record<string, unknown>; result?: unknown });
  return { sup, mcp, events, settings, sent, get: (id: string) => sup.get(id)! as AgentSummary };
}

const spec = (patch: Partial<AgentSpecInput> = {}): AgentSpecInput => ({
  provider: 'antigravity',
  projectId: 'p1',
  title: 'Antigravity',
  goal: 'Do the steps.',
  mode: 'default',
  strategy: { kind: 'single', lead: { model: 'default' } },
  ...patch,
});

const settled = (h: { get: (id: string) => AgentSummary }, id: string) =>
  waitFor(() => ['has-question', 'ready-for-review', 'error'].includes(h.get(id).status) && h.get(id), 15_000, `${id} settled (now ${h.get(id).status})`);

describe('Supervisor with Antigravity agents (replayed real agy)', () => {
  it('prompts through oIDE, and a trusted project’s allow rule answers the matching request', async () => {
    const h = await harness({ fixture: 'tools', rules: { allow: ['run_command(git status)'], deny: [] } });
    const [a] = await h.sup.spawn(spec());
    const asked = await waitFor(() => h.sup.pendingPermissions(a!.id)[0], 10_000, 'a prompt');
    expect(asked).toMatchObject({ toolName: 'run_command', summary: 'Run Get-ChildItem -Force' });
    await h.sup.answerPermission(a!.id, { requestId: asked.requestId, behavior: 'allow', always: false });
    await settled(h, a!.id);
    // `git status` was allowed by the rule: only the first command was shown.
    expect(h.events.filter((e) => e.type === 'permission-request')).toHaveLength(1);
    expect(h.sent().filter((m) => m.result !== undefined).map((m) => m.result)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'allow' } },
      { outcome: { outcome: 'selected', optionId: 'allow' } },
    ]);
    expect(h.get(a!.id)).toMatchObject({ provider: 'antigravity', todos: expect.arrayContaining([expect.objectContaining({ status: 'completed' })]) });
  });

  it('ignores an untrusted project’s allow rules, and a deny rule answers without a prompt', async () => {
    const h = await harness({ fixture: 'deny', trusted: false, rules: { allow: ['run_command(git log --oneline -1)'], deny: ['run_command'] } });
    const [a] = await h.sup.spawn(spec());
    await settled(h, a!.id);
    expect(h.events.some((e) => e.type === 'permission-request')).toBe(false);
    expect(h.sent().find((m) => m.result !== undefined)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  it('switches the model of the live session without a restart', async () => {
    const h = await harness({ fixture: 'modes' });
    const [a] = await h.sup.spawn(spec());
    await settled(h, a!.id);
    await h.sup.setModel(a!.id, 'gemini-3.8-flash-medium');
    expect(h.sent().filter((m) => m.method === 'session/set_model').at(-1)?.params).toMatchObject({ modelId: 'gemini-3.8-flash-medium' });
    expect(h.events.some((e) => e.type === 'exit')).toBe(false);
    expect(h.get(a!.id).model).toBe('gemini-3.8-flash-medium');
    // A started session cannot go back to "Antigravity's default": refused, and the agent keeps showing its real model.
    await expect(h.sup.setModel(a!.id, 'default')).rejects.toThrow(/cannot go back to agy’s default/);
    expect(h.get(a!.id).model).toBe('gemini-3.8-flash-medium');
  });

  it('applies a deny rule written in Claude Code’s syntax (Settings › Permissions) to agy’s tools', async () => {
    const h = await harness({ fixture: 'deny' });
    h.settings.permissions.alwaysDenied = ['Bash'];
    const [a] = await h.sup.spawn(spec());
    await settled(h, a!.id);
    expect(h.events.some((e) => e.type === 'permission-request')).toBe(false);
    expect(h.sent().find((m) => m.result !== undefined)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
  });

  it('starts again with its goal when its first start failed before agy reported a session', async () => {
    const h = await harness({ fixture: 'badmodel' });
    const [a] = await h.sup.spawn(spec({ goal: 'Say hi.', strategy: { kind: 'single', lead: { model: 'no-such-model' } } }));
    await waitFor(() => h.get(a!.id).status === 'error', 10_000, 'the model error');
    expect(h.get(a!.id).error).toMatch(/does not offer that model/);
    await waitFor(() => h.events.some((e) => e.type === 'exit'), 10_000, 'the failed agy to exit');
    // No agy session was ever reported: nothing to resume.
    expect(h.get(a!.id).sessionId).toBeUndefined();
    // "Antigravity's default" only updates the spec (no live call, no restart).
    await h.sup.setModel(a!.id, 'default');
    await h.sup.resume(a!.id);
    await settled(h, a!.id);
    const prompts = h.sent().filter((m) => m.method === 'session/prompt').map((m) => (m.params!.prompt as { text: string }[])[0]!.text);
    expect(prompts).toEqual(['Say hi.']);
    expect(h.sent().some((m) => m.method === 'session/resume')).toBe(false);
    expect(h.get(a!.id).sessionId).toBe('99587311-8400-4500-9abf-4f0bf45829ee');
  });

  it('fails the launch with a clear message when agy is not found', async () => {
    const h = await harness({ fixture: 'basic', agy: CliInfo.parse({ provider: 'antigravity', found: false }) });
    const [a] = await h.sup.spawn(spec());
    await waitFor(() => h.get(a!.id).status === 'error', 10_000, 'error');
    expect(h.get(a!.id).error).toMatch(/Antigravity CLI \(agy\) was not found/);
  });

  it('refuses Antigravity specs that only Claude Code supports', async () => {
    const h = await harness({ fixture: 'basic' });
    await expect(h.sup.spawn(spec({ accountId: 'acc-abcdef' }))).rejects.toThrow(/Claude Code account/);
    await expect(h.sup.spawn(spec({ strategy: { kind: 'routed', lead: { model: 'a' }, simple: { model: 'a' }, standard: { model: 'a' }, complex: { model: 'a' } } }))).rejects.toThrow(/one model/);
    await expect(h.sup.spawn(spec({ workIn: 'project-folder' }))).rejects.toThrow(/worktree/);
    await expect(h.sup.spawn(spec({ mode: 'bypassPermissions' }))).rejects.toThrow(/Bypass/);
    // Claude Code's Allow Bypass is not Antigravity's.
    h.settings.claude.allowBypass = true;
    await expect(h.sup.spawn(spec({ mode: 'bypassPermissions' }))).rejects.toThrow(/Bypass/);
  });
});

describe('Supervisor: an ACP goal held by Pause while starting', () => {
  it('goes out on Resume', async () => {
    const calls: string[] = [];
    let held = false;
    const stub = (): AgentHandle => {
      let end!: () => void;
      const done = new Promise<void>((r) => (end = r));
      return {
        id: 'a',
        sessionId: 's',
        events: { [Symbol.asyncIterator]: () => ({ next: () => done.then(() => ({ value: undefined as never, done: true })) }) },
        send: () => void calls.push('send'),
        interrupt: async () => {
          held = true;
          calls.push('interrupt');
        },
        setMode: async () => undefined,
        hasHeld: () => held,
        releaseHeld: () => {
          held = false;
          calls.push('release');
        },
        dispose: async () => end(),
        pid: 1,
        alive: true,
        exited: done.then(() => ({ code: 0, signal: null })),
        stderrTail: () => [],
      };
    };
    const driver: AgentDriver = { start: async () => stub() };
    const settings = testSettings();
    const mcp = new OideMcpServer({ appDataDir: tempDir('oide-app-') });
    await mcp.start();
    const sup = new Supervisor({
      worktrees: { create: async ({ slug }) => ({ path: tempDir(`oide-wt-${slug}-`), branch: `oide/${slug}`, baseRef: 'main' }) },
      sink: { append: () => undefined },
      settings: { get: () => settings, cli: () => fakeCli, providerCli: () => agyCli, project: () => ({ path: '/repo', trusted: true, rules: { allow: [], deny: [] } }) },
      broker: mcp,
      drivers: { antigravity: driver },
    });
    cleanups.push(async () => {
      await sup.shutdown();
      await mcp.close();
    });
    const [a] = await sup.spawn(spec());
    await waitFor(() => sup.get(a!.id)!.status === 'running', 10_000, 'running');
    await sup.pause(a!.id);
    expect(sup.get(a!.id)!.status).toBe('paused');
    await sup.resume(a!.id);
    await waitFor(() => calls.includes('release'), 10_000, 'the held goal released');
    expect(sup.get(a!.id)!.status).toBe('running');
  });
});

describe('Antigravity subagents and quota (real-wake.jsonl: an oIDE agent’s live turn)', () => {
  it('lists invoke_subagent subagents, marks them done when agy wakes the lead, and ends rate-limited, never stuck running', async () => {
    const h = await harness({ fixture: 'wake' });
    const before = Date.now();
    const [a] = await h.sup.spawn(spec());
    // The woken turn ends after agy has been quiet for BACKGROUND_SETTLE_MS.
    const done = await waitFor(
      () => {
        const s = h.get(a!.id);
        return s.subagents.length === 3 && s.subagents.every((x) => x.status === 'done') && h.events.filter((e) => e.type === 'result').length === 2 && s;
      },
      20_000,
      'subagents done and the woken turn over',
    );
    expect(done.status).toBe('rate-limited');
    expect(done.subagents.map((x) => x.name)).toEqual(['Desktop Main Security Auditor', expect.any(String), expect.any(String)]);
    expect(done.subagents[0]).toMatchObject({ subagentType: 'research', task: expect.stringMatching(/^Audit /) });
    // The woken turn's notice, "Resets in 165h23m54s" (the live one), from when oIDE read it.
    const ms = ((165 * 60 + 23) * 60 + 54) * 1000;
    expect(done.rateLimitResetAt).toBeGreaterThanOrEqual(before + ms);
    expect(done.rateLimitResetAt).toBeLessThanOrEqual(Date.now() + ms);
    expect(done.activity.at(-1)).not.toBe('Writing…');
    expect(done.lastMessage).toMatch(/^I am auditing the codebase/);
    expect(done.lastMessage).not.toMatch(/quota/);
  }, 30_000);

  it('a reply during a turn agy started itself: the reply’s own turn settles the agent, not the woken turn', async () => {
    const h = await harness({ fixture: 'wake' });
    const [a] = await h.sup.spawn(spec());
    // agy woke the lead (its subagents reported): the woken turn runs until 5 s of quiet.
    await waitFor(() => h.get(a!.id).subagents.length === 3 && h.get(a!.id).subagents.every((x) => x.status === 'done'), 15_000, 'agy woke the lead');
    // The subagents are done as soon as the woken turn starts (its first update); the reply goes out once agy has sent
    // all of that turn (its two quota notices, after the prompt's own one), as in the recording. Sent earlier, a slow
    // machine (Windows CI) read the woken turn's last notice inside the reply's turn.
    const notices = () => h.events.filter((e) => e.type === 'partial' && e.kind === 'text' && /quota reached/.test(e.delta)).length;
    await waitFor(() => notices() === 3, 15_000, 'all of the woken turn’s updates');
    expect(h.events.filter((e) => e.type === 'result')).toHaveLength(1);
    await h.sup.send(a!.id, { kind: 'text', text: 'Carry on' });
    const from = h.events.findIndex((e) => e.type === 'user-text' && e.text === 'Carry on');
    // The replay answers the unrecorded prompt with an empty result: a turn that went through.
    const settledAgain = await waitFor(() => h.events.slice(from).some((e) => e.type === 'result') && !['running', 'starting'].includes(h.get(a!.id).status) && h.get(a!.id), 15_000, 'the reply’s turn');
    const after = h.events.slice(from);
    // Only the reply's own result after the reply: the woken turn ended without one.
    expect(after.filter((e) => e.type === 'result')).toEqual([expect.objectContaining({ subtype: 'success', isError: false })]);
    expect(settledAgain.status).toBe('has-question');
  }, 30_000);
});