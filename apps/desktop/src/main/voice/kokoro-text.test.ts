import { describe, expect, it } from 'vitest';
import { edSuffix, ingSuffix, lexiconInflections, numberWords, parseLexicon, speakableText, sSuffix } from './kokoro-text.js';

/** Lines in Kokoro's own lexicon notation (misaki), as in `lexicon-us-en.txt`. */
const LEX = parseLexicon(
  [
    'create k ɹ i ˈ A t',
    'agent ˈ A ʤ ᵊ n t',
    'design d ə z ˈ I n',
    'open ˈ O p ᵊ n',
    'stop s t ˈ ɑ p',
    'box b ˈ ɑ k s',
    'try t ɹ ˈ I',
    'need n ˈ i d',
    'bring b ɹ ˈ ɪ ŋ',
    'wait w ˈ A t',
    'waited w ˈ A ɾ ᵻ d',
    'waiting w ˈ A ɾ ɪ ŋ',
    'card k ˈ ɑ ɹ d',
    'cards k ˈ ɑ ɹ d z',
    'Kokoro k ˈ O k ə ɹ O',
  ].join('\n'),
);

describe('lexicon inflections (the forms Kokoro’s lexicon lacks)', () => {
  const derived = new Map(lexiconInflections(LEX, 'us').map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));

  it('adds plurals, possessives, past and -ing forms with misaki’s suffix rules', () => {
    expect(derived.get('created')).toBe('k ɹ i ˈ A ɾ ᵻ d');
    expect(derived.get('creating')).toBe('k ɹ i ˈ A ɾ ɪ ŋ');
    expect(derived.get('agents')).toBe('ˈ A ʤ ᵊ n t s');
    expect(derived.get("agent's")).toBe('ˈ A ʤ ᵊ n t s');
    expect(derived.get('designs')).toBe('d ə z ˈ I n z');
    expect(derived.get('opened')).toBe('ˈ O p ᵊ n d');
    expect(derived.get('stopped')).toBe('s t ˈ ɑ p t');
    expect(derived.get('stopping')).toBe('s t ˈ ɑ p ɪ ŋ');
    expect(derived.get('boxes')).toBe('b ˈ ɑ k s ᵻ z');
    expect(derived.get('tries')).toBe('t ɹ ˈ I z');
    expect(derived.get('tried')).toBe('t ɹ ˈ I d');
    expect(derived.get('needed')).toBe('n ˈ i d ᵻ d');
    // A base that only looks inflected still gets its forms ("need", "bring"); a real inflection does not.
    expect(derived.get('bringing')).toBe('b ɹ ˈ ɪ ŋ ɪ ŋ');
    expect(derived.has('waiteded')).toBe(false);
    expect(derived.has('waitinged')).toBe(false);
  });

  it('keeps the lexicon’s own entries and derives from lower-case words only', () => {
    expect(derived.has('cards')).toBe(false);
    expect([...derived.keys()].some((w) => w.startsWith('Kokoro'))).toBe(false);
  });

  it('uses the British suffixes for the British lexicon', () => {
    expect(sSuffix('b ˈ ɑ k s', 'gb')).toBe('b ˈ ɑ k s ɪ z');
    expect(edSuffix('k ɹ i ˈ A t', 'gb')).toBe('k ɹ i ˈ A t ɪ d');
    expect(ingSuffix('k ɹ i ˈ A t', 'gb')).toBe('k ɹ i ˈ A t ɪ ŋ');
  });
});

describe('speakableText', () => {
  it('drops Markdown, code blocks, URLs and paths, and keeps link text', () => {
    expect(speakableText('## Done\n**Created** the `landing` design. See [the board](https://x.io/b).\n```ts\nconst a = 1;\n```')).toBe('Done. Created the landing design. See the board.');
    expect(speakableText('Edited src/main/index.ts and C:\\repo\\a.ts for you.')).toBe('Edited and for you.');
    expect(speakableText('Read https://example.com/docs first.')).toBe('Read a link first.');
  });

  it('spells oIDE and acronyms, and reads numbers, versions and percentages', () => {
    expect(speakableText('oIDE opened 3 PRs and the CLI is OK.')).toBe('o I D E opened three P R and the C L I is okay.');
    expect(speakableText('v1.2 is 45% done, 1,250 files.')).toBe('version one point two is forty five percent done, one thousand two hundred fifty files.');
  });

  it('says numbers in words', () => {
    expect(numberWords(0)).toBe('zero');
    expect(numberWords(17)).toBe('seventeen');
    expect(numberWords(120)).toBe('one hundred twenty');
    expect(numberWords(2_005_013)).toBe('two million five thousand thirteen');
  });
});
