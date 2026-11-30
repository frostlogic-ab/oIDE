import { describe, expect, it } from 'vitest';
import { JsonRpcClosedError, JsonRpcPeer, JsonRpcRequestError, JsonRpcTimeoutError } from './jsonrpc.js';

function peer(onRequest: (r: { method: string; params: unknown }) => Promise<unknown> = async () => ({})) {
  const sent: Record<string, unknown>[] = [];
  const notes: [string, unknown][] = [];
  let open = true;
  const p = new JsonRpcPeer({ write: (l) => (open ? (sent.push(JSON.parse(l)), true) : false), onRequest, onNotification: (m, x) => notes.push([m, x]) });
  return { p, sent, notes, close: () => (open = false) };
}

describe('JsonRpcPeer', () => {
  it('matches responses to requests by id, in any order', async () => {
    const { p, sent } = peer();
    const a = p.request('a', {});
    const b = p.request('b', {});
    p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: sent[1]!.id, result: 'B' }));
    p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: sent[0]!.id, result: 'A' }));
    expect(await a).toBe('A');
    expect(await b).toBe('B');
  });

  it('rejects with the error the other side sent', async () => {
    const { p, sent } = peer();
    const a = p.request('session/set_model', {});
    p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: sent[0]!.id, error: { code: -32602, message: 'Unknown model ID: x' } }));
    const err = await a.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JsonRpcRequestError);
    expect((err as JsonRpcRequestError).code).toBe(-32602);
  });

  it('answers the other side’s requests, and errors when the handler throws', async () => {
    const { p, sent } = peer(async (r) => {
      if (r.method === 'boom') throw new JsonRpcRequestError('boom', { code: -32601, message: 'nope' });
      return { ok: r.params };
    });
    p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ask', params: 1 }));
    p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 'x', method: 'boom' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 7, result: { ok: 1 } });
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 'x', error: { code: -32601, message: 'nope' } });
  });

  it('delivers notifications and ignores lines that are not JSON-RPC', () => {
    const { p, notes } = peer();
    expect(p.handleLine('not json')).toBe(false);
    expect(p.handleLine('[1,2]')).toBe(false);
    expect(p.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { a: 1 } }))).toBe(true);
    expect(notes).toEqual([['session/update', { a: 1 }]]);
  });

  it('times out, and fails every waiting request when closed', async () => {
    const { p } = peer();
    await expect(p.request('slow', {}, 10)).rejects.toBeInstanceOf(JsonRpcTimeoutError);
    const waiting = p.request('x', {});
    p.close();
    await expect(waiting).rejects.toBeInstanceOf(JsonRpcClosedError);
    await expect(p.request('y', {})).rejects.toBeInstanceOf(JsonRpcClosedError);
    expect(p.notify('z', {})).toBe(false);
  });

  it('fails a request at once when the stream is closed', async () => {
    const { p, close } = peer();
    close();
    await expect(p.request('a', {})).rejects.toBeInstanceOf(JsonRpcClosedError);
  });
});
