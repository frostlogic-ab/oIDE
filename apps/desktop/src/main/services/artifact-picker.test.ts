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
