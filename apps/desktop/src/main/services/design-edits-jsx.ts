import { classesOf, designInsertKind, DESIGN_INSERT_JSX, editClassList, tailwindFor, tailwindGroupOf, toggleClass, type DesignEdit, type DesignEditRefusal, type DesignSourceInfo } from '@oide/protocol';
import { readJsx, type JsxElementInfo, type JsxObject } from '../../artifact-runtime/jsx-source.js';

/**
 * Direct edits of a React design (`.jsx` / `.tsx`; screen-artifacts.md › Design panel), in the
 * design's own language. Each edit names its element by the preview's `<file>:<line>:<column>`
 * (ADR 0046), the `<` of its JSX start tag, read with Sucrase's tokenizer (jsx-source.ts `readJsx`):
 *
 * - `style`: when the element's `className` is a string (or it has none in a design that writes
 *   Tailwind classes) and the declaration has a utility (tailwind.ts `tailwindFor`), its class:
 *   the unprefixed class of that group is replaced (`text-xl` → `text-3xl`, `md:text-xl` stays) or
 *   one is added, off-scale values as arbitrary ones (`text-[33px]`); an inline declaration of the
 *   same property goes, so the class shows. Otherwise (`className={cx(…)}`, `font-family`, …) it is
 *   merged into the `style={{ … }}` object literal (or `style={{ ...expr, … }}`), or one is added.
 * - `class`: adds or removes one class of a `className` string (the class chips); refused as
 *   `expression` when the `className` is code.
 * - `text`: replaces the element's text when it is plain JSX text (or string literals); an
 *   expression child (`{title}`) is refused as `expression` (Ask the agent), elements as `has_children`.
 * - `attr`: sets `alt`, `title`, `aria-label` or `placeholder` when it is a string or absent.
 * - `insert` (the Insert tools): a fixed template's JSX form, as the last child of an element whose
 *   children are static (text and elements, no `{expression}`: a list made in code would not keep it);
 *   else `expression` (Ask the agent). Images and blocks are not inserted into JSX (`unsupported`).
 * Every offset is one of the file as it was read; the cuts are applied from the end.
 */

/** One edit of a React file at the offset of its element's `<`. */
export interface JsxEdit {
  index: number;
  offset: number;
  edit: Extract<DesignEdit, { kind: 'style' | 'text' | 'attr' | 'class' | 'insert' }>;
}

export interface JsxEditsResult {
  /** The new text (the same text when nothing was applied). */
  text: string;
  applied: number[];
  refused: Array<{ index: number; reason: DesignEditRefusal }>;
}

const camel = (prop: string) => prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
/** A JS string literal for a CSS value (values never hold `\`: the IPC schema refuses it). */
const jsString = (v: string) => (v.includes("'") ? `"${v.replace(/"/g, "'")}"` : `'${v}'`);
/** A JSX attribute value: a plain string when JSX reads it back the same, else `{"…"}`. */
const jsxAttrValue = (v: string) => (/["&{}<>\n\\]/.test(v) ? `{${JSON.stringify(v)}}` : `"${v}"`);

/** Text as JSX reads it back the same: plain when it can be, else a string expression. */
function jsxText(v: string): string {
  if (v === '' || (!/[{}<>&\n]/.test(v) && v === v.trim())) return v;
  return `{${JSON.stringify(v)}}`;
}

/** Whether a design writes Tailwind classes: one of its `className` strings holds a known utility. */
function writesTailwind(classNames: readonly string[]): boolean {
  return classNames.some((s) => classesOf(s).some((c) => tailwindGroupOf(c) !== undefined));
}

/** The element's `className`: a string (its text range), absent, or code. */
function classNameOf(el: JsxElementInfo): { kind: 'string'; start: number; end: number } | { kind: 'none' } | { kind: 'code' } {
  const a = el.attrs.find((x) => x.name === 'className');
  if (!a) return { kind: 'none' };
  return a.value.kind === 'string' ? { kind: 'string', start: a.value.start, end: a.value.end } : { kind: 'code' };
}

/** What a text edit may replace: the range from the first to the last written text, or why not. */
function textRange(text: string, el: JsxElementInfo): { start: number; end: number; expr: boolean } | DesignEditRefusal {
  if (!el.content) return 'unsupported';
  const kids = el.children.filter((c) => !(c.kind === 'text' && c.blank) && !(c.kind === 'expr' && c.empty));
  if (kids.some((c) => c.kind === 'element')) return 'has_children';
  if (kids.some((c) => c.kind === 'expr' && !c.string)) return 'expression';
  if (!kids.length) return { start: el.content.start, end: el.content.end, expr: false };
  const first = kids[0]!;
  const last = kids.at(-1)!;
  // Keep the whitespace around a text child (JSX drops it with its line breaks).
  const lead = first.kind === 'text' ? first.start + (/^\s*/.exec(text.slice(first.start, first.end))?.[0].length ?? 0) : first.start;
  const trail = last.kind === 'text' ? last.end - (/\s*$/.exec(text.slice(last.start, last.end))?.[0].length ?? 0) : last.end;
  // A lone string child (`{"Save"}`) keeps its form: only the string's text changes.
  if (kids.length === 1 && first.kind === 'expr' && first.string) return { start: first.start, end: first.end, expr: true };
  return { start: lead, end: trail, expr: false };
}

/** An object literal with entries set (`value`), removed (`null`) or added, its other entries as written. */
function rewriteObject(text: string, obj: JsxObject, changes: ReadonlyMap<string, string | null>): string {
  const inner = text.slice(obj.open + 1, obj.close);
  const multiline = inner.includes('\n');
  const done = new Set<string>();
  const parts: string[] = [];
  for (const e of obj.entries) {
    const key = e.key === null ? null : camel(e.key);
    if (key === null || !changes.has(key)) {
      parts.push(text.slice(e.start, e.end));
      continue;
    }
    done.add(key);
    const v = changes.get(key);
    // The key as written (`color`, `'background-color'`), then the new value.
    if (v !== null && v !== undefined) parts.push(`${/^(?:'[^']*'|"[^"]*"|[\w$]+)/.exec(text.slice(e.start, e.end))?.[0] ?? key}: ${jsString(v)}`);
  }
  for (const [key, v] of changes) if (!done.has(key) && v !== null) parts.push(`${key}: ${jsString(v)}`);
  if (!parts.length) return '{}';
  if (!multiline) return `{ ${parts.join(', ')} }`;
  const indent = /\n([ \t]*)\S/.exec(inner)?.[1] ?? '  ';
  const closing = /\n([ \t]*)$/.exec(inner)?.[1] ?? '';
  return `{\n${parts.map((p) => `${indent}${p},`).join('\n')}\n${closing}}`;
}

/** Per element: what its edits change. */
interface Work {
  el: JsxElementInfo;
  /** The `className` string's new text, when it changes (or one is added). */
  classes?: string;
  /** Style entries by camelCase name: a value, or null to remove. */
  style: Map<string, string | null>;
  attrs: Map<string, string>;
  text?: { start: number; end: number; expr: boolean; value: string };
}

/** Apply edits to one React file's text. Pure. */
export function applyJsxEdits(text: string, edits: readonly JsxEdit[]): JsxEditsResult {
  const applied: number[] = [];
  const refused: JsxEditsResult['refused'] = [];
  const jsx = readJsx(text);
  if (!jsx) return { text, applied, refused: edits.map((e) => ({ index: e.index, reason: 'moved' as const })) };
  let tailwind: boolean | undefined;
  const usesTailwind = () => (tailwind ??= writesTailwind(jsx.classNameStrings()));

  const work = new Map<number, Work>();
  /** New last children, by the offset where they go (the parent's content end). */
  const children = new Map<number, string[]>();
  for (const { index, offset, edit } of edits) {
    const el = jsx.elementAt(offset);
    if (!el) {
      refused.push({ index, reason: 'moved' });
      continue;
    }
    if (edit.kind === 'insert') {
      const kind = edit.html === undefined ? null : designInsertKind(edit.html);
      if (!kind || kind === 'image' || !el.content) {
        refused.push({ index, reason: 'unsupported' });
        continue;
      }
      if (el.children.some((c) => c.kind === 'expr' && !c.empty && !c.string)) {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      const end = el.content.end;
      const lineStart = text.lastIndexOf('\n', end - 1) + 1;
      const own = lineStart > el.content.start && /^[ \t]*$/.test(text.slice(lineStart, end));
      // On a line of its own before the end tag's line (one level in from it) when the end tag has one.
      const at = own ? lineStart : end;
      const ind = text.slice(lineStart, end);
      const list = children.get(at) ?? [];
      list.push(own ? `${ind}${ind.includes('\t') ? '\t' : '  '}${DESIGN_INSERT_JSX[kind]}\n` : DESIGN_INSERT_JSX[kind]);
      children.set(at, list);
      applied.push(index);
      continue;
    }
    const w = work.get(offset) ?? { el, style: new Map<string, string | null>(), attrs: new Map<string, string>() };
    const cn = classNameOf(el);
    const styleAttr = el.attrs.find((a) => a.name === 'style');
    const classText = () => w.classes ?? (cn.kind === 'string' ? text.slice(cn.start, cn.end) : '');
    if (edit.kind === 'class') {
      if (cn.kind === 'code') {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      w.classes = toggleClass(classText(), edit.value, edit.prop === 'add');
    } else if (edit.kind === 'style') {
      if (styleAttr?.value.kind === 'string') {
        refused.push({ index, reason: 'unsupported' });
        continue;
      }
      const change = tailwindFor(edit.prop, edit.value);
      // A class when the element speaks Tailwind and nothing in a `style={expr}` could override it.
      const asClass = change && (cn.kind === 'string' || (cn.kind === 'none' && usesTailwind())) && !(styleAttr?.value.kind === 'expr' && !styleAttr.value.object);
      const key = camel(edit.prop);
      if (asClass) {
        w.classes = editClassList(classText(), change);
        if (styleAttr?.value.kind === 'expr' && styleAttr.value.object?.entries.some((e) => e.key !== null && camel(e.key) === key)) w.style.set(key, null);
        else w.style.delete(key);
      } else {
        w.style.delete(key);
        w.style.set(key, edit.value.trim() === '' ? null : edit.value.trim());
      }
    } else if (edit.kind === 'text') {
      const range = textRange(text, el);
      if (typeof range === 'string') {
        refused.push({ index, reason: range });
        continue;
      }
      w.text = { ...range, value: edit.value };
    } else {
      const a = el.attrs.find((x) => x.name === edit.prop);
      if (a?.value.kind === 'expr') {
        refused.push({ index, reason: 'expression' });
        continue;
      }
      w.attrs.set(edit.prop, edit.value);
    }
    work.set(offset, w);
    applied.push(index);
  }

  const cuts: Array<{ start: number; end: number; text: string }> = [];
  for (const w of work.values()) {
    const inserts: string[] = [];
    const cn = classNameOf(w.el);
    if (w.classes !== undefined) {
      if (cn.kind === 'string') cuts.push({ start: cn.start, end: cn.end, text: w.classes });
      else if (w.classes.trim()) inserts.push(` className="${w.classes.trim()}"`);
    }
    if (w.style.size) {
      const at = w.el.attrs.find((a) => a.name === 'style');
      const v = at?.value;
      if (at && v?.kind === 'expr' && v.object) cuts.push({ start: v.object.open, end: v.object.close + 1, text: rewriteObject(text, v.object, w.style) });
      else if (at && v?.kind === 'expr') {
        const entries = [...w.style].map(([k, val]) => `${k}: ${val === null ? 'undefined' : jsString(val)}`);
        cuts.push({ start: v.start, end: v.end, text: `{{ ...${text.slice(v.start + 1, v.end - 1).trim()}, ${entries.join(', ')} }}` });
      } else if (!at) {
        const entries = [...w.style].filter(([, val]) => val !== null).map(([k, val]) => `${k}: ${jsString(val!)}`);
        if (entries.length) inserts.push(` style={{ ${entries.join(', ')} }}`);
      }
    }
    for (const [name, value] of w.attrs) {
      const a = w.el.attrs.find((x) => x.name === name);
      if (a) cuts.push({ start: a.start, end: a.end, text: `${name}=${jsxAttrValue(value)}` });
      else inserts.push(` ${name}=${jsxAttrValue(value)}`);
    }
    if (inserts.length) cuts.push({ start: w.el.nameEnd, end: w.el.nameEnd, text: inserts.join('') });
    if (w.text) cuts.push({ start: w.text.start, end: w.text.end, text: w.text.expr ? `{${JSON.stringify(w.text.value)}}` : jsxText(w.text.value) });
  }
  for (const [at, list] of children) cuts.push({ start: at, end: at, text: list.join('') });
  cuts.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const c of cuts) out = out.slice(0, c.start) + c.text + out.slice(c.end);
  applied.sort((a, b) => a - b);
  return { text: out, applied, refused };
}

/** What the Design panel can edit of the element at `offset` (`artifacts.designSource`). */
export function jsxSourceInfo(text: string, offset: number): DesignSourceInfo {
  const none: DesignSourceInfo = { found: false, classes: null, classCode: false, text: 'none' };
  const jsx = readJsx(text);
  const el = jsx?.elementAt(offset);
  if (!jsx || !el) return none;
  const cn = classNameOf(el);
  const range = textRange(text, el);
  const hasText = el.children.some((c) => (c.kind === 'text' && !c.blank) || (c.kind === 'expr' && !c.empty));
  return {
    found: true,
    classes: cn.kind === 'string' ? classesOf(text.slice(cn.start, cn.end)) : cn.kind === 'none' && writesTailwind(jsx.classNameStrings()) ? [] : null,
    classCode: cn.kind === 'code',
    text: range === 'expression' ? 'expression' : range === 'has_children' ? 'children' : typeof range === 'object' && hasText ? 'literal' : 'none',
  };
}
