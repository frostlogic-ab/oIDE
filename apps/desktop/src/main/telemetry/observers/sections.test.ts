import { describe, expect, it } from 'vitest';
import { buildDispatch, duplicateNames, OBSERVER_SECTIONS } from './sections.js';
import type { ObserverSection } from './state.js';

describe('observer sections', () => {
  it('no command name is handled by two sections', () => {
    expect(duplicateNames(OBSERVER_SECTIONS, 'commands')).toEqual([]);
  });

  it('no refused command name is handled by two sections', () => {
    expect(duplicateNames(OBSERVER_SECTIONS, 'failures')).toEqual([]);
  });

  it('section names are unique', () => {
    const names = OBSERVER_SECTIONS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('a name two sections register is reported with both sections', () => {
    const a: ObserverSection = { name: 'a', commands: { 'agents.compact': () => {} } };
    const b: ObserverSection = { name: 'b', commands: { 'agents.compact': () => {}, 'agents.remove': () => {} } };
    expect(duplicateNames([a, b], 'commands')).toEqual([{ name: 'agents.compact', sections: ['a', 'b'] }]);
  });

  it('dispatch looks commands up over every section, and runs every watcher of an emitted event in order', () => {
    const order: string[] = [];
    const a: ObserverSection = { name: 'a', commands: { 'agents.compact': () => order.push('a') }, emitted: { 'agents.summary': () => order.push('a:summary') } };
    const b: ObserverSection = { name: 'b', commands: { 'agents.remove': () => order.push('b') }, emitted: { 'agents.summary': () => order.push('b:summary') } };
    const d = buildDispatch([a, b]);
    expect([...d.commands.keys()]).toEqual(['agents.compact', 'agents.remove']);
    expect(d.emitted.get('agents.summary')).toHaveLength(2);
    for (const h of d.emitted.get('agents.summary')!) h({} as never, {}, 'agents.summary');
    expect(order).toEqual(['a:summary', 'b:summary']);
  });
});
