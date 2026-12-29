import { lineStageOfPatch, settingsPatchLeaves } from './autopilot-line.js';
import { UI_SETTINGS_ANCHOR_SECTION, type DriveHighlight, type UiOpenRequest, type UiSettingsAnchor, type UiSettingsSection } from './ui-open.js';
import { UsageRange } from './usage.js';

/**
 * Drive mode (ADR 0059, wiki orchestrator.md › Drive or background): before each `oide_invoke` main routes the window
 * to where the person would run the command, and after it pulses what changed. This is the map from a command (and
 * its input) to that place: a card command opens its board on the card, a design comment opens the design, a settings
 * change opens its Settings section (one the Autopilot inspector shows: that stage of the line, `lineSettingsPlan`),
 * accepting or saving a project's checks opens its Checks block, a
 * review or merge opens Review on that branch, `autopilot.runs` opens the Autopilot screen on the same numbers. A
 * command it does not know, or one that only reads, has no plan: it runs where the window is.
 */
export interface DrivePlan {
  /** Where the window goes before the command runs. */
  route: UiOpenRequest;
  /** What pulses once it ran (`driveHighlightAfter` adds what only its output names, such as a new card). */
  highlight?: DriveHighlight;
}

/** A command whose last word reads only (`artifacts.list`, `agents.events`): no route (the transcript's rule). */
const READ_COMMAND = /\.(list|get|status|read|search|events|find|preview|summary|info|comments|viewed|evidence|designs|uses|pins|folders|files)[A-Z]?[A-Za-z]*$/;

/** Reads that drive mode still shows: the screen with the same numbers the orchestrator reads. */
const SHOWN_READS: ReadonlySet<string> = new Set(['autopilot.runs']);

/** True for a command that only reads: drive mode routes only for `SHOWN_READS`. */
export function isReadCommand(command: string): boolean {
  return READ_COMMAND.test(command) || SHOWN_READS.has(command);
}

/** A top-level settings key → the Settings section that edits it (`settings.update { patch }`). */
export const SETTINGS_KEY_SECTION: Readonly<Record<string, UiSettingsSection>> = {
  claude: 'cli',
  accounts: 'cli',
  models: 'models',
  antigravity: 'antigravity',
  codex: 'codex',
  agents: 'agents',
  spawn: 'agents',
  orchestrator: 'orchestrator',
  techniques: 'tech',
  permissions: 'perms',
  artifacts: 'artifacts',
  marketplace: 'ext',
  keybindings: 'keys',
  ui: 'look',
  editor: 'editor',
  privacy: 'privacy',
  updates: 'updates',
};

/** Board ops that name an existing card (the board opens on it and it pulses). */
const CARD_OPS: ReadonlySet<string> = new Set(['update_card', 'move_card', 'add_comment', 'delete_comment', 'link_agent', 'unlink_agent', 'link_artifact', 'unlink_artifact']);

/** Review and merge commands on an agent's branch: Review opens on it. */
const REVIEW_COMMANDS: ReadonlySet<string> = new Set([
  'review.addComment',
  'review.updateComment',
  'review.deleteComment',
  'review.sendFeedback',
  'review.requestReview',
  'git.mergeLocal',
  'git.push',
  'git.openPr',
  'git.pushToPr',
  'git.askToResolve',
  'git.discard',
]);

/** Agent commands that leave the agent gone from Focus: the Wall instead. */
const AGENT_GONE: ReadonlySet<string> = new Set(['agents.archive', 'agents.remove', 'agents.deletePermanently']);

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : undefined;
}

function settingsPlan(section: UiSettingsSection, anchor?: UiSettingsAnchor, projectId?: string): DrivePlan {
  const where = { section, ...(anchor ? { anchor } : {}), ...(projectId ? { projectId } : {}) };
  return { route: { to: 'settings', ...where }, highlight: { kind: 'settings', ...where } };
}

/**
 * A `settings.update` whose patch touches only settings the Autopilot inspector shows, all on one stage (or the
 * send-back edge) and for one project: the Autopilot screen on that stage, with that project in scope, and the
 * first changed row pulses. Undefined for any other patch (Settings opens instead).
 */
export function lineSettingsPlan(patch: unknown): DrivePlan | undefined {
  const first = lineStageOfPatch(patch);
  if (!first) return undefined;
  return {
    route: { to: 'autopilot', ...(first.node ? { node: first.node } : { edge: first.edge! }), ...(first.projectId ? { projectId: first.projectId } : {}) },
    highlight: { kind: 'setting', setting: first.setting },
  };
}

/** Settings kept per project (`<path>.<projectId>`) → their block in Settings › Projects. */
const PROJECT_SETTING_ANCHORS: Readonly<Record<string, UiSettingsAnchor>> = {
  'agents.landing.mode': 'landing',
  'agents.landing.localMerge': 'landing',
  'agents.landing.batch': 'landing',
  'agents.landing.autoMerge': 'landing',
  'agents.landing.keepBoth': 'keep-both',
  'agents.verification.gateBatch': 'checks',
  'agents.autopilot.models': 'project',
  'agents.autopilot.extensions': 'project',
  'agents.worktrees.pool': 'project',
};

/** The other settings that have a block of their own to scroll to; the first path a setting is, or is inside of. */
const SETTING_ANCHORS: ReadonlyArray<readonly [path: string, anchor: UiSettingsAnchor]> = [
  ['agents.maxRunning', 'max-running'],
  ['agents.landing', 'agent-landing'],
  ['agents.autoFixPrs', 'agent-landing'],
  ['agents.verification', 'verify'],
  ['agents.autopilot', 'autopilot'],
  ['permissions.humanPaths', 'human-paths'],
  ['orchestrator.bypassApprovals', 'orchestrator-approvals'],
];

type SettingsPlace = Extract<UiOpenRequest, { to: 'settings' }>;

/** The block of Settings that holds the setting at `path`, or its section when it has no block. */
function settingPlace(path: string): SettingsPlace | undefined {
  for (const [own, anchor] of Object.entries(PROJECT_SETTING_ANCHORS)) {
    if (path !== own && !path.startsWith(`${own}.`)) continue;
    const projectId = str(path.slice(own.length + 1).split('.')[0]);
    return projectId ? { to: 'settings', section: 'projects', anchor, projectId } : { to: 'settings', section: 'projects' };
  }
  const anchor = SETTING_ANCHORS.find(([own]) => path === own || path.startsWith(`${own}.`))?.[1];
  if (anchor) return { to: 'settings', section: UI_SETTINGS_ANCHOR_SECTION[anchor], anchor };
  const key = path.split('.')[0]!;
  return Object.hasOwn(SETTINGS_KEY_SECTION, key) ? { to: 'settings', section: SETTINGS_KEY_SECTION[key]! } : undefined;
}

/**
 * Where in Settings the person makes the change `command` asked for: what the panel links to when it was refused. Always
 * Settings, also for a setting the Autopilot line shows. A patch of several settings opens the first one with a block of
 * its own. Undefined for a command that is not about a setting or a project.
 */
export function settingsPlaceOf(command: string, input: unknown): SettingsPlace | undefined {
  const i = obj(input);
  if (command === 'settings.update') {
    const places = settingsPatchLeaves(i.patch).flatMap((l) => settingPlace(l.path) ?? []);
    return places.find((p) => p.anchor) ?? places[0] ?? { to: 'settings' };
  }
  const projectId = str(i.projectId);
  if (projectId && command.startsWith('checks.')) return { to: 'settings', section: 'projects', anchor: 'checks', projectId };
  if (projectId && command.startsWith('projects.')) return { to: 'settings', section: 'projects', anchor: 'project', projectId };
  const route = drivePlanFor(command, input)?.route;
  return route?.to === 'settings' ? route : undefined;
}

/** Where drive mode takes the window before `command` runs with `input` (already parsed), or undefined: stay. */
export function drivePlanFor(command: string, input: unknown): DrivePlan | undefined {
  const i = obj(input);
  // Past runs: the Autopilot screen over the same range, project and starter, so the person sees what it reads.
  if (command === 'autopilot.runs') {
    const range = UsageRange.safeParse(i.range);
    const projectId = str(i.projectId);
    return { route: { to: 'autopilot', ...(range.success ? { range: range.data } : {}), ...(projectId ? { projectId } : {}), ...(i.startedBy === 'any' ? { by: 'any' as const } : {}) } };
  }
  if (READ_COMMAND.test(command)) return undefined;
  const area = command.slice(0, command.indexOf('.'));

  // Cards: the board opens on the card, which pulses.
  if (command === 'artifacts.boardApply') {
    const boardId = str(i.id);
    if (!boardId) return undefined;
    const ops = Array.isArray(i.ops) ? i.ops.map(obj) : [];
    const op = ops.find((o) => typeof o.op === 'string' && CARD_OPS.has(o.op) && str(o.cardId));
    const cardId = op ? str(op.cardId)! : undefined;
    return cardId ? { route: { to: 'artifact', artifactId: boardId, cardId }, highlight: { kind: 'card', cardId } } : { route: { to: 'artifact', artifactId: boardId } };
  }
  if (command === 'artifacts.boardApprove' || command === 'agents.stopForCard') {
    const boardId = str(command === 'agents.stopForCard' ? i.boardId : i.id);
    const cardId = str(i.cardId);
    if (!boardId || !cardId) return undefined;
    return { route: { to: 'artifact', artifactId: boardId, cardId }, highlight: { kind: 'card', cardId } };
  }
  // Design comments: the design opens, and its newest pin pulses.
  if (command === 'artifacts.setPins') {
    const artifactId = str(i.id);
    if (!artifactId) return undefined;
    const pins = (Array.isArray(i.pins) ? i.pins.map(obj) : []).filter((p) => str(p.id) && typeof p.n === 'number');
    const newest = pins.sort((a, b) => (b.n as number) - (a.n as number))[0];
    return { route: { to: 'artifact', artifactId }, ...(newest ? { highlight: { kind: 'pin', pinId: str(newest.id)! } } : {}) };
  }
  if (command === 'artifacts.delete' || command === 'artifacts.folderCreate' || command === 'artifacts.place') return { route: { to: 'screen', screen: 'artifacts' } };
  if (area === 'artifacts') {
    const artifactId = str(i.id);
    return artifactId ? { route: { to: 'artifact', artifactId } } : undefined;
  }

  // Settings: the section (and block) that edits it.
  if (command === 'settings.update') {
    const line = lineSettingsPlan(i.patch);
    if (line) return line;
    const key = Object.keys(obj(i.patch)).find((k) => Object.hasOwn(SETTINGS_KEY_SECTION, k));
    return key ? settingsPlan(SETTINGS_KEY_SECTION[key]!) : undefined;
  }
  if (command === 'settings.saveProjectConfig' || command === 'settings.saveProjectDesignRules') {
    const projectId = str(i.projectId);
    return projectId ? settingsPlan('projects', 'project', projectId) : settingsPlan('projects');
  }
  // The project's checks: their block in Settings › Projects, with every command on the screen before the question.
  if (command === 'checks.accept' || command === 'checks.save') {
    const projectId = str(i.projectId);
    return projectId ? settingsPlan('projects', 'checks', projectId) : settingsPlan('projects');
  }
  if (command === 'settings.saveProjectSetup') return settingsPlan('projects', 'setup', str(i.projectId));
  if (command === 'settings.saveProjectPermissions') return settingsPlan('perms');
  if (command === 'settings.saveTechnique' || command === 'settings.deleteTechnique') return settingsPlan('tech');
  if (command === 'settings.saveCustomModel' || command === 'settings.deleteCustomModel' || command === 'settings.testCustomModel') return settingsPlan('models');
  if (area === 'push') return settingsPlan('notify');
  if (command === 'orchestrator.start' || command === 'orchestrator.stop') return settingsPlan('orchestrator');

  // Review and merge: Review on that branch.
  if (REVIEW_COMMANDS.has(command)) {
    const agentId = str(i.agentId);
    return agentId ? { route: { to: 'review', agentId } } : undefined;
  }

  // Agents: Focus on the agent; a new one or one that leaves: the Wall.
  if (command === 'agents.spawn' || AGENT_GONE.has(command)) return { route: { to: 'screen', screen: 'wall' } };
  if (area === 'agents') {
    const agentId = str(i.agentId);
    return agentId ? { route: { to: 'agent', agentId } } : undefined;
  }

  // The Autopilot switch of a board is the Approved stage's; Pause every board is Dispatch's.
  if (command === 'autopilot.setEnabled') return { route: { to: 'autopilot', node: 'approved' } };
  if (command === 'autopilot.pause') return { route: { to: 'autopilot', node: 'dispatch' } };
  if (area === 'autopilot') return { route: { to: 'screen', screen: 'autopilot' } };
  return undefined;
}

/**
 * Where drive mode takes the window once `command` ran, when its answer calls for another place than `drivePlanFor`
 * picked before it: Autopilot that went on while a station is missing (`missing`, how many) opens the board with its
 * readiness panel, as the board's own switch does. Undefined: the window stays. That is also so when Autopilot is not
 * on in the answer (`output`, undefined when the person declined the question), and when it was switched off.
 */
export function driveRouteAfter(command: string, input: unknown, output: unknown, missing: number): UiOpenRequest | undefined {
  const boardId = autopilotSwitchedOn(command, input, output);
  return boardId && missing > 0 ? { to: 'artifact', artifactId: boardId, readiness: true } : undefined;
}

/** The board `autopilot.setEnabled` switched on, as its answer says; undefined for anything else. */
export function autopilotSwitchedOn(command: string, input: unknown, output: unknown): string | undefined {
  if (command !== 'autopilot.setEnabled') return undefined;
  const i = obj(input);
  const boardId = str(i.boardId);
  const boards = obj(output).boards;
  const on = i.enabled === true && Array.isArray(boards) && boards.map(obj).some((b) => b.boardId === boardId && b.enabled === true);
  return on ? boardId : undefined;
}

/**
 * What pulses after the command ran: the plan's own highlight, else what the output names (the card a board batch
 * added, which had no id before).
 */
export function driveHighlightAfter(plan: DrivePlan, command: string, output: unknown): DriveHighlight | undefined {
  if (plan.highlight) return plan.highlight;
  if (command === 'artifacts.boardApply') {
    const results = Array.isArray(obj(output).results) ? (obj(output).results as unknown[]).map(obj) : [];
    const cardId = results.map((r) => str(r.cardId)).find(Boolean);
    if (cardId) return { kind: 'card', cardId };
  }
  return undefined;
}
