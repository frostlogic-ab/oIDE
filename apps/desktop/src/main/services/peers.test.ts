import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PEERS_LIMITS } from '@oide/mcp-server';
import type { AgentSummary } from '@oide/protocol';
import { PeersService } from './peers.js';

// Tests must not depend on the developer's global git config (signing, hooks, default branch…).
const home = mkdtempSync(join(tmpdir(), 'oide-peers-home-'));
writeFileSync(join(home, 'gitconfig'), '');
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});

const dirs: string[] = [home];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function write(cwd: string, file: string, text: string) {
  mkdirSync(join(cwd, file, '..'), { recursive: true });
  writeFileSync(join(cwd, file), `${text}\n`);
}

function repo(tmp: string, name: string) {
  const path = join(tmp, name);
  mkdirSync(path);
  sh(path, 'init', '-q', '-b', 'main');
  write(path, 'src/a.ts', 'a');
  write(path, 'README.md', 'readme');
  sh(path, 'add', '-A');
  sh(path, 'commit', '-q', '-m', 'first');
  return path;
}

function worktree(project: string, tmp: string, branch: string) {
  const path = join(tmp, 'wt', branch.replace(/\//g, '-'));
  sh(project, 'worktree', 'add', '-q', '-b', branch, path, 'main');
  return path;
}

function agent(id: string, projectId: string, worktreePath: string, extra: Partial<AgentSummary> = {}): AgentSummary {
  return { id, projectId, title: `Agent ${id}`, status: 'running', mode: 'default', model: 'opus', worktreePath, branch: `oide/${id}`, baseRef: 'main', ...extra } as AgentSummary;
}

function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'oide-peers-'));
  dirs.push(tmp);
  const p1 = repo(tmp, 'p1');
  const p2 = repo(tmp, 'p2');
  // a1 committed a change to src/a.ts; a2 changed it without committing, and added an untracked file.
  const w1 = worktree(p1, tmp, 'oide/a1');
  write(w1, 'src/a.ts', 'a1 edit');
  write(w1, 'src/one.ts', 'one');
  sh(w1, 'add', '-A');
  sh(w1, 'commit', '-q', '-m', 'a1');
  const w2 = worktree(p1, tmp, 'oide/a2');
  write(w2, 'src/a.ts', 'a2 edit, uncommitted');
  write(w2, 'src/new.ts', 'untracked');
  // Never listed: an agent of another project, an archived agent, a reviewer, a planner, an artifact agent,
  // and an agent in the project folder itself.
  const w3 = worktree(p2, tmp, 'oide/other');
  write(w3, 'src/a.ts', 'other project');
  const wArchived = worktree(p1, tmp, 'oide/archived');
  write(wArchived, 'src/a.ts', 'archived');
  const wReviewer = worktree(p1, tmp, 'oide/reviewer');
  const agents: AgentSummary[] = [
    agent('a1', 'p1', w1, { autopilot: { boardId: 'b1', cardId: 'c1', cardTitle: 'Retry loop' } }),
    agent('a2', 'p1', w2),
    agent('other', 'p2', w3),
    agent('old', 'p1', wArchived, { archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } as unknown as AgentSummary['archived'] }),
    agent('rev', 'p1', wReviewer, { reviewOf: 'a1' }),
    agent('plan', 'p1', wReviewer, { boardPlan: true, artifactId: 'board-1' }),
    agent('art', 'p1', wReviewer, { artifactId: 'design-1' }),
    agent('here', 'p1', p1),
  ];
  const tracked: unknown[] = [];
  const svc = new PeersService({
    agents: () => agents,
    projectPath: (id) => ({ p1, p2 })[id],
    cardTitle: (a) => a.autopilot?.cardTitle,
    caseInsensitive: false,
    track: (p) => void tracked.push(p),
  });
  return { svc, tracked, w1, w2 };
}

describe('PeersService', () => {
  it('shows two agents of one project that both change src/a.ts (one only uncommitted) to each other, marked as overlapping', async () => {
    const { svc, tracked } = setup();

    const seenBy1 = await svc.list('a1', { noted: true });
    expect(seenBy1.map((p) => p.agentId)).toEqual(['a2']);
    expect(seenBy1[0]).toMatchObject({ title: 'Agent a2', status: 'running', total: 2, overlapping: 1 });
    expect(seenBy1[0]!.files).toEqual([
      { path: 'src/a.ts', overlap: true },
      { path: 'src/new.ts', overlap: false },
    ]);

    const seenBy2 = await svc.list('a2');
    expect(seenBy2.map((p) => p.agentId)).toEqual(['a1']);
    expect(seenBy2[0]).toMatchObject({ cardTitle: 'Retry loop', total: 2, overlapping: 1 });
    expect(seenBy2[0]!.files[0]).toEqual({ path: 'src/a.ts', overlap: true });

    expect(tracked).toEqual([
      { peers: '1', overlapping: '1', note: true },
      { peers: '1', overlapping: '1', note: false },
    ]);
  }, 30_000);

  it('is offered only to ordinary agents in their own worktree', () => {
    const { svc } = setup();
    expect(svc.available('a1')).toBe(true);
    for (const id of ['old', 'rev', 'plan', 'art', 'here', 'nobody']) expect(svc.available(id), id).toBe(false);
  }, 30_000);

  it('cuts each peer to the file limit, shared files first', async () => {
    const { svc, w1, w2 } = setup();
    for (let i = 0; i < PEERS_LIMITS.files + 10; i++) write(w1, `gen/f${String(i).padStart(3, '0')}.ts`, 'x');
    write(w1, 'zz/shared.ts', 'x');
    write(w2, 'zz/shared.ts', 'y');
    const [p] = await svc.list('a2');
    expect(p!.files).toHaveLength(PEERS_LIMITS.files);
    expect(p!.total).toBe(PEERS_LIMITS.files + 10 + 3);
    expect(p!.overlapping).toBe(2);
    expect(p!.files.slice(0, 2).map((f) => f.path)).toEqual(['src/a.ts', 'zz/shared.ts']);
  }, 30_000);
});
