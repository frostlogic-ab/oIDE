import { describe, expect, it } from 'vitest';
import { askMessage, effectiveEdits, frameMessages, isWritableSrc, splitEdits, toDesignEdits, undoMessages, type EditStep, type PendingEdit } from './designEdits';

const edit = (prop: string, value: string, extra: Partial<PendingEdit> = {}): PendingEdit => ({ src: 'index.html:6', writable: true, selector: 'main > h2', page: 'index.html', kind: 'style', prop, value, section: 'text', ...extra });

describe('design edits (Design panel)', () => {
  it('only an HTML page reference is written by main', () => {
    expect(isWritableSrc('index.html:120')).toBe(true);
    expect(isWritableSrc('pages/a b.html:0')).toBe(true);
    expect(isWritableSrc('App.jsx:12:5')).toBe(false);
    expect(isWritableSrc(undefined)).toBe(false);
  });

  it('keeps the last value of each property, and undo goes back to the one before (or the page)', () => {
    const steps: EditStep[] = [{ edits: [edit('font-size', '20px')] }, { edits: [edit('font-size', '32px'), edit('color', '#000')] }];
    expect(effectiveEdits(steps).map((e) => e.value)).toEqual(['32px', '#000']);
    expect(undoMessages(steps.slice(0, 1), steps[1]!)).toEqual([{ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '20px' }, { prop: 'color', value: null }] }]);
  });

  it('splits what Save writes from requests for the agent, and drops values main would refuse', () => {
    const steps: EditStep[] = [{ edits: [edit('font-size', '32px'), edit('color', 'red', { src: undefined, writable: false }), edit('color', 'url(x)')] }];
    const { save, ask } = splitEdits(steps);
    expect(toDesignEdits(save)).toEqual([{ kind: 'style', src: 'index.html:6', prop: 'font-size', value: '32px' }]);
    expect(ask).toHaveLength(1);
  });

  it('sends one frame message per element, only for the page shown; an empty value removes', () => {
    const values = [edit('gap', ''), edit('color', 'red', { src: undefined, page: 'about.html' })].map((e) => ({ edit: e, value: e.value }));
    expect(frameMessages(values, 'index.html')).toEqual([{ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'gap', value: null }] }]);
  });

  it('words the request for the agent one line per element', () => {
    expect(askMessage([edit('font-size', '32px'), edit('color', '#1E2430'), edit('text', 'Hi', { kind: 'text', selector: 'p', page: '' })], 'index.html')).toBe(
      'On index.html › `main > h2`: set font-size 32px, color #1E2430\nOn index.html › `p`: set the text to "Hi"',
    );
  });
});
