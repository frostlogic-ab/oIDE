import { describe, expect, it } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';
import { composeMessage, modeChoices, nextMode, permissionCopy, subagentStatusText, subagentSummary, subagentTokenShare, timeline, toolCallTarget, worktreeRelativePath } from './focus';
import { mergeOlder, mergeTail } from './history';
import { requestText } from '../../Wall/line/asks';

describe('composer → UserMessage shapes', () => {
  it('sends plain text', () => {
    expect(composeMessage({ text: '  Use UTC  ' })).toEqual({ kind: 'send', message: { kind: 'text', text: 'Use UTC' } });
  });
  it('sends known slash commands as commands, with arguments', () => {
    expect(composeMessage({ text: '/context' })).toEqual({ kind: 'send', message: { kind: 'command', command: '/context' } });
    expect(composeMessage({ text: '/review src', commands: ['review'] })).toEqual({ kind: 'send', message: { kind: 'command', command: '/review src' } });
  });
  it('never sends /compact directly: it asks first', () => {
    expect(composeMessage({ text: '/compact' })).toEqual({ kind: 'compact' });
  });
  it('keeps unknown slash text as a message', () => {
    expect(composeMessage({ text: '/usr/bin is missing' })).toEqual({ kind: 'send', message: { kind: 'text', text: '/usr/bin is missing' } });
  });
  it('sends an attached artifact with the text as its note', () => {
    expect(composeMessage({ text: 'Follow this', artifactIds: ['art-1'] })).toEqual({ kind: 'send', message: { kind: 'artifact', artifactIds: ['art-1'], note: 'Follow this' } });
    expect(composeMessage({ text: 'Use both', artifactIds: ['art-2', 'art-1'] })).toEqual({ kind: 'send', message: { kind: 'artifact', artifactIds: ['art-2', 'art-1'], note: 'Use both' } });
    expect(composeMessage({ text: 'hi', artifactIds: [] })).toEqual({ kind: 'send', message: { kind: 'text', text: 'hi' } });
    expect(composeMessage({ text: '', artifactIds: ['art-1'] })).toEqual({ kind: 'send', message: { kind: 'artifact', artifactIds: ['art-1'] } });
  });
  it('addresses the lead about a subagent when viewing one', () => {
    expect(composeMessage({ text: 'skip Windows', subagentName: 'Dependency setup' })).toEqual({
      kind: 'send',
      message: { kind: 'text', text: 'About the subagent "Dependency setup": skip Windows' },
    });
  });
  it('does nothing for empty input', () => {
    expect(composeMessage({ text: '   ' })).toEqual({ kind: 'none' });
  });
  it('carries attachments on a text message, never as a command', () => {
    const img = { kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'iVBORw0KGgo=', name: 'shot.png' };
    expect(composeMessage({ text: 'Fix this', attachments: [img] })).toEqual({ kind: 'send', message: { kind: 'text', text: 'Fix this', attachments: [img] } });
    expect(composeMessage({ text: '', attachments: [img] })).toEqual({ kind: 'send', message: { kind: 'text', text: 'See the attached image.', attachments: [img] } });
    expect(composeMessage({ text: '/context', attachments: [img] })).toMatchObject({ kind: 'send', message: { kind: 'text' } });
    expect(composeMessage({ text: 'Use it', artifactIds: ['art-1'], attachments: [img] })).toEqual({ kind: 'send', message: { kind: 'artifact', artifactIds: ['art-1'], note: 'Use it', attachments: [img] } });
  });
});

describe('mode cycling (Shift+Tab)', () => {
  it('cycles Auto → Manual → Edit automatically → Plan → Auto', () => {
    expect(nextMode('auto')).toBe('default');
    expect(nextMode('default')).toBe('acceptEdits');
    expect(nextMode('acceptEdits')).toBe('plan');
    expect(nextMode('plan')).toBe('auto');
  });
  it('adds Bypass only when allowed, in a worktree or the project folder (ADR 0043)', () => {
    expect(nextMode('plan', { allowBypass: true })).toBe('bypassPermissions');
    expect(nextMode('bypassPermissions', { allowBypass: true })).toBe('auto');
  });
  it('skips Auto when the CLI lacks it', () => {
    expect(nextMode('plan', { hasAuto: false })).toBe('default');
    expect(nextMode('auto', { hasAuto: false })).toBe('default');
  });
});

describe('mode menu (modeChoices)', () => {
  it('lists every mode in cycle order; Bypass is disabled with the reason unless allowed', () => {
    const off = modeChoices();
    expect(off.map((c) => c.mode)).toEqual(['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions']);
    expect(off.filter((c) => c.disabled).map((c) => c.mode)).toEqual(['bypassPermissions']);
    expect(off[4]!.disabled!.reason).toMatch(/Allow Bypass/);
    expect(modeChoices({ allowBypass: true }).every((c) => !c.disabled)).toBe(true);
  });
  it('drops Auto when the CLI lacks it', () => {
    expect(modeChoices({ hasAuto: false }).map((c) => c.mode)).not.toContain('auto');
  });
});

describe('subagents', () => {
  const subs = [
    { id: 'a', agentId: 'x', name: 'A', task: '', status: 'done' as const, startedAt: 60_000, endedAt: 180_000, usage: { input: 30, output: 0, cacheRead: 0, cacheCreation: 0 } },
    { id: 'b', agentId: 'x', name: 'B', task: '', status: 'needs-permission' as const, startedAt: 300_000, usage: { input: 10, output: 0, cacheRead: 0, cacheCreation: 0 } },
    { id: 'c', agentId: 'x', name: 'C', task: '', status: 'running' as const, startedAt: 540_000 },
  ];
  it('shares tokens against the agent total', () => {
    expect(subagentTokenShare({ usage: { input: 80, output: 20, cacheRead: 0, cacheCreation: 0 }, subagents: subs })).toBeCloseTo(0.4);
    expect(subagentTokenShare({ usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, subagents: subs })).toBe(0);
  });
  it('places timeline bars over the run so far', () => {
    const { bars } = timeline(0, subs, 600_000);
    expect(bars).toEqual([
      { id: 'a', left: 10, width: 20 },
      { id: 'b', left: 50, width: 50 },
      { id: 'c', left: 90, width: 10 },
    ]);
  });
  it('words status and counts', () => {
    expect(subagentStatusText(subs[0]!, 600_000)).toBe('Done in 2m');
    expect(subagentStatusText(subs[1]!, 780_000)).toBe('Needs permission · 8m');
    expect(subagentSummary(subs)).toEqual({ total: '3 subagents', parts: [{ text: '1 needs you', warn: true }, { text: '1 running' }, { text: '1 done' }] });
  });
  it('words permission prompts', () => {
    const req = { requestId: 'r', agentId: 'a', toolName: 'Bash', input: { command: 'npm install node-pty' }, summary: 'Run npm install', createdAt: 0 };
    expect(permissionCopy(req)).toEqual({ verb: 'wants to run', detail: 'npm install node-pty' });
    expect(permissionCopy({ ...req, toolName: 'Write', input: { file_path: 'a.ts' } })).toEqual({ verb: 'wants to write a file', detail: 'a.ts' });
    // Antigravity's tools (agy 1.5.20 inputs).
    expect(permissionCopy({ ...req, toolName: 'run_command', input: { CommandLine: 'git push', toolSummary: 'Push' } })).toEqual({ verb: 'wants to run', detail: 'git push' });
    expect(permissionCopy({ ...req, toolName: 'edit_file', input: { Path: '/wt/a.ts', Target: 'a', Replacement: 'b' } })).toEqual({ verb: 'wants to edit a file', detail: '/wt/a.ts' });
    expect(permissionCopy({ ...req, toolName: 'write_file', input: { Path: '/wt/b.ts', Content: '' } })).toEqual({ verb: 'wants to write a file', detail: '/wt/b.ts' });
    expect(permissionCopy({ ...req, toolName: 'mcp_github_create_pr', input: {}, summary: 'github: create_pr' })).toEqual({ verb: 'wants to use MCP: github_create_pr', detail: 'github: create_pr' });
    // A planning agent's command on a server: all of it, though the summary is one cut line (lib/serverCommand.test.ts).
    const ssh = { ...req, toolName: 'mcp__oide__vault_ssh', summary: 'Run on deploy@web.example.com: uptime # sudo rm -rf /srv/data', input: { entry: 'k', host: 'web.example.com', port: 2222, user: 'deploy', command: 'uptime #\nsudo rm -rf /srv/data', reason: 'To look' } };
    expect(permissionCopy(ssh)).toEqual({ verb: 'wants to run on a server', detail: 'deploy@web.example.com:2222\nuptime #\nsudo rm -rf /srv/data' });
    // Not a command to run again on this computer.
    expect(toolCallTarget(ssh.toolName, ssh.input)).toEqual({});
    // ADR 0072: the whole address, though the summary shows only its site.
    const page = { ...req, toolName: 'mcp__oide__web_read', summary: 'Read a web page', input: { url: 'https://example.com/a?b=1', find: 'x' } };
    expect(permissionCopy(page)).toEqual({ verb: 'wants to read a web page', detail: 'https://example.com/a?b=1' });
    expect(permissionCopy({ ...page, input: {} })).toEqual({ verb: 'wants to read a web page', detail: 'Read a web page' });
    // ADR 0027: oIDE's own prompt before an agent starts another one shows what would start.
    const start = { ...req, toolName: 'mcp__oide__agents_start', summary: 'Start an agent: Fix login', input: { title: 'Fix login', goal: 'Fix the login test.', mode: 'acceptEdits', base: 'mine', card: { boardId: 'b', cardId: 'c' } } };
    expect(permissionCopy(start)).toEqual({
      verb: 'wants to start a new agent',
      detail: 'Start an agent: Fix login',
      fields: [
        { label: 'Title', value: 'Fix login' },
        { label: 'Mode', value: 'Edit automatically' },
        { label: 'Starts from', value: "this agent's branch" },
        { label: 'Board card', value: 'linked to the card' },
      ],
      body: 'Fix the login test.',
    });
    // The whole goal, never cut; a title cannot break into lines that pose as other fields.
    const long = permissionCopy({ ...start, input: { title: 'T\nMode: Plan mode\u202e', goal: 'x'.repeat(5000), mode: 'default' } });
    expect(long.body).toHaveLength(5000);
    expect(long.fields![0]).toEqual({ label: 'Title', value: 'T Mode: Plan mode' });
    expect(long.fields!.find((f) => f.label === 'Mode')!.value).toBe('Manual mode');
    expect(permissionCopy({ ...start, input: {} })).toEqual({ verb: 'wants to start a new agent', detail: 'Start an agent: Fix login' });
  });
});

describe('permission prompt of an MCP tool', () => {
  const req = { requestId: 'r', agentId: 'a', summary: 'Use create_pr (github)', createdAt: 0 };
  const input = { title: 'Fix login', body: `First line\n${'x'.repeat(5000)} the end`, draft: false, labels: ['bug'] };
  it.each([
    ['mcp__github__create_pr', 'wants to use github: create_pr'],
    ['mcp_github_create_pr', 'wants to use MCP: github_create_pr'],
  ])('shows the whole input, as the answer cards do: %s', (toolName, verb) => {
    const copy = permissionCopy({ ...req, toolName, input });
    expect(copy).toEqual({ verb, detail: JSON.stringify(input, null, 2) });
    expect(copy.detail).toBe(requestText({ ...req, toolName, input }).target);
    for (const empty of [undefined, null, {}, [], '']) expect(permissionCopy({ ...req, toolName, input: empty })).toEqual({ verb, detail: req.summary });
  });
  it('keeps the summary of a tool that is not an MCP tool', () => {
    expect(permissionCopy({ ...req, toolName: 'Skill', summary: 'Use Skill', input: { skill: 'run' } })).toEqual({ verb: 'wants to use Skill', detail: 'Use Skill' });
  });
});

describe('transcript history merge', () => {
  const ev = (seqs: number[]) => seqs.map((seq) => AgentEvent.parse({ type: 'assistant-text', text: String(seq), agentId: 'a', seq, ts: seq } satisfies AgentEventDraft & { agentId: string; seq: number; ts: number }));
  it('prepends an older page without duplicates', () => {
    expect(mergeOlder(ev([1, 2, 3, 4]), ev([3, 4, 5])).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });
  it('appends only tail events newer than what is held, and keeps identity when nothing is new', () => {
    const held = ev([1, 2, 3]);
    expect(mergeTail(held, ev([2, 3, 4, 5])).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(mergeTail(held, ev([2, 3]))).toBe(held);
  });
});

describe('toolCallTarget (tool line right-click menu)', () => {
  it('reads the command of Claude Code, agy and Codex command calls', () => {
    expect(toolCallTarget('Bash', { command: 'pnpm test', description: 'Run tests' })).toEqual({ command: 'pnpm test' });
    expect(toolCallTarget('PowerShell', { command: 'Get-ChildItem' })).toEqual({ command: 'Get-ChildItem' });
    expect(toolCallTarget('run_command', { CommandLine: 'git status', toolSummary: 'Status' })).toEqual({ command: 'git status' });
  });

  it('reads the file of Read, Edit and Write calls and their agy equivalents', () => {
    expect(toolCallTarget('Read', { file_path: '/wt/a.ts' })).toEqual({ path: '/wt/a.ts' });
    expect(toolCallTarget('Edit', { file_path: '/wt/a.ts', old_string: 'a', new_string: 'b' })).toEqual({ path: '/wt/a.ts' });
    expect(toolCallTarget('MultiEdit', { file_path: '/wt/a.ts', edits: [] })).toEqual({ path: '/wt/a.ts' });
    expect(toolCallTarget('Write', { file_path: '/wt/b.ts', content: '' })).toEqual({ path: '/wt/b.ts' });
    const a = String.raw`C:\wt\a.ts`;
    const notes = String.raw`C:\wt\notes.txt`;
    expect(toolCallTarget('read_file', { Path: a })).toEqual({ path: a });
    expect(toolCallTarget('edit_file', { Path: a, Target: 'a', Replacement: 'b' })).toEqual({ path: a });
    expect(toolCallTarget('write_file', { Path: notes, Content: 'hello' })).toEqual({ path: notes });
  });

  it('gives nothing for other tools or a call without its command or path', () => {
    expect(toolCallTarget('Grep', { pattern: 'x' })).toEqual({});
    expect(toolCallTarget('WebFetch', { url: 'https://example.com' })).toEqual({});
    expect(toolCallTarget('Bash', {})).toEqual({});
    expect(toolCallTarget('Edit', {})).toEqual({});
  });
});

describe('worktreeRelativePath', () => {
  it('makes an absolute path under the worktree relative, with / separators', () => {
    expect(worktreeRelativePath('/wt/agent/src/a.ts', '/wt/agent')).toBe('src/a.ts');
    expect(worktreeRelativePath(String.raw`C:\wt\agent\docs\notes.txt`, String.raw`C:\wt\agent`)).toBe('docs/notes.txt');
    expect(worktreeRelativePath('c:/WT/agent/a.ts', 'C:/wt/agent/')).toBe('a.ts');
  });

  it('keeps a relative path, and gives undefined for a path outside the worktree', () => {
    expect(worktreeRelativePath('./src/a.ts', '/wt/agent')).toBe('src/a.ts');
    expect(worktreeRelativePath('/etc/hosts', '/wt/agent')).toBeUndefined();
    expect(worktreeRelativePath('/wt/agent-2/a.ts', '/wt/agent')).toBeUndefined();
    expect(worktreeRelativePath('../a.ts', '/wt/agent')).toBeUndefined();
    expect(worktreeRelativePath('/WT/agent/a.ts', '/wt/agent')).toBeUndefined();
  });
});
