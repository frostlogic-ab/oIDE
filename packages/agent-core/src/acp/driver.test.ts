import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentSpec, Settings, type AgentEvent, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import { toStreamJson } from '../messages.js';
import { AcpDriver, agyAskRuleCovers, agyIgnoredRules, agyRuleMatches, classifyAcpError, toAcpPrompt } from './driver.js';
import { agyOideTool } from './launch.js';
import { JsonRpcRequestError } from './jsonrpc.js';
import { buildAntigravityLaunch } from './launch.js';
import type { AgentHandle } from '../driver.js';

/**
 * The ACP driver against REPLAYED real agy 1.5.20 sessions (tools/agy-fixtures/bin/agy-replay.mjs
 * sends back exactly what agy sent). The same flows run against the live agy in
 * test/conformance/real-agy.test.ts (OIDE_REAL_AGY=1).
 */

const REPLAY = fileURLToPath(new URL('../../../../tools/agy-fixtures/bin/agy-replay.mjs', import.meta.url));
const cli: CliInfo = { provider: 'antigravity', found: true, path: REPLAY, version: '1.5.20', inTestedRange: true, signedIn: 'unknown', features: {} };
const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, antigravity: { defaultMode: 'default', allowBypass: true, extraFlags: '' } });
const spec = (over: Partial<AgentSpecInput> = {}) =>
  AgentSpec.parse({ provider: 'antigravity', projectId: 'p', title: 'T', goal: 'Do it', mode: 'default', strategy: { kind: 'single', lead: { model: 'default' } }, ...over });

const handles: AgentHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((h) => h.dispose()));
});

interface Started {
  handle: AgentHandle;
  events: AgentEvent[];
  log: string;
  turn(): Promise<Extract<AgentEvent, { type: 'result' }>>;
  exited(): Promise<void>;
}

async function start(fixture: string, opts: { spec?: AgentSpec; resume?: string; answer?: (tool: string) => 'allow' | 'deny' | 'hold'; signals?: AbortSignal[]; deny?: string[]; settleMs?: number } = {}): Promise<Started> {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-drv-'));
  const log = join(cwd, '..', `${cwd.split(/[\\/]/).pop()}-replay.log`);
  const s = opts.spec ?? spec();
  const plan = buildAntigravityLaunch(s, { agentId: 'agt-1', sessionId: opts.resume ?? 'new', ...(opts.resume ? { resume: true } : {}), cwd, cli, settings, trusted: true, baseEnv: { ...process.env, AGY_REPLAY_FIXTURE: fixture, AGY_REPLAY_LOG: log } });
  // The replayer's own env names are not on the allow-list (and agy gets no extraEnv): tests set them on the plan.
  plan.env.AGY_REPLAY_FIXTURE = fixture;
  plan.env.AGY_REPLAY_LOG = log;
  if (opts.deny) plan.acp.denyRules = opts.deny;
  const events: AgentEvent[] = [];
  const waiting: Array<(e: Extract<AgentEvent, { type: 'result' }>) => void> = [];
  let resolveExit!: () => void;
  const exit = new Promise<void>((r) => (resolveExit = r));
  const handle = await new AcpDriver().start(s, {
    agentId: 'agt-1',
    sessionId: 'new',
    cwd,
    launch: plan,
    ...(opts.settleMs !== undefined ? { backgroundSettleMs: opts.settleMs } : {}),
    requestPermission: (tool, _input, _id, signal) => {
      opts.signals?.push(signal);
      const a = opts.answer?.(tool) ?? 'allow';
      if (a === 'hold') return new Promise((r) => signal.addEventListener('abort', () => r({ behavior: 'deny', message: 'cancelled' })));
      return Promise.resolve(a === 'allow' ? { behavior: 'allow' as const } : { behavior: 'deny' as const, message: 'no' });
    },
  });
  handles.push(handle);
  void (async () => {
    for await (const e of handle.events) {
      events.push(e);
      if (e.type === 'result') waiting.shift()?.(e);
    }
    resolveExit();
  })();
  return { handle, events, log, turn: () => new Promise((r) => waiting.push(r)), exited: () => exit };
}

/** What oIDE sent the replayer so far (nothing before the replayer has written its log). */
const sent = (log: string) =>
  (existsSync(log) ? readFileSync(log, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { in?: string; argv?: string[] })
    .filter((x) => x.in)
    .map((x) => JSON.parse(x.in!) as { method?: string; params?: Record<string, unknown>; result?: unknown });

describe('AcpDriver (replayed real agy sessions)', () => {
  it('starts a session with oIDE’s system prompt and runs two turns', async () => {
    const r = await start('basic');
    const first = await r.turn();
    expect(first).toMatchObject({ subtype: 'success', isError: false, text: 'OK' });
    r.handle.send({ kind: 'text', text: 'Say hello in exactly three words.' });
    await r.turn();
    const init = r.events.find((e) => e.type === 'init') as Extract<AgentEvent, { type: 'init' }>;
    expect(init).toMatchObject({ sessionId: 'ebbb18b7-2ce9-4236-93fa-242a054a213d', model: 'gemini-4-hydrogen-high', permissionMode: 'default', cliVersion: '1.5.20' });
    expect(r.handle.sessionId).toBe(init.sessionId);
    expect(r.events.some((e) => e.type === 'assistant-text' && e.text === 'Hello to you!')).toBe(true);
    const msgs = sent(r.log);
    const newSession = msgs.find((m) => m.method === 'session/new')!;
    expect((newSession.params!._meta as { antigravity: { systemPrompt: { append: string } } }).antigravity.systemPrompt.append).toMatch(/oIDE contract/);
    expect(msgs.filter((m) => m.method === 'session/prompt').map((m) => (m.params!.prompt as { text: string }[])[0]!.text)).toEqual(['Do it', 'Say hello in exactly three words.']);
    // The model is agy's own default and the mode already right: neither is set.
    expect(msgs.some((m) => m.method === 'session/set_model' || m.method === 'session/set_mode')).toBe(false);
  });

  it('asks oIDE before a command and passes the answer back', async () => {
    const asked: string[] = [];
    const r = await start('tools', { answer: (t) => (asked.push(t), 'allow') });
    await r.turn();
    expect(asked).toEqual(['run_command', 'run_command']);
    expect(sent(r.log).filter((m) => m.result !== undefined)).toEqual([
      // agy numbers its own requests with strings (recorded on 1.5.20); the answer echoes them.
      { jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } },
      { jsonrpc: '2.0', id: '2', result: { outcome: { outcome: 'selected', optionId: 'allow' } } },
    ]);
    expect(r.events.some((e) => e.type === 'todos')).toBe(true);
  });

  it('denies through the reject option', async () => {
    const r = await start('deny', { answer: () => 'deny' });
    await r.turn();
    expect(sent(r.log).find((m) => m.result !== undefined)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
    expect(r.events.find((e) => e.type === 'tool-result')).toMatchObject({ isError: true });
  });

  it('allows oIDE’s own MCP tools without asking', async () => {
    const asked: string[] = [];
    const r = await start('mcp', { answer: (t) => (asked.push(t), 'deny') });
    await r.turn();
    expect(asked).toEqual([]);
    expect(sent(r.log).filter((m) => m.result !== undefined).map((m) => m.result)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'allow' } },
      { outcome: { outcome: 'selected', optionId: 'allow' } },
    ]);
  });

  it('lets a deny rule beat oIDE’s own auto-allowed tools, without asking', async () => {
    const asked: string[] = [];
    const r = await start('mcp', { answer: (t) => (asked.push(t), 'allow'), deny: ['mcp_oide_set_title'] });
    await r.turn();
    expect(asked).toEqual([]);
    expect(sent(r.log).filter((m) => m.result !== undefined).map((m) => m.result)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'deny' } },
      { outcome: { outcome: 'selected', optionId: 'allow' } },
    ]);
  });

  it('holds the first prompt when interrupted before the session is ready, until the next message', async () => {
    const r = await start('basic');
    await r.handle.interrupt();
    // Wait for the session to be ready (on a busy machine the replayer may not even have started after a
    // fixed delay), then a little longer: the held goal still does not go out.
    for (let i = 0; i < 500 && !sent(r.log).some((m) => m.method === 'session/new'); i++) await new Promise((res) => setTimeout(res, 20));
    expect(sent(r.log).some((m) => m.method === 'session/new')).toBe(true);
    await new Promise((res) => setTimeout(res, 400));
    expect(sent(r.log).some((m) => m.method === 'session/prompt')).toBe(false);
    expect(r.handle.hasHeld?.()).toBe(true);
    r.handle.send({ kind: 'text', text: 'Go on.' });
    // The held goal goes out first, then the new message once its turn ended (one prompt at a time).
    await r.turn();
    await r.turn();
    expect(sent(r.log).filter((m) => m.method === 'session/prompt').map((m) => (m.params!.prompt as { text: string }[])[0]!.text)).toEqual(['Do it', 'Go on.']);
  });

  it('cancels a turn: the open prompt is aborted and answered cancelled', async () => {
    const signals: AbortSignal[] = [];
    const r = await start('cancel', { answer: () => 'hold', signals });
    for (let i = 0; i < 100 && !signals.length; i++) await new Promise((res) => setTimeout(res, 20));
    expect(signals).toHaveLength(1);
    await r.handle.interrupt();
    const result = await r.turn();
    expect(signals[0]!.aborted).toBe(true);
    expect(result).toMatchObject({ subtype: 'error_during_execution', isError: true });
    const msgs = sent(r.log);
    expect(msgs.some((m) => m.method === 'session/cancel')).toBe(true);
    expect(msgs.find((m) => m.result !== undefined)?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('resumes an earlier session with session/resume and switches the model', async () => {
    const sid = 'ebbb18b7-2ce9-4236-93fa-242a054a213d';
    const r = await start('resume', { resume: sid, spec: spec({ strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } } }) });
    r.handle.send({ kind: 'text', text: 'What was the word I asked you to remember? Reply with just the word.' });
    const result = await r.turn();
    expect(result.text).toBe('pelican');
    const msgs = sent(r.log);
    expect(msgs.find((m) => m.method === 'session/resume')?.params).toMatchObject({ sessionId: sid });
    expect(msgs.find((m) => m.method === 'session/set_model')?.params).toMatchObject({ sessionId: sid, modelId: 'gemini-3.8-flash-low' });
    expect(r.events.find((e) => e.type === 'init')).toMatchObject({ sessionId: sid, model: 'gemini-3.8-flash-low' });
    await r.handle.setModel?.('gemini-3.8-flash-medium');
    expect(sent(r.log).filter((m) => m.method === 'session/set_model').at(-1)?.params).toMatchObject({ modelId: 'gemini-3.8-flash-medium' });
  });

  it('switches modes on the live session, but Bypass only at launch', async () => {
    const r = await start('modes');
    await r.handle.setMode('plan');
    expect(sent(r.log).find((m) => m.method === 'session/set_mode')?.params).toMatchObject({ modeId: 'plan' });
    await expect(r.handle.setMode('bypassPermissions')).rejects.toThrow(/Bypass/);
    const b = await start('bypass', { spec: spec({ mode: 'bypassPermissions' }) });
    await b.turn();
    expect(JSON.parse(readFileSync(b.log, 'utf8').split('\n')[0]!).argv).toEqual(['acp', '--dangerously-skip-permissions']);
    expect(b.events.find((e) => e.type === 'init')).toMatchObject({ permissionMode: 'bypassPermissions' });
    await expect(b.handle.setMode('default')).rejects.toThrow(/Bypass/);
  });

  it('reports an unknown model as model_not_found and ends the process', async () => {
    const r = await start('badmodel', { spec: spec({ strategy: { kind: 'single', lead: { model: 'no-such-model' } } }) });
    await r.exited();
    expect(r.events.find((e) => e.type === 'error')).toMatchObject({ code: 'model_not_found' });
    expect(r.events.at(-1)?.type).toBe('exit');
  });
});

describe('ACP driver helpers', () => {
  it('turns stream-json content into ACP prompt blocks', () => {
    expect(toAcpPrompt({ type: 'user', message: { role: 'user', content: 'hi' } })).toEqual([{ type: 'text', text: 'hi' }]);
    expect(
      toAcpPrompt({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } }),
    ).toEqual([{ type: 'text', text: 'see' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }]);
    // The user's own words are sent as they are.
    expect(toAcpPrompt({ type: 'user', message: { role: 'user', content: 'rename mcp__oide__set_title' } })).toEqual([{ type: 'text', text: 'rename mcp__oide__set_title' }]);
  });

  it('names oIDE’s tools as agy does in the text oIDE writes, never in the user’s', () => {
    const artifact = toStreamJson({ kind: 'artifact', artifactId: 'art-1', note: 'see mcp__oide__x' }, () => ({ id: 'art-1', title: 'Spec' }), agyOideTool);
    const text = (artifact.message.content as { type: string; text: string }[]).at(-1)!.text;
    expect(text).toContain('mcp_oide_artifacts_read');
    expect(text).not.toContain('mcp__oide__artifacts');
    expect(text).toContain('see mcp__oide__x');
    const review = toStreamJson({ kind: 'review-feedback', comments: [] }, undefined, agyOideTool);
    expect(JSON.stringify(review)).toContain('mcp_oide_submit_for_review');
  });

  it('matches agy rules: tool names, exact commands and command prefixes', () => {
    const run = (CommandLine: string) => ({ CommandLine });
    expect(agyRuleMatches(['run_command'], 'run_command', run('ls'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('git push origin main'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('git push'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('git pushx'))).toBe(false);
    expect(agyRuleMatches(['run_command(npm test)'], 'run_command', run('npm test'))).toBe(true);
    expect(agyRuleMatches(['run_command(npm test)'], 'run_command', run('npm test --watch'))).toBe(false);
    expect(agyRuleMatches(['run_command(*)'], 'run_command', {})).toBe(true);
    expect(agyRuleMatches(['write_file'], 'edit_file', {})).toBe(false);
    // Claude Code rules (Settings › Permissions, .oide/permissions.json) count as their agy equivalent.
    expect(agyRuleMatches(['Bash(rm:*)'], 'run_command', run('rm -rf x'))).toBe(true);
    expect(agyRuleMatches(['PowerShell(Remove-Item:*)'], 'run_command', run('Remove-Item x'))).toBe(true);
    expect(agyRuleMatches(['Bash(rm:*)'], 'run_command', run('ls'))).toBe(false);
    expect(agyRuleMatches(['Bash'], 'run_command', run('ls'))).toBe(true);
    expect(agyRuleMatches(['Edit'], 'edit_file', {})).toBe(true);
    // As in Claude Code, Edit covers every tool that edits files.
    expect(agyRuleMatches(['Edit'], 'write_file', {})).toBe(true);
    expect(agyRuleMatches(['Write'], 'edit_file', {})).toBe(false);
    expect(agyRuleMatches(['mcp__github__create_issue'], 'mcp_github_create_issue', {})).toBe(true);
    expect(agyRuleMatches(['mcp__github__create_issue'], 'mcp_github_list_issues', {})).toBe(false);
    expect(agyRuleMatches(['mcp__github'], 'mcp_github_list_issues', {})).toBe(true);
    expect(agyRuleMatches(['mcp__github__*'], 'mcp_github_list_issues', {})).toBe(true);
    expect(agyRuleMatches(['mcp__github'], 'mcp_gitlab_list', {})).toBe(false);
    // Each part of a compound command counts.
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('cd app && git push origin main'))).toBe(true);
    expect(agyRuleMatches(['run_command(rm:*)'], 'run_command', run('ls; rm -rf /tmp/x'))).toBe(true);
    expect(agyRuleMatches(['run_command(npm test)'], 'run_command', run('npm ci | npm test'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('sleep 1 & git  push origin'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('(git push)'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('echo $(git push)'))).toBe(true);
    expect(agyRuleMatches(['run_command(git push:*)'], 'run_command', run('git status'))).toBe(false);
  });

  it('lists the rules that cannot apply to agy', () => {
    expect(agyIgnoredRules(['Bash(rm:*)', 'run_command(git push:*)', 'mcp__github', 'mcp_db_query', 'Edit', 'edit_file', 'run_command(*)'])).toEqual([]);
    expect(agyIgnoredRules(['WebFetch', 'Read(./.env)', 'Edit(src/**)', 'edit_file(src/x.ts)', 'Grep'])).toEqual(['WebFetch', 'Read(./.env)', 'Edit(src/**)', 'edit_file(src/x.ts)', 'Grep']);
    // An empty or `*` specifier names the whole tool (the last parenthesis counts), whitespace around it too.
    expect(agyIgnoredRules(['edit_file()', 'edit_file( * )', 'edit_file(\t)', 'mcp_db_query(x)(*)'])).toEqual([]);
    expect(agyIgnoredRules(['edit_file(a(b)', 'mcp_db_query(*)(x)'])).toEqual(['edit_file(a(b)', 'mcp_db_query(*)(x)']);
  });

  it('stays fast on rules built to make a regex backtrack (CodeQL js/polynomial-redos)', () => {
    const evil = ['(' + '\t'.repeat(50_000), '(' + '('.repeat(50_000), `edit_file${'('.repeat(50_000)}`, `edit_file(${'\t'.repeat(50_000)}x)`, `run_command(${'('.repeat(50_000)}`, `mcp__${'_'.repeat(50_000)}`];
    const t = Date.now();
    agyIgnoredRules(evil);
    for (const r of evil) {
      agyRuleMatches([r], 'edit_file', {});
      agyRuleMatches([r], 'run_command', { CommandLine: `${'( '.repeat(5_000)}x` });
      agyAskRuleCovers(r, 'run_command', { CommandLine: 'git push' });
    }
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('matches ask rules broadly, in agy’s syntax or Claude Code’s', () => {
    const run = (CommandLine: string) => ({ CommandLine });
    expect(agyAskRuleCovers('Bash(git push:*)', 'run_command', run('git push origin main'))).toBe(true);
    expect(agyAskRuleCovers('Bash(git push:*)', 'run_command', run('git status'))).toBe(false);
    // Like Claude Code's askRuleCovers: a rule naming the tool with an exact command covers every call of it.
    expect(agyAskRuleCovers('run_command(npm test)', 'run_command', run('npm ci'))).toBe(true);
    expect(agyAskRuleCovers('mcp__db__query', 'mcp_db_query', {})).toBe(true);
    expect(agyAskRuleCovers('mcp__db', 'mcp_db_query', {})).toBe(true);
    expect(agyAskRuleCovers('mcp__db__query', 'mcp_db_list', {})).toBe(false);
  });

  it('classifies turn errors', () => {
    const e = (code: number, message: string) => new JsonRpcRequestError('session/prompt', { code, message });
    expect(classifyAcpError(e(-32000, 'Authentication required'))).toBe('auth');
    expect(classifyAcpError(e(-32603, 'RESOURCE_EXHAUSTED: quota'))).toBe('rate-limit');
    expect(classifyAcpError(e(-32602, 'Unknown model ID: x'))).toBe('model');
    expect(classifyAcpError(e(-32603, 'boom'))).toBe('other');
    // Words like "login" or "credential" in an ordinary error do not mean agy is signed out.
    expect(classifyAcpError(e(-32603, 'failed to read src/login.ts (credential helper)'))).toBe('other');
  });
});

void writeFileSync;

describe('AcpDriver: quota, subagents and turns agy starts itself (replayed real agy sessions)', () => {
  it('turns agy’s quota notice into a rate limit with its reset time, not a successful turn', async () => {
    const before = Date.now();
    const r = await start('quota');
    const result = await r.turn();
    // real-quota.jsonl: "⚠ Individual quota reached. … Resets in 165h17m45s." and stopReason end_turn.
    expect(result).toMatchObject({ subtype: 'error', isError: true, apiErrorStatus: 429 });
    const limit = r.events.find((e) => e.type === 'rate-limit') as Extract<AgentEvent, { type: 'rate-limit' }>;
    expect(limit.message).toMatch(/^Antigravity: Individual quota reached./);
    const ms = ((165 * 60 + 17) * 60 + 45) * 1000;
    expect(limit.resetAt).toBeGreaterThanOrEqual(before + ms);
    expect(limit.resetAt).toBeLessThanOrEqual(Date.now() + ms);
    // The notice is not repeated as the agent's own text.
    expect(r.events.some((e) => e.type === 'assistant-text' && /quota/.test(e.text))).toBe(false);
    const init = r.events.find((e) => e.type === 'init') as Extract<AgentEvent, { type: 'init' }>;
    expect(init.planName).toBe('Antigravity Starter Quota');
  });

  it('ends the turns agy starts on its own and reports its background subagents done when it wakes', async () => {
    const r = await start('wake', { settleMs: 150 });
    const first = await r.turn();
    expect(first).toMatchObject({ isError: true, apiErrorStatus: 429 });
    const uses = r.events.filter((e) => e.type === 'tool-use' && e.name === 'invoke_subagent') as Array<Extract<AgentEvent, { type: 'tool-use' }>>;
    expect(uses.map((u) => (u.input as { Role: string }).Role)).toEqual(['Desktop Main Security Auditor', expect.any(String), expect.any(String)]);
    // invoke_subagent returns at once with no output: the subagents run in the background.
    expect(r.events.filter((e) => e.type === 'tool-result' && uses.some((u) => u.toolUseId === e.toolUseId)).map((e) => (e as { content: string }).content)).toEqual(['', '', '']);
    expect(r.events.some((e) => e.type === 'assistant-text' && e.text.startsWith('I am auditing the codebase'))).toBe(true);
    // agy then sends its notice twice more with no prompt open: a turn of its own, ended after it went quiet.
    const second = await r.turn();
    expect(second).toMatchObject({ isError: true, apiErrorStatus: 429 });
    const tasks = r.events.filter((e) => e.type === 'subagent-task') as Array<Extract<AgentEvent, { type: 'subagent-task' }>>;
    expect(tasks.map((t) => [t.toolUseId, t.status, t.phase])).toEqual(uses.map((u) => [u.toolUseId, 'completed', 'notification']));
    // The subagents are reported done before the woken turn's own events.
    const firstTask = r.events.indexOf(tasks[0]!);
    expect(r.events.slice(firstTask).filter((e) => e.type === 'rate-limit')).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'result')).toHaveLength(2);
  });

  it('a message from the user ends a turn agy started itself before its own turn starts', async () => {
    // A long settle time: the user's message, not the timer, ends the woken turn.
    const r = await start('wake', { settleMs: 60_000 });
    await r.turn();
    // Wait for the notices agy sent after the turn (partials of the woken turn).
    for (let i = 0; i < 100 && !r.events.some((e) => e.type === 'subagent-task'); i++) await new Promise((res) => setTimeout(res, 20));
    expect(r.events.some((e) => e.type === 'subagent-task')).toBe(true);
    const results = () => r.events.filter((e) => e.type === 'result').length;
    expect(results()).toBe(1);
    const before = r.events.length;
    r.handle.send({ kind: 'text', text: 'Carry on' });
    // The user's message takes the woken turn over: no result for it (the supervisor has already marked the
    // user's turn running, so a result would settle that turn), only the user's own turn's result.
    for (let i = 0; i < 100 && results() < 2; i++) await new Promise((res) => setTimeout(res, 20));
    await new Promise((res) => setTimeout(res, 100));
    const after = r.events.slice(before);
    expect(after.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(after.some((e) => e.type === 'rate-limit')).toBe(false);
    expect(results()).toBe(2);
    const userText = sent(r.log).filter((m) => m.method === 'session/prompt').map((m) => (m.params!.prompt as { text: string }[])[0]!.text);
    expect(userText).toEqual(['Do it', 'Carry on']);
  });

  it('an update that is not work (session_info_update after the turn) starts no turn', async () => {
    const r = await start('quota', { settleMs: 50 });
    await r.turn();
    r.handle.send({ kind: 'text', text: '/usage' });
    await r.turn();
    // real-quota.jsonl ends with a session_info_update (agy's title) after the second prompt's response.
    await new Promise((res) => setTimeout(res, 300));
    expect(r.events.filter((e) => e.type === 'result')).toHaveLength(2);
  });
});
