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
