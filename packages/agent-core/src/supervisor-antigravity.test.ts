import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OideMcpServer } from '@oide/mcp-server';
import { CliInfo, type AgentEvent, type AgentSpecInput, type AgentSummary, type ReviewVerdictInput } from '@oide/protocol';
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

async function harness(opts: { fixture: string; rules?: { allow: string[]; deny: string[] }; trusted?: boolean; agy?: CliInfo; reviewer?: boolean; bypass?: boolean }) {
  const log = join(tempDir('agy-sup-log-'), 'replay.log');
  const settings = testSettings();
  settings.antigravity.extraFlags = `--replay-fixture=${opts.fixture} --replay-log=${JSON.stringify(log)}`;
  // A reviewer's two oIDE tools answer from a fake review (main's ReviewerService in the app).
  const verdicts: ReviewVerdictInput[] = [];
  const diffs: string[] = [];
  // The review backend asks the supervisor, which is made after the MCP server.
  const ref: { sup?: Supervisor } = {};
  const reviews = opts.reviewer
    ? {
        isReviewer: (id: string) => ref.sup?.spec(id)?.reviewOf !== undefined,
        diff: async (ctx: { agentId: string }) => (diffs.push(ctx.agentId), [{ path: 'src/sum.js', status: 'added' as const, binary: false, patch: '@@ -0,0 +1,3 @@\n+export function sum(numbers) {\n+  return numbers.reduce((a, b) => a + b);\n+}\n' }]),
        submitVerdict: async (_ctx: unknown, input: ReviewVerdictInput) => (verdicts.push(input), { result: input.verdict, findings: input.findings.length, comments: 0, inSummary: 0 }),
      }
    : undefined;
  const mcp = new OideMcpServer({ appDataDir: tempDir('oide-app-'), ...(reviews ? { reviews } : {}) });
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
    ...(opts.bypass ? { orchestratorBypass: () => true } : {}),
  };
  const sup = new Supervisor({ worktrees, sink, settings: provider, broker: mcp });
  ref.sup = sup;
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
  return { sup, mcp, events, settings, sent, verdicts, diffs, get: (id: string) => sup.get(id)! as AgentSummary };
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
  waitFor(() => ['turn-ended', 'ready-for-review', 'error'].includes(h.get(id).status) && h.get(id), 15_000, `${id} settled (now ${h.get(id).status})`);

describe('Supervisor with an Antigravity reviewer (replayed real agy 1.5.21 reviewer session)', () => {
  it('runs it in Plan, allows its reviewer tools, denies agy shell without a prompt, and the verdict reaches oIDE', async () => {
    const h = await harness({ fixture: 'review', reviewer: true, rules: { allow: ['run_command(node --test)'], deny: [] } });
    const [r] = await h.sup.spawn(spec({ title: 'Review: Add a sum helper', reviewOf: 'agt-builder', goal: 'Review the change.' }));
    const asked: unknown[] = [];
    h.sup.on('event', (e) => void (e.type === 'permission-request' && asked.push(e)));
    // agy wrote no verdict in its first turn (Plan refused write_file and ended it): oIDE's one nudge, as ReviewerService sends it.
    await waitFor(() => h.get(r!.id).status === 'turn-ended' && h.get(r!.id), 15_000, 'the first turn');
    expect(h.verdicts).toEqual([]);
    await h.sup.send(r!.id, { kind: 'text', text: 'You ended your turn without a verdict. Call mcp_oide_submit_verdict exactly once now.' });
    await waitFor(() => h.verdicts.length === 1 && ['turn-ended', 'ready-for-review'].includes(h.get(r!.id).status), 15_000, 'the verdict');
    // The verdict agy gave, as oIDE's MCP server received it.
    expect(h.verdicts[0]).toMatchObject({ verdict: 'fail', criteria: [{ index: 1, met: false }, { index: 2, met: true }] });
    expect(h.verdicts[0]!.findings).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'src/sum.js', line: 2, severity: 'blocker' })]));
    expect(h.diffs).toEqual([r!.id]);
    // Never a prompt to a person, whatever the project allows: its shell command was denied by the launch.
    expect(asked).toEqual([]);
    expect(h.sup.pendingPermissions(r!.id)).toEqual([]);
    const sent = h.sent();
    expect(sent.find((m) => m.method === 'session/set_mode')?.params).toMatchObject({ modeId: 'plan' });
    const answers = sent.filter((m) => !m.method && m.result).map((m) => (m.result as { outcome: { optionId?: string } }).outcome.optionId);
    // review_diff (allowed), run_command `node --test` (denied, despite the project rule), submit_verdict (allowed).
    expect(answers).toEqual(['allow', 'deny', 'allow']);
    // agy's own write_file never asked: Plan refused it (status failed), which the transcript shows.
    const tools = h.events.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name);
    expect(tools).toEqual(expect.arrayContaining(['mcp_oide_review_diff', 'run_command', 'write_file', 'mcp_oide_submit_verdict']));
    expect(h.get(r!.id).mode).toBe('plan');
    expect(h.sup.spec(r!.id)?.mode).toBe('plan');
    // A reviewer stays in its mode: the user cannot switch it, not even to Manual (agy's Default would let it write).
    await expect(h.sup.setMode(r!.id, 'auto')).rejects.toThrow(/manual permission mode only/);
    await expect(h.sup.setMode(r!.id, 'default')).rejects.toThrow(/stays in Plan/);
  }, 30_000);

  it('an Antigravity reviewer takes a slot on Antigravity, not on Claude Code', async () => {
    const h = await harness({ fixture: 'review', reviewer: true });
    h.settings.agents.maxRunning = 1;
    const [r] = await h.sup.spawn(spec({ title: 'Review: Add a sum helper', reviewOf: 'agt-builder', goal: 'Review the change.' }));
    await waitFor(() => h.get(r!.id).status === 'running' || h.get(r!.id).status === 'turn-ended', 15_000, 'the reviewer started');
    // A Claude Code agent is not queued behind it: Max running is per CLI sign-in (ADR 0024).
    const [c] = await h.sup.spawn({ ...spec({ title: 'Claude builder' }), provider: 'claude', goal: 'Hello [fake-scenario:basic]', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await waitFor(() => h.get(c!.id).status !== 'queued' && h.get(c!.id), 15_000, 'the Claude Code agent left the queue');
  }, 30_000);
});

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

  it("Settings › Permissions' allow rule answers the orchestrator's matching request, though its prompts offer no rule", async () => {
    const h = await harness({ fixture: 'tools' });
    h.settings.permissions.alwaysAllowed = ['run_command(git status)'];
    const [a] = await h.sup.spawn(spec({ kind: 'orchestrator', title: 'Orchestrator', workIn: 'artifact-folder' }));
    const asked = await waitFor(() => h.sup.pendingPermissions(a!.id)[0], 10_000, 'a prompt');
    expect(asked).toMatchObject({ toolName: 'run_command', summary: 'Run Get-ChildItem -Force' });
    expect(asked).not.toHaveProperty('suggestedRule');
    await h.sup.answerPermission(a!.id, { requestId: asked.requestId, behavior: 'allow', always: false });
    await settled(h, a!.id);
    expect(h.events.filter((e) => e.type === 'permission-request')).toHaveLength(1);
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

  it('renewSession opens a new agy session without the old goal; the next message is its first prompt', async () => {
    const h = await harness({ fixture: 'basic' });
    const [a] = await h.sup.spawn(spec({ kind: 'orchestrator', title: 'Orchestrator', workIn: 'artifact-folder', goal: 'The first request.' }));
    const id = a!.id;
    const old = (await settled(h, id)).sessionId!;
    const eventsBefore = h.events.length;
    // The new agy process replays another recording: its session has an id of its own.
    h.settings.antigravity.extraFlags = h.settings.antigravity.extraFlags!.replace('--replay-fixture=basic', '--replay-fixture=modes');
    const r = await h.sup.renewSession(id);
    expect(r).toMatchObject({ renewed: true, sessionId: '2f92424a-2690-4898-82c5-9819604b9024' });
    expect(h.get(id)).toMatchObject({ status: 'turn-ended', sessionId: '2f92424a-2690-4898-82c5-9819604b9024', contextUsed: 0 });
    expect(h.get(id).freshSession).toBeUndefined();
    const added = h.events.slice(eventsBefore);
    expect(added.filter((e) => e.type === 'session-renewed')).toMatchObject([{ previousSessionId: old }]);
    // The replayer starts its log anew with each process: only the new one's messages.
    const methods = () => h.sent().map((m) => m.method);
    expect(methods()).toContain('session/new');
    expect(methods()).not.toContain('session/resume');
    expect(methods()).not.toContain('session/prompt');
    const results = () => h.events.slice(eventsBefore).filter((e) => e.type === 'result').length;
    expect(results()).toBe(0);
    h.sup.send(id, { kind: 'text', text: 'What is next?' });
    await waitFor(() => results() === 1, 15_000, 'the reply');
    expect(h.sent().filter((m) => m.method === 'session/prompt').map((m) => (m.params!.prompt as { text: string }[])[0]!.text)).toEqual(['What is next?']);
    expect(h.events.filter((e) => e.type === 'user-text' && e.text === 'The first request.')).toHaveLength(1);
  }, 30_000);

  it('renewSession resumes the old agy session when the new one cannot start', async () => {
    const h = await harness({ fixture: 'basic' });
    const [a] = await h.sup.spawn(spec({ kind: 'orchestrator', title: 'Orchestrator', workIn: 'artifact-folder' }));
    const id = a!.id;
    const old = (await settled(h, id)).sessionId!;
    // Asked for a model agy does not offer (recorded), the new session ends before it is reported.
    h.settings.antigravity.extraFlags = h.settings.antigravity.extraFlags!.replace('--replay-fixture=basic', '--replay-fixture=badmodel');
    h.sup.spec(id)!.strategy.lead.model = 'no-such-model';
    h.sup.on('event', (e) => {
      // The old session comes back on the recorded resume.
      if (e.type !== 'stderr' || !e.text.includes('The new session could not start')) return;
      h.settings.antigravity.extraFlags = h.settings.antigravity.extraFlags!.replace('--replay-fixture=badmodel', '--replay-fixture=resume');
      h.sup.spec(id)!.strategy.lead.model = 'default';
    });
    expect(await h.sup.renewSession(id)).toMatchObject({ renewed: false, reason: 'start-failed', message: expect.stringMatching(/does not offer that model/) });
    await waitFor(() => h.sent().some((m) => m.method === 'session/resume'), 10_000, 'the old session resumed');
    expect(h.sent().find((m) => m.method === 'session/resume')!.params).toMatchObject({ sessionId: old });
    expect(h.get(id)).toMatchObject({ status: 'turn-ended', sessionId: old });
    expect(h.events.some((e) => e.type === 'session-renewed' || e.type === 'error')).toBe(false);
  }, 30_000);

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
    expect(settledAgain.status).toBe('turn-ended');
  }, 30_000);
});

describe('the orchestrator on Antigravity with Bypass all permissions (ADR 0063)', () => {
  it('has its prompts allowed by oIDE, never one a deny rule names nor a protected-path edit', async () => {
    const h = await harness({ fixture: 'basic', bypass: true });
    h.settings.permissions.alwaysDenied.push('run_command(rm:*)');
    const [a] = await h.sup.spawn(spec({ kind: 'orchestrator', title: 'Orchestrator', workIn: 'artifact-folder' }));
    await settled(h, a!.id);
    const ask = (tool: string, input: unknown) => h.mcp.requestPermission(a!.id, tool, input);
    expect(await ask('run_command', { CommandLine: 'node --version' })).toEqual({ behavior: 'allow' });
    expect(await ask('run_command', { CommandLine: 'rm -rf drafts' })).toMatchObject({ behavior: 'deny', message: expect.stringContaining('deny rule') });
    void ask('write_file', { Path: 'C:/repo/.agents/hooks.json' });
    expect(h.sup.pendingPermissions(a!.id).map((r) => r.toolName)).toEqual(['write_file']);
  });
});
