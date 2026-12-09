import { describe, expect, it } from 'vitest';
import { defaultBoard, type KanbanBoard } from '@oide/protocol';
import { defaultDesignSince, sinceChoice, sinceCounts, sinceOptions, type SinceDesign } from './designSince';

const design = (over: Partial<SinceDesign> = {}): SinceDesign => ({
  id: 'd1',
  title: 'Checkout',
  version: 5,
  // v2..v5 kept (v1 pruned), v<n> saved at n * 100.
  versions: [2, 3, 4, 5].map((version) => ({ version, ts: version * 100, author: 'user' })),
  planned: null,
  ...over,
});
const board = (cards: { createdAt: number; designs?: string[] }[]): KanbanBoard => {
  const b = defaultBoard();
  return { ...b, cards: cards.map((c, i) => ({ id: `c${i}`, title: `Card ${i}`, column: b.columns[0]!.id, props: {}, body: '', comments: [], agents: [], updatedAt: c.createdAt, ...c })) };
};

describe('defaultDesignSince', () => {
  it('takes the recorded plan first, else the cards, else nothing', () => {
    const cards = board([{ createdAt: 350, designs: ['d1'] }]);
    expect(defaultDesignSince(design({ planned: { version: 4, boardId: 'b', at: 9 } }), cards)).toEqual({ version: 4, source: 'planned', at: 9 });
    expect(defaultDesignSince(design(), cards)).toEqual({ version: 3, source: 'cards', at: 350 });
    expect(defaultDesignSince(design(), board([{ createdAt: 350 }]))).toEqual({ version: null, source: 'none' });
    expect(defaultDesignSince(design(), null)).toEqual({ version: null, source: 'none' });
  });

  it('skips a recorded version that is no longer kept, and cards older than every kept version', () => {
    expect(defaultDesignSince(design({ planned: { version: 1, boardId: 'b', at: 9 } }), board([{ createdAt: 450, designs: ['d1'] }]))).toMatchObject({ version: 4, source: 'cards' });
    expect(defaultDesignSince(design(), board([{ createdAt: 50, designs: ['d1'] }]))).toEqual({ version: null, source: 'none' });
  });

  it('uses the newest card linking the design', () => {
    const cards = board([
      { createdAt: 250, designs: ['d1'] },
      { createdAt: 480, designs: ['d1', 'd2'] },
      { createdAt: 999, designs: ['d2'] },
    ]);
    expect(defaultDesignSince(design(), cards)).toMatchObject({ version: 4, at: 480 });
  });
});

describe('sinceOptions', () => {
  it('lists Nothing and the earlier versions newest first; the current one only as the default', () => {
    const d = design();
    expect(sinceOptions(d, { version: null, source: 'none' }).map((o) => o.value)).toEqual(['nothing', '4', '3', '2']);
    const same = sinceOptions(d, { version: 5, source: 'planned', at: 500 });
    expect(same.map((o) => o.value)).toEqual(['nothing', '5', '4', '3', '2']);
    expect(same[1]!.label).toMatch(/^v5 · .+ \(last planned .+\)$/);
  });
});

describe('sinceCounts and sinceChoice', () => {
  it('counts in words', () => {
    expect(sinceCounts({ versions: 1, files: 1 })).toBe('1 version, 1 file changed');
    expect(sinceCounts({ versions: 6, files: 4 })).toBe('6 versions, 4 files changed');
  });

  it('names the default kept or what was picked instead', () => {
    expect(sinceChoice({ version: 3, source: 'planned' }, 3)).toBe('last_planned');
    expect(sinceChoice({ version: 3, source: 'cards' }, 3)).toBe('cards');
    expect(sinceChoice({ version: null, source: 'none' }, null)).toBe('first_build');
    expect(sinceChoice({ version: 3, source: 'planned' }, 2)).toBe('picked_version');
    expect(sinceChoice({ version: 3, source: 'planned' }, null)).toBe('picked_whole');
  });
});
