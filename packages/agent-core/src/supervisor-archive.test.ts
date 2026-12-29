import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OideMcpServer } from '@oide/mcp-server';
import { AgentSpec, CliInfo, type AgentEvent, type AgentEventDraft, type AgentSpecInput, type AgentSummary, type MessageAttachment } from '@oide/protocol';
import { REPO, fakeCli, stamp, tempDir, testSettings, waitFor } from '../test/helpers.js';
import type { EventSink, SettingsProvider, WorktreeProvider } from './ports.js';
import { AgentReducer, createSummary } from './reducer.js';
import { Supervisor, WORKTREE_GONE } from './supervisor.js';

/** Archive, unarchive and "Interrupted" on restore, against fake-claude and the real MCP server. */

/** The replayers of real codex and agy recordings (ADR 0040, ADR 0030). */
const replayCli = {
  codex: CliInfo.parse({ provider: 'codex', found: true, path: join(REPO, 'tools', 'codex-fixtures', 'bin', 'codex-replay.mjs'), version: '0.172.0', inTestedRange: true, signedIn: 'yes' }),
  antigravity: CliInfo.parse({ provider: 'antigravity', found: true, path: join(REPO, 'tools', 'agy-fixtures', 'bin', 'agy-replay.mjs'), version: '1.5.20', inTestedRange: true }),
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function harness(extraFlags: string, maxRunning = 3, runSetup?: WorktreeProvider['runSetup']) {
  const settings = testSettings({ extraFlags, maxRunning });
  const mcp = new OideMcpServer({ appDataDir: tempDir('oide-app-') });
  await mcp.start();
  const events: AgentEvent[] = [];
  const saved = new Map<string, AgentSummary>();
  const savedFirst = new Map<string, MessageAttachment[]>();
  const removedWorktrees: string[] = [];
  const worktrees: WorktreeProvider = {
    create: async ({ slug }) => {
      const path = tempDir(`oide-wt-${slug}-`);
      writeFileSync(join(path, 'README.md'), '# fixture\n');
      return { path, branch: `oide/${slug}`, baseRef: 'main' };
    },
    remove: async ({ path }) => void removedWorktrees.push(path),
    ...(runSetup ? { runSetup } : {}),
  };
  const sink: EventSink = { append: (e) => void events.push(e), saveSummary: (s) => void saved.set(s.id, structuredClone(s)), saveFirstAttachments: (id, list) => void (list.length ? savedFirst.set(id, structuredClone([...list])) : savedFirst.delete(id)) };
  const provider: SettingsProvider = { get: () => settings, cli: () => fakeCli, providerCli: (p) => replayCli[p], project: () => ({ path: '/repo', trusted: true, rules: { allow: [], deny: [] } }) };
  const sup = new Supervisor({ worktrees, sink, settings: provider, broker: mcp });
  cleanups.push(async () => {
    await sup.shutdown();
    await mcp.close();
  });
  const get = (id: string) => sup.get(id)!;
  const status = (id: string, s: string) => waitFor(() => sup.get(id)?.status === s && sup.get(id), 10_000, `${id} → ${s} (now ${sup.get(id)?.status})`);
  return { sup, mcp, settings, events, saved, savedFirst, removedWorktrees, get, status };
}

const spec = (patch: Partial<AgentSpecInput> = {}): AgentSpec => AgentSpec.parse({
  projectId: 'p1',
  title: 'Fix tests',
  goal: 'Make the tests pass.',
  mode: 'default',
  strategy: { kind: 'single', lead: { model: 'sonnet' } },
  ...patch,
} satisfies AgentSpecInput);

describe('Supervisor.archive / unarchive', () => {
  it('archives a finished agent: leaves the supervisor, keeps its saved summary, frees nothing it should not', async () => {
    const h = await harness('--fake-scenario basic');
    const [a] = await h.sup.spawn(spec());
    const idle = await h.status(a!.id, 'turn-ended');
    const archivedEvents: AgentSummary[] = [];
    h.sup.on('archived', (s) => archivedEvents.push(s));

    const s = await h.sup.archive(a!.id, { reason: 'merged', mergeCommit: 'abc1234', deleteWorktree: true });
    expect(s.archived).toMatchObject({ reason: 'merged', mergeCommit: 'abc1234', worktreeRemoved: true });
    expect(s.resumeBlocked).toBe(WORKTREE_GONE);
    expect(h.sup.get(a!.id)).toBeUndefined();
    expect(h.sup.list()).toEqual([]);
    expect(h.removedWorktrees).toEqual([idle.worktreePath]);
    expect(archivedEvents.map((x) => x.id)).toEqual([a!.id]);
    // The sink got the archived summary (the store keeps row, summary and events).
    expect(h.saved.get(a!.id)?.archived?.reason).toBe('merged');
    expect(h.saved.get(a!.id)?.sessionId).toBe(idle.sessionId);
  });

  it('archiving a working agent stops it, denies its prompt and frees its Max running slot', async () => {
    const h = await harness('--fake-scenario permission', 1);
    const [a, b] = await h.sup.spawn(spec({ attempts: 2 }));
    await h.status(a!.id, 'needs-permission');
    expect(h.get(b!.id).status).toBe('queued');
    expect(h.sup.runningCount()).toBe(1);
    await h.sup.archive(a!.id, { reason: 'archived-by-user' });
    expect(h.sup.get(a!.id)).toBeUndefined();
    expect(h.saved.get(a!.id)).toMatchObject({ status: 'stopped', archived: { reason: 'archived-by-user', worktreeRemoved: false } });
    expect(h.saved.get(a!.id)?.pendingPermission).toBeUndefined();
    // The queued attempt gets the slot.
    await h.status(b!.id, 'needs-permission');
  });

  it('unarchive brings it back stopped and resumable with --resume; a deleted worktree blocks Resume', async () => {
    const h = await harness('--fake-scenario basic');
    const [a] = await h.sup.spawn(spec());
    const first = await h.status(a!.id, 'turn-ended');
    const archived = await h.sup.archive(a!.id, { reason: 'archived-by-user' });
    const specA = spec();

    const back = h.sup.unarchive({ spec: specA, summary: archived, lastSeq: 900 });
    expect(back.archived).toBeUndefined();
    expect(back.status).toBe('turn-ended');
    expect(h.sup.list().map((x) => x.id)).toEqual([a!.id]);
    expect(h.saved.get(a!.id)?.archived).toBeUndefined();
    h.sup.send(a!.id, { kind: 'text', text: 'carry on' });
    await waitFor(() => h.get(a!.id).lastMessage === `Resumed session ${first.sessionId}.`, 10_000, 'resumed after unarchive');
    expect(h.events.filter((e) => e.agentId === a!.id && e.seq > 900).length).toBeGreaterThan(0);

    // Archived with its worktree deleted: back on the Wall, but Resume and replies are refused.
    await h.status(a!.id, 'turn-ended');
    const gone = await h.sup.archive(a!.id, { reason: 'discarded', deleteWorktree: true });
    const blocked = h.sup.unarchive({ spec: specA, summary: gone, resumeBlocked: WORKTREE_GONE });
    expect(blocked.resumeBlocked).toBe(WORKTREE_GONE);
    await expect(h.sup.resume(a!.id)).rejects.toThrow(/cannot be resumed/);
    expect(() => h.sup.send(a!.id, { kind: 'text', text: 'hi' })).toThrow(/cannot be resumed/);
  }, 30_000);

  it('archived before it started and brought back: Resume sends the goal with its attachments', async () => {
    const h = await harness('--fake-scenario basic');
    h.settings.agents.maxRunning = 0;
    const attachments: MessageAttachment[] = [
      { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', name: 'shot.png' },
      { kind: 'file', path: '/picked/notes.txt', name: 'notes.txt', size: 5 },
    ];
    const [a] = await h.sup.spawn(spec({ attachments }));
    const id = a!.id;
    await h.sup.archive(id, { reason: 'archived-by-user' });
    expect(h.savedFirst.get(id)).toEqual(attachments);

    const h2 = await harness('--fake-scenario basic');
    h2.savedFirst.set(id, h.savedFirst.get(id)!);
    h2.sup.unarchive({ spec: spec(), summary: h.saved.get(id)!, lastSeq: 10, firstAttachments: h.savedFirst.get(id)! });
    await h2.sup.resume(id);
    await h2.status(id, 'turn-ended');
    expect(h2.events.filter((e) => e.type === 'user-text')).toMatchObject([{ text: expect.stringContaining('Make the tests pass.'), attachments }]);
    expect(h2.savedFirst.has(id)).toBe(false);
  }, 30_000);

  it('unarchive of an agent that never started: Resume starts it with its goal; archived again after it worked, it is resumed', async () => {
    const h = await harness('--fake-scenario basic');
    h.settings.agents.maxRunning = 0; // no free slot: it stays queued
    const [a] = await h.sup.spawn(spec());
    const id = a!.id;
    expect(h.get(id).status).toBe('queued');
    await h.sup.archive(id, { reason: 'archived-by-user' });

    // The restart between the two: another Supervisor, on what the first one saved.
    const h2 = await harness('--fake-scenario basic');
    const goals = () => h2.events.filter((e) => e.type === 'user-text' && e.text === 'Make the tests pass.').length;
    expect(h2.sup.unarchive({ spec: spec(), summary: h.saved.get(id)!, lastSeq: 10 })).toMatchObject({ status: 'stopped', started: false });
    await h2.sup.resume(id);
    const worked = await h2.status(id, 'turn-ended');
    expect(h2.events.find((e) => e.type === 'user-text')).toMatchObject({ text: 'Make the tests pass.' });
    expect(worked).toMatchObject({ started: true, sessionId: a!.sessionId });
    expect(worked.lastMessage).not.toContain('Resumed session');

    await h2.sup.archive(id, { reason: 'archived-by-user' });
    h2.sup.unarchive({ spec: spec(), summary: h2.saved.get(id)!, lastSeq: 100 });
    h2.sup.send(id, { kind: 'text', text: 'carry on' });
    await waitFor(() => h2.get(id).lastMessage === `Resumed session ${a!.sessionId}.`, 10_000, 'resumed after unarchive');
    expect(goals()).toBe(1);
  }, 30_000);

  it.each(['codex', 'antigravity'] as const)('unarchive of a %s agent that never started (no session yet): Resume starts it with its goal', async (provider) => {
    const s = spec({ provider, strategy: { kind: 'single', lead: { model: 'default' } } });
    const h = await harness('');
    h.settings.agents.maxRunning = 0; // no free slot: it stays queued
    const [a] = await h.sup.spawn(s);
    const id = a!.id;
    await h.sup.archive(id, { reason: 'archived-by-user' });
    const saved = h.saved.get(id)!;
    expect(saved).toMatchObject({ started: false });
    expect(saved.sessionId).toBeUndefined();

    const h2 = await harness('');
    const log = join(tempDir('oide-replay-log-'), 'replay.log');
    h2.settings.codex.extraFlags = `--enable=replay-fixture:basic --enable=replay-log:${JSON.stringify(log)}`;
    h2.settings.antigravity.extraFlags = `--replay-fixture=basic --replay-log=${JSON.stringify(log)}`;
    expect(h2.sup.unarchive({ spec: s, summary: saved, lastSeq: 10 })).toMatchObject({ status: 'stopped', started: false });
    await h2.sup.resume(id);
    const worked = await waitFor(() => h2.events.some((e) => e.type === 'result') && h2.get(id), 15_000, 'its first turn');
    expect(worked).toMatchObject({ started: true, sessionId: expect.any(String) });
    expect(h2.events.filter((e) => e.type === 'user-text')).toMatchObject([{ text: 'Make the tests pass.' }]);
    // What the CLI got: a new session, and the goal as its first turn.
    const sent = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { in?: string }).flatMap((x) => (x.in ? [JSON.parse(x.in) as { method?: string; params?: unknown }] : []));
    expect(sent.some((m) => m.method === 'thread/resume' || m.method === 'session/resume' || m.method === 'session/load')).toBe(false);
    const turns = sent.filter((m) => m.method === (provider === 'codex' ? 'turn/start' : 'session/prompt'));
    expect(turns).toHaveLength(1);
    expect(JSON.stringify(turns[0]!.params)).toContain('Make the tests pass.');
  }, 30_000);

  it('a worktree Unarchive made again from its branch runs the setup before the next turn, also after a restart', async () => {
    const setups: string[] = [];
    const h = await harness('--fake-scenario basic', 3, async ({ path }) => {
      setups.push(path);
      return { ok: true };
    });
    const [a] = await h.sup.spawn(spec());
    const first = await h.status(a!.id, 'turn-ended');
    expect(setups).toEqual([first.worktreePath]);
    const gone = await h.sup.archive(a!.id, { reason: 'archived-by-user', deleteWorktree: true });
    // As AgentsService.unarchive after WorktreeManager.restore: the new folder, and the note that it was recreated.
    const fresh = tempDir('oide-wt-recreated-');
    const recreated = { ...gone, worktreePath: fresh, worktreeRecreated: { at: 1, branch: gone.branch! } };
    const back = h.sup.unarchive({ spec: spec(), summary: recreated });
    expect(back.resumeBlocked).toBeUndefined();
    expect(back.worktreeRecreated).toEqual({ at: 1, branch: 'oide/fix-tests' });
    expect(h.saved.get(a!.id)?.worktreeRecreated).toBeDefined();

    // A restart before the next turn: the restored agent still owes its setup.
    const sup2 = new Supervisor({ worktrees: { create: async () => ({ path: fresh }), runSetup: async ({ path }) => (setups.push(`restart:${path}`), { ok: true }) }, sink: { append: () => {} }, settings: { get: () => testSettings({ extraFlags: '--fake-scenario basic' }), cli: () => fakeCli, project: () => ({ path: '/repo', trusted: true, rules: { allow: [], deny: [] } }) }, broker: h.mcp });
    cleanups.push(() => sup2.shutdown());
    sup2.restore([{ spec: spec(), summary: { ...h.saved.get(a!.id)!, id: 'other' } }]);

    h.sup.send(a!.id, { kind: 'text', text: 'carry on' });
    await waitFor(() => h.get(a!.id).lastMessage === `Resumed session ${first.sessionId}.`, 10_000, 'resumed in the recreated worktree');
    expect(setups).toEqual([first.worktreePath, fresh]);
    expect(h.get(a!.id).worktreePath).toBe(fresh);
    expect(h.get(a!.id).worktreeRecreated).toBeUndefined();
    expect(h.saved.get(a!.id)?.worktreeRecreated).toBeUndefined();

    sup2.send('other', { kind: 'text', text: 'carry on' });
    await waitFor(() => setups.includes(`restart:${fresh}`), 10_000, 'setup after a restart');
  }, 30_000);
});

describe('video export agents (ADR 0052)', () => {
  const video = () => spec({ title: 'Video of Login', workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'video-export' });
  const state = (n: number) => ({
    artifactId: 'art-1',
    artifactTitle: 'Login',
    options: { goal: 'Show sign-in', durationSec: 30 as const, voice: null, aspect: '16:9' as const },
    takes: Array.from({ length: n }, (_, i) => ({ n: i + 1, path: `/v/take-${i + 1}`, at: i })),
  });

  it('waits for a Max running slot, unlike other artifact agents', async () => {
    const h = await harness('--fake-scenario permission', 1);
    const [builder] = await h.sup.spawn(spec());
    await h.status(builder!.id, 'needs-permission');
    const [v] = await h.sup.spawn(video());
    expect(v).toMatchObject({ status: 'queued', purpose: 'video-export', artifactId: 'art-1' });
    const [chat] = await h.sup.spawn(spec({ title: 'Edit Login', workIn: 'artifact-folder', artifactId: 'art-1' }));
    expect(chat!.status).not.toBe('queued');
    expect(h.get(v!.id).status).toBe('queued');
    await h.sup.archive(builder!.id, { reason: 'archived-by-user' });
    await waitFor(() => h.get(v!.id).status !== 'queued', 10_000, 'video agent got the slot');
  }, 30_000);

  it('keeps its purpose and takes through archive and unarchive; setVideoExport ignores other agents', async () => {
    const h = await harness('--fake-scenario basic');
    const [v] = await h.sup.spawn(video());
    const [other] = await h.sup.spawn(spec());
    h.sup.setVideoExport(v!.id, state(1));
    h.sup.setVideoExport(v!.id, state(2));
    h.sup.setVideoExport(other!.id, state(1));
    expect(h.get(other!.id).videoExport).toBeUndefined();
    expect(h.saved.get(v!.id)).toMatchObject({ purpose: 'video-export', videoExport: { takes: [{ n: 1 }, { n: 2 }] } });

    const archived = await h.sup.archive(v!.id, { reason: 'archived-by-user' });
    expect(archived).toMatchObject({ purpose: 'video-export', videoExport: { takes: [{ n: 1 }, { n: 2 }] } });
    const back = h.sup.unarchive({ spec: video(), summary: h.saved.get(v!.id)! });
    expect(back).toMatchObject({ purpose: 'video-export', videoExport: { takes: [{ n: 1 }, { n: 2 }] } });
    h.sup.setVideoExport(v!.id, state(3));
    expect(h.get(v!.id).videoExport?.takes).toHaveLength(3);
  }, 30_000);

  it('refuses a video export spec that is not one Claude Code agent of a design', async () => {
    const h = await harness('--fake-scenario basic');
    await expect(h.sup.spawn(spec({ purpose: 'video-export' }))).rejects.toThrow(/video export agent/);
    await expect(h.sup.spawn({ ...video(), attempts: 2 })).rejects.toThrow(/video export agent/);
    expect(h.sup.list()).toEqual([]);
  });
});

describe('Supervisor.restore: interrupted agents', () => {
  it('marks agents that were working as Interrupted (restart or crash) and clears it once they run again', async () => {
    const h = await harness('--fake-scenario basic');
    const base = (id: string, status: AgentSummary['status']) => ({ ...createSummary({ id, projectId: 'p1', title: id, mode: 'default', model: 'sonnet', status, sessionId: `00000000-0000-4000-8000-00000000000${id.length}` }) });
    const restored = h.sup.restore([
      { spec: spec({ title: 'working' }), summary: base('working', 'running'), interruption: 'crash' },
      { spec: spec({ title: 'asking' }), summary: base('asking', 'needs-permission') },
      { spec: spec({ title: 'idle' }), summary: base('idle', 'turn-ended') },
      { spec: spec({ title: 'paused' }), summary: base('paused1', 'paused') },
      { spec: spec({ title: 'archived' }), summary: { ...base('archived', 'stopped'), archived: { at: 1, reason: 'merged', worktreeRemoved: true } } },
    ]);
    const by = Object.fromEntries(restored.map((s) => [s.id, s]));
    expect(Object.keys(by).sort()).toEqual(['asking', 'idle', 'paused1', 'working']);
    expect(by.working).toMatchObject({ status: 'stopped', interrupted: { reason: 'crash' } });
    expect(by.asking).toMatchObject({ status: 'stopped', interrupted: { reason: 'restart' } });
    expect(by.idle!.interrupted).toBeUndefined();
    expect(by.paused1).toMatchObject({ status: 'stopped' });
    expect(by.paused1!.interrupted).toBeUndefined();

    await h.sup.resume('working');
    await h.status('working', 'turn-ended');
    expect(h.get('working').interrupted).toBeUndefined();
  }, 30_000);
});

describe('AgentReducer cost', () => {
  it('sums the CLI-reported cost across turns and processes', () => {
    const r = new AgentReducer(createSummary({ id: 'agent-1', projectId: 'p', title: 't', mode: 'default', model: 'sonnet' }));
    const result = (total: number) => ({ type: 'result' as const, subtype: 'success', isError: false, totalCostUsd: total });
    for (const e of stamp([{ type: 'init', sessionId: 's' } as AgentEventDraft, result(0.01), result(0.25), { type: 'init', sessionId: 's' } as AgentEventDraft, result(0.1)])) r.apply(e);
    expect(r.summary.costUsd).toBeCloseTo(0.35, 6);
  });
});
