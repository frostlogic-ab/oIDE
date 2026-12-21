import { describe, expect, it } from 'vitest';
import { publicPageUrl, WEB_CAPTURE_LIMITS } from './evidence.js';

describe('publicPageUrl (web_capture, ADR 0062)', () => {
  it('accepts a public https page by its host name', () => {
    const r = publicPageUrl('https://example.com/pricing?x=1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.url.href).toBe('https://example.com/pricing?x=1');
    expect(publicPageUrl('  https://docs.Example.co.uk/a#b ').ok).toBe(true);
    // The default port written out is still the default port.
    expect(publicPageUrl('https://example.com:443/').ok).toBe(true);
  });

  it.each([
    ['http', 'http://example.com/pricing', /not https/],
    ['a port', 'https://example.com:8443/', /names a port/],
    ['credentials', 'https://user:pw@example.com/', /user name or password/],
    ['a user name only', 'https://user@example.com/', /user name or password/],
    ['an IPv4 literal', 'https://93.184.215.14/', /IP address/],
    ['a short IPv4 form', 'https://127.1/', /IP address/],
    ['a hex IPv4 form', 'https://0x7f000001/', /IP address/],
    ['an IPv6 literal', 'https://[2606:2800:21f:cb07:6820:80da:af6b:8b2c]/', /IP address/],
    ['loopback IPv6', 'https://[::1]/', /IP address/],
    ['localhost', 'https://localhost/', /this computer or the local network/],
    ['a localhost subdomain', 'https://app.localhost/', /this computer or the local network/],
    ['a single-label host', 'https://intranet/', /public host/],
    ['.local', 'https://printer.local/', /this computer or the local network/],
    ['.internal', 'https://metadata.google.internal/', /this computer or the local network/],
    ['.lan', 'https://nas.lan/', /this computer or the local network/],
    ['.home.arpa', 'https://router.home.arpa/', /this computer or the local network/],
    ['a trailing dot', 'https://localhost./', /public host|local network/],
    ['file', 'file:///etc/passwd', /not https/],
    ['data', 'data:text/html,hi', /not https/],
    ['javascript', 'javascript:alert(1)', /not https/],
    ['nonsense', 'not a url', /does not parse/],
    ['empty', '   ', /empty or too long/],
  ])('refuses %s', (_name, raw, why) => {
    const r = publicPageUrl(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toMatch(why);
      expect(r.reason).toContain('web_capture opens only public https pages');
    }
  });

  it(`refuses a URL longer than ${WEB_CAPTURE_LIMITS.url} characters`, () => {
    const base = 'https://example.com/';
    expect(publicPageUrl(base + 'a'.repeat(WEB_CAPTURE_LIMITS.url - base.length)).ok).toBe(true);
    expect(publicPageUrl(base + 'a'.repeat(WEB_CAPTURE_LIMITS.url - base.length + 1)).ok).toBe(false);
  });
});
