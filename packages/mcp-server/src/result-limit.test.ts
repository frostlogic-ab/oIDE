import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CardsApproveAnswer } from '@oide/protocol';
import { cutAnswer, limitResult, ORCHESTRATOR_RESULT_MAX, pathSteps, readResult, ResultStore } from './result-limit.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers } from './types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed answers, read field by field
type Any = Record<string, any>;
const cards = (n: number, body = 900) => Array.from({ length: n }, (_, i) => ({ id: `c_${i}`, title: `Card ${i}`, column: 'Proposed', body: `${i}:${'x'.repeat(body)}` }));
const cut = (v: unknown, wanted?: ReadonlySet<string>) => {
  const out = cutAnswer(JSON.stringify(v), 'res_1', ORCHESTRATOR_RESULT_MAX, wanted);
  expect(out.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
  return JSON.parse(out) as Any;
};

describe('cutAnswer', () => {
  it('keeps the shape, the fields and every id and title; texts keep their start, marked', () => {
    const out = cut({ id: 'b1', title: 'Backlog', cards: cards(40) });
    expect(out._cut).toMatchObject({ resultId: 'res_1', characters: expect.any(Number), note: expect.stringMatching(/result_read \{ id: "res_1", path \}/) });
    expect(out).toMatchObject({ id: 'b1', title: 'Backlog' });
    expect(out.cards.map((c: Any) => [c.id, c.title, c.column])).toEqual(cards(40).map((c) => [c.id, c.title, 'Proposed']));
    expect(out.cards[7].body).toMatch(/^7:x+… \[\d+ more characters left out\]$/);
  });

  it('uses the room it has for one long text', () => {
    const out = cutAnswer(JSON.stringify({ meta: { id: 'a1' }, content: 'y'.repeat(50_000) }), 'res_1');
    expect(out.length).toBeGreaterThan(ORCHESTRATOR_RESULT_MAX - 200);
    expect(out.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
  });

  it('a long list keeps its first items whole and only ids and titles of the rest', () => {
    const out = cut({ cards: cards(150), results: [{ op: 'move_card', ok: true, cardId: 'c_3' }] });
    expect(out.cards).toHaveLength(150);
    expect(out.cards[0].column).toBe('Proposed');
    expect(out.cards[149]).toEqual({ id: 'c_149', title: 'Card 149' });
    expect(out.cards_left_out).toMatch(/^items from \[\d+\] on show only ids, titles and names$/);
    expect(out.results[0]).toMatchObject({ ok: true, cardId: 'c_3' });
  });

  it('a list stays a list, with the note as its last item', () => {
    const out = cut(cards(60)) as unknown as Any[];
    expect(out[0]).toMatchObject({ id: 'c_0', title: 'Card 0' });
    expect(out.at(-1)!._cut.resultId).toBe('res_1');
    const numbers = cut(Array.from({ length: 20_000 }, (_, i) => i)) as unknown as Any[];
    expect(numbers.slice(0, 3)).toEqual([0, 1, 2]);
    expect(numbers.at(-1)!._cut.leftOut).toMatch(/of 20000 items left out/);
  });

  it('when not every id fits, the limit wins: results and the ids asked for stay, and the note counts the rest', () => {
    const out = cut({ ok: true, untilText: '14:00', cards: cards(3_000), results: [{ ok: true, cardId: 'c_2999' }] }, new Set(['c_2500']));
    expect(out).toMatchObject({ ok: true, untilText: '14:00', results: [{ ok: true, cardId: 'c_2999' }] });
    const ids = out.cards.map((c: Any) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['c_0', 'c_2500', 'c_2999']));
    expect(out._cut.entriesLeftOut).toBe(`${3_000 - ids.length} more entries with an id or outcome left out`);
    expect(out.cards_left_out).toContain(`${3_000 - ids.length} of 3000 items left out`);
  });

  it('a cut cards_approve answer still parses as one', () => {
    const blockedBy = Array.from({ length: 60 }, (_, i) => `Blocking card ${i} ${'z'.repeat(150)}`);
    const answer = { outcome: 'approved', cards: Array.from({ length: 20 }, (_, i) => ({ cardId: `c_${i}`, title: `Card ${i}`, result: 'approved', blockedBy })), say: 'Approved 20 cards.' };
    const parsed = CardsApproveAnswer.parse(cut(answer));
    expect(parsed.cards.map((c) => [c.cardId, c.result])).toEqual(answer.cards.map((c) => [c.cardId, 'approved']));
  });

  it('plain text and a JSON text keep their start and the same note', () => {
    const plain = cutAnswer('line\n'.repeat(9_000), 'res_1');
    expect(plain.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
    expect(plain).toMatch(/^line\nline\n/);
    expect(plain).toContain('result_read { id: "res_1"');
    expect(cut('q'.repeat(30_000))).toMatchObject({ _cut: { resultId: 'res_1' }, text: expect.stringMatching(/^q+… \[/) });
  });

  it('never breaks on odd shapes', () => {
    cut(Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`key${i}`, i])));
    cut({ a: Array.from({ length: 500 }, () => Array.from({ length: 50 }, () => 'text')) });
    cut({ cards: Array.from({ length: 400 }, (_, i) => ({ id: `${i}${'i'.repeat(2_000)}`, title: 't'.repeat(2_000) })) }, new Set(['x']));
    cut({ t: '"\\\n😀'.repeat(9_000) });
  });
});

describe('limitResult', () => {
  it('leaves an answer within the limit and an image alone', () => {
    const small = { content: [{ type: 'text' as const, text: 'x'.repeat(ORCHESTRATOR_RESULT_MAX) }] };
    expect(limitResult(small, () => 'res_1')).toBe(small);
    const image = { type: 'image' as const, data: 'A'.repeat(90_000), mimeType: 'image/png' };
    const out = limitResult({ content: [{ type: 'text' as const, text: JSON.stringify({ card: cards(1, 40_000)[0] }) }, { type: 'text' as const, text: 'Image a.png:' }, image] }, () => 'res_1');
    expect(out.content.slice(1)).toEqual([{ type: 'text', text: 'Image a.png:' }, image]);
    expect(out.content.reduce((n, c) => n + (c.type === 'text' ? c.text.length : 0), 0)).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
  });

  it('says to ask for less when the answer is too large to keep', () => {
    const out = limitResult({ content: [{ type: 'text' as const, text: JSON.stringify({ t: 'x'.repeat(20_000) }) }] }, () => undefined);
    const note = JSON.parse((out.content[0] as { text: string }).text)._cut;
    expect(note.resultId).toBeUndefined();
    expect(note.note).toMatch(/ask for less/);
  });
});

describe('ResultStore', () => {
  it('keeps the newest within both limits, per agent', () => {
    const s = new ResultStore({ results: 3, bytes: 100 });
    const ids = ['a', 'b', 'c', 'd'].map((t) => s.keep('o', t.repeat(10))!);
    expect(ids.map((id) => s.get('o', id)?.[0])).toEqual([undefined, 'b', 'c', 'd']);
    expect(s.get('other', ids[3]!)).toBeUndefined();
    const big = s.keep('o', 'e'.repeat(85))!;
    expect(s.size).toBe(2);
    expect(s.get('o', big)).toHaveLength(85);
    expect(s.keep('o', 'f'.repeat(101))).toBeUndefined();
    s.clear('other');
    expect(s.size).toBe(2);
    s.clear();
    expect(s.size).toBe(0);
  });
});

describe('readResult', () => {
  const full = JSON.stringify({ cards: cards(60), files: { 'src/a.ts': 'A' } });
  const read = (path?: string, more: Any = {}, text: string | undefined = full) => {
    const r = readResult(text, { id: 'res_1', ...(path === undefined ? {} : { path }), ...more });
    expect(r.text.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
    return r;
  };

  it('reads a part at a path, by index, by id and with a quoted key', () => {
    expect(JSON.parse(read('cards[12]').text)).toEqual({ id: 'res_1', path: 'cards[12]', value: cards(60)[12] });
    expect(JSON.parse(read('$.cards[c_12].title').text).text).toBe('Card 12');
    expect(JSON.parse(read('files["src/a.ts"]').text).text).toBe('A');
    expect(pathSteps('a[')).toBeUndefined();
  });

  it('pages a long list and slices a long text until the end', () => {
    const items: unknown[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page = JSON.parse(read('cards', { offset }).text) as Any;
      items.push(...page.value);
      offset = page.next;
    }
    expect(items).toEqual(cards(60));
    expect(JSON.parse(read('cards', { offset: 5, limit: 2 }).text)).toMatchObject({ items: 60, offset: 5, next: 7, value: [{ id: 'c_5' }, { id: 'c_6' }] });

    const long = '"q"\n😀'.repeat(7_000);
    let back = '';
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const slice = JSON.parse(read('t', { offset }, JSON.stringify({ t: long })).text) as Any;
      back += slice.text;
      offset = slice.next;
    }
    expect(back).toBe(long);
    expect(JSON.parse(read(undefined, { offset: 3, limit: 4 }, 'plain text answer').text)).toMatchObject({ text: 'in t', next: 7 });
  });

  it('cuts a part that is itself too long', () => {
    const big = JSON.stringify({ list: [{ id: 'a', body: 'x'.repeat(40_000) }, { id: 'b' }] });
    expect(JSON.parse(read('list', {}, big).text)).toMatchObject({ next: 1, value: [{ id: 'a' }], note: expect.stringMatching(/longer path/) });
    expect(JSON.parse(read('list[0]', {}, big).text)).toMatchObject({ value: { id: 'a' }, note: expect.stringMatching(/longer path/) });
    expect(JSON.parse(read('', {}, big).text).value.list).toHaveLength(2);
  });

  it('says what is there when a path is not, and to run the command again when the answer is gone', () => {
    expect(read('cards[99]')).toMatchObject({ isError: true, text: expect.stringMatching(/list of 60 items/) });
    expect(read('cards[1].nope')).toMatchObject({ isError: true, text: expect.stringMatching(/It has: id, title, column, body/) });
    expect(read('constructor').isError).toBe(true);
    expect(read('cards[1].title.x').text).toMatch(/offset and limit/);
    expect(readResult(undefined, { id: 'res_0' })).toMatchObject({ isError: true, text: expect.stringMatching(/Run the command again/) });
  });
});

describe('the limit in the MCP server (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });
  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
  const agents = cards(80);

  async function setup() {
    const logged: unknown[] = [];
    const isOrchestrator = (id: string) => id === 'agt-orch';
    const server = new OideMcpServer({
      appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-limit-')),
      log: (...a) => void logged.push(a),
      agents: { canStart: () => true, list: () => ({ agents }) } as never,
      orchestratorCommands: { isOrchestrator, list: () => ({ areas: [], note: '' }), invoke: async () => ({ ok: true, value: agents }) },
    });
    servers.push(server);
    await server.start();
    const connect = async (id: string, h = handlers) => {
      const reg = await server.registerAgent(id, h, {}, {});
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      return client;
    };
    return { server, logged, connect, orch: await connect('agt-orch'), plain: await connect('agt-plain') };
  }

  it('cuts any tool for the orchestrator, gives an ordinary agent the full answer, and result_read reads the rest', async () => {
    const { server, logged, orch, plain } = await setup();
    expect(JSON.parse(textOf(await plain.callTool({ name: 'agents_list', arguments: {} })))).toEqual({ agents });
    expect(server.keptResults).toBe(0);

    const list = textOf(await orch.callTool({ name: 'agents_list', arguments: {} }));
    expect(list.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
    const { resultId } = JSON.parse(list)._cut;
    const part = await orch.callTool({ name: 'result_read', arguments: { id: resultId, path: 'agents[70]' } });
    expect(JSON.parse(textOf(part)).value).toEqual(agents[70]);

    const invoked = JSON.parse(textOf(await orch.callTool({ name: 'oide_invoke', arguments: { command: 'agents.list' } })));
    expect(invoked[0].id).toBe('c_0');
    expect(server.keptResults).toBe(2);
    expect(JSON.stringify(logged)).not.toContain('Card 1');
  });

  it('result_read: listed for and answered to the orchestrator only, and a dropped id says to run the command again', async () => {
    const { server, orch, plain } = await setup();
    const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);
    expect(await names(orch)).toContain('result_read');
    expect(await names(plain)).not.toContain('result_read');
    const { resultId } = JSON.parse(textOf(await orch.callTool({ name: 'agents_list', arguments: {} })))._cut;
    const refused = await plain.callTool({ name: 'result_read', arguments: { id: resultId } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/only for oIDE's orchestrator/);
    server.clearResults();
    const gone = await orch.callTool({ name: 'result_read', arguments: { id: resultId } });
    expect(gone.isError).toBe(true);
    expect(textOf(gone)).toMatch(/Run the command again/);
    expect((await orch.callTool({ name: 'result_read', arguments: { id: resultId, offset: -1 } })).isError).toBe(true);
  });

  it("never cuts a permission answer: the CLI runs the input it holds", async () => {
    const { server, connect } = await setup();
    const orch = await connect('agt-orch', { ...handlers, onPermissionRequest: (r) => void setTimeout(() => server.answer(r.requestId, { requestId: r.requestId, behavior: 'allow', always: false }), 0) });
    const input = { file_path: '/a', content: 'z'.repeat(40_000) };
    const r = await orch.callTool({ name: 'permission_prompt', arguments: { tool_name: 'Write', input, tool_use_id: 't1' } });
    expect(JSON.parse(textOf(r))).toEqual({ behavior: 'allow', updatedInput: input });
    expect(server.keptResults).toBe(0);
  });
});
