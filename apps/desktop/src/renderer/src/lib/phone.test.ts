// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePhone } from './phone';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('follows the window over the 700px limit', () => {
  let matches = true;
  const listeners = new Set<() => void>();
  const matchMedia = vi.fn(() => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
  vi.stubGlobal('matchMedia', matchMedia);
  const { result, unmount } = renderHook(() => usePhone());
  expect(matchMedia).toHaveBeenCalledWith('(width < 700px)');
  expect(result.current).toBe(true);
  matches = false;
  act(() => listeners.forEach((fn) => fn()));
  expect(result.current).toBe(false);
  unmount();
  expect(listeners.size).toBe(0);
});

it('is false where the page cannot ask', () => {
  vi.stubGlobal('matchMedia', undefined);
  expect(renderHook(() => usePhone()).result.current).toBe(false);
});
