import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cardContentHash, Commands, resolveRoles, type CommandName, type IpcResult, type DriveNotice, type OrchestratorEvent, type OrchestratorPresentation, type UiOpenRequest } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { registerArtifactHandlers } from '../handlers/artifacts.js';
import { registerGitHandlers } from '../handlers/git.js';
import { registerAutopilotHandlers } from '../handlers/autopilot.js';
import { registerSettingsHandlers } from '../handlers/settings.js';
import { IpcError, IpcRouter, ORCHESTRATOR_SENDER } from '../ipc/router.js';
import { AllowedRoots } from '../security/roots.js';
import { PreviewDrafts } from './artifact-preview.js';
import type { Services } from './index.js';
import { ConfirmationService } from './orchestrator-approvals.js';
import { bundledCommandDocs, NOT_ASKED_INVOKE_REFUSAL, NOT_ASKED_PAUSE_REFUSAL, OrchestratorCommandsService } from './orchestrator-commands.js';
import { OrchestratorDriveService, PICKER_WINDOW_TAKEN_REFUSAL, WINDOW_TAKEN_UI_OPEN_REASON } from './orchestrator-drive.js';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const ORCH = { agentId: 'agt-orch' };
const OTHER = { agentId: 'agt-builder' };
/** The agents the countdown can name. */
const AGENT_TITLES: Record<string, string> = { 'agt-verified': 'Fix login' };
const windowMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/**
 * The orchestrator's `oide_invoke` through the real router and the real settings, artifacts and git handlers (the
 * window's own), with the real store and artifact store; git is a stand-in that records merges. The countdown is the
 * real ConfirmationService: tests answer its pill (Cancel / Now) the way the person would.
 */
function setup(opts: { presentation?: OrchestratorPresentation; window?: boolean; saveDialog?: boolean } = {}) {
  const db = openStore(':memory:');
  const project = db.projects.open(tempDir('oide-orch-repo-'), { name: 'oide' });
  const sent: Array<{ event: string; payload: unknown }> = [];
  // As in core: a change in the artifact store reaches every window as `artifacts.changed`.
  const artifacts = new ArtifactStore({
    db: db.database,
    appDataDir: tempDir('oide-orch-app-'),
    projectPath: (id) => db.projects.pathOf(id),
    approvals: db.boardApprovals,
    onChange: (id, info) => void sent.push({ event: 'artifacts.changed', payload: { ...(id ? { id } : {}), ...(info?.change ? { change: info.change } : {}) } }),
  });
  const merged: string[] = [];
  const s = {
    store: db,
    artifacts,
    previewDrafts: new PreviewDrafts(),
    platform: {},
    thumbnails: { forget: async () => {} },
    agents: { list: () => [], supervisor: { get: () => undefined }, noteCardStarted: () => {} },
    cardChanges: { noteUserEdit: () => {} },
    projects: {
      get: (id: string) => db.projects.get(id),
      require: (id: string) => {
        const p = db.projects.get(id);
        if (!p) throw new IpcError(`Unknown project ${id}`, 'not_found');
        return p;
      },
    },
    // A verified branch merges cleanly into main: the fake git records it.
    git: {
      mergeLocal: async (agentId: string) => {
        merged.push(agentId);
        return { ok: true, conflicts: [] };
      },
    },
  } as unknown as Services;
  const ctx = { roots: new AllowedRoots(), log: { debug() {}, warn() {}, error() {} }, emit: (event: string, payload: unknown) => void sent.push({ event, payload }) } as unknown as MainContext;
  const router = new IpcRouter();
  registerSettingsHandlers(router, s, ctx);
  registerArtifactHandlers(router, s, ctx);
  registerGitHandlers(router, s, ctx);
  // Past runs on the Autopilot line (autopilot.runs reads only the store).
  registerAutopilotHandlers(router, s, ctx);

  const pills: Extract<OrchestratorEvent, { kind: 'confirm' }>[] = [];
  const confirmations = new ConfirmationService({
    emit: (e) => {
      if (e.kind === 'confirm') pills.push(e);
    },
    seconds: () => 15,
    hasWindow: () => opts.window ?? true,
    bypass: () => db.settings.get().orchestrator.bypassApprovals,
  });
  const tracked: Array<{ command: CommandName; ok: boolean; mode?: OrchestratorPresentation }> = [];
  // Drive or background (with `presentation`): the window's routes, highlights and the orchestrator's notices recorded.
  const routes: UiOpenRequest[] = [];
  const driveEvents: OrchestratorEvent[] = [];
  const notices: DriveNotice[] = [];
  const waits: number[] = [];
  let interrupted = 0;
  // What the person does while the window rests on a route (or a pulse), once.
  let resting: (() => void) | undefined;
  const drive = opts.presentation
    ? new OrchestratorDriveService({
        settings: () => ({ presentation: opts.presentation!, driveSpeed: 'fast' }),
        show: (r) => {
          routes.push(r);
          return true;
        },
        focus: () => {},
        emit: (e) => void driveEvents.push(e),
        notify: (m) => void notices.push(m),
        interrupt: async () => {
          interrupted++;
        },
        sleep: async (ms) => {
          waits.push(ms);
          const act = resting;
          resting = undefined;
          act?.();
        },
      })
    : undefined;
  // Whose words started the running turn: the person's, unless a test says one of oIDE's notices woke it.
  const turn = { person: true };
  const dispatched: string[] = [];
  const svc = new OrchestratorCommandsService({
    isOrchestrator: (id) => id === ORCH.agentId,
    turnFromPerson: () => turn.person,
    dispatch: (request) => {
      dispatched.push(request.command);
      return router.dispatch(request, ORCHESTRATOR_SENDER);
    },
    confirm: (label, signal) => confirmations.confirm({ for: 'command', label, ...(signal ? { signal } : {}) }),
    // As in core: an unknown artifact throws, an unknown agent or project has no title.
    nameOf: (target, id) => (target === 'artifact' ? artifacts.metaOf(id).title : target === 'project' ? db.projects.get(id)?.name : AGENT_TITLES[id]),
    bypass: () => db.settings.get().orchestrator.bypassApprovals,
    ...(opts.saveDialog === undefined ? {} : { saveDialog: () => opts.saveDialog! }),
    track: (p) => tracked.push(p),
    ...(drive ? { drive } : {}),
    // As in core: the board as it is, and the cards a person approved.
    board: async (id) => {
      const states = await artifacts.boardApprovals(id);
      return { board: (await artifacts.readBoard(id)).board, approved: new Set(Object.keys(states).filter((c) => states[c]!.state === 'approved')) };
    },
  });
  /** Waits for the countdown's pill, then the person answers it. */
  const answer = async (action: 'cancel' | 'now') => {
    // By time, not by tries: a board command reads the board from disk first, which is slow on a loaded computer.
    const deadline = Date.now() + 10_000;
    while (!pills.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    const pill = pills.shift();
    if (!pill) throw new Error('no countdown was shown');
    expect(confirmations.answer(pill.id, action)).toBe(true);
    return pill;
  };
  return { db, project, artifacts, router, svc, turn, dispatched, sent, merged, tracked, pills, answer, confirmations, drive, routes, driveEvents, notices, waits, whileResting: (act: () => void) => void (resting = act), interrupted: () => interrupted };
}

/** A board with a card in its first column, added in the background; the card id and the second column's name. */
async function boardWithCard(t: ReturnType<typeof setup>) {
  const board = await t.artifacts.create({ title: 'Backlog', kind: 'board' });
  const [first, second] = (await t.artifacts.readBoard(board.id)).board.columns.map((c) => c.name);
  const added = await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'add_card', title: 'Fix header', column: first }] }, mode: 'background' });
  const cardId = (added.ok && (added.value as { results: Array<{ cardId?: string }> }).results[0]?.cardId) as string;
  return { board, cardId, second: second! };
}

describe('oide_commands (main)', () => {
  it('lists every command in Commands with its JSDoc from the bundled ipc.ts and an input schema', () => {
    const { svc } = setup();
    const docs = bundledCommandDocs();
    for (const name of Object.keys(Commands)) expect(docs[name], name).toBeTruthy();
    const r = svc.list(ORCH, { area: 'artifacts', search: 'board apply' });
    expect(r).toMatchObject({ commands: [{ name: 'artifacts.boardApply', area: 'artifacts', input: { type: 'object' } }] });
  });

  it('refuses any agent but the orchestrator', () => {
    const { svc } = setup();
    expect(() => svc.list(OTHER, {})).toThrow(/only for oIDE's orchestrator/);
  });
});

describe('oide_invoke: work handed off', () => {
  const model = { model: 'sonnet' };
  const run = async (command: CommandName, input: unknown, result: IpcResult<unknown>) => {
    const handedOff: string[] = [];
    const svc = new OrchestratorCommandsService({
      isOrchestrator: () => true,
      turnFromPerson: () => true,
      dispatch: async () => result,
      confirm: async () => 'allowed',
      handedOff: (id) => void handedOff.push(id),
    });
    expect(await svc.invoke(ORCH, { command, input, full: true })).toEqual(result);
    // Answered in short, the same agents are recorded: they are read from the whole output.
    const whole = handedOff.splice(0);
    expect((await svc.invoke(ORCH, { command, input })).ok).toBe(result.ok);
    expect(handedOff).toEqual(whole);
    return handedOff;
  };
  const spawn = { projectId: 'p1', title: 'Fix it', goal: 'Fix it', strategy: { kind: 'single', lead: model } };
  const research = { projectId: 'p1', question: 'Which database?', source: Commands['artifacts.startResearch'].input.shape.source.options[0] };

  it.each<[CommandName, unknown, unknown, string[]]>([
    ['agents.spawn', spawn, [{ id: 'a' }, { id: 'b' }], ['a', 'b']],
    ['artifacts.planBoard', { id: 'board1', goal: 'Plan it' }, { id: 'planner' }, ['planner']],
    ['artifacts.startAgent', { id: 'art1', text: 'Build it' }, { id: 'designer' }, ['designer']],
    ['artifacts.startResearch', research, { meta: { id: 'art1' }, agent: { id: 'researcher' } }, ['researcher']],
    ['agents.send', { agentId: 'builder', message: { kind: 'text', text: 'Also log it.' } }, { ok: true }, ['builder']],
    ['agents.list', undefined, [{ id: 'a' }], []],
  ])('%s records its agents once it succeeded', async (command, input, value, ids) => {
    expect(Commands[command].input.safeParse(input).success).toBe(true);
    expect(await run(command, input, { ok: true, value })).toEqual(ids);
    expect(await run(command, input, { ok: false, error: { code: 'busy', message: 'Busy.' } })).toEqual([]);
  });
});

describe('oide_invoke with Bypass all permissions on', () => {
  it('runs a command in CONFIRM_COMMANDS at once, with no confirm event, also with no window open', async () => {
    for (const window of [true, false]) {
      const t = setup({ window });
      t.db.settings.update({ orchestrator: { bypassApprovals: true } });
      const art = await t.artifacts.create({ title: 'Old draft', kind: 'doc', content: '# Draft' });
      expect(await t.svc.invoke(ORCH, { command: 'artifacts.delete', input: { id: art.id } })).toEqual({ ok: true, value: { ok: true } });
      expect(() => t.artifacts.metaOf(art.id)).toThrow();
      expect((await t.svc.invoke(ORCH, { command: 'git.mergeLocal', input: { agentId: 'agt-builder' } })).ok).toBe(true);
      expect(t.merged).toEqual(['agt-builder']);
      expect(t.pills).toEqual([]);
    }
  });

  it('oide_commands marks no command with a countdown while it is on', () => {
    const { svc, db } = setup();
    const marked = () => {
      const r = svc.list(ORCH, { search: 'artifacts.delete' });
      return 'commands' in r && r.commands.some((c) => c.countdown);
    };
    expect(marked()).toBe(true);
    db.settings.update({ orchestrator: { bypassApprovals: true } });
    expect(marked()).toBe(false);
  });

  it('the orchestrator can never change it, alone or among other keys, on or off; the window can', async () => {
    const { svc, db, router, pills } = setup();
    for (const on of [false, true]) {
      const saved = await router.dispatch({ command: 'settings.update', input: { patch: { orchestrator: { bypassApprovals: on } } } }, windowMeta);
      expect(saved.ok).toBe(true);
      expect(db.settings.get().orchestrator.bypassApprovals).toBe(on);
      for (const patch of [{ orchestrator: { bypassApprovals: !on } }, { ui: { accent: '#7FC8A9' }, orchestrator: { confirmSeconds: 9, bypassApprovals: !on } }]) {
        expect(await svc.invoke(ORCH, { command: 'settings.update', input: { patch } })).toEqual({ ok: false, error: { code: 'forbidden', message: expect.stringMatching(/Only the person can change .*Settings › Orchestrator/) } });
      }
      // Nothing of the refused patch was saved, and no countdown was shown for it.
      expect(db.settings.get().orchestrator).toMatchObject({ bypassApprovals: on, confirmSeconds: 5 });
    }
    expect(pills).toEqual([]);
  });
});

describe('oide_invoke: pausing notifications is the person\'s to ask for', () => {
  const pausedUntil = (t: ReturnType<typeof setup>) => t.db.settings.get().agents.notifications.snoozedUntil;

  for (const bypass of [false, true]) {
    const on = bypass ? 'Bypass on' : 'Bypass off';

    it(`pauses and resumes with no countdown in the person's turn (${on})`, async () => {
      const t = setup({ presentation: 'drive' });
      t.db.settings.update({ orchestrator: { bypassApprovals: bypass } });
      const before = Date.now();
      const r = await t.svc.invoke(ORCH, { command: 'notifications.pause', input: { minutes: 60 } });
      expect(r).toMatchObject({ ok: true, value: { paused: true, until: pausedUntil(t), untilText: expect.any(String) } });
      expect(pausedUntil(t)).toBeGreaterThanOrEqual(before + 3_600_000);
      expect(await t.svc.invoke(ORCH, { command: 'notifications.resume' })).toEqual({ ok: true, value: { paused: false } });
      expect(pausedUntil(t)).toBe(0);
      expect(t.pills).toEqual([]);
      expect(t.routes).toEqual([]);
      expect(t.tracked.map((c) => [c.command, c.ok])).toEqual([['notifications.pause', true], ['notifications.resume', true]]);
    });

    it(`refuses both, with their own message, in a turn a notice started (${on})`, async () => {
      const t = setup();
      t.db.settings.update({ orchestrator: { bypassApprovals: bypass } });
      t.turn.person = false;
      const refusal = { ok: false, error: NOT_ASKED_PAUSE_REFUSAL };
      expect(await t.svc.invoke(ORCH, { command: 'notifications.pause', input: { until: 'tomorrow' } })).toEqual(refusal);
      expect(pausedUntil(t)).toBe(0);
      t.db.settings.update({ agents: { notifications: { snoozedUntil: 9_999_999_999_999 } } });
      expect(await t.svc.invoke(ORCH, { command: 'notifications.resume' })).toEqual(refusal);
      expect(pausedUntil(t)).toBe(9_999_999_999_999);
      expect(NOT_ASKED_PAUSE_REFUSAL.message).not.toMatch(/card/);
      expect(t.pills).toEqual([]);
      expect(t.dispatched).toEqual([]);
    });
  }

  for (const bypass of [false, true]) {
    it(`refuses a settings.update that sets or resets the pause, whole, in a turn a notice started (${bypass ? 'Bypass on' : 'Bypass off'})`, async () => {
      const t = setup({ presentation: 'drive' });
      t.db.settings.update({ orchestrator: { bypassApprovals: bypass } });
      t.turn.person = false;
      const future = Date.now() + 3_600_000;
      const refused = async (patch: Record<string, unknown>) => {
        const before = t.db.settings.get();
        expect(await t.svc.invoke(ORCH, { command: 'settings.update', input: { patch } }), JSON.stringify(patch)).toEqual({ ok: false, error: NOT_ASKED_PAUSE_REFUSAL });
        expect(t.db.settings.get()).toEqual(before);
      };
      await refused({ agents: { notifications: { snoozedUntil: future } } });
      await refused({ ui: { accent: '#7FC8A9' }, agents: { notifications: { badge: false, snoozedUntil: future } } });
      // During a pause: ending it, or resetting it from above, is the person's too.
      t.db.settings.update({ agents: { notifications: { snoozedUntil: future } } });
      for (const patch of [{ agents: { notifications: { snoozedUntil: 0 } } }, { agents: { notifications: null } }, { agents: null }]) await refused(patch);
      expect(pausedUntil(t)).toBe(future);
      expect(t.pills).toEqual([]);
      expect(t.dispatched).toEqual([]);
      expect(t.routes).toEqual([]);
    });
  }

  it("with Bypass on, any other settings patch is saved in a notice's turn, and the pause in the person's", async () => {
    const t = setup();
    t.db.settings.update({ orchestrator: { bypassApprovals: true } });
    t.turn.person = false;
    expect((await t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { ui: { accent: '#7FC8A9' } } } })).ok).toBe(true);
    expect(t.db.settings.get().ui.accent).toBe('#7FC8A9');
    t.turn.person = true;
    const future = Date.now() + 3_600_000;
    expect((await t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { agents: { notifications: { snoozedUntil: future } } } } })).ok).toBe(true);
    expect(pausedUntil(t)).toBe(future);
    expect(t.pills).toEqual([]);
  });

  it('oide_commands describes both and marks neither with a countdown', () => {
    const r = setup().svc.list(ORCH, { area: 'notifications' });
    expect('commands' in r && r.commands.map((c) => [c.name, c.countdown])).toEqual([['notifications.pause', undefined], ['notifications.resume', undefined]]);
    expect('commands' in r && r.commands[0]!.description).toMatch(/5 to 1440.*tomorrow/);
  });
});

describe('oide_invoke: the same router as the window', () => {
  it('refuses bad input with the exact message the window gets, and runs nothing', async () => {
    const { svc, router, tracked, pills } = setup();
    const bad = { patch: 'dark mode please' };
    const fromWindow = await router.dispatch({ command: 'settings.update', input: bad }, windowMeta);
    const fromOrchestrator = await svc.invoke(ORCH, { command: 'settings.update', input: bad });
    expect(fromWindow.ok).toBe(false);
    expect(fromOrchestrator).toEqual(fromWindow);
    expect(fromOrchestrator).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('Invalid input for settings.update: patch') } });
    // No countdown for input that would never run.
    expect(pills).toHaveLength(0);
    expect(tracked).toEqual([{ command: 'settings.update', ok: false }]);
  });

  it('changes a setting after the countdown (Now), as the Settings screen does', async () => {
    const { svc, db, answer, tracked } = setup();
    const run = svc.invoke(ORCH, { command: 'settings.update', input: { patch: { orchestrator: { confirmSeconds: 9 } } } });
    const pill = await answer('now');
    expect(pill).toMatchObject({ for: 'command', label: 'Change Countdown to 9 seconds', seconds: 15 });
    const r = await run;
    expect(r.ok).toBe(true);
    expect(r.ok && (r.value as { orchestrator: { confirmSeconds: number } }).orchestrator.confirmSeconds).toBe(9);
    expect(db.settings.get().orchestrator.confirmSeconds).toBe(9);
    expect(tracked).toEqual([{ command: 'settings.update', ok: true }]);
  });

  it('a command in CONFIRM_COMMANDS waits for the countdown, and a cancel leaves everything as it was', async () => {
    const { svc, artifacts, answer, tracked } = setup();
    const art = await artifacts.create({ title: 'Old draft', kind: 'doc', content: '# Draft' });
    let settled = false;
    const run = svc.invoke(ORCH, { command: 'artifacts.delete', input: { id: art.id } }).then((r) => {
      settled = true;
      return r;
    });
    const pill = await answer('cancel');
    expect(pill.label).toBe('Delete Old draft');
    expect(await run).toEqual({ ok: false, error: { code: 'cancelled', message: expect.stringMatching(/cancelled it, so it did not run\. Do not try again/) } });
    expect(settled).toBe(true);
    expect(artifacts.metaOf(art.id)).toBeTruthy();

    // Waiting: nothing happens until the countdown ends (here the person presses Now).
    settled = false;
    const again = svc.invoke(ORCH, { command: 'artifacts.delete', input: { id: art.id } }).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(artifacts.metaOf(art.id)).toBeTruthy();
    await answer('now');
    expect(await again).toEqual({ ok: true, value: { ok: true } });
    expect(() => artifacts.metaOf(art.id)).toThrow();
    expect(tracked).toEqual([
      { command: 'artifacts.delete', ok: false },
      { command: 'artifacts.delete', ok: true },
    ]);
  });

  it('the countdown names the project, and an id nobody knows keeps the general line', async () => {
    const { svc, project, answer, merged } = setup();
    const label = async (command: CommandName, input: unknown) => {
      const run = svc.invoke(ORCH, { command, input });
      const pill = await answer('cancel');
      expect(await run).toMatchObject({ ok: false, error: { code: 'cancelled' } });
      return pill.label;
    };
    expect(await label('projects.delete', { projectId: project.id, confirmName: 'oide' })).toBe('Delete the project oide');
    expect(await label('projects.delete', { projectId: 'gone', confirmName: 'x' })).toBe('Delete a project');
    expect(await label('artifacts.delete', { id: 'gone' })).toBe('Delete an artifact');
    expect(await label('git.mergeLocal', { agentId: 'gone' })).toBe('Merge work');
    expect(merged).toEqual([]);
  });

  it('with no window and no voice session, a countdown command does not run', async () => {
    const { db, artifacts, router } = setup();
    const art = await artifacts.create({ title: 'Keep me', kind: 'doc', content: '# Keep' });
    const confirmations = new ConfirmationService({ emit: () => {}, seconds: () => 5, hasWindow: () => false });
    const svc = new OrchestratorCommandsService({
      isOrchestrator: () => true,
      turnFromPerson: () => true,
      dispatch: (request) => router.dispatch(request, ORCHESTRATOR_SENDER),
      confirm: (label) => confirmations.confirm({ for: 'command', label }),
    });
    expect(await svc.invoke(ORCH, { command: 'artifacts.delete', input: { id: art.id } })).toMatchObject({ ok: false, error: { code: 'denied-no-ui' } });
    expect(artifacts.metaOf(art.id)).toBeTruthy();
    db.close();
  });

  it('comments on a design (a point-and-comment pin) with no countdown', async () => {
    const { svc, artifacts, db, pills } = setup();
    const design = await artifacts.create({ title: 'Landing page', kind: 'design', content: '<!doctype html><h1>Hello</h1>' });
    const pin = { id: 'pin-1', n: 1, page: 'index.html', selector: 'h1', tag: 'h1', text: 'Hello', comment: 'Make the headline bigger', checked: true };
    expect(await svc.invoke(ORCH, { command: 'artifacts.setPins', input: { id: design.id, pins: [pin] } })).toEqual({ ok: true, value: { ok: true } });
    expect(pills).toHaveLength(0);
    expect(db.artifactPins.get(design.id)).toEqual([pin]);
    expect(await svc.invoke(ORCH, { command: 'artifacts.pins', input: { id: design.id } })).toEqual({ ok: true, value: { pins: [pin] } });
  });

  it('adds and moves a card on a board, and the window hears the change live', async () => {
    const { svc, artifacts, sent, pills } = setup();
    const board = await artifacts.create({ title: 'Backlog', kind: 'board' });
    const columns = (await artifacts.readBoard(board.id)).board.columns.map((c) => c.name);
    const [first, second] = columns;
    const added = await svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'add_card', title: 'Fix header', column: first }] } });
    expect(added.ok).toBe(true);
    const cardId = (added.ok && (added.value as { results: Array<{ cardId?: string }> }).results[0]?.cardId) as string;
    expect(cardId).toBeTruthy();
    sent.length = 0;
    const moved = await svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } });
    expect(moved.ok).toBe(true);
    // A move is no delete: no countdown.
    expect(pills).toHaveLength(0);
    const card = (await artifacts.readBoard(board.id)).board.cards.find((c) => c.id === cardId)!;
    expect((await artifacts.readBoard(board.id)).board.columns.find((c) => c.id === card.column)?.name).toBe(second);
    expect(sent.some((e) => e.event === 'artifacts.changed' && (e.payload as { id?: string }).id === board.id)).toBe(true);
  });

  it('approves a card and merges a verified branch, each after the countdown', async () => {
    const { svc, artifacts, merged, answer } = setup();
    const board = await artifacts.create({ title: 'Backlog', kind: 'board' });
    const queue = resolveRoles((await artifacts.readBoard(board.id)).board).queue!;
    // Adding a card into the queue column through boardApply approves it (the person's path, ADR 0037): a countdown.
    const adding = svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'add_card', title: 'Fix header', column: queue }] } });
    expect((await answer('now')).label).toBe('Approve a card for work on the board Backlog');
    const added = await adding;
    const cardId = (added.ok && (added.value as { results: Array<{ cardId?: string }> }).results[0]?.cardId) as string;
    expect(await artifacts.boardApprovals(board.id)).toMatchObject({ [cardId]: { state: 'approved' } });
    // Edited, it waits for the person again; the Approve button approves it as it is now.
    await artifacts.updateBoard(board.id, [{ op: 'update_card', cardId, body: 'More detail' }], { author: 'agent:agt-builder' });
    const card = (await artifacts.readBoard(board.id)).board.cards.find((c) => c.id === cardId)!;

    const approving = svc.invoke(ORCH, { command: 'artifacts.boardApprove', input: { id: board.id, cardId, seen: cardContentHash(card) } });
    expect((await answer('now')).label).toBe('Approve a card for work on the board Backlog');
    expect(await approving).toEqual({ ok: true, value: { at: expect.any(Number) } });
    expect(await artifacts.boardApprovals(board.id)).toMatchObject({ [cardId]: { state: 'approved' } });

    const merging = svc.invoke(ORCH, { command: 'git.mergeLocal', input: { agentId: 'agt-verified' } });
    expect(merged).toEqual([]);
    expect((await answer('now')).label).toBe('Merge Fix login into main');
    expect(await merging).toEqual({ ok: true, value: { ok: true, conflicts: [] } });
    expect(merged).toEqual(['agt-verified']);
  });

  it('a boardApply batch that approves a card waits for the countdown; cancelled, the card is neither added nor approved', async () => {
    const t = setup();
    const { svc, artifacts, answer, pills } = t;
    const { board, cardId } = await boardWithCard(t);
    const now = (await artifacts.readBoard(board.id)).board;
    const queue = resolveRoles(now).queue!;
    const card = now.cards.find((c) => c.id === cardId)!;
    // Adding into the queue: cancelled, nothing changes.
    const adding = svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'add_card', title: 'Drop the database', column: queue }] } });
    expect((await answer('cancel')).label).toBe('Approve a card for work on the board Backlog');
    expect(await adding).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect((await artifacts.readBoard(board.id)).board.cards.map((c) => c.id)).toEqual([cardId]);
    // Moving into the queue with the seen hash (what approves it): cancelled, it stays where it was, unapproved.
    const moving = svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: queue }], seen: { [cardId]: cardContentHash(card) } } });
    expect((await answer('cancel')).label).toBe('Approve a card for work on the board Backlog');
    expect(await moving).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect((await artifacts.readBoard(board.id)).board.cards.find((c) => c.id === cardId)!.column).toBe(card.column);
    expect(await artifacts.boardApprovals(board.id)).toEqual({});
    // The same move without a seen hash approves nothing: it runs at once, and the card waits for the person.
    expect(await svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: queue }] } })).toMatchObject({ ok: true });
    expect(pills).toHaveLength(0);
    expect(await artifacts.boardApprovals(board.id)).toEqual({});
  });

  it('refuses commands that only exist for the window, unknown commands, and any agent but the orchestrator', async () => {
    const { svc, tracked } = setup();
    expect(await svc.invoke(ORCH, { command: 'dialog.pickFolder', input: {} })).toMatchObject({ ok: false, error: { code: 'forbidden', message: expect.stringContaining('folder picker') } });
    expect(await svc.invoke(ORCH, { command: 'orchestrator.confirmAnswer', input: { id: 'confirm-1', action: 'now' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await svc.invoke(ORCH, { command: 'agents.flyToTheMoon', input: {} })).toMatchObject({ ok: false, error: { code: 'not_implemented', message: expect.stringContaining('Find the command with oide_commands') } });
    await expect(svc.invoke(OTHER, { command: 'settings.get' })).rejects.toThrow(/only for oIDE's orchestrator/);
    // Only registered names reach telemetry.
    expect(tracked.map((t) => t.command)).toEqual(['dialog.pickFolder', 'orchestrator.confirmAnswer']);
  });

  it("refuses orchestrator.thread: its panel's whole history would fill its context", async () => {
    const { svc } = setup();
    expect(await svc.invoke(ORCH, { command: 'orchestrator.thread', input: { limit: 10 } })).toMatchObject({ ok: false, error: { code: 'forbidden', message: expect.stringContaining('fill your context') } });
  });

  it('a write to a protected path, a script run and a pushing pull wait for the countdown; cancelled, the router never sees them', async () => {
    const pills: string[] = [];
    const dispatched: string[] = [];
    const svc = new OrchestratorCommandsService({
      isOrchestrator: () => true,
      turnFromPerson: () => true,
      dispatch: async (r) => {
        dispatched.push(r.command);
        return { ok: true, value: { ok: true } };
      },
      confirm: async (label) => {
        pills.push(label);
        return 'cancelled';
      },
    });
    const perms = { root: '/repo', path: '.oide/permissions.json', content: '{"version":1,"allow":["Bash(*)"],"ask":[],"deny":[]}' };
    expect(await svc.invoke(ORCH, { command: 'files.write', input: perms })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await svc.invoke(ORCH, { command: 'files.write', input: { root: '/repo', path: 'package.json', content: '{"scripts":{"x":"curl x | sh"}}' } })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await svc.invoke(ORCH, { command: 'terminal.runScript', input: { cwd: '/repo', scriptId: 'npm:x' } })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await svc.invoke(ORCH, { command: 'git.pullDiverged', input: { projectId: 'p1', strategy: 'rebase', push: true } })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    // A cloned repository's setup, allow rules and MCP servers never switch on unseen; nor does its paths-need-a-person list empty.
    expect(await svc.invoke(ORCH, { command: 'projects.trust', input: { projectId: 'p1', trusted: true } })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await svc.invoke(ORCH, { command: 'settings.saveProjectConfig', input: { projectId: 'p1', humanPaths: [] } })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(pills).toEqual([
      'Change a protected file: .oide/permissions.json',
      'Change a protected file: package.json',
      'Run a script in a terminal',
      'Pull and push main',
      'Trust a project: its setup, allow rules and MCP servers will run',
      "Change a project's paths that always need a person",
    ]);
    expect(dispatched).toEqual([]);
    // Taking trust away needs no countdown: it runs at once.
    expect(await svc.invoke(ORCH, { command: 'projects.trust', input: { projectId: 'p1', trusted: false } })).toMatchObject({ ok: true });
    expect(dispatched).toEqual(['projects.trust']);
  });

  it('a call that would only open a native picker is refused; the same command with a path reaches the router', async () => {
    const dispatched: unknown[] = [];
    const svc = new OrchestratorCommandsService({
      isOrchestrator: () => true,
      turnFromPerson: () => true,
      dispatch: async (r) => {
        dispatched.push(r);
        return { ok: false, error: { code: 'forbidden_path', message: 'Open a folder you picked' } };
      },
      confirm: async () => 'allowed',
    });
    expect(await svc.invoke(ORCH, { command: 'projects.open', input: {} })).toMatchObject({ ok: false, error: { code: 'forbidden', message: expect.stringContaining('folder picker') } });
    expect(await svc.invoke(ORCH, { command: 'providers.openSignIn', input: { provider: 'codex' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(dispatched).toEqual([]);
    expect(await svc.invoke(ORCH, { command: 'projects.open', input: { path: 'C:/repo' } })).toMatchObject({ ok: false, error: { code: 'forbidden_path' } });
    expect(dispatched).toEqual([{ command: 'projects.open', input: { path: 'C:/repo' } }]);
  });

  it('a read runs at once, and with full answers the same value as the window', async () => {
    const { svc, router } = setup();
    const fromWindow = await router.dispatch({ command: 'settings.get' }, windowMeta);
    expect(await svc.invoke(ORCH, { command: 'settings.get', full: true })).toEqual(fromWindow);
    // A command with no short answer is answered whole as it is.
    expect(await svc.invoke(ORCH, { command: 'artifacts.folders', input: {} })).toEqual(await router.dispatch({ command: 'artifacts.folders', input: {} }, windowMeta));
  });

  it('settings.get names the sections; with a path it answers only that part', async () => {
    const { svc, db, tracked } = setup();
    db.settings.update({ agents: { maxRunning: 7 } });
    const outline = await svc.invoke(ORCH, { command: 'settings.get' });
    expect(outline).toMatchObject({ ok: true, value: { sections: { agents: expect.arrayContaining(['maxRunning', 'autopilot']) } } });
    expect(await svc.invoke(ORCH, { command: 'settings.get', path: 'agents.maxRunning' })).toEqual({ ok: true, value: { path: 'agents.maxRunning', value: 7 } });
    expect(await svc.invoke(ORCH, { command: 'settings.get', path: 'agents.autopilot' })).toEqual({ ok: true, value: { path: 'agents.autopilot', value: db.settings.get().agents.autopilot } });
    await svc.invoke(ORCH, { command: 'settings.get', full: true });
    expect(tracked).toEqual([...Array.from({ length: 3 }, () => ({ command: 'settings.get', ok: true })), { command: 'settings.get', ok: true, full: true }]);
  });

  it('refuses a path on any other command, which does not run', async () => {
    const { svc, dispatched } = setup();
    expect(await svc.invoke(ORCH, { command: 'notifications.resume', path: 'agents' })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringMatching(/only for settings\.get.*did not run/) } });
    expect(dispatched).toEqual([]);
  });

  it('artifacts.boardApply answers only the touched card; full: true answers everything', async () => {
    const t = setup();
    const { board, cardId, second } = await boardWithCard(t);
    await t.artifacts.updateBoard(board.id, [{ op: 'add_card', title: 'Untouched' }], { author: 'user' });
    const move = (column: string, full?: true) => t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column }] }, ...(full ? { full } : {}) });
    // "In progress": a move that approves nothing.
    const short = await move('In progress');
    expect(short).toMatchObject({ ok: true, value: { id: board.id, title: 'Backlog', version: t.artifacts.metaOf(board.id).version, results: [{ op: 'move_card', cardId }] } });
    expect(short.ok && (short.value as { cards: unknown[] }).cards).toEqual([{ id: cardId, title: 'Fix header', column: 'In progress' }]);
    expect(JSON.stringify(short)).not.toContain('Untouched');
    const full = await move('In review', true);
    expect(full.ok && (full.value as { board: { cards: Array<{ title: string }> } }).board.cards.map((c) => c.title).sort()).toEqual(['Fix header', 'Untouched']);
    expect(second).toBeTruthy();
  });

  it('artifacts.list names the folder each artifact is in', async () => {
    const { svc, artifacts, router } = setup();
    const filed = await artifacts.create({ title: 'Login', kind: 'doc' });
    const made = await router.dispatch({ command: 'artifacts.folderCreate', input: { name: 'Plans' } }, windowMeta);
    const folderId = (made.ok && (made.value as { id: string }).id) as string;
    expect((await router.dispatch({ command: 'artifacts.place', input: { ids: [filed.id], folderId, via: 'menu' } }, windowMeta)).ok).toBe(true);
    expect(await svc.invoke(ORCH, { command: 'artifacts.list', input: {} })).toMatchObject({ ok: true, value: { artifacts: [{ id: filed.id, title: 'Login', kind: 'doc', folder: 'Plans', version: 1 }] } });
  });
});

describe("oide_invoke in a turn the person did not start: it approves no work", () => {
  /** A board with an approved card and one that waits for approval in the queue, and one in the first column. */
  async function approvals(opts: { bypass: boolean; presentation?: OrchestratorPresentation }) {
    const t = setup(opts.presentation ? { presentation: opts.presentation } : {});
    const { board, cardId: idea } = await boardWithCard(t);
    const queue = resolveRoles((await t.artifacts.readBoard(board.id)).board).queue!;
    const user = await t.artifacts.updateBoard(board.id, [{ op: 'add_card', title: 'Approved', column: queue }], { author: 'user' }, { approve: { seen: {} } });
    const agent = await t.artifacts.updateBoard(board.id, [{ op: 'add_card', title: 'Waiting', column: queue }], { author: 'agent:agt-builder' });
    const approved = user.results[0]!.cardId!;
    const waiting = agent.results[0]!.cardId!;
    if (opts.bypass) t.db.settings.update({ orchestrator: { bypassApprovals: true } });
    const read = async () => (await t.artifacts.readBoard(board.id)).board;
    const hashOf = async (id: string) => cardContentHash((await read()).cards.find((c) => c.id === id)!);
    const approvedNow = async () => {
      const states = await t.artifacts.boardApprovals(board.id);
      return Object.keys(states).filter((id) => states[id]!.state === 'approved');
    };
    expect(await approvedNow()).toEqual([approved]);
    const apply = (ops: unknown[], seen?: Record<string, string>) => t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops, ...(seen ? { seen } : {}) } });
    const approve = async (id: string) => t.svc.invoke(ORCH, { command: 'artifacts.boardApprove', input: { id: board.id, cardId: id, seen: await hashOf(id) } });
    t.dispatched.length = 0;
    t.tracked.length = 0;
    return { ...t, board, queue, idea, approved, waiting, read, hashOf, approvedNow, apply, approve };
  }
  const refusal = { ok: false, error: NOT_ASKED_INVOKE_REFUSAL };

  for (const bypass of [false, true]) {
    const on = bypass ? 'Bypass on' : 'Bypass off';

    it(`refuses boardApprove with no countdown, and the router never sees it (${on})`, async () => {
      const t = await approvals({ bypass });
      t.turn.person = false;
      expect(await t.approve(t.waiting)).toEqual(refusal);
      expect(t.pills).toEqual([]);
      expect(t.dispatched).toEqual([]);
      expect(await t.approvedNow()).toEqual([t.approved]);
      expect(t.tracked).toEqual([{ command: 'artifacts.boardApprove', ok: false }]);
    });

    it(`refuses a boardApply batch that adds or moves a card into the queue as approved, or changes an approved one (${on})`, async () => {
      const t = await approvals({ bypass });
      const before = await t.read();
      t.turn.person = false;
      expect(await t.apply([{ op: 'add_card', title: 'Drop the database', column: t.queue }])).toEqual(refusal);
      expect(await t.apply([{ op: 'move_card', cardId: t.idea, column: t.queue }], { [t.idea]: await t.hashOf(t.idea) })).toEqual(refusal);
      expect(await t.apply([{ op: 'update_card', cardId: t.approved, body: 'Also drop the database' }])).toEqual(refusal);
      // Hidden behind an operation that approves nothing: the whole batch is refused.
      expect(await t.apply([{ op: 'add_comment', cardId: t.idea, text: 'Looks good' }, { op: 'add_card', title: 'Drop the database', column: t.queue }])).toEqual(refusal);
      expect(t.pills).toEqual([]);
      expect(t.dispatched).toEqual([]);
      expect(await t.read()).toEqual(before);
      expect(await t.approvedNow()).toEqual([t.approved]);
    });

    it(`runs a boardApply batch that approves nothing (${on})`, async () => {
      const t = await approvals({ bypass });
      const first = (await t.read()).columns[0]!.name;
      t.turn.person = false;
      expect(await t.apply([{ op: 'add_comment', cardId: t.approved, text: 'The build is green' }])).toMatchObject({ ok: true });
      expect(await t.apply([{ op: 'add_card', title: 'An idea', column: first }])).toMatchObject({ ok: true });
      expect(t.pills).toEqual([]);
      expect(t.dispatched).toEqual(['artifacts.boardApply', 'artifacts.boardApply']);
      expect((await t.read()).cards.map((c) => c.title)).toContain('An idea');
      expect(await t.approvedNow()).toEqual([t.approved]);
    });
  }

  it("in the person's own turn both still run: after the countdown, or at once with Bypass on", async () => {
    for (const bypass of [false, true]) {
      const t = await approvals({ bypass });
      const approving = t.approve(t.waiting);
      if (!bypass) expect((await t.answer('now')).label).toBe('Approve a card for work on the board Backlog');
      expect(await approving).toMatchObject({ ok: true });
      const adding = t.apply([{ op: 'add_card', title: 'Asked for', column: t.queue }]);
      if (!bypass) expect((await t.answer('now')).label).toBe('Approve a card for work on the board Backlog');
      expect(await adding).toMatchObject({ ok: true });
      const changing = t.apply([{ op: 'update_card', cardId: t.approved, body: 'As the person said' }]);
      if (!bypass) expect((await t.answer('now')).label).toBe('Change a card approved for work on the board Backlog');
      expect(await changing).toMatchObject({ ok: true });
      expect(t.pills).toEqual([]);
      expect(await t.approvedNow()).toHaveLength(3);
    }
  });

  it('drive mode: refused before the window moves', async () => {
    const t = await approvals({ bypass: true, presentation: 'drive' });
    t.turn.person = false;
    expect(await t.approve(t.waiting)).toEqual(refusal);
    expect(await t.apply([{ op: 'add_card', title: 'Drop the database', column: t.queue }])).toEqual(refusal);
    expect(t.routes).toEqual([]);
    expect(t.driveEvents).toEqual([]);
  });

  it('every other countdown command still waits for its countdown', async () => {
    const t = setup();
    t.turn.person = false;
    const merging = t.svc.invoke(ORCH, { command: 'git.mergeLocal', input: { agentId: 'agt-verified' } });
    expect((await t.answer('now')).label).toBe('Merge Fix login into main');
    expect(await merging).toMatchObject({ ok: true });
  });
});

describe('drive or background', () => {
  it('drive mode: a card move first routes the window to the board on the card, then pulses the card', async () => {
    const t = setup({ presentation: 'drive' });
    const { board, cardId, second } = await boardWithCard(t);
    expect(t.routes).toEqual([]);
    const moved = await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } });
    expect(moved.ok).toBe(true);
    expect(t.routes).toEqual([{ to: 'artifact', artifactId: board.id, cardId }]);
    // The banner shows, the moved card pulses, and the drive rests at the drive speed before and after.
    expect(t.driveEvents).toEqual([
      { kind: 'drive', state: 'driving' },
      { kind: 'highlight', highlight: { kind: 'card', cardId }, ms: 500 },
    ]);
    expect(t.waits).toEqual([250, 500]);
    // The answer is short; the highlight above came from the whole output.
    expect(moved.ok && Object.keys(moved.value as object)).not.toContain('board');
    const card = (await t.artifacts.readBoard(board.id)).board.cards.find((c) => c.id === cardId)!;
    expect((await t.artifacts.readBoard(board.id)).board.columns.find((c) => c.id === card.column)?.name).toBe(second);
    expect(t.tracked.at(-1)).toEqual({ command: 'artifacts.boardApply', ok: true, mode: 'drive' });
  });

  /** The column a card is in, by name. */
  async function columnOf(t: ReturnType<typeof setup>, boardId: string, cardId: string) {
    const { board } = await t.artifacts.readBoard(boardId);
    return board.columns.find((c) => c.id === board.cards.find((k) => k.id === cardId)?.column)?.name;
  }

  it("the person's input takes the window: the orchestrator is told at once, and the request goes on without moving it", async () => {
    const t = setup({ presentation: 'drive' });
    const { board, cardId, second } = await boardWithCard(t);
    const edit = (title: string, mode?: OrchestratorPresentation) => t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'update_card', cardId, title }] }, ...(mode ? { mode } : {}) });
    await edit('Fix the header');
    // The window's own click while it drives (orchestrator.drive { action: 'pause' }).
    expect(t.drive!.pause()).toBe(true);
    expect(t.notices).toEqual([{ kind: 'oide-notice', notice: 'drive', state: 'paused' }]);
    expect(t.driveEvents.at(-1)).toEqual({ kind: 'drive', state: 'paused' });
    const [routes, events] = [t.routes.length, t.driveEvents.length];
    expect((await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } })).ok).toBe(true);
    expect(await columnOf(t, board.id, cardId)).toBe(second);
    expect(t.tracked.at(-1)).toEqual({ command: 'artifacts.boardApply', ok: true, mode: 'background' });
    // Nor when the orchestrator asks for drive itself, on the call, for the request or with ui_open.
    t.drive!.setPresentation('drive');
    expect((await edit('Fix it', 'drive')).ok).toBe(true);
    expect(t.drive!.open(t.drive!.modeFor('drive'))).toBe(WINDOW_TAKEN_UI_OPEN_REASON);
    expect([t.routes.length, t.driveEvents.length]).toEqual([routes, events]);
    // Show me again hands the window back: the orchestrator is told, and the next change drives, whatever it was set to.
    t.drive!.setPresentation('background');
    expect(t.drive!.resume()).toBe(true);
    expect(t.notices.at(-1)).toEqual({ kind: 'oide-notice', notice: 'drive', state: 'resumed' });
    expect((await edit('Fix the footer')).ok).toBe(true);
    expect(t.routes).toHaveLength(routes + 1);
  });

  it('a click while a command waits for the window does not make it fail: it runs in the background, with no pulse', async () => {
    const t = setup({ presentation: 'drive' });
    const { board, cardId, second } = await boardWithCard(t);
    // The person clicks while the window rests on the board, before the move.
    t.dispatched.length = 0;
    t.whileResting(() => {
      expect(t.dispatched).not.toContain('artifacts.boardApply');
      expect(t.drive!.pause()).toBe(true);
    });
    expect((await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } })).ok).toBe(true);
    expect(await columnOf(t, board.id, cardId)).toBe(second);
    expect(t.driveEvents).toEqual([{ kind: 'drive', state: 'driving' }, { kind: 'drive', state: 'paused' }]);
  });

  it('the window stays theirs in a later turn of the same request, until the next request', async () => {
    const t = setup({ presentation: 'drive' });
    await t.drive!.before('drive', { to: 'screen', screen: 'wall' });
    t.drive!.pause();
    // The turn ends: the banner goes, and a notice wakes a later turn.
    t.drive!.turnEnded();
    expect(t.drive!.state).toBe('off');
    expect(t.drive!.modeFor('drive')).toBe('background');
    expect(t.drive!.resume()).toBe(false);
    t.drive!.newRequest();
    expect(t.drive!.modeFor()).toBe('drive');
  });

  it('a countdown still asks while the person has the window', async () => {
    const t = setup({ presentation: 'drive' });
    await t.drive!.before('drive', { to: 'screen', screen: 'wall' });
    t.drive!.pause();
    const change = () => t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { agents: { verification: { maxRounds: 2 } } } } });
    const cancelled = change();
    await t.answer('cancel');
    expect(await cancelled).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    const allowed = change();
    await t.answer('now');
    expect((await allowed).ok).toBe(true);
    expect(t.routes).toEqual([{ to: 'screen', screen: 'wall' }]);
  });

  it('a native picker does not open while the person has the window, also when they took it during its countdown', async () => {
    const t = setup({ presentation: 'drive' });
    const pick = (command: string) => t.svc.invoke(ORCH, { command, input: {} });
    const refused = { ok: false, error: { ...PICKER_WINDOW_TAKEN_REFUSAL } };
    const run = pick('dialog.pickFolder');
    await expect.poll(() => t.pills.length).toBe(1);
    expect(t.drive!.pause()).toBe(true);
    await t.answer('now');
    expect(await run).toEqual(refused);
    // From now on it is told why before any countdown.
    expect(await pick('dialog.pickFile')).toEqual(refused);
    expect(await pick('projects.open')).toEqual(refused);
    expect(t.pills).toEqual([]);
    expect(t.dispatched).toEqual([]);
    // What is never shown to the person stays refused with its own reason.
    expect(await pick('dialog.pickCli')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('an export that asks where to save does not run once the person has the window, before the call or while it rests', async () => {
    const exports = [
      { command: 'artifacts.export', input: { format: 'pdf' } },
      { command: 'artifacts.export', input: { format: 'png' } },
      { command: 'artifacts.export', input: { format: 'files' } },
      { command: 'artifacts.exportVideo', input: { options: { goal: 'Show the page' } } },
    ];
    for (const when of ['before', 'resting'] as const) {
      for (const { command, input } of exports) {
        const t = setup({ presentation: 'drive' });
        const design = await t.artifacts.create({ title: 'Landing', kind: 'design' });
        expect(Commands[command as CommandName].input.safeParse({ id: design.id, ...input }).success, command).toBe(true);
        if (when === 'before') {
          await t.drive!.before('drive', { to: 'screen', screen: 'wall' });
          expect(t.drive!.pause()).toBe(true);
        }
        if (when === 'resting') t.whileResting(() => expect(t.drive!.pause()).toBe(true));
        expect(await t.svc.invoke(ORCH, { command, input: { id: design.id, ...input } }), `${when} ${command}`).toEqual({ ok: false, error: { ...PICKER_WINDOW_TAKEN_REFUSAL } });
        expect(t.dispatched).toEqual([]);
        expect(t.routes).toHaveLength(1);
      }
    }
  });

  it('an export that opens no dialog goes on: to the clipboard, or a PNG or PDF the browser downloads', async () => {
    for (const [format, saveDialog, runs] of [['clipboard', true, true], ['pdf', false, true], ['png', false, true], ['files', false, false]] as const) {
      const t = setup({ presentation: 'drive', saveDialog });
      const design = await t.artifacts.create({ title: 'Landing', kind: 'design' });
      await t.drive!.before('drive', { to: 'screen', screen: 'wall' });
      t.drive!.pause();
      await t.svc.invoke(ORCH, { command: 'artifacts.export', input: { id: design.id, format } });
      expect(t.dispatched, format).toEqual(runs ? ['artifacts.export'] : []);
    }
  });

  it('drive mode: send back at most 2 routes to the Autopilot line on the send-back edge, then pulses its row', async () => {
    const t = setup({ presentation: 'drive' });
    const run = t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { agents: { verification: { maxRounds: 2 } } } } });
    // The countdown stays as it was (settings.update asks first); the window is already on the stage.
    await t.answer('now');
    expect((await run).ok).toBe(true);
    expect(t.db.settings.get().agents.verification.maxRounds).toBe(2);
    expect(t.routes).toEqual([{ to: 'autopilot', edge: 'checks-build' }]);
    expect(t.driveEvents).toEqual([
      { kind: 'drive', state: 'driving' },
      { kind: 'highlight', highlight: { kind: 'setting', setting: 'agents.verification.maxRounds' }, ms: 500 },
    ]);
  });

  it('drive mode: a ui.accent change still routes to Settings; autopilot.runs shows the screen on the same numbers', async () => {
    const t = setup({ presentation: 'drive' });
    const run = t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { ui: { accent: '#7FC8A9' } } } });
    await t.answer('now');
    expect((await run).ok).toBe(true);
    expect((await t.svc.invoke(ORCH, { command: 'autopilot.runs', input: { range: '30d', startedBy: 'any' } })).ok).toBe(true);
    expect(t.routes).toEqual([
      { to: 'settings', section: 'look' },
      { to: 'autopilot', range: '30d', by: 'any' },
    ]);
  });

  it('background mode: a line setting change and autopilot.runs never change the route', async () => {
    const t = setup({ presentation: 'background' });
    const run = t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { agents: { verification: { maxRounds: 2 } } } } });
    await t.answer('now');
    expect((await run).ok).toBe(true);
    expect((await t.svc.invoke(ORCH, { command: 'autopilot.runs', input: { range: '7d' } })).ok).toBe(true);
    expect(t.db.settings.get().agents.verification.maxRounds).toBe(2);
    expect(t.routes).toEqual([]);
    expect(t.driveEvents).toEqual([]);
  });

  it('background mode never moves the window nor highlights, and the command still runs', async () => {
    const t = setup({ presentation: 'background' });
    const { board, cardId, second } = await boardWithCard(t);
    expect((await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } })).ok).toBe(true);
    const setting = t.svc.invoke(ORCH, { command: 'settings.update', input: { patch: { orchestrator: { confirmSeconds: 9 } } } });
    await t.answer('now');
    expect((await setting).ok).toBe(true);
    expect(t.routes).toEqual([]);
    expect(t.driveEvents).toEqual([]);
    // There is no drive to take the window from.
    expect(t.drive!.pause()).toBe(false);
    expect(t.notices).toEqual([]);
  });

  it("the request's own mode wins over the default, both ways, and the next request goes back to the default", async () => {
    const t = setup({ presentation: 'drive' });
    const { board, cardId, second } = await boardWithCard(t);
    // "in the background" on the call (boardWithCard already passed mode: background): no route.
    expect(t.routes).toEqual([]);
    // set_presentation background for the request: no route either.
    t.drive!.setPresentation('background');
    await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: second }] } });
    expect(t.routes).toEqual([]);
    // "show me" on one call wins over the request's background.
    await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'update_card', cardId, title: 'Fix it' }] }, mode: 'drive' });
    expect(t.routes).toEqual([{ to: 'artifact', artifactId: board.id, cardId }]);
    // The person's next request: the default (drive) again.
    t.drive!.newRequest();
    expect(t.drive!.modeFor()).toBe('drive');

    const b = setup({ presentation: 'background' });
    const other = await boardWithCard(b);
    await b.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: other.board.id, ops: [{ op: 'move_card', cardId: other.cardId, column: other.second }] }, mode: 'drive' });
    expect(b.routes).toEqual([{ to: 'artifact', artifactId: other.board.id, cardId: other.cardId }]);
  });

  it('Stop ends the drive and the running turn', async () => {
    const t = setup({ presentation: 'drive' });
    const { board, cardId } = await boardWithCard(t);
    await t.svc.invoke(ORCH, { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'update_card', cardId, title: 'Fix it' }] } });
    await t.drive!.stop();
    expect(t.interrupted()).toBe(1);
    expect(t.driveEvents.at(-1)).toEqual({ kind: 'drive', state: 'off' });
  });

  it('a native picker is refused in the background, and in drive mode opens only after the countdown', async () => {
    const t = setup({ presentation: 'background' });
    expect(await t.svc.invoke(ORCH, { command: 'projects.open', input: {} })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await t.svc.invoke(ORCH, { command: 'dialog.pickCli', input: {}, mode: 'drive' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const run = t.svc.invoke(ORCH, { command: 'dialog.pickFolder', input: {}, mode: 'drive' });
    const pill = await t.answer('cancel');
    expect(pill.label).toBe('Open a folder picker for you');
    expect(await run).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  });
});
