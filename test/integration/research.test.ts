import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { researchTitle, type AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Research with an agent (ADR 0056; apps/desktop/src/main/services/research.ts) through the real IPC router and
 * services, with tools/fake-claude as the agent: artifacts.startResearch creates the research record and starts
 * its research agent (the research contract, the brief as its first message, no Max running slot); a new
 * conversation on the record is a research agent too; Spawn cannot start one; oIDE's MCP server refuses the
 * research agent cards and new artifacts.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
type ToolResult = { isError?: boolean; content: Array<{ text: string }> };

describe('research (main services, fake-claude)', () => {
  it('starts a research record and its research agent; its conversations stay research agents; Spawn and the MCP tools refuse what it may not do', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const record = join(h.userData, 'fake-claude-record.jsonl');
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { extraFlags: `--fake-record ${JSON.stringify(record)}` } } });
    const launchPrompt = (agentId: string) =>
      waitFor(() => {
        if (!existsSync(record)) return undefined;
        for (const line of readFileSync(record, 'utf8').split(/\r?\n/).filter(Boolean)) {
          const r = JSON.parse(line) as { argv?: string[] };
          const i = r.argv?.indexOf('--append-system-prompt') ?? -1;
          const prompt = i >= 0 ? r.argv![i + 1] : undefined;
          if (prompt?.includes(`oIDE agent id ${agentId}`)) return prompt;
        }
        return undefined;
      }, `the launch of ${agentId}`);

    // A slow agent holds the only running slot.
    const [slow] = await h.call('agents.spawn', { projectId: p.id, title: 'Busy', goal: 'Count [fake-scenario:slow]', mode: 'default', strategy });
    await waitFor(async () => (await live(h, slow!.id))?.status === 'running', 'slow agent running');

    const board = await h.call('artifacts.create', { title: 'Roadmap', kind: 'board', projectId: p.id, location: 'app-data' });
    const folder = await h.call('artifacts.folderCreate', { name: 'Research' });
    const question = 'Should we add SSO?\nFor teams on the Pro plan.';
    const { meta, agent } = await h.call('artifacts.startResearch', { projectId: p.id, question, from: board.id, folderId: folder.id, source: 'board_header', context: [{ kind: 'url', url: 'https://example.com/sso' }] });
    expect(meta).toMatchObject({ kind: 'doc', title: researchTitle(question), projectId: p.id, research: { question, from: board.id } });
    expect((await h.call('artifacts.folders', {})).placement[meta.id]).toBe(folder.id);
    expect((await h.call('artifacts.get', { id: meta.id })).content).toContain('## Recommendation');
    expect(agent).toMatchObject({ artifactId: meta.id, workIn: 'artifact-folder', purpose: 'research', title: researchTitle(question) });

    // The research contract, not the plain artifact one.
    const prompt = await launchPrompt(agent.id);
    expect(prompt).toContain('research agent');
    expect(prompt).toContain('of one oIDE research record');
    // Its first message is the brief, with the question and the link.
    const first = await waitFor(async () => (await h.call('agents.events', { agentId: agent.id, limit: 500 })).find((e) => e.type === 'user-text'), 'the first message');
    expect(first).toMatchObject({ text: expect.stringContaining('Research this question') });
    expect((first as { text: string }).text).toContain('Should we add SSO?');
    expect((first as { text: string }).text).toContain('- https://example.com/sso');
    // No Max running slot: it runs while the slow agent holds the only one.
    const idle = await waitFor(async () => {
      const s = await live(h, agent.id);
      return s && s.status === 'ready-for-review' && s;
    }, 'research agent idle');
    expect(idle.status).not.toBe('queued');
    expect((await live(h, slow!.id))?.status).toBe('running');

    // Another conversation on the record is a research agent too.
    const next = await h.call('artifacts.startAgent', { id: meta.id, text: 'Look at SAML too.' });
    expect(next).toMatchObject({ artifactId: meta.id, purpose: 'research' });
    expect(h.services.store.agents.get(next.id)?.spec.purpose).toBe('research');
    expect(await launchPrompt(next.id)).toContain('of one oIDE research record');
    expect(await h.fails('artifacts.startAgent', { id: meta.id, text: 'On Codex', provider: 'codex' })).toBe('invalid_input');

    // Spawn cannot start a research agent.
    expect(
      await h.fails('agents.spawn', { projectId: p.id, title: 'Research', goal: 'Research', workIn: 'artifact-folder', artifactId: meta.id, purpose: 'research', mode: 'default', strategy }),
    ).toBe('invalid_input');

    // oIDE's MCP server refuses the research agent cards and new artifacts; the board does not change.
    const before = (await h.services.artifacts.readBoard(board.id)).board;
    const reg = await h.services.mcp.registerAgent(agent.id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId: p.id });
    const client = new Client({ name: 'research', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
    for (const [name, args] of [
      ['board_update', { id: board.id, ops: [{ op: 'add_card', title: 'Add SSO' }] }],
      ['artifacts_create', { title: 'New', kind: 'doc', content: '# New' }],
    ] as const) {
      const res = (await client.callTool({ name, arguments: args })) as ToolResult;
      expect(res.isError, name).toBe(true);
      expect(res.content[0]!.text, name).toMatch(/only your research record/);
    }
    await client.close();
    expect((await h.services.artifacts.readBoard(board.id)).board).toEqual(before);
    expect((await h.call('artifacts.list', { projectId: p.id })).map((a) => a.id).sort()).toEqual([board.id, meta.id].sort());

    await h.call('agents.stop', { agentId: slow!.id }).catch(() => undefined);
  }, 90_000);

  it('refuses before anything is created', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const count = async () => (await h.call('artifacts.list', {})).length;
    expect(await h.fails('artifacts.startResearch', { projectId: p.id, question: 'Q?', source: 'artifacts', folderId: 'nope' })).toBe('not_found');
    expect(await h.fails('artifacts.startResearch', { projectId: p.id, question: 'Q?', source: 'artifacts', context: [{ kind: 'file', path: '../outside.txt' }] })).toBe('invalid_input');
    expect(await h.fails('artifacts.startResearch', { projectId: 'nope', question: 'Q?', source: 'artifacts' })).toBe('not_found');
    const other = await h.call('artifacts.create', { title: 'Loose', kind: 'doc', location: 'app-data' });
    expect(await h.fails('artifacts.startResearch', { projectId: p.id, question: 'Q?', source: 'artifacts', from: other.id })).toBe('invalid_input');
    expect(await count()).toBe(1);
  }, 60_000);
});
