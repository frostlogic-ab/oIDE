import { PreviewPickerMessage } from '@oide/protocol';
// @ts-expect-error jsdom ships no types (Vitest's DOM environment); `Dom` names what this test uses.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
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
function startPicker(body: string, map: string) {
  const { window }: Dom = new JSDOM(`<!doctype html><body>${body}</body>`);
  const document = window.document;
  const posted: unknown[] = [];
  const host = { postMessage: (m: unknown) => posted.push(m) };
  let onMessage: ((e: { source: unknown; data: unknown }) => void) | undefined;
  const win = {
    parent: host,
    innerWidth: 1280,
    innerHeight: 800,
    CSS: window.CSS,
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
