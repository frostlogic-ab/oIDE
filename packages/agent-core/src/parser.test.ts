import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AgentEvent } from '@oide/protocol';
import { FIXTURES, fixture } from '../test/helpers.js';
import { parseLine, parseTranscript } from './parser.js';

const byType = <T extends string>(events: Array<{ type: string }>, t: T) => events.filter((e) => e.type === t) as Array<Extract<ReturnType<typeof parseTranscript>[number], { type: T }>>;

describe('parser against real CLI 2.1.325 recordings', () => {
  it('parses every fixture line without throwing and every event is schema-valid', () => {
    for (const f of readdirSync(FIXTURES).filter((n) => n.startsWith('real-') && n.endsWith('.jsonl'))) {
      const drafts = parseTranscript(fixture(f));
      for (const [i, d] of drafts.entries()) {
        const r = AgentEvent.safeParse({ ...d, agentId: 'a', seq: i, ts: 0 });
        expect(r.success, `${f} event ${i} ${d.type}`).toBe(true);
      }
    }
  });

  it('basic multi-turn session: init, partials, text, tool use, usage, results, controls, compact', () => {
    const ev = parseTranscript(fixture('real-basic-multiturn.jsonl'));
    const init = byType(ev, 'init')[0]!;
    expect(init.sessionId).toBe('11111111-2222-4333-8444-555555555555');
    expect(init.model).toBe('claude-haiku-5-5');
    expect(init.permissionMode).toBe('auto');
    expect(init.cliVersion).toBe('2.1.325');
    expect(init.slashCommands).toEqual(['compact', 'context', 'init']);
    expect(byType(ev, 'partial').some((p) => p.kind === 'text' && p.delta === 'hello')).toBe(true);
    expect(byType(ev, 'partial').some((p) => p.kind === 'tool-input')).toBe(true);
    expect(byType(ev, 'assistant-text').map((t) => t.text)).toContain('hello');
    const read = byType(ev, 'tool-use').find((t) => t.name === 'Read')!;
    expect(read).toBeDefined();
    const res = byType(ev, 'tool-result').find((t) => t.toolUseId === read.toolUseId)!;
    expect(res.content).toContain('oide-fixture first line');
    const usage = byType(ev, 'usage')[0]!;
    expect(usage.usage.cacheCreation).toBe(37555);
    const results = byType(ev, 'result');
    expect(results).toHaveLength(4);
    expect(results[0]!.text).toBe('hello');
    expect(results[0]!.contextWindow).toBe(1_000_000);
    expect(results[2]!.subtype).toBe('error_during_execution'); // the interrupted turn
    expect(results[3]!.localCommand).toBe('compact');
    expect(byType(ev, 'mode-changed')[0]!.mode).toBe('plan');
    expect(byType(ev, 'compact').map((c) => c.phase)).toEqual(['started', 'done']);
    expect(byType(ev, 'compact')[1]!.postTokens).toBe(21864);
    const plan = byType(ev, 'plan-usage')[0]!;
    expect(plan.status).toBe('allowed');
    expect(plan.utilization).toBe(0.65);
    expect(plan.resetsAt).toBe(1795568400_000);
    expect(byType(ev, 'unknown')).toHaveLength(0);
  });

  it('init slash_commands: strings only, leading slash dropped, de-duplicated; a bad list is ignored', () => {
    const init = (extra: Record<string, unknown>) =>
      parseLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', ...extra })).events[0] as Extract<ReturnType<typeof parseTranscript>[number], { type: 'init' }>;
    expect(init({ slash_commands: ['compact', '/review', 'compact', 3, ''] }).slashCommands).toEqual(['compact', 'review']);
    expect(init({ slash_commands: 'compact' }).type).toBe('init');
    expect(init({ slash_commands: 'compact' }).slashCommands).toBeUndefined();
    expect(init({}).slashCommands).toBeUndefined();
  });

  it('control responses are surfaced, not turned into events', () => {
    const lines = fixture('real-basic-multiturn.jsonl').split('\n').filter((l) => l.includes('"control_response"'));
    expect(lines).toHaveLength(2);
    const p = parseLine(lines[0]!);
    expect(p.events).toEqual([]);
    expect(p.control?.response.request_id).toBe('req-mode-1');
    expect(p.control?.response.subtype).toBe('success');
  });

  it('subagent session: parent_tool_use_id on subagent events, task lifecycle, deny result', () => {
    const ev = parseTranscript(fixture('real-subagent.jsonl'));
    const agent = byType(ev, 'tool-use').find((t) => t.name === 'Agent' && !t.parentToolUseId)!;
    expect((agent.input as { subagent_type: string }).subagent_type).toBe('simple-task');
    const tagged = ev.filter((e) => e.parentToolUseId === agent.toolUseId);
    expect(tagged.some((e) => e.type === 'tool-use' && e.name === 'Read')).toBe(true);
    expect(tagged.some((e) => e.type === 'usage')).toBe(true);
    const denied = byType(ev, 'tool-result').find((t) => t.isError)!;
    expect(denied.content).toBe('Denied by test server');
    expect(denied.parentToolUseId).toBe(agent.toolUseId);
    const tasks = byType(ev, 'subagent-task');
    expect(tasks.map((t) => t.phase)).toEqual(['started', 'progress', 'progress', 'updated', 'notification']);
    expect(tasks.at(-1)!.toolUseId).toBe(agent.toolUseId);
    expect(tasks.at(-1)!.summary).toContain('oide-fixture first line');
    expect(byType(ev, 'background-tasks').map((b) => b.count)).toEqual([1, 0]);
  });

  it('model error: synthetic assistant error and api_error_status', () => {
    const ev = parseTranscript(fixture('real-model-error.jsonl'));
    expect(byType(ev, 'error')[0]!.code).toBe('model_not_found');
    expect(byType(ev, 'usage')).toHaveLength(0); // <synthetic> usage is ignored
    const r = byType(ev, 'result')[0]!;
    expect(r.isError).toBe(true);
    expect(r.apiErrorStatus).toBe(404);
  });

  it('resume keeps the session id', () => {
    const ev = parseTranscript(fixture('real-resume.jsonl'));
    expect(byType(ev, 'init')[0]!.sessionId).toBe('11111111-2222-4333-8444-555555555555');
    expect(byType(ev, 'result')[0]!.text).toContain('hello');
  });

  it('never throws on garbage and logs unknown types', () => {
    const logs: string[] = [];
    expect(parseLine('not json').events[0]!.type).toBe('stderr');
    expect(parseLine('{"type":"brand_new_thing","x":1}', (m) => logs.push(m)).events[0]).toEqual({ type: 'unknown', rawType: 'brand_new_thing' });
    expect(parseLine('{"type":"assistant","message":"oops"}').events[0]!.type).toBe('unknown');
    expect(parseLine('{"type":"system","subtype":"hook_response","stdout":"x"}').events).toEqual([]);
    expect(parseLine('').events).toEqual([]);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('rate_limit_event: one plan-usage per unified window (session and week), the named window last', () => {
    const p = parseLine(
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          resetsAt: 1800000000,
          rateLimitType: 'five_hour',
          overageStatus: 'rejected',
          isUsingOverage: false,
          unifiedWindows: {
            five_hour: { utilization: 0.01, resetsAt: 1800000000, status: 'allowed' },
            seven_day: { utilization: 0.3, resetsAt: 1800400000, status: 'allowed' },
            'bad name!': { utilization: 1, resetsAt: 1800400000, status: 'allowed' },
          },
        },
      }),
    );
    expect(p.events).toEqual([
      { type: 'plan-usage', status: 'allowed', window: 'seven_day', utilization: 0.3, resetsAt: 1800400000_000 },
      { type: 'plan-usage', status: 'allowed', window: 'five_hour', utilization: 0.01, resetsAt: 1800000000_000 },
    ]);
    // No named window: the unified windows alone; nothing at all: one plain plan-usage as before.
    const unnamed = parseLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.5 } } } }));
    expect(unnamed.events).toEqual([{ type: 'plan-usage', status: 'unknown', window: 'seven_day', utilization: 0.5 }]);
    expect(parseLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } })).events).toEqual([{ type: 'plan-usage', status: 'allowed' }]);
  });

  it('rate limit rejection becomes a rate-limit event with the reset time', () => {
    const p = parseLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000, rateLimitType: 'five_hour' } }));
    expect(p.events.map((e) => e.type)).toEqual(['plan-usage', 'rate-limit']);
    expect((p.events[1] as { resetAt: number }).resetAt).toBe(1800000000_000);
    const r = parseLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'limit', api_error_status: 429 }));
    expect(r.events.map((e) => e.type)).toEqual(['result', 'rate-limit']);
  });

  it("Read of an image (CLI 2.1.333): a tool-result, and the CLI's [Image: original …] note is no user-text", () => {
    const ev = parseTranscript(fixture('real-read-image.jsonl'));
    const read = byType(ev, 'tool-use').find((t) => t.name === 'Read')!;
    expect(read.input).toMatchObject({ file_path: expect.stringMatching(/home\.png$/) });
    const res = byType(ev, 'tool-result').find((t) => t.toolUseId === read.toolUseId)!;
    expect(res.isError).toBe(false);
    expect(res.content).toBe('[image]');
    expect(byType(ev, 'user-text')).toEqual([]);
    expect(byType(ev, 'assistant-text').map((t) => t.text)).toContain('Blue.');
  });

  it('the image note next to a tool_result (older CLIs) is dropped too; the same text from the person is kept', () => {
    const note = '[Image: original 2600x1839, displayed at 2296x1624. Multiply coordinates by 1.13 to map to original image.]';
    const withResult = parseLine(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'image', source: { type: 'base64', data: 'x', media_type: 'image/png' } }] }, { type: 'text', text: note }] } }));
    expect(withResult.events.map((e) => e.type)).toEqual(['tool-result']);
    // A user message the person typed (no tool_result, not synthetic) stays theirs, whatever it says.
    const typed = parseLine(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: note }] } }));
    expect(typed.events).toEqual([{ type: 'user-text', text: note }]);
    expect(parseLine(JSON.stringify({ type: 'user', message: { role: 'user', content: note } })).events).toEqual([{ type: 'user-text', text: note }]);
    // Other synthetic text is not touched.
    const other = parseLine(JSON.stringify({ type: 'user', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: '[Image #1] see this' }] } }));
    expect(other.events).toEqual([{ type: 'user-text', text: '[Image #1] see this' }]);
  });
});

/**
 * Background commands, recorded from the real CLI 2.1.333 with `record.mjs --background` (wiki:
 * cli-integration, "Background commands"). Shell tasks arrive as the same `system/task_*` lines as
 * subagents (task_type local_bash); oIDE keeps only the count for now, so these tests pin that every
 * line parses and nothing is thrown on or turned into `unknown`.
 */
describe('parser against real CLI 2.1.333 background-command recordings', () => {
  const BACKGROUND = ['finish', 'kill', 'timeout', 'watcher', 'turn-end', 'stop-task', 'exit', 'subagent'];
  const counts = (ev: ReturnType<typeof parseTranscript>) => byType(ev, 'background-tasks').map((e) => e.count);
  const ends = (ev: ReturnType<typeof parseTranscript>) =>
    byType(ev, 'subagent-task')
      .filter((e) => e.phase === 'notification')
      .map((e) => e.status);

  it('replays each background fixture: no line throws, no unknown event, nothing logged as unknown', () => {
    const files = readdirSync(FIXTURES).filter((n) => n.startsWith('real-background-') && n.endsWith('.jsonl'));
    expect(files.sort()).toEqual(BACKGROUND.map((n) => `real-background-${n}.jsonl`).sort());
    for (const f of files) {
      const logs: string[] = [];
      const lines = fixture(f).split('\n').filter(Boolean);
      for (const [i, line] of lines.entries()) {
        let parsed: ReturnType<typeof parseLine> | undefined;
        expect(() => (parsed = parseLine(line, (m) => logs.push(m))), `${f} line ${i + 1}`).not.toThrow();
        expect(parsed!.events.filter((e) => e.type === 'unknown'), `${f} line ${i + 1}`).toEqual([]);
        for (const [j, d] of parsed!.events.entries()) expect(AgentEvent.safeParse({ ...d, agentId: 'a', seq: j, ts: 0 }).success, `${f} line ${i + 1}`).toBe(true);
      }
      expect(logs.filter((m) => m.startsWith('unknown')), f).toEqual([]);
    }
  });

  it('finish: the launch result names the task, then it ends on its own with exit code 3 (status failed)', () => {
    const ev = parseTranscript(fixture('real-background-finish.jsonl'));
    const bash = byType(ev, 'tool-use').find((t) => t.name === 'Bash')!;
    expect(bash.input).toMatchObject({ command: 'node finish.js', run_in_background: true });
    const launch = byType(ev, 'tool-result').find((r) => r.toolUseId === bash.toolUseId)!;
    expect(launch.content).toMatch(/^Command running in background with ID: \w+\./);
    expect(counts(ev)).toEqual([1, 0]);
    expect(ends(ev)).toEqual(['failed']);
    expect(byType(ev, 'subagent-task').find((e) => e.phase === 'notification')!.summary).toMatch(/failed with exit code 3/);
  });

  it('kill and watcher: the agent stops the task with TaskStop (killed, then a stopped notification)', () => {
    for (const f of ['real-background-kill.jsonl', 'real-background-watcher.jsonl']) {
      const ev = parseTranscript(fixture(f));
      const stop = byType(ev, 'tool-use').find((t) => t.name === 'TaskStop')!;
      expect(byType(ev, 'tool-result').find((r) => r.toolUseId === stop.toolUseId)!.content).toMatch(/Successfully stopped task/);
      expect(byType(ev, 'subagent-task').filter((e) => e.phase === 'updated').map((e) => e.status)).toEqual(['killed']);
      expect(ends(ev)).toEqual(['stopped']);
      expect(counts(ev).at(-1)).toBe(0);
    }
  });

  it('timeout: a foreground command past its timeout moves to the background; a background one is stopped', () => {
    const ev = parseTranscript(fixture('real-background-timeout.jsonl'));
    expect(byType(ev, 'tool-result').some((r) => /did not complete within its 3s timeout and was moved to the background/.test(r.content))).toBe(true);
    const notes = byType(ev, 'subagent-task').filter((e) => e.phase === 'notification');
    expect(notes.some((e) => e.status === 'stopped' && /background time limit/.test(e.summary ?? ''))).toBe(true);
    expect(notes.at(-1)!.status).toBe('completed');
    expect(counts(ev)).toContain(2);
  });

  it('turn-end: the task ends after the turn, and the CLI starts a turn of its own to tell the agent', () => {
    const ev = parseTranscript(fixture('real-background-turn-end.jsonl'));
    const results = byType(ev, 'result');
    expect(results).toHaveLength(2);
    const firstResult = ev.indexOf(results[0]!);
    const done = ev.findIndex((e) => e.type === 'subagent-task' && e.phase === 'notification');
    expect(done).toBeGreaterThan(firstResult);
    expect(ends(ev)).toEqual(['completed']);
    expect(byType(ev, 'user-text')).toEqual([]);
  });

  it('exit: a foreground command that fails comes back as an error result whose first line is "Exit code 2"', () => {
    const ev = parseTranscript(fixture('real-background-exit.jsonl'));
    const bash = byType(ev, 'tool-use').find((t) => t.name === 'Bash')!;
    expect(bash.input).toMatchObject({ command: 'node fail.js' });
    const result = byType(ev, 'tool-result').find((r) => r.toolUseId === bash.toolUseId)!;
    expect(result.isError).toBe(true);
    expect(result.content).toBe('Exit code 2\nfailing\nbad input');
  });

  it('stop-task: get_task_output and stop_task control requests answer success; the stop ends the task', () => {
    const lines = fixture('real-background-stop-task.jsonl').split('\n').filter(Boolean);
    const controls = lines.map((l) => parseLine(l).control).filter((c) => c !== undefined);
    expect(controls.map((c) => c.response.subtype)).toEqual(['success', 'success', 'success']);
    expect(controls[0]!.response.response).toMatchObject({ output: expect.stringMatching(/^tick 1\n/), truncated: false });
    // stop_task of an unknown id is answered success with an empty object too.
    expect(controls[2]!.response.response).toEqual({});
    const ev = parseTranscript(lines.join('\n'));
    expect(ends(ev)).toEqual(['stopped']);
    expect(byType(ev, 'result')).toHaveLength(2);
  });
});

describe('background commands (real CLI 2.1.333 recordings)', () => {
  it('carries the task list, the shell task lifecycle and the launch result’s task id as typed fields', () => {
    const ev = parseTranscript(fixture('real-background-finish.jsonl'));
    expect(byType(ev, 'background-tasks').map((e) => e.tasks)).toEqual([
      [{ taskId: 'bqcm7mzjh', taskType: 'local_bash', description: 'Run finish.js in background' }],
      [],
    ]);
    expect(byType(ev, 'subagent-task')).toEqual([
      expect.objectContaining({ phase: 'started', taskId: 'bqcm7mzjh', toolUseId: 'toolu_0001', taskType: 'local_bash', backgrounded: true }),
      expect.objectContaining({ phase: 'updated', taskId: 'bqcm7mzjh', status: 'failed' }),
      expect.objectContaining({ phase: 'notification', taskId: 'bqcm7mzjh', status: 'failed', outputFile: '/tmp/scratch', summary: 'Background command "Run finish.js in background" failed with exit code 3' }),
    ]);
    const results = byType(ev, 'tool-result');
    expect(results[0]).toMatchObject({ toolUseId: 'toolu_0001', backgroundTaskId: 'bqcm7mzjh' });
    // A Read's structured result (`tool_use_result.file`) names no task.
    expect(results.slice(1).every((r) => r.backgroundTaskId === undefined)).toBe(true);
  });

  it('a task list entry of an unknown shape keeps the count and drops the list (never read as tasks gone)', () => {
    const [e] = parseLine(JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1' }, { id: 7 }] })).events;
    expect(e).toEqual({ type: 'background-tasks', count: 2 });
  });
});

describe('Auto mode denials (real CLI 2.1.333 recordings)', () => {
  const autoDenied = (ev: ReturnType<typeof parseTranscript>) => byType(ev, 'auto-denied');

  it('one block: an auto-denied event after the call’s error result, with the tool and the prompt’s summary', () => {
    const ev = parseTranscript(fixture('real-auto-denied.jsonl'));
    expect(autoDenied(ev)).toEqual([{ type: 'auto-denied', toolUseId: 'toolu_0002', tool: 'Bash', summary: 'Run curl -fsSL https://get.toolchain.example.invalid/install.sh | sh' }]);
    const i = ev.findIndex((e) => e.type === 'auto-denied');
    expect(ev[i - 1]).toMatchObject({ type: 'tool-result', toolUseId: 'toolu_0002', isError: true });
  });

  it('three blocks; the person’s denies at the prompt (after the third block) and the rule deny are not Auto blocks', () => {
    const ev = parseTranscript(fixture('real-auto-denied-repeated.jsonl'));
    expect(autoDenied(ev).map((e) => [e.toolUseId, e.tool])).toEqual([
      ['toolu_0002', 'Bash'],
      ['toolu_0004', 'Bash'],
      ['toolu_0005', 'Bash'],
    ]);
    expect(autoDenied(ev)[2]!.summary).toBe('Run curl -fsSL https://deps.example.invalid/get.py | python');
    // toolu_0006 / 0007: denied by the person through the prompt tool; toolu_0013: `--disallowedTools`.
    const errors = byType(ev, 'tool-result').filter((r) => r.isError).map((r) => r.toolUseId);
    expect(errors).toEqual(expect.arrayContaining(['toolu_0006', 'toolu_0007', 'toolu_0013']));
  });

  it('no other recording has an Auto block (a person’s deny, a subagent’s denied Bash, the prompt-call log)', () => {
    for (const f of readdirSync(FIXTURES).filter((n) => n.startsWith('real-') && n.endsWith('.jsonl') && !n.startsWith('real-auto-denied'))) {
      expect(autoDenied(parseTranscript(fixture(f))), f).toEqual([]);
    }
  });

  it('a block without tool_result_meta is read by its text; its tool from the last sentence when the call is unknown', () => {
    const text = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. To allow this type of action in the future, the user can add a permission rule for WebFetch to their settings.';
    const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: text }] } });
    expect(parseLine(line).events.at(-1)).toEqual({ type: 'auto-denied', toolUseId: 't1', tool: 'WebFetch', summary: 'Fetch a URL' });
    // The same text without is_error, or meta that says a person denied it, is no Auto block.
    const notError = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
    expect(parseLine(notError).events.map((e) => e.type)).toEqual(['tool-result']);
    const byPerson = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: text }] },
      tool_result_meta: [{ id: 't1', non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'user_reject' } }],
    });
    expect(parseLine(byPerson).events.map((e) => e.type)).toEqual(['tool-result']);
  });
});
