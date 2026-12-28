// @vitest-environment jsdom
/**
 * SourceEditor's sync between its `value` prop and the Monaco model. Monaco is a light stub (jsdom
 * has no layout); the point is which `value`s go back into the model: a text the editor reported
 * itself is an echo and stays out, even when a key has moved the model on since (the macOS E2E lost
 * "with **jitter**." that way); a text from elsewhere (another version loaded) replaces the model.
 * The Monaco setup itself is the real one, so the options are those the app gives Monaco.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { TOUCH_QUERY } from '@oide/ui';
import SourceEditor from './SourceEditor';

class FakeModel {
  private listeners: Array<() => void> = [];
  sets: string[] = [];
  constructor(private text: string) {}
  getValue = () => this.text;
  setValue = (t: string) => {
    this.sets.push(t);
    this.change(t);
  };
  /** What a key does: the model changes and tells its listeners. */
  change = (t: string) => {
    this.text = t;
    for (const l of this.listeners) l();
  };
  onDidChangeContent = (l: () => void) => {
    this.listeners.push(l);
    return { dispose: () => (this.listeners = this.listeners.filter((x) => x !== l)) };
  };
  dispose = () => {};
}

const models: FakeModel[] = [];
/** The options of the open editor, later changes included. */
let options: Record<string, unknown> = {};
vi.mock('monaco-editor/editor', () => ({
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49 },
  languages: { setMonarchTokensProvider: () => {} },
  editor: {
    defineTheme: () => {},
    onDidCreateEditor: () => {},
    onDidCreateDiffEditor: () => {},
    createModel: (text: string) => {
      const m = new FakeModel(text);
      models.push(m);
      return m;
    },
    create: (_host: HTMLElement, { model, ...opts }: { model: FakeModel }) => {
      options = opts;
      return {
        addCommand: () => {},
        getModel: () => model,
        updateOptions: (more: object) => (options = { ...options, ...more }),
        dispose: () => {},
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
  models.length = 0;
});

async function open(value: string, onChange = vi.fn(), language: 'markdown' | 'html' = 'markdown') {
  const props = { language, label: 'Source of Notes', onChange, onSave: () => {} };
  const view = render(<SourceEditor value={value} {...props} />);
  await waitFor(() => expect(screen.queryByLabelText('Loading the editor')).toBeNull());
  const model = models[0]!;
  return { model, rerender: (v: string) => view.rerender(<SourceEditor value={v} {...props} />) };
}

describe('SourceEditor value sync', () => {
  it('keeps keys typed after a render whose value is behind the model', async () => {
    const onChange = vi.fn();
    const { model, rerender } = await open('# Retry policy\n', onChange);
    act(() => {
      model.change('# Retry policy\n\nBack off');
      model.change('# Retry policy\n\nBack off w');
    });
    expect(onChange).toHaveBeenLastCalledWith('# Retry policy\n\nBack off w');
    // The parent renders the first report while the second key is already in the model.
    rerender('# Retry policy\n\nBack off');
    expect(model.getValue()).toBe('# Retry policy\n\nBack off w');
    rerender('# Retry policy\n\nBack off w');
    expect(model.getValue()).toBe('# Retry policy\n\nBack off w');
    expect(model.sets).toEqual([]);
  });

  it('loads a value that did not come from typing', async () => {
    const { model, rerender } = await open('v1');
    act(() => model.change('v1 edited'));
    rerender('v1 edited');
    rerender('v2 by an agent');
    expect(model.getValue()).toBe('v2 by an agent');
    // Back to an earlier text (Discard): it was typed once, but no report is pending, so it loads.
    rerender('v1 edited');
    expect(model.getValue()).toBe('v1 edited');
    expect(model.sets).toEqual(['v2 by an agent', 'v1 edited']);
    // A text the editor only took from the parent is not an echo of typing either.
    rerender('v2 by an agent');
    expect(model.getValue()).toBe('v2 by an agent');
  });
});

describe('SourceEditor text size', () => {
  /** A device whose main pointer is a finger, or not; `turn` changes it while the editor is open. */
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

  it.each([
    ['markdown', 'on'],
    ['html', 'off'],
  ] as const)('keeps its options with a mouse (%s)', async (language, wordWrap) => {
    pointer(false);
    await open('# Notes', vi.fn(), language);
    const { BASE_OPTIONS } = await import('../Files/monaco/setup');
    expect(options).toEqual({ ...BASE_OPTIONS, ariaLabel: 'Source of Notes', readOnly: false, wordWrap, lineNumbersMinChars: 3 });
    expect(options).toMatchObject({ fontSize: 12.5, lineHeight: 20, folding: true, lineDecorationsWidth: 14 });
  });

  it('has 16px text by touch and changes nothing else, also when a trackpad comes and goes', async () => {
    const change = pointer(false);
    await open('# Notes');
    const mouse = options;
    change(true);
    expect(options).toEqual({ ...mouse, fontSize: 16, lineHeight: 24 });
    change(false);
    expect(options).toEqual(mouse);
    cleanup();
    change(true);
    await open('# Notes');
    expect(options).toEqual({ ...mouse, fontSize: 16, lineHeight: 24 });
  });
});
