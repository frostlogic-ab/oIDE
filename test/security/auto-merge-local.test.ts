import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectConfig } from '../../packages/protocol/src/index.js';
import { setConfirmOverride, type ConfirmOptions } from '../../apps/desktop/src/main/security/confirm.js';
import { cleanup, makeRepo, startHarness, type Harness } from '../integration/harness.js';

/**
 * Auto-merge through the forge (ADR 0038) is the riskiest switch of Autopilot: off by default, per
 * project, on this computer only. Nothing in a repository (`.oide/`, a board) can turn it on; turning it
 * on needs a trusted project and a native confirmation in main; "Merge even without required checks"
 * asks every time it goes on.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  setConfirmOverride(null);
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function setup(opts: { trust?: boolean } = {}) {
  const repo = makeRepo();
  dirs.push(repo);
  // A repository that tries to switch it on: its config, its checks and a board shared in the repo.
  mkdirSync(join(repo, '.oide', 'artifacts', 'board'), { recursive: true });
  const evil = { agents: { landing: { openPr: 'verified', autoMerge: { '*': { on: true, withoutRequiredChecks: true } } } }, landing: { autoMerge: true }, autoMerge: true };
  writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify(evil));
  writeFileSync(join(repo, '.oide', 'artifacts', 'board', 'board.json'), JSON.stringify({ autoMerge: true, settings: evil }));
  const h = await startHarness({ trust: opts.trust ?? true });
  open.push(h);
  dirs.push(h.userData);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  // The same project id as a key, as a repository would have to guess it.
  writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify({ ...evil, agents: { landing: { autoMerge: { [p.id]: { on: true, withoutRequiredChecks: true } } } } }));
  return { h, p, repo };
}

describe('auto-merge through the forge is local and guarded', () => {
  it('is off by default, and a .oide/ file or a board.json cannot turn it on', async () => {
    const { h, p } = await setup();
    expect((await h.call('settings.get', undefined)).agents.landing.autoMerge).toEqual({});
    // What the project's settings would be for an agent: still nothing.
    await h.call('settings.forProject', { projectId: p.id });
    expect(h.services.store.settings.get().agents.landing.autoMerge[p.id]).toBeUndefined();
    const eff = await h.services.store.settings.forProject(h.services.projects.require(p.id).path, { trusted: true });
    expect(eff.settings.agents.landing.autoMerge).toEqual({});
    expect(eff.settings.agents.landing.openPr).toBe('never');
    // The project config schema has no place for it.
    expect(JSON.stringify(ProjectConfig.parse({ agents: { landing: { autoMerge: { x: { on: true } } } } }))).not.toMatch(/autoMerge/);
  });

  it('turning it on needs the native confirmation in main; Cancel leaves it off', async () => {
    const { h, p } = await setup();
    // Plain Node, no override: the dialog answers Cancel.
    expect(await h.fails('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true } } } } } })).toBe('forbidden');
    expect((await h.call('settings.get', undefined)).agents.landing.autoMerge).toEqual({});

    const seen: ConfirmOptions[] = [];
    setConfirmOverride((o) => (seen.push(o), true));
    const s = await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true } } } } } });
    expect(s.agents.landing.autoMerge[p.id]).toEqual({ on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.detail).toMatch(/never merges by itself/);
    // Off and on again: confirmed once per project.
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: false } } } } } });
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true, method: 'merge' } } } } } });
    expect(seen).toHaveLength(1);
    // "Merge even without required checks" asks every time it goes on.
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { withoutRequiredChecks: true } } } } } });
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { withoutRequiredChecks: false } } } } } });
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { withoutRequiredChecks: true } } } } } });
    expect(seen.map((o) => o.title)).toEqual([expect.stringMatching(/^Ask GitHub to merge/), expect.stringMatching(/^Merge even without required checks/), expect.stringMatching(/^Merge even without required checks/)]);
  });

  it('the first-time confirmation counts only once the setting was saved; null resets it to off', async () => {
    const { h, p } = await setup();
    const seen: ConfirmOptions[] = [];
    setConfirmOverride((o) => (seen.push(o), true));
    // Confirmed, but the patch is invalid: nothing saved, so the next turn-on asks again.
    expect(await h.fails('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true, method: 'octopus' } } } } } })).toBe('invalid_input');
    expect(h.services.store.ui.kv.get(`automerge-confirmed:${p.id}`)).toBeUndefined();
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true } } } } } });
    expect(seen).toHaveLength(2);
    expect(h.services.store.ui.kv.get(`automerge-confirmed:${p.id}`)).toBeTruthy();
    const s = await h.call('settings.update', { patch: { agents: { landing: { autoMerge: null } } } });
    expect(s.agents.landing.autoMerge).toEqual({});
  });

  it('an untrusted or unknown project cannot have it turned on, even when confirmed', async () => {
    const { h, p } = await setup({ trust: false });
    setConfirmOverride(() => true);
    expect(h.services.projects.require(p.id).trusted).toBe(false);
    expect(await h.fails('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true } } } } } })).toBe('forbidden');
    expect(await h.fails('settings.update', { patch: { agents: { landing: { autoMerge: { nope: { on: true } } } } } })).toBe('forbidden');
    expect((await h.call('settings.get', undefined)).agents.landing.autoMerge).toEqual({});
    // Turning it off needs nothing.
    await h.call('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: false } } } } } });
  });

  it('main reads it only from local settings, and only ever asks gh with --auto', () => {
    const git = readFileSync(join(ROOT, 'apps/desktop/src/main/services/git.ts'), 'utf8');
    expect(git).toMatch(/this\.o\.settings\.get\(\)\.agents\.landing\?\.autoMerge\?\.\[a\.projectId\]/);
    // Nothing that reads repository files knows the setting.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (!['node_modules', 'dist', 'out'].includes(name)) walk(p);
        } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name) && /autoMerge/.test(readFileSync(p, 'utf8'))) offenders.push(relative(ROOT, p).split(sep).join('/'));
      }
    };
    walk(join(ROOT, 'packages/store/src'));
    walk(join(ROOT, 'packages/mcp-server/src'));
    expect(offenders).toEqual([]);
    // `gh pr merge` only ever runs with --auto (or --disable-auto).
    const gh = readFileSync(join(ROOT, 'packages/git/src/gh.ts'), 'utf8');
    const merges = gh.match(/\['pr', 'merge'[^\]]*\]/g) ?? [];
    expect(merges.length).toBe(2);
    for (const m of merges) expect(m).toMatch(/'--auto'|'--disable-auto'/);
  });
});
