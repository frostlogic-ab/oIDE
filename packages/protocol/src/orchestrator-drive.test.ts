import { describe, expect, it } from 'vitest';
import { Commands } from './ipc.js';
import { DRIVE_DIALOG_COMMANDS, orchestratorLeftOut, ORCHESTRATOR_LEFT_OUT } from './orchestrator-commands.js';
import { driveHighlightAfter, drivePlanFor, driveRouteAfter, isReadCommand, SETTINGS_KEY_SECTION } from './orchestrator-drive.js';
import { Settings } from './settings.js';
import { UI_SETTINGS_SECTIONS } from './ui-open.js';

const BOARD = 'art-board-1';

describe('driveRouteAfter: where the window goes on once Autopilot was switched on', () => {
  const on = { boardId: BOARD, enabled: true };
  const status = (enabled: boolean) => ({ paused: false, boards: [{ boardId: 'art-other', enabled: true }, { boardId: BOARD, enabled }] });

  it('a missing station: the board with its readiness panel', () => {
    expect(driveRouteAfter('autopilot.setEnabled', on, status(true), 1)).toEqual({ to: 'artifact', artifactId: BOARD, readiness: true });
  });

  it('none missing: it stays on the Autopilot screen', () => {
    expect(driveRouteAfter('autopilot.setEnabled', on, status(true), 0)).toBeUndefined();
  });

  it('the person declined the question, so Autopilot stayed off: it stays', () => {
    expect(driveRouteAfter('autopilot.setEnabled', on, undefined, 2)).toBeUndefined();
    expect(driveRouteAfter('autopilot.setEnabled', on, status(false), 2)).toBeUndefined();
  });

  it('switched off, or another command: it stays', () => {
    expect(driveRouteAfter('autopilot.setEnabled', { ...on, enabled: false }, status(true), 2)).toBeUndefined();
    expect(driveRouteAfter('autopilot.pause', { paused: true }, status(true), 2)).toBeUndefined();
  });
});

describe('drivePlanFor: where drive mode takes the window', () => {
  it('a card command opens its board on the card, which pulses', () => {
    expect(drivePlanFor('artifacts.boardApply', { id: BOARD, ops: [{ op: 'move_card', cardId: 'c_1', column: 'Done' }] })).toEqual({
      route: { to: 'artifact', artifactId: BOARD, cardId: 'c_1' },
      highlight: { kind: 'card', cardId: 'c_1' },
    });
    expect(drivePlanFor('artifacts.boardApprove', { id: BOARD, cardId: 'c_2', seen: 'x' })).toMatchObject({ highlight: { kind: 'card', cardId: 'c_2' } });
  });

  it('a new card opens the board, and pulses once the output names it', () => {
    const plan = drivePlanFor('artifacts.boardApply', { id: BOARD, ops: [{ op: 'add_card', title: 'New', column: 'Backlog' }] })!;
    expect(plan).toEqual({ route: { to: 'artifact', artifactId: BOARD } });
    expect(driveHighlightAfter(plan, 'artifacts.boardApply', { results: [{ op: 'add_card', cardId: 'c_9' }] })).toEqual({ kind: 'card', cardId: 'c_9' });
  });

  it('a design comment opens the design and pulses its newest pin', () => {
    expect(drivePlanFor('artifacts.setPins', { id: 'art-d', pins: [{ id: 'p1', n: 1 }, { id: 'p2', n: 2 }] })).toEqual({ route: { to: 'artifact', artifactId: 'art-d' }, highlight: { kind: 'pin', pinId: 'p2' } });
  });

  it('a settings change opens its Settings section', () => {
    expect(drivePlanFor('settings.update', { patch: { orchestrator: { driveSpeed: 'slow' } } })).toEqual({
      route: { to: 'settings', section: 'orchestrator' },
      highlight: { kind: 'settings', section: 'orchestrator' },
    });
    expect(drivePlanFor('settings.saveProjectConfig', { projectId: 'prj-1' })).toMatchObject({ route: { to: 'settings', section: 'projects', anchor: 'project', projectId: 'prj-1' } });
    expect(drivePlanFor('settings.saveProjectSetup', { projectId: 'prj-1', setup: 'npm ci' })).toMatchObject({ route: { to: 'settings', section: 'projects', anchor: 'setup', projectId: 'prj-1' } });
  });

  it("accepting or saving a project's checks opens that project's Checks block", () => {
    const where = { section: 'projects', anchor: 'checks', projectId: 'prj-1' };
    for (const input of [{ projectId: 'prj-1', hash: 'a'.repeat(64) }, { projectId: 'prj-1', checks: [] }]) {
      expect(drivePlanFor('hash' in input ? 'checks.accept' : 'checks.save', input)).toEqual({ route: { to: 'settings', ...where }, highlight: { kind: 'settings', ...where } });
    }
    // The other checks commands stay where the window is.
    expect(drivePlanFor('checks.forProject', { projectId: 'prj-1' })).toBeUndefined();
    expect(drivePlanFor('checks.run', { agentId: 'agt-1' })).toBeUndefined();
  });

  it('a change to a setting the Autopilot inspector shows opens its stage on the line and pulses its row', () => {
    expect(drivePlanFor('settings.update', { patch: { agents: { verification: { maxRounds: 2 } } } })).toEqual({
      route: { to: 'autopilot', edge: 'checks-build' },
      highlight: { kind: 'setting', setting: 'agents.verification.maxRounds' },
    });
    expect(drivePlanFor('settings.update', { patch: { agents: { verification: { reviewer: true } } } })).toEqual({
      route: { to: 'autopilot', node: 'review' },
      highlight: { kind: 'setting', setting: 'agents.verification.reviewer' },
    });
    // A project's own: that project comes into scope.
    expect(drivePlanFor('settings.update', { patch: { agents: { landing: { mode: { 'prj-1': 'merge_main' } } } } })).toEqual({
      route: { to: 'autopilot', node: 'landing', projectId: 'prj-1' },
      highlight: { kind: 'setting', setting: 'agents.landing.mode.prj-1' },
    });
  });

  it('any other settings change still opens Settings: ui.accent, or line settings on two stages', () => {
    expect(drivePlanFor('settings.update', { patch: { ui: { accent: '#7FC8A9' } } })).toEqual({ route: { to: 'settings', section: 'look' }, highlight: { kind: 'settings', section: 'look' } });
    expect(drivePlanFor('settings.update', { patch: { agents: { verification: { reviewer: true, checks: true } } } })).toMatchObject({ route: { to: 'settings', section: 'agents' } });
  });

  it('autopilot.runs shows the screen on the same range, project and starter; the switch and Pause go to their stages', () => {
    expect(isReadCommand('autopilot.runs')).toBe(true);
    expect(drivePlanFor('autopilot.runs', { range: '30d', projectId: 'prj-1', startedBy: 'any' })).toEqual({ route: { to: 'autopilot', range: '30d', projectId: 'prj-1', by: 'any' } });
    expect(drivePlanFor('autopilot.runs', { range: '7d' })).toEqual({ route: { to: 'autopilot', range: '7d' } });
    expect(drivePlanFor('autopilot.setEnabled', { boardId: BOARD, enabled: true })).toEqual({ route: { to: 'autopilot', node: 'approved' } });
    expect(drivePlanFor('autopilot.pause', { paused: true })).toEqual({ route: { to: 'autopilot', node: 'dispatch' } });
  });

  it('every settings key maps to a real Settings section', () => {
    for (const [key, section] of Object.entries(SETTINGS_KEY_SECTION)) {
      expect(Object.keys(Settings.shape), key).toContain(key);
      expect(UI_SETTINGS_SECTIONS, key).toContain(section);
    }
  });

  it('a review or merge command opens Review on that branch', () => {
    expect(drivePlanFor('git.mergeLocal', { agentId: 'agt-1' })).toEqual({ route: { to: 'review', agentId: 'agt-1' } });
    expect(drivePlanFor('review.addComment', { agentId: 'agt-1', path: 'a.ts', body: 'x' })).toEqual({ route: { to: 'review', agentId: 'agt-1' } });
  });

  it('reads and unknown commands stay where the window is', () => {
    expect(isReadCommand('artifacts.list')).toBe(true);
    expect(drivePlanFor('artifacts.list', {})).toBeUndefined();
    expect(drivePlanFor('agents.events', { agentId: 'agt-1' })).toBeUndefined();
    expect(drivePlanFor('terminal.write', { id: 't', data: 'x' })).toBeUndefined();
  });

  it('names only registered commands', () => {
    for (const name of Object.keys(DRIVE_DIALOG_COMMANDS)) expect(Object.hasOwn(Commands, name), name).toBe(true);
    for (const name of ['git.mergeLocal', 'git.push', 'git.openPr', 'review.addComment', 'artifacts.setPins', 'artifacts.boardApprove', 'agents.stopForCard']) expect(Object.hasOwn(Commands, name), name).toBe(true);
  });
});

describe('native pickers in drive mode', () => {
  it('stay left out in the background and run in drive mode, never the CLI picker or attachments', () => {
    expect(orchestratorLeftOut('dialog.pickFolder')).toBeTruthy();
    expect(orchestratorLeftOut('dialog.pickFolder', undefined, true)).toBeUndefined();
    expect(orchestratorLeftOut('projects.open', {}, true)).toBeUndefined();
    expect(orchestratorLeftOut('dialog.pickCli', undefined, true)).toBeTruthy();
    expect(orchestratorLeftOut('dialog.pickFiles', undefined, true)).toBeTruthy();
    expect(orchestratorLeftOut('orchestrator.drive', undefined, true)).toBe(ORCHESTRATOR_LEFT_OUT['orchestrator.drive']);
  });
});
