/**
 * The Design panel's direct edits (screen-artifacts.md › Design panel), as pure helpers:
 * - A change in a field becomes one step of pending edits (`EditStep`), kept per artifact in
 *   draftStore.ts (`design`) with the version it was made on. Undo takes the last step back and Redo
 *   brings it again; the frame is told what to show with `oide-apply-style` (`frameMessages`).
 * - Each edit names its element by the preview's source reference (`src`, ADR 0046). An HTML page's
 *   `<path>:<offset>` and a React design's `App.jsx:12:5` are `writable`: Save sends them to main
 *   (`artifacts.applyDesignEdits`), which merges them into the file (a React element's Tailwind
 *   classes, else its `style` object). Anything else (no `src`: made by a script, a page too large
 *   for the map) is a request: "Ask the agent" words it (`askMessage`), as it does for edits main
 *   refused as code (`expression`: a text or `className` written as JavaScript).
 * - `class` edits add or remove one class of a React element's `className` (the class chips):
 *   `prop` is the class, `value` `add` or `remove`.
 */
import type { DesignEdit, DesignEditRefusal, DesignEditCssProp } from '@oide/protocol';
import { DESIGN_EDIT_CSS_PROPS, isSafeCssEditValue, isTailwindClassToken } from '@oide/protocol';
import type { DesignEditSection } from '../../lib/telemetry';

export type { DesignEditSection };

export interface PendingEdit {
  /** The element's source reference, when the page has one for it. */
  src?: string;
  /** Saved to the file by main (an HTML page's `<path>:<offset>`); else a request for the agent. */
  writable: boolean;
  /** Where the element is, for the frame when there is no `src` and for a request's wording. */
  selector: string;
  page: string;
  kind: 'style' | 'text' | 'class';
  /** A CSS property (kebab-case), `text`, or the class of a `class` edit. */
  prop: string;
  /** The new value ('' removes a declaration); `add` or `remove` for a `class` edit. */
  value: string;
  section: DesignEditSection;
}

export interface EditStep {
  edits: PendingEdit[];
}

export interface DesignEditDraft {
  /** The saved version the edits were made on (their `src` offsets are into its files). */
  baseVersion: number;
  steps: EditStep[];
  /** Undone steps, the last one first to come back. */
  redo: EditStep[];
}

/** A React design's reference (`<file>.jsx:<line>:<column>`). */
const SCRIPT_REF = /^.+\.(?:jsx|tsx):\d{1,7}:\d{1,7}$/i;
/** Whether this is a React design's reference (its Design panel speaks Tailwind and has class chips). */
export function isReactSrc(src: string | undefined): src is string {
  return !!src && SCRIPT_REF.test(src);
}
/** Whether main can write an edit at this reference: an HTML page's `<path>:<offset>`, a React design's `<file>:<line>:<column>`. */
export function isWritableSrc(src: string | undefined): src is string {
  if (!src) return false;
  if (SCRIPT_REF.test(src)) return true;
  return /^.+:\d{1,9}$/.test(src) && !/\.(?:jsx|tsx|js|ts)$/i.test(src.replace(/:\d+$/, ''));
}

const CSS_PROPS = new Set<string>(DESIGN_EDIT_CSS_PROPS);
/** Whether the panel may send this declaration (main's allow-list and value rules). */
export function isAllowedStyle(prop: string, value: string): prop is DesignEditCssProp {
  return CSS_PROPS.has(prop) && isSafeCssEditValue(value);
}

/** The element an edit is about: its source, else its page and selector. */
const targetKey = (e: Pick<PendingEdit, 'src' | 'page' | 'selector'>) => (e.src ? `src:${e.src}` : `sel:${e.page}\0${e.selector}`);
const editKey = (e: PendingEdit) => `${targetKey(e)}\0${e.kind}\0${e.prop}`;

/** The last value of each element and property over the steps, in the order they were first set. */
export function effectiveEdits(steps: readonly EditStep[]): PendingEdit[] {
  const out = new Map<string, PendingEdit>();
  for (const s of steps) for (const e of s.edits) out.set(editKey(e), e);
  return [...out.values()];
}

/** What a property of an element was before `step` (the latest value in `steps`), or null: the page's own. */
export function valueBefore(steps: readonly EditStep[], edit: PendingEdit): string | null {
  const key = editKey(edit);
  for (let i = steps.length - 1; i >= 0; i--) {
    const hit = [...steps[i]!.edits].reverse().find((e) => editKey(e) === key);
    if (hit) return hit.value;
  }
  return null;
}

/** The pending edits Save writes, and the requests that go to the agent instead. */
export function splitEdits(steps: readonly EditStep[]): { save: PendingEdit[]; ask: PendingEdit[] } {
  const all = effectiveEdits(steps);
  return { save: all.filter((e) => e.writable), ask: all.filter((e) => !e.writable) };
}

/** The request `artifacts.applyDesignEdits` takes. */
export function toDesignEdits(edits: readonly PendingEdit[]): DesignEdit[] {
  return edits.flatMap((e): DesignEdit[] => {
    if (!e.src) return [];
    if (e.kind === 'text') return [{ kind: 'text', src: e.src, prop: 'text', value: e.value }];
    if (e.kind === 'class') return isTailwindClassToken(e.prop) ? [{ kind: 'class', src: e.src, prop: e.value === 'remove' ? 'remove' : 'add', value: e.prop }] : [];
    return isAllowedStyle(e.prop, e.value) ? [{ kind: 'style', src: e.src, prop: e.prop, value: e.value }] : [];
  });
}

/**
 * One `oide-apply-style` per element: the styles to set (null: the page's own again), the text, and
 * classes to add (`on: true`), remove (`false`) or put back as the page had them (`null`).
 */
export interface ApplyStyleMessage {
  type: 'oide-apply-style';
  src?: string;
  selector?: string;
  styles: Array<{ prop: string; value: string | null }>;
  text?: string | null;
  classes?: Array<{ name: string; on: boolean | null }>;
}

/**
 * The frame messages that show `values` (edit → its value, or null to put back the page's own) on
 * the page `page`: one per element. An empty value removes the declaration (sent as null).
 */
export function frameMessages(values: ReadonlyArray<{ edit: PendingEdit; value: string | null }>, page?: string): ApplyStyleMessage[] {
  const by = new Map<string, ApplyStyleMessage>();
  for (const { edit, value } of values) {
    if (page !== undefined && edit.page !== page) continue;
    const key = targetKey(edit);
    const m = by.get(key) ?? { type: 'oide-apply-style' as const, ...(edit.src ? { src: edit.src } : { selector: edit.selector }), styles: [] };
    if (edit.kind === 'text') m.text = value;
    else if (edit.kind === 'class') (m.classes ??= []).push({ name: edit.prop, on: value === null ? null : value === 'add' });
    else m.styles.push({ prop: edit.prop, value: value === '' ? null : value });
    by.set(key, m);
  }
  return [...by.values()];
}

/** Undo: what the frame shows once `step` is taken back from `steps` (the steps before it). */
export function undoMessages(stepsBefore: readonly EditStep[], step: EditStep): ApplyStyleMessage[] {
  return frameMessages(step.edits.map((edit) => ({ edit, value: valueBefore(stepsBefore, edit) })));
}

/** How many edits per Design panel section (telemetry, never the values). */
export function sectionCounts(edits: readonly PendingEdit[]): Partial<Record<DesignEditSection, number>> {
  const out: Partial<Record<DesignEditSection, number>> = {};
  for (const e of edits) out[e.section] = (out[e.section] ?? 0) + 1;
  return out;
}

const quote = (s: string, max = 200) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
};

/**
 * Ask the agent: one line per element, e.g. "On index.html › `main > h2`: set font-size 32px, color
 * #1E2430". `entry` names the page when the frame reported none.
 */
export function askMessage(edits: readonly PendingEdit[], entry: string): string {
  const by = new Map<string, { where: string; parts: string[] }>();
  for (const e of edits) {
    const key = `${e.page}\0${e.selector}`;
    const cur = by.get(key) ?? { where: `On ${e.page || entry} › \`${e.selector.replace(/`/g, "'")}\``, parts: [] };
    cur.parts.push(
      e.kind === 'text' ? `set the text to ${quote(e.value)}` : e.kind === 'class' ? `${e.value} the class \`${e.prop}\`` : e.value === '' ? `remove ${e.prop}` : `${e.prop} ${e.value}`,
    );
    by.set(key, cur);
  }
  return [...by.values()]
    .map(({ where, parts }) => {
      // "set" once, before the first property: "set font-size 32px, color #1E2430".
      const words = parts.map((p, i) => (/^(set|remove|add) /.test(p) || i > 0 ? p : `set ${p}`));
      return `${where}: ${words.join(', ')}`;
    })
    .join('\n');
}

const REFUSAL: Record<DesignEditRefusal, string> = {
  moved: 'the page changed there since you selected it',
  unsupported: 'this element cannot be edited here',
  has_children: 'it holds other elements, so its text cannot be replaced',
  missing: 'its file is gone',
  expression: 'it is written as code: ask the agent',
};

/** "font-size on h2 (the page changed there since you selected it)", for the toast after Save. */
export function refusedLabel(edit: PendingEdit, reason: DesignEditRefusal): string {
  const what = edit.kind === 'text' ? 'the text' : edit.kind === 'class' ? `the class ${edit.prop}` : edit.prop;
  const tag = /([a-z][\w-]*)(?:[#.:[][^>]*)?$/i.exec(edit.selector.split('>').at(-1)?.trim() ?? '')?.[1] ?? 'element';
  return `${what} on ${tag} (${REFUSAL[reason]})`;
}
