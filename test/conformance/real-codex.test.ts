import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildCodexLaunch, CodexDriver, detectCodex, type AgentHandle } from '../../packages/agent-core/src/index.js';
import { OideMcpServer } from '../../packages/mcp-server/src/index.js';
import { AgentSpec, type AgentEvent, type CheckResult, type PermissionRequest } from '../../packages/protocol/src/index.js';
import { defaultSettings } from '../../packages/store/src/settings.js';
import { cleanup, tempDir } from '../integration/harness.js';

/**
 * The Codex driver against the user's REAL, signed-in `codex` (ADR 0040). Opt-in only, since it uses the user's
 * Codex plan and OpenAI's servers; never on CI:
 *
 *   $env:OIDE_REAL_CODEX = '1'; node node_modules/vitest/vitest.mjs run test/conformance/real-codex.test.ts
 *
 * One agent in a scratch git repo with oIDE's real MCP server attached through `thread/start`: a shell command that
 * asks permission (allowed through oIDE's prompt path), a denied one, the oIDE tools (set_title, submit_for_review),
 * a mode switch, Stop, and a resume in a new process.
 */

const enabled = Boolean(process.env.OIDE_REAL_CODEX);
const dirs: string[] = [];
afterAll(() => cleanup(...dirs));

interface Run {
  handle: AgentHandle;
  events: AgentEvent[];
  permissions: PermissionRequest[];
  reviews: { summary: string; checks: CheckResult[] }[];
  titles: string[];
  turn(): Promise<Extract<AgentEvent, { type: 'result' }>>;
}

describe.skipIf(!enabled)('real codex (opt-in: OIDE_REAL_CODEX=1)', () => {
  const repo = tempDir('oide-real-codex-repo-');
  const appData = tempDir('oide-real-codex-data-');
  dirs.push(repo, appData);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# scratch\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init'], { cwd: repo });
  const server = new OideMcpServer({ appDataDir: appData });
  let deny = false;
  let cli: Awaited<ReturnType<typeof detectCodex>>;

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
    const plan = buildCodexLaunch(spec, { agentId, sessionId: resume ?? 'new', ...(resume ? { resume: true } : {}), cwd: repo, cli, settings: defaultSettings(), trusted: true, acpServers: reg.acpServers });
    const waiting: Array<(e: Extract<AgentEvent, { type: 'result' }>) => void> = [];
    const handle = await new CodexDriver().start(spec, {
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

  const spec = (goal: string) => AgentSpec.parse({ provider: 'codex', projectId: 'p', title: 'live', goal, mode: 'default', strategy: { kind: 'single', lead: { model: 'default' } } });
  let threadId = '';

  it('finds codex, its version, its models and its sign-in', async () => {
    cli = await detectCodex();
    expect(cli.found).toBe(true);
    expect(cli.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cli.models?.length).toBeGreaterThan(0);
    expect(cli.signedIn).toBe('yes');
  }, 60_000);

  it('runs a turn with a permission prompt and the oIDE tools, a denied command, Stop, then resumes', async () => {
    const r = await launch('agt-real-codex-1', spec('Remember the word "pelican". Then run the shell command `git status`. Then call the oide MCP tool set_title with title "Live test", then call the oide MCP tool submit_for_review with summary "done" and checks []. Then reply DONE.'), { events: [], permissions: [], reviews: [], titles: [] });
    const result = await r.turn();
    expect(result.subtype).toBe('success');
    const init = r.events.find((e) => e.type === 'init') as Extract<AgentEvent, { type: 'init' }>;
    expect(init.sessionId).toBeTruthy();
    expect(init.permissionMode).toBe('default');
    threadId = init.sessionId;
    expect(r.permissions.some((p) => p.toolName === 'Bash' && /git status/.test(p.summary))).toBe(true);
    // oIDE's own tools are allowed without a prompt.
    expect(r.permissions.some((p) => p.toolName.startsWith('mcp__oide__'))).toBe(false);
    expect(r.titles).toEqual(['Live test']);
    expect(r.reviews[0]?.summary).toBe('done');
    expect(r.events.some((e) => e.type === 'context-usage' && e.window > 0)).toBe(true);

    deny = true;
    r.handle.send({ kind: 'text', text: 'Run the shell command `git log --oneline -1`. If you cannot, say so in one sentence.' });
    await r.turn();
    deny = false;
    expect(r.events.some((e) => e.type === 'tool-result' && e.isError)).toBe(true);

    await r.handle.setMode('plan');
    r.handle.send({ kind: 'text', text: 'Write a 400-word essay about pelicans.' });
    await new Promise((res) => setTimeout(res, 2000));
    const stopped = r.turn();
    await r.handle.interrupt();
    expect((await stopped).subtype).toBe('error_during_execution');
    await r.handle.dispose();

    const r2 = await launch('agt-real-codex-1', spec('unused'), { events: [], permissions: [], reviews: [], titles: [] }, threadId);
    r2.handle.send({ kind: 'text', text: 'What was the word I asked you to remember? Reply with just the word.' });
    await r2.turn();
    expect(r2.events.find((e) => e.type === 'init')).toMatchObject({ sessionId: threadId });
    expect(r2.events.some((e) => e.type === 'assistant-text' && /pelican/i.test(e.text))).toBe(true);
    await r2.handle.dispose();
    await server.close();
  }, 600_000);
});
