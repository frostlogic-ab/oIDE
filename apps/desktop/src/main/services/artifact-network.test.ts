import { describe, expect, it, vi } from 'vitest';
import type { Settings } from '@oide/protocol';
import { previewProxy, NO_NETWORK_PROXY } from '../security/proxy.js';
import { ARTIFACT_CSP, ArtifactNetwork, artifactCsp, type ArtifactNetworkSettings } from './artifact-network.js';

const directives = (csp: string) =>
  new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values] as const;
    }),
  );

function fakeSettings(allowedHosts: string[] = []): ArtifactNetworkSettings & { listeners: Set<(s: Pick<Settings, 'artifacts'>) => void>; set(hosts: string[]): void } {
  let current: Pick<Settings, 'artifacts'> = { artifacts: { allowedHosts, keepVersions: 50 } };
  const listeners = new Set<(s: Pick<Settings, 'artifacts'>) => void>();
  const set = (hosts: string[]) => {
    current = { artifacts: { ...current.artifacts, allowedHosts: hosts } };
    for (const l of listeners) l(current);
  };
  return {
    listeners,
    set,
    get: () => structuredClone(current),
    update: (patch) => set((patch as { artifacts: { allowedHosts: string[] } }).artifacts.allowedHosts),
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

describe('artifactCsp (ADR 0032)', () => {
  it('with no hosts is the no-network policy it always was', () => {
    expect(ARTIFACT_CSP).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'",
    );
  });

  it('adds each allowed host as https on the default port to the asset directives only', () => {
    const d = directives(artifactCsp(['fonts.example.com', 'cdn.example.org', 'fonts.example.com']));
    for (const name of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src']) {
      expect(d.get(name), name).toEqual(expect.arrayContaining(['https://fonts.example.com', 'https://cdn.example.org']));
      expect(d.get(name)!.filter((v) => v === 'https://fonts.example.com'), name).toHaveLength(1);
    }
    expect(d.get('connect-src')).not.toContain("'none'");
    for (const name of ['default-src', 'frame-src', 'worker-src', 'form-action', 'base-uri']) expect(d.get(name), name).toEqual(["'none'"]);
    expect(d.get('sandbox')).toEqual(['allow-scripts']);
  });

  it('drops anything that is not a plain host name, so no grant can add a directive or a wildcard', () => {
    for (const bad of ['*', '*.example.com', 'a.com; script-src *', 'a.com https:', 'https://a.com', 'a.com:8443', 'A.COM', '', 'a..com', '-a.com']) {
      expect(artifactCsp([bad]), bad).toBe(ARTIFACT_CSP);
    }
  });
});

describe('ArtifactNetwork', () => {
  it('keeps "once" grants per artifact and "always" grants in settings for every artifact', () => {
    const settings = fakeSettings(['fonts.example.com']);
    const net = new ArtifactNetwork(settings);
    expect(net.hostsFor('a1')).toEqual(['fonts.example.com']);

    net.allow('a1', 'images.example.com', 'once');
    expect(net.hostsFor('a1')).toEqual(['fonts.example.com', 'images.example.com']);
    expect(net.hostsFor('a2')).toEqual(['fonts.example.com']);
    expect(net.cspFor('a1')).toContain('https://images.example.com');
    expect(net.cspFor('a2')).not.toContain('https://images.example.com');

    net.allow('a2', 'cdn.example.org', 'always');
    expect(settings.get().artifacts.allowedHosts).toEqual(['cdn.example.org', 'fonts.example.com']);
    expect(net.hostsFor('a1')).toContain('cdn.example.org');

    net.forgetOnce('a1');
    expect(net.hostsFor('a1')).toEqual(['cdn.example.org', 'fonts.example.com']);
  });

  it('refuses a malformed host', () => {
    const net = new ArtifactNetwork(fakeSettings());
    expect(() => net.allow('a1', 'evil.com; script-src *', 'once')).toThrow();
    expect(() => net.allow('a1', '*.example.com', 'always')).toThrow();
    expect(net.allHosts()).toEqual([]);
  });

  it('tells listeners the union of hosts when it changes, including a removal in Settings', () => {
    const settings = fakeSettings();
    const net = new ArtifactNetwork(settings);
    const seen = vi.fn();
    net.onChange(seen);
    net.allow('a1', 'a.example.com', 'once');
    net.allow('a2', 'a.example.com', 'once'); // same union: no call
    net.allow('a2', 'b.example.com', 'always');
    settings.set([]); // removed in Settings › Privacy
    net.forgetOnce('a1');
    net.forgetOnce('a2');
    expect(seen.mock.calls.map((c) => c[0])).toEqual([['a.example.com'], ['a.example.com', 'b.example.com'], ['a.example.com'], []]);
    net.dispose();
    expect(settings.listeners.size).toBe(0);
  });
});

describe('previewProxy', () => {
  it('keeps the dead proxy and lets only the allowed host names past it', () => {
    expect(previewProxy([])).toEqual(NO_NETWORK_PROXY);
    expect(previewProxy(['b.example.com', 'a.example.com', 'a.example.com', '*', 'x.com,*'])).toEqual({ ...NO_NETWORK_PROXY, proxyBypassRules: 'a.example.com,b.example.com' });
  });
});
