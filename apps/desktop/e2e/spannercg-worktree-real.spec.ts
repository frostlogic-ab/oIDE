import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * The manual check of "projects are indexed by themselves" and "agents in worktrees use their project's index" (wiki
 * extensions.md, ADR 0065), on the person's OWN Claude Code CLI and an installed spannercg: it runs only when both
 * variables name them, never in CI (it signs in as the person and costs plan usage).
 *
 *   OIDE_E2E_REAL_CLAUDE=claude OIDE_E2E_REAL_SPANNERCG=<full path of spannercg, or spannercg.cmd> \
 *     pnpm --filter @oide/desktop exec playwright test e2e/spannercg-worktree-real.spec.ts
 *
 * Turning the extension on for a project ends in "Indexed" without a terminal; an agent in a worktree then finds a
 * function through spannercg_explore and changes it. The edit must land in the worktree only, and git must see no other
 * file there. spannercg's connection is an empty one of the test, so nothing is published to the person's database.
 */

const CLI = process.env.OIDE_E2E_REAL_CLAUDE;
const SPANNERCG = process.env.OIDE_E2E_REAL_SPANNERCG;
/** Where to put screenshots, if anywhere. */
const SHOTS = process.env.OIDE_E2E_SHOTS;

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

interface Ev {
  type: string;
  toolUseId?: string;
  name?: string;
  input?: Record<string, unknown>;
  content?: string;
  text?: string;
}
interface Summary {
  id: string;
  status: string;
  worktreePath?: string;
  pendingPermission?: { requestId: string; toolName: string };
}

const CHARGE = `import { Ledger } from './ledger';

export function chargeCard(ledger: Ledger, id: string, amount: number): number {
  ledger.record({ id, amount });
  return ledger.total();
}
`;
const LEDGER = `export class Ledger {
  private entries: Array<{ id: string; amount: number }> = [];

  record(entry: { id: string; amount: number }): void {
    this.entries.push(entry);
  }

  total(): number {
    return this.entries.reduce((sum, e) => sum + e.amount, 0);
  }
}
`;

let ctx: LaunchedApp | undefined;
const dirs: string[] = [];

/**
 * Ends spannercg's background process for a project under `root` (only that one), found through the note it leaves in
 * the home folder. It would stay for five minutes, and hold the index and Playwright's pipes to the app open.
 */
function endDaemon(root: string): void {
  const notes = join(homedir(), '.spannercg', 'daemons');
  for (const f of existsSync(notes) ? readdirSync(notes) : []) {
    try {
      const d = JSON.parse(readFileSync(join(notes, f), 'utf8')) as { root: string; pid: number };
      if (!d.root.toLowerCase().startsWith(root.toLowerCase())) continue;
      rmSync(join(notes, f));
      process.kill(d.pid);
    } catch {
      // Gone already, or not a note.
    }
  }
}

test.afterEach(async () => {
  for (const d of dirs) endDaemon(d);
  await ctx?.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }).catch(() => undefined);
});

for (const c of [
  { name: 'a project with a git remote', folder: 'shop', remote: true },
  { name: 'a project without a remote, in a folder with a space, & and %', folder: 'R&D 100% %OS% shop', remote: false },
]) {
  test(`${c.name}: an agent in a worktree reads its project's index and edits its own copy`, async () => {
    test.skip(!CLI || !SPANNERCG, 'Set OIDE_E2E_REAL_CLAUDE and OIDE_E2E_REAL_SPANNERCG to run this manual check.');
    test.setTimeout(8 * 60_000);
    const root = mkdtempSync(join(tmpdir(), 'oide-e2e-spannercg-'));
    dirs.push(root);
    const repo = join(root, c.folder);
    mkdirSync(join(repo, 'src'), { recursive: true });
    const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    gitIn(repo, 'init', '-q', '-b', 'main');
    gitIn(repo, 'config', 'user.name', 'oIDE E2E');
    gitIn(repo, 'config', 'user.email', 'e2e@oide.invalid');
    writeFileSync(join(repo, 'src', 'charge.ts'), CHARGE);
    writeFileSync(join(repo, 'src', 'ledger.ts'), LEDGER);
    gitIn(repo, 'add', '-A');
    gitIn(repo, 'commit', '-q', '-m', 'init');
    if (c.remote) {
      gitIn(root, 'init', '-q', '--bare', 'origin.git');
      gitIn(repo, 'remote', 'add', 'origin', join(root, 'origin.git'));
      gitIn(repo, 'push', '-q', '-u', 'origin', 'main');
    }
    const config = join(root, 'config');
    mkdirSync(config);
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!;
    ctx = await launchApp({
      OIDE_CLAUDE_PATH: CLI!,
      OIDE_E2E_TRUST: 'trust',
      OIDE_E2E_OPEN_PATHS: repo,
      APPDATA: config,
      XDG_CONFIG_HOME: config,
      [pathKey]: `${dirname(SPANNERCG!)}${delimiter}${process.env[pathKey]}`,
    });
    const invoke = invoker(ctx.page);
    const project = (await invoke('projects.open', { path: repo })) as { id: string };
    await invoke('extensions.setEnabled', { id: '@oide/ext-spannercg', projectId: project.id, enabled: true });
    await ctx.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Settings' }).click();
    await ctx.page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Extensions' }).click();
    await expect(ctx.page.getByText(/^(.*: )?Indexed .*\d/)).toBeVisible({ timeout: 60_000 });
    if (SHOTS) await ctx.page.screenshot({ path: join(SHOTS, `indexed-${c.folder.replace(/\W+/g, '-')}.png`) });
    expect(existsSync(join(repo, '.spannercg'))).toBe(true);
    // Hidden through .git/info/exclude, not through a file of the project.
    expect(gitIn(repo, 'status', '--porcelain', '--untracked-files=all')).toBe('');

    const [agent] = (await invoke('agents.spawn', {
      projectId: project.id,
      title: 'Round the charge',
      goal: 'Find the function that charges a card with spannercg_explore, then change it to round the amount to whole cents before it is recorded. Change only that function. Do not commit, do not submit for review and run no tests: end your turn after the edit.',
      mode: 'acceptEdits',
      strategy: { kind: 'single', lead: { model: 'sonnet' } },
    })) as Summary[];

    const prompts: string[] = [];
    let last: Summary | undefined;
    await expect
      .poll(
        async () => {
          last = ((await invoke('agents.list')) as Summary[]).find((a) => a.id === agent!.id);
          const p = last?.pendingPermission;
          if (p) {
            prompts.push(p.toolName);
            await invoke('agents.answerPermission', { agentId: agent!.id, answer: { requestId: p.requestId, behavior: 'allow', always: false } }).catch(() => undefined);
          }
          const events = (await invoke('agents.events', { agentId: agent!.id, limit: 5000 })) as Ev[];
          return events.some((e) => e.type === 'result');
        },
        { timeout: 5 * 60_000, intervals: [1_000] },
      )
      .toBe(true);

    const events = (await invoke('agents.events', { agentId: agent!.id, limit: 5000 })) as Ev[];
    const tools = events.filter((e) => e.type === 'tool-use');
    const explore = tools.find((e) => e.name === 'mcp__spannercg__spannercg_explore');
    const answer = events.find((e) => e.type === 'tool-result' && e.toolUseId === explore?.toolUseId)?.content ?? '';
    const worktree = last!.worktreePath!;
    const status = gitIn(worktree, 'status', '--porcelain', '--untracked-files=all');
    console.log(
      JSON.stringify(
        {
          case: c.name,
          mcp: (JSON.parse(readFileSync(join(ctx.userData, 'agents', agent!.id, 'mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers['spannercg'],
          tools: tools.map((e) => [e.name, e.input?.['file_path'] ?? e.input?.['query'] ?? e.input?.['command']]),
          prompts,
          answer: answer.slice(0, 600),
          worktree,
          worktreeStatus: status,
          worktreeDiff: gitIn(worktree, 'diff'),
          mainStatus: gitIn(repo, 'status', '--porcelain', '--untracked-files=all'),
        },
        null,
        2,
      ),
    );

    expect(answer).toContain('export function chargeCard');
    expect(answer).toContain('src/charge.ts');
    expect(readFileSync(join(worktree, 'src', 'charge.ts'), 'utf8')).toMatch(/Math\.round|toFixed/);
    expect(status.trim()).toBe('M src/charge.ts');
    expect(readFileSync(join(repo, 'src', 'charge.ts'), 'utf8')).toBe(CHARGE);
  });
}
