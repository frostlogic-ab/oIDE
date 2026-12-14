import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AgentEventDraft } from '@oide/protocol';
import { editStaysInside, requestTargetsProtectedPath } from '../args.js';
import { classifyCodexError, codexCommandForms, codexCommandText, codexFileChangeTool, codexModeSettings, codexPlanUsage, CodexTranslator, unwrapShell } from './translate.js';

/**
 * The translator on the notifications of REAL codex 0.172.0 sessions (tools/codex-fixtures). Every message fed here is
 * one Codex sent.
 */

const FIXTURES = fileURLToPath(new URL('../../../../tools/codex-fixtures/fixtures/', import.meta.url));
type Entry = { dir: 'in' | 'out' | 'mcp'; msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown } };
const fixture = (name: string): Entry[] =>
  readFileSync(`${FIXTURES}real-${name}.jsonl`, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Entry);

/** Every notification of a recording through one translator; turn/completed ends the turn as the driver does. */
function translate(name: string): AgentEventDraft[] {
  const t = new CodexTranslator();
  const out: AgentEventDraft[] = [];
  for (const e of fixture(name)) {
    if (e.dir !== 'in' || !e.msg.method || e.msg.id !== undefined) continue;
    if (e.msg.method === 'turn/started') t.beginTurn();
    else if (e.msg.method === 'turn/completed') out.push(...t.endTurn(e.msg.params));
    else out.push(...t.notification(e.msg.method, e.msg.params));
  }
  return out;
}

/** The recorded approval requests of a session (Codex to oIDE). */
const requests = (name: string) => fixture(name).filter((e) => e.dir === 'in' && e.msg.method && e.msg.id !== undefined).map((e) => e.msg);

describe('CodexTranslator (real recordings)', () => {
  it('shows commands as Bash, file changes as Edit with every file, MCP tools by Codex’s name', () => {
    const ev = translate('tools');
    const uses = ev.filter((e): e is Extract<AgentEventDraft, { type: 'tool-use' }> => e.type === 'tool-use');
    expect(uses.map((u) => u.name)).toEqual(['Bash', 'Bash', 'Edit', 'mcp__oide__submit_for_review']);
    expect(uses[0]!.input).toMatchObject({ command: 'Get-Content README.md' });
    expect(uses[1]!.input).toMatchObject({ command: 'git status' });
    const edit = uses[2]!.input as { file_path: string; files: Array<{ path: string; kind: string }> };
    expect(edit.files.map((f) => [f.path.split(/[\\/]/).pop(), f.kind])).toEqual([
      ['README.md', 'update'],
      ['notes.txt', 'add'],
    ]);
    // Each tool's result, once.
    const results = ev.filter((e) => e.type === 'tool-result');
    expect(results).toHaveLength(4);
    expect(results.every((r) => r.type === 'tool-result' && !r.isError)).toBe(true);
    expect(results.find((r) => r.type === 'tool-result' && r.toolUseId === uses[2]!.toolUseId)).toMatchObject({ content: expect.stringMatching(/^Edited .*README\.md\nWrote .*notes\.txt$/) });
    // The final answer is the turn's result text.
    expect(ev.at(-1)).toMatchObject({ type: 'result', subtype: 'success', isError: false, text: 'DONE' });
    expect(ev.filter((e) => e.type === 'assistant-text').length).toBeGreaterThanOrEqual(2);
  });

  it('a declined command shows as a failed tool call', () => {
    const ev = translate('deny');
    const result = ev.find((e) => e.type === 'tool-result');
    expect(result).toMatchObject({ isError: true });
  });

  it('an interrupted turn reads like an interrupted Claude Code turn', () => {
    expect(translate('cancel').at(-1)).toMatchObject({ type: 'result', subtype: 'error_during_execution', isError: true });
  });

  it('modelNotFound: an error row with model_not_found and a failed result', () => {
    const ev = translate('badmodel');
    expect(ev.find((e) => e.type === 'error')).toMatchObject({ code: 'model_not_found' });
    expect(ev.at(-1)).toMatchObject({ type: 'result', isError: true, apiErrorStatus: 404 });
  });

  it('a compaction is a turn with a contextCompaction item', () => {
    const phases = translate('compact').filter((e) => e.type === 'compact').map((e) => (e as { phase: string }).phase);
    expect(phases).toEqual(['started', 'done']);
  });

  it('counts each request’s tokens once per turn, cached input apart', () => {
    const usage = translate('basic').filter((e) => e.type === 'usage');
    expect(usage).toHaveLength(2);
    const first = usage[0] as Extract<AgentEventDraft, { type: 'usage' }>;
    // The first turn's requests as real-basic.jsonl recorded them: each distinct `total` once, summing its `last`.
    const entries = fixture('basic');
    const end = entries.findIndex((e) => e.msg.method === 'turn/completed');
    const seen = new Set<string>();
    const sum = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
    for (const e of entries.slice(0, end)) {
      if (e.msg.method !== 'thread/tokenUsage/updated') continue;
      const u = (e.msg.params as { tokenUsage: { total: { totalTokens: number; inputTokens: number; outputTokens: number }; last: { inputTokens: number; cachedInputTokens: number; outputTokens: number } } }).tokenUsage;
      const key = `${u.total.totalTokens}/${u.total.inputTokens}/${u.total.outputTokens}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sum.input += u.last.inputTokens - u.last.cachedInputTokens;
      sum.output += u.last.outputTokens;
      sum.cacheRead += u.last.cachedInputTokens;
    }
    expect(seen.size).toBeGreaterThan(0);
    expect(first.usage).toEqual(sum);
  });

  it('turns the plan’s usage window into plan-usage (account/rateLimits/updated)', () => {
    const rl = fixture('basic').find((e) => e.msg.method === 'account/rateLimits/updated')!;
    expect(codexPlanUsage(rl.msg.params)).toEqual([{ type: 'plan-usage', status: 'allowed', window: '43200m', utilization: 0, resetsAt: 1798749469000 }]);
  });
});

describe('the commands Codex asks about (real recordings)', () => {
  it('shows the command without the shell wrapper, and checks deny rules on every form', () => {
    const asked = requests('tools').find((m) => m.method === 'item/commandExecution/requestApproval')!.params as { command: string; commandActions: Array<{ command: string }> };
    // Recorded on Windows: `"C:\Program Files\PowerShell\7\pwsh.exe" -Command 'git status'`.
    expect(asked.command).toMatch(/pwsh\.exe" -Command 'git status'$/);
    expect(codexCommandText(asked)).toBe('git status');
    expect(codexCommandForms(asked)).toEqual(['git status', asked.command]);
  });

  it('unwraps only a known shell with its own command flag', () => {
    const recorded = fixture('tools').flatMap((e) => (e.msg.method === 'item/started' && (e.msg.params!.item as { type: string }).type === 'commandExecution' ? [(e.msg.params!.item as { command: string }).command] : []));
    expect(recorded.map(unwrapShell)).toEqual(['Get-Content README.md', 'git status']);
    expect(unwrapShell(`evil.exe -c 'git status'`)).toBe(`evil.exe -c 'git status'`);
    expect(unwrapShell(`bash -lc 'a' ; rm -rf x 'b'`)).toBe(`bash -lc 'a' ; rm -rf x 'b'`);
    expect(unwrapShell(`/bin/bash -lc 'git push origin main'`)).toBe('git push origin main');
  });
});

describe('file changes', () => {
  it('names every path a change writes (shapes from real-tools.jsonl)', () => {
    const started = fixture('tools').find((e) => e.msg.method === 'item/started' && (e.msg.params!.item as { type: string }).type === 'fileChange')!;
    const changes = (started.msg.params!.item as { changes: Array<{ path: string; kind: { type: string }; diff: string }> }).changes;
    const tool = codexFileChangeTool(changes);
    expect(tool.name).toBe('Edit');
    expect((tool.input.files as unknown[]).length).toBe(2);
    const add = codexFileChangeTool([changes[1]!]);
    expect(add).toEqual({ name: 'Write', input: { file_path: changes[1]!.path, content: 'hello\n' } });
  });

  it('a move’s destination is checked like the file itself (PatchChangeKind.move_path, codex app-server generate-ts)', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const moved = codexFileChangeTool([{ path: `${root}src/a.ts`, kind: { type: 'update', move_path: `${root}.claude/settings.json` }, diff: '' }]);
    expect(requestTargetsProtectedPath(moved.name, moved.input)).toBe(true);
    const outside = codexFileChangeTool([{ path: `${root}src/a.ts`, kind: { type: 'update', move_path: '/tmp/elsewhere.ts' }, diff: '' }]);
    expect(editStaysInside(outside.name, outside.input, root)).toBe(false);
    expect(editStaysInside('Edit', { file_path: `${root}src/a.ts`, files: [{ path: `${root}src/a.ts` }, {}] }, root)).toBe(false);
  });
});

describe('modes and errors', () => {
  it('maps oIDE’s modes to Codex’s approval policy and sandbox', () => {
    expect(codexModeSettings('default')).toEqual({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    expect(codexModeSettings('acceptEdits')).toEqual({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    expect(codexModeSettings('auto')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write' });
    expect(codexModeSettings('plan')).toEqual({ approvalPolicy: 'untrusted', sandbox: 'read-only' });
    expect(codexModeSettings('bypassPermissions')).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
  });

  it('classifies Codex’s own error kinds (the recorded one, and its documented kinds)', () => {
    const recorded = fixture('badmodel').find((e) => e.msg.method === 'turn/completed')!.msg.params as { turn: { error: { message: string; codexErrorInfo: string } } };
    expect(classifyCodexError(recorded.turn.error)).toBe('model');
    expect(classifyCodexError({ message: 'x', codexErrorInfo: 'usageLimitExceeded' })).toBe('rate-limit');
    expect(classifyCodexError({ message: 'x', codexErrorInfo: 'unauthorized' })).toBe('auth');
    expect(classifyCodexError({ message: 'x', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 500 } } })).toBe('other');
  });
});

/**
 * Background terminals (unified exec), recorded with codex 0.172.0 (`record.mjs background`, `background-terminate`;
 * wiki: codex, "Background terminals"). A command left running keeps its `commandExecution` item open across turns:
 * its tool-result comes in a later turn, under the same tool id. The agent's polls and Ctrl-C
 * (`item/commandExecution/terminalInteraction`) and a stop from `thread/backgroundTerminals/terminate` add no rows.
 */
describe('background terminals (real recordings)', () => {
  const uses = (ev: AgentEventDraft[]) => ev.filter((e): e is Extract<AgentEventDraft, { type: 'tool-use' }> => e.type === 'tool-use');
  const resultOf = (ev: AgentEventDraft[], id: string) => ev.filter((e): e is Extract<AgentEventDraft, { type: 'tool-result' }> => e.type === 'tool-result' && e.toolUseId === id);

  it('replays both recordings without throwing and without unknown events', () => {
    for (const name of ['background', 'background-terminate']) {
      const ev = translate(name);
      expect(ev.filter((e) => e.type === 'unknown'), name).toEqual([]);
    }
  });

  it('a watcher stays open past its turn; the agent stops it with Ctrl-C and its result lands in the next turn', () => {
    const ev = translate('background');
    const tick = uses(ev).find((u) => (u.input as { command?: string }).command === 'node tick.js')!;
    const firstResult = ev.findIndex((e) => e.type === 'result');
    const done = resultOf(ev, tick.toolUseId);
    expect(done).toHaveLength(1);
    expect(ev.indexOf(done[0]!)).toBeGreaterThan(firstResult);
    // Ctrl-C ends the session with exit code 1, so the row is an error holding the whole output.
    expect(done[0]).toMatchObject({ isError: true, content: expect.stringMatching(/^tick 1\ntick 2\n/) });
    const started = fixture('background').find((e) => e.msg.method === 'item/started' && (e.msg.params!.item as { type: string }).type === 'commandExecution')!;
    expect(started.msg.params!.item).toMatchObject({ source: 'unifiedExecStartup', status: 'inProgress', processId: expect.any(String) });
    const stdin = fixture('background').filter((e) => e.msg.method === 'item/commandExecution/terminalInteraction').map((e) => (e.msg.params as { stdin: string }).stdin);
    expect(stdin).toEqual(['', '\u0003']);
  });

  it('thread/backgroundTerminals/terminate ends the item (failed, exit -1); a second terminate finds nothing', () => {
    const entries = fixture('background-terminate');
    const answers = (method: string) => entries.filter((e) => e.dir === 'out' && e.msg.method === method).map((o) => entries.find((e) => e.dir === 'in' && e.msg.id === o.msg.id && !e.msg.method)!.msg.result);
    expect(answers('thread/backgroundTerminals/terminate')).toEqual([{ terminated: true }, { terminated: false }]);
    const lists = answers('thread/backgroundTerminals/list') as Array<{ data: Array<{ processId: string; command: string; osPid: number | null }> }>;
    expect(lists[0]!.data).toEqual([expect.objectContaining({ command: 'node tick.js', processId: expect.any(String), osPid: null })]);
    expect(lists[1]!.data).toEqual([]);
    const ended = entries.find((e) => e.msg.method === 'item/completed' && (e.msg.params!.item as { type: string }).type === 'commandExecution')!;
    expect(ended.msg.params!.item).toMatchObject({ status: 'failed', exitCode: -1 });
    const ev = translate('background-terminate');
    const tick = uses(ev).find((u) => (u.input as { command?: string }).command === 'node tick.js')!;
    expect(resultOf(ev, tick.toolUseId)).toEqual([expect.objectContaining({ isError: true })]);
  });
});
