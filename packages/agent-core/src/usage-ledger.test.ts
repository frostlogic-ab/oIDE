import { describe, expect, it } from 'vitest';
import type { AgentEventDraft, TokenUsage } from '@oide/protocol';
import { parseTranscript } from './parser.js';
import { UsageLedger } from './usage-ledger.js';
import { fixture } from '../test/helpers.js';

function run(name: string): AgentEventDraft[] {
  const ledger = new UsageLedger();
  return parseTranscript(fixture(name)).flatMap((d) => ledger.filter(d));
}

function sum(events: AgentEventDraft[], pick: (e: Extract<AgentEventDraft, { type: 'usage' }>) => boolean = () => true): TokenUsage {
  const t = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  for (const e of events) {
    if (e.type !== 'usage' || !pick(e)) continue;
    t.input += e.usage.input;
    t.output += e.usage.output;
    t.cacheRead += e.usage.cacheRead;
    t.cacheCreation += e.usage.cacheCreation;
  }
  return t;
}

describe('UsageLedger', () => {
  it('counts each message once though the CLI repeats its usage on every content block', () => {
    const raw = parseTranscript(fixture('real-subagent.jsonl'));
    // The fixture really does repeat: 9 assistant lines, 5 distinct messages.
    expect(raw.filter((e) => e.type === 'usage' && !e.totalsOnly)).toHaveLength(9);
    const out = run('real-subagent.jsonl').filter((e) => e.type === 'usage' && !e.totalsOnly);
    expect(out).toHaveLength(5);
    expect(new Set(out.map((e) => (e.type === 'usage' ? `${e.parentToolUseId ?? ''}:${e.messageId}` : '')))).toHaveProperty('size', 5);
  });

  it("matches the CLI's own session totals: lead turns from the result, subagent input and cache from its messages", () => {
    const t = sum(run('real-subagent.jsonl'));
    // The last result's cumulative modelUsage for the session: inputTokens 10, cacheReadInputTokens 170039,
    // cacheCreationInputTokens 82342, outputTokens 922. Subagent output is only what its messages report.
    expect(t.input).toBe(10);
    expect(t.cacheRead).toBe(170039);
    expect(t.cacheCreation).toBe(82342);
    expect(t.output).toBe(521 + 57 + 17 + 3);
  });

  it('adds the output the per-message usage leaves out, as a totals-only event after the result', () => {
    const out = run('real-basic-multiturn.jsonl');
    expect(sum(out)).toEqual({ input: 8, output: 4 + 157 + 8, cacheRead: 54322 + 58201, cacheCreation: 37555 + 58201 + 92 });
    const i = out.findIndex((e) => e.type === 'usage' && e.totalsOnly);
    expect(out[i - 1]?.type).toBe('result');
    expect(out[i]).toMatchObject({ model: 'claude-sonnet-5-5', usage: { input: 0, output: 131, cacheRead: 0, cacheCreation: 0 } });
  });

  it('passes totals-only usage (ACP) through untouched', () => {
    const e: AgentEventDraft = { type: 'usage', usage: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, totalsOnly: true };
    const ledger = new UsageLedger();
    expect(ledger.filter(e)).toEqual([e]);
    expect(ledger.filter(e)).toEqual([e]);
  });
});
