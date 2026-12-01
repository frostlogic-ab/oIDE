import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AcpDriver, buildAntigravityLaunch, detectAntigravity, type AgentHandle } from '../../packages/agent-core/src/index.js';
import { OideMcpServer } from '../../packages/mcp-server/src/index.js';
import { AgentSpec, type AgentEvent, type CheckResult, type PermissionRequest } from '../../packages/protocol/src/index.js';
import { defaultSettings } from '../../packages/store/src/settings.js';
import { cleanup, tempDir } from '../integration/harness.js';

/**
 * The Antigravity driver against the user's REAL, signed-in `agy` (ADR 0030). Opt-in only, since it
 * uses the user's Antigravity quota and Google's servers; never on CI:
 *
 *   $env:OIDE_REAL_AGY = '1'; node node_modules/vitest/vitest.mjs run test/conformance/real-agy.test.ts
 *
 * One agent in a scratch git repo with oIDE's real MCP server attached over ACP: a shell command that
 * asks permission (allowed through oIDE's prompt path), a denied one, the oIDE tools (set_title,
 * submit_for_review), mode and model switches, cancel, and a resume in a new process.
 */

const enabled = Boolean(process.env.OIDE_REAL_AGY);
const dirs: string[] = [];
afterAll(() => cleanup(...dirs));

interface Run {
  handle: AgentHandle;
  events: AgentEvent[];
  permissions: PermissionRequest[];
  reviews: { summary: string; checks: CheckResult[] }[];
  titles: string[];
  /** Resolves on the next `result` event. */
  turn(): Promise<Extract<AgentEvent, { type: 'result' }>>;
}

describe.skipIf(!enabled)('real agy (opt-in: OIDE_REAL_AGY=1)', () => {
  const repo = tempDir('oide-real-agy-repo-');
  const appData = tempDir('oide-real-agy-data-');
  dirs.push(repo, appData);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# scratch\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init'], { cwd: repo });
  const server = new OideMcpServer({ appDataDir: appData });
  let deny = false;
  let cli: Awaited<ReturnType<typeof detectAntigravity>>;

  async function launch(agentId: string, spec: AgentSpec, run: Omit<Run, 'handle' | 'turn'>, resume?: string): Promise<Run> {
    const reg = await server.registerAgent(agentId, {
      onPermissionRequest: (req) => {
        run.permissions.push(req);
        server.answer(req.requestId, deny ? { requestId: req.requestId, behavior: 'deny', message: 'Denied by the test' } : { requestId: req.requestId, behavior: 'allow' });
      },
      onPermissionResolved: () => undefined,
      onReview: (r) => run.reviews.push(r),
      onTitle: (t) => (run.titles.push(t), { ok: true, title: t }),
    });
    const plan = buildAntigravityLaunch(spec, { agentId, sessionId: resume ?? 'new', ...(resume ? { resume: true } : {}), cwd: repo, cli, settings: defaultSettings(), trusted: true, acpServers: reg.acpServers });
    const waiting: Array<(e: Extract<AgentEvent, { type: 'result' }>) => void> = [];
    const handle = await new AcpDriver().start(spec, {
      agentId,
      sessionId: resume ?? 'new',
      cwd: repo,
      launch: plan,
      requestPermission: (toolName, input, toolUseId, signal) => server.requestPermission(agentId, toolName, input, toolUseId, signal),
    });
    void (async () => {
      for await (const e of handle.events) {
        run.events.push(e);
        if (e.type === 'result') waiting.shift()?.(e);
      }
    })();
    return { ...run, handle, turn: () => new Promise((r) => waiting.push(r)) };
  }

  const spec = (goal: string) => AgentSpec.parse({ provider: 'antigravity', projectId: 'p', title: 'live', goal, mode: 'default', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } } });
  let sessionId = '';

  it('finds agy, its version and its models', async () => {
    cli = await detectAntigravity();
    expect(cli.found).toBe(true);
    expect(cli.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cli.models?.some((m) => m.id === 'gemini-3.8-flash-low')).toBe(true);
  }, 60_000);

  it('runs a turn with a permission prompt, the oIDE tools and todos, then resumes', async () => {
    const r = await launch('agt-real-agy-1', spec('Remember the word "pelican". Then run the shell command `git status`. Then call the oide MCP tool set_title with title "Live test", then call the oide MCP tool submit_for_review with summary "done" and checks []. Then reply DONE.'), { events: [], permissions: [], reviews: [], titles: [] });
    const result = await r.turn();
    expect(result.subtype).toBe('success');
    const init = r.events.find((e) => e.type === 'init') as Extract<AgentEvent, { type: 'init' }>;
    expect(init.sessionId).toBeTruthy();
    expect(init.model).toBe('gemini-3.8-flash-low');
    expect(init.permissionMode).toBe('default');
    sessionId = init.sessionId;
    expect(r.permissions.some((p) => p.toolName === 'run_command' && p.summary.startsWith('Run git status'))).toBe(true);
    expect(r.events.some((e) => e.type === 'tool-result' && /working tree clean|On branch/.test(e.content))).toBe(true);
    // oIDE's own tools are allowed without a prompt.
    expect(r.permissions.some((p) => p.toolName.startsWith('mcp_oide_'))).toBe(false);
    expect(r.titles).toEqual(['Live test']);
    expect(r.reviews[0]?.summary).toBe('done');
    expect(r.events.some((e) => e.type === 'context-usage' && e.window > 0)).toBe(true);
    expect(r.events.some((e) => e.type === 'assistant-text' && /DONE/.test(e.text))).toBe(true);

    // Denied through oIDE's prompt: the tool call fails and the turn goes on.
    deny = true;
    r.handle.send({ kind: 'text', text: 'Run the shell command `git log --oneline -1`. If you cannot, say so in one sentence.' });
    await r.turn();
    deny = false;
    expect(r.events.some((e) => e.type === 'tool-result' && e.isError)).toBe(true);

    // Mode switch on the live session, then cancel a running turn.
    await r.handle.setMode('plan');
    await expect(r.handle.setMode('bypassPermissions')).rejects.toThrow();
    r.handle.send({ kind: 'text', text: 'Write a 400-word essay about pelicans.' });
    await new Promise((res) => setTimeout(res, 1500));
    await r.handle.interrupt();
    const cancelled = await r.turn();
    expect(cancelled.subtype).toBe('error_during_execution');
    await r.handle.dispose();

    // A new process resumes the session: it remembers the word.
    const r2 = await launch('agt-real-agy-1', spec('unused'), { events: [], permissions: [], reviews: [], titles: [] }, sessionId);
    r2.handle.send({ kind: 'text', text: 'What was the word I asked you to remember? Reply with just the word.' });
    await r2.turn();
    expect(r2.events.find((e) => e.type === 'init')).toMatchObject({ sessionId });
    expect(r2.events.some((e) => e.type === 'assistant-text' && /pelican/i.test(e.text))).toBe(true);
    await r2.handle.setModel?.('gemini-3.8-flash-medium');
    await r2.handle.dispose();
    await server.close();
  }, 600_000);
});
