// Sucrase's own parser (the one `transform` uses; vite.runtime.config.ts points these at its ESM build).
import { parse } from 'sucrase/dist/parser/index.js';
import { JSXRole } from 'sucrase/dist/parser/tokenizer/index.js';
import { TokenType as tt } from 'sucrase/dist/parser/tokenizer/types.js';

/**
 * Where JSX elements are in a design's source (ADR 0046), read with Sucrase's tokenizer: the runtime
 * uses it to add columns to the source map, main to find the start tag a `data-oide-src` names. Both
 * parse JSX with TypeScript on, as `compileDesign` does.
 */

type Token = ReturnType<typeof parse>['tokens'][number];

/** A tag start that is a closing tag (`</x>`, `</>`). */
const isClosing = (tokens: Token[], i: number) => tokens[i + 1]?.type === tt.slash;

/**
 * Walks every JSX element: `open(i)` at its `<` (token index), `startTagEnd(i, end)` when its start
 * tag ends (`end` just past `>` or `/>`), `close(i)` when the element ends (its closing tag, or the
 * `/>`). Closing tags are skipped whole.
 */
function walk(tokens: Token[], on: { open?(i: number): void; startTagEnd?(i: number, end: number): boolean | void; close?(i: number): void }): void {
  // Open elements: their `<` token index, and whether their start tag is still open.
  const open: Array<{ i: number; inTag: boolean }> = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === tt.jsxTagStart) {
      if (isClosing(tokens, k)) {
        while (k < tokens.length && tokens[k]!.type !== tt.jsxTagEnd) k++;
        const el = open.pop();
        if (el) on.close?.(el.i);
      } else {
        open.push({ i: k, inTag: true });
        on.open?.(k);
      }
    } else if (t.type === tt.jsxTagEnd) {
      const el = open.at(-1);
      if (!el?.inTag) continue;
      el.inTag = false;
      if (on.startTagEnd?.(el.i, t.end) === true) return;
      if (tokens[k - 1]?.type === tt.slash) {
        open.pop();
        on.close?.(el.i);
      }
    }
  }
}

/** 1-based line and column of each offset, lines split at `\n` (as Sucrase counts them). */
function lineColumns(source: string, offsets: number[]): Array<{ line: number; column: number }> {
  const lineStarts = [0];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  return offsets.map((off) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= off) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: off - lineStarts[lo]! + 1 };
  });
}

/**
 * Line and column (1-based) of every JSX element's `<`, in the order Sucrase writes their source
 * objects (`{fileName, lineNumber}`). Through `jsxDEV`, an element's object follows its props and
 * children, so it comes after every element inside it. An element with a `key` after a prop spread
 * goes through `createElement` instead, whose `__source` sits at the end of its props: after the
 * elements in its attributes, before its children.
 */
export function jsxElementPositions(source: string): Array<{ line: number; column: number }> {
  const { tokens } = parse(source, true, true, false);
  const order: number[] = [];
  const early = (i: number) => tokens[i]!.jsxRole === JSXRole.KeyAfterPropSpread;
  walk(tokens, {
    startTagEnd: (i) => {
      if (early(i)) order.push(tokens[i]!.start);
    },
    close: (i) => {
      if (!early(i)) order.push(tokens[i]!.start);
    },
  });
  return lineColumns(source, order);
}

/**
 * The end (just past `>` or `/>`) of the JSX start tag whose `<` is at `offset`, or -1 when no
 * element starts there or the source does not parse. Strings, comments, regular expressions and
 * elements inside its attributes are the tokenizer's business, so their `>`, quotes and braces
 * never end it early.
 */
export function jsxStartTagEnd(source: string, offset: number): number {
  let tokens: Token[];
  try {
    tokens = parse(source, true, true, false).tokens;
  } catch {
    return -1;
  }
  let end = -1;
  walk(tokens, {
    startTagEnd: (i, e) => {
      if (tokens[i]!.start !== offset) return false;
      end = e;
      return true;
    },
  });
  return end;
}

// ------------------------------------------------------------------ one element, for direct edits

/** An attribute's value as written: none (`disabled`), a string, or an expression in braces. */
export type JsxAttrValue =
  | { kind: 'none' }
  /** `"…"`, `'…'`, `{"…"}` or a template without `${}`: `start` / `end` hold the text between the quotes. */
  | { kind: 'string'; start: number; end: number }
  /** `{…}` (`start` at `{`, `end` past `}`); `object` when it holds one object literal (`style={{ … }}`). */
  | { kind: 'expr'; start: number; end: number; object?: JsxObject };

/** An object literal's entries: `key: value`, a shorthand `key`, a spread or anything else, as written. */
export interface JsxObject {
  /** Offsets of its `{` and `}`. */
  open: number;
  close: number;
  /** `key` is the property name (null for a spread or a computed key); `start` / `end` span the entry. */
  entries: Array<{ key: string | null; start: number; end: number }>;
}

export interface JsxAttr {
  name: string;
  /** From the name to the end of the value. */
  start: number;
  end: number;
  value: JsxAttrValue;
}

/** A child as written: text, `{expression}` (`string` when it is one string literal, `empty` for `{}` or a comment) or an element. */
export type JsxChild = { kind: 'text'; start: number; end: number; blank: boolean } | { kind: 'expr'; start: number; end: number; string?: { start: number; end: number }; empty: boolean } | { kind: 'element'; start: number; end: number };

export interface JsxElementInfo {
  /** The tag name as written (`div`, `Card`, `motion.div`); '' for a fragment (`<>`). */
  name: string;
  /** Just past the tag name: where a new attribute goes. */
  nameEnd: number;
  attrs: JsxAttr[];
  /** It has a `{...spread}` attribute. */
  spread: boolean;
  selfClosing: boolean;
  children: JsxChild[];
  /** Between the start and the end tag (null when self-closing). */
  content: { start: number; end: number } | null;
}

/** The index of the `}` closing the `{` (or `${`) at `k`, or -1. */
function matchBrace(tokens: Token[], k: number): number {
  let depth = 0;
  for (let j = k; j < tokens.length; j++) {
    const t = tokens[j]!.type;
    if (t === tt.braceL || t === tt.dollarBraceL) depth++;
    else if (t === tt.braceR && --depth === 0) return j;
  }
  return -1;
}

/** The entries of the object literal whose `{` is token `open` and `}` token `close`. */
function objectOf(source: string, tokens: Token[], open: number, close: number): JsxObject {
  const entries: JsxObject['entries'] = [];
  let depth = 0;
  let from = open + 1;
  const push = (to: number) => {
    if (to <= from) return;
    const first = tokens[from]!;
    const keyed = (first.type === tt.name || first.type === tt.string) && (tokens[from + 1]?.type === tt.colon || to === from + 1);
    const text = source.slice(first.start, first.end);
    entries.push({ key: keyed ? (first.type === tt.string ? text.slice(1, -1) : text) : null, start: first.start, end: tokens[to - 1]!.end });
  };
  for (let j = open + 1; j < close; j++) {
    const t = tokens[j]!.type;
    if (t === tt.braceL || t === tt.dollarBraceL || t === tt.parenL || t === tt.bracketL) depth++;
    else if (t === tt.braceR || t === tt.parenR || t === tt.bracketR) depth--;
    else if (t === tt.comma && depth === 0) {
      push(j);
      from = j + 1;
    }
  }
  push(close);
  return { open: tokens[open]!.start, close: tokens[close]!.start, entries };
}

/**
 * The element whose start tag's `<` is token `i`: its attributes, children and the index of its
 * last token (the closing tag's `>`, or the `>` of `/>`). Null when the tokens do not make one.
 * `parents` gets each element written as a direct child (not inside `{…}`): its `<` → this one's.
 */
function scan(source: string, tokens: Token[], i: number, parents?: Map<number, number | null>): { info: JsxElementInfo; last: number } | null {
  let k = i + 1;
  let nameEnd = tokens[i]!.end;
  while (k < tokens.length && (tokens[k]!.type === tt.jsxName || tokens[k]!.type === tt.dot) && (k === i + 1 || tokens[k - 1]!.type === tt.dot || tokens[k]!.type === tt.dot)) nameEnd = tokens[k++]!.end;
  const name = nameEnd === tokens[i]!.end ? '' : source.slice(tokens[i + 1]!.start, nameEnd);
  const attrs: JsxAttr[] = [];
  let spread = false;
  let selfClosing = false;
  for (; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === tt.jsxTagEnd) break;
    if (t.type === tt.slash) selfClosing = true;
    else if (t.type === tt.braceL) {
      spread = true;
      k = matchBrace(tokens, k);
      if (k === -1) return null;
    } else if (t.type === tt.jsxName) {
      const name = source.slice(t.start, t.end);
      if (tokens[k + 1]?.type !== tt.eq) {
        attrs.push({ name, start: t.start, end: t.end, value: { kind: 'none' } });
        continue;
      }
      const v = tokens[k + 2];
      if (!v) return null;
      if (v.type === tt.string) {
        attrs.push({ name, start: t.start, end: v.end, value: { kind: 'string', start: v.start + 1, end: v.end - 1 } });
        k += 2;
      } else if (v.type === tt.braceL) {
        const close = matchBrace(tokens, k + 2);
        if (close === -1) return null;
        const inner = tokens.slice(k + 3, close);
        let value: JsxAttrValue = { kind: 'expr', start: v.start, end: tokens[close]!.end };
        if (inner.length === 1 && inner[0]!.type === tt.string) value = { kind: 'string', start: inner[0]!.start + 1, end: inner[0]!.end - 1 };
        else if (inner.length === 3 && inner[0]!.type === tt.backQuote && inner[1]!.type === tt.template && inner[2]!.type === tt.backQuote) value = { kind: 'string', start: inner[1]!.start, end: inner[1]!.end };
        else if (inner.length >= 2 && inner[0]!.type === tt.braceL && matchBrace(tokens, k + 3) === close - 1) value = { ...value, object: objectOf(source, tokens, k + 3, close - 1) };
        attrs.push({ name, start: t.start, end: tokens[close]!.end, value });
        k = close;
      } else return null;
    }
  }
  if (k >= tokens.length) return null;
  const tagEnd = k;
  if (selfClosing) return { info: { name, nameEnd, attrs, spread, selfClosing, children: [], content: null }, last: tagEnd };
  const children: JsxChild[] = [];
  for (k = tagEnd + 1; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === tt.jsxText || t.type === tt.jsxEmptyText) children.push({ kind: 'text', start: t.start, end: t.end, blank: !/\S/.test(source.slice(t.start, t.end)) });
    else if (t.type === tt.braceL) {
      const close = matchBrace(tokens, k);
      if (close === -1) return null;
      const inner = tokens.slice(k + 1, close);
      children.push({ kind: 'expr', start: t.start, end: tokens[close]!.end, empty: inner.length === 0, ...(inner.length === 1 && inner[0]!.type === tt.string ? { string: { start: inner[0]!.start + 1, end: inner[0]!.end - 1 } } : {}) });
      k = close;
    } else if (t.type === tt.jsxTagStart && isClosing(tokens, k)) {
      const content = { start: tokens[tagEnd]!.end, end: t.start };
      while (k < tokens.length && tokens[k]!.type !== tt.jsxTagEnd) k++;
      return k < tokens.length ? { info: { name, nameEnd, attrs, spread, selfClosing, children, content }, last: k } : null;
    } else if (t.type === tt.jsxTagStart) {
      parents?.set(t.start, tokens[i]!.start);
      const child = scan(source, tokens, k, parents);
      if (!child) return null;
      children.push({ kind: 'element', start: t.start, end: tokens[child.last]!.end });
      k = child.last;
    }
  }
  return null;
}

/** One JSX element for a structural edit: what `elementAt` gives, its whole range and its parent. */
export interface JsxNode extends JsxElementInfo {
  /** Its `<`. */
  start: number;
  /** Just past its last `>` (the end tag's, or the `/>`'s). */
  end: number;
  /** The `<` of the element it is written in as a direct child (not inside `{…}`), or null (a component's root, an element in `{…}` or an attribute). */
  parent: number | null;
}

export interface JsxSource {
  elementAt(offset: number): JsxElementInfo | null;
  /** The element at `offset` with its range and its parent, or null. */
  nodeAt(offset: number): JsxNode | null;
  /** The `<` of every element, in order. */
  starts(): number[];
  /** Every `className="…"` string in the file (to tell a design that writes Tailwind classes). */
  classNameStrings(): string[];
}

/**
 * A design's JSX elements by the offset of their `<`, read with Sucrase's tokenizer (TypeScript on,
 * as `compileDesign` parses). Null when the source does not parse.
 */
export function readJsx(source: string): JsxSource | null {
  let tokens: Token[];
  try {
    tokens = parse(source, true, true, false).tokens;
  } catch {
    return null;
  }
  const at = new Map<number, number>();
  tokens.forEach((t, i) => {
    if (t.type === tt.jsxTagStart && !isClosing(tokens, i)) at.set(t.start, i);
  });
  let parents: Map<number, number | null> | null = null;
  /** Each element's static parent: one scan from every element no scan reached yet (those in `{…}` start their own). */
  const parentOf = (offset: number): number | null => {
    if (!parents) {
      const map = new Map<number, number | null>();
      for (const [o, i] of at) {
        if (map.has(o)) continue;
        map.set(o, null);
        scan(source, tokens, i, map);
      }
      parents = map;
    }
    return parents.get(offset) ?? null;
  };
  return {
    elementAt: (offset) => {
      const i = at.get(offset);
      return i === undefined ? null : (scan(source, tokens, i)?.info ?? null);
    },
    nodeAt: (offset) => {
      const i = at.get(offset);
      const r = i === undefined ? null : scan(source, tokens, i);
      return r ? { ...r.info, start: offset, end: tokens[r.last]!.end, parent: parentOf(offset) } : null;
    },
    starts: () => [...at.keys()],
    classNameStrings: () =>
      tokens.flatMap((t, i) => {
        const v = tokens[i + 2];
        return t.type === tt.jsxName && source.slice(t.start, t.end) === 'className' && tokens[i + 1]?.type === tt.eq && v?.type === tt.string ? [source.slice(v.start + 1, v.end - 1)] : [];
      }),
  };
}
