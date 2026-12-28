import { describe, expect, it } from 'vitest';
import { edSuffix, ingSuffix, lexiconInflections, numberWords, parseLexicon, speakableText, sSuffix, withoutInternalIds } from './kokoro-text.js';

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

describe('withoutInternalIds', () => {
  const UUID = '45255dff-70ef-474f-a289-24a0266cdf70';
  const AGENT = `agt-${UUID}`;

  it('drops card, column, property, agent and artifact ids, with what only held them', () => {
    for (const [text, spoken] of [
      ['Approved c_mebex13qc1.', 'Approved.'],
      ['Approved "Fix login" (c_mebex13qc1).', 'Approved "Fix login".'],
      ['The card `c_mebex13qc1` is in review.', 'The card is in review.'],
      ['Approved Fix login, c_mebex13qc1 and c_escrdtxzwm.', 'Approved Fix login.'],
      ['Read again: c_mebex13qc1, c_escrdtxzwm.', 'Read again.'],
      ['Moved it to col_abcdefgh12 and set p_abcdefgh12 to o_abcdefgh12.', 'Moved it to and set to.'],
      [`Started ${AGENT} on the login page.`, 'Started on the login page.'],
      ['agt-dd46ee21 is done.', 'is done.'],
      [`The board with id ${UUID} is open.`, 'The board is open.'],
      [`The board (id: ${UUID.toUpperCase()}) is open.`, 'The board is open.'],
      [`Read [the board](${UUID}) first.`, 'Read the board first.'],
      [`Merged ${AGENT}'s branch.`, 'Merged its branch.'],
      ['Done:\n- c_mebex13qc1: Fix login\n- c_escrdtxzwm\n- Fix logout', 'Done:\n- Fix login\n- Fix logout'],
    ] as const)
      expect(withoutInternalIds(text), text).toBe(spoken);
  });

  it('leaves nothing of a text that is only ids', () => {
    expect(withoutInternalIds('c_mebex13qc1')).toBe('');
    expect(withoutInternalIds(`"${UUID}", ${AGENT}.`)).toBe('');
  });

  it('keeps ordinary words, numbers, hyphenated words and layout as they are', () => {
    for (const text of ['Approve "Fix the sign-in" for work', 'A well-known, up-to-date, line-by-line check of 20 cards on 2026-12-28.', 'Call 555-123-4567 about GPT-5 and v1.2.3.', 'Set max_running to 5,  then\n\n- read p_value and c_str', 'The agent identified an idea; its id is hidden.', '12345678 tokens'])
      expect(withoutInternalIds(text)).toBe(text);
  });
});
