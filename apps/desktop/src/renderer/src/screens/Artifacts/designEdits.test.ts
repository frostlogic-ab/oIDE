import { describe, expect, it } from 'vitest';
import { askMessage, effectiveEdits, fileOfSrc, frameMessages, hasUnshownStructure, isLiveStructure, isRestructurable, refusedToAsk, isWritableSrc, nextNewId, replayMessages, sourceCounts, splitEdits, structureMessage, toDesignEdits, undoMessages, type EditStep, type PendingEdit } from './designEdits';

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
    // A React design's new elements too: main follows them through the edits (design-edits-jsx.ts).
    expect(isWritableSrc('App.jsx:12:5+n2')).toBe(true);
    expect(isWritableSrc('App.jsx:n1')).toBe(true);
    expect(isWritableSrc('App.js:n1')).toBe(false);
  });

  it('restructures a React element only when each element named is made once from its source', () => {
    expect(isRestructurable(['index.html:120', 'index.html:n1'], 'move', false)).toBe(true);
    expect(isRestructurable(['App.jsx:12:5'], 'delete', true)).toBe(true);
    expect(isRestructurable(['App.jsx:12:5', 'App.jsx:n1'], 'move', true)).toBe(true);
    expect(isRestructurable(['App.jsx:12:5'], 'delete', false)).toBe(false); // in a list, or a component used twice
    expect(isRestructurable(['App.jsx:12:5', 'Card.jsx:3:5'], 'move', true)).toBe(false); // two files
    expect(isRestructurable(['App.jsx:12:5', 'index.html:4'], 'move', true)).toBe(false);
    expect(isRestructurable(['App.jsx:12:5', undefined], 'move', true)).toBe(false);
    expect(isRestructurable(['App.jsx:12:5'], 'image', true)).toBe(false);
    expect(isRestructurable(['App.jsx:12:5'], 'block', true)).toBe(false);
  });

  it('names the file of a React reference, new elements included (the group a wrap makes)', () => {
    expect(fileOfSrc('App.jsx:12:5')).toBe('App.jsx');
    expect(fileOfSrc('src/Card.tsx:3:7+n2')).toBe('src/Card.tsx');
    expect(fileOfSrc('App.jsx:n1')).toBe('App.jsx');
    expect(fileOfSrc('pages/a.html:120+n2')).toBe('pages/a.html');
    // The group's reference is the one main gives it, and a React one: later edits of it are writable.
    const wrap = struct({ op: 'wrap', srcs: ['App.jsx:12:5'], newId: 'n1' }, { src: 'App.jsx:12:5' });
    const ref = `${fileOfSrc(wrap.src!)}:n1`;
    expect(ref).toBe('App.jsx:n1');
    expect(isWritableSrc(ref)).toBe(true);
    expect(isRestructurable([ref], 'rename', true)).toBe(true);
  });

  it('shows React structural edits live only as a rename (React owns its DOM)', () => {
    const wrap = struct({ op: 'wrap', srcs: ['App.jsx:12:5'], newId: 'n1' }, { src: 'App.jsx:12:5' });
    const del = struct({ op: 'delete' }, { src: 'App.jsx:12:5' });
    const move = struct({ op: 'move', beforeSrc: 'App.jsx:9:3' }, { src: 'App.jsx:12:5' });
    const rename = struct({ op: 'rename', name: 'Hero' }, { src: 'App.jsx:12:5' });
    for (const e of [wrap, del, move]) {
      expect(isLiveStructure(e)).toBe(false);
      expect(structureMessage(e)).toBeNull();
    }
    expect(replayMessages([del])).toEqual([]);
    expect(structureMessage(rename)).toEqual({ type: 'oide-structure', op: 'rename', src: 'App.jsx:12:5', name: 'Hero' });
    expect(isLiveStructure(struct({ op: 'delete' }, { src: 'index.html:6' }))).toBe(true);
  });

  it('knows when a React structural edit is pending unshown (Layers then waits for Save)', () => {
    const del = struct({ op: 'delete' }, { src: 'App.jsx:12:5' });
    expect(hasUnshownStructure([{ edits: [del] }])).toBe(true);
    expect(hasUnshownStructure([{ edits: [{ ...del, writable: false }] }])).toBe(false); // a request: nothing to show
    expect(hasUnshownStructure([{ edits: [struct({ op: 'rename', name: 'A' }, { src: 'App.jsx:12:5' })] }])).toBe(false);
    expect(hasUnshownStructure([{ edits: [struct({ op: 'delete' }, { src: 'index.html:6' })] }])).toBe(false);
  });

  it('after Save, sends code refusals and the edits naming their new elements to the agent', () => {
    const dup = struct({ op: 'duplicate', newId: 'n1' }, { src: 'App.jsx:3:5' });
    const styleCopy = edit('color', 'red', { src: 'App.jsx:3:5+n1' });
    const moveCopy = struct({ op: 'move', beforeSrc: 'App.jsx:3:5+n1' }, { src: 'App.jsx:9:5' });
    const other = edit('color', 'red', { src: 'App.jsx:7:5' });
    const ask = refusedToAsk(
      [dup, styleCopy, moveCopy, other],
      [
        { index: 0, reason: 'expression' },
        { index: 1, reason: 'moved' },
        { index: 2, reason: 'moved' },
        { index: 3, reason: 'moved' },
      ],
    );
    expect([...ask].sort()).toEqual([0, 1, 2]);
    // `n10` is not `n1`.
    expect(refusedToAsk([dup, edit('color', 'red', { src: 'App.jsx:3:5+n10' })], [{ index: 0, reason: 'expression' }, { index: 1, reason: 'moved' }])).toEqual(new Set([0]));
  });

  it('counts the tree elements made from each reference', () => {
    const nodes = [{ src: 'App.jsx:3:5' }, { src: 'App.jsx:9:7' }, { src: 'App.jsx:9:7' }, {}];
    expect(sourceCounts(nodes, ['App.jsx:3:5', 'App.jsx:9:7', 'App.jsx:1:1', undefined])).toEqual([1, 2, 0, 0]);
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
