import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Commands, type CommandName } from './ipc.js';
import { CONFIRM_COMMANDS } from './orchestrator-approvals.js';
import {
  commandArea,
  commandInputSchema,
  listOrchestratorCommands,
  OideCommandsInput,
  OideInvokeInput,
  OIDE_COMMANDS_LIMIT,
  orchestratorCommandNames,
  orchestratorLeftOut,
  ORCHESTRATOR_LEFT_OUT,
  parseCommandDocs,
  patchesNotificationsPause,
  type ListedCommand,
} from './orchestrator-commands.js';

const IPC_SOURCE = readFileSync(fileURLToPath(new URL('./ipc.ts', import.meta.url)), 'utf8');
const docs = parseCommandDocs(IPC_SOURCE);
const names = Object.keys(Commands) as CommandName[];

describe('command descriptions (the JSDoc in ipc.ts)', () => {
  it('every command in Commands has one: write a JSDoc above a new command, it is what the orchestrator reads', () => {
    const missing = names.filter((n) => !docs[n]);
    expect(missing, `Commands without a JSDoc in packages/protocol/src/ipc.ts: ${missing.join(', ')}`).toEqual([]);
  });

  it('parses only commands, as one line, joining two blocks in a row and ending at a blank line', () => {
    expect(Object.keys(docs).every((n) => n in Commands)).toBe(true);
    expect(docs['git.pull']).toMatch(/^`git pull --ff-only` in the main checkout\./);
    expect(docs['git.prAvailable']).toContain('Without `projectId`');
    expect(docs['git.prAvailable']).toContain('Whether PRs can be opened');
    expect(Object.values(docs).every((d) => !d.includes('\n') && !d.includes('*/'))).toBe(true);
    const src = [
      'export const Commands = {',
      '  /**',
      '   * First line,',
      '   * second line.',
      '   */',
      "  'a.one': cmd(Void, Ok),",
      '  /** Lost to the blank line. */',
      '',
      "  'a.two': cmd(Void, Ok),",
      '  /** Kept across a line comment. */',
      '  // a group heading',
      "  'a.three': cmd(Void, Ok),",
      '} as const;',
      "  /** After the object. */\n  'a.four': cmd(Void, Ok),",
    ].join('\r\n');
    expect(parseCommandDocs(src)).toEqual({ 'a.one': 'First line, second line.', 'a.three': 'Kept across a line comment.' });
    expect(parseCommandDocs('nothing here')).toEqual({});
  });
});

describe('oide_commands', () => {
  it('lists every command in Commands, by area, each with a JSON Schema of its input', () => {
    const overview = listOrchestratorCommands({}, docs);
    if (!('areas' in overview)) throw new Error('expected the area overview');
    const listed = overview.areas.flatMap((a) => a.commands);
    expect(new Set(listed)).toEqual(new Set(orchestratorCommandNames()));
    for (const a of overview.areas) for (const c of a.commands) expect(commandArea(c)).toBe(a.area);

    const full: ListedCommand[] = [];
    for (const { area } of overview.areas) {
      const r = listOrchestratorCommands({ area }, docs);
      if (!('commands' in r)) throw new Error('expected commands');
      // An area bigger than one page is read through search; every area today fits after paging by search.
      full.push(...r.commands);
      if (r.total > r.commands.length) {
        for (const n of orchestratorCommandNames().filter((x) => commandArea(x) === area).slice(OIDE_COMMANDS_LIMIT)) {
          const one = listOrchestratorCommands({ search: n }, docs);
          if ('commands' in one) full.push(...one.commands.filter((c) => c.name === n));
        }
      }
    }
    const every = new Set(full.map((c) => c.name));
    for (const n of names) {
      if (orchestratorLeftOut(n)) {
        expect(every.has(n), n).toBe(false);
        continue;
      }
      expect(every.has(n), n).toBe(true);
    }
    for (const c of full) {
      expect(c.description, c.name).toBeTruthy();
      expect(typeof c.input, c.name).toBe('object');
      expect(c.input.$schema, c.name).toBeUndefined();
    }
  });

  it('draws every input schema (no command falls back to an empty schema)', () => {
    const empty = names.filter((n) => Object.keys(commandInputSchema(n)).length === 0);
    expect(empty).toEqual([]);
    expect(commandInputSchema('agents.archive')).toMatchObject({ type: 'object', properties: { agentId: { type: 'string' } }, required: ['agentId'] });
  });

  it('searches names and descriptions with every word, names first, and says when it cut', () => {
    const r = listOrchestratorCommands({ search: 'merge' }, docs);
    if (!('commands' in r)) throw new Error('expected commands');
    expect(r.commands[0]!.name.toLowerCase()).toContain('merge');
    expect(r.commands.map((c) => c.name)).toContain('git.mergeLocal');
    const both = listOrchestratorCommands({ search: 'board apply' }, docs);
    expect('commands' in both && both.commands.map((c) => c.name)).toContain('artifacts.boardApply');
    const none = listOrchestratorCommands({ search: 'zzqqxx' }, docs);
    expect(none).toMatchObject({ commands: [], total: 0 });
    const lots = listOrchestratorCommands({ search: 'the' }, docs);
    if (!('commands' in lots)) throw new Error('expected commands');
    expect(lots.commands.length).toBe(OIDE_COMMANDS_LIMIT);
    expect(lots.note).toMatch(/more matched/);
  });

  it('lists one area (with or without ".*") and names the areas for an unknown one', () => {
    const r = listOrchestratorCommands({ area: 'settings.*' }, docs);
    if (!('commands' in r)) throw new Error('expected commands');
    expect(r.commands.every((c) => c.area === 'settings')).toBe(true);
    expect(r.commands.find((c) => c.name === 'settings.update')?.countdown).toBe('Change settings');
    expect(r.commands.find((c) => c.name === 'settings.get')?.countdown).toBeUndefined();
    expect(listOrchestratorCommands({ area: 'nope' }, docs)).toMatchObject({ total: 0, note: expect.stringMatching(/No area is named "nope"\. Areas: .*agents/) });
  });

  it('marks a countdown that applies to some input only', () => {
    const r = listOrchestratorCommands({ search: 'agents.spawn' }, docs);
    expect('commands' in r && r.commands.find((c) => c.name === 'agents.spawn')?.countdown).toBe('Start an agent in Bypass mode (only for some input)');
  });

  it('takes strict inputs', () => {
    expect(OideCommandsInput.safeParse({ search: 'card', area: 'artifacts' }).success).toBe(true);
    expect(OideCommandsInput.safeParse({ query: 'card' }).success).toBe(false);
    expect(OideInvokeInput.safeParse({ command: 'agents.list' }).success).toBe(true);
    expect(OideInvokeInput.safeParse({ command: 'settings.get', path: 'agents.autopilot' }).success).toBe(true);
    expect(OideInvokeInput.safeParse({ command: 'agents.list', full: true }).success).toBe(true);
    expect(OideInvokeInput.safeParse({ command: '', input: {} }).success).toBe(false);
    expect(OideInvokeInput.safeParse({ command: 'agents.list', input: {}, extra: 1 }).success).toBe(false);
  });
});

describe('ORCHESTRATOR_LEFT_OUT', () => {
  it('names registered commands only, each with a reason, and never one with a countdown', () => {
    for (const [name, reason] of Object.entries(ORCHESTRATOR_LEFT_OUT)) {
      expect(names, name).toContain(name);
      expect(reason.length, name).toBeGreaterThan(10);
      expect(Object.hasOwn(CONFIRM_COMMANDS, name), name).toBe(false);
    }
  });

  it('leaves out what the window reports about itself, a press of push-to-talk included', () => {
    for (const n of ['telemetry.track', 'app.reportError', 'voice.pressed']) {
      expect(orchestratorLeftOut(n), n).toMatch(/nothing for you to report/);
      expect(orchestratorCommandNames(), n).not.toContain(n);
    }
  });

  it('leaves out every vault.* command: a new one must be added to ORCHESTRATOR_LEFT_OUT', () => {
    const vault = names.filter((n) => n.startsWith('vault.'));
    expect(vault).toEqual(expect.arrayContaining(['vault.status', 'vault.create', 'vault.unlock', 'vault.lock', 'vault.recover', 'vault.replaceRecoveryCode', 'vault.confirmTab']));
    expect(vault).toEqual(expect.arrayContaining(['listEntries', 'readEntry', 'addEntry', 'makeSshKey', 'editEntry', 'replaceValue', 'removeEntry', 'reveal', 'listRequests', 'answerRequest', 'listAccess', 'giveAccess', 'revokeAccess', 'listUses'].map((c) => `vault.${c}`)));
    expect(vault.filter((n) => !Object.hasOwn(ORCHESTRATOR_LEFT_OUT, n)), 'Add these to ORCHESTRATOR_LEFT_OUT').toEqual([]);
    // In drive mode too, where some left-out commands run.
    for (const n of vault) expect(orchestratorLeftOut(n, {}, true), n).toMatch(/person's alone/);
    expect(listOrchestratorCommands({ area: 'vault' }, docs)).toMatchObject({ commands: [], total: 0 });
  });

  it("keeps the person's own answers and sign-in theirs", () => {
    for (const n of ['orchestrator.confirmAnswer', 'cli.openSignIn', 'accounts.openSignIn', 'dialog.pickFolder']) expect(orchestratorLeftOut(n), n).toBeTruthy();
    for (const n of ['settings.update', 'artifacts.boardApply', 'git.mergeLocal', 'toString', 'constructor']) expect(orchestratorLeftOut(n), n).toBeUndefined();
  });

  it('leaves out a settings change that names bypassApprovals, alone or among other keys', () => {
    for (const orchestrator of [{ bypassApprovals: true }, { bypassApprovals: false }, { bypassApprovals: null }, { confirmSeconds: 9, bypassApprovals: true }]) {
      expect(orchestratorLeftOut('settings.update', { patch: { ui: { accent: '#7FC8A9' }, orchestrator } })).toMatch(/Only the person can change .*Settings › Orchestrator/);
    }
    for (const patch of [{ orchestrator: { confirmSeconds: 9 } }, { ui: {} }, { orchestrator: null }, {}]) expect(orchestratorLeftOut('settings.update', { patch })).toBeUndefined();
  });

  it("leaves out the window's own trust question, not trusting or untrusting", () => {
    expect(orchestratorLeftOut('projects.trust', { projectId: 'p1', trusted: true, ask: true })).toMatch(/Leave ask out/);
    expect(orchestratorLeftOut('projects.trust', { projectId: 'p1', trusted: true })).toBeUndefined();
    expect(orchestratorLeftOut('projects.trust', { projectId: 'p1', trusted: false })).toBeUndefined();
  });

  it('tells a settings change that sets or resets the pause of notifications, and does not leave it out', () => {
    const pausing = [
      { agents: { notifications: { snoozedUntil: 9_999_999_999_999 } } },
      { agents: { notifications: { snoozedUntil: 0 } } },
      { ui: { accent: '#7FC8A9' }, agents: { maxRunning: 4, notifications: { badge: false, snoozedUntil: null } } },
      { agents: { notifications: null } },
      { agents: null },
    ];
    for (const patch of pausing) {
      expect(patchesNotificationsPause({ patch }), JSON.stringify(patch)).toBe(true);
      expect(orchestratorLeftOut('settings.update', { patch })).toBeUndefined();
    }
    for (const patch of [{}, null, { ui: null }, { agents: {} }, { agents: 'x' }, { agents: { notifications: {} } }, { agents: { notifications: { badge: false } } }, { snoozedUntil: 1 }]) {
      expect(patchesNotificationsPause({ patch }), JSON.stringify(patch)).toBe(false);
    }
    expect(patchesNotificationsPause(undefined)).toBe(false);
  });

  it('leaves out every sign-in, and a picker call with no path while the same command with a path runs', () => {
    for (const n of ['cli.openSignIn', 'accounts.openSignIn', 'providers.openSignIn']) expect(orchestratorLeftOut(n), n).toMatch(/Sign-in is the person's own/);
    // The section that has that sign-in; `providers.openSignIn` is for any CLI.
    for (const n of ['cli.openSignIn', 'accounts.openSignIn']) expect(orchestratorLeftOut(n), n).toContain('Show them Settings › Claude Code with ui_open');
    for (const section of ['Claude Code', 'Antigravity', 'Codex']) expect(orchestratorLeftOut('providers.openSignIn')).toContain(`Settings › ${section}`);
    expect(orchestratorLeftOut('projects.open', {})).toMatch(/folder picker/);
    expect(orchestratorLeftOut('projects.open', { path: '  ' })).toMatch(/folder picker/);
    expect(orchestratorLeftOut('projects.open', { path: 'C:/repo' })).toBeUndefined();
    expect(orchestratorLeftOut('extensions.addFromFolder', { devMode: false })).toMatch(/folder picker/);
    // Without its input it is listed (the name alone is not refused).
    expect(orchestratorLeftOut('projects.open')).toBeUndefined();
    expect(orchestratorCommandNames()).toContain('projects.open');
  });
});
