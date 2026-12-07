import { parse, type DefaultTreeAdapterMap } from 'parse5';

/**
 * The design preview's source map (ADR 0046). Direct edits in the Design panel must land in the
 * design's own files, so every element in the preview says where it comes from:
 *
 * - HTML: main parses the page it serves with parse5 (source locations on) and gives every element
 *   start tag that is written in the file `data-oide-src="<path>:<startOffset>"`, in the served copy
 *   only. Elements the parser adds on its own (an omitted `<html>`, `<head>`, `<body>`, `<tbody>`)
 *   have no tag in the file and get none. The offset is a UTF-16 index into the file's text as
 *   `readFile(…, 'utf8')` returns it, where the tag's `<` is.
 * - React: the runtime adds `data-oide-src="<file>:<line>:<column>"` (1-based) to host elements
 *   (artifact-runtime/compile.ts, `makeJsxDevRuntime`).
 *
 * `locateSource` turns either form back into the range of the element's start tag in the file.
 */

/** The attribute every mapped element carries in the preview. */
export const SOURCE_ATTR = 'data-oide-src';
/** Pages larger than this (UTF-8 bytes) are served without the map: parsing them would stall main. */
export const SOURCE_MAP_MAX_BYTES = 2 * 1024 * 1024;

/** Whether a served page carries the map, and if not, why (the picker reports it to the panel). */
export type SourceMapState = 'on' | 'off' | 'too-large';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** `&` and `"` escaped for a double-quoted attribute value. */
function attrValue(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/** The index just past a start tag's name (`<div` → after `v`), scanning the raw text. */
function afterTagName(html: string, lt: number): number {
  let i = lt + 1;
  while (i < html.length && !/[\s/>]/.test(html[i]!)) i++;
  return i;
}

/** The start-tag offsets of every element written in the file, in document order (templates included). */
function elementStarts(html: string): number[] {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const out: number[] = [];
  const stack: Node[] = [doc];
  while (stack.length) {
    const n = stack.pop()!;
    const el = n as Partial<Element>;
    const start = el.tagName !== undefined ? el.sourceCodeLocation?.startTag?.startOffset : undefined;
    if (start !== undefined && html[start] === '<') out.push(start);
    const kids: Node[] = [...((n as { childNodes?: Node[] }).childNodes ?? [])];
    const content = (n as { content?: Node }).content; // <template>
    if (content) kids.unshift(content);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
  return out.sort((a, b) => a - b);
}

/**
 * The page with `data-oide-src="<path>:<offset>"` right after each written tag's name (so it wins
 * over a `data-oide-src` the page itself has: the first of two equal attributes counts), or the page
 * untouched with `state: 'too-large'` when it is over SOURCE_MAP_MAX_BYTES.
 */
export function withSourceMap(html: string, path: string): { html: string; state: SourceMapState } {
  if (Buffer.byteLength(html, 'utf8') > SOURCE_MAP_MAX_BYTES) return { html, state: 'too-large' };
  const starts = elementStarts(html);
  const parts: string[] = [];
  let at = 0;
  const file = attrValue(path);
  for (const lt of starts) {
    const cut = afterTagName(html, lt);
    parts.push(html.slice(at, cut), ` ${SOURCE_ATTR}="${file}:${lt}"`);
    at = cut;
  }
  parts.push(html.slice(at));
  return { html: parts.join(''), state: 'on' };
}

/** A parsed `data-oide-src` value: an HTML offset, or a JSX line and column (1-based). */
export type SourceRef = { file: string; offset: number } | { file: string; line: number; column: number };

/** `index.html:120` or `App.jsx:12:5`; anything else is undefined. */
export function parseSourceRef(src: string): SourceRef | undefined {
  const jsx = /^(.+):(\d{1,7}):(\d{1,7})$/.exec(src);
  if (jsx) {
    const line = Number(jsx[2]);
    const column = Number(jsx[3]);
    return line >= 1 && column >= 1 ? { file: jsx[1]!, line, column } : undefined;
  }
  const html = /^(.+):(\d{1,9})$/.exec(src);
  return html ? { file: html[1]!, offset: Number(html[2]) } : undefined;
}

/** The start tag a `data-oide-src` points at: its range in the file's text (`end` exclusive) and name. */
export type SourceLocation = { file: string; start: number; end: number; tag: string };

/** The UTF-16 offset of a 1-based line and column, or -1. Lines end at `\n` (a `\r` before it is part of the line). */
function offsetOf(text: string, line: number, column: number): number {
  let at = 0;
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf('\n', at);
    if (nl === -1) return -1;
    at = nl + 1;
  }
  const lineEnd = text.indexOf('\n', at);
  const off = at + column - 1;
  return off < (lineEnd === -1 ? text.length : lineEnd) ? off : -1;
}

/**
 * The end of a JSX start tag that begins at `lt` (just past its `>`), or -1. Attribute values in
 * braces may hold any expression (`onClick={() => a > b}`), strings may hold `>`: a small scanner
 * that tracks braces and quotes (template literals are skipped whole).
 */
function jsxTagEnd(text: string, lt: number): number {
  let depth = 0;
  for (let i = lt + 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') {
      const close = text.indexOf(c, i + 1);
      if (close === -1) return -1;
      i = close;
    } else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Where a `data-oide-src` value is in the file's text: the range of the element's start tag, for an
 * edit to rewrite. Undefined when the reference does not land on a start tag of this text (the file
 * changed since the preview was served: serve it again and pick again).
 */
export function locateSource(fileText: string, src: string): SourceLocation | undefined {
  const ref = parseSourceRef(src);
  if (!ref) return undefined;
  if ('offset' in ref) {
    if (fileText[ref.offset] !== '<' || Buffer.byteLength(fileText, 'utf8') > SOURCE_MAP_MAX_BYTES) return undefined;
    const doc = parse(fileText, { sourceCodeLocationInfo: true });
    const stack: Node[] = [doc];
    while (stack.length) {
      const n = stack.pop()!;
      const el = n as Partial<Element>;
      const tag = el.sourceCodeLocation?.startTag;
      if (el.tagName !== undefined && tag && tag.startOffset === ref.offset) return { file: ref.file, start: tag.startOffset, end: tag.endOffset, tag: el.tagName };
      stack.push(...((n as { childNodes?: Node[] }).childNodes ?? []));
      const content = (n as { content?: Node }).content;
      if (content) stack.push(content);
    }
    return undefined;
  }
  const start = offsetOf(fileText, ref.line, ref.column);
  if (start === -1 || fileText[start] !== '<') return undefined;
  const name = /^<([A-Za-z][\w.:-]*)/.exec(fileText.slice(start, start + 200));
  if (!name) return undefined;
  const end = jsxTagEnd(fileText, start);
  return end === -1 ? undefined : { file: ref.file, start, end, tag: name[1]! };
}
