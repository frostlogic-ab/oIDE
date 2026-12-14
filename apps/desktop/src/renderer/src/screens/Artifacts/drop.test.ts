// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DragEvent } from 'react';
import { isFileDrag, useFileDrop } from './drop';
import { ARTIFACTS_MIME } from './dragMove';

/** Just what the hook reads from a drag event. */
const dragEvent = (types: string[]) => {
  const e = { dataTransfer: { types, files: [] as File[], dropEffect: 'none' }, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  return e as typeof e & DragEvent<HTMLElement>;
};

describe('isFileDrag', () => {
  it('takes files from the computer, never a drag inside the grid', () => {
    expect(isFileDrag(['Files'])).toBe(true);
    expect(isFileDrag(['text/plain', 'Files'])).toBe(true);
    expect(isFileDrag([ARTIFACTS_MIME])).toBe(false);
    expect(isFileDrag([ARTIFACTS_MIME, 'Files'])).toBe(false);
    expect(isFileDrag(['text/plain'])).toBe(false);
    expect(isFileDrag(undefined)).toBe(false);
  });
});

describe('useFileDrop', () => {
  it('ignores a drag carrying only application/x-oide-artifacts: no overlay, no drop, nothing prevented', () => {
    const onDrop = vi.fn();
    const { result } = renderHook(() => useFileDrop(onDrop));
    const enter = dragEvent([ARTIFACTS_MIME]);
    act(() => result.current.dropProps.onDragEnter(enter));
    const over = dragEvent([ARTIFACTS_MIME]);
    act(() => result.current.dropProps.onDragOver(over));
    expect(result.current.dragging).toBe(false);
    expect(enter.preventDefault).not.toHaveBeenCalled();
    expect(over.preventDefault).not.toHaveBeenCalled();
    const drop = dragEvent([ARTIFACTS_MIME]);
    act(() => result.current.dropProps.onDrop(drop));
    expect(drop.preventDefault).not.toHaveBeenCalled();
    expect(drop.stopPropagation).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('still shows the overlay for files from the computer', () => {
    const { result } = renderHook(() => useFileDrop(vi.fn()));
    const enter = dragEvent(['Files']);
    act(() => result.current.dropProps.onDragEnter(enter));
    expect(result.current.dragging).toBe(true);
    expect(enter.preventDefault).toHaveBeenCalled();
    act(() => result.current.dropProps.onDragLeave());
    expect(result.current.dragging).toBe(false);
  });
});
