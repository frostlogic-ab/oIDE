import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The orchestrator's circle is on every screen all day (OrchestratorOrb.tsx): its keyframes stay off layout and paint. */
describe('orchestrator keyframes (packages/ui/src/tokens.css)', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../packages/ui/src/tokens.css'), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...css.matchAll(/@keyframes (orch-[a-z]+) \{([\s\S]*?)\n {2}\}/g)].map((m) => ({ name: m[1]!, body: m[2]! }));

  it('change only transform and opacity', () => {
    expect(blocks.map((b) => b.name)).toEqual(['orch-pulse', 'orch-breathe', 'orch-spin', 'orch-tilt', 'orch-ripple']);
    for (const { name, body } of blocks) {
      const properties = [...body.matchAll(/([a-z-]+):/g)].map((m) => m[1]!);
      expect(properties.length, name).toBeGreaterThan(0);
      expect(properties.filter((p) => p !== 'transform' && p !== 'opacity'), name).toEqual([]);
    }
  });
});
