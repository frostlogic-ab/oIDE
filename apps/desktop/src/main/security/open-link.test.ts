import { describe, expect, it, vi } from 'vitest';
import { isOpenableLink, openLink, openLinkPrompt } from './open-link.js';

function deps(answer: boolean) {
  return { confirm: vi.fn(async () => answer), open: vi.fn() };
}

describe('openLink (chat links)', () => {
  it('opens an allow-listed https link at once, without asking', async () => {
    const d = deps(false);
    await expect(openLink('https://github.com/o/r/pull/7', d)).resolves.toEqual({ opened: true, asked: false });
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.open).toHaveBeenCalledWith('https://github.com/o/r/pull/7');
  });

  it('asks before opening any other http(s) link, and opens it on yes', async () => {
    const d = deps(true);
    await expect(openLink('https://example.com/docs?a=1', d)).resolves.toEqual({ opened: true, asked: true });
    expect(d.confirm).toHaveBeenCalledTimes(1);
    expect(d.open).toHaveBeenCalledWith('https://example.com/docs?a=1');
    const d2 = deps(true);
    await expect(openLink('http://localhost:5173/', d2)).resolves.toEqual({ opened: true, asked: true });
    expect(d2.open).toHaveBeenCalledWith('http://localhost:5173/');
  });

  it('does not open when the person declines', async () => {
    const d = deps(false);
    await expect(openLink('https://example.com/', d)).resolves.toEqual({ opened: false, asked: true });
    expect(d.open).not.toHaveBeenCalled();
  });

  it('refuses other schemes and URLs with credentials without asking', async () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/', 'https://user:pw@example.com/', 'not a url']) {
      const d = deps(true);
      await expect(openLink(url, d)).rejects.toThrow(/http and https/);
      expect(d.confirm).not.toHaveBeenCalled();
      expect(d.open).not.toHaveBeenCalled();
      expect(isOpenableLink(url)).toBe(false);
    }
  });

  it('shows the site and the whole URL, with hidden characters escaped', () => {
    const p = openLinkPrompt('https://example.com/a‮b');
    expect(p.confirmLabel).toBe('Open link');
    expect(p.detail).toContain('Site: https://example.com');
    expect(p.detail).toContain('https://example.com/a\\u{202e}b');
    expect(p.detail).not.toContain('‮');
  });
});
