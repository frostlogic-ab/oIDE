/** What stands where a value was. */
export const REMOVED = '[removed by oIDE]';

const BASE64 = 'A-Za-z0-9+/_-';
const NAMED: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const JSON_SHORT: Record<string, string> = { '\b': 'b', '\f': 'f', '\n': 'n', '\r': 'r', '\t': 't', '"': '"', '\\': '\\', '/': '/' };

const exact = (text: string) => text.replace(/[^A-Za-z0-9]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** Hex digits in upper or lower case. */
const hex = (n: number, length: number) => n.toString(16).padStart(length, '0').replace(/[a-f]/g, (c) => `[${c}${c.toUpperCase()}]`);

/** The ways one character is written: as it is, URL-encoded (also twice), escaped in JSON (also in JSON inside JSON) or in HTML. */
function formsOf(char: string, base64: boolean): string[] {
  const units = char.split('');
  const forms = [exact(char), [...Buffer.from(char)].map((b) => `%(?:25)*${hex(b, 2)}`).join(''), units.map((u) => `\\\\+u${hex(u.charCodeAt(0), 4)}`).join('')];
  if (JSON_SHORT[char]) forms.push(`\\\\+${exact(JSON_SHORT[char])}`);
  if (NAMED[char]) forms.push(NAMED[char], `&#(?:0*${char.charCodeAt(0)}|[xX]0*${hex(char.charCodeAt(0), 2)});`);
  if (char === ' ') forms.push('\\+');
  if (base64 && char === '+') forms.push('-');
  if (base64 && char === '/') forms.push('_');
  return forms;
}

/** Text to look for. `edges`: Base64 whose first and last character may hold bits of the value and of what is around it. */
interface Pattern {
  chars: string[];
  base64: boolean;
  edges: boolean;
}

/** The Base64 of the value at each of the three places it can have in a longer text, without the characters it shares. */
function base64Of(value: string): Pattern[] {
  const bytes = Buffer.from(value);
  const patterns = [0, 1, 2].map((before): Pattern => {
    const all = Buffer.concat([Buffer.alloc(before), bytes]);
    const own = all.toString('base64').slice(before && before + 1, Math.floor((all.length * 8) / 6));
    return { chars: [...own], base64: true, edges: true };
  });
  // Too short a piece would be found everywhere.
  return [{ chars: [...bytes.toString('base64')], base64: true, edges: false }, ...patterns.filter((p) => p.chars.length >= 4)];
}

/**
 * Removes these values from a text: as they are, in Base64 (also inside something longer, as in a Basic header),
 * URL-encoded and escaped. It finds a value by accident of a program or service, not one that somebody hid on purpose.
 */
export function valueRemover(values: string[]): (text: string) => string {
  const forms = new Map<string, RegExp[]>();
  const patterns = [...new Set(values)]
    .filter((v) => v !== '')
    .sort((a, b) => b.length - a.length)
    .flatMap((v): Pattern[] => [{ chars: [...v], base64: false, edges: false }, ...base64Of(v)]);
  const ways = (char: string, base64: boolean): RegExp[] => {
    const key = `${base64}${char}`;
    const known = forms.get(key) ?? formsOf(char, base64).map((f) => new RegExp(f, 'y'));
    forms.set(key, known);
    return known;
  };

  /** Where the pattern ends when it begins at `start`. Step by step: one regular expression for 64 KB is too large. */
  const endOf = (text: string, start: number, { chars, base64 }: Pattern): number | undefined => {
    let at = new Set([start]);
    for (const c of chars) {
      const next = new Set<number>();
      for (const i of at) {
        for (const way of ways(c, base64)) {
          way.lastIndex = i;
          if (way.test(text)) next.add(way.lastIndex);
        }
      }
      if (!next.size) return undefined;
      at = next;
    }
    return Math.max(...at);
  };

  const removers = patterns.map((p) => {
    const begin = new RegExp(p.chars.slice(0, 16).map((c) => `(?:${formsOf(c, p.base64).join('|')})`).join(''), 'g');
    const after = new RegExp(`[${BASE64}]?(?:=|%3[dD]|\\\\+u003[dD]){0,2}`, 'y');
    const shared = new RegExp(`[${BASE64}]`);
    return (text: string): string => {
      let out = '';
      let done = 0;
      begin.lastIndex = 0;
      for (let m = begin.exec(text); m; m = begin.exec(text)) {
        let start = m.index;
        let end = endOf(text, start, p);
        if (end === undefined) {
          begin.lastIndex = start + 1;
          continue;
        }
        if (p.edges) {
          if (start > done && shared.test(text[start - 1]!)) start--;
          after.lastIndex = end;
          if (after.test(text)) end = after.lastIndex;
        }
        out += text.slice(done, start) + REMOVED;
        done = begin.lastIndex = end;
      }
      return out + text.slice(done);
    };
  });
  return (text) => removers.reduce((t, remove) => remove(t), text);
}
