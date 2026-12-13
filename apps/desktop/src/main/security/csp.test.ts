import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp.js';

const directive = (csp: string, name: string) =>
  csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `));

describe('buildCsp', () => {
  it("allows media only from 'self' and oide-video: (saved takes), in production and dev", () => {
    for (const dev of [false, true]) {
      const media = directive(buildCsp({ dev }), 'media-src');
      expect(media).toBe("media-src 'self' oide-video:");
      // Nothing broader: no wildcard, other scheme, blob:, data: or web host.
      expect(media).not.toMatch(/\*|blob:|data:|https?:|oide-artifact:|oide-ext:|filesystem:/);
    }
  });

  it('does not let oide-video: into any other directive', () => {
    const csp = buildCsp();
    for (const d of csp.split(';').map((x) => x.trim())) {
      if (!d.startsWith('media-src ')) expect(d).not.toContain('oide-video:');
    }
    expect(directive(csp, 'default-src')).toBe("default-src 'self'");
  });
});
