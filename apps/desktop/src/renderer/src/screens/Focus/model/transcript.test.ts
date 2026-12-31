import { describe, expect, it } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';
// The real CLI 2.1.333 recording of an image Read, parsed with the app's own parser.
import readImageRecording from '../../../../../../../../tools/fake-claude/fixtures/real-read-image.jsonl?raw';
import exitRecording from '../../../../../../../../tools/fake-claude/fixtures/real-background-exit.jsonl?raw';
import { parseTranscript } from '../../../../../../../../packages/agent-core/src/parser';
import { clockText } from '../../../lib/format';
import { buildRows, captureShotId, eventsFor, isRunningCommand, groupByParent, lineDiff, MCP_INPUT_MAX, readImagePath, reportedSlashCommands, subagentFiles, subagentSteps, toolCommand, toolDiff, toolInputDetail, toolLabel, toolLineLabel, toolMeta, videoTakeOf, type TranscriptRow } from './transcript';

const mk = (drafts: Array<AgentEventDraft>): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'a1', seq: i, ts: 1000 + i }));
const kinds = (rows: TranscriptRow[]) => rows.map((r) => r.kind);

describe('buildRows: event → transcript row mapping', () => {
  it('maps user, assistant and thinking, and hides bookkeeping events', () => {
    const rows = buildRows(
      mk([
        { type: 'init', sessionId: 's', model: 'opus', cwd: '/w', tools: [], mcpServers: [] },
        { type: 'user-text', text: 'Do the thing' },
        { type: 'thinking', text: 'Plan A' },
        { type: 'thinking', text: 'Plan B' },
        { type: 'assistant-text', text: 'On it' },
        { type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 } },
        { type: 'status', status: 'running' },
        { type: 'todos', todos: [] },
        { type: 'plan-usage', status: 'allowed' },
        { type: 'session-renewed', sessionId: 's2', previousSessionId: 's' },
        { type: 'unknown', rawType: 'x' },
      ]),
    );
    expect(kinds(rows)).toEqual(['user', 'thinking', 'assistant']);
    expect(rows[1]).toMatchObject({ kind: 'thinking', text: 'Plan A\n\nPlan B' });
  });

  it('says once when a permission prompt expired, naming what it asked; answered ones and a quit get no line', () => {
    const request = (requestId: string): AgentEventDraft => ({ type: 'permission-request', request: { requestId, agentId: 'a1', toolName: 'Bash', input: { command: 'npm test' }, summary: 'Run npm test', createdAt: 1 } });
    const rows = buildRows(
      mk([
        request('p1'),
        { type: 'permission-resolved', requestId: 'p1', behavior: 'allow' },
        request('p2'),
        { type: 'permission-resolved', requestId: 'p2', behavior: 'deny', reason: 'quit' },
        request('p3'),
        { type: 'permission-resolved', requestId: 'p3', behavior: 'deny', reason: 'expired' },
        // Its request is not in the loaded events.
        { type: 'permission-resolved', requestId: 'p4', behavior: 'deny', reason: 'expired' },
      ]),
    );
    expect(rows).toMatchObject([
      { kind: 'notice', tone: 'warn', text: 'The permission request expired before it was answered: Run npm test' },
      { kind: 'notice', tone: 'warn', text: 'The permission request expired before it was answered.' },
    ]);
  });

  it('keeps oIDE as the origin of a message oIDE wrote (merge conflicts), so it shows as "Sent by oIDE"', () => {
    const rows = buildRows(mk([{ type: 'user-text', text: 'Mine' }, { type: 'user-text', text: '[Sent by oIDE] Merge conflicts: …', origin: 'oide' }]));
    expect(rows.map((r) => (r.kind === 'user' ? r.origin : 'x'))).toEqual([undefined, 'oide']);
  });

  it('groups consecutive tool calls into one card, attaches results by id and merges adjacent Reads', () => {
    const rows = buildRows(
      mk([
        { type: 'tool-use', toolUseId: 'r1', name: 'Read', input: { file_path: 'a.ts' } },
        { type: 'tool-use', toolUseId: 'r2', name: 'Read', input: { file_path: 'b.ts' } },
        { type: 'tool-result', toolUseId: 'r1', isError: false, content: 'A' },
        { type: 'tool-use', toolUseId: 'e1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz' } },
        { type: 'tool-use', toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' } },
        { type: 'tool-result', toolUseId: 'b1', isError: true, content: '2 failed\nmore' },
        { type: 'assistant-text', text: 'done' },
        { type: 'tool-use', toolUseId: 'g1', name: 'Grep', input: { pattern: 'foo' } },
      ]),
    );
    expect(kinds(rows)).toEqual(['tools', 'assistant', 'tools']);
    const card = rows[0] as Extract<TranscriptRow, { kind: 'tools' }>;
    expect(card.lines.map((l) => l.calls.map((c) => c.id))).toEqual([['r1', 'r2'], ['e1'], ['b1']]);
    expect(card.lines[0]!.calls[0]!.result?.content).toBe('A');
    expect(card.lines[2]!.calls[0]!.result).toMatchObject({ isError: true });
    // The card's memo version moves with its latest result.
    expect(card.v).toBe(5);
    expect(toolMeta(card.lines[0]!)).toMatchObject({ text: 'a.ts, b.ts' });
    expect(toolMeta(card.lines[1]!)).toMatchObject({ tone: 'diff', additions: 2, deletions: 1 });
    expect(toolMeta(card.lines[2]!)).toMatchObject({ tone: 'bad', text: '2 failed' });
    expect(toolMeta((rows[2] as Extract<TranscriptRow, { kind: 'tools' }>).lines[0]!)).toMatchObject({ tone: 'running' });
  });

  it('turns Agent/Task calls into subagent cards and absorbs their report', () => {
    const rows = buildRows(
      mk([
        { type: 'tool-use', toolUseId: 'sa-1', name: 'Agent', input: { description: 'Parser tests', prompt: 'Write tests', subagent_type: 'standard-task' } },
        { type: 'tool-use', toolUseId: 'sa-2', name: 'Task', input: { description: 'Docs' } },
        { type: 'tool-result', toolUseId: 'sa-1', isError: false, content: 'All green' },
      ]),
    );
    expect(kinds(rows)).toEqual(['subagent', 'subagent']);
    expect(rows[0]).toMatchObject({ toolUseId: 'sa-1', description: 'Parser tests', prompt: 'Write tests', subagentType: 'standard-task', report: { content: 'All green', isError: false }, v: 2 });
    expect(rows[1]).toMatchObject({ toolUseId: 'sa-2', description: 'Docs' });
  });

  it('maps results, errors, rate limits, compaction, mode changes, review and CLI-replayed user lines', () => {
    const rows = buildRows(
      mk([
        { type: 'user-text', text: '[Request interrupted by user]' },
        { type: 'user-text', text: '<local-command-stdout>Compacted </local-command-stdout>' },
        { type: 'user-text', text: '<command-name>/compact</command-name>' },
        { type: 'compact', phase: 'done', preTokens: 168_000, postTokens: 21_000 },
        { type: 'mode-changed', mode: 'plan' },
        { type: 'result', subtype: 'success', isError: false, numTurns: 3, durationMs: 1000 },
        { type: 'error', message: 'Not signed in', code: 'auth' },
        { type: 'rate-limit', message: 'Plan limit reached', resetAt: 5 },
        { type: 'review-submitted', review: { agentId: 'a1', summary: 'Done', checks: [], submittedAt: 1 } },
        { type: 'exit', code: 0, signal: null },
        { type: 'exit', code: 1, signal: null },
      ]),
    );
    expect(kinds(rows)).toEqual(['notice', 'notice', 'notice', 'notice', 'result', 'error', 'rate-limit', 'review', 'notice']);
    expect(rows.map((r) => (r.kind === 'notice' ? r.text : null)).filter(Boolean)).toEqual([
      'Interrupted by you',
      'Compacted',
      'Compacted · 168k → 21k tokens',
      'Mode changed to Plan',
      'The CLI process exited with code 1',
    ]);
  });
});

describe('subagent filtering by parentToolUseId', () => {
  const events = mk([
    { type: 'user-text', text: 'lead' },
    { type: 'tool-use', toolUseId: 'sa-1', name: 'Agent', input: { description: 'One' } },
    { type: 'tool-use', toolUseId: 'x1', name: 'Read', input: { file_path: 'a.ts' }, parentToolUseId: 'sa-1' },
    { type: 'tool-use', toolUseId: 'y1', name: 'Write', input: { file_path: 'b.ts', content: '1\n2' }, parentToolUseId: 'sa-2' },
    { type: 'tool-result', toolUseId: 'x1', isError: false, content: 'ok', parentToolUseId: 'sa-1' },
    { type: 'assistant-text', text: 'lead again' },
  ]);

  it('keeps the lead transcript free of subagent events', () => {
    const lead = eventsFor(events);
    expect(lead.map((e) => e.seq)).toEqual([0, 1, 5]);
    expect(kinds(buildRows(lead))).toEqual(['user', 'subagent', 'assistant']);
  });

  it("gives each subagent exactly its own tagged events", () => {
    expect(eventsFor(events, 'sa-1').map((e) => e.seq)).toEqual([2, 4]);
    const groups = groupByParent(events);
    expect([...groups.keys()]).toEqual(['sa-1', 'sa-2']);
    expect(groups.get('sa-2')!.map((e) => e.seq)).toEqual([3]);
    expect(subagentFiles(groups.get('sa-1')!)).toBe('read 1 file');
    expect(subagentFiles(groups.get('sa-2')!)).toBe('b.ts');
  });

  it('builds card steps: done, waiting on the pending prompt, live text and the report', () => {
    const sub = mk([
      { type: 'tool-use', toolUseId: 's1', name: 'Bash', input: { command: 'npx vitest' }, parentToolUseId: 'p' },
      { type: 'tool-result', toolUseId: 's1', isError: false, content: '7 passed, 1 failed', parentToolUseId: 'p' },
      { type: 'tool-use', toolUseId: 's2', name: 'Bash', input: { command: 'npm install node-pty' }, parentToolUseId: 'p' },
      { type: 'assistant-text', text: 'Fixing the split-chunk case…', parentToolUseId: 'p' },
    ]);
    expect(subagentSteps(sub, { status: 'needs-permission', pendingToolUseId: 's2' }).map((s) => [s.state, s.text, s.meta])).toEqual([
      ['done', 'Bash npx vitest', '7 passed, 1 failed'],
      ['need', 'Bash npm install node-pty', 'waiting for you'],
    ]);
    expect(subagentSteps(sub, { status: 'running' }).map((s) => s.state)).toEqual(['done', 'run', 'run']);
    expect(subagentSteps(sub, { status: 'running' }).at(-1)!.text).toBe('Fixing the split-chunk case…');
    expect(subagentSteps(sub, { status: 'done', report: 'Reported 9 flags\nmore' }).map((s) => [s.state, s.text])).toEqual([
      ['done', 'Bash npx vitest'],
      ['done', 'Bash npm install node-pty'],
      ['done', 'Reported 9 flags'],
    ]);
  });
});

describe('helpers', () => {
  it('finds the evidence id of a finished capture (capture_page, artifact_capture), for every CLI naming', () => {
    const result = (content: string, isError = false) => ({ content, isError, seq: 2 });
    const ok = result('{"ok":true,"id":"ev-0123456789abcdef01234567","width":390}\n[image]');
    for (const name of ['mcp__oide__artifact_capture', 'mcp_oide_artifact_capture', 'mcp__oide__capture_page', 'mcp_oide_capture_page', 'mcp__oide__web_capture', 'mcp_oide_web_capture']) expect(captureShotId({ name, result: ok }), name).toBe('ev-0123456789abcdef01234567');
    expect(captureShotId({ name: 'mcp__oide__artifact_capture', result: result(ok.content, true) })).toBeUndefined();
    expect(captureShotId({ name: 'mcp__oide__artifact_capture' })).toBeUndefined();
    expect(captureShotId({ name: 'mcp__other__artifact_capture', result: ok })).toBeUndefined();
    expect(captureShotId({ name: 'mcp__oide__artifact_capture', result: result('{"id":"ev-../../x"}') })).toBeUndefined();
    expect(toolLabel('mcp__oide__artifact_capture', {})).toBe('Capture the design');
    expect(toolLabel('mcp__oide__capture_page', { url: 'http://localhost:5173/' })).toBe('Capture http://localhost:5173/');
    expect(toolLabel('mcp__oide__web_capture', { url: 'https://example.com/pricing' })).toBe('Open https://example.com/pricing');
    expect(toolLabel('mcp__oide__web_read', { url: 'https://example.com/pricing' })).toBe('Read https://example.com/pricing');
    expect(toolLabel('mcp__oide__web_read', { url: 'https://example.com/pricing', find: 'per seat' })).toBe('Find "per seat" in https://example.com/pricing');
  });

  it('finds the take a finished video_export_finish delivered, for every CLI naming', () => {
    const result = (content: string, isError = false) => ({ content, isError, seq: 2 });
    const ok = result('{"ok":true,"take":2,"path":"/videos/Site video/take-2","next":"Take 2 is saved."}');
    for (const name of ['mcp__oide__video_export_finish', 'mcp_oide_video_export_finish']) expect(videoTakeOf({ name, result: ok }), name).toBe(2);
    expect(videoTakeOf({ name: 'mcp__oide__video_export_finish', result: result('{"ok":false,"recorded":true,"next":"End your turn."}') })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__oide__video_export_finish', result: result(ok.content, true) })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__oide__video_export_finish', result: result('Invalid input: ok is required') })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__oide__video_export_finish' })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__oide__artifact_capture', result: ok })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__other__video_export_finish', result: ok })).toBeUndefined();
    expect(videoTakeOf({ name: 'mcp__oide__video_export_finish', result: result('{"ok":true,"take":"2"}') })).toBeUndefined();
    const call = { id: 't1', name: 'mcp__oide__video_export_finish', input: { id: 'art-1', ok: true, note: 'First cut' }, seq: 1 };
    expect(toolLineLabel({ key: 't1', calls: [{ ...call, result: ok }] })).toBe('Deliver take 2');
    expect(toolMeta({ key: 't1', calls: [{ ...call, result: ok }] })).toEqual({ text: 'saved', tone: 'dim' });
    expect(toolLineLabel({ key: 't1', calls: [call] })).toBe('Deliver a take');
  });

  it('labels tools as on the canvas', () => {
    expect(toolLabel('Bash', { command: 'npm run typecheck' })).toBe('Bash npm run typecheck');
    expect(toolLabel('Edit', { file_path: 'src/x.ts' })).toBe('Edit src/x.ts');
    expect(toolLabel('mcp__oide__submit_for_review', {})).toBe('Submit for review');
    expect(toolLabel('mcp__github__create_pr', {})).toBe('github: create pr');
  });

  it('labels Antigravity’s tools like Claude Code’s: the command, the file, the role (agy 1.5.20 inputs)', () => {
    expect(toolLabel('run_command', { CommandLine: 'git status; git merge main', WaitMsBeforeAsync: 5000, toolSummary: 'Sync with main' })).toBe('Run git status; git merge main');
    expect(toolLabel('run_command', { toolSummary: 'List files' })).toBe('Run List files');
    expect(toolLabel('read_file', { Path: 'C:\\wt\\CLAUDE.md' })).toBe('Read C:\\wt\\CLAUDE.md');
    expect(toolLabel('edit_file', { Path: '/wt/README.md', Target: 'a', Replacement: 'b' })).toBe('Edit /wt/README.md');
    expect(toolLabel('write_file', { Path: '/wt/notes.txt', Content: 'hello' })).toBe('Write /wt/notes.txt');
    expect(toolLabel('update_steps', { steps: [] })).toBe('Update plan');
    expect(toolLabel('invoke_subagent', { Prompt: 'Audit', Role: 'Store Auditor', TypeName: 'research' })).toBe('Delegate Store Auditor');
    expect(toolLabel('mcp_oide_submit_for_review', { summary: 's' })).toBe('Submit for review');
    expect(toolLabel('mcp_oide_set_title', { title: 'Fix it' })).toBe('Set title: Fix it');
    expect(toolLabel('mcp_github_create_pr', {})).toBe('MCP: github create pr');
    // An agy tool oIDE does not know yet: its own summary, else its name.
    expect(toolLabel('search_web', { toolSummary: 'Search the docs' })).toBe('Search the docs');
    expect(toolLabel('search_web', {})).toBe('search_web');
  });

  describe('command lines: elapsed time, timeout, exit code, background', () => {
    const call = (name: string, input: unknown, result?: { content: string; isError: boolean }) => ({ key: 'k', calls: [{ id: 'c', name, input, seq: 1, ts: 10_000, ...(result ? { result: { ...result, seq: 2 } } : {}) }] });

    it('a running Bash with a timeout reads its elapsed time and the time it has left', () => {
      const line = call('Bash', { command: 'node build.js', timeout: 300_000 });
      expect(toolMeta(line, 10_000 + 72_000)).toEqual({ text: 'running 1m 12s · times out in 3m 48s', tone: 'running' });
      expect(toolMeta(line, 10_000 + 72_900)).toEqual({ text: 'running 1m 12s · times out in 3m 48s', tone: 'running' });
      expect(toolMeta(line, 10_000 + 301_000)).toEqual({ text: 'running 5m 1s · past its timeout', tone: 'running' });
      // Without the clock (the line's label, aria text): the plain "running…".
      expect(toolMeta(line)).toEqual({ text: 'running…', tone: 'running' });
    });

    it('a running command without a timeout reads only its elapsed time; other tools keep "running…"', () => {
      expect(toolMeta(call('PowerShell', { command: 'Get-ChildItem' }), 10_000 + 5_400)).toEqual({ text: 'running 5s', tone: 'running' });
      expect(toolMeta(call('run_command', { CommandLine: 'git status' }), 10_000 + 3_725_000)).toEqual({ text: 'running 1h 02m', tone: 'running' });
      expect(toolMeta(call('Grep', { pattern: 'x' }), 99_000)).toEqual({ text: 'running…', tone: 'running' });
      expect(isRunningCommand(call('Bash', { command: 'x' }))).toBe(true);
      expect(isRunningCommand(call('Bash', { command: 'x' }, { content: 'ok', isError: false }))).toBe(false);
      expect(isRunningCommand(call('Grep', { pattern: 'x' }))).toBe(false);
    });

    it('Claude Code’s failed command reads its exit code in the error tone (real-background-exit.jsonl)', () => {
      const events = mk(parseTranscript(exitRecording));
      const tools = buildRows(eventsFor(events)).find((r) => r.kind === 'tools') as Extract<TranscriptRow, { kind: 'tools' }>;
      const line = tools.lines.find((l) => l.calls[0]!.name === 'Bash')!;
      expect(line.calls[0]!.result).toMatchObject({ isError: true, content: 'Exit code 2\nfailing\nbad input' });
      expect(toolMeta(line)).toEqual({ text: 'exit 2', tone: 'bad' });
    });

    it('a failed Codex command reads the exit code codex/translate.ts appends', () => {
      // codex real-background.jsonl: the watcher's output, then "(exit 1)".
      expect(toolMeta(call('Bash', { command: 'node tick.js' }, { content: 'tick 1\ntick 2\n(exit 1)', isError: true }))).toEqual({ text: 'exit 1', tone: 'bad' });
      expect(toolMeta(call('Bash', { command: 'node tick.js' }, { content: '(exit -1)', isError: true }))).toEqual({ text: 'exit -1', tone: 'bad' });
      // A successful Codex command has no exit line: its first output line, as before.
      expect(toolMeta(call('Bash', { command: 'ls' }, { content: 'README.md\nsrc', isError: false }))).toEqual({ text: 'README.md', tone: 'dim' });
      // Text that only looks like an exit line, in an error that is not a command's, stays as it is.
      expect(toolMeta(call('Grep', { pattern: 'x' }, { content: 'Exit code 2', isError: true }))).toEqual({ text: 'Exit code 2', tone: 'bad' });
    });

    it('agy’s run_command keeps its exit code, even on an error result', () => {
      const out = (code: number) => `Created At: 2026-11-30T23:10:01+01:00\nCompleted At: 2026-11-30T23:10:10+01:00\nCommand exited with code ${code}.\n\nCommand output:\nx`;
      expect(toolMeta(call('run_command', { CommandLine: 'git status' }, { content: out(0), isError: false }))).toEqual({ text: 'exit 0', tone: 'dim' });
      expect(toolMeta(call('run_command', { CommandLine: 'false' }, { content: out(1), isError: true }))).toEqual({ text: 'exit 1', tone: 'bad' });
    });

    it('a Bash call run in the background reads "in the background" once its launch result arrives (real-background-*.jsonl)', () => {
      const input = { command: 'node finish.js', description: 'Run finish.js in background', run_in_background: true };
      expect(toolMeta(call('Bash', input), 12_000)).toEqual({ text: 'running 2s', tone: 'running' });
      const launched = call('Bash', input, {
        content: 'Command running in background with ID: bqcm7mzjh. Output is being written to: /tmp/scratch You will be notified when it completes. To check interim output, use Read on that file path.',
        isError: false,
      });
      expect(toolMeta(launched, 99_000)).toEqual({ text: 'in the background', tone: 'dim' });
      expect(isRunningCommand(launched)).toBe(false);
      // A foreground command past its timeout is moved to the background (real-background-timeout.jsonl).
      const moved = call('Bash', { command: 'node sleep.js', timeout: 3000 }, {
        content: 'sleeping\nCommand did not complete within its 3s timeout and was moved to the background (ID: bbwmn5hu2). Output is being written to: /tmp/scratch You will be notified when it completes.',
        isError: false,
      });
      expect(toolMeta(moved)).toEqual({ text: 'in the background', tone: 'dim' });
    });

    it('clockText', () => {
      expect([0, 999, 59_999, 60_000, 72_000, 3_599_000, 3_600_000, 3_725_000].map(clockText)).toEqual(['0s', '0s', '59s', '1m 0s', '1m 12s', '59m 59s', '1h 00m', '1h 02m']);
    });
  });

  it('shows run_command’s exit code, inline diffs for edit_file / write_file, and merges read_file lines', () => {
    const line = (name: string, input: unknown, content: string, isError = false) => ({ key: 'k', calls: [{ id: 'c', name, input, seq: 1, result: { content, isError, seq: 2 } }] });
    // agy's real output shape (real-tools.jsonl).
    const out = (code: number) => `Created At: 2026-11-30T23:10:01+01:00\nCompleted At: 2026-11-30T23:10:10+01:00\nCommand exited with code ${code}.\n\nCommand output:\nx`;
    expect(toolMeta(line('run_command', { CommandLine: 'git status' }, out(0)))).toEqual({ text: 'exit 0', tone: 'dim' });
    expect(toolMeta(line('run_command', { CommandLine: 'git merge main' }, out(1)))).toEqual({ text: 'exit 1', tone: 'bad' });
    expect(toolMeta(line('read_file', { Path: '/a' }, 'Showing lines 1-10 of 10'))).toEqual({ text: '', tone: 'dim' });
    expect(toolDiff('edit_file', { Path: '/wt/README.md', Target: '# scratch', Replacement: '# scratch\nedited' })).toEqual([
      { t: ' ', s: '# scratch' },
      { t: '+', s: 'edited' },
    ]);
    expect(toolDiff('write_file', { Path: '/wt/notes.txt', Content: 'hello' })).toEqual([{ t: '+', s: 'hello' }]);
    const ev = (seq: number, d: AgentEventDraft) => AgentEvent.parse({ ...d, agentId: 'a', seq, ts: seq });
    const rows = buildRows([
      ev(1, { type: 'tool-use', toolUseId: 'r1', name: 'read_file', input: { Path: '/wt/a.md' } }),
      ev(2, { type: 'tool-use', toolUseId: 'r2', name: 'read_file', input: { Path: '/wt/b.md' } }),
    ]);
    const tools = rows.find((r) => r.kind === 'tools') as Extract<TranscriptRow, { kind: 'tools' }>;
    expect(tools.lines).toHaveLength(1);
    expect(tools.lines[0]!.calls.map((c) => c.id)).toEqual(['r1', 'r2']);
  });

  it('shows invoke_subagent as a subagent card with its role and task', () => {
    const ev = (seq: number, d: AgentEventDraft) => AgentEvent.parse({ ...d, agentId: 'a', seq, ts: seq });
    const rows = buildRows([ev(1, { type: 'tool-use', toolUseId: 's1', name: 'invoke_subagent', input: { Prompt: 'Audit packages/store', Role: 'Store Auditor', TypeName: 'research' } })]);
    expect(rows.find((r) => r.kind === 'subagent')).toMatchObject({ description: 'Store Auditor', prompt: 'Audit packages/store', subagentType: 'research' });
  });

  it('diffs lines with context', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { t: ' ', s: 'a' },
      { t: '-', s: 'b' },
      { t: '+', s: 'B' },
      { t: ' ', s: 'c' },
      { t: '+', s: 'd' },
    ]);
  });

  it('reads the slash commands the CLI reported in its latest init', () => {
    const ev = mk([
      { type: 'init', sessionId: 's', model: 'm', cwd: '/', tools: [], mcpServers: [], slashCommands: ['compact'] },
      { type: 'init', sessionId: 's', model: 'm', cwd: '/', tools: [], mcpServers: [], slashCommands: ['compact', 'context', 'init'] },
    ]);
    expect(reportedSlashCommands(ev)).toEqual(['compact', 'context', 'init']);
    expect(reportedSlashCommands([])).toBeUndefined();
  });

  it('maps 5,000 events quickly', () => {
    const drafts: AgentEventDraft[] = [];
    for (let i = 0; i < 1250; i++) {
      drafts.push({ type: 'tool-use', toolUseId: `t${i}`, name: 'Read', input: { file_path: `f${i}.ts` } });
      drafts.push({ type: 'tool-result', toolUseId: `t${i}`, isError: false, content: 'x' });
      drafts.push({ type: 'assistant-text', text: `step ${i}` });
      drafts.push({ type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 } });
    }
    const events = mk(drafts);
    const t = performance.now();
    const rows = buildRows(eventsFor(events));
    expect(rows).toHaveLength(2500);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('toolDiff: memoized per input object', () => {
  it('returns the same result object for the same input, and recomputes for a different one', () => {
    const input = { file_path: 'a.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nc' };
    const first = toolDiff('Edit', input);
    expect(first).toEqual([
      { t: ' ', s: 'a' },
      { t: '-', s: 'b' },
      { t: '+', s: 'B' },
      { t: ' ', s: 'c' },
    ]);
    expect(toolDiff('Edit', input)).toBe(first);
    // An equal-but-distinct input is a different event payload: computed afresh.
    const other = toolDiff('Edit', { ...input });
    expect(other).not.toBe(first);
    expect(other).toEqual(first);
    expect(toolDiff('Edit', { ...input, new_string: 'a\nb\nc\nd' })).toEqual([
      { t: ' ', s: 'a' },
      { t: ' ', s: 'b' },
      { t: ' ', s: 'c' },
      { t: '+', s: 'd' },
    ]);
  });

  it('keys the cache on the tool name too, and caches "no diff"', () => {
    const input = { file_path: 'a.ts', content: 'x\ny', old_string: '', new_string: 'x' };
    const write = toolDiff('Write', input);
    expect(write).toEqual([
      { t: '+', s: 'x' },
      { t: '+', s: 'y' },
    ]);
    expect(toolDiff('Edit', input)).toEqual([{ t: '+', s: 'x' }]);
    expect(toolDiff('Write', input)).toBe(write);
    expect(toolDiff('Read', input)).toBeNull();
    expect(toolDiff('Read', input)).toBeNull();
    expect(toolDiff('Edit', null)).toBeNull();
    expect(toolDiff('Edit', 'str')).toBeNull();
  });

  it('feeds toolMeta and subagentSteps from the same cached diff', () => {
    const events = mk([{ type: 'tool-use', toolUseId: 'e1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b\nc' } }]);
    const e = events[0]!;
    if (e.type !== 'tool-use') throw new Error('fixture');
    const cached = toolDiff('Edit', e.input);
    expect(subagentSteps(events)[0]!.meta).toBe('+2 −1');
    expect(toolDiff('Edit', e.input)).toBe(cached);
  });
});

describe('an image Read (real recording)', () => {
  it("gives a tools row with the finished Read and no user row for the CLI's [Image: original …] note", () => {
    const rows = buildRows(mk(parseTranscript(readImageRecording)));
    expect(kinds(rows)).toEqual(['tools', 'thinking', 'assistant', 'result']);
    const tools = rows[0] as Extract<TranscriptRow, { kind: 'tools' }>;
    const read = tools.lines[0]!.calls[0]!;
    expect(read.name).toBe('Read');
    expect(readImagePath(read)).toMatch(/home\.png$/);
  });

  it('hides the note stored before the parser dropped it (right after a tool result), never a message typed by the person', () => {
    const note = '[Image: original 2600x1839, displayed at 2296x1624. Multiply coordinates by 1.13 to map to original image.]';
    const old = buildRows(
      mk([
        { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'assets/screens/home.png' } },
        { type: 'tool-result', toolUseId: 't1', isError: false, content: '[image]' },
        { type: 'user-text', text: note },
        { type: 'user-text', text: note },
      ]),
    );
    expect(kinds(old)).toEqual(['tools', 'user']);
    expect(kinds(buildRows(mk([{ type: 'user-text', text: note }])))).toEqual(['user']);
  });
});

describe('readImagePath', () => {
  const read = (file_path: string, result?: { isError: boolean }, name = 'Read') => ({ name, input: { file_path }, ...(result ? { result: { content: '', seq: 1, ...result } } : {}) });
  it('is the path of a finished, successful Read / read_file of a PNG, JPEG, GIF or WebP file', () => {
    expect(readImagePath(read('assets/screens/home.png', { isError: false }))).toBe('assets/screens/home.png');
    expect(readImagePath(read('out/Frame.JPG', { isError: false }))).toBe('out/Frame.JPG');
    expect(readImagePath({ name: 'read_file', input: { Path: 'a.webp' }, result: { content: '', isError: false, seq: 1 } })).toBe('a.webp');
    expect(readImagePath(read('src/a.ts', { isError: false }))).toBeUndefined();
    expect(readImagePath(read('a.png'))).toBeUndefined();
    expect(readImagePath(read('a.png', { isError: true }))).toBeUndefined();
    expect(readImagePath(read('a.png', { isError: false }, 'Write'))).toBeUndefined();
    expect(readImagePath(read('logo.svg', { isError: false }))).toBeUndefined();
  });
});

describe('toolInputDetail: what a call asked for, unclipped', () => {
  const long = `cd "C:/Users/someone/AppData/Roaming/oIDE/worktrees/agt-f45bb519-ad22-4886-939d-fdb9c0000000/ready-2" && ls -la --color=never apps/desktop/src/renderer`;

  it('a Claude Code Bash call: the whole command, its description, timeout and background flag', () => {
    expect(long.length).toBeGreaterThan(120);
    const input = { command: long, description: 'List the renderer folder', timeout: 120_000, run_in_background: true };
    expect(toolInputDetail('Bash', input)).toEqual({ kind: 'command', text: long, notes: ['List the renderer folder', 'timeout 2m', 'in the background'] });
    expect(toolInputDetail('PowerShell', { command: 'Get-ChildItem', timeout: 90_000 })).toEqual({ kind: 'command', text: 'Get-ChildItem', notes: ['timeout 1m 30s'] });
    expect(toolInputDetail('Bash', { command: 'pnpm test' })).toEqual({ kind: 'command', text: 'pnpm test', notes: [] });
    // The label stays clipped; Infinity gives the whole label for the tooltip.
    expect(toolLabel('Bash', input).length).toBe(120);
    expect(toolLabel('Bash', input, Infinity)).toBe(`Bash ${long}`);
  });

  it('a Codex command (translated to Bash with its cwd, codex/translate.ts)', () => {
    expect(toolInputDetail('Bash', { command: 'git status --short', cwd: '/w/repo' })).toEqual({ kind: 'command', text: 'git status --short', notes: ['in /w/repo'] });
  });

  it('agy run_command: its CommandLine (agy 1.5.20 input), and Cwd when present', () => {
    expect(toolInputDetail('run_command', { CommandLine: 'git log --oneline -1', WaitMsBeforeAsync: 5000, toolSummary: 'Run git log command' })).toEqual({ kind: 'command', text: 'git log --oneline -1', notes: [] });
    expect(toolInputDetail('run_command', { CommandLine: 'ls', Cwd: 'C:\\wt' })?.notes).toEqual(['in C:\\wt']);
    expect(toolCommand('run_command', { toolSummary: 'List files' })).toBeUndefined();
  });

  it('Grep and Glob: the pattern, with path, glob / type and flags', () => {
    expect(toolInputDetail('Grep', { pattern: 'toolLabel\\(', path: 'apps/desktop', glob: '*.ts', type: 'ts', '-i': true, '-n': true, '-C': 2, multiline: true, output_mode: 'content', head_limit: 20 })).toEqual({
      kind: 'input',
      text: 'toolLabel\\(',
      notes: ['in apps/desktop', 'glob *.ts', 'type ts', '-i', '-n', '-C 2', 'multiline', 'output content', 'first 20'],
    });
    expect(toolInputDetail('Glob', { pattern: '**/*.tsx', path: 'src' })).toEqual({ kind: 'input', text: '**/*.tsx', notes: ['in src'] });
  });

  it('WebFetch and WebSearch: the URL and prompt, the query', () => {
    expect(toolInputDetail('WebFetch', { url: 'https://example.com/a', prompt: 'Summarize it' })).toEqual({ kind: 'input', text: 'https://example.com/a', notes: ['Summarize it'] });
    expect(toolInputDetail('WebSearch', { query: 'vitest clipboard mock' })).toEqual({ kind: 'input', text: 'vitest clipboard mock', notes: [] });
  });

  it('an MCP tool: its arguments as pretty JSON, capped with "… N more characters"', () => {
    expect(toolInputDetail('mcp__github__create_pr', { title: 'Fix', draft: true })).toEqual({ kind: 'input', text: '{\n  "title": "Fix",\n  "draft": true\n}', notes: [] });
    const body = 'x'.repeat(5000);
    const json = JSON.stringify({ body }, null, 2);
    const d = toolInputDetail('mcp_github_create_pr', { body });
    expect(d?.text).toBe(`${json.slice(0, MCP_INPUT_MAX)}\n… ${json.length - MCP_INPUT_MAX} more characters`);
    expect(toolInputDetail('mcp__github__list_prs', {})).toBeUndefined();
  });

  it('nothing extra for calls already shown in full: Read, Edit, Write, captures, takes', () => {
    expect(toolInputDetail('Read', { file_path: 'src/a.ts' })).toBeUndefined();
    expect(toolInputDetail('Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' })).toBeUndefined();
    expect(toolInputDetail('Write', { file_path: 'a.ts', content: 'x' })).toBeUndefined();
    expect(toolInputDetail('read_file', { Path: 'a.ts' })).toBeUndefined();
    expect(toolInputDetail('mcp__oide__capture_page', { url: 'http://localhost:5173/' })).toBeUndefined();
    expect(toolInputDetail('mcp__oide__video_export_finish', { id: 'art-1', ok: true })).toBeUndefined();
  });

  it('subagent steps keep the whole label for their tooltip', () => {
    const steps = subagentSteps(mk([{ type: 'tool-use', toolUseId: 'x1', name: 'Bash', input: { command: long } }]));
    expect(steps[0]!.text.length).toBe(120);
    expect(steps[0]!.full).toBe(`Bash ${long}`);
  });
});
