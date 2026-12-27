// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { followVisualViewport, useKeyboardOpen } from './viewport';

const view = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, scale: 1 });
const touch = Object.assign(new EventTarget(), { matches: true });
const root = document.documentElement.style;
const appBox = () => [root.getPropertyValue('--app-height'), root.getPropertyValue('--app-top')];
let stop: () => void;

function show(next: Partial<typeof view>) {
  Object.assign(view, next);
  view.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  Object.assign(view, { width: 390, height: 844, offsetTop: 0, scale: 1 });
  touch.matches = true;
  vi.stubGlobal('visualViewport', view);
  vi.stubGlobal('matchMedia', () => touch);
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn());
});
afterEach(() => {
  stop();
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('followVisualViewport', () => {
  it('sets the visible height and top, also as Safari moves the visible part under the keyboard', () => {
    stop = followVisualViewport();
    expect(appBox()).toEqual(['844px', '0px']);
    show({ height: 420, offsetTop: 120 });
    expect(appBox()).toEqual(['420px', '120px']);
    view.offsetTop = 60;
    view.dispatchEvent(new Event('scroll'));
    expect(appBox()).toEqual(['420px', '60px']);
    stop();
    expect(appBox()).toEqual(['', '']);
  });

  it('brings the focused field into view when the keyboard takes its room', () => {
    document.body.innerHTML = '<input />';
    const field = document.querySelector('input')!;
    field.scrollIntoView = vi.fn();
    field.focus();
    stop = followVisualViewport();
    vi.mocked(field.scrollIntoView).mockClear();
    show({ height: 420 });
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
    show({ height: 844 });
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('keeps the size while the person zooms in with two fingers', () => {
    stop = followVisualViewport();
    show({ height: 300, offsetTop: 200, scale: 2 });
    expect(appBox()).toEqual(['844px', '0px']);
  });

  it('sets nothing with a mouse', () => {
    touch.matches = false;
    stop = followVisualViewport();
    show({ height: 420 });
    expect(appBox()).toEqual(['', '']);
  });
});

describe('useKeyboardOpen', () => {
  const open = () => renderHook(() => useKeyboardOpen()).result;
  const showing = (next: Partial<typeof view>) => act(() => show(next));
  const focusField = () => {
    document.body.innerHTML = '<input />';
    const field = document.querySelector('input')!;
    field.scrollIntoView = vi.fn();
    field.focus();
    return field;
  };

  it('is open while a field has the focus and the window lost the height of a keyboard', () => {
    const field = focusField();
    stop = followVisualViewport();
    const keyboard = open();
    expect(keyboard.current).toBe(false);
    showing({ height: 420 });
    expect(keyboard.current).toBe(true);
    // Leaving the field does not move the layout yet: the keyboard is still there.
    act(() => field.blur());
    showing({ height: 430 });
    expect(keyboard.current).toBe(true);
    showing({ height: 844 });
    expect(keyboard.current).toBe(false);
  });

  it('is not open in a low window without a field, or when only the browser bar comes back', () => {
    stop = followVisualViewport();
    const keyboard = open();
    showing({ height: 420 });
    expect(keyboard.current).toBe(false);
    showing({ height: 844 });
    focusField();
    showing({ height: 780 });
    expect(keyboard.current).toBe(false);
  });

  it('stays open when the phone is turned with it, and closes with the full height there', () => {
    focusField();
    stop = followVisualViewport();
    const keyboard = open();
    showing({ height: 420 });
    showing({ width: 844, height: 190 });
    expect(keyboard.current).toBe(true);
    showing({ height: 390 });
    expect(keyboard.current).toBe(false);
  });
});
