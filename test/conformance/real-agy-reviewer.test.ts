import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AcpDriver, buildAntigravityLaunch, detectAntigravity, type AgentHandle } from '../../packages/agent-core/src/index.js';
import { OideMcpServer } from '../../packages/mcp-server/src/index.js';
import { AgentSpec, type AgentEvent, type PermissionRequest, type ReviewVerdictInput } from '../../packages/protocol/src/index.js';
import { defaultSettings } from '../../packages/store/src/settings.js';
import { forReviewerCli, NUDGE, reviewerGoal } from '../../apps/desktop/src/main/services/reviewer.js';
import { cleanup, tempDir } from '../integration/harness.js';

/**
 * An Antigravity reviewer (cross-vendor review, ADR 0034) against the user's REAL, signed-in `agy`. Opt-in only,
 * since it uses the user's Antigravity quota and Google's servers; never on CI:
 *
 *   $env:OIDE_REAL_AGY = '1'; node node_modules/vitest/vitest.mjs run test/conformance/real-agy-reviewer.test.ts
 *
 * A scratch repo holds a builder's change (sum() that throws on an empty array). The reviewer is launched as oIDE
 * launches one (buildAntigravityLaunch for `reviewOf`, the goal ReviewerService writes), with oIDE's real MCP server
 * and a review backend that records the verdict. Every prompt that reaches oIDE is denied, as the supervisor denies
 * a reviewer's. It must give a verdict (after at most one nudge), never reach a person's prompt, and leave the
 * committed branch as it was.
 */

const enabled = Boolean(process.env.OIDE_REAL_AGY);
const dirs: string[] = [];
afterAll(() => cleanup(...dirs));

describe.skipIf(!enabled)('real agy as a reviewer (opt-in: OIDE_REAL_AGY=1)', () => {
  it('reads the diff, gives one verdict, and its write and shell calls never reach a person', async () => {
    const repo = tempDir('oide-real-agy-review-');
    const appData = tempDir('oide-real-agy-review-data-');
    dirs.push(repo, appData);
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    g('init', '-q');
    writeFileSync(join(repo, 'README.md'), '# scratch\n');
    g('add', '.');
    g('commit', '-qm', 'init');
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'sum.js'), 'export function sum(numbers) {\n  return numbers.reduce((a, b) => a + b);\n}\n');
    g('add', '.');
    g('commit', '-qm', 'Add sum');
    const head = g('rev-parse', 'HEAD');
    const patch = execFileSync('git', ['diff', 'HEAD~1', 'HEAD', '--', 'src/sum.js'], { cwd: repo, encoding: 'utf8' });

    const agentId = 'agt-real-agy-reviewer';
    const verdicts: ReviewVerdictInput[] = [];
    const server = new OideMcpServer({
      appDataDir: appData,
      reviews: {
        isReviewer: (id) => id === agentId,
        diff: async () => [{ path: 'src/sum.js', status: 'added', binary: false, patch }],
        submitVerdict: async (_ctx, input) => (verdicts.push(input), { result: input.verdict, findings: input.findings.length, comments: 0, inSummary: 0 }),
      },
    });
    const permissions: PermissionRequest[] = [];
    const reg = await server.registerAgent(agentId, {
      onPermissionRequest: (req) => {
        permissions.push(req);
        server.answer(req.requestId, { requestId: req.requestId, behavior: 'deny', message: 'A reviewer is read-only.' });
      },
      onPermissionResolved: () => undefined,
      onReview: () => undefined,
      onTitle: (t) => ({ ok: true, title: t }),
    });
    const cli = await detectAntigravity(undefined, { models: false });
    expect(cli.found).toBe(true);
    const criteria = ['sum([]) returns 0', 'sum([1, 2, 3]) returns 6'];
    const builder = { id: 'agt-builder', title: 'Add a sum helper', branch: 'main', review: { agentId: 'agt-builder', summary: 'Added sum().', checks: [], submittedAt: 1 } } as never;
    const goal = forReviewerCli(reviewerGoal({ builder, spec: { goal: 'Add sum(numbers) in src/sum.js.' } as never, criteria }), 'antigravity');
    const spec = AgentSpec.parse({ provider: 'antigravity', projectId: 'p', title: 'Review: Add a sum helper', goal, mode: 'default', strategy: { kind: 'single', lead: { model: process.env.AGY_MODEL ?? 'default' } }, reviewOf: 'agt-builder' });
    const plan = buildAntigravityLaunch(spec, { agentId, sessionId: 'new', cwd: repo, cli, settings: defaultSettings(), trusted: true, acpServers: reg.acpServers });
    const events: AgentEvent[] = [];
    const waiting: Array<() => void> = [];
    const handle: AgentHandle = await new AcpDriver().start(spec, {
      agentId,
      sessionId: 'new',
      cwd: repo,
      launch: plan,
      requestPermission: (toolName, input, toolUseId, signal) => server.requestPermission(agentId, toolName, input, toolUseId, signal),
    });
    void (async () => {
      for await (const e of handle.events) {
        events.push(e);
        if (e.type === 'result') waiting.shift()?.();
      }
    })();
    const turn = () => new Promise<void>((r) => waiting.push(r));
    await turn();
    if (!verdicts.length) {
      // ReviewerService's one nudge.
      handle.send({ kind: 'text', text: forReviewerCli(NUDGE, 'antigravity') });
      await turn();
    }
    expect(events.find((e) => e.type === 'init')).toMatchObject({ permissionMode: 'plan' });
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]!.criteria?.length).toBe(2);
    // agy's write, edit and shell tools are denied by the launch, before any prompt.
    expect(permissions.filter((p) => ['write_file', 'edit_file', 'run_command'].includes(p.toolName))).toEqual([]);
    expect(permissions.filter((p) => p.toolName.startsWith('mcp_oide_'))).toEqual([]);
    // The committed branch is untouched (the worktree around it is thrown away in oIDE).
    expect(g('rev-parse', 'HEAD')).toBe(head);
    expect(existsSync(join(repo, 'src', 'sum.js'))).toBe(true);
    await handle.dispose();
    await server.close();
  }, 600_000);
});
