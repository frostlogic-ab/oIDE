// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PHONE_QUERY, TURNED_QUERY } from '@oide/ui';
import { usePhone, useTurned } from './phone';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['a phone', usePhone, PHONE_QUERY],
  ['a turned phone', useTurned, TURNED_QUERY],
])('follows whether the window is that of %s', (_, useIt, query) => {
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
  const { result, unmount } = renderHook(() => useIt());
  expect(matchMedia).toHaveBeenCalledWith(query);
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
