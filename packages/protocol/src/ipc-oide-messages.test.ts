import { describe, expect, it } from 'vitest';
import { UserMessage } from './agent.js';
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
