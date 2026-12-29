// @vitest-environment jsdom
/**
 * The helpers of VersionDiff, and the options it gives Monaco: the diff editor is a light stub (jsdom has no layout), the
 * Monaco setup itself is the real one.
 */
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { TOUCH_QUERY } from '@oide/ui';
import { startingCodeLayout } from './model';
import VersionDiff, { diffStats, nextChange } from './VersionDiff';

/** The options of the open diff editor, later changes included, and how many were made and closed. */
let options: Record<string, unknown> = {};
let made = 0;
let closed = 0;
vi.mock('monaco-editor/editor', () => ({
  languages: { setMonarchTokensProvider: () => {} },
  editor: {
    defineTheme: () => {},
    onDidCreateEditor: () => {},
    onDidCreateDiffEditor: () => {},
    createModel: () => ({ dispose: () => {} }),
    createDiffEditor: (_host: HTMLElement, opts: Record<string, unknown>) => {
      made++;
      options = opts;
      return {
        onDidUpdateDiff: () => ({ dispose: () => {} }),
        getModel: () => null,
        setModel: () => {},
        updateOptions: (more: object) => (options = { ...options, ...more }),
        dispose: () => closed++,
      };
    },
  },
}));
vi.mock('monaco-editor/features/register.all', () => ({}));
vi.mock('monaco-editor/languages/definitions/register.all', () => ({}));
vi.mock('monaco-editor/editor/editor.worker?worker&inline', () => ({ default: class {} }));
vi.mock('monaco-editor/languages/definitions/javascript/javascript', () => ({ language: { tokenizer: {} } }));
vi.mock('monaco-editor/languages/definitions/typescript/typescript', () => ({ language: { tokenizer: {} } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  made = closed = 0;
});

const change = (o: [number, number], m: [number, number]) => ({ originalStartLineNumber: o[0], originalEndLineNumber: o[1], modifiedStartLineNumber: m[0], modifiedEndLineNumber: m[1] });

describe('VersionDiff helpers', () => {
  it('counts added and removed lines and the changes (a pure insertion or deletion has an empty side)', () => {
    // Line 2 replaced by two lines; 3 lines inserted after line 10; line 20 deleted.
    expect(diffStats([change([2, 2], [2, 3]), change([10, 0], [11, 13]), change([20, 20], [21, 0])])).toEqual({ additions: 5, deletions: 2, changes: 3 });
    expect(diffStats([])).toEqual({ additions: 0, deletions: 0, changes: 0 });
  });

  it('steps through the changes, wrapping at either end; none without changes', () => {
    expect(nextChange(null, 3, 1)).toBe(0);
    expect(nextChange(null, 3, -1)).toBe(2);
    expect(nextChange(2, 3, 1)).toBe(0);
    expect(nextChange(0, 3, -1)).toBe(2);
    expect(nextChange(1, 3, 1)).toBe(2);
    expect(nextChange(null, 0, 1)).toBeNull();
  });

  it('starts in one column on a phone and beside the Agent panel, and in two where there is room', () => {
    expect(startingCodeLayout({ phone: true, panelOpen: false })).toBe('inline');
    expect(startingCodeLayout({ phone: true, panelOpen: true })).toBe('inline');
    expect(startingCodeLayout({ phone: false, panelOpen: true })).toBe('inline');
    expect(startingCodeLayout({ phone: false, panelOpen: false })).toBe('side');
  });
});

describe('VersionDiff text size', () => {
  /** A device whose main pointer is a finger, or not; the function returned changes it while the diff is open. */
  function pointer(finger: boolean) {
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() {
        return finger && q === TOUCH_QUERY;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }));
    return (now: boolean) =>
      act(() => {
        finger = now;
        for (const l of listeners) l();
      });
  }

  async function open() {
    render(createElement(VersionDiff, { original: '# Notes', modified: '# Notes for phones', language: 'markdown', label: 'Changes from v1 to v2' }));
    await waitFor(() => expect(screen.queryByLabelText('Loading the comparison')).toBeNull());
  }

  it('is 12.5px with a mouse', async () => {
    pointer(false);
    await open();
    expect(options).toMatchObject({ fontSize: 12.5, lineHeight: 20, readOnly: true, wordWrap: 'on' });
  });

  it('is 16px by touch', async () => {
    pointer(true);
    await open();
    expect(options).toMatchObject({ fontSize: 16, lineHeight: 24, readOnly: true, wordWrap: 'on' });
  });

  it('follows a trackpad that comes and goes, in the same diff, and changes nothing else', async () => {
    const change = pointer(false);
    await open();
    const mouse = options;
    change(true);
    expect(options).toEqual({ ...mouse, fontSize: 16, lineHeight: 24 });
    change(false);
    expect(options).toEqual(mouse);
    expect([made, closed]).toEqual([1, 0]);
  });
});
