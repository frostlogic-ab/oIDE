import { describe, expect, it } from 'vitest';
import { MESSAGE_ARTIFACT_LIMIT, UserMessage } from './agent.js';
import { Commands } from './ipc.js';

/** Messages oIDE writes itself ("Sent by oIDE") can never come from the renderer. */
describe('agents.send refuses oIDE-only message kinds', () => {
  const sha = 'abc1234def5678';
  const send = (message: unknown) => Commands['agents.send'].input.safeParse({ agentId: 'agt-1', message });

  it('refuses merge-conflicts and ci-failure', () => {
    expect(send({ kind: 'merge-conflicts', target: 'main', targetSha: sha, mergeRef: 'main' }).success).toBe(false);
    expect(send({ kind: 'ci-failure', pr: 1, url: 'https://github.com/o/r/pull/1', headSha: sha }).success).toBe(false);
  });

  it('refuses check-failure (the verification gate writes it in main)', () => {
    const msg = { kind: 'check-failure', round: 1, maxRounds: 3, failed: [{ name: 'pnpm test', status: 'failed', exitCode: 1, output: 'boom' }] };
    // A well-formed message: refused for its kind, not its shape.
    expect(UserMessage.safeParse(msg).success).toBe(true);
    const r = send(msg);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('merge-conflicts, ci-failure, check-failure and oide-notice messages are sent by oIDE only');
  });

  it('refuses oide-notice (the overlap watcher writes it in main)', () => {
    const msg = { kind: 'oide-notice', notice: 'overlap', peer: { title: 'Other agent' }, files: ['src/x.ts'], total: 1 };
    expect(UserMessage.safeParse(msg).success).toBe(true);
    expect(send(msg).success).toBe(false);
  });

  it('refuses a peer note (message_agent goes through main only), and bounds its text to 600 characters', () => {
    const msg = { kind: 'oide-notice', notice: 'message', from: { agentId: 'agt-a', title: 'Other agent' }, text: 'Use barFoo.' };
    expect(UserMessage.safeParse(msg).success).toBe(true);
    expect(send(msg).success).toBe(false);
    expect(UserMessage.safeParse({ ...msg, text: 'x'.repeat(601) }).success).toBe(false);
  });

  it('refuses a landed oide-notice too', () => {
    const msg = { kind: 'oide-notice', notice: 'landed', landed: { title: 'A', sha: 'abc1234' }, files: ['src/x.ts'], total: 1, base: 'main', remote: false, conflicts: true };
    expect(UserMessage.safeParse(msg).success).toBe(true);
    expect(send(msg).success).toBe(false);
  });

  it('accepts a plain text message', () => {
    expect(send({ kind: 'text', text: 'hello' }).success).toBe(true);
  });
});

describe('agents.send carries several artifacts on one artifact message', () => {
  const send = (message: unknown) => Commands['agents.send'].input.safeParse({ agentId: 'agt-1', message });

  it('accepts artifactIds, in the order picked', () => {
    const r = send({ kind: 'artifact', artifactIds: ['a', 'b'], note: 'Use both' });
    expect(r.success).toBe(true);
    expect(r.data?.message).toEqual({ kind: 'artifact', artifactIds: ['a', 'b'], note: 'Use both' });
  });

  it('still accepts the old single artifactId and normalises it to artifactIds', () => {
    const r = send({ kind: 'artifact', artifactId: 'a' });
    expect(r.success).toBe(true);
    expect(r.data?.message).toEqual({ kind: 'artifact', artifactIds: ['a'] });
  });

  it(`accepts ${MESSAGE_ARTIFACT_LIMIT} ids and refuses more`, () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `art-${i}`);
    expect(send({ kind: 'artifact', artifactIds: ids(MESSAGE_ARTIFACT_LIMIT) }).success).toBe(true);
    expect(send({ kind: 'artifact', artifactIds: ids(MESSAGE_ARTIFACT_LIMIT + 1) }).success).toBe(false);
    expect(MESSAGE_ARTIFACT_LIMIT).toBe(10);
  });

  it('refuses an empty list, duplicate ids, both fields, or neither', () => {
    expect(send({ kind: 'artifact', artifactIds: [] }).success).toBe(false);
    expect(send({ kind: 'artifact', artifactIds: ['a', 'b', 'a'] }).success).toBe(false);
    expect(send({ kind: 'artifact', artifactIds: ['a'], artifactId: 'a' }).success).toBe(false);
    expect(send({ kind: 'artifact', note: 'nothing attached' }).success).toBe(false);
  });

  it('parses a stored message with the old field the same way (UserMessage itself)', () => {
    expect(UserMessage.parse({ kind: 'artifact', artifactId: 'a', note: 'n' })).toEqual({ kind: 'artifact', artifactIds: ['a'], note: 'n' });
  });
});
