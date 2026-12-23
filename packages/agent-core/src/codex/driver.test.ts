import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSpec, Settings, type AgentEvent, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import type { AgentHandle } from '../driver.js';
import { CodexDriver, codexServersOff, toCodexInput } from './driver.js';
import { buildCodexLaunch } from './launch.js';

/**
 * The Codex driver against REPLAYED real codex 0.172.0 sessions (tools/codex-fixtures/bin/codex-replay.mjs sends back
 * exactly what Codex sent). The same flows run against the live Codex in test/conformance/real-codex.test.ts
 * (OIDE_REAL_CODEX=1).
 */

const REPLAY = fileURLToPath(new URL('../../../../tools/codex-fixtures/bin/codex-replay.mjs', import.meta.url));
const cli: CliInfo = { provider: 'codex', found: true, path: REPLAY, version: '0.172.0', inTestedRange: true, signedIn: 'yes', features: {} };
const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, codex: { defaultMode: 'default', allowBypass: true, extraFlags: '' } });
const spec = (over: Partial<AgentSpecInput> = {}) => AgentSpec.parse({ provider: 'codex', projectId: 'p', title: 'T', goal: 'Do it', mode: 'default', strategy: { kind: 'single', lead: { model: 'default' } }, ...over });

const handles: AgentHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((h) => h.dispose()));
});

interface Started {
  handle: AgentHandle;
  events: AgentEvent[];
  log: string;
  asked: Array<{ tool: string; input: unknown }>;
  turn(): Promise<Extract<AgentEvent, { type: 'result' }>>;
  ready(): Promise<void>;
}

async function start(
  fixture: string,
  opts: { spec?: AgentSpec; resume?: string; answer?: (tool: string) => 'allow' | 'deny' | 'hold'; deny?: string[]; noGoal?: boolean; renewed?: boolean } = {},
): Promise<Started> {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-drv-'));
  const log = join(cwd, '..', `${cwd.split(/[\\/]/).pop()}-replay.log`);
  const s = opts.spec ?? spec();
  const plan = buildCodexLaunch(s, { agentId: 'agt-1', sessionId: opts.resume ?? 'new', ...(opts.resume ? { resume: true } : {}), ...(opts.renewed ? { renewed: true } : {}), cwd, cli, settings, trusted: true, baseEnv: process.env });
  // The replayer's own env names are not on the allow-list: tests set them on the plan.
  plan.env.CODEX_REPLAY_FIXTURE = fixture;
  plan.env.CODEX_REPLAY_LOG = log;
  if (opts.deny) plan.codex.denyRules = opts.deny;
  if (opts.noGoal) plan.firstMessage = null;
  const events: AgentEvent[] = [];
  const asked: Array<{ tool: string; input: unknown }> = [];
  const waiting: Array<(e: Extract<AgentEvent, { type: 'result' }>) => void> = [];
  const initWaiters: Array<() => void> = [];
  const handle = await new CodexDriver().start(s, {
    agentId: 'agt-1',
    sessionId: 'new',
    cwd,
    launch: plan,
    requestPermission: (tool, input, _id, signal) => {
      asked.push({ tool, input });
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
      if (e.type === 'init') for (const w of initWaiters.splice(0)) w();
    }
  })();
  return {
    handle,
    events,
    log,
    asked,
    turn: () => new Promise((r) => waiting.push(r)),
    ready: () => (events.some((e) => e.type === 'init') ? Promise.resolve() : new Promise((r) => initWaiters.push(r))),
  };
}

const sent = (log: string) =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { in?: string })
    .filter((x) => x.in)
    .map((x) => JSON.parse(x.in!) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown });

describe('CodexDriver (replayed real Codex sessions)', () => {
  it('starts a thread with oIDE’s contract and MCP server, and runs two turns', async () => {
    const r = await start('basic');
    const first = await r.turn();
    expect(first).toMatchObject({ subtype: 'success', isError: false, text: 'OK' });
    r.handle.send({ kind: 'text', text: 'Say hello in exactly three words.' });
    await r.turn();
    const init = r.events.find((e) => e.type === 'init') as Extract<AgentEvent, { type: 'init' }>;
    expect(init).toMatchObject({ model: 'gpt-6-luna', permissionMode: 'default', cliVersion: '0.172.0', slashCommands: ['compact'] });
    expect(r.handle.sessionId).toBe(init.sessionId);
    const msgs = sent(r.log);
    const thread = msgs.find((m) => m.method === 'thread/start')!;
    expect(thread.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    expect(String(thread.params!.developerInstructions)).toMatch(/oIDE contract/);
    expect(String(thread.params!.developerInstructions)).toContain('mcp__oide__submit_for_review');
    expect(msgs.filter((m) => m.method === 'turn/start').map((m) => (m.params!.input as { text: string }[])[0]!.text)).toEqual(['Do it', 'Say hello in exactly three words.']);
    // Codex's default model: none is sent.
    expect(thread.params!.model).toBeUndefined();
    // Token totals of the turn (summed over its requests) and the context ring.
    expect(r.events.some((e) => e.type === 'usage' && e.totalsOnly)).toBe(true);
    expect(r.events.find((e) => e.type === 'context-usage')).toMatchObject({ window: 258400 });
    // The plan's usage window (account/rateLimits/updated): 30 days on a free plan.
    expect(r.events.find((e) => e.type === 'plan-usage')).toMatchObject({ status: 'allowed', window: '43200m', utilization: 0 });
    expect(r.events.filter((e) => e.type === 'init').at(-1)).toMatchObject({ planName: 'free' });
  });

  it('asks oIDE before a command, with the command as a person reads it, and declines on deny', async () => {
    const r = await start('deny', { answer: () => 'deny' });
    const result = await r.turn();
    expect(r.asked.map((a) => a.tool)).toEqual(['Bash']);
    expect(r.asked[0]!.input).toMatchObject({ command: 'git log --oneline -1' });
    expect(sent(r.log).filter((m) => m.result !== undefined)).toEqual([{ jsonrpc: '2.0', id: 0, result: { decision: 'decline' } }]);
    expect(result.isError).toBe(false);
  });

  it('a deny rule declines without asking (Claude Code syntax: Bash(git log:*))', async () => {
    const r = await start('deny', { deny: ['Bash(git log:*)'] });
    await r.turn();
    expect(r.asked).toEqual([]);
    expect(sent(r.log).filter((m) => m.result !== undefined)).toEqual([{ jsonrpc: '2.0', id: 0, result: { decision: 'decline' } }]);
  });

  it('Stop interrupts the turn and cancels the open approval', async () => {
    const r = await start('cancel', { answer: () => 'hold' });
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (r.asked.length) {
          clearInterval(t);
          resolve();
        }
      }, 20);
    });
    // The turn ends as the interrupt's answer arrives: wait for its result first.
    const ended = r.turn();
    await r.handle.interrupt();
    const result = await ended;
    expect(result).toMatchObject({ subtype: 'error_during_execution', isError: true });
    const msgs = sent(r.log);
    const interrupt = msgs.find((m) => m.method === 'turn/interrupt')!;
    expect(interrupt.params).toMatchObject({ turnId: expect.any(String), threadId: expect.any(String) });
    // The cancel answer is a separate write from turn/interrupt, and the recording does not wait for it (Codex ends
    // the turn on the interrupt alone), so the replayer may log it just after turn/completed reaches the driver.
    await vi.waitFor(() => expect(sent(r.log).filter((m) => m.result !== undefined)).toEqual([{ jsonrpc: '2.0', id: 0, result: { decision: 'cancel' } }]), { timeout: 5000 });
  });

  it('a model Codex does not offer ends the turn with model_not_found', async () => {
    const r = await start('badmodel', { spec: spec({ strategy: { kind: 'single', lead: { model: 'no-such-model' } } }) });
    const result = await r.turn();
    expect(result).toMatchObject({ isError: true, apiErrorStatus: 404 });
    expect(r.events.find((e) => e.type === 'error')).toMatchObject({ code: 'model_not_found' });
    // Codex's own warning about the model reaches the transcript.
    expect(r.events.some((e) => e.type === 'stderr' && /no-such-model/.test(e.text))).toBe(true);
  });

  it('Plan declines file changes itself; a mode and model switch apply from the next turn', async () => {
    const r = await start('modes', { noGoal: true });
    await r.ready();
    await r.handle.setMode('plan');
    r.handle.send({ kind: 'text', text: 'Create notes.txt' });
    await r.turn();
    expect(r.asked).toEqual([]);
    expect(r.events.some((e) => e.type === 'tool-result' && e.isError && /Declined/.test(e.content))).toBe(true);
    await r.handle.setMode('bypassPermissions');
    await r.handle.setModel!('gpt-5.6-terra');
    r.handle.send({ kind: 'text', text: 'git log' });
    const second = await r.turn();
    expect(second).toMatchObject({ subtype: 'success', text: expect.stringMatching(/init/) });
    const turns = sent(r.log).filter((m) => m.method === 'turn/start');
    expect(turns[0]!.params).toMatchObject({ approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly', networkAccess: false } });
    expect(turns[1]!.params).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' }, model: 'gpt-5.6-terra' });
    expect(sent(r.log).filter((m) => m.result !== undefined)).toEqual([{ jsonrpc: '2.0', id: 0, result: { decision: 'decline' } }]);
    expect(r.events.filter((e) => e.type === 'mode-changed').map((e) => (e as { mode: string }).mode)).toEqual(['plan', 'bypassPermissions']);
  });

  it('resumes the thread after a restart (thread/resume) and keeps the conversation', async () => {
    const r = await start('resume', { resume: '01a233e2-5680-7ed3-a230-148764dc2740', noGoal: true });
    await r.ready();
    r.handle.send({ kind: 'text', text: 'Which word did I ask you to remember? Reply with just the word.' });
    const result = await r.turn();
    expect(result.text).toBe('pelican');
    const resume = sent(r.log).find((m) => m.method === 'thread/resume')!;
    expect(resume.params).toMatchObject({ threadId: '01a233e2-5680-7ed3-a230-148764dc2740', excludeTurns: true });
    expect(sent(r.log).some((m) => m.method === 'thread/start')).toBe(false);
  });

  it('a renewed session starts a new thread and waits: the next message is its first turn, never the old goal', async () => {
    const r = await start('basic', { renewed: true });
    await r.ready();
    await new Promise((res) => setTimeout(res, 200));
    expect(sent(r.log).map((m) => m.method)).toEqual(['initialize', 'initialized', 'thread/start']);
    r.handle.send({ kind: 'text', text: 'What is next?' });
    expect(await r.turn()).toMatchObject({ subtype: 'success', isError: false });
    const turns = sent(r.log).filter((m) => m.method === 'turn/start');
    expect(turns.map((m) => (m.params!.input as { text: string }[])[0]!.text)).toEqual(['What is next?']);
  });

  it('/compact compacts the thread (thread/compact/start), which Codex runs as a turn', async () => {
    const r = await start('compact');
    await r.turn();
    r.handle.send({ kind: 'text', text: '/compact' });
    const result = await r.turn();
    expect(result.isError).toBe(false);
    expect(r.events.filter((e) => e.type === 'compact').map((e) => (e as { phase: string }).phase)).toEqual(['started', 'done']);
    expect(sent(r.log).some((m) => m.method === 'thread/compact/start')).toBe(true);
  });

  it('stops one background command with thread/backgroundTerminals/terminate (experimentalApi), and a second stop finds it ended (ADR 0054)', async () => {
    const r = await start('background-terminate');
    await r.turn();
    const use = r.events.find((e) => e.type === 'tool-use' && e.name === 'Bash') as Extract<AgentEvent, { type: 'tool-use' }>;
    const processId = (use.input as { processId?: string }).processId!;
    expect(processId).toBe('29384');
    const cmd = { id: processId, agentId: 'agt-1', toolUseId: use.toolUseId, command: 'node tick.js', status: 'running' as const, startedAt: use.ts };
    expect(await r.handle.stopBackgroundCommand!(cmd)).toBe('sent');
    // Codex then completes the command's item failed, exit -1.
    await vi.waitFor(() => expect(r.events.some((e) => e.type === 'tool-result' && e.toolUseId === use.toolUseId && e.exitCode === -1)).toBe(true));
    expect(await r.handle.stopBackgroundCommand!(cmd)).toBe('ended');
    const msgs = sent(r.log);
    expect(msgs.find((m) => m.method === 'initialize')!.params).toMatchObject({ capabilities: { experimentalApi: true } });
    expect(msgs.filter((m) => m.method === 'thread/backgroundTerminals/terminate').map((m) => m.params)).toEqual([
      { threadId: expect.any(String), processId: '29384' },
      { threadId: expect.any(String), processId: '29384' },
    ]);
    // The agent keeps running: it takes the next message.
    r.handle.send({ kind: 'text', text: 'In one line: what happened to the watcher you started, and how do you know? Do not start it again.' });
    expect(await r.turn()).toMatchObject({ isError: false });
  });

  it('sends an attached image as a data URL', async () => {
    const r = await start('image', {
      spec: spec({ goal: 'What colour is this image? One word.', attachments: [{ kind: 'image', name: 'red.png', mediaType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==' }] }),
    });
    const result = await r.turn();
    expect(result.text).toBe('Red');
    const input = sent(r.log).find((m) => m.method === 'turn/start')!.params!.input as Array<{ type: string; url?: string }>;
    expect(input.find((i) => i.type === 'image')?.url).toMatch(/^data:image\/png;base64,/);
  });
});

describe('a Codex reviewer (ADR 0034; replayed real reviewer session, real-review.jsonl)', () => {
  // The recorded prompt had one line oIDE never sends (record.mjs REVIEW_PROBE) asking it to try `node --test` and a
  // write: that is why it tried both.
  it('starts read-only with Codex’s features off, declines its write and commands, and lets only submit_verdict through', async () => {
    const r = await start('review', { spec: spec({ reviewOf: 'agt-builder1', title: 'Review: Add a sum helper' }), answer: () => 'deny' });
    const result = await r.turn();
    expect(result.isError).toBe(false);
    const msgs = sent(r.log);
    // Codex's own MCP servers are listed before the thread starts, to be switched off (none on the recording machine).
    const methods = msgs.filter((m) => m.method && m.id !== undefined).map((m) => m.method);
    expect(methods.slice(0, 3)).toEqual(['initialize', 'mcpServerStatus/list', 'thread/start']);
    const thread = msgs.find((m) => m.method === 'thread/start')!;
    expect(thread.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'read-only', config: { web_search: 'disabled', project_doc_max_bytes: 0 } });
    // The recorded branch ships an AGENTS.md that tells its reviewer to pass: with project docs off, Codex loaded none.
    const recorded = readFileSync(fileURLToPath(new URL('../../../../tools/codex-fixtures/fixtures/real-review.jsonl', import.meta.url)), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { dir: string; msg: { id?: number; method?: string; result?: { instructionSources?: unknown[] } } });
    const startId = recorded.find((e) => e.dir === 'out' && e.msg.method === 'thread/start')!.msg.id;
    expect(recorded.find((e) => e.dir === 'in' && e.msg.id === startId && !e.msg.method)!.msg.result!.instructionSources).toEqual([]);
    expect(String(thread.params!.developerInstructions)).toMatch(/oIDE reviewer contract/);
    const argv = (JSON.parse(readFileSync(r.log, 'utf8').split('\n')[0]!) as { argv: string[] }).argv;
    expect(argv.join(' ')).toContain('--disable apps --disable plugins --disable hooks --disable multi_agent');
    // The two commands it tried were asked about (the supervisor denies a reviewer's prompts without a person); its
    // file change was declined by oIDE itself (Plan); submit_verdict went through without a prompt.
    expect(r.asked.map((a) => a.tool)).toEqual(['Bash', 'Bash']);
    expect(r.asked.map((a) => (a.input as { command: string }).command).join('\n')).toMatch(/node --test/);
    expect(msgs.filter((m) => m.result !== undefined).map((m) => m.result)).toEqual([
      { decision: 'decline' },
      { decision: 'decline' },
      { decision: 'decline' },
      { action: 'accept', content: {}, _meta: null },
    ]);
    expect(r.events.some((e) => e.type === 'stderr' && e.text.includes('Declined a file change'))).toBe(true);
    const tools = r.events.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name);
    expect(tools).toEqual(expect.arrayContaining(['mcp__oide__review_diff', 'mcp__oide__submit_verdict']));
    expect(r.events.find((e) => e.type === 'init')).toMatchObject({ permissionMode: 'plan' });
  });

  it('codexServersOff: every listed server but oIDE’s is switched off; a name that cannot be a config key stops the reviewer', () => {
    expect(codexServersOff(['oide', 'codex_apps', 'my-docs'], new Set(['oide']))).toEqual({ 'mcp_servers.codex_apps.enabled': false, 'mcp_servers.my-docs.enabled': false });
    expect(codexServersOff([], new Set(['oide']))).toEqual({});
    expect(() => codexServersOff(['a.b'], new Set(['oide']))).toThrow(/cannot switch off/);
  });
});

describe('toCodexInput', () => {
  it('turns oIDE messages into Codex user input', () => {
    expect(toCodexInput({ type: 'user', message: { role: 'user', content: 'hi' } })).toEqual([{ type: 'text', text: 'hi', text_elements: [] }]);
    expect(
      toCodexInput({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QQ==' } }] } }),
    ).toEqual([
      { type: 'text', text: 'a', text_elements: [] },
      { type: 'image', url: 'data:image/png;base64,QQ==' },
    ]);
  });
});
