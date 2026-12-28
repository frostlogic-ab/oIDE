import { describe, expect, it } from 'vitest';
import { REMOVED, valueRemover } from './redact.js';

const VALUE = 'p@ss "word"/å+1\\x&y=z';
const remove = valueRemover([VALUE]);
const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('valueRemover', () => {
  it.each<[string, string]>([
    ['as it is', VALUE],
    ['URL-encoded', encodeURIComponent(VALUE)],
    ['URL-encoded in small letters', encodeURIComponent(VALUE).replace(/%../g, (c) => c.toLowerCase())],
    ['as a form writes it', new URLSearchParams({ v: VALUE }).toString().slice(2)],
    ['with every byte URL-encoded', [...Buffer.from(VALUE)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('')],
    ['as JSON', JSON.stringify(VALUE).slice(1, -1)],
    ['as JSON in ASCII only', JSON.stringify(VALUE).slice(1, -1).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)],
    ['as JSON in JSON', JSON.stringify(JSON.stringify(VALUE)).slice(3, -3)],
    ['as JSON in JSON in JSON', JSON.stringify(JSON.stringify(JSON.stringify(VALUE))).slice(7, -7)],
    ['URL-encoded twice', encodeURIComponent(encodeURIComponent(VALUE))],
    ['as HTML', VALUE.replace(/["&]/g, (c) => (c === '&' ? '&amp;' : '&#34;'))],
    ['in Base64', b64(VALUE)],
    ['in URL-safe Base64', Buffer.from(VALUE).toString('base64url')],
    ['in Base64 over several lines', b64(VALUE).replace(/(.{7})/g, '$1\r\n')],
  ])('removes it %s', (_how, form) => {
    expect(remove(`before ${form} after ${form}`)).toBe(`before ${REMOVED} after ${REMOVED}`);
  });

  it.each(['a:', 'ab:', 'abc:'])('removes it inside a longer Base64 text (after %s)', (before) => {
    const all = b64(`${before}${VALUE}:after it`);
    const left = remove(`Basic ${all}`);
    expect(left).toContain(REMOVED);
    // Nothing that is left decodes to four characters of the value.
    for (const piece of left.replace('Basic ', '').split(REMOVED)) {
      for (let i = 0; i < 4; i++) {
        const text = Buffer.from(piece.slice(i), 'base64').toString('latin1');
        for (let j = 0; j + 4 <= VALUE.length; j++) expect(text).not.toContain(VALUE.slice(j, j + 4));
      }
    }
  });

  it('leaves other text alone', () => {
    const text = 'npm notice\n100% done \\o/ a+b_c-d {"a":"\\u0041"}\r\n';
    expect(remove(text)).toBe(text);
    expect(valueRemover([])(text)).toBe(text);
  });

  it('removes each long line of a file, the values of its settings and the texts in its JSON', () => {
    const env = valueRemover(['# keys\nexport API_KEY="abcdef-123456"\nid: 99887766\n}\n']);
    expect(env('export API_KEY="abcdef-123456"')).toBe(REMOVED);
    expect(env('key abcdef-123456, id 99887766 }')).toBe(`key ${REMOVED}, id ${REMOVED} }`);
    const key = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n';
    const json = valueRemover([JSON.stringify({ type: 'x', private_key: key }, null, 2)]);
    expect(json(key)).toBe(`${REMOVED}\n`);
    expect(json('line hkiG9w0BAQEFAASC')).toBe(`line ${REMOVED}`);
  });

  it.each([
    ['.npmrc', '//registry.npmjs.org/:_authToken=npm_abcdef123456\n', 'npm_abcdef123456'],
    ['.env', 'API_KEY=abcdef-123456', 'abcdef-123456'],
    ['.env with export and quotes', 'export API_KEY="abcdef-123456"\n', 'abcdef-123456'],
    ['AWS credentials', 'aws_secret_access_key = wJalrXUt/nFEMI+K7MDENG', 'wJalrXUt/nFEMI+K7MDENG'],
    ['YAML', '- token: abcdef-123456', 'abcdef-123456'],
  ])('removes the value alone of a file with one setting: %s', (_what, content, value) => {
    for (const file of [content, `# a comment\n${content}\n`]) {
      const clean = valueRemover([file]);
      expect(clean(`Authorization: Bearer ${value}`)).toBe(`Authorization: Bearer ${REMOVED}`);
      expect(clean(b64(value))).toBe(REMOVED);
      expect(clean(content.trim())).toBe(REMOVED);
    }
  });

  it('a value whose start was cut off leaves nothing', () => {
    const secret = 'S3CRET-'.repeat(20);
    expect(remove('x'.repeat(10), true)).toBe(REMOVED);
    const left = valueRemover([secret])(`${secret.slice(30)}${'.'.repeat(2000)}end`, true);
    expect(left).not.toContain('S3CRET');
    expect(left).toMatch(/end$/);
  });

  it('a file of 64 KB and an output of 1 MB take little time', () => {
    const file = Array.from({ length: 6000 }, (_, i) => `line-${i}`).join('\n');
    const began = performance.now();
    expect(valueRemover([file])(`${'some other text \\n %20 '.repeat(45_000)}line-5999`)).toContain(REMOVED);
    expect(performance.now() - began).toBeLessThan(5000);
  });

  /** Main stands still while it runs, so the time must not grow with the square of the text. */
  it.each([
    ['backslashes', '\\'],
    ['percent signs, encoded', '%25'],
    ['line breaks', '\n'],
    ['escaped line breaks after a letter of the Base64', 'T\\n'],
    ['open HTML escapes', '&#0'],
    ['escaped ampersands', '&amp;'],
    ['the beginning of the value', VALUE.slice(0, -1)],
  ])('1 MB of %s takes no more than a moment', (_name, unit) => {
    const text = unit.repeat((1024 * 1024) / unit.length);
    const began = performance.now();
    expect(valueRemover([VALUE, `user:${VALUE}`, '\\\\\\\\x9 and more'])(text) === text).toBe(true);
    // Far above what it takes (about a second at most), far below what the square of it would.
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it.each([60, 64, 76])('finds Base64 wrapped after %i characters', (width) => {
    const value = Array.from({ length: 100 }, (_, i) => String.fromCharCode(33 + ((i * 37) % 94))).join('');
    const clean = valueRemover([value]);
    for (const before of ['', 'a', 'ab']) {
      const lines = b64(`${before}${value}`).match(new RegExp(`.{1,${width}}`, 'g'))!;
      for (const wrap of ['\n', '\r\n', '\n    ', '\\n', '\\r\\n', '%0A']) {
        expect(clean(`<${lines.join(wrap)}>`), JSON.stringify([before, wrap])).toBe(`<${REMOVED}>`);
      }
    }
  });

  it('finds a value of 64 KB', () => {
    const long = Array.from({ length: 9000 }, (_, i) => `k%${i}"`).join('').slice(0, 64 * 1024);
    expect(valueRemover([long])(`<${long}> <${b64(long)}> <${encodeURIComponent(long)}>`)).toBe(`<${REMOVED}> <${REMOVED}> <${REMOVED}>`);
  });
});
