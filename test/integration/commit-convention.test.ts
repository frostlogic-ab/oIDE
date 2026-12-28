import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONVENTIONAL_COMMITS_CONTRACT } from '../../packages/agent-core/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * A builder is told to write Conventional Commits when its project uses them (agent-supervisor.md), whatever How work
 * lands says: Merge into main puts its commits on main as they are, and release-please writes the changelog from those.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

/** The system prompt of a builder in a new Merge-into-main project whose repository also holds `files`. */
async function promptIn(files: Record<string, string>): Promise<string> {
  const repo = makeRepo();
  mkdirSync(join(repo, '.oide'));
  const all = { '.oide/checks.json': JSON.stringify({ version: 1, checks: [{ id: 'ok', name: 'OK', command: 'node -v' }] }), ...files };
  for (const [path, text] of Object.entries(all)) writeFileSync(join(repo, path), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'Add the project files');
  const h = await startHarness({ confirm: 'accept' });
  open.push(h);
  dirs.push(repo, h.userData);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  const record = join(h.userData, 'fake-claude-record.jsonl');
  await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-scenario basic --fake-record ${JSON.stringify(record)}` }, agents: { landing: { mode: { [project.id]: 'merge_main' } } } } });
  const [agent] = await h.call('agents.spawn', { projectId: project.id, title: 'Fix login', goal: 'Fix the login bug.', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  return waitFor(() => {
    if (!existsSync(record)) return undefined;
    for (const line of readFileSync(record, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const { argv = [] } = JSON.parse(line) as { argv?: string[] };
      const prompt = argv[argv.indexOf('--append-system-prompt') + 1];
      if (prompt?.includes(`oIDE agent id ${agent!.id}`)) return prompt;
    }
    return undefined;
  }, 'the launch of the builder');
}

describe("the commit rule in a builder's prompt (main services, fake-claude)", () => {
  it('is there on Merge into main when release-please makes the changelog, though no pull request draft is asked for', async () => {
    const prompt = await promptIn({ 'release-please-config.json': '{}' });
    expect(prompt).toContain(CONVENTIONAL_COMMITS_CONTRACT);
    expect(prompt).not.toContain('In submit_for_review also pass `pr`');
  }, 60_000);

  it('is not there in a project without the convention', async () => {
    expect(await promptIn({})).not.toContain('Conventional Commits');
  }, 60_000);
});
