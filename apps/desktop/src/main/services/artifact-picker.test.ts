import { PreviewPickerMessage } from '@oide/protocol';
// @ts-expect-error jsdom ships no types (Vitest's DOM environment); `Dom` names what this test uses.
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { PICKER_SOURCE } from './artifact-preview.js';

type El = { setAttribute(k: string, v: string): void; dispatchEvent(e: unknown): boolean };
type Dom = {
  window: {
    document: { createElement(tag: string): El; querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> };
    location: unknown;
    CSS: unknown;
    MouseEvent: new (type: string, init: object) => unknown;
    addEventListener(type: string, fn: unknown, capture?: boolean): void;
    getComputedStyle(el: unknown): unknown;
  };
};

/**
 * Runs the picker the way a preview frame does: its own script tag (with `data-oide-map`), a parent
 * that receives what it posts, and the parent's messages (pick mode on).
 */
function startPicker(body: string, map: string, { finger = false, path }: { finger?: boolean; path?: string } = {}) {
  const { window }: Dom = new JSDOM(`<!doctype html><body>${body}</body>`, path ? { url: `http://localhost${path}` } : {});
  const document = window.document;
  const posted: unknown[] = [];
  const host = { postMessage: (m: unknown) => posted.push(m) };
  let onMessage: ((e: { source: unknown; data: unknown }) => void) | undefined;
  const win = {
    parent: host,
    innerWidth: 1280,
    innerHeight: 800,
    CSS: window.CSS,
    ...(finger ? { matchMedia: (q: string) => ({ matches: q.includes('coarse') }) } : {}),
    scrollBy: vi.fn(),
    getComputedStyle: (el: unknown) => window.getComputedStyle(el),
    addEventListener: (type: string, fn: (e: never) => void, capture?: boolean) => {
      if (type === 'message') onMessage = fn as typeof onMessage;
      else window.addEventListener(type, fn, capture);
    },
  };
  const tag = document.createElement('script');
  tag.setAttribute('data-oide-map', map);
  Object.defineProperty(document, 'currentScript', { value: tag, configurable: true });
  new Function('window', 'document', 'location', 'CSS', PICKER_SOURCE)(win, document, window.location, window.CSS);
  onMessage!({ source: host, data: { type: 'oide-pick-mode', on: true } });
  return {
    document,
    posted,
    /** The window the picker sees (its viewport size can be changed). */
    frame: win,
    /** Fire an event on the page's window (resize, load). */
    fire: (type: string) => {
      const w = window as unknown as { Event: new (t: string) => unknown; dispatchEvent(e: unknown): boolean };
      w.dispatchEvent(new w.Event(type));
    },
    send: (data: unknown) => onMessage!({ source: host, data }),
    pick(el: El) {
      el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      return PreviewPickerMessage.parse(posted.at(-1));
    },
  };
}

describe('picker: the picked element’s source (ADR 0046)', () => {
  it('reports src, and instances for elements that share one source (a React loop)', () => {
    const p = startPicker(
      '<main data-oide-src="App.jsx:3:5" class="page"><ul data-oide-src="App.jsx:4:7">' +
      '<li data-oide-src="App.jsx:5:25">a</li><li data-oide-src="App.jsx:5:25">b</li><li data-oide-src="App.jsx:5:25">c</li></ul></main>',
      'on',
    );
    const document = p.document;
    expect(PreviewPickerMessage.parse(p.posted[0])).toMatchObject({ type: 'oide-picker-ready', map: 'on' });
    const li = p.pick(document.querySelectorAll('li')[1]!);
    expect(li).toMatchObject({ type: 'oide-picked', tag: 'li', src: 'App.jsx:5:25', instances: 3 });
    // The selector used for comment pins (and CSS) never names the source attribute.
    expect(li.type === 'oide-picked' && li.selector).toBe('body > main.page > ul > li:nth-of-type(2)');
    expect(p.pick(document.querySelector('ul')!)).toMatchObject({ src: 'App.jsx:4:7', instances: 1 });
    // The Select tool's oide-selected carries them too (the Design panel edits from it).
    p.send({ type: 'oide-select-mode', on: true });
    expect(p.pick(document.querySelectorAll('li')[2]!)).toMatchObject({ type: 'oide-selected', tag: 'li', src: 'App.jsx:5:25', instances: 3 });
  });

  it('reports no src on a page served without the map, and says why', () => {
    const p = startPicker('<p>Hi</p>', 'too-large');
    const document = p.document;
    expect(PreviewPickerMessage.parse(p.posted[0])).toMatchObject({ map: 'too-large' });
    const picked = p.pick(document.querySelector('p')!);
    expect(picked).toMatchObject({ type: 'oide-picked', tag: 'p' });
    expect('src' in picked && picked.src).toBeFalsy();
  });
});

describe('picker: direct edits (Design panel)', () => {
  type Styled = El & { style: { getPropertyValue(p: string): string }; textContent: string | null; focus(): void; getAttribute(k: string): string | null };
  const start = () => {
    const p = startPicker('<main data-oide-src="index.html:6"><h1 data-oide-src="index.html:12" style="color: red">Hi</h1><p>a <b>b</b></p></main>', 'on');
    p.send({ type: 'oide-pick-mode', on: false });
    p.send({ type: 'oide-select-mode', on: true });
    return p;
  };

  it('sets inline styles by src, reports the selection again, and null puts back what the page had', () => {
    const p = start();
    const h1 = p.document.querySelector('h1') as Styled;
    p.pick(h1);
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-selected', textOnly: true, src: 'index.html:12', inline: { width: '' } });
    p.send({ type: 'oide-apply-style', src: 'index.html:12', styles: [{ prop: 'font-size', value: '32px' }, { prop: 'color', value: '#1E2430' }] });
    expect(h1.style.getPropertyValue('font-size')).toBe('32px');
    expect(h1.style.getPropertyValue('color')).toBe('rgb(30, 36, 48)');
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-selected', style: { fontSize: '32px' } });
    p.send({ type: 'oide-apply-style', src: 'index.html:12', styles: [{ prop: 'font-size', value: null }, { prop: 'color', value: null }] });
    expect(h1.style.getPropertyValue('font-size')).toBe('');
    expect(h1.style.getPropertyValue('color')).toBe('red');
    // Refused: not a property name, a value that would add a declaration.
    p.send({ type: 'oide-apply-style', src: 'index.html:12', styles: [{ prop: 'Color', value: 'blue' }, { prop: 'color', value: 'blue; x: y' }] });
    expect(h1.style.getPropertyValue('color')).toBe('red');
  });

  it('replaces and restores the text of a text-only element only', () => {
    const p = start();
    const h1 = p.document.querySelector('h1') as Styled;
    const para = p.document.querySelector('p') as Styled;
    p.send({ type: 'oide-apply-style', src: 'index.html:12', styles: [], text: 'Hello' });
    expect(h1.textContent).toBe('Hello');
    p.send({ type: 'oide-apply-style', src: 'index.html:12', styles: [], text: null });
    expect(h1.textContent).toBe('Hi');
    p.send({ type: 'oide-apply-style', selector: 'main > p', styles: [], text: 'gone' });
    expect(para.textContent).toBe('a b');
  });

  it('edits text in place on double-click: Enter posts oide-text-edited, Esc puts it back', () => {
    const p = start();
    const h1 = p.document.querySelector('h1') as Styled;
    const win = (p.document as unknown as { defaultView: { MouseEvent: new (t: string, i: object) => unknown; KeyboardEvent: new (t: string, i: object) => unknown } }).defaultView;
    h1.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(h1.getAttribute('contenteditable')).not.toBeNull();
    h1.textContent = 'Bonjour';
    h1.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(h1.getAttribute('contenteditable')).toBeNull();
    const edited = p.posted.map((m) => PreviewPickerMessage.safeParse(m)).find((r) => r.success && r.data.type === 'oide-text-edited');
    expect(edited?.success && edited.data).toMatchObject({ type: 'oide-text-edited', src: 'index.html:12', text: 'Bonjour' });

    h1.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    h1.textContent = 'Nope';
    h1.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(h1.textContent).toBe('Bonjour');
  });

  it('oide-edit-text and F2 edit the selection\'s text in place (keyboard), only a text-only one with Select on', () => {
    const p = start();
    const h1 = p.document.querySelector('h1') as Styled;
    const para = p.document.querySelector('p') as Styled;
    const main = p.document.querySelector('main') as Styled;
    const win = (p.document as unknown as { defaultView: { KeyboardEvent: new (t: string, i: object) => unknown } }).defaultView;
    const key = (el: El, k: string) => el.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

    // From the panel (Edit text).
    p.pick(h1);
    p.send({ type: 'oide-edit-text' });
    expect(h1.getAttribute('contenteditable')).not.toBeNull();
    h1.textContent = 'Hello';
    key(h1, 'Enter');
    expect(h1.getAttribute('contenteditable')).toBeNull();
    expect(p.posted.map((m) => PreviewPickerMessage.safeParse(m)).filter((r) => r.success && r.data.type === 'oide-text-edited').map((r) => r.success && r.data)).toEqual([
      expect.objectContaining({ type: 'oide-text-edited', src: 'index.html:12', text: 'Hello' }),
    ]);

    // F2 in the frame; Esc puts the text back.
    key(main, 'F2');
    expect(h1.getAttribute('contenteditable')).not.toBeNull();
    h1.textContent = 'Nope';
    key(h1, 'Escape');
    expect(h1.textContent).toBe('Hello');
    expect(h1.getAttribute('contenteditable')).toBeNull();

    // Not text-only: nothing to edit in place.
    p.pick(para);
    p.send({ type: 'oide-edit-text' });
    key(main, 'F2');
    expect(para.getAttribute('contenteditable')).toBeNull();

    // A Canvas frame inspects only: no in-place text (the Canvas keeps no text edits).
    p.pick(h1);
    p.send({ type: 'oide-canvas-frame', on: true });
    p.send({ type: 'oide-edit-text' });
    key(main, 'F2');
    expect(h1.getAttribute('contenteditable')).toBeNull();
    p.send({ type: 'oide-canvas-frame', on: false });

    // Select off: neither starts editing.
    p.pick(h1);
    p.send({ type: 'oide-select-mode', on: false });
    p.send({ type: 'oide-edit-text' });
    key(main, 'F2');
    expect(h1.getAttribute('contenteditable')).toBeNull();
  });

  it('posts oide-history for Ctrl+Z and Shift+Ctrl+Z', () => {
    const p = start();
    const win = (p.document as unknown as { defaultView: { KeyboardEvent: new (t: string, i: object) => unknown } }).defaultView;
    const body = p.document.querySelector('main')!;
    body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    expect(p.posted.slice(-2)).toEqual([
      { type: 'oide-history', redo: false },
      { type: 'oide-history', redo: true },
    ]);
  });
});

describe('picker: Layers panel', () => {
  type Node = El & { style: { getPropertyValue(p: string): string }; getAttribute(k: string): string | null; parentElement: Node | null; outerHTML: string };
  const start = () => {
    const p = startPicker(
      '<header data-oide-src="index.html:10" class="top"><h1 data-oide-src="index.html:30">Brand</h1></header>' +
        '<section data-oide-src="index.html:60" id="hero" data-name="Hero"><h2 data-oide-src="index.html:90">Hero</h2><img data-oide-src="index.html:110" alt=""><button data-oide-src="index.html:130">Go</button></section>' +
        '<section data-oide-src="index.html:160" id="pricing"><p data-oide-src="index.html:190">From $5</p></section>',
      'on',
    );
    p.send({ type: 'oide-pick-mode', on: false });
    p.send({ type: 'oide-select-mode', on: true });
    return p;
  };
  const last = (posted: unknown[], type: string) => {
    for (let i = posted.length - 1; i >= 0; i--) {
      const r = PreviewPickerMessage.safeParse(posted[i]);
      if (r.success && r.data.type === type) return r.data;
    }
    return undefined;
  };

  it('posts the tree when watched: kinds, names (data-name, id, class, text) and sources', () => {
    const p = start();
    p.send({ type: 'oide-tree-watch', on: true });
    const tree = last(p.posted, 'oide-tree');
    expect(tree?.type === 'oide-tree' && tree.nodes.map((n) => [n.tag, n.kind, n.name, n.depth, n.src])).toEqual([
      ['header', 'frame', 'top', 0, 'index.html:10'],
      ['h1', 'text', 'Brand', 1, 'index.html:30'],
      ['section', 'frame', 'Hero', 0, 'index.html:60'],
      ['h2', 'text', 'Hero', 1, 'index.html:90'],
      ['img', 'image', '', 1, 'index.html:110'],
      ['button', 'button', 'Go', 1, 'index.html:130'],
      ['section', 'frame', 'pricing', 0, 'index.html:160'],
      ['p', 'text', 'From $5', 1, 'index.html:190'],
    ]);
  });

  it('selects a row (oide-select-node) and reports the selection with its row', () => {
    const p = start();
    p.send({ type: 'oide-tree-watch', on: true });
    p.send({ type: 'oide-select-node', index: 3, src: 'index.html:90' });
    expect(last(p.posted, 'oide-selected')).toMatchObject({ tag: 'h2', node: 3, src: 'index.html:90' });
    // A click in the page reports the row too.
    p.pick(p.document.querySelector('p')!);
    expect(last(p.posted, 'oide-selected')).toMatchObject({ tag: 'p', node: 7 });
  });

  it('hides a row in the preview only, and shows it again', () => {
    const p = start();
    p.send({ type: 'oide-tree-watch', on: true });
    const h1 = p.document.querySelector('h1') as Node;
    p.send({ type: 'oide-hide', index: 1, hidden: true });
    expect(h1.style.getPropertyValue('display')).toBe('none');
    expect(h1.getAttribute('style')).toContain('display: none');
    p.send({ type: 'oide-hide', index: 1, hidden: false });
    expect(h1.getAttribute('style') ?? '').not.toContain('display');
  });

  it('shows structural edits live: duplicate (new refs), move, wrap, unwrap, rename, delete', () => {
    const p = start();
    const body = () => (p.document.querySelector('body') as unknown as { innerHTML: string }).innerHTML;
    p.send({ type: 'oide-structure', op: 'duplicate', src: 'index.html:160', newId: 'n1' });
    expect(p.document.querySelector('[data-oide-src="index.html:190+n1"]')).not.toBeNull();
    p.send({ type: 'oide-structure', op: 'move', src: 'index.html:160+n1', beforeSrc: 'index.html:10' });
    expect(body().indexOf('index.html:160+n1')).toBeLessThan(body().indexOf('index.html:10'));
    p.send({ type: 'oide-structure', op: 'wrap', srcs: ['index.html:90'], ref: 'index.html:n2' });
    const wrapper = p.document.querySelector('[data-oide-src="index.html:n2"]') as Node;
    expect(wrapper.getAttribute('style')).toBe('display: flex; flex-direction: column;');
    expect((p.document.querySelector('h2') as Node).parentElement).toBe(wrapper);
    p.send({ type: 'oide-structure', op: 'unwrap', src: 'index.html:n2' });
    expect(p.document.querySelector('[data-oide-src="index.html:n2"]')).toBeNull();
    expect((p.document.querySelector('h2') as Node).parentElement?.getAttribute('id')).toBe('hero');
    p.send({ type: 'oide-structure', op: 'rename', src: 'index.html:160', name: 'Plans' });
    expect((p.document.querySelector('[data-oide-src="index.html:160"]') as Node).getAttribute('data-name')).toBe('Plans');
    p.send({ type: 'oide-structure', op: 'delete', src: 'index.html:10' });
    expect(p.document.querySelector('header')).toBeNull();
    // Never the page's body.
    p.send({ type: 'oide-structure', op: 'delete', src: 'index.html:0' });
    expect(p.document.querySelector('body')).not.toBeNull();
  });

  it('posts oide-layers-key for the Layers shortcuts on a selection, and oide-layers-toggle for Alt+1', () => {
    const p = start();
    const win = (p.document as unknown as { defaultView: { KeyboardEvent: new (t: string, i: object) => unknown } }).defaultView;
    const h2 = p.document.querySelector('h2')!;
    p.pick(h2);
    const key = (init: object) => h2.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    key({ key: 'd', ctrlKey: true });
    key({ key: 'Delete' });
    key({ key: 'g', metaKey: true });
    key({ key: 'G', ctrlKey: true, shiftKey: true });
    key({ key: '[', ctrlKey: true });
    key({ key: ']', ctrlKey: true });
    key({ key: '1', code: 'Digit1', altKey: true });
    expect(p.posted.slice(-7)).toEqual([
      { type: 'oide-layers-key', action: 'duplicate' },
      { type: 'oide-layers-key', action: 'delete' },
      { type: 'oide-layers-key', action: 'group' },
      { type: 'oide-layers-key', action: 'ungroup' },
      { type: 'oide-layers-key', action: 'move_up' },
      { type: 'oide-layers-key', action: 'move_down' },
      { type: 'oide-layers-toggle' },
    ]);
  });
});

describe('picker: Insert tools and Assets', () => {
  type Node = { getAttribute(k: string): string | null; parentElement: Node | null; tagName: string; textContent: string | null; isContentEditable?: boolean };
  const start = () => {
    const p = startPicker(
      '<main data-oide-src="index.html:6"><section data-oide-src="index.html:12" data-oide-block="Card"><h3 data-oide-src="index.html:40">T</h3></section><img data-oide-src="index.html:80" src="a.png" srcset="a2.png 2x" alt="Hero"></main>',
      'on',
    );
    p.send({ type: 'oide-pick-mode', on: false });
    p.send({ type: 'oide-select-mode', on: true });
    return p;
  };

  it('inserts a template last in a container with its new reference, selects it, and starts text editing for Text', () => {
    const p = start();
    p.send({ type: 'oide-structure', op: 'insert', html: '<p>Text</p>', intoSrc: 'index.html:12', ref: 'index.html:n1', edit: true });
    const made = p.document.querySelector('[data-oide-src="index.html:n1"]') as unknown as Node;
    expect(made.tagName).toBe('P');
    expect(made.parentElement?.getAttribute('data-oide-src')).toBe('index.html:12');
    expect(made.getAttribute('contenteditable')).not.toBeNull();
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-selected', src: 'index.html:n1', tag: 'p', container: true });
  });

  it('never inserts a script, and copies a block without its mark or sources', () => {
    const p = start();
    p.send({ type: 'oide-structure', op: 'insert', html: '<script>window.bad = 1</script>', afterSrc: 'index.html:12', ref: 'index.html:n1' });
    expect(p.document.querySelector('[data-oide-src="index.html:n1"]')).toBeNull();
    p.send({ type: 'oide-structure', op: 'insert', cloneSrc: 'index.html:12', afterSrc: 'index.html:80', ref: 'index.html:n2' });
    const copy = p.document.querySelector('[data-oide-src="index.html:n2"]') as unknown as Node;
    expect(copy.getAttribute('data-oide-block')).toBeNull();
    expect(copy.getAttribute('data-name')).toBe('Card');
    expect(p.document.querySelectorAll('[data-oide-src="index.html:40"]').length).toBe(1);
  });

  it('replaces an image live (srcset gone, alt kept), marks blocks, and reports alt and block on selection', () => {
    const p = start();
    const img = p.document.querySelector('img') as unknown as Node & El;
    p.pick(img);
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ alt: 'Hero', container: false });
    p.send({ type: 'oide-structure', op: 'image', src: 'index.html:80', picture: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(img.getAttribute('srcset')).toBeNull();
    expect(img.getAttribute('alt')).toBe('Hero');
    p.send({ type: 'oide-structure', op: 'image', src: 'index.html:80', picture: 'javascript:alert(1)' });
    expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    p.send({ type: 'oide-structure', op: 'block', src: 'index.html:80', name: 'Hero image' });
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ block: 'Hero image' });
  });

  it('a block holding another block is cloned without either mark', () => {
    const p = startPicker('<main data-oide-src="index.html:6"><section data-oide-src="index.html:12" data-oide-block="Hero"><div data-oide-src="index.html:50" data-oide-block="CTA">Go</div></section></main>', 'on');
    p.send({ type: 'oide-structure', op: 'insert', cloneSrc: 'index.html:12', intoSrc: 'index.html:6', ref: 'index.html:n1' });
    expect(p.document.querySelectorAll('[data-oide-block]').length).toBe(2);
    expect(p.document.querySelectorAll('[data-oide-block="CTA"]').length).toBe(1);
  });

  it('posts oide-insert-key for F and T with Select on', () => {
    const p = start();
    const win = (p.document as unknown as { defaultView: { KeyboardEvent: new (t: string, i: object) => unknown } }).defaultView;
    const h3 = p.document.querySelector('h3')!;
    h3.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
    h3.dispatchEvent(new win.KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }));
    expect(p.posted.slice(-2)).toEqual([
      { type: 'oide-insert-key', what: 'frame' },
      { type: 'oide-insert-key', what: 'text' },
    ]);
  });
});

describe('picker: insert where dropped or clicked, hidden rows after a reload', () => {
  type Box = { getAttribute(k: string): string | null; style: { display: string; getPropertyValue(p: string): string }; getBoundingClientRect: () => unknown; dispatchEvent(e: unknown): boolean };
  const start = () => {
    const p = startPicker(
      '<header data-oide-src="index.html:10"><h1 data-oide-src="index.html:30">Brand</h1></header>' +
        '<section data-oide-src="index.html:60" id="hero"><h2 data-oide-src="index.html:90">Hero</h2></section>' +
        '<section data-oide-src="index.html:160" id="pricing"><p data-oide-src="index.html:190">From $5</p></section>',
      'on',
    );
    p.send({ type: 'oide-pick-mode', on: false });
    p.send({ type: 'oide-select-mode', on: true });
    const doc = p.document as unknown as { querySelector(s: string): Box; elementFromPoint?: (x: number, y: number) => unknown; defaultView: { MouseEvent: new (t: string, i: object) => unknown; KeyboardEvent: new (t: string, i: object) => unknown } };
    const box = (sel: string, l: number, t: number, w: number, h: number) => {
      const el = doc.querySelector(sel);
      el.getBoundingClientRect = () => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t });
      return el;
    };
    const h2 = box('h2', 0, 100, 400, 40);
    const pricing = box('#pricing', 0, 200, 400, 100);
    box('#pricing > p', 0, 210, 400, 20);
    let under: unknown = h2;
    doc.elementFromPoint = () => under;
    return { ...p, doc, h2, pricing, point: (el: unknown) => (under = el), line: () => doc.querySelector('[data-oide-place-line]') };
  };
  const places = (posted: unknown[]) => posted.map((m) => PreviewPickerMessage.safeParse(m)).flatMap((r) => (r.success && r.data.type === 'oide-drop-place' ? [r.data] : []));

  it('a drop probe names the place by the element under the point: before or after it, inside a frame from its middle', () => {
    const p = start();
    p.send({ type: 'oide-drop-probe', x: 10, y: 104 });
    expect(places(p.posted).at(-1)).toMatchObject({ zone: 'before', tag: 'h2', label: 'Hero', src: 'index.html:90', final: false });
    expect(p.line().style.display).toBe('block');
    p.send({ type: 'oide-drop-probe', x: 10, y: 136 });
    expect(places(p.posted).at(-1)).toMatchObject({ zone: 'after', src: 'index.html:90' });
    // Resting on the same place posts nothing new.
    const n = places(p.posted).length;
    p.send({ type: 'oide-drop-probe', x: 12, y: 137 });
    expect(places(p.posted)).toHaveLength(n);
    p.point(p.pricing);
    p.send({ type: 'oide-drop-probe', x: 10, y: 250 });
    expect(places(p.posted).at(-1)).toMatchObject({ zone: 'into', tag: 'section', src: 'index.html:160' });
    p.send({ type: 'oide-drop-probe', x: 10, y: 205 });
    expect(places(p.posted).at(-1)).toMatchObject({ zone: 'before', src: 'index.html:160' });
    p.point(p.document.querySelector('body'));
    p.send({ type: 'oide-drop-probe', x: 10, y: 700 });
    expect(places(p.posted).at(-1)).toMatchObject({ zone: 'end', selector: 'body' });
    p.send({ type: 'oide-drop-probe', clear: true });
    expect(p.line().style.display).toBe('none');
  });

  it('placing: a click posts the place (final) instead of selecting, and Esc cancels', () => {
    const p = start();
    p.send({ type: 'oide-place-mode', on: true });
    const before = p.posted.length;
    p.h2.dispatchEvent(new p.doc.defaultView.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 130 }));
    const got = p.posted.slice(before).map((m) => PreviewPickerMessage.parse(m));
    expect(got).toEqual([expect.objectContaining({ type: 'oide-drop-place', zone: 'after', src: 'index.html:90', final: true })]);
    // One click only: the next one selects again.
    p.h2.dispatchEvent(new p.doc.defaultView.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 130 }));
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-selected', tag: 'h2' });
    p.send({ type: 'oide-place-mode', on: true });
    p.h2.dispatchEvent(new p.doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(p.posted.at(-1)).toEqual({ type: 'oide-place-cancel' });
  });

  it('an insert before an element (a drop or a click on its top half) lands right before it, live; never before body', () => {
    const p = start();
    p.send({ type: 'oide-structure', op: 'insert', html: '<p>Text</p>', beforeSrc: 'index.html:90', ref: 'index.html:n1' });
    const made = p.document.querySelector('[data-oide-src="index.html:n1"]') as unknown as { parentElement: Box | null; nextElementSibling: Box | null };
    expect(made.parentElement?.getAttribute('data-oide-src')).toBe('index.html:60');
    expect(made.nextElementSibling?.getAttribute('data-oide-src')).toBe('index.html:90');
    // A block of the page, cloned before another section.
    p.send({ type: 'oide-structure', op: 'insert', cloneSrc: 'index.html:60', beforeSrc: 'index.html:160', ref: 'index.html:n2' });
    const copy = p.document.querySelector('[data-oide-src="index.html:n2"]') as unknown as { nextElementSibling: Box | null };
    expect(copy.nextElementSibling?.getAttribute('id')).toBe('pricing');
    p.document.querySelector('body')!.setAttribute('data-oide-src', 'index.html:5');
    p.send({ type: 'oide-structure', op: 'insert', html: '<p>Text</p>', beforeSrc: 'index.html:5', ref: 'index.html:n3' });
    expect(p.document.querySelector('[data-oide-src="index.html:n3"]')).toBeNull();
  });

  it('a row hidden by its place only is hidden again only while the element there is the same one', () => {
    const p = start();
    const h1 = p.document.querySelector('h1') as unknown as Box;
    // Row 1 is the h1 "Brand": another element there (after a reload that moved things) is left alone.
    p.send({ type: 'oide-hide', index: 1, tag: 'h2', name: 'Hero', hidden: true });
    expect(h1.style.getPropertyValue('display')).toBe('');
    p.send({ type: 'oide-hide', index: 1, tag: 'h1', name: 'Brand', hidden: true });
    expect(h1.style.getPropertyValue('display')).toBe('none');
  });

  it('hides a row by its source on a new page before anything watches the tree (the list sent again after a reload)', () => {
    const p = start();
    const hero = p.document.querySelector('#hero') as unknown as Box;
    p.send({ type: 'oide-hide', index: 2, src: 'index.html:60', hidden: true });
    expect(hero.style.getPropertyValue('display')).toBe('none');
    p.send({ type: 'oide-tree-watch', on: true });
    const tree = PreviewPickerMessage.parse(p.posted.filter((m) => (m as { type?: string }).type === 'oide-tree').at(-1));
    expect(tree.type === 'oide-tree' && tree.nodes[2]).toMatchObject({ src: 'index.html:60', hidden: true });
  });
});

describe('picker: canvas handles, guides, reorder and multiple selection', () => {
  type Box = El & {
    getBoundingClientRect: () => unknown;
    style: { getPropertyValue(p: string): string };
    getAttribute(k: string): string | null;
    closest(s: string): unknown;
    outerHTML: string;
  };
  type Win = { MouseEvent: new (t: string, i: object) => unknown; KeyboardEvent: new (t: string, i: object) => unknown };
  /** jsdom lays nothing out: each element gets the box a browser would give it. */
  const place = (el: El, x: number, y: number, w: number, h: number) => {
    (el as Box).getBoundingClientRect = () => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y });
  };
  const start = (body: string, boxes: Record<string, [number, number, number, number]>) => {
    const p = startPicker(body, 'on');
    p.send({ type: 'oide-pick-mode', on: false });
    p.send({ type: 'oide-select-mode', on: true });
    for (const [sel, b] of Object.entries(boxes)) place(p.document.querySelector(sel)!, ...b);
    const win = (p.document as unknown as { defaultView: Win }).defaultView;
    const q = (s: string) => p.document.querySelector(s) as Box;
    const mouse = (el: El, type: string, x: number, y: number, init: object = {}) =>
      el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'mouseup' ? 0 : 1, ...init }));
    /** Press on `el` at (x, y), move by (dx, dy) in two steps, and let go. */
    const drag = (el: El, x: number, y: number, dx: number, dy: number, init: object = {}, beforeUp?: () => void) => {
      mouse(el, 'mousedown', x, y, init);
      mouse(el, 'mousemove', x + dx / 2, y + dy / 2, init);
      mouse(el, 'mousemove', x + dx, y + dy, init);
      beforeUp?.();
      mouse(el, 'mouseup', x + dx, y + dy, init);
    };
    const edits = () => p.posted.map((m) => PreviewPickerMessage.safeParse(m)).flatMap((r) => (r.success && (r.data.type === 'oide-canvas-edit' || r.data.type === 'oide-canvas-reorder') ? [r.data] : []));
    return { ...p, win, q, mouse, drag, edits };
  };
  const CARD = '<main data-oide-src="index.html:6"><div data-oide-src="index.html:30" class="card" style="padding: 16px">Card</div></main>';
  const CARD_BOXES: Record<string, [number, number, number, number]> = { main: [0, 0, 1000, 800], '.card': [100, 100, 200, 120] };

  it('dragging a corner handle by 40px posts a width edit of +40 (Shift keeps the ratio), shown live', () => {
    const p = start(CARD.replace('padding: 16px', 'box-sizing: border-box'), CARD_BOXES);
    const card = p.q('.card');
    p.pick(card);
    const se = p.q('[data-oide-handle="se"]');
    expect(se).not.toBeNull();
    expect(p.document.querySelectorAll('[data-oide-handle]').length).toBeGreaterThanOrEqual(8);
    p.drag(se, 300, 220, 40, 0);
    expect(p.edits().at(-1)).toEqual({ type: 'oide-canvas-edit', action: 'resize', selector: 'body > main > div.card', page: 'blank', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }] });
    expect(card.style.getPropertyValue('width')).toBe('240px');
    // The click that ends the drag selects nothing else.
    const before = p.posted.length;
    p.mouse(se, 'click', 340, 220);
    expect(p.posted.length).toBe(before);

    p.drag(p.q('[data-oide-handle="se"]'), 300, 220, 40, 0, { shiftKey: true });
    expect(p.edits().at(-1)).toMatchObject({ action: 'resize', styles: [{ prop: 'width', value: '240px' }, { prop: 'height', value: '144px' }] });
  });

  it('a padding drag posts that side (Alt: every side), and shows the padding in pink while dragging', () => {
    const p = start(CARD, CARD_BOXES);
    p.pick(p.q('.card'));
    const left = p.q('[data-oide-handle="pad-left"]');
    p.drag(left, 126, 160, 8, 0, {}, () => expect(p.document.querySelectorAll('[data-oide-picker]').length).toBeGreaterThan(12));
    expect(p.edits().at(-1)).toMatchObject({ type: 'oide-canvas-edit', action: 'padding', src: 'index.html:30', styles: [{ prop: 'padding-left', value: '24px' }] });
    expect(p.q('.card').style.getPropertyValue('padding-left')).toBe('24px');
    p.drag(p.q('[data-oide-handle="pad-top"]'), 200, 126, 0, -6, { altKey: true });
    expect(p.edits().at(-1)).toMatchObject({ action: 'padding', styles: [{ prop: 'padding', value: '10px' }] });
  });

  it('a reorder drag in a flex row shows a ghost and an insertion line, and posts a move before the right sibling', () => {
    const p = start(
      '<div data-oide-src="index.html:10" class="row" style="display: flex"><button data-oide-src="index.html:40" class="a">A</button><button data-oide-src="index.html:80" class="b">B</button><button data-oide-src="index.html:120" class="c">C</button></div>',
      { '.row': [0, 0, 600, 50], '.a': [0, 0, 100, 50], '.b': [100, 0, 100, 50], '.c': [200, 0, 100, 50] },
    );
    const a = p.q('.a');
    p.pick(a);
    // Past B's centre and before C's: between them.
    p.drag(a, 50, 25, 180, 0, {}, () => {
      expect(p.q('[data-oide-ghost]')).not.toBeNull();
      expect(p.q('[data-oide-drop-line]').style.getPropertyValue('left')).toBe('198px');
    });
    expect(p.edits().at(-1)).toMatchObject({ type: 'oide-canvas-reorder', src: 'index.html:40', beforeSrc: 'index.html:120', before: { tag: 'button', label: 'c' } });
    expect(p.edits().at(-1)).not.toHaveProperty('intoSrc');
    // Past the last one: into the row, last.
    p.drag(a, 50, 25, 400, 0);
    expect(p.edits().at(-1)).toMatchObject({ type: 'oide-canvas-reorder', src: 'index.html:40', intoSrc: 'index.html:10', before: null });
    // Dropped where it is: nothing.
    const n = p.edits().length;
    p.drag(a, 50, 25, 20, 0);
    expect(p.edits()).toHaveLength(n);
  });

  it('snapping: a positioned element dragged within 4px of a sibling edge snaps to it (and draws the guide), 6px away it does not', () => {
    const body =
      '<section data-oide-src="index.html:5" style="position: relative"><div data-oide-src="index.html:20" class="sib">S</div><div data-oide-src="index.html:50" class="abs" style="position: absolute; left: 10px; top: 200px">A</div></section>';
    const boxes: Record<string, [number, number, number, number]> = { section: [0, 0, 800, 600], '.sib': [300, 50, 100, 100], '.abs': [10, 200, 80, 40] };
    let p = start(body, boxes);
    p.pick(p.q('.abs'));
    // Its left edge lands at 297: 3px from the sibling's left edge (300).
    p.drag(p.q('.abs'), 50, 220, 287, 0, {}, () => expect(p.q('[data-oide-guide="x"]').style.getPropertyValue('left')).toBe('300px'));
    expect(p.edits().at(-1)).toMatchObject({ type: 'oide-canvas-edit', action: 'move', src: 'index.html:50', styles: [{ prop: 'left', value: '300px' }] });
    expect(p.edits().at(-1)).toHaveProperty('styles', [{ prop: 'left', value: '300px' }]);
    expect(p.q('[data-oide-guide]')).toBeNull();

    p = start(body, boxes);
    p.pick(p.q('.abs'));
    p.drag(p.q('.abs'), 50, 220, 284, 0);
    expect(p.edits().at(-1)).toMatchObject({ action: 'move', styles: [{ prop: 'left', value: '294px' }] });
  });

  it('a gap handle between the children of a flex row posts the gap', () => {
    const p = start(
      '<div data-oide-src="index.html:10" class="row" style="display: flex; gap: 8px"><p data-oide-src="index.html:40" class="a">A</p><p data-oide-src="index.html:80" class="b">B</p></div>',
      { '.row': [0, 0, 600, 50], '.a': [0, 0, 100, 50], '.b': [108, 0, 100, 50] },
    );
    p.pick(p.q('.row'));
    const gap = p.q('[data-oide-handle="gap-0"]');
    expect(gap.style.getPropertyValue('left')).toBe('100px');
    p.drag(gap, 104, 25, 16, 0);
    expect(p.edits().at(-1)).toMatchObject({ type: 'oide-canvas-edit', action: 'gap', src: 'index.html:10', styles: [{ prop: 'gap', value: '24px' }] });
  });

  it('arrow keys nudge: margin in the flow (Shift: 10px), left / top when positioned', () => {
    const p = start(CARD + '<b class="abs" data-oide-src="index.html:90" style="position: absolute; left: 4px; top: 4px">x</b>', { ...CARD_BOXES, '.abs': [4, 4, 10, 10] });
    const key = (init: object) => p.q('.card').dispatchEvent(new p.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    p.pick(p.q('.card'));
    key({ key: 'ArrowRight', shiftKey: true });
    expect(p.edits().at(-1)).toMatchObject({ action: 'nudge', styles: [{ prop: 'margin-left', value: '10px' }] });
    key({ key: 'ArrowUp' });
    expect(p.edits().at(-1)).toMatchObject({ action: 'nudge', styles: [{ prop: 'margin-top', value: '-1px' }] });
    p.pick(p.q('.abs'));
    key({ key: 'ArrowDown' });
    expect(p.edits().at(-1)).toMatchObject({ action: 'nudge', src: 'index.html:90', styles: [{ prop: 'top', value: '5px' }] });
  });

  it('a press on the selection keeps its pointerdown uncancelled (Chromium would drop the mouse events of the drag), others stay swallowed', () => {
    const p = start(CARD + '<p class="other">x</p>', { ...CARD_BOXES, '.other': [0, 400, 100, 20] });
    p.pick(p.q('.card'));
    const win = p.document as unknown as { defaultView: { Event: new (t: string, i: object) => { defaultPrevented: boolean } } };
    const down = (el: El) => {
      const ev = new win.defaultView.Event('pointerdown', { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(down(p.q('.card'))).toBe(false);
    expect(down(p.q('.other'))).toBe(true);
  });

  it('a positioned element held by right / bottom moves through those sides (it does not stretch)', () => {
    const p = start('<section style="position: relative"><b class="badge" data-oide-src="index.html:40" style="position: absolute; top: 16px; right: 16px">New</b></section>', { section: [0, 0, 800, 600] });
    const badge = p.q('.badge');
    // Like a browser: with right set to auto the badge falls back to its static place; left: auto changes nothing.
    badge.getBoundingClientRect = () => {
      const right = badge.style.getPropertyValue('right');
      const x = right === 'auto' ? 0 : 800 - (Number.parseFloat(right) || 0) - 40;
      return { left: x, top: 16, width: 40, height: 20, right: x + 40, bottom: 36, x, y: 16 };
    };
    p.pick(badge);
    const key = (init: object) => badge.dispatchEvent(new p.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    key({ key: 'ArrowLeft' });
    expect(p.edits().at(-1)).toMatchObject({ action: 'nudge', styles: [{ prop: 'right', value: '17px' }] });
    p.drag(badge, 760, 26, -50, 0);
    expect(p.edits().at(-1)).toMatchObject({ action: 'move', styles: [{ prop: 'right', value: '67px' }] });
    expect(badge.style.getPropertyValue('left')).toBe('');
  });

  it('an arrow key on an auto margin is refused with the reason instead of pinning it in px', () => {
    const p = start('<main><div class="card" data-oide-src="index.html:30" style="width: 200px; margin-left: auto; margin-right: auto">C</div></main>', CARD_BOXES);
    p.pick(p.q('.card'));
    p.q('.card').dispatchEvent(new p.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(p.posted.at(-1)).toEqual({ type: 'oide-canvas-refused', reason: 'auto-margin' });
    expect(PreviewPickerMessage.safeParse(p.posted.at(-1)).success).toBe(true);
    expect(p.q('.card').style.getPropertyValue('margin-left')).toBe('auto');
    // Up and down still nudge (its top margin is not auto).
    p.q('.card').dispatchEvent(new p.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(p.edits().at(-1)).toMatchObject({ action: 'nudge', styles: [{ prop: 'margin-top', value: '1px' }] });
  });

  it('Shift+click selects several: oide-multi-selected with their boxes, positions and shared parent; a plain click ends it', () => {
    const p = start(
      '<div data-oide-src="index.html:10" class="row" style="display: flex; flex-direction: column"><p data-oide-src="index.html:40" class="a">A</p><p data-oide-src="index.html:80" class="b">B</p></div>',
      { '.row': [0, 0, 600, 200], '.a': [0, 0, 100, 50], '.b': [0, 60, 120, 50] },
    );
    const multi = () => {
      for (let i = p.posted.length - 1; i >= 0; i--) {
        const r = PreviewPickerMessage.safeParse(p.posted[i]);
        if (r.success && r.data.type === 'oide-multi-selected') return r.data;
      }
      return undefined;
    };
    p.pick(p.q('.a'));
    p.mouse(p.q('.b'), 'click', 10, 70, { shiftKey: true, buttons: 0 });
    expect(multi()).toMatchObject({
      items: [
        { tag: 'p', src: 'index.html:40', rect: { x: 0, y: 0, w: 100, h: 50 }, left: 0, top: 0 },
        { tag: 'p', src: 'index.html:80', rect: { x: 0, y: 60, w: 120, h: 50 } },
      ],
      parent: { src: 'index.html:10', display: 'flex', flexDirection: 'column' },
    });
    // No resize handles on a multiple selection.
    expect(p.q('[data-oide-handle="se"]').style.getPropertyValue('display')).toBe('none');
    p.pick(p.q('.a'));
    expect(multi()?.items).toEqual([]);
  });

  it('a Canvas frame (oide-canvas-frame) inspects only: no handles, gestures, in-place text or edit keys; wheel, zoom keys and height go to the Canvas', () => {
    const p = start(CARD, CARD_BOXES);
    place(p.document.querySelector('body')!, 0, 0, 1000, 1800);
    p.send({ type: 'oide-canvas-frame', on: true });
    const parsed = () => p.posted.map((m) => PreviewPickerMessage.safeParse(m)).flatMap((r) => (r.success ? [r.data] : []));
    expect(parsed().filter((m) => m.type === 'oide-page-height')).toEqual([{ type: 'oide-page-height', h: 1800, vh: 800 }]);

    const card = p.q('.card');
    p.pick(card);
    expect(parsed().filter((m) => m.type === 'oide-selected')).toHaveLength(1);
    const handles = Array.from(p.document.querySelectorAll('[data-oide-handle]')) as unknown as Array<{ style: { display: string } }>;
    expect(handles.every((h) => h.style.display === 'none')).toBe(true);
    // Dragging the selection moves nothing, and nothing is posted as an edit.
    p.drag(card, 150, 150, 40, 0);
    expect(p.edits()).toEqual([]);
    expect(card.style.getPropertyValue('left')).toBe('');
    // No text editing in place.
    card.dispatchEvent(new p.win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(card.getAttribute('contenteditable')).toBeNull();
    // None of the edit keys.
    const key = (init: object) => {
      const ev = new p.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }) as { defaultPrevented: boolean };
      p.document.querySelector('body')!.dispatchEvent(ev);
      return ev;
    };
    key({ key: 'Delete' });
    key({ key: 'd', ctrlKey: true });
    key({ key: 'z', ctrlKey: true });
    key({ key: 's', ctrlKey: true });
    key({ key: 'ArrowRight' });
    key({ key: 'f' });
    key({ key: '1', code: 'Digit1', altKey: true });
    const types = () => parsed().map((m) => m.type);
    for (const t of ['oide-layers-key', 'oide-history', 'oide-save', 'oide-insert-key', 'oide-canvas-edit', 'oide-canvas-refused', 'oide-layers-toggle']) expect(types()).not.toContain(t);
    // The Canvas's zoom keys are passed on.
    expect(key({ key: '=', code: 'Equal', ctrlKey: true }).defaultPrevented).toBe(true);
    key({ key: '-', code: 'Minus', ctrlKey: true });
    key({ key: '@', code: 'Digit2', shiftKey: true });
    expect(parsed().filter((m) => m.type === 'oide-canvas-key')).toEqual([
      { type: 'oide-canvas-key', key: 'zoom_in' },
      { type: 'oide-canvas-key', key: 'zoom_out' },
      { type: 'oide-canvas-key', key: 'frame' },
    ]);
    // Ctrl+wheel zooms the Canvas, not the page; a plain wheel scrolls the page as usual.
    const W = (p.document as unknown as { defaultView: { WheelEvent: new (t: string, i: object) => { defaultPrevented: boolean } } }).defaultView.WheelEvent;
    const wheel = (init: object) => {
      const ev = new W('wheel', { bubbles: true, cancelable: true, clientX: 120, clientY: 130, deltaY: -40, ...init });
      card.dispatchEvent(ev);
      return ev;
    };
    expect(wheel({ ctrlKey: true }).defaultPrevented).toBe(true);
    expect(wheel({}).defaultPrevented).toBe(false);
    expect(parsed().filter((m) => m.type === 'oide-wheel')).toEqual([{ type: 'oide-wheel', x: 120, y: 130, deltaX: 0, deltaY: -40, deltaMode: 0 }]);
  });

  it('a Canvas frame measures again when it is resized (posting the viewport height too) and when the Canvas asks, even at the same height', () => {
    vi.useFakeTimers();
    try {
      const p = start(CARD, CARD_BOXES);
      place(p.document.querySelector('body')!, 0, 0, 1000, 1800);
      p.send({ type: 'oide-canvas-frame', on: true });
      const heights = () => p.posted.filter((m) => (m as { type: string }).type === 'oide-page-height');
      vi.advanceTimersByTime(300);
      expect(heights()).toEqual([{ type: 'oide-page-height', h: 1800, vh: 800 }]);
      // The frame grows to the page: same page height, a new viewport: posted, so the Canvas can tell.
      p.frame.innerHeight = 1800;
      p.fire('resize');
      vi.advanceTimersByTime(300);
      expect(heights().at(-1)).toEqual({ type: 'oide-page-height', h: 1800, vh: 1800 });
      // Nothing changed: nothing posted, until the Canvas asks again (after a new width).
      p.fire('resize');
      vi.advanceTimersByTime(300);
      expect(heights()).toHaveLength(2);
      p.send({ type: 'oide-canvas-frame', on: true });
      vi.advanceTimersByTime(300);
      expect(heights()).toHaveLength(3);
      expect(PreviewPickerMessage.safeParse(heights().at(-1)).success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without oide-canvas-frame (Preview) nothing is passed on: Ctrl+wheel and the zoom keys stay the page’s', () => {
    const p = start(CARD, CARD_BOXES);
    const W = (p.document as unknown as { defaultView: { WheelEvent: new (t: string, i: object) => { defaultPrevented: boolean } } }).defaultView.WheelEvent;
    const ev = new W('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -40 });
    p.q('.card').dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    const types = p.posted.map((m) => (m as { type: string }).type);
    expect(types).not.toContain('oide-wheel');
    expect(types).not.toContain('oide-page-height');
  });

  const THREE =
    '<main data-oide-src="index.html:6"><p data-oide-src="index.html:10" class="a">A</p><p data-oide-src="index.html:20" class="b">B</p><p data-oide-src="index.html:30" class="c">C</p></main>';
  const THREE_BOXES: Record<string, [number, number, number, number]> = { main: [0, 0, 800, 600], '.a': [0, 0, 100, 20], '.b': [0, 40, 100, 20], '.c': [0, 80, 100, 20] };
  const lastMulti = (posted: unknown[]) => {
    for (let i = posted.length - 1; i >= 0; i--) {
      const r = PreviewPickerMessage.safeParse(posted[i]);
      if (r.success && r.data.type === 'oide-multi-selected') return r.data;
    }
    return undefined;
  };
  const selectThree = (p: ReturnType<typeof start>) => {
    p.pick(p.q('.a'));
    p.mouse(p.q('.b'), 'click', 10, 50, { shiftKey: true, buttons: 0 });
    p.mouse(p.q('.c'), 'click', 10, 90, { shiftKey: true, buttons: 0 });
    expect(lastMulti(p.posted)?.items.map((i) => i.src)).toEqual(['index.html:10', 'index.html:20', 'index.html:30']);
  };
  const press = (p: ReturnType<typeof start>, el: El, init: object) => el.dispatchEvent(new p.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const types = (posted: unknown[]) => posted.map((m) => (m as { type: string }).type);

  it('Esc with a selection clears it and keeps Select on; Esc again leaves Select (oide-pick-cancel)', () => {
    const p = start(CARD, CARD_BOXES);
    const card = p.q('.card');
    p.pick(card);
    expect(p.q('[data-oide-handle="se"]').style.getPropertyValue('display')).not.toBe('none');
    let n = p.posted.length;
    press(p, card, { key: 'Escape' });
    expect(types(p.posted.slice(n))).toEqual(['oide-deselected']);
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toEqual({ type: 'oide-deselected' });
    // The outline and handles go; Select is still on, so a click selects again.
    expect(p.q('[data-oide-handle="se"]').style.getPropertyValue('display')).toBe('none');
    expect(p.pick(card)).toMatchObject({ type: 'oide-selected', src: 'index.html:30' });
    press(p, card, { key: 'Escape' });
    n = p.posted.length;
    press(p, card, { key: 'Escape' });
    expect(types(p.posted.slice(n))).toEqual(['oide-pick-cancel']);
  });

  it('Esc clears a multiple selection in one go, as do a click on the empty page and the parent’s oide-select-clear', () => {
    const p = start(THREE, THREE_BOXES);
    selectThree(p);
    let n = p.posted.length;
    press(p, p.q('.c'), { key: 'Escape' });
    expect(types(p.posted.slice(n))).toEqual(['oide-deselected']);
    // Nothing selected: Shift+click starts a single selection, not the old multiple one.
    p.mouse(p.q('.b'), 'click', 10, 50, { shiftKey: true, buttons: 0 });
    expect(p.posted.at(-1)).toMatchObject({ type: 'oide-selected', src: 'index.html:20' });
    // A click on the page's body itself (no element under it) clears it, and selects nothing.
    n = p.posted.length;
    p.mouse(p.document.querySelector('body')!, 'click', 700, 500, { buttons: 0 });
    expect(types(p.posted.slice(n))).toEqual(['oide-deselected']);
    // With nothing selected, a click there does nothing: the body is no longer selected by a click
    // (it is the empty page); Shift+Enter from an element still reaches it.
    n = p.posted.length;
    p.mouse(p.document.querySelector('body')!, 'click', 700, 500, { buttons: 0 });
    expect(p.posted.length).toBe(n);
    p.pick(p.q('.a'));
    press(p, p.q('.a'), { key: 'Enter', shiftKey: true });
    expect(p.posted.at(-1)).toMatchObject({ type: 'oide-selected', tag: 'main' });
    press(p, p.q('.a'), { key: 'Enter', shiftKey: true });
    expect(p.posted.at(-1)).toMatchObject({ type: 'oide-selected', tag: 'body' });
    press(p, p.q('.a'), { key: 'Escape' });
    // The parent's Esc (focus outside the frame).
    p.pick(p.q('.a'));
    n = p.posted.length;
    p.send({ type: 'oide-select-clear' });
    expect(types(p.posted.slice(n))).toEqual(['oide-deselected']);
    n = p.posted.length;
    p.send({ type: 'oide-select-clear' });
    expect(p.posted.length).toBe(n);
  });

  it('with three selected, an arrow key nudges all three in one edit (or, on an auto margin, none)', () => {
    const p = start(THREE, THREE_BOXES);
    selectThree(p);
    press(p, p.q('.c'), { key: 'ArrowRight', shiftKey: true });
    expect(p.edits().at(-1)).toEqual({
      type: 'oide-canvas-edit',
      action: 'nudge',
      selector: 'body > main > p.c:nth-of-type(3)',
      page: 'blank',
      src: 'index.html:30',
      styles: [{ prop: 'margin-left', value: '10px' }],
      also: [
        { selector: 'body > main > p.a:nth-of-type(1)', src: 'index.html:10', styles: [{ prop: 'margin-left', value: '10px' }] },
        { selector: 'body > main > p.b:nth-of-type(2)', src: 'index.html:20', styles: [{ prop: 'margin-left', value: '10px' }] },
      ],
    });
    for (const c of ['.a', '.b', '.c']) expect(p.q(c).style.getPropertyValue('margin-left')).toBe('10px');
    // The multiple selection stays, with its new boxes reported.
    expect(lastMulti(p.posted)?.items).toHaveLength(3);
    // One of them on an auto margin: nothing moves, and the reason is posted.
    p.q('.b').setAttribute('style', 'margin-left: auto');
    const before = p.edits().length;
    press(p, p.q('.c'), { key: 'ArrowLeft' });
    expect(p.posted.at(-1)).toEqual({ type: 'oide-canvas-refused', reason: 'auto-margin' });
    expect(p.edits()).toHaveLength(before);
    expect(p.q('.a').style.getPropertyValue('margin-left')).toBe('10px');
  });

  it('with three selected, Layers keys are posted for the screen to apply to all; duplicates keep the selection on the copies, deletes drop it', () => {
    const p = start(THREE, THREE_BOXES);
    p.send({ type: 'oide-tree-watch', on: true });
    selectThree(p);
    for (const [init, action] of [
      [{ key: 'd', ctrlKey: true }, 'duplicate'],
      [{ key: 'Delete' }, 'delete'],
      [{ key: 'g', ctrlKey: true }, 'group'],
    ] as const) {
      press(p, p.q('.c'), init);
      expect(p.posted.at(-1)).toEqual({ type: 'oide-layers-key', action });
    }
    // The screen duplicates each (one step); the multiple selection moves to the copies.
    p.send({ type: 'oide-structure', op: 'duplicate', src: 'index.html:10', newId: 'n1' });
    p.send({ type: 'oide-structure', op: 'duplicate', src: 'index.html:20', newId: 'n2' });
    p.send({ type: 'oide-structure', op: 'duplicate', src: 'index.html:30', newId: 'n3' });
    expect(lastMulti(p.posted)?.items.map((i) => i.src)).toEqual(['index.html:10+n1', 'index.html:20+n2', 'index.html:30+n3']);
    // Deleting them all (the main one last) leaves nothing selected and posts no selection of a deleted element.
    const n = p.posted.length;
    p.send({ type: 'oide-structure', op: 'delete', src: 'index.html:10+n1' });
    p.send({ type: 'oide-structure', op: 'delete', src: 'index.html:20+n2' });
    p.send({ type: 'oide-structure', op: 'delete', src: 'index.html:30+n3' });
    expect(types(p.posted.slice(n))).not.toContain('oide-selected');
    expect(lastMulti(p.posted)?.items).toEqual([]);
    expect(p.q('[data-oide-handle="se"]').style.getPropertyValue('display')).toBe('none');
    expect(p.document.querySelectorAll('p').length).toBe(3);
  });

  it('handles and guides are the picker’s own layers: never in the page’s tree, its markup or an edit', () => {
    const p = start(CARD, CARD_BOXES);
    p.send({ type: 'oide-tree-watch', on: true });
    p.pick(p.q('.card'));
    let seen = 0;
    p.drag(p.q('[data-oide-handle="e"]'), 300, 160, 30, 0, {}, () => {
      const layers = Array.from(p.document.querySelectorAll('[data-oide-handle], [data-oide-guide], [data-oide-ghost], [data-oide-drop-line]')) as Box[];
      seen = layers.length;
      for (const l of layers) expect(l.closest('[data-oide-picker]')).toBe(l);
    });
    expect(seen).toBeGreaterThan(8);
    const main = p.q('main');
    expect(main.outerHTML).not.toContain('data-oide-picker');
    expect(main.outerHTML).not.toContain('data-oide-handle');
    const tree = p.posted.map((m) => PreviewPickerMessage.safeParse(m)).filter((r) => r.success && r.data.type === 'oide-tree').at(-1);
    expect(tree?.success && tree.data.type === 'oide-tree' && tree.data.nodes.map((n) => n.tag)).toEqual(['main', 'div']);
    // What leaves the frame is a CSS edit of the element, nothing about the handles.
    expect(p.edits().at(-1)).toMatchObject({ action: 'resize', styles: [{ prop: 'width', value: '198px' }] });
  });
});

describe('picker: by finger (screen-artifacts.md › A design on a phone)', () => {
  type Badge = El & { style: Record<string, string>; textContent: string; getBoundingClientRect: () => object };
  const badge = (p: ReturnType<typeof startPicker>) => [...(p.document.querySelectorAll('[data-oide-picker]') as unknown as Iterable<Badge>)].find((el) => el.textContent === '1')!;
  const rect = (el: unknown, top: number, height: number) => ((el as Badge).getBoundingClientRect = () => ({ left: 0, top, right: 100, bottom: top + height, width: 100, height, x: 0, y: top }));

  it('names the file of the page the web server serves, not its address', () => {
    for (const [path, file] of [['/_frame/k3y/artifact/a1/pages/about.html', 'pages/about.html'], ['/_frame/k3y/artifact/a1/__oide/draft/index.html', 'index.html'], ['/index.html', 'index.html']] as const) {
      expect(startPicker('<h1>Hi</h1>', 'off', { path }).posted[0]).toMatchObject({ type: 'oide-picker-ready', page: file });
    }
  });

  it("a pin's number is 44px on the screen, whatever the canvas's zoom; with a mouse it stays 18px", () => {
    const pins = [{ n: 1, selector: 'h1' }];
    const p = startPicker('<h1>Hi</h1>', 'off', { finger: true });
    p.send({ type: 'oide-pins', pins });
    expect(badge(p).style.height).toBe('44px');
    p.send({ type: 'oide-pins', pins, scale: 0.5 });
    expect(badge(p).style.height).toBe('88px');
    const mouse = startPicker('<h1>Hi</h1>', 'off');
    mouse.send({ type: 'oide-pins', pins });
    expect(badge(mouse).style.height).toBe('18px');
  });

  it("a tap the Canvas passes on picks the element there, or opens the pin's comment; only in a canvas frame", () => {
    const p = startPicker('<main><h1>Hi</h1></main>', 'off', { finger: true });
    const at = p.document as unknown as { elementFromPoint: (x: number, y: number) => unknown };
    at.elementFromPoint = (x) => (x < 50 ? p.document.querySelector('h1') : badge(p));
    p.send({ type: 'oide-tap', x: 10, y: 10 });
    expect(p.posted.some((m) => (m as { type: string }).type === 'oide-picked')).toBe(false);
    p.send({ type: 'oide-canvas-frame', on: true });
    p.send({ type: 'oide-tap', x: 10, y: 10 });
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-picked', tag: 'h1' });
    p.send({ type: 'oide-pins', pins: [{ n: 1, selector: 'h1' }] });
    p.send({ type: 'oide-tap', x: 60, y: 10 });
    expect(PreviewPickerMessage.parse(p.posted.at(-1))).toMatchObject({ type: 'oide-pin-clicked', n: 1 });
  });

  it('scrolls an element above what covers the lower part, with room added below the last one', () => {
    const p = startPicker('<main><h1>Hi</h1><h2>Last</h2></main>', 'off', { finger: true });
    const [h1, h2] = [p.document.querySelector('h1')!, p.document.querySelector('h2')!];
    for (const el of [h1, h2]) (el as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
    const added = () => [...(p.document.querySelectorAll('html > [data-oide-picker]') as unknown as Iterable<Badge>)];
    rect(h1, 20, 40);
    p.send({ type: 'oide-show', selector: 'h1', cover: 300 });
    expect(p.frame.scrollBy).not.toHaveBeenCalled();
    // 800px high, 300 of them covered.
    rect(h2, 700, 40);
    p.send({ type: 'oide-show', selector: 'h2', cover: 300 });
    expect(p.frame.scrollBy).toHaveBeenCalledWith({ left: 0, top: 248, behavior: 'instant' });
    expect(added()).toHaveLength(1);
    p.send({ type: 'oide-show', selector: null });
    expect(added()).toHaveLength(0);
  });
});
