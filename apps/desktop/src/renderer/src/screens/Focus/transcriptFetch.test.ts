import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { fetchTranscriptEvents, TRANSCRIPT_MAX_PAGES, TRANSCRIPT_PAGE } from './actions';

/** Copy transcript as Markdown: the persisted pages plus the live tail, and the page cap. */

const ev = (seq: number): AgentEvent => ({ type: 'assistant-text', text: `m${seq}`, agentId: 'a1', seq, ts: 1000 + seq }) as AgentEvent;
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ev(from + i));

let db: AgentEvent[] = [];
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command !== 'agents.events') return undefined;
  const { limit, beforeSeq } = input as { limit: number; beforeSeq?: number };
  const older = db.filter((e) => beforeSeq === undefined || e.seq < beforeSeq);
  return older.slice(Math.max(0, older.length - limit));
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

beforeEach(() => {
  invoke.mockClear();
  db = [];
  useAgents.setState({ events: {} });
});

describe('fetchTranscriptEvents', () => {
  it('adds the live tail the database has not got yet, without duplicates', async () => {
    db = range(0, 10);
    useAgents.setState({ events: { a1: range(7, 14) } });
    const { events, truncated } = await fetchTranscriptEvents('a1');
    expect(events.map((e) => e.seq)).toEqual(range(0, 14).map((e) => e.seq));
    expect(truncated).toBe(false);
  });

  it('works without a live tail', async () => {
    db = range(0, 3);
    expect((await fetchTranscriptEvents('a1')).events).toHaveLength(3);
  });

  it('reports a truncated export when the page cap is hit', async () => {
    db = range(0, TRANSCRIPT_PAGE * (TRANSCRIPT_MAX_PAGES + 1));
    const { events, truncated } = await fetchTranscriptEvents('a1');
    // The pages, then a one-event probe for anything older.
    expect(invoke).toHaveBeenCalledTimes(TRANSCRIPT_MAX_PAGES + 1);
    expect(events).toHaveLength(TRANSCRIPT_PAGE * TRANSCRIPT_MAX_PAGES);
    expect(truncated).toBe(true);
  });

  it('a history that exactly fills every page is not truncated', async () => {
    db = range(0, TRANSCRIPT_PAGE * TRANSCRIPT_MAX_PAGES);
    expect((await fetchTranscriptEvents('a1')).truncated).toBe(false);
  });
});
