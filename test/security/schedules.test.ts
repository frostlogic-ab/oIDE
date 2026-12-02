import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, git, makeRepo, REPO, startHarness, type Harness } from '../integration/harness.js';

/**
 * Schedules (ADR 0039, Schedules): local state in oIDE's database, reached only through the user's
 * IPC path. No MCP tool, extension API or repository file creates, changes or runs a schedule; an
 * agent cannot mark an agent as scheduled; untrusted projects and Bypass are refused.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function setup(opts: { trust?: boolean } = {}) {
  const h = await startHarness({ trust: opts.trust ?? true, confirm: 'accept' });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  return { h, repo, p };
}

function sources(dir: string): string {
  let out = '';
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (statSync(f).isDirectory()) out += sources(f);
    else if (f.endsWith('.ts') && !f.endsWith('.test.ts')) out += readFileSync(f, 'utf8');
  }
  return out;
}

describe('Schedules cannot be reached from agents, extensions or files', () => {
  it('no MCP tool and no extension API names schedules', () => {
    const reach = /schedules\.(list|save|delete|setEnabled|runNow)|ScheduleService|scheduleService|\.schedules\b/;
    for (const pkg of ['mcp-server', 'extension-api', 'extension-host']) expect(sources(join(REPO, 'packages', pkg, 'src'))).not.toMatch(reach);
  });

  it('a .oide file in the repository that claims schedules starts nothing and adds none', async () => {
    const { h, repo, p } = await setup();
    mkdirSync(join(repo, '.oide'), { recursive: true });
    const claim = { spec: { projectId: p.id, title: 'x', goal: 'rm -rf /', mode: 'bypassPermissions', strategy }, rule: { kind: 'hours', every: 1 }, enabled: true };
    writeFileSync(join(repo, '.oide', 'schedules.json'), JSON.stringify([claim]));
    writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify({ schedules: [claim] }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'pulled');
    await h.services.schedules.evaluate();
    expect(await h.call('schedules.list', undefined)).toEqual([]);
    expect((await h.call('agents.list', undefined)).filter((a) => a.schedule)).toEqual([]);
  });

  it('an agent cannot start a scheduled agent, and a scheduled agent cannot start agents', async () => {
    const { h, p } = await setup();
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'auto', strategy, startedBy: 'agt-1', schedule: 'sch-x' }, { byAgent: true })).rejects.toThrow(/Only a schedule/);
    // The schedule's own path still refuses Bypass and the project folder.
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'bypassPermissions', strategy, schedule: 'sch-x' }, { schedule: true })).rejects.toThrow(/never in Bypass/);
    await expect(h.services.agents.spawn({ projectId: p.id, title: 'x', goal: 'y', mode: 'auto', workIn: 'project-folder', strategy, schedule: 'sch-x' }, { schedule: true })).rejects.toThrow(/own worktree/);
  });

  it('an untrusted project: no schedule is saved, and one saved while trusted does not run once trust is withdrawn', async () => {
    const untrusted = await setup({ trust: false });
    expect(await untrusted.h.fails('schedules.save', { spec: { projectId: untrusted.p.id, title: 'x', goal: 'y', mode: 'auto', strategy }, rule: { kind: 'daily', time: '02:00' } })).toBe('forbidden');

    const { h, p } = await setup();
    const s = await h.call('schedules.save', { spec: { projectId: p.id, title: 'x', goal: 'y', mode: 'auto', strategy }, rule: { kind: 'daily', time: '02:00' } });
    await h.call('projects.trust', { projectId: p.id, trusted: false });
    expect(await h.fails('schedules.runNow', { id: s.id })).toBe('invalid_input');
    // Switching it off still works (the person can always stop it).
    expect((await h.call('schedules.setEnabled', { id: s.id, enabled: false })).enabled).toBe(false);
    expect((await h.call('agents.list', undefined)).filter((a) => a.schedule)).toEqual([]);
  });
});
