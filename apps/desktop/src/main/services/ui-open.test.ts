import { describe, expect, it } from 'vitest';
import { UiOpenInput, type UiOpenOutcome, type UiOpenRequest, type UiOpenTarget } from '@oide/protocol';
import { uiOpen, type UiOpenDeps } from './ui-open.js';

/** Main's half of `ui_open` (ADR 0059): every id checked against live state, then the window the user used last. */
function setup(opts: { window?: boolean; refuse?: () => string | undefined } = {}) {
  const shown: UiOpenRequest[] = [];
  const tracked: Array<[UiOpenTarget, UiOpenOutcome]> = [];
  const agents: Record<string, ReturnType<UiOpenDeps['agent']>> = {
    'agt-1': {},
    'agt-art': { artifactId: 'art-1' },
    'agt-video': { artifactId: 'art-1', purpose: 'video-export' },
    'agt-orch': { kind: 'orchestrator' },
  };
  const deps: UiOpenDeps = {
    agent: (id) => agents[id],
    artifactExists: (id) => id === 'art-1' || id === 'board-1',
    boardCards: async (id) => (id === 'board-1' ? ['c_1', 'c_2'] : undefined),
    projectExists: (id) => id === 'p1',
    show: (r) => {
      if (opts.window === false) return false;
      shown.push(r);
      return true;
    },
    track: (target, outcome) => void tracked.push([target, outcome]),
    ...(opts.refuse ? { refuse: opts.refuse } : {}),
  };
  // Through the schema, as the MCP server hands it on.
  const open = (input: unknown) => uiOpen(deps, UiOpenInput.parse(input));
  return { open, shown, tracked };
}

describe('ui_open in main', () => {
  it('routes each target to the window', async () => {
    const { open, shown, tracked } = setup();
    for (const input of [
      { target: 'screen', id: 'wall' },
      { target: 'artifact', id: 'art-1' },
      { target: 'card', id: 'c_2', boardId: 'board-1' },
      { target: 'agent', id: 'agt-1' },
      { target: 'agent', id: 'agt-art' },
      { target: 'agent', id: 'agt-video' },
      { target: 'settings', section: 'privacy' },
      { target: 'settings', anchor: 'checks', projectId: 'p1' },
      { target: 'settings', anchor: 'verify' },
    ]) {
      expect(await open(input), JSON.stringify(input)).toEqual({ ok: true });
    }
    expect(shown).toEqual([
      { to: 'screen', screen: 'wall' },
      { to: 'artifact', artifactId: 'art-1' },
      { to: 'artifact', artifactId: 'board-1', cardId: 'c_2' },
      { to: 'agent', agentId: 'agt-1' },
      // An artifact agent opens in its artifact's Agent panel; a video export session is a Wall session (Focus).
      { to: 'agent', agentId: 'agt-art', artifactId: 'art-1' },
      { to: 'agent', agentId: 'agt-video' },
      { to: 'settings', section: 'privacy' },
      // The section follows the block when only the block is named.
      { to: 'settings', section: 'projects', anchor: 'checks', projectId: 'p1' },
      { to: 'settings', section: 'agents', anchor: 'verify' },
    ]);
    expect(tracked.every(([, outcome]) => outcome === 'opened')).toBe(true);
  });

  it('refuses an unknown id with a reason and shows nothing', async () => {
    const { open, shown, tracked } = setup();
    const cases: Array<[unknown, RegExp]> = [
      [{ target: 'artifact', id: 'art-404' }, /No artifact with that id/],
      [{ target: 'card', id: 'c_1', boardId: 'board-404' }, /No board with that id/],
      [{ target: 'card', id: 'c_404', boardId: 'board-1' }, /no card with that id/],
      [{ target: 'agent', id: 'agt-404' }, /No live agent with that id/],
      [{ target: 'agent', id: 'agt-orch' }, /orchestrator has no screen/],
      [{ target: 'settings', anchor: 'checks', projectId: 'p-404' }, /No open project/],
      [{ target: 'settings', anchor: 'checks' }, /per project: give projectId/],
      [{ target: 'settings', section: 'privacy', anchor: 'verify' }, /in the agents section, not privacy/],
    ];
    for (const [input, reason] of cases) {
      const out = await open(input);
      expect(out.ok, JSON.stringify(input)).toBe(false);
      expect(out.ok ? '' : out.reason).toMatch(reason);
    }
    expect(shown).toEqual([]);
    expect(tracked.map(([, o]) => o)).toEqual(cases.map(() => 'refused'));
  });

  it('refuses when no window is open', async () => {
    const { open, tracked } = setup({ window: false });
    expect(await open({ target: 'screen', id: 'wall' })).toEqual({ ok: false, reason: 'No oIDE window is open to show it in.' });
    expect(tracked).toEqual([['screen', 'no-window']]);
  });

  it('background mode (or a paused drive) keeps the window where it is', async () => {
    const { open, shown, tracked } = setup({ refuse: () => 'You work in the background for this request.' });
    expect(await open({ target: 'card', id: 'c_1', boardId: 'board-1' })).toEqual({ ok: false, reason: 'You work in the background for this request.' });
    expect(shown).toEqual([]);
    expect(tracked).toEqual([['card', 'refused']]);
  });
});
