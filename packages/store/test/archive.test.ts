import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { AgentSummary } from '@oide/protocol';
import { MIGRATIONS, openDatabase, openStore, TRIMMED_TOOL_OUTPUT } from '../src/index.js';
import { cleanup, spec, tempDir } from './helpers.js';

const DAY = 86_400_000;

function setup() {
  const s = openStore(':memory:');
  const p = s.projects.open('/code/oide', { name: 'oide' });
  return { s, p };
}

function summary(id: string, projectId: string, extra: Partial<z.input<typeof AgentSummary>> = {}): z.input<typeof AgentSummary> {
  return { id, projectId, title: `Agent ${id}`, status: 'ready-for-review', mode: 'acceptEdits', model: 'sonnet', branch: `oide/${id}`, worktreePath: `/wt/${id}`, createdAt: 1, updatedAt: 2, ...extra };
}

afterEach(cleanup);

describe('migration 3: archived agents', () => {
  it('adds archived_at, archive_reason and merge_commit; rows from version 2 read as on the Wall', () => {
    const file = join(tempDir(), 'oide.db');
    const v2 = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 2) });
    v2.db.prepare("INSERT INTO projects (id, name, path, path_key, created_at) VALUES ('p1', 'p', '/p', '/p', 1)").run();
    v2.db
      .prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 'Old agent', ?, 'stopped', 1, 1)")
      .run(JSON.stringify({ ...spec('p1'), workIn: 'worktree-from-main', context: [], mode: 'auto', attempts: 1 }));
    v2.close();
    const s = openStore(file);
    expect(s.database.version).toBeGreaterThanOrEqual(3);
    const cols = (s.database.db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['archived_at', 'archive_reason', 'merge_commit']));
    expect(s.agents.get('a1')).toMatchObject({ id: 'a1', status: 'stopped' });
    expect(s.agents.get('a1')?.archivedAt).toBeUndefined();
    expect(s.agents.list({ archived: false }).map((a) => a.id)).toEqual(['a1']);
    expect(s.agents.listArchived().total).toBe(0);
    // The CHECK constraint keeps reasons to the contract's enum.
    expect(() => s.database.db.prepare("UPDATE agents SET archive_reason = 'lost' WHERE id = 'a1'").run()).toThrow();
    s.close();
  });
});

describe('archived agents repository', () => {
  it('mirrors summary.archived into the columns and clears them on unarchive', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'ready-for-review' });
    s.agents.saveSummary(summary('a1', p.id, { archived: { at: 50, reason: 'merged', mergeCommit: 'abc123', worktreeRemoved: true }, diff: { files: 2, additions: 10, deletions: 3 }, costUsd: 0.42 }));
    const rec = s.agents.get('a1')!;
    expect(rec).toMatchObject({ archivedAt: 50, archiveReason: 'merged', mergeCommit: 'abc123' });
    expect(rec.summary).toMatchObject({ archived: { reason: 'merged', worktreeRemoved: true }, diff: { additions: 10 }, costUsd: 0.42 });
    expect(s.agents.list({ archived: false })).toEqual([]);
    expect(s.agents.list({ archived: true }).map((a) => a.id)).toEqual(['a1']);

    s.agents.saveSummary(summary('a1', p.id, { status: 'stopped' }));
    expect(s.agents.get('a1')).toMatchObject({ archivedAt: undefined, archiveReason: undefined, mergeCommit: undefined });
    expect(s.agents.list({ archived: false }).map((a) => a.id)).toEqual(['a1']);
  });

  it('keeps a video export session (purpose, its takes and their scenes) across a restart and an archive/unarchive (ADR 0052)', () => {
    const file = join(tempDir(), 'oide.db');
    let s = openStore(file);
    const p = s.projects.open('/code/oide', { name: 'oide' });
    const videoSpec = { ...spec(p.id, 'Video of Login'), workIn: 'artifact-folder' as const, artifactId: 'art-1', purpose: 'video-export' as const };
    const videoExport = {
      artifactId: 'art-1',
      artifactTitle: 'Login',
      options: { goal: 'Show the sign-in flow', durationSec: 30 as const, voice: { id: 'af_heart' as const, speed: 1 as const }, aspect: '9:16' as const },
      folder: '/videos/Login video',
      takes: [
        {
          n: 1,
          path: '/videos/Login video/take-1',
          at: 10,
          note: 'First cut',
          scenes: [
            { id: 'hook', title: 'The hook', startSec: 0, endSec: 4, onScreen: 'Sign in, fast', screen: 'assets/screens/index.png' },
            { id: 'sign-in', title: 'Sign in', startSec: 4, endSec: 9, narration: 'One click and you are in.' },
          ],
        },
        { n: 2, path: '/videos/Login video/take-2', at: 20 },
      ],
      lastFailure: { reason: 'Remotion could not find Chrome.', at: 15 },
    };
    s.agents.insert({ id: 'v1', projectId: p.id, spec: videoSpec, status: 'stopped' });
    s.agents.saveSummary(summary('v1', p.id, { status: 'stopped', workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'video-export', videoExport }));
    s.close();

    // A restart: the row, its spec and its summary come back as they were.
    s = openStore(file);
    const back = s.agents.get('v1')!;
    expect(back.spec).toMatchObject({ purpose: 'video-export', artifactId: 'art-1', workIn: 'artifact-folder' });
    expect(back.summary).toMatchObject({ purpose: 'video-export', videoExport });

    // Archived, then back on the Wall: still a video export session with its takes.
    s.agents.saveSummary({ ...back.summary!, archived: { at: 50, reason: 'archived-by-user', worktreeRemoved: false } });
    expect(s.agents.listArchived().records[0]?.summary).toMatchObject({ purpose: 'video-export', videoExport });
    const { archived: _gone, ...unarchived } = s.agents.get('v1')!.summary!;
    s.agents.saveSummary(unarchived);
    const again = s.agents.get('v1')!;
    expect(again.archivedAt).toBeUndefined();
    expect(again.summary).toMatchObject({ purpose: 'video-export', videoExport });
    expect(again.summary?.videoExport?.takes.map((t) => t.n)).toEqual([1, 2]);
    // A take's scenes (video/scenes.json) come back as they were; a take without them has none.
    expect(again.summary?.videoExport?.takes[0]?.scenes).toEqual(videoExport.takes[0]?.scenes);
    expect(again.summary?.videoExport?.takes[1]?.scenes).toBeUndefined();
    s.close();
  });

  it('pages archived agents newest first, filters by project and title, and counts them', () => {
    const { s, p } = setup();
    const q = s.projects.open('/code/other', { name: 'other' });
    for (let i = 0; i < 7; i++) {
      const pid = i % 2 ? q.id : p.id;
      const title = i === 3 ? 'Fix 100%_done bug' : `Task ${i}`;
      s.agents.insert({ id: `a${i}`, projectId: pid, spec: spec(pid, title), status: 'stopped' });
      s.agents.saveSummary(summary(`a${i}`, pid, { title, archived: { at: 1000 + (i === 6 ? 50 : i), reason: 'archived-by-user', worktreeRemoved: false } }));
    }
    s.agents.insert({ id: 'live', projectId: p.id, spec: spec(p.id), status: 'running' });

    const first = s.agents.listArchived({ limit: 3 });
    expect(first.total).toBe(7);
    expect(first.records.map((r) => r.id)).toEqual(['a6', 'a5', 'a4']);
    const second = s.agents.listArchived({ limit: 3, cursor: first.nextCursor! });
    expect(second.records.map((r) => r.id)).toEqual(['a3', 'a2', 'a1']);
    const third = s.agents.listArchived({ limit: 3, cursor: second.nextCursor! });
    expect(third.records.map((r) => r.id)).toEqual(['a0']);
    expect(third.nextCursor).toBeUndefined();

    expect(s.agents.listArchived({ projectId: q.id }).records.map((r) => r.id)).toEqual(['a5', 'a3', 'a1']);
    expect(s.agents.listArchived({ query: 'task' }).total).toBe(6);
    // LIKE wildcards in the query are literal.
    expect(s.agents.listArchived({ query: '100%_' }).records.map((r) => r.id)).toEqual(['a3']);
    expect(s.agents.listArchived({ query: '%' }).total).toBe(1);
    expect(s.agents.archivedWorktrees(q.id).sort()).toEqual(['/wt/a1', '/wt/a3', '/wt/a5']);
    // Branch names past agents had stay taken (a forge still finds their PRs by name).
    expect(s.agents.usedBranches(q.id).sort()).toEqual(['oide/a1', 'oide/a3', 'oide/a5']);
  });

  it('leaves artifact agents out when asked (the Archived view of the Wall); a spec that is not JSON does not fail the query', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'work', projectId: p.id, spec: spec(p.id), status: 'stopped' });
    s.agents.insert({ id: 'chat', projectId: p.id, spec: { ...spec(p.id, 'Edit Site'), workIn: 'artifact-folder', artifactId: 'art-site' }, status: 'stopped' });
    s.agents.insert({ id: 'broken', projectId: p.id, spec: spec(p.id), status: 'stopped' });
    for (const [i, id] of ['work', 'chat', 'broken'].entries()) s.agents.saveSummary(summary(id, p.id, { archived: { at: 100 + i, reason: 'archived-by-user', worktreeRemoved: false } }));
    s.database.db.prepare("UPDATE agents SET spec = '{not json' WHERE id = 'broken'").run();
    expect(s.agents.listArchived().total).toBe(3);
    const wall = s.agents.listArchived({ artifactAgents: false });
    expect(wall.total).toBe(2);
    expect(wall.records.map((r) => r.id)).toEqual(['work']);
    // The artifact's History: only its own conversations.
    const history = s.agents.listArchived({ artifactId: 'art-site' });
    expect(history.total).toBe(1);
    expect(history.records.map((r) => r.id)).toEqual(['chat']);
    expect(s.agents.listArchived({ artifactId: 'art-other' }).total).toBe(0);
  });

  it("lists an archived video export session (ADR 0052) in the Wall's Archived view, not in its design's History", () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'chat', projectId: p.id, spec: { ...spec(p.id, 'Edit Site'), workIn: 'artifact-folder', artifactId: 'art-site' }, status: 'stopped' });
    s.agents.insert({ id: 'video', projectId: p.id, spec: { ...spec(p.id, 'Video of Site'), workIn: 'artifact-folder', artifactId: 'art-site', purpose: 'video-export' }, status: 'stopped' });
    for (const [i, id] of ['chat', 'video'].entries()) s.agents.saveSummary(summary(id, p.id, { archived: { at: 100 + i, reason: 'archived-by-user', worktreeRemoved: false } }));
    expect(s.agents.listArchived({ artifactAgents: false }).records.map((r) => r.id)).toEqual(['video']);
    expect(s.agents.listArchived({ artifactId: 'art-site' }).records.map((r) => r.id)).toEqual(['chat']);
  });

  it('skips a row it cannot read and repairs a stale summary instead of failing the whole list', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'good', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.insert({ id: 'stale', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.insert({ id: 'broken', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.saveSummary(summary('good', p.id));
    // A summary from an older build: a bad diff and one bad activity line.
    s.database.db.prepare("UPDATE agents SET summary = ? WHERE id = 'stale'").run(JSON.stringify({ ...summary('stale', p.id), diff: { files: -1 }, activity: ['ok', 42, 'fine'] }));
    s.database.db.prepare("UPDATE agents SET spec = '{not json' WHERE id = 'broken'").run();
    const list = s.agents.list();
    expect(list.map((a) => a.id)).toEqual(['good', 'stale']);
    expect(list[1]!.summary).toMatchObject({ id: 'stale', activity: ['ok', 'fine'] });
    expect(list[1]!.summary!.diff).toBeUndefined();
    expect(s.agents.skipped).toEqual([{ id: 'broken', error: expect.any(String) }]);
    expect(s.agents.repaired).toEqual([expect.objectContaining({ id: 'stale', dropped: expect.arrayContaining(['diff', 'activity[1]']) })]);
    expect(s.agents.get('broken')).toBeUndefined();
  });
});

describe('event retention for archived agents', () => {
  it('compacts an archived transcript instead of deleting it', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'arch', projectId: p.id, spec: spec(p.id), status: 'stopped' });
    s.agents.insert({ id: 'live', projectId: p.id, spec: spec(p.id), status: 'stopped' });
    s.agents.saveSummary(summary('arch', p.id, { archived: { at: 5, reason: 'merged', worktreeRemoved: true } }));
    const now = 100 * DAY;
    const old = now - 40 * DAY;
    const big = 'x'.repeat(10_000);
    for (const id of ['arch', 'live']) {
      s.events.appendDraft(id, { type: 'user-text', text: 'Build it' }, { raw: 'user' }, old);
      s.events.appendDraft(id, { type: 'tool-use', toolUseId: 'u1', name: 'Bash', input: { command: 'ls' } }, { raw: 'tool' }, old + 1);
      s.events.appendDraft(id, { type: 'tool-result', toolUseId: 'u1', isError: false, content: big }, { raw: big }, old + 2);
      s.events.appendDraft(id, { type: 'usage', usage: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 } }, undefined, old + 3);
      s.events.appendDraft(id, { type: 'stderr', text: 'warning' }, undefined, old + 4);
      s.events.appendDraft(id, { type: 'assistant-text', text: 'Done' }, { raw: 'asst' }, old + 5);
    }
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 2, removed: 6 + 2, trimmed: 4 });
    // Agent on the Wall: as before, everything old went into a summary row.
    expect(s.events.list('live')).toEqual([]);
    // Archived agent: the conversation stays readable, without raw JSON, tool output trimmed.
    const kept = s.events.list('arch');
    expect(kept.map((e) => e.type)).toEqual(['user-text', 'tool-use', 'tool-result', 'assistant-text']);
    const result = kept[2] as Extract<(typeof kept)[number], { type: 'tool-result' }>;
    expect(result.content.length).toBeLessThan(4100);
    expect(result.content).toMatch(/trimmed after 30 days/);
    expect(s.events.raw('arch', 0)).toBeUndefined();
    expect(s.events.summaries('arch')).toEqual([expect.objectContaining({ count: 2, byType: { usage: 1, stderr: 1 }, usage: expect.objectContaining({ input: 10 }) })]);
    // Idempotent.
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 0, removed: 0, trimmed: 0 });
    expect(s.events.list('arch')).toHaveLength(4);
  });

  it("keeps an orchestrator's transcript though it is not archived; other agents on the Wall lose theirs", () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'orch', projectId: p.id, spec: { ...spec(p.id), kind: 'orchestrator' }, status: 'done' });
    s.agents.insert({ id: 'live', projectId: p.id, spec: spec(p.id), status: 'done' });
    const now = 100 * DAY;
    const old = now - 40 * DAY;
    for (const id of ['orch', 'live']) {
      s.events.appendDraft(id, { type: 'user-text', text: 'Start the build' }, { raw: 'user' }, old);
      s.events.appendDraft(id, { type: 'usage', usage: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 } }, { raw: 'usage' }, old + 1);
      s.events.appendDraft(id, { type: 'tool-use', toolUseId: 'u1', name: 'Bash', input: { command: 'ls' } }, { raw: 'tool' }, old + 2);
      s.events.appendDraft(id, { type: 'tool-result', toolUseId: 'u1', isError: false, content: 'x'.repeat(10_000) }, { raw: 'result' }, old + 3);
      s.events.appendDraft(id, { type: 'stderr', text: 'warning' }, undefined, old + 4);
      s.events.appendDraft(id, { type: 'assistant-text', text: 'It runs' }, { raw: 'asst' }, old + 5);
      s.events.appendDraft(id, { type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 } }, { raw: 'new' }, now - DAY);
    }
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 2, removed: 2 + 6, trimmed: 4 });

    const kept = s.events.list('orch');
    expect(kept.map((e) => [e.seq, e.type])).toEqual([[0, 'user-text'], [2, 'tool-use'], [3, 'tool-result'], [5, 'assistant-text'], [6, 'usage']]);
    expect(kept[0]).toMatchObject({ text: 'Start the build' });
    expect(kept[1]).toMatchObject({ name: 'Bash', input: { command: 'ls' } });
    expect(kept[2]).toMatchObject({ content: `${'x'.repeat(TRIMMED_TOOL_OUTPUT)}\n… (trimmed after 30 days)` });
    expect(kept[3]).toMatchObject({ text: 'It runs' });
    for (const seq of [0, 2, 3, 5]) expect(s.events.raw('orch', seq)).toBeUndefined();
    // Newer than the retention period: untouched.
    expect(s.events.raw('orch', 6)).toEqual({ raw: 'new' });
    const summaries = s.events.summaries('orch');
    expect(summaries).toEqual([expect.objectContaining({ count: 2, byType: { usage: 1, stderr: 1 }, usage: expect.objectContaining({ input: 10 }) })]);

    expect(s.events.list('live').map((e) => e.seq)).toEqual([6]);
    expect(s.events.summaries('live')).toEqual([expect.objectContaining({ count: 6, fromSeq: 0, toSeq: 5, lastAssistantText: 'It runs' })]);

    // Idempotent.
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 0, removed: 0, trimmed: 0 });
    expect(s.events.list('orch')).toEqual(kept);
    expect(s.events.summaries('orch')).toEqual(summaries);
  });

  it('a row whose spec is not JSON does not stop the clean-up', () => {
    const { s, p } = setup();
    const now = 100 * DAY;
    for (const id of ['broken', 'orch']) {
      s.agents.insert({ id, projectId: p.id, spec: { ...spec(p.id), kind: 'orchestrator' }, status: 'done' });
      s.events.appendDraft(id, { type: 'user-text', text: 'Hello' }, undefined, now - 40 * DAY);
      s.events.appendDraft(id, { type: 'stderr', text: 'warning' }, undefined, now - 40 * DAY);
    }
    s.database.db.prepare("UPDATE agents SET spec = '{not json' WHERE id = 'broken'").run();
    // Its kind is unknown, so it is handled as any agent on the Wall.
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 2, removed: 2 + 1, trimmed: 0 });
    expect(s.events.list('broken')).toEqual([]);
    expect(s.events.list('orch').map((e) => e.type)).toEqual(['user-text']);
  });
});
