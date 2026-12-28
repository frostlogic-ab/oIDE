/**
 * Takes secret values out of text before an agent reads it: as they are, in Base64 (also inside a longer Base64 text and
 * wrapped over lines), URL-encoded, and escaped in JSON or HTML, also twice. Of a value with several lines, each long line
 * goes too.
 *
 * The time it takes grows with the length of the text and no faster: it runs in main, and the text can be 1 MB of anything.
 *
 * It finds accidents. A program that changes the value in another way (reversed, hex, compressed, one letter a line) gets
 * past it (wiki vault.md › Commands with a secret).
 */

export const REMOVED = '[secret removed]';

/** Shorter lines and parts of a value stay: they are braces and common words. The whole value goes at any length. */
const PART = 8;
/** Fewer characters of Base64 than this are found everywhere. */
const BASE64_PART = 6;

/** How often a text is read as escaped again: JSON in JSON in JSON has three. */
const LEVELS = 4;

/** `text` as another way to write it reads, and where each of its characters is in the original. */
interface View {
  text: string;
  start: Uint32Array;
  end: Uint32Array;
}

/** `cut`: the start of the text is missing, so what could be the rest of a value goes from its beginning. */
export function valueRemover(secrets: readonly string[]): (text: string, cut?: boolean) => string {
  const parts = [...new Set(secrets.flatMap(partsOf))];
  const plain = finder(parts);
  const url = finder(parts.flatMap(urlForms));
  const base64 = finder(parts.flatMap(base64Forms));
  // The longest way to write a character is `\u0041`.
  const longest = 6 * Math.max(0, ...parts.map((p) => p.length));

  return (text, cut = false) => {
    const hide: Array<[number, number]> = cut ? [[0, Math.min(longest, text.length)]] : [];
    const through = (v: View, find: Finder, wider = 0) =>
      find(v.text, (from, to) => {
        // The characters at both ends of a piece of Base64 hold some bits of the value too, and `==` can follow.
        for (let i = 0; i < wider && BASE64_CHAR.test(v.text[from - 1] ?? ''); i++) from--;
        for (let i = 0; i < wider && BASE64_CHAR.test(v.text[to] ?? ''); i++) to++;
        hide.push([v.start[from]!, v.end[to - 1]!]);
      });
    const look = (v: View, find: Finder) => {
      through(v, find);
      // A line break in Base64 can be escaped too, so each reading is looked at again without them.
      through(view(v, /[\r\n][ \t]*|[_-]/g, readBase64), base64, 3);
    };
    /** Reads it again and again, while there is something to read. */
    const levels = (codes: RegExp, read: (code: string) => string, find: Finder) => {
      let v = whole;
      for (let i = 0; i < LEVELS; i++) {
        const next = view(v, codes, read);
        if (next === v) return;
        look((v = next), find);
      }
    };
    const whole = asItIs(text);
    look(whole, plain);
    if (text.includes('+')) through(whole, url);
    if (text.includes('%')) levels(/%[0-9a-f]{2}/gi, readPercent, url);
    if (text.includes('\\')) levels(/\\(?:u[0-9a-f]{4}|["\\/bfnrt])/gi, readEscape, plain);
    if (text.includes('&')) levels(/&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi, readHtml, plain);
    return without(text, hide);
  };
}

/** The value, and the pieces of it a program could print alone. */
function partsOf(secret: string): string[] {
  const parts = [secret, secret.trim()];
  const long = (s: string) => {
    const t = s.trim();
    if (t.length >= PART) parts.push(t);
  };
  const lines = (text: string) => {
    for (const line of text.split(/[\r\n]+/)) {
      long(line);
      // `NAME=value`, `name = value` and `- name: value`: the value alone.
      const [, value] = /^.*?(?:=|:\s)\s*(.+)$/.exec(line.trim()) ?? [];
      if (value) long(value.replace(/^(["'])(.*)\1[,;]?$/, '$2'));
    }
  };
  // Also of one line: the usual .npmrc is no longer.
  lines(secret);
  for (const text of jsonTexts(secret)) {
    long(text);
    lines(text);
  }
  return parts.filter(Boolean);
}

/** The texts in a JSON file, such as the private key of a service account. */
function jsonTexts(secret: string): string[] {
  if (!/^\s*[[{]/.test(secret)) return [];
  const found: string[] = [];
  try {
    JSON.parse(secret, (_key, value: unknown) => {
      if (typeof value === 'string') found.push(value);
      return value;
    });
  } catch {
    /* not JSON */
  }
  return found;
}

/** As `readPercent` leaves them: only what is not ASCII is still encoded. A form writes a space as `+`. */
function urlForms(part: string): string[] {
  const form = Buffer.from(part, 'utf8').toString('utf8').replace(/[^\0-\x7f]+/g, encodeURIComponent);
  return form.includes(' ') ? [form, form.replaceAll(' ', '+')] : [form];
}

/** The characters that depend on nothing but the value, for each of the three places it can start at in a longer text. */
function base64Forms(part: string): string[] {
  const bytes = Buffer.from(part, 'utf8');
  return [0, 1, 2].flatMap((before) => {
    const all = Buffer.concat([Buffer.alloc(before), bytes]).toString('base64');
    const sure = all.slice(Math.ceil((before * 4) / 3), Math.floor(((before + bytes.length) * 4) / 3));
    return sure.length >= BASE64_PART ? [sure] : [];
  });
}

const BASE64_CHAR = /^[A-Za-z0-9+/=]$/;

const readPercent = (code: string): string => {
  const byte = parseInt(code.slice(1), 16);
  return byte < 0x80 ? String.fromCharCode(byte) : code.toUpperCase();
};
const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const readEscape = (code: string): string => (code.length > 2 ? String.fromCharCode(parseInt(code.slice(2), 16)) : (ESCAPES[code[1]!] ?? code[1]!));
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function readHtml(code: string): string {
  const name = code.slice(1, -1).toLowerCase();
  if (!name.startsWith('#')) return NAMED[name]!;
  const point = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return point <= 0x10ffff ? String.fromCodePoint(point) : code;
}
/** Without line breaks and what indents the next line, and the URL-safe letters as the usual ones. */
const readBase64 = (c: string): string => (c === '-' ? '+' : c === '_' ? '/' : '');

function asItIs(text: string): View {
  const start = new Uint32Array(text.length);
  const end = new Uint32Array(text.length);
  for (let i = 0; i < text.length; i++) {
    start[i] = i;
    end[i] = i + 1;
  }
  return { text, start, end };
}

/** `of` read once more, or `of` itself when there is nothing to read. The places are still those in the original text. */
function view(of: View, codes: RegExp, read: (code: string) => string): View {
  const { text } = of;
  codes.lastIndex = 0;
  let m = codes.exec(text);
  if (!m) return of;
  const start = new Uint32Array(text.length);
  const end = new Uint32Array(text.length);
  let out = '';
  let length = 0;
  let at = 0;
  const same = (to: number) => {
    if (to > at) out += text.slice(at, to);
    for (; at < to; at++, length++) {
      start[length] = of.start[at]!;
      end[length] = of.end[at]!;
    }
  };
  for (; m; m = codes.exec(text)) {
    same(m.index);
    const code = m[0];
    const piece = read(code);
    out += piece;
    for (let i = 0; i < piece.length; i++, length++) {
      start[length] = of.start[at]!;
      end[length] = of.end[at + code.length - 1]!;
    }
    at += code.length;
  }
  same(text.length);
  return { text: out, start, end };
}

type Finder = (text: string, found: (from: number, to: number) => void) => void;

/** Every place of every needle. One pass for all long ones: a file can have thousands of lines. */
function finder(needles: readonly string[]): Finder {
  const short = new Set<string>();
  const long = new Map<string, Set<string>>();
  for (const n of needles) {
    if (n.length < PART) short.add(n);
    else {
      const head = n.slice(0, PART);
      const same = long.get(head);
      if (same) same.add(n);
      else long.set(head, new Set([n]));
    }
  }
  // Which three characters a long one can begin with: most places in a text are passed with one look at this.
  const begins = new Uint8Array(1 << 16);
  const hash = (text: string, i: number) => (text.charCodeAt(i) * 961 + text.charCodeAt(i + 1) * 31 + text.charCodeAt(i + 2)) & 0xffff;
  for (const head of long.keys()) begins[hash(head, 0)] = 1;
  return (text, found) => {
    for (const n of short) for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) found(i, i + n.length);
    if (!long.size) return;
    for (let i = 0; i + PART <= text.length; i++) {
      if (!begins[hash(text, i)]) continue;
      for (const n of long.get(text.slice(i, i + PART)) ?? []) if (text.startsWith(n, i)) found(i, i + n.length);
    }
  };
}

function without(text: string, hide: Array<[number, number]>): string {
  let out = '';
  let at = 0;
  let hidden = -1;
  for (const [from, to] of hide.sort((a, b) => a[0] - b[0])) {
    if (to <= from) continue;
    // One mark for places that touch or overlap.
    if (from > hidden) out += text.slice(at, from) + REMOVED;
    hidden = Math.max(hidden, to);
    at = hidden;
  }
  return out + text.slice(at);
}
