import { describe, expect, it } from 'vitest';
import { clock, make, useObserverClock } from './testing.js';

useObserverClock();

describe('settings and extensions', () => {
  it('project_setup_saved: set or cleared, never the command or the project', () => {
    const t = make(true);
    t.o.command('settings.saveProjectSetup', { projectId: 'p1', setup: 'npm ci --token secret' }, { ok: true });
    t.o.command('settings.saveProjectSetup', { projectId: 'p1', setup: null }, { ok: true });
    expect(t.events).toEqual([
      { name: 'project_setup_saved', props: { action: 'set' } },
      { name: 'project_setup_saved', props: { action: 'cleared' } },
    ]);
  });

  it('extension_installed: official marketplace ids only, never folder, git or a custom index', () => {
    const ext = (source: string, name = 'oide-browser-preview') => ({
      id: 'x',
      name,
      version: '1.0.0',
      displayName: 'X',
      source,
      path: 'C:\\x',
      manifest: {},
    });
    const off = make(true);
    off.o.command('extensions.install', { name: 'oide-browser-preview' }, ext('marketplace'));
    off.o.command('extensions.install', { name: 'x' }, ext('folder', 'my-local-thing'));
    off.o.command('extensions.install', { name: 'x' }, ext('git', 'acme-internal'));
    expect(off.events).toEqual([
      { name: 'extension_installed', props: { extension: 'oide-browser-preview', source: 'marketplace' } },
    ]);
    const custom = make(false);
    custom.o.command('extensions.install', { name: 'oide-browser-preview' }, ext('marketplace'));
    expect(custom.events).toEqual([]);
  });

  it('builtin_extension_toggled: built-ins only, with the scope, never another extension', () => {
    const ext = (source: string, name: string) => ({ id: name, name, version: '1.0.0', displayName: 'X', source, path: '/x', manifest: {} });
    const { o, events } = make();
    o.command('extensions.setEnabled', { id: '@oide/ext-spannercg', projectId: 'p1', enabled: true }, ext('builtin', '@oide/ext-spannercg'));
    o.command('extensions.setEnabled', { id: '@oide/ext-git', enabled: false }, ext('builtin', '@oide/ext-git'));
    o.command('extensions.setEnabled', { id: 'oide-browser-preview', enabled: true }, ext('marketplace', 'oide-browser-preview'));
    o.command('extensions.setEnabled', { id: 'my-local-thing', enabled: true }, ext('folder', 'my-local-thing'));
    expect(events).toEqual([
      { name: 'builtin_extension_toggled', props: { extension: '@oide/ext-spannercg', enabled: true, scope: 'project' } },
      { name: 'builtin_extension_toggled', props: { extension: '@oide/ext-git', enabled: false, scope: 'global' } },
    ]);
  });

  it('builtin_extension_status: once per change of state, built-ins only, never the text', () => {
    const { o, events } = make();
    const changed = (extension: string, state: string | null, projectId?: string, builtin = true) =>
      o.emitted('extensions.statusChanged', { extension, ...(projectId ? { projectId } : {}), builtin, status: state && { extension, state, text: 'Indexing ACME', actions: [] } });
    changed('@oide/ext-spannercg', 'working', 'p1');
    changed('@oide/ext-spannercg', 'working', 'p1');
    changed('@oide/ext-spannercg', 'error', 'p1');
    changed('@oide/ext-spannercg', 'error');
    changed('@oide/ext-spannercg', null, 'p1');
    changed('@oide/ext-spannercg', 'error', 'p1');
    changed('acme-private-ext', 'error', undefined, false);
    // A local extension that takes a built-in's name is still not one.
    changed('@oide/ext-git', 'error', undefined, false);
    const props = (state: string, scope: string) => ({ name: 'builtin_extension_status', props: { extension: '@oide/ext-spannercg', state, scope } });
    expect(events).toEqual([props('working', 'project'), props('error', 'project'), props('error', 'global'), props('error', 'project')]);
  });

  it('builtin_extension_status: routine work after a success sends nothing until it ends differently', () => {
    const { o, events } = make();
    for (const state of ['working', 'ok', 'working', 'ok', 'working', 'ok', 'working', 'error', 'working', 'ok'])
      o.emitted('extensions.statusChanged', { extension: '@oide/ext-spannercg', projectId: 'p1', builtin: true, status: { extension: '@oide/ext-spannercg', state, text: 'Syncing', actions: [] } });
    expect(events.map((e) => e.props.state)).toEqual(['working', 'ok', 'error', 'working', 'ok']);
  });

  it('setting_changed: allow-listed keys only, never values, rate limited per key', () => {
    const { o, events } = make();
    o.command(
      'settings.update',
      {
        patch: {
          agents: { maxRunning: 5 },
          claude: { cliPath: 'C:\\Users\\jane\\claude.exe' },
          models: { custom: [] },
        },
      },
      {},
    );
    o.command('settings.update', { patch: { agents: { maxRunning: 6 } } }, {});
    clock.now += 11_000;
    o.command('settings.update', { patch: { agents: { maxRunning: 7 } } }, {});
    expect(events.map((e) => e.props.key)).toEqual([
      'agents.maxRunning',
      'claude.cliPath',
      'agents.maxRunning',
    ]);
    expect(JSON.stringify(events)).not.toMatch(/jane|claude\.exe|5|6|7/);
  });

  it('pool_saved: the strategy and a size bucket when the account pool is saved, never which accounts', () => {
    const { o, events } = make();
    const pool = [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'default' }, { provider: 'codex' }];
    o.command('settings.update', { patch: { agents: { autopilot: { pool, pick: 'least_usage' } } } }, { agents: { autopilot: { pool, pick: 'least_usage' } }, accounts: { defaultLabel: 'Jane personal', list: [{ id: 'acc-work', label: 'ACME work' }] } });
    o.command('settings.update', { patch: { agents: { maxRunning: 4 } } }, { agents: { autopilot: { pool, pick: 'least_usage' } } });
    const saved = events.filter((e) => e.name === 'pool_saved');
    expect(saved.map((e) => e.props)).toEqual([{ pick: 'least_usage', size: '2-5' }]);
    expect(JSON.stringify(saved)).not.toMatch(/acc-work|ACME|Jane|codex|claude/);
  });

  it('extension host failures are error reports without the extension name', () => {
    const { o, errors } = make();
    o.emitted('extensions.hostState', { name: 'acme-private-ext', state: 'failed', panelIds: [] });
    o.emitted('extensions.hostState', { name: 'acme-private-ext', state: 'running', panelIds: [] });
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain('acme');
  });
});
