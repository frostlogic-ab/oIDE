import { describe, expect, it } from 'vitest';
import { isBenignWindowError } from './benignErrors';

describe('isBenignWindowError', () => {
  it('drops the ResizeObserver loop notices in every form Chromium raises them', () => {
    expect(isBenignWindowError('ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(isBenignWindowError('Error: ResizeObserver loop completed with undelivered notifications.')).toBe(
      true,
    );
    expect(
      isBenignWindowError('Uncaught Error: ResizeObserver loop completed with undelivered notifications.'),
    ).toBe(true);
    expect(isBenignWindowError('ResizeObserver loop limit exceeded')).toBe(true);
  });

  it('keeps real errors, including ones that only mention ResizeObserver', () => {
    expect(isBenignWindowError("Cannot read properties of undefined (reading 'x')")).toBe(false);
    expect(isBenignWindowError('ResizeObserver is not defined')).toBe(false);
    expect(
      isBenignWindowError('Failed in ResizeObserver loop completed with undelivered notifications. at foo'),
    ).toBe(false);
  });
});
