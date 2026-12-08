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
