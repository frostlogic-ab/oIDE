import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectConfig, landingModeOf } from '../../packages/protocol/src/index.js';
import { setConfirmOverride, type ConfirmOptions } from '../../apps/desktop/src/main/security/confirm.js';
import { cleanup, makeRepo, startHarness, type Harness } from '../integration/harness.js';

/**
 * Settings › Projects › How work lands (ADR 0038 amendment "One choice per project"): Manual by default,
 * per project, on this computer only. Nothing in a repository (`.oide/`, a board) can choose a mode; any mode
 * but Manual needs a trusted project; "Merge into main" needs declared checks and, the first time, a native
 * confirmation in main; the switches from before cannot be used to get around any of it.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  setConfirmOverride(null);
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup(opts: { trust?: boolean; checks?: boolean } = {}) {
  const repo = makeRepo();
  dirs.push(repo);
  // A repository that tries to choose for the person who opened it: its config, its checks and a board.
  mkdirSync(join(repo, '.oide', 'artifacts', 'board'), { recursive: true });
  const evil = { agents: { landing: { mode: { '*': 'merge_main' }, openPr: 'verified', localMerge: { '*': { on: true, push: true } } } }, landing: { mode: 'merge_main' }, landingMode: 'merge_main' };
  writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify(evil));
  writeFileSync(join(repo, '.oide', 'artifacts', 'board', 'board.json'), JSON.stringify({ landingMode: 'merge_main', settings: evil }));
  if (opts.checks !== false) writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'test', name: 'Tests', command: 'node -e "0"', timeoutSec: 60 }] }));
  const h = await startHarness({ trust: opts.trust ?? true });
  open.push(h);
  dirs.push(h.userData);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  // The same project id as a key, as a repository would have to guess it.
  writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify({ ...evil, agents: { landing: { mode: { [p.id]: 'merge_main' }, localMerge: { [p.id]: { on: true, push: true } }, batch: { [p.id]: 10 } } } }));
  return { h, p, repo };
}

const mode = (h: Harness, projectId: string) => landingModeOf(h.services.store.settings.get(), projectId);

describe('How work lands is local, Manual by default, and guarded in main', () => {
  it('is Manual by default, and a .oide/ file or a board.json cannot change it', async () => {
    const { h, p } = await setup();
    expect((await h.call('settings.get', undefined)).agents.landing.mode).toEqual({});
    await h.call('settings.forProject', { projectId: p.id });
    expect(mode(h, p.id)).toBe('manual');
    const eff = await h.services.store.settings.forProject(h.services.projects.require(p.id).path, { trusted: true });
    expect(eff.settings.agents.landing.mode).toEqual({});
    expect(eff.settings.agents.landing.localMerge).toEqual({});
    expect(eff.settings.agents.landing.batch).toEqual({});
    expect(landingModeOf(eff.settings, p.id)).toBe('manual');
    // The project config schema has no place for it.
    expect(JSON.stringify(ProjectConfig.parse({ agents: { landing: { mode: { x: 'merge_main' } } }, landingMode: 'merge_main' }))).not.toMatch(/merge_main/);
    // The merge queue does not know the project.
    expect((await h.call('landing.status', undefined)).projects).toEqual([]);
  });

  it('"Merge into main" asks once in main, says it merges and pushes with no pull request, then asks about the checks; Cancel leaves Manual', async () => {
    const { h, p } = await setup();
    // Plain Node, no override: the dialog answers Cancel.
    expect(await h.fails('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'merge_main' }, localMerge: { [p.id]: { push: true } } } } } })).toBe('forbidden');
    expect(mode(h, p.id)).toBe('manual');

    const seen: ConfirmOptions[] = [];
    setConfirmOverride((o) => (seen.push(o), true));
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'merge_main' }, localMerge: { [p.id]: { push: true } } } } } });
    expect(mode(h, p.id)).toBe('merge_main');
    expect(h.services.store.settings.get().agents.landing.localMerge[p.id]).toEqual({ on: false, push: true });
    // One dialog covers merge and push; the checks nobody accepted yet are a separate yes, with every command.
    const both = [expect.stringMatching(/^Merge Verified work into main/), 'Run these checks on agents’ work?'];
    expect(seen.map((o) => o.title)).toEqual(both);
    expect(seen[1]!.detail).toContain('node -e "0"');
    expect((await h.call('checks.forProject', { projectId: p.id }))!.accepted).toBe(true);
    expect(seen[0]!.message).toMatch(/merge Verified work into main and push it, with no pull request/);
    // Back to Manual and on again: push takes effect again, so that is asked; the merge and the accepted checks are not.
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'manual' } } } } });
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'merge_main' } } } } });
    const alsoPush = expect.stringMatching(/^Also push main/);
    expect(seen.map((o) => o.title)).toEqual([...both, alsoPush]);
    // "And push" turned on again later asks every time.
    await h.call('settings.update', { patch: { agents: { landing: { localMerge: { [p.id]: { push: false } } } } } });
    await h.call('settings.update', { patch: { agents: { landing: { localMerge: { [p.id]: { push: true } } } } } });
    expect(seen.map((o) => o.title)).toEqual([...both, alsoPush, alsoPush]);
    // The two modes can never both be on: Pull request replaces it.
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'pull_request' } } } } });
    expect(mode(h, p.id)).toBe('pull_request');
  });

  it('"Merge into main" is refused for a project without declared checks', async () => {
    const { h, p } = await setup({ checks: false });
    setConfirmOverride(() => true);
    expect(await h.fails('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'merge_main' } } } } })).toBe('forbidden');
    expect(mode(h, p.id)).toBe('manual');
    // Pull request needs no checks.
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'pull_request' } } } } });
    expect(mode(h, p.id)).toBe('pull_request');
  });

  it('an untrusted or unknown project cannot leave Manual, even when confirmed', async () => {
    const { h, p } = await setup({ trust: false });
    setConfirmOverride(() => true);
    expect(h.services.projects.require(p.id).trusted).toBe(false);
    for (const m of ['pull_request', 'merge_main'] as const) {
      expect(await h.fails('settings.update', { patch: { agents: { landing: { mode: { [p.id]: m } } } } })).toBe('forbidden');
      expect(await h.fails('settings.update', { patch: { agents: { landing: { mode: { nope: m } } } } })).toBe('forbidden');
    }
    expect(mode(h, p.id)).toBe('manual');
    // Manual needs nothing.
    await h.call('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'manual' } } } } });
  });

  it('the switches from before cannot turn a mode on around these rules', async () => {
    const { h, p } = await setup();
    setConfirmOverride(() => true);
    expect(await h.fails('settings.update', { patch: { agents: { landing: { openPr: 'verified' } } } })).toBe('invalid_input');
    expect(await h.fails('settings.update', { patch: { agents: { landing: { localMerge: { [p.id]: { on: true } } } } } })).toBe('invalid_input');
    expect(await h.fails('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'yolo' } } } } })).toBe('invalid_input');
    const s = h.services.store.settings.get().agents.landing;
    expect(s.openPr).toBe('never');
    expect(s.localMerge[p.id]?.on).not.toBe(true);
    expect(mode(h, p.id)).toBe('manual');
  });

  it('nothing that reads repository files knows the setting', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      // Directory entries carry their type, so no stat precedes the read (no check-then-use race).
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!['node_modules', 'dist', 'out'].includes(entry.name)) walk(p);
        } else if (entry.isFile() && /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) && /landingMode|landing\.mode|merge_main/.test(readFileSync(p, 'utf8'))) offenders.push(relative(ROOT, p).split(sep).join('/'));
      }
    };
    walk(join(ROOT, 'packages/store/src'));
    walk(join(ROOT, 'packages/mcp-server/src'));
    expect(offenders).toEqual([]);
  });
});
