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

  it.each(['in web mode', 'on the desktop'])('web_read is offered %s, and reads only for a subagent (ADR 0072)', async (where) => {
    const unused = () => Promise.reject(new Error('not used'));
    const h = await startHarness({ confirm: 'accept', ...(where === 'on the desktop' ? { platform: { capturePage: unused, capturePublicPage: unused } } : {}) });
    open.push(h);
    const repo = makeRepo();
    dirs.push(h.userData, repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const { agent } = await h.call('artifacts.startResearch', { projectId: p.id, question: 'What are the limits?', source: 'artifacts' });
    // Its launch registers it too: two at the same time would each make a secret, and the later one counts.
    await waitFor(async () => (await live(h, agent.id))?.status === 'ready-for-review', 'research agent idle');
    const reg = await h.services.mcp.registerAgent(agent.id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId: p.id });
    const client = new Client({ name: 'research', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('web_read');
    expect(names.includes('web_capture')).toBe(where === 'on the desktop');

    const call = async (by: 'lead' | 'subagent', url: string) => {
      const toolUseId = `toolu_${by}`;
      const args = { url };
      (h.services.agents.supervisor as unknown as { fire(name: 'event', e: unknown): void }).fire('event', { agentId: agent.id, seq: 1000, ts: Date.now(), type: 'tool-use', toolUseId, name: 'mcp__oide__web_read', input: args, ...(by === 'subagent' ? { parentToolUseId: 'toolu_agent' } : {}) });
      return (await client.callTool({ name: 'web_read', arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } })) as ToolResult;
    };
    expect(await call('lead', 'https://example.com/')).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('only for your subagents') }] });
    // A subagent's call goes on to the address, which is refused before anything is looked up.
    expect(await call('subagent', 'https://localhost/')).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('names this computer or the local network') }] });
    await client.close();
  }, 60_000);

  it('hands over when the person allows it: research_handoff starts the planning agent, or a new design and its agent; a Deny starts nothing', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    const board = await h.call('artifacts.create', { title: 'Roadmap', kind: 'board', projectId: p.id, location: 'app-data' });
    const folder = await h.call('artifacts.folderCreate', { name: 'Research' });
    const { meta: record, agent } = await h.call('artifacts.startResearch', { projectId: p.id, question: 'Should we add SSO?', from: board.id, folderId: folder.id, source: 'board_header' });
    const idle = () => waitFor(async () => (await live(h, agent.id))?.status === 'ready-for-review', 'research agent idle');
    await idle();
    const boardBefore = (await h.services.artifacts.readBoard(board.id)).board;
    const lastText = async () =>
      (await h.call('agents.events', { agentId: agent.id, limit: 500 }))
        .filter((e) => e.type === 'assistant-text')
        .map((e) => (e as { text: string }).text)
        .pop() ?? '';
    /** One turn of the research agent that calls research_handoff, answered as the person. */
    const handOver = async (args: object, behavior: 'allow' | 'deny') => {
      await h.call('agents.send', { agentId: agent.id, message: { kind: 'text', text: `Please do it.
[fake-scenario:research-handoff]
HANDOFF ${JSON.stringify(args)}` } });
      const asking = await waitFor(async () => {
        const s = await live(h, agent.id);
        return s?.status === 'needs-permission' && s.pendingPermission && s;
      }, 'the hand-over prompt');
      const req = asking.pendingPermission!;
      expect(req).toMatchObject({ toolName: 'mcp__oide__research_handoff' });
      expect(req.suggestedRule).toBeUndefined();
      await h.call('agents.answerPermission', { agentId: agent.id, answer: { requestId: req.requestId, behavior, ...(behavior === 'deny' ? { message: 'Not now' } : {}) } });
      await idle();
      return { summary: req.summary, reply: await lastText() };
    };
    const before = new Set((await h.call('agents.list', undefined)).map((a) => a.id));
    const newAgents = async () => (await h.call('agents.list', undefined)).filter((a) => !before.has(a.id));

    // Cards: the board's planning agent, with the record in its context; the research agent wrote nothing on the board.
    const cards = await handOver({ to: 'cards', brief: 'Plan the SSO work.' }, 'allow');
    expect(cards.summary).toBe('Plan cards on Roadmap from this research');
    expect(cards.reply).toMatch(/^Handed over: .*"to":"cards"/);
    const planner = await waitFor(async () => (await newAgents()).find((a) => a.artifactId === board.id), 'the planning agent');
    const plannerSpec = h.services.store.agents.get(planner.id)!.spec;
    expect(plannerSpec).toMatchObject({ boardPlan: true, artifactId: board.id });
    expect(plannerSpec.context).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'artifact', id: record.id })]));
    expect(plannerSpec.goal).toContain('Plan the SSO work.');
    expect((await h.services.artifacts.readBoard(board.id)).board.cards).toEqual(boardBefore.cards);
    await h.call('agents.stop', { agentId: planner.id }).catch(() => undefined);

    // A design: a new design in the record's folder, with a live conversation.
    const design = await handOver({ to: 'design', brief: 'The sign-in screens.', title: 'SSO screens' }, 'allow');
    expect(design.summary).toBe('Create the design SSO screens from this research');
    const made = (await h.call('artifacts.list', { projectId: p.id })).find((a) => a.title === 'SSO screens')!;
    expect(made).toMatchObject({ kind: 'design', projectId: p.id });
    expect((await h.call('artifacts.folders', {})).placement[made.id]).toBe(folder.id);
    const designAgent = await waitFor(async () => (await newAgents()).find((a) => a.artifactId === made.id), 'the design agent');
    expect(designAgent.status).not.toBe('error');
    expect(h.services.store.agents.get(designAgent.id)!.spec.context).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'artifact', id: record.id })]));

    // Declined: nothing is created or started, and the agent is told not to try another way.
    const artifactsBefore = (await h.call('artifacts.list', {})).length;
    const agentsBefore = (await newAgents()).length;
    const declined = await handOver({ to: 'doc', brief: 'A spec.', title: 'SSO spec', docType: 'spec' }, 'deny');
    expect(declined.summary).toBe('Write the doc SSO spec from this research');
    expect(declined.reply).toBe('Not handed over: The person declined: do not try another way.');
    expect((await h.call('artifacts.list', {})).length).toBe(artifactsBefore);
    expect((await newAgents()).length).toBe(agentsBefore);
  }, 120_000);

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
