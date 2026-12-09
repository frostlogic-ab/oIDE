// @vitest-environment jsdom
/** Design panel edits in the draft store: a reset that leaves nothing to save is not "unsaved edits". */
import { beforeEach, describe, expect, it } from 'vitest';
import type { PendingEdit } from './designEdits';
import { hasDesignEdits, useArtifactDrafts } from './draftStore';

const edit = (value: string, extra: Partial<PendingEdit> = {}): PendingEdit => ({ src: 'index.html:6', writable: true, selector: 'h2', page: 'index.html', kind: 'style', prop: 'font-size', value, section: 'text', ...extra });

beforeEach(() => useArtifactDrafts.getState().reset());

describe('draft store: Design panel edits', () => {
  it('has no edits to save once every changed field is reset, and has them again after Undo', () => {
    const s = useArtifactDrafts.getState();
    s.pushDesign('a', 3, { edits: [edit('32px')] });
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a')).toBe(true);
    s.pushDesign('a', 3, { edits: [edit('', { reset: true })] });
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a')).toBe(false);
    expect(useArtifactDrafts.getState().design.a?.steps).toHaveLength(2);
    s.undoDesign('a');
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a')).toBe(true);
  });

  it('steps of an older version that leave nothing to save start over on the new one; real edits keep their version', () => {
    const s = useArtifactDrafts.getState();
    s.pushDesign('a', 3, { edits: [edit('32px')] });
    s.pushDesign('a', 3, { edits: [edit('', { reset: true })] });
    s.pushDesign('a', 4, { edits: [edit('20px')] });
    expect(useArtifactDrafts.getState().design.a).toMatchObject({ baseVersion: 4, steps: [{ edits: [{ value: '20px' }] }] });
    s.pushDesign('a', 5, { edits: [edit('18px')] });
    expect(useArtifactDrafts.getState().design.a).toMatchObject({ baseVersion: 4 });
    expect(useArtifactDrafts.getState().design.a?.steps).toHaveLength(2);
  });
});
