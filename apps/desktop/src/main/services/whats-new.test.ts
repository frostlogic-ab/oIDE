import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WhatsNew } from '@oide/protocol';
import { compareVersions, LAST_VERSION_KEY, MAX_RELEASES, parseChangelog, WhatsNewService, type WhatsNewOptions } from './whats-new.js';

const CHANGELOG = `# Changelog

All notable changes to oIDE are recorded here.

## [0.3.0](https://github.com/acme/oIDE/compare/v0.2.0...v0.3.0) (2026-11-30)


### Added

* **site:** track clicks ([4c87d86](https://github.com/acme/oIDE/commit/4c87d86d945ded0820df075027b9e28238daafd5))
* **focus:** suggest actions ([#111](https://github.com/acme/oIDE/issues/111)) ([d4c24f0](https://github.com/acme/oIDE/commit/d4c24f0305f75cb862a1b42eab7258c99ebfaf42))


### Fixed

* keep the saved PATH ([cc06c0a](https://github.com/acme/oIDE/commit/cc06c0a))

## [0.2.0](https://github.com/acme/oIDE/compare/v0.1.0...v0.2.0) (2026-11-29)

### Added

* two

## 0.1.0 (2026-11-01)

* first
`;

function kv(initial?: string) {
  const m = new Map<string, unknown>(initial !== undefined ? [[LAST_VERSION_KEY, initial]] : []);
  return { map: m, get: (k: string) => m.get(k), set: (k: string, v: unknown) => void m.set(k, v) };
}

function svc(o: Partial<WhatsNewOptions> & { last?: string } = {}) {
  const store = o.kv ?? kv(o.last);
  const s = new WhatsNewService({ currentVersion: '0.3.0', changelog: CHANGELOG, kv: store, usedBefore: () => true, ...o });
  return { s, store: store as ReturnType<typeof kv> };
}

describe('parseChangelog', () => {
  it('splits release-please sections, newest first, without commit links', () => {
    const { releases, repoUrl } = parseChangelog(CHANGELOG);
    expect(repoUrl).toBe('https://github.com/acme/oIDE');
    expect(releases.map((r) => [r.version, r.date])).toEqual([
      ['0.3.0', '2026-11-30'],
      ['0.2.0', '2026-11-29'],
      ['0.1.0', '2026-11-01'],
    ]);
    const md = releases[0]!.markdown;
    expect(md.startsWith('### Added')).toBe(true);
    expect(md).toContain('* **site:** track clicks\n');
    expect(md).toContain('* **focus:** suggest actions ([#111](https://github.com/acme/oIDE/issues/111))');
    expect(md).not.toMatch(/commit\//);
    expect(md).not.toMatch(/\n{3,}/);
    expect(md).not.toContain('All notable changes');
  });

  it('reads CRLF files and skips headings that are not versions', () => {
    const { releases } = parseChangelog('# Changelog\r\n\r\n## Unreleased\r\n\r\n* wip\r\n\r\n## [1.0.0-beta.1](x) (2026-01-02)\r\n\r\n* beta\r\n');
    expect(releases).toEqual([{ version: '1.0.0-beta.1', date: '2026-01-02', markdown: '* beta' }]);
  });

  it("parses the repository's own CHANGELOG.md", () => {
    const real = readFileSync(join(import.meta.dirname, '../../../../../CHANGELOG.md'), 'utf8');
    const { releases, repoUrl } = parseChangelog(real);
    expect(releases.length).toBeGreaterThan(0);
    expect(repoUrl).toMatch(/^https:\/\/github\.com\//);
    for (const r of releases) expect(r.markdown).not.toMatch(/\/commit\/[0-9a-f]+\)\)/);
  });
});

describe('compareVersions', () => {
  it('orders semantic versions, prereleases before their release', () => {
    const sorted = ['1.0.0', '0.10.0', '0.9.1', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0-alpha', '0.9.0'].sort(compareVersions);
    expect(sorted).toEqual(['0.9.0', '0.9.1', '0.10.0', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0']);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });
});

describe('WhatsNewService', () => {
  it('a fresh install records its version and shows nothing', () => {
    const { s, store } = svc({ usedBefore: () => false });
    expect(s.get()).toBeNull();
    expect(store.map.get(LAST_VERSION_KEY)).toBe('0.3.0');
  });

  it('after an update shows every version since the last one, newest first, until seen', () => {
    const onClosed = vi.fn();
    const { s, store } = svc({ last: '0.1.0', onClosed });
    const w = s.get();
    expect(WhatsNew.parse(w)).toEqual(w);
    expect(w?.version).toBe('0.3.0');
    expect(w?.previousVersion).toBe('0.1.0');
    expect(w?.releases.map((r) => r.version)).toEqual(['0.3.0', '0.2.0']);
    expect(w?.truncated).toBe(false);
    expect(w?.changelogUrl).toBe('https://github.com/acme/oIDE/blob/main/CHANGELOG.md');
    // Not recorded until the user closes it: a crash before then shows it again next launch.
    expect(store.map.get(LAST_VERSION_KEY)).toBe('0.1.0');
    s.seen('button');
    expect(s.get()).toBeNull();
    expect(store.map.get(LAST_VERSION_KEY)).toBe('0.3.0');
    expect(onClosed).toHaveBeenCalledWith({ via: 'button', releases: 2 });
    // The next launch shows nothing.
    expect(new WhatsNewService({ currentVersion: '0.3.0', changelog: CHANGELOG, kv: store, usedBefore: () => true }).get()).toBeNull();
  });

  it('a profile from before What\'s new existed sees only the running version', () => {
    const { s } = svc();
    expect(s.get()?.releases.map((r) => r.version)).toEqual(['0.3.0']);
    expect(s.get()?.previousVersion).toBeUndefined();
  });

  it('same version, a downgrade, or no notes for the version: nothing, and the version is recorded', () => {
    expect(svc({ last: '0.3.0' }).s.get()).toBeNull();
    const down = svc({ last: '0.4.0' });
    expect(down.s.get()).toBeNull();
    expect(down.store.map.get(LAST_VERSION_KEY)).toBe('0.3.0');
    const dev = svc({ last: '0.3.0', currentVersion: '0.3.1' });
    expect(dev.s.get()).toBeNull();
    expect(dev.store.map.get(LAST_VERSION_KEY)).toBe('0.3.1');
    expect(svc({ last: '0.1.0', changelog: '' }).s.get()).toBeNull();
  });

  it(`keeps the newest ${MAX_RELEASES} versions and says the rest were left out`, () => {
    const many = Array.from({ length: MAX_RELEASES + 5 }, (_, i) => `## [0.${MAX_RELEASES + 5 - i}.0](x) (2026-01-01)\n\n* change ${i}\n`).join('\n');
    const { s } = svc({ last: '0.0.1', currentVersion: `0.${MAX_RELEASES + 5}.0`, changelog: many });
    expect(s.get()?.releases).toHaveLength(MAX_RELEASES);
    expect(s.get()?.releases[0]?.version).toBe(`0.${MAX_RELEASES + 5}.0`);
    expect(s.get()?.truncated).toBe(true);
    expect(s.get()?.changelogUrl).toBeUndefined();
  });

  it('closing when nothing was pending records the version without telemetry', () => {
    const onClosed = vi.fn();
    const { s } = svc({ last: '0.3.0', onClosed });
    s.seen('dismissed');
    expect(onClosed).not.toHaveBeenCalled();
  });
});
