import { lineStageOfPatch } from './autopilot-line.js';
import type { DriveHighlight, UiOpenRequest, UiSettingsAnchor, UiSettingsSection } from './ui-open.js';
import { UsageRange } from './usage.js';

/**
 * Drive mode (ADR 0059, wiki orchestrator.md › Drive or background): before each `oide_invoke` main routes the window
 * to where the person would run the command, and after it pulses what changed. This is the map from a command (and
 * its input) to that place: a card command opens its board on the card, a design comment opens the design, a settings
 * change opens its Settings section (one the Autopilot inspector shows: that stage of the line, `lineSettingsPlan`), a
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

/** True for a command that only reads: drive mode does not refuse it while paused, and routes only for `SHOWN_READS`. */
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
  if (command === 'settings.saveProjectPermissions') return settingsPlan('perms');
  if (command === 'settings.saveTechnique' || command === 'settings.deleteTechnique') return settingsPlan('tech');
  if (command === 'settings.saveCustomModel' || command === 'settings.deleteCustomModel' || command === 'settings.testCustomModel') return settingsPlan('models');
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
