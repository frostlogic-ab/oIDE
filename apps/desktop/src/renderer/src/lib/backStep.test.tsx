// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useBackStep } from './backStep';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useBackStep', () => {
  it('leaves the history alone when the page is gone before a closed step settles', () => {
    const { rerender } = renderHook(({ open }) => useBackStep(open, () => {}), { initialProps: { open: true } });
    vi.runAllTimers();
    expect(history.state).toMatchObject({ oideBackSteps: 1 });

    rerender({ open: false });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    // As Vitest does after a test file: the global itself goes, so reading it is a ReferenceError.
    const page = Object.getOwnPropertyDescriptor(globalThis, 'window')!;
    Reflect.deleteProperty(globalThis, 'window');
    try {
      expect(typeof window).toBe('undefined');
      expect(() => vi.runAllTimers()).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'window', page);
    }
  });
});
