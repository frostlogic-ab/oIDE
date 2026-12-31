import { describe, expect, it } from 'vitest';
import { VAULT_WORDS } from '@oide/protocol';
import { subagentSteps, toolLabel, toolLineLabel, toolMeta, type ToolCall } from './transcript';

type Answer = { text: string; isError: boolean };
/** From the tools themselves. No typed import: their types need Node's, which code of the window must not see. */
const tools = async (file: string): Promise<Record<string, (outcome: object) => Answer>> => import(new URL(`../../../../../../../../packages/mcp-server/src/${file}.ts`, import.meta.url).href);
const { formatVaultAnswer, formatVaultFetch } = (await tools('vault')) as { formatVaultAnswer: (outcome: object) => Answer; formatVaultFetch: (outcome: object) => Answer };
const { formatVaultRun } = (await tools('vault-run')) as { formatVaultRun: (outcome: object) => Answer };

const NAME = 'npm publish token';
const ID = '0b4f6f0e-6f0a-4c5e-9a39-0d3f4f6f1a2b';
const call = (answer?: Answer, entry = NAME, name = 'mcp__oide__vault_ask'): ToolCall => ({ id: 't1', name, input: { entry }, seq: 1, ...(answer ? { result: { content: answer.text, isError: answer.isError, seq: 2 } } : {}) });
const meta = (answer: Answer) => toolMeta({ key: 't1', calls: [call(answer)] });
const ran = { outcome: 'ran', command: 'npm publish', stdout: { text: 'It ended with exit code 0.', cut: false }, stderr: { text: '', cut: false } } as const;

// The answers as the tools write them, so that a change of their words shows here.
describe('a call of a Vault tool in the transcript', () => {
  it.each([
    ['once', 'allowed once'],
    ['session', 'allowed for this session'],
    ['always', 'always allowed'],
  ] as const)('allowed %s', (how, text) => {
    // The command itself holds the words of another answer.
    const use = { command: 'echo , once. , until the user takes it back' };
    expect(meta(formatVaultAnswer({ outcome: 'allowed', name: NAME, kind: 'token', use, how }))).toEqual({ text, tone: 'ok' });
  });

  it('denied, no answer yet, locked and removed', () => {
    expect(meta(formatVaultAnswer({ outcome: 'denied', name: NAME }))).toEqual({ text: 'denied', tone: 'bad' });
    expect(meta(formatVaultAnswer({ outcome: 'no-answer', name: NAME }))).toEqual({ text: 'no answer yet', tone: 'blocked' });
    expect(meta({ text: VAULT_WORDS.locked, isError: true })).toEqual({ text: 'the vault is locked', tone: 'blocked' });
    expect(meta(formatVaultAnswer({ outcome: 'gone', name: NAME }))).toEqual({ text: 'removed from the vault', tone: 'bad' });
  });

  it('a command that ran says how it ended, whatever its output says', () => {
    expect(meta(formatVaultRun({ ...ran, code: 0 }))).toEqual({ text: 'allowed, exit 0', tone: 'ok' });
    expect(meta(formatVaultRun({ ...ran, code: 1 }))).toEqual({ text: 'allowed, exit 1', tone: 'bad' });
    expect(meta(formatVaultRun({ ...ran, stopped: 'revoked' }))).toEqual({ text: 'allowed, then stopped', tone: 'bad' });
  });

  it('a command on a server also says when ssh did not log in', async () => {
    const { formatVaultSsh } = (await tools('vault-ssh')) as { formatVaultSsh: (outcome: object) => Answer };
    const ssh = { ...ran, command: 'deploy@web.example.com: uptime' };
    const label = (o: object) => toolMeta({ key: 't1', calls: [call(formatVaultSsh(o), NAME, 'mcp__oide__vault_ssh')] });
    expect(label({ ...ssh, code: 0, signed: true })).toEqual({ text: 'allowed, exit 0', tone: 'ok' });
    expect(label({ ...ssh, code: 255, signed: false })).toEqual({ text: 'allowed, not logged in', tone: 'bad' });
    expect(label({ ...ssh, code: 255, signed: true })).toEqual({ text: 'allowed, exit 255', tone: 'bad' });
    expect(label({ ...ssh, signed: true, stopped: 'locked' })).toEqual({ text: 'allowed, then stopped', tone: 'bad' });
  });

  it('a web request says what the service answered, or why there is no answer', () => {
    const answered = { outcome: 'answered', headers: [], cookiesLeftOut: false, body: { text: 'You can use x at y, once. It ended with exit code 0.' } };
    expect(meta(formatVaultFetch({ ...answered, status: 200 }))).toEqual({ text: 'allowed, answer 200', tone: 'ok' });
    expect(meta(formatVaultFetch({ ...answered, status: 403 }))).toEqual({ text: 'allowed, answer 403', tone: 'bad' });
    const why = (w: string) => meta(formatVaultFetch({ outcome: 'stopped', why: w })).text;
    expect(['revoked', 'locked', 'quit', 'removed', 'archived'].map(why)).toEqual(Array(5).fill('allowed, then stopped'));
    expect(['not-sent', 'certificate', 'timed-out', 'connection'].map(why)).toEqual(['allowed, not sent', 'allowed, not sent', 'allowed, no full answer', 'allowed, connection failed']);
    expect(meta(formatVaultFetch({ outcome: 'denied', name: NAME }))).toEqual({ text: 'denied', tone: 'bad' });
  });

  it('a mistake in the call shows its own text', () => {
    expect(meta({ text: 'There is no such entry.', isError: true })).toEqual({ text: 'There is no such entry.', tone: 'bad' });
  });

  it('names the entry, in both spellings and also when the agent gave its id', () => {
    expect(toolLabel('mcp__oide__vault_ask', { entry: NAME })).toBe('Vault npm publish token');
    expect(toolLabel('mcp_oide_vault_run', { entry: 'a\u202Eb' })).toBe('Vault a[U+202E]b');
    expect(toolLabel('mcp_oide_vault_list', {})).toBe('List the vault');
    expect(toolLabel('mcp__oide__vault_ask', { entry: ID })).toBe('Vault entry');
    expect(toolLineLabel({ key: 't1', calls: [call(formatVaultAnswer({ outcome: 'denied', name: NAME }), ID)] })).toBe('Vault npm publish token');
  });

  it('a subagent’s call waits for the person too, and says what came of it', () => {
    const use = { type: 'tool-use', agentId: 'a', seq: 1, ts: 1, toolUseId: 't1', name: 'mcp__oide__vault_ask', input: { entry: NAME } } as const;
    expect(subagentSteps([use], { status: 'running', waitsForVault: true })[0]).toMatchObject({ state: 'need', meta: 'waiting for you' });
    const { text, isError } = formatVaultAnswer({ outcome: 'denied', name: NAME });
    expect(subagentSteps([use, { type: 'tool-result', agentId: 'a', seq: 2, ts: 2, toolUseId: 't1', content: text, isError }], { status: 'running' })[0]).toMatchObject({ state: 'error', meta: 'denied' });
  });
});
