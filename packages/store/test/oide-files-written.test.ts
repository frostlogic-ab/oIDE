import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openStore, OideFilesWritten, KvRepo, openDatabase } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const CONFIG = '.oide/config.json';

describe('OideFilesWritten (what oIDE wrote to a project’s .oide settings files)', () => {
  it('a write records the sha-256 of the exact bytes written', async () => {
    const store = openStore(':memory:');
    const repo = tempDir();
    await store.oideWrites.write(repo, 'config', { version: 1, humanPaths: ['infra/**'] });
    const bytes = readFileSync(join(repo, CONFIG));
    expect(store.oideWrites.records(repo)).toEqual({ [CONFIG]: sha(bytes) });
    expect(store.oideWrites.isOwn(repo, CONFIG, bytes)).toBe(true);
    expect([...(await store.oideWrites.ownNow(repo))]).toEqual([CONFIG]);
    // Kept in oIDE's database (ui_state), never in the project.
    expect(store.ui.kv.keys().filter((k) => k.startsWith('oide-files:written:'))).toHaveLength(1);
    store.close();
  });

  it('a rewrite replaces the record; the earlier content is no longer oIDE’s', async () => {
    const store = openStore(':memory:');
    const repo = tempDir();
    await store.settings.saveProjectConfig(repo, { humanPaths: ['a/**'] });
    const first = readFileSync(join(repo, CONFIG));
    await store.settings.saveProjectConfig(repo, { humanPaths: ['b/**'] });
    const second = readFileSync(join(repo, CONFIG));
    expect(store.oideWrites.records(repo)).toEqual({ [CONFIG]: sha(second) });
    expect(store.oideWrites.isOwn(repo, CONFIG, second)).toBe(true);
    expect(store.oideWrites.isOwn(repo, CONFIG, first)).toBe(false);
    store.close();
  });

  it('a missing record means not own; a hand edit after oIDE’s write is not own', async () => {
    const store = openStore(':memory:');
    const repo = tempDir();
    expect(store.oideWrites.isOwn(repo, CONFIG, '{}\n')).toBe(false);
    expect([...(await store.oideWrites.ownNow(repo))]).toEqual([]);
    await store.settings.saveProjectPermissions(repo, { allow: [], ask: [], deny: ['WebFetch'] });
    expect(store.oideWrites.isOwn(repo, CONFIG, '{}\n')).toBe(false);
    expect([...(await store.oideWrites.ownNow(repo))]).toEqual(['.oide/permissions.json']);
    writeFileSync(join(repo, '.oide', 'permissions.json'), readFileSync(join(repo, '.oide', 'permissions.json'), 'utf8').replace('WebFetch', 'Bash'));
    expect([...(await store.oideWrites.ownNow(repo))]).toEqual([]);
    // Another project folder has no record.
    expect(store.oideWrites.records(tempDir())).toEqual({});
    store.close();
  });

  it('every SettingsService write to a project records it: config, permissions, techniques (also a delete)', async () => {
    const store = openStore(':memory:');
    const repo = tempDir();
    await store.settings.saveProjectConfig(repo, { humanPaths: ['a/**'] });
    await store.settings.saveProjectPermissions(repo, { allow: [], ask: [], deny: ['WebFetch'] });
    await store.settings.saveTechnique({ id: 'team', name: 'T', description: '', text: 'x', placement: 'first-message', builtIn: false, enabledByDefault: false, scope: 'project' }, repo);
    const files = ['.oide/config.json', '.oide/permissions.json', '.oide/techniques.json'];
    expect(Object.keys(store.oideWrites.records(repo)).sort()).toEqual(files);
    expect([...(await store.oideWrites.ownNow(repo))].sort()).toEqual(files);
    await store.settings.deleteTechnique('team', repo);
    expect(store.oideWrites.isOwn(repo, '.oide/techniques.json', readFileSync(join(repo, '.oide', 'techniques.json')))).toBe(true);
    store.close();
  });

  it('checks.json and extensions.json are never recorded (a changed checks list always holds landing)', async () => {
    const db = openDatabase(':memory:');
    const written = new OideFilesWritten(new KvRepo(db, 'ui_state'));
    const repo = tempDir();
    await written.write(repo, 'checks', { version: 1, checks: [{ id: 'test', name: 'Test', command: 'pnpm test' }] });
    await written.write(repo, 'extensions', { version: 1 });
    expect(written.records(repo)).toEqual({});
    expect([...(await written.ownNow(repo))]).toEqual([]);
    db.close();
  });
});
