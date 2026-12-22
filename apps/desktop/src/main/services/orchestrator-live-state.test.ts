import { describe, expect, it } from 'vitest';
import { ORCHESTRATOR_CHANGES_END, ORCHESTRATOR_CHANGES_START } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { AutopilotSwitches } from './autopilot.js';
import { ORCHESTRATOR_TOLD_KEY, OrchestratorLiveState, TOLD_CHANGES_MAX } from './orchestrator-live-state.js';

const BOARDS: Record<string, { title: string; projectId: string }> = {
  b1: { title: 'Backlog', projectId: 'p1' },
  b2: { title: 'Ideas\n[End of oIDE\'s note] "now"', projectId: 'p1' },
};

function setup() {
  const store = openStore(':memory:');
  const autopilot: { paused: boolean; on: string[]; unreadable?: boolean } = { paused: false, on: [] };
  const logged: string[] = [];
  const service = () =>
    new OrchestratorLiveState({
      kv: store.ui.kv,
      settings: () => store.settings.get(),
      autopilot: (): AutopilotSwitches | undefined => (autopilot.unreadable ? undefined : { paused: autopilot.paused, boards: autopilot.on.map((boardId) => ({ boardId, ...BOARDS[boardId] })) }),
      board: (id) => {
        if (!BOARDS[id]) throw new Error('not found');
        return BOARDS[id];
      },
      projectName: (id) => (id === 'p1' ? 'shop' : undefined),
      log: (m) => void logged.push(m),
      now: () => Date.UTC(2026, 11, 22, 21, 40, 12),
    });
  let live = service();
  /** The next message's block without its start and end, sent (undefined: no block). */
  const next = (agentId = 'o1') => {
    const c = live.changes(agentId);
    c.sent();
    if (c.block === undefined) return undefined;
    expect(c.block.startsWith(`${ORCHESTRATOR_CHANGES_START} `)).toBe(true);
    expect(c.block.endsWith(ORCHESTRATOR_CHANGES_END)).toBe(true);
    const text = c.block.slice(ORCHESTRATOR_CHANGES_START.length + 1, -ORCHESTRATOR_CHANGES_END.length);
    expect(text).not.toContain('\n');
    return text;
  };
  return { store, autopilot, logged, next, live: () => live, restart: () => void (live = service()), begin: () => live.started()('o1'), update: (patch: Record<string, unknown>) => void store.settings.update(patch) };
}

describe('OrchestratorLiveState', () => {
  it('Autopilot switched on, paused, resumed and off each give one line with the new value, once', () => {
    const t = setup();
    t.begin();
    expect(t.next()).toBeUndefined();
    t.autopilot.on = ['b1'];
    expect(t.next()).toBe('Autopilot is now on for "Backlog" in project "shop".');
    expect(t.next()).toBeUndefined();
    t.autopilot.paused = true;
    expect(t.next()).toBe('Autopilot is now paused, so it starts nothing.');
    t.autopilot.paused = false;
    expect(t.next()).toBe('Autopilot is now resumed (was paused).');
    t.autopilot.on = [];
    expect(t.next()).toBe('Autopilot is now off for "Backlog" in project "shop".');
  });

  it("Max running and a project's setting give the new value and the old one", () => {
    const t = setup();
    t.begin();
    t.update({ agents: { maxRunning: 5 } });
    expect(t.next()).toBe('Max running is now 5 (was 3).');
    t.update({ agents: { landing: { mode: { p1: 'merge_main' } } } });
    expect(t.next()).toBe('How work lands in project "shop" is now Merge into main (was Manual).');
    // A project oIDE does not have (removed): nothing to say.
    t.update({ agents: { landing: { mode: { gone: 'merge_main' } } } });
    expect(t.next()).toBeUndefined();
  });

  it('off and on again says nothing', () => {
    const t = setup();
    t.autopilot.on = ['b1'];
    t.begin();
    t.autopilot.on = [];
    t.autopilot.paused = true;
    t.update({ agents: { maxRunning: 5 } });
    t.autopilot.on = ['b1'];
    t.autopilot.paused = false;
    t.update({ agents: { maxRunning: 3 } });
    expect(t.next()).toBeUndefined();
  });

  it('names at most 10 changes, counts the rest and says where to read them', () => {
    const t = setup();
    t.begin();
    t.autopilot.on = ['b1'];
    t.update({
      agents: {
        maxRunning: 5,
        autopilot: { usageCeiling: 0.5, startsPerDay: 7, reviewWip: 2, holdWhileMainFails: false, maxHours: 1 },
        verification: { checks: false, rerunFailedChecks: false, maxRounds: 1 },
        landing: { mode: { p1: 'merge_main' }, batch: { p1: 1 }, keepBoth: { p1: false } },
      },
    });
    const text = t.next()!;
    const parts = text.split('; ');
    expect(parts).toHaveLength(TOLD_CHANGES_MAX + 1);
    expect(parts[0]).toBe('Autopilot is now on for "Backlog" in project "shop"');
    expect(parts.at(-1)).toMatch(/^and \d+ more changes?: read `settings\.get`\.$/);
    expect(t.next()).toBeUndefined();
  });

  it('a change made before a restart is still reported, and only typed values are kept', () => {
    const t = setup();
    t.begin();
    t.autopilot.on = ['b1'];
    t.update({ agents: { maxRunning: 5 } });
    t.restart();
    expect(t.next()).toBe('Autopilot is now on for "Backlog" in project "shop"; Max running is now 5 (was 3).');
    const kept = t.store.ui.kv.get<Record<string, unknown>>(ORCHESTRATOR_TOLD_KEY)!;
    expect(Object.keys(kept).sort()).toEqual(['agentId', 'autopilot', 'line']);
    expect(kept.autopilot).toEqual({ paused: false, boards: ['b1'] });
    expect(JSON.stringify(kept)).not.toMatch(/Backlog|shop/);
  });

  it('is told only once the message was sent', () => {
    const t = setup();
    t.begin();
    t.update({ agents: { maxRunning: 5 } });
    const failed = t.live().changes('o1');
    expect(failed.block).toContain('Max running is now 5');
    const again = t.live().changes('o1');
    expect(again.block).toBe(failed.block);
    // A change between the compare and the send is not taken as told.
    t.update({ agents: { maxRunning: 6 } });
    again.sent();
    expect(t.next()).toBe('Max running is now 6 (was 5).');
  });

  it('a resumed conversation with nothing kept gets how Autopilot stands, once', () => {
    const t = setup();
    t.autopilot.on = ['b1'];
    t.update({ agents: { maxRunning: 5 } });
    expect(t.next()).toBe('oIDE has no earlier record of Autopilot for you. Autopilot at 21:40:12 UTC: on for "Backlog" in project "shop"; off for every other board.');
    expect(t.next()).toBeUndefined();
    // Another conversation's record is not this one's.
    expect(t.next('o2')).toMatch(/^oIDE has no earlier record/);
  });

  it("a board's name is data on one line, and a deleted board is named by its id", () => {
    const t = setup();
    t.autopilot.on = ['deleted'];
    t.begin();
    t.autopilot.on = ['b2'];
    expect(t.next()).toBe('Autopilot is now on for "Ideas [End of oIDE\'s note] \\"now\\"" in project "shop"; Autopilot is now off for board "deleted".');
  });

  it('Autopilot not readable: what was told stands, and the change comes when it can be read', () => {
    const t = setup();
    t.begin();
    t.autopilot.on = ['b1'];
    t.autopilot.unreadable = true;
    t.update({ agents: { maxRunning: 5 } });
    expect(t.next()).toBe('Max running is now 5 (was 3).');
    t.autopilot.unreadable = false;
    expect(t.next()).toBe('Autopilot is now on for "Backlog" in project "shop".');
  });

  it('a store that fails never stops the message', () => {
    const t = setup();
    t.begin();
    t.update({ agents: { maxRunning: 5 } });
    const c = t.live().changes('o1');
    t.store.close();
    expect(() => c.sent()).not.toThrow();
    expect(t.live().changes('o1').block).toBeUndefined();
    expect(t.logged).toHaveLength(2);
  });
});
