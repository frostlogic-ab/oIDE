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
    // board-loose belongs to no project.
    boardHasProject: (id) => id === 'board-1',
    boardCards: async (id) => (id === 'board-1' ? ['c_1', 'c_2'] : id === 'board-loose' ? [] : undefined),
    projectExists: (id) => id === 'p1' || id === 'p2',
    // Past runs: agt-run (Autopilot's) and agt-hand (started by hand) in the last 7 days, agt-old only within 30 days.
    autopilotRun: (id, range) =>
      id === 'agt-run' ? { projectId: 'p1', startedBy: 'autopilot' } : id === 'agt-hand' ? { projectId: 'p1', startedBy: 'hand' } : id === 'agt-old' && range !== '7d' ? { projectId: 'p1', startedBy: 'autopilot' } : undefined,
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
  it("opens a board's Autopilot readiness panel, and refuses what is no board of a project", async () => {
    const { open, shown, tracked } = setup();
    expect(await open({ target: 'readiness', id: 'board-1' })).toEqual({ ok: true });
    expect(shown).toEqual([{ to: 'artifact', artifactId: 'board-1', readiness: true }]);
    expect(await open({ target: 'readiness', id: 'art-1' })).toMatchObject({ ok: false, reason: expect.stringMatching(/No board with that id/) });
    expect(await open({ target: 'readiness', id: 'board-loose' })).toMatchObject({ ok: false, reason: expect.stringMatching(/belongs to no project/) });
    expect(shown).toHaveLength(1);
    expect(tracked).toEqual([['readiness', 'opened'], ['readiness', 'refused'], ['readiness', 'refused']]);
    expect(UiOpenInput.safeParse({ target: 'readiness' }).success).toBe(false);
  });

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

  it('opens the setup screen and Settings › Setup, which is not the anchor of a project’s setup command', async () => {
    const { open, shown } = setup();
    expect(await open({ target: 'screen', id: 'setup' })).toEqual({ ok: true });
    expect(await open({ target: 'settings', section: 'first-run' })).toEqual({ ok: true });
    expect(await open({ target: 'settings', anchor: 'setup', projectId: 'p1' })).toEqual({ ok: true });
    expect(await open({ target: 'settings', section: 'first-run', anchor: 'setup', projectId: 'p1' })).toMatchObject({ ok: false, reason: expect.stringMatching(/in the projects section, not first-run/) });
    expect(shown).toEqual([
      { to: 'screen', screen: 'setup' },
      { to: 'settings', section: 'first-run' },
      { to: 'settings', section: 'projects', anchor: 'setup', projectId: 'p1' },
    ]);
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

describe('ui_open on the Autopilot screen', () => {
  it('opens a stage over a range: { node: review, range: 30d } selects Review over 30 days', async () => {
    const { open, shown, tracked } = setup();
    expect(await open({ target: 'autopilot', node: 'review', range: '30d' })).toEqual({ ok: true });
    expect(await open({ target: 'autopilot', edge: 'checks-build', projectId: 'p1' })).toEqual({ ok: true });
    expect(await open({ target: 'autopilot', tab: 'runs' })).toEqual({ ok: true });
    expect(shown).toEqual([
      { to: 'autopilot', node: 'review', range: '30d' },
      // projectId switches the window's scope (the window does it, with the screen's own route params).
      { to: 'autopilot', projectId: 'p1', edge: 'checks-build' },
      { to: 'autopilot', tab: 'runs' },
    ]);
    expect(tracked.every(([t, o]) => t === 'autopilot' && o === 'opened')).toBe(true);
  });

  it('a runId opens the Runs tab on that run, in its project; one someone else started among anyone’s runs', async () => {
    const { open, shown } = setup();
    expect(await open({ target: 'autopilot', runId: 'agt-run' })).toEqual({ ok: true });
    expect(await open({ target: 'autopilot', runId: 'agt-hand', node: 'build' })).toEqual({ ok: true });
    expect(await open({ target: 'autopilot', runId: 'agt-old', range: '30d', projectId: 'p1' })).toEqual({ ok: true });
    expect(shown).toEqual([
      { to: 'autopilot', projectId: 'p1', runId: 'agt-run', tab: 'runs' },
      { to: 'autopilot', projectId: 'p1', node: 'build', runId: 'agt-hand', tab: 'runs', by: 'any' },
      { to: 'autopilot', projectId: 'p1', runId: 'agt-old', range: '30d', tab: 'runs' },
    ]);
  });

  it('refuses an unknown stage, project or run id with a reason, and shows nothing', async () => {
    const raw = setup();
    // An unknown stage fails the schema (the MCP server answers its reason).
    expect(UiOpenInput.safeParse({ target: 'autopilot', node: 'deploy' }).success).toBe(false);
    expect(UiOpenInput.safeParse({ target: 'autopilot', edge: 'landing-build' }).success).toBe(false);
    for (const [input, reason] of [
      [{ target: 'autopilot', projectId: 'p-gone' }, /No open project/],
      [{ target: 'autopilot', runId: 'agt-nope' }, /No run on the Autopilot line with that id in the range 7d/],
      [{ target: 'autopilot', runId: 'agt-old' }, /pass a longer range/],
      [{ target: 'autopilot', runId: 'agt-run', projectId: 'p2' }, /another project/],
      [{ target: 'autopilot', runId: 'agt-run', tab: 'overview' }, /Runs tab/],
      [{ target: 'autopilot', node: 'review', edge: 'checks-build' }, /not both/],
    ] as const) {
      const r = await raw.open(input);
      expect(r.ok, JSON.stringify(input)).toBe(false);
      expect(r.ok ? '' : r.reason).toMatch(reason);
    }
    expect(raw.shown).toEqual([]);
    expect(raw.tracked.every(([, o]) => o === 'refused')).toBe(true);
  });
});
