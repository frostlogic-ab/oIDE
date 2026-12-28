/**
 * Text for the Kokoro voice (voice out, wiki voice-out.md). sherpa-onnx reads English through Kokoro's own lexicons
 * (misaki's dictionaries, `lexicon-us-en.txt` / `lexicon-gb-en.txt`) and skips every word they lack. Those lists
 * hold base forms but not every inflection ("create" but not "created", "agent" but not "agents"), so:
 *
 * - `lexiconInflections` derives the missing plural, past and -ing forms from their base words with misaki's own
 *   suffix rules, written once next to the model as a further lexicon (`inflectionsFile`);
 * - `speakableText` turns a reply into words the lexicon has: no Markdown, code or links, numbers as words,
 *   acronyms and "oIDE" spelled out.
 *
 * `withoutInternalIds` is for every voice, the cloud one too: oIDE's own ids are never read out.
 */

export type LexiconAccent = 'us' | 'gb';

/** Bump when the rules change: the derived lexicon is written again under its new name. */
export const INFLECTIONS_VERSION = 1;
/** The derived lexicon written next to the model, per accent (`INFLECTIONS_VERSION` in its name). */
export function inflectionsFile(accent: LexiconAccent): string {
  return `oide-inflections-v${INFLECTIONS_VERSION}-${accent}-en.txt`;
}

/** word → phonemes (space-separated tokens), from a lexicon file's text. The first entry of a word wins. */
export function parseLexicon(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const at = line.indexOf(' ');
    if (at <= 0) continue;
    const word = line.slice(0, at);
    if (!out.has(word)) out.set(word, line.slice(at + 1).trim());
  }
  return out;
}

const VOWEL_LETTERS = 'aeiou';
/** misaki's `US_TAUS`: a "t" after these is flapped in American English ("stated" → ɾᵻd). */
const US_TAUS = 'AIOWYiuæɑəɛɪɹʊʌ';
const STRESS = new Set(['ˈ', 'ˌ']);

/** The last sound of a pronunciation (stress marks skipped), and the one before it. */
function lastSounds(tokens: string[]): [string | undefined, string | undefined] {
  const sounds = tokens.filter((t) => !STRESS.has(t));
  return [sounds[sounds.length - 1], sounds[sounds.length - 2]];
}

/** misaki `_s`: plural, third person and possessive. */
export function sSuffix(phonemes: string, accent: LexiconAccent): string {
  const t = phonemes.split(' ');
  const [last] = lastSounds(t);
  if (!last) return phonemes;
  if ('ptkfθ'.includes(last)) return `${phonemes} s`;
  if ('szʃʒʧʤ'.includes(last)) return `${phonemes} ${accent === 'gb' ? 'ɪ' : 'ᵻ'} z`;
  return `${phonemes} z`;
}

/** misaki `_ed`: the past tense. */
export function edSuffix(phonemes: string, accent: LexiconAccent): string {
  const t = phonemes.split(' ');
  const [last, before] = lastSounds(t);
  if (!last) return phonemes;
  const i = accent === 'gb' ? 'ɪ' : 'ᵻ';
  if ('pkfθʃsʧ'.includes(last)) return `${phonemes} t`;
  if (last === 'd') return `${phonemes} ${i} d`;
  if (last !== 't') return `${phonemes} d`;
  if (accent === 'gb' || !before) return `${phonemes} ɪ d`;
  if (US_TAUS.includes(before)) return `${t.slice(0, t.lastIndexOf('t')).join(' ')} ɾ ᵻ d`;
  return `${phonemes} ᵻ d`;
}

/** misaki `_ing`. */
export function ingSuffix(phonemes: string, accent: LexiconAccent): string {
  const t = phonemes.split(' ');
  const [last, before] = lastSounds(t);
  if (accent === 'us' && last === 't' && before && US_TAUS.includes(before)) return `${t.slice(0, t.lastIndexOf('t')).join(' ')} ɾ ɪ ŋ`;
  return `${phonemes} ɪ ŋ`;
}

const isVowel = (c: string | undefined) => !!c && VOWEL_LETTERS.includes(c);

/** "stop" → "stopp…": a short word ending consonant-vowel-consonant doubles its last letter before -ed and -ing. */
function doubles(word: string): boolean {
  const n = word.length;
  if (n < 3 || n > 6) return false;
  const [a, b, c] = [word[n - 3], word[n - 2], word[n - 1]];
  return !isVowel(a) && isVowel(b) && !isVowel(c) && !'wxy'.includes(c!);
}

/** The spellings of a word's plural, past and -ing forms (several where English hesitates: "submited"/"submitted"). */
export function inflectedSpellings(word: string): { s: string[]; ed: string[]; ing: string[] } {
  const last = word[word.length - 1]!;
  const stem = word.slice(0, -1);
  const s = /(?:s|x|z|ch|sh)$/.test(word) ? [`${word}es`] : last === 'y' && !isVowel(word[word.length - 2]) ? [`${stem}ies`] : [`${word}s`];
  const ed = last === 'e' ? [`${word}d`] : last === 'y' && !isVowel(word[word.length - 2]) ? [`${stem}ied`] : [`${word}ed`];
  const ing = /ie$/.test(word) ? [`${word.slice(0, -2)}ying`] : last === 'e' && !/(?:ee|ye|oe)$/.test(word) ? [`${stem}ing`] : [`${word}ing`];
  if (doubles(word)) {
    ed.push(`${word}${last}ed`);
    ing.push(`${word}${last}ing`);
  }
  return { s: [...s, `${word}'s`], ed, ing };
}

/** "waited" (from "wait"), "creating" (from "create"), "stopped" (from "stop"): a past or -ing form of a word the lexicon has. */
function isInflection(word: string, lex: Map<string, string>): boolean {
  const m = /^(.+?)(ed|ing)$/.exec(word);
  if (!m) return false;
  const stem = m[1]!;
  const candidates = [stem, `${stem}e`, stem.endsWith('i') ? `${stem.slice(0, -1)}y` : '', /(.)\1$/.test(stem) ? stem.slice(0, -1) : ''];
  if (m[2] === 'ed' && word.endsWith('ed')) candidates.push(word.slice(0, -1));
  return candidates.some((c) => c.length > 1 && lex.has(c));
}

/**
 * Lexicon lines ("word p h o n e s") for every plural, possessive, past and -ing form of the lexicon's words that it
 * lacks. Only lower-case words of letters are bases; a form the lexicon already has keeps its own entry.
 */
export function lexiconInflections(lex: Map<string, string>, accent: LexiconAccent): string[] {
  const out = new Map<string, string>();
  const add = (w: string, p: string) => {
    if (!lex.has(w) && !out.has(w)) out.set(w, p);
  };
  for (const [word, phonemes] of lex) {
    if (!/^[a-z]{2,}$/.test(word) || !phonemes) continue;
    const forms = inflectedSpellings(word);
    for (const w of forms.s) add(w, sSuffix(phonemes, accent));
    // A word that is itself a past or -ing form of another gets no further -ed or -ing ("waited" → "waiteded"); a base
    // that only ends that way ("need", "bring") does.
    if (isInflection(word, lex)) continue;
    for (const w of forms.ed) add(w, edSuffix(phonemes, accent));
    for (const w of forms.ing) add(w, ingSuffix(phonemes, accent));
  }
  return [...out].map(([w, p]) => `${w} ${p}`);
}

// ------------------------------------------------------------------ internal ids

const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
/**
 * The ids oIDE makes: a UUID, alone or behind a prefix (`agt-`, `sch-`, `plan-`, `perm-`, …), an agent id in any
 * length, a board's ids (`boardId` in the protocol's board.ts: card, column, property, option, comment), a kept tool
 * result (`res_`), a page capture (`ev-`), a line alarm (`line-`) and the CLI's tool call ids.
 */
const INTERNAL_ID = new RegExp(
  `(?<![A-Za-z0-9_])(?:(?:[A-Za-z]{1,12}[-_])?${UUID}|agt-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|(?:c|col|p|o|m)_[a-z0-9]{10}|res_[0-9a-f]{8}-[0-9a-f]{4}|ev-[0-9a-f]{24}|line-(?=[a-z]*[0-9])[0-9a-z]{8}-[0-9a-z]+|toolu_[A-Za-z0-9]+)(?![A-Za-z0-9_])…?`,
  'g',
);
/** Stands where an id was while the words around it are tidied (a private-use character). */
const GONE = '\uE000';
/** What goes with an id: its quotes, brackets or link, its "id:" label, and the other ids of a list. */
const AROUND: ReadonlyArray<[RegExp, string]> = [
  [/\[\uE000\]\([^)\n]*\)/g, GONE],
  [/\[([^\]\n]+)\]\(\uE000\)/g, '$1'],
  [/`\uE000`|"\uE000"|'\uE000'|“\uE000”|‘\uE000’|\([ \t]*\uE000[ \t]*\)|\[\uE000\]|<\uE000>|\*\uE000\*/g, GONE],
  [/(?:\bwith[ \t]+(?:the[ \t]+)?)?\bids?\b[ \t]*[:=]?[ \t]*\uE000/gi, GONE],
  [/\b[A-Za-z]+Ids?\b["']?[ \t]*[:=][ \t]*\uE000/g, GONE],
  [/\uE000(?:(?:[ \t]*[,;&/][ \t]*(?:(?:and|or)[ \t]+)?|[ \t]+(?:(?:and|or)[ \t]+)?)\uE000)+/g, GONE],
];

/**
 * The text without oIDE's internal ids, for the voice (wiki voice-out.md): nobody wants "c underscore m e b" read out.
 * What only held the id goes with it (quotes, brackets, "id:", a comma or "and" left dangling). Text with no id comes
 * back unchanged; text of nothing but ids comes back empty.
 */
export function withoutInternalIds(text: string): string {
  let t = text.replace(INTERNAL_ID, GONE);
  if (t === text) return text;
  for (let before = ''; before !== t; ) {
    before = t;
    for (const [what, by] of AROUND) t = t.replace(what, by);
  }
  t = t
    // A list item that was only an id; one that starts with it ("c_…: Fix login").
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\uE000[ \t]*(?:\n|$)/gm, '')
    .replace(/(^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?|[.!?][ \t]+)\uE000[ \t]*[:–—-][ \t]+/gm, '$1')
    // The end of a list or clause: "Fix login and c_….", "Read again: c_….".
    .replace(/(?:,?[ \t]+(?:and|or)[ \t]+|[ \t]*[,:;][ \t]*|[ \t]+[-–—][ \t]+)\uE000(?=[ \t]*(?:[.,;!?)]|$))/gm, '')
    .replace(/\uE000['’]s\b/g, 'its')
    .replace(/[ \t]*\uE000(?=[.,;:!?)])/g, '')
    .replace(/^([ \t]*)\uE000[ \t]*/gm, '$1')
    .replace(/[ \t]+\uE000(?:[ \t]+|$)/gm, ' ')
    .replace(/\uE000/g, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

// ------------------------------------------------------------------ speakable text

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** 0 to 999 999 999 in words ("one hundred twenty three"); larger numbers digit by digit. */
export function numberWords(n: number): string {
  if (!Number.isInteger(n) || n < 0) return String(n);
  if (n >= 1_000_000_000) return String(n).split('').map((d) => ONES[Number(d)]).join(' ');
  const under1000 = (x: number): string => {
    const parts: string[] = [];
    if (x >= 100) {
      parts.push(`${ONES[Math.floor(x / 100)]} hundred`);
      x %= 100;
    }
    if (x >= 20) {
      parts.push(TENS[Math.floor(x / 10)]! + (x % 10 ? ` ${ONES[x % 10]}` : ''));
    } else if (x > 0 || !parts.length) parts.push(ONES[x]!);
    return parts.join(' ');
  };
  if (n < 1000) return under1000(n);
  const parts: string[] = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  if (millions) parts.push(`${under1000(millions)} million`);
  if (thousands) parts.push(`${under1000(thousands)} thousand`);
  if (rest) parts.push(under1000(rest));
  return parts.join(' ');
}

/** Acronyms read as words, not letters. */
const READ_AS_WORDS: Record<string, string> = { OK: 'okay', NASA: 'nasa', JSON: 'jason' };

/** "PR" → "P R": an all-capitals word of two to five letters is spelled. */
function spell(word: string): string {
  return READ_AS_WORDS[word] ?? word.split('').join(' ');
}

/**
 * A reply as the voice should read it: Markdown marks, code blocks, inline code that is not a plain word, links' URLs
 * and bare URLs and paths removed; "oIDE" and acronyms spelled; numbers, percentages and versions as words; dashes and
 * slashes between words as spaces. Whitespace is collapsed.
 */
export function speakableText(text: string): string {
  let t = text.replace(/\r/g, '');
  t = t.replace(/```[\s\S]*?(?:```|$)/g, ' ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/`([^`]*)`/g, (_m, code: string) => (/^[A-Za-z][A-Za-z ]{0,40}$/.test(code) ? code : ' '));
  t = t.replace(/\bhttps?:\/\/\S+/g, ' a link ');
  t = t.replace(/(?:^|\s)(?:[A-Za-z]:)?(?:[\w.-]*[\\/])+[\w.-]+/g, ' ');
  t = t.replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '');
  t = t.replace(/(\*\*|__|\*|_|~~)(?=\S)([^\n]*?\S)\1/g, '$2');
  t = t.replace(/[*_~#>|]/g, ' ');
  t = t.replace(/\boIDE\b/g, 'o I D E');
  t = t.replace(/\bv(?=\d)/g, 'version ');
  t = t.replace(/\b(\d+(?:\.\d+)+)\b/g, (m) => m.split('.').map((d) => numberWords(Number(d))).join(' point '));
  t = t.replace(/(\d+)%/g, '$1 percent');
  t = t.replace(/\b\d{1,3}(?:,\d{3})+\b|\b\d+\b/g, (m) => numberWords(Number(m.replace(/,/g, ''))));
  // "PRs" is read "P R": the plural of spelled letters is not in the lexicon.
  t = t.replace(/\b([A-Z]{2,5})s?\b/g, (_m, caps: string) => spell(caps));
  t = t.replace(/(?<=\p{L})[-/](?=\p{L})/gu, ' ');
  t = t.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
  t = t.replace(/\s*\n+\s*/g, '. ').replace(/\.(\s*\.)+/g, '.');
  return t.replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim();
}
