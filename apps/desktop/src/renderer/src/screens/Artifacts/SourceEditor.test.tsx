// @vitest-environment jsdom
/**
 * SourceEditor's sync between its `value` prop and the Monaco model. Monaco is a light stub (jsdom
 * has no layout); the point is which `value`s go back into the model: a text the editor reported
 * itself is an echo and stays out, even when a key has moved the model on since (the macOS E2E lost
 * "with **jitter**." that way); a text from elsewhere (another version loaded) replaces the model.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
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
vi.mock('../Files/monaco/setup', () => ({
  BASE_OPTIONS: {},
  monaco: {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { KeyS: 49 },
    editor: {
      createModel: (text: string) => {
        const m = new FakeModel(text);
        models.push(m);
        return m;
      },
      create: (_host: HTMLElement, opts: { model: FakeModel }) => ({
        addCommand: () => {},
        getModel: () => opts.model,
        updateOptions: () => {},
        dispose: () => {},
      }),
    },
  },
}));

afterEach(() => {
  cleanup();
  models.length = 0;
});

async function open(value: string, onChange = vi.fn()) {
  const props = { language: 'markdown' as const, label: 'Source of Notes', onChange, onSave: () => {} };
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
