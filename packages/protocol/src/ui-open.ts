import { z } from 'zod';
import { Id } from './id.js';

/**
 * `ui_open` (ADR 0059, wiki orchestrator.md › Showing the person something): the orchestrator's MCP tool that moves
 * the window for the person ("show me the design", "open that card", "go to the Wall"). Only the orchestrator agent
 * is offered it. Main checks the ids against live state and sends the active window a `ui.open` request, which the
 * renderer opens with its router (`stores/router.ts`).
 */
export const UI_OPEN_TOOL = 'ui_open';

/** The screens `ui_open { target: 'screen' }` opens: every screen that needs no id (Focus and Review take an agent). */
export const UI_SCREENS = ['wall', 'spawn', 'source-control', 'autopilot', 'files', 'artifacts', 'marketplace', 'settings', 'usage'] as const;
export const UiScreen = z.enum(UI_SCREENS);
export type UiScreen = z.infer<typeof UiScreen>;

/** Settings sections, as the Settings screen's nav names them (`screens/Settings/index.tsx` `SECTIONS`; a test keeps them equal). */
export const UI_SETTINGS_SECTIONS = ['cli', 'models', 'antigravity', 'codex', 'agents', 'orchestrator', 'tech', 'perms', 'projects', 'artifacts', 'ext', 'keys', 'look', 'editor', 'privacy', 'updates', 'diag'] as const;
export const UiSettingsSection = z.enum(UI_SETTINGS_SECTIONS);
export type UiSettingsSection = z.infer<typeof UiSettingsSection>;

/** Blocks of Settings to scroll to (the router's `SettingsAnchor`; a test keeps them equal). */
export const UI_SETTINGS_ANCHORS = ['project', 'checks', 'landing', 'keep-both', 'leftovers', 'verify', 'autopilot', 'human-paths', 'agent-landing'] as const;
export const UiSettingsAnchor = z.enum(UI_SETTINGS_ANCHORS);
export type UiSettingsAnchor = z.infer<typeof UiSettingsAnchor>;

/** The section each block is in: `ui_open` opens it when only the anchor is given, and refuses another section. */
export const UI_SETTINGS_ANCHOR_SECTION: Readonly<Record<UiSettingsAnchor, UiSettingsSection>> = {
  project: 'projects',
  checks: 'projects',
  landing: 'projects',
  'keep-both': 'projects',
  leftovers: 'projects',
  verify: 'agents',
  autopilot: 'agents',
  'agent-landing': 'agents',
  'human-paths': 'perms',
};

/** Anchors shown once per project (Settings › Projects): they need `projectId`. */
export const UI_PER_PROJECT_ANCHORS: ReadonlySet<UiSettingsAnchor> = new Set(['project', 'checks', 'landing', 'keep-both', 'leftovers']);

/** A board card id. */
const CardId = z.string().min(1).max(64);

/**
 * Drive or background for one call (`ui_open`, `oide_invoke`): the person asked "show me" or "in the background" for
 * this request. Unset: the request's mode (`set_presentation`), else Settings › Orchestrator's default. The same enum
 * as `OrchestratorPresentation` (orchestrator.ts), kept here so this file needs nothing of that one.
 */
export const UiCallMode = z.enum(['drive', 'background']);
const mode = UiCallMode.optional();

/** What the orchestrator asks `ui_open` to show. Each target takes only its own fields (strict). */
export const UiOpenInput = z.discriminatedUnion('target', [
  /** A screen that needs no id; `id` is the screen. */
  z.object({ target: z.literal('screen'), id: UiScreen, mode }).strict(),
  /** An artifact's view (a design, doc, whiteboard, board or research). */
  z.object({ target: z.literal('artifact'), id: Id, mode }).strict(),
  /** A card on its board: the board opens on that card. */
  z.object({ target: z.literal('card'), id: CardId, boardId: Id, mode }).strict(),
  /** An agent: in Focus, or an artifact agent in its artifact's Agent panel (it is never on the Wall). */
  z.object({ target: z.literal('agent'), id: Id, mode }).strict(),
  /** Settings, on a section and a block of it; `projectId` for a project's own block (`UI_PER_PROJECT_ANCHORS`). */
  z.object({ target: z.literal('settings'), section: UiSettingsSection.optional(), anchor: UiSettingsAnchor.optional(), projectId: Id.optional(), mode }).strict(),
]);
export type UiOpenInput = z.infer<typeof UiOpenInput>;
export type UiOpenTarget = UiOpenInput['target'];
export const UI_OPEN_TARGETS = ['screen', 'artifact', 'card', 'agent', 'settings'] as const satisfies readonly UiOpenTarget[];
export const UiOpenTargetValue = z.enum(UI_OPEN_TARGETS);

/** Longest refusal reason `ui_open` gives. */
export const UI_OPEN_REASON_MAX = 300;

/** What `ui_open` answers: opened, or refused with one sentence the orchestrator can say or act on. */
export const UiOpenResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.string().min(1).max(UI_OPEN_REASON_MAX) }),
]);
export type UiOpenResult = z.infer<typeof UiOpenResult>;

/** How a `ui_open` ended (telemetry): opened, refused (an id main does not know, a block outside its section), or no window to show it in. */
export const UiOpenOutcome = z.enum(['opened', 'refused', 'no-window']);
export type UiOpenOutcome = z.infer<typeof UiOpenOutcome>;

/**
 * `ui.open` (main → the active window): where to go, after main checked every id. `agent` carries `artifactId` when
 * the agent is an artifact conversation, so the window opens that artifact's Agent panel instead of Focus.
 */
export const UiOpenRequest = z.discriminatedUnion('to', [
  z.object({ to: z.literal('screen'), screen: UiScreen }),
  z.object({ to: z.literal('artifact'), artifactId: Id, cardId: CardId.optional() }),
  z.object({ to: z.literal('agent'), agentId: Id, artifactId: Id.optional() }),
  z.object({ to: z.literal('settings'), section: UiSettingsSection.optional(), anchor: UiSettingsAnchor.optional(), projectId: Id.optional() }),
  /** Review on an agent's branch (drive mode, before a review or merge command). */
  z.object({ to: z.literal('review'), agentId: Id }),
]);
export type UiOpenRequest = z.infer<typeof UiOpenRequest>;

/**
 * What drive mode pulses once a command changed it (wiki orchestrator.md › Drive or background): a card on the open
 * board, a design comment (its pin), or a Settings section or block. The window looks it up by its DOM hook and does
 * nothing when it is not on screen.
 */
export const DriveHighlight = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('card'), cardId: CardId }),
  z.object({ kind: z.literal('pin'), pinId: z.string().min(1).max(64) }),
  z.object({ kind: z.literal('settings'), section: UiSettingsSection.optional(), anchor: UiSettingsAnchor.optional(), projectId: Id.optional() }),
]);
export type DriveHighlight = z.infer<typeof DriveHighlight>;

/**
 * Where the window goes for a `ui_open` input, once its ids are known to exist: what the panel's action lines and its
 * plan stepper open with a click (a card opens its board on that card).
 */
export function uiOpenRequestOf(t: UiOpenInput): UiOpenRequest {
  switch (t.target) {
    case 'screen':
      return { to: 'screen', screen: t.id };
    case 'artifact':
      return { to: 'artifact', artifactId: t.id };
    case 'card':
      return { to: 'artifact', artifactId: t.boardId, cardId: t.id };
    case 'agent':
      return { to: 'agent', agentId: t.id };
    case 'settings':
      return { to: 'settings', ...(t.section ? { section: t.section } : {}), ...(t.anchor ? { anchor: t.anchor } : {}), ...(t.projectId ? { projectId: t.projectId } : {}) };
  }
}
