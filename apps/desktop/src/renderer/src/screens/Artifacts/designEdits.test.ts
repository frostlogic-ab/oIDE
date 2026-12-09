import { describe, expect, it } from 'vitest';
import { askMessage, editGroups, editWords, effectiveEdits, frameMessages, isWritableSrc, nextNewId, replayMessages, splitEdits, structureMessage, toDesignEdits, undoMessages, withoutEdit, withoutSent, type EditStep, type PendingEdit } from './designEdits';
import { draftIdsKey, hasDesignEdits, useArtifactDrafts } from './draftStore';

const edit = (prop: string, value: string, extra: Partial<PendingEdit> = {}): PendingEdit => ({ src: 'index.html:6', writable: true, selector: 'main > h2', page: 'index.html', kind: 'style', prop, value, section: 'text', ...extra });

describe('design edits (Design panel)', () => {
  it('HTML page and React references are written by main', () => {
    expect(isWritableSrc('index.html:120')).toBe(true);
    expect(isWritableSrc('pages/a b.html:0')).toBe(true);
    expect(isWritableSrc('App.jsx:12:5')).toBe(true);
    expect(isWritableSrc('src/Card.tsx:3:7')).toBe(true);
    expect(isWritableSrc('App.jsx:12')).toBe(false);
    expect(isWritableSrc(undefined)).toBe(false);
  });

  it('class edits: one per class, shown in the frame, sent to main and worded for the agent', () => {
    const add = edit('md:text-xl', 'add', { kind: 'class', src: 'App.jsx:4:7', section: 'classes' });
    const remove = edit('font-bold', 'remove', { kind: 'class', src: 'App.jsx:4:7', section: 'classes' });
    const steps: EditStep[] = [{ edits: [add] }, { edits: [remove] }, { edits: [{ ...add, value: 'remove' }] }];
    expect(effectiveEdits(steps).map((e) => `${e.value} ${e.prop}`)).toEqual(['remove md:text-xl', 'remove font-bold']);
    expect(toDesignEdits([add, remove, edit('a"b', 'add', { kind: 'class' })])).toEqual([
      { kind: 'class', src: 'App.jsx:4:7', prop: 'add', value: 'md:text-xl' },
      { kind: 'class', src: 'App.jsx:4:7', prop: 'remove', value: 'font-bold' },
    ]);
    expect(frameMessages([{ edit: add, value: 'add' }, { edit: remove, value: null }])).toEqual([
      { type: 'oide-apply-style', src: 'App.jsx:4:7', styles: [], classes: [{ name: 'md:text-xl', on: true }, { name: 'font-bold', on: null }] },
    ]);
    expect(askMessage([add, remove], 'App.jsx')).toBe('On index.html › `main > h2`: add the class `md:text-xl`, remove the class `font-bold`');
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

describe('design edits: structure (Layers panel)', () => {
  const struct = (structure: NonNullable<PendingEdit['structure']>, extra: Partial<PendingEdit> = {}): PendingEdit =>
    edit(structure.op, '', { kind: 'structure', section: 'layers', structure, ...extra });

  it('takes new elements as writable references', () => {
    expect(isWritableSrc('index.html:n3')).toBe(true);
    expect(isWritableSrc('index.html:120+n2+n5')).toBe(true);
    expect(isWritableSrc('App.jsx:12:5+n2')).toBe(false);
  });

  it('keeps structural edits in order, collapsing property edits only between them', () => {
    const steps: EditStep[] = [
      { edits: [edit('color', 'red')] },
      { edits: [struct({ op: 'duplicate', newId: 'n1' })] },
      { edits: [edit('color', 'blue')] },
      { edits: [edit('color', 'green')] },
    ];
    expect(effectiveEdits(steps).map((e) => `${e.prop}:${e.value}`)).toEqual(['color:red', 'duplicate:', 'color:green']);
    expect(nextNewId(steps)).toBe('n2');
    expect(toDesignEdits(effectiveEdits(steps))).toEqual([
      { kind: 'style', src: 'index.html:6', prop: 'color', value: 'red' },
      { kind: 'duplicate', src: 'index.html:6', newId: 'n1' },
      { kind: 'style', src: 'index.html:6', prop: 'color', value: 'green' },
    ]);
    // The frame plays them back in the same order.
    expect(replayMessages(effectiveEdits(steps))).toEqual([
      { type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'color', value: 'red' }] },
      { type: 'oide-structure', op: 'duplicate', src: 'index.html:6', newId: 'n1' },
      { type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'color', value: 'green' }] },
    ]);
  });

  it('a group (wrap) names its div in the file of its element; requests word the change', () => {
    expect(structureMessage(struct({ op: 'wrap', srcs: ['pages/a.html:12'], newId: 'n4' }, { src: 'pages/a.html:12' }))).toEqual({ type: 'oide-structure', op: 'wrap', srcs: ['pages/a.html:12'], ref: 'pages/a.html:n4' });
    const ask = [struct({ op: 'move', beforeSrc: '' }, { writable: false, src: undefined, detail: 'before the section "hero"' }), struct({ op: 'delete' }, { writable: false, src: undefined })];
    expect(askMessage(ask, 'index.html')).toBe('On index.html › `main > h2`: move it before the section "hero", delete it');
  });
});

describe('design edits: the pending list', () => {
  it('groups the edits by element, in the words of the agent request, with the source to select it by', () => {
    const edits = [edit('font-size', '32px'), edit('text', 'Hi', { kind: 'text', src: undefined, writable: false, selector: 'main > p' }), edit('color', '#000')];
    const groups = editGroups(edits, 'index.html');
    expect(groups.map((g) => [g.page, g.selector, g.src, g.edits.map(editWords)])).toEqual([
      ['index.html', 'main > h2', 'index.html:6', ['font-size 32px', 'color #000']],
      ['index.html', 'main > p', undefined, ['set the text to "Hi"']],
    ]);
    // A page the frame reported none for is the entry.
    expect(editGroups([edit('color', '#000', { page: '' })], 'about.html')[0]!.page).toBe('about.html');
  });

  it('× takes a property back with its earlier values, and an element made with the edits of it', () => {
    const first = edit('font-size', '20px');
    const steps: EditStep[] = [{ edits: [first] }, { edits: [edit('font-size', '32px'), edit('color', '#000')] }];
    const { steps: left, removed } = withoutEdit(steps, effectiveEdits(steps)[0]!);
    expect(removed.map((e) => e.value)).toEqual(['20px', '32px']);
    expect(effectiveEdits(left).map((e) => `${e.prop} ${e.value}`)).toEqual(['color #000']);

    const insert: PendingEdit = edit('insert', '', { kind: 'structure', section: 'insert', structure: { op: 'insert', newId: 'n1', what: 'text', html: '<p>Text</p>', intoSrc: 'index.html:6' } });
    const onNew = edit('color', 'red', { src: 'index.html:n1' });
    const onOther = edit('color', 'blue', { src: 'index.html:n10' });
    const out = withoutEdit([{ edits: [insert] }, { edits: [onNew, onOther] }], insert);
    expect(out.removed).toEqual([insert, onNew]);
    expect(out.steps).toEqual([{ edits: [onOther] }]);
  });
});

describe('draft store: variable edits', () => {
  it('count as unsaved Design panel edits (the close check, Keep as draft, the grid badge)', () => {
    const store = useArtifactDrafts.getState();
    store.reset();
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a')).toBe(false);
    store.setDesignVars('a', { baseVersion: 3, edits: { '--accent': '#FF0000' } });
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a')).toBe(true);
    expect(draftIdsKey(useArtifactDrafts.getState())).toBe('a');
    // No edits left: gone.
    store.setDesignVars('a', { baseVersion: 3, edits: {} });
    expect(useArtifactDrafts.getState().designVars).toEqual({});
    store.setDesignVars('b', { baseVersion: 1, edits: { '--x': '1px' } });
    store.prune(new Set(['a']));
    expect(useArtifactDrafts.getState().designVars).toEqual({});
  });
});

describe('design edits: Ask the agent', () => {
  it('takes out only the requests sent, with their earlier values; one set after them stays', () => {
    const req = (prop: string, value: string) => edit(prop, value, { src: undefined, writable: false });
    const early = req('font-size', '20px');
    const sent = req('font-size', '32px');
    const later = req('font-size', '40px');
    const other = req('color', '#000');
    const save = edit('line-height', '1.5');
    const left = withoutSent([{ edits: [early, save] }, { edits: [sent] }, { edits: [other, later] }], [sent]);
    expect(left).toEqual([{ edits: [save] }, { edits: [other, later] }]);
  });
});
