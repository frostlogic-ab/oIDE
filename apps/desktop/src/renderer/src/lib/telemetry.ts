/**
 * Renderer side of opt-in telemetry (ADR 0011, docs/wiki/pages/telemetry.md). The renderer never
 * talks to the network: it reports to main over `telemetry.track`, and main validates every report
 * against the catalogue (packages/protocol/src/telemetry/), applies consent and may drop it.
 *
 * Screen views are always reported (screen id and, for Settings, the section id; never agent ids or
 * paths): with usage analytics off, main sends them as bare pageviews with a per-run id only, so
 * Umami can count open copies of oIDE.
 *
 * What else it reports, only while the matching switch is on (main checks again):
 * - web vitals per screen visit (FCP, LCP and TTFB of the first screen; CLS and INP of every visit);
 * - a perf summary every 30 minutes: sampled IPC round trips (p50 / p95), long tasks, JS heap bucket,
 *   and render time of the Agents screen: which view (Line or tiles) and the number of agents on it;
 * - built-in command bar commands (never extension commands);
 * - a status chip pinned on the line's river (which kind of status);
 * - clicks on the Wall's promo card (which promo only);
 * - Usage › Per subscription: a subscription or plan window picked (provider, window kind, range; never which one);
 * - one-time teaching tips closing (which tip, and closed, acted on, or its anchor went away);
 * - messages to an artifact agent (kind, number of preview comments, whether text was typed);
 * - a video take starting to play in Focus or from the Wall (its number as a bucket, where);
 * - design checks run on a preview (a count bucket per rule, whether the cap was hit);
 * - a design Preview's Size chosen (Fit, Desktop, Tablet, Mobile);
 * - the design Preview's Select tool: select, measure, Copy CSS, Copy as Tailwind (which only);
 * - a board column collapsed to a strip (its role and a card count bucket);
 * - a past run opened on the Autopilot screen (how it ended, its send-backs as a bucket);
 * - the terminal key bar on touch: which button (each once per window), and whether copy and paste had direct clipboard access;
 * - first-run setup opened, left, and each step that became done in it (which step, how many done; never an answer);
 * - a sketch attached or discarded (where, an element count bucket, whether it was edited again);
 * - the Auto-mode block banner answered (Retry and ask me or Dismiss, in Focus or an artifact's Agent panel);
 * - the install help of a missing agent CLI used in Settings (which CLI, command copied or page opened);
 * - suggested checks added in Settings › Projects › Checks (one or all, how many, whether the project had none);
 * - uncaught errors and unhandled rejections (main scrubs them before anything leaves).
 *   Screen error boundaries already report through `app.reportError`.
 */
import type { BarKey } from '../components/terminal/touchKeys';
import {
  BUILTIN_COMMAND_IDS,
  countBucket,
  memoryBucket,
  TELEMETRY_SCREENS,
  type AgentProvider,
  type ArtifactKind,
  type AutopilotHoldReason,
  type AutopilotPersonWait,
  type ContextMenuSurface,
  type DesignCheckRule,
  type LineNode,
  type LineSettingKey,
  type LineSettingPart,
  type SetupStep,
  type SketchSurface,
  type TelemetryScreen,
  type TelemetryTrackInput,
  type TipId,
  type UsageRange,
} from '@oide/protocol';
import { useWall } from '../screens/Wall/wallState';
import { onWall, useAgents } from '../stores/agents';
import { useRouter, type Route } from '../stores/router';
import { useSettings } from '../stores/settings';
import { oide, setInvokeTimer } from './bridge';
import { isBenignWindowError } from './benignErrors';
import type { CliProblem } from './cliReady';
import type { ChipMark } from './line';
import type { ProjectPart } from './setup/projectParts';
import type { SuggestionId } from './setup/suggestions';

const usageOn = (): boolean => !!useSettings.getState().settings?.privacy?.usageAnalytics;
const errorsOn = (): boolean => !!useSettings.getState().settings?.privacy?.errorReports;

function send(input: TelemetryTrackInput): void {
  try {
    void oide.invoke('telemetry.track', input).catch(() => undefined);
  } catch {
    /* no bridge */
  }
}

// ------------------------------------------------------------------------------- sampling

/** One in this many IPC round trips is timed. */
export const IPC_SAMPLE_EVERY = 10;
const MAX_SAMPLES = 2000;
let ipcCounter = 0;
const ipcSamples: number[] = [];
/** The two views draw very different things, so their render times are never mixed. */
const wallSamples: Record<'line' | 'tiles', { ms: number[]; agentsMax: number }> = { line: { ms: [], agentsMax: 0 }, tiles: { ms: [], agentsMax: 0 } };
let longTasks = 0;

/** Timer for every `oide.invoke` (lib/bridge.ts; telemetry commands are excluded there). */
export function recordIpc(ms: number): void {
  if (++ipcCounter % IPC_SAMPLE_EVERY !== 0 || !Number.isFinite(ms) || ms < 0) return;
  if (ipcSamples.length < MAX_SAMPLES) ipcSamples.push(ms);
}

export function percentile(sorted: readonly number[], p: number): number | undefined {
  if (!sorted.length) return undefined;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

/** One opening of the Agents screen: how long until it was drawn, and how many agents it had. */
export function recordWallRender(view: 'line' | 'tiles', ms: number, agents: number): void {
  const s = wallSamples[view];
  if (s.ms.length < MAX_SAMPLES) s.ms.push(ms);
  s.agentsMax = Math.max(s.agentsMax, agents);
}

/** The perf summary for the last window, then reset (exported for tests). */
export function takePerfSummary(windowMin: number): Record<string, number | string> {
  const ipc = [...ipcSamples].sort((a, b) => a - b);
  const out: Record<string, number | string> = {
    window_min: Math.max(1, Math.min(1440, Math.round(windowMin))),
    ipc_samples: Math.min(ipc.length, 10_000),
    long_tasks: Math.min(longTasks, 10_000),
  };
  const p50 = percentile(ipc, 50);
  const p95 = percentile(ipc, 95);
  if (p50 !== undefined) out.ipc_p50_ms = Math.round(p50);
  if (p95 !== undefined) out.ipc_p95_ms = Math.round(p95);
  const heap = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
  if (typeof heap === 'number') out.memory = memoryBucket(heap);
  // The view that was opened most in this window.
  const view = wallSamples.tiles.ms.length > wallSamples.line.ms.length ? 'tiles' : 'line';
  const wall = wallSamples[view];
  const w50 = percentile(wall.ms.sort((a, b) => a - b), 50);
  if (w50 !== undefined) {
    out.wall_render_ms = Math.round(w50);
    out.wall_agents = countBucket(wall.agentsMax);
    out.wall_view = view;
  }
  ipcSamples.length = 0;
  for (const s of Object.values(wallSamples)) {
    s.ms.length = 0;
    s.agentsMax = 0;
  }
  longTasks = 0;
  return out;
}

/** A built-in command bar command ran. Extension commands are never reported. */
export function trackCommand(id: string, source: 'core' | 'extension' | undefined): void {
  if (source !== 'core' || !usageOn() || !(BUILTIN_COMMAND_IDS as readonly string[]).includes(id)) return;
  send({ type: 'event', name: 'command_palette_used', props: { command: id } });
}

/** The install help of a missing agent CLI (Settings › Agent CLIs, or the notice below) was used. */
export function trackCliInstallHelp(provider: AgentProvider, action: 'copy_command' | 'open_page'): void {
  if (usageOn()) send({ type: 'event', name: 'cli_install_help_used', props: { provider, action } });
}

/** Suggested checks were added to the editor (Settings › Projects › Checks), not saved yet. Never a name or command. */
export function trackChecksSuggestion(how: 'one' | 'all', count: number, first: boolean): void {
  if (usageOn()) send({ type: 'event', name: 'checks_suggestion_added', props: { how, count: countBucket(count), first } });
}

/** A part of a project's setup list became done (Settings › Projects). Never which project. */
export function trackProjectSetupPart(part: ProjectPart): void {
  if (usageOn()) send({ type: 'event', name: 'project_setup_part', props: { part } });
}

/** The notice that a CLI cannot run agents (`components/CliNotReady.tsx`): its buttons, or a Spawn it stopped. */
export function trackCliNotice(problem: CliProblem, where: 'spawn' | 'agents', action: 'sign_in' | 'set_path' | 'check_again' | 'spawn_stopped'): void {
  if (usageOn()) send({ type: 'event', name: 'cli_notice_used', props: { provider: problem.provider, problem: problem.kind === 'missing' ? 'missing' : 'signed_out', where, action } });
}

/**
 * A message to an artifact agent (Artifacts › open view): the artifact's kind, how many preview
 * comments went with it and whether the user typed text too. Never the text or the comments.
 */
export function trackArtifactAgentMessage(kind: ArtifactKind, feedback: number, hasText: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_agent_message', props: { kind, feedback: Math.max(0, Math.min(10_000, Math.round(feedback))), has_text: hasText } });
}

/** Feedback tray: a sent comment resolved, reopened or compared once the agent's next version landed, or a lost one re-pinned. Never the comment. */
export function trackArtifactPinReview(kind: ArtifactKind, action: 'resolve' | 'reopen' | 'resolve_all' | 'compare' | 'repin'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_pin_review', props: { kind, action } });
}

/** Attach sketch: where, how many elements (bucketed) and whether an attached sketch was edited again. Never the image or the scene. */
export function trackSketchAttached(surface: SketchSurface, elements: number, edited: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'sketch_attached', props: { surface, elements: countBucket(elements), edited } });
}

/** A sketch with something drawn was thrown away (Discard after Esc or Cancel): where only. */
export function trackSketchDiscarded(surface: SketchSurface): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'sketch_discarded', props: { surface } });
}

/** Usage › Per subscription: the person picked a subscription or a plan window. Its provider and window kind only, never which one. */
export function trackUsageSubscriptionChart(provider: AgentProvider, window: 'five_hour' | 'seven_day' | 'other' | 'none', range: UsageRange): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'usage_subscription_chart', props: { provider, window, range } });
}

/** An answer to an artifact preview's "Allow this site?" bar (ADR 0032). Never the host. */
export function trackArtifactHostAnswered(decision: 'once' | 'always' | 'deny'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_host_answered', props: { decision } });
}

/** A video take started playing in oIDE (ADR 0052): its number as a bucket and where. Never the note or the path. */
export function trackVideoTakePlayed(take: number, where: 'focus' | 'wall'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_video_take_played', props: { take: countBucket(take), where } });
}

/**
 * Send to agent under a take in Focus went out: how many comments (bucket), whether frames went too, and whether any
 * named a scene. Never the text, times, scenes or note.
 */
export function trackVideoCommentsSent(comments: number, withFrames: boolean, withScenes: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_video_comments_sent', props: { comments: countBucket(comments), withFrames, withScenes } });
}

/** Preview › Check ran: a count bucket per rule and whether the 100-finding cap was hit. Never selectors, text or the page. */
export function trackDesignCheck(counts: Record<DesignCheckRule, number>, truncated: boolean, draft = false): void {
  if (!usageOn()) return;
  send({
    type: 'event',
    name: 'artifact_design_check',
    props: { contrast: countBucket(counts.contrast), alt: countBucket(counts.alt), name: countBucket(counts.name), tap_size: countBucket(counts['tap-size']), overflow: countBucket(counts.overflow), truncated, draft },
  });
}

/** A design Preview's Size chosen (Fit, Desktop, Tablet, Mobile, Custom; Landscape), where and how. Never the artifact or the width. */
export function trackArtifactPreviewSize(
  size: 'fit' | 'desktop' | 'tablet' | 'mobile' | 'custom',
  opts: { landscape: boolean; where: 'preview' | 'compare' | 'canvas'; via: 'click' | 'key' },
): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_preview_size', props: { size, landscape: opts.landscape, where: opts.where, via: opts.via } });
}

/** A heading picked in a doc Preview's Outline: how many headings the doc has. Never the heading or the doc. */
export function trackDocOutlineJump(headings: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'doc_outline_jump', props: { headings: countBucket(headings) } });
}

/** An artifact's Compare opened, or its Visual | Code switch changed: which view, and the artifact's kind. Never the artifact or its versions. */
export function trackArtifactCompareOpened(view: 'visual' | 'code', kind: ArtifactKind): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_compare_opened', props: { view, kind } });
}

export type CompareLayoutEvent = 'side_by_side' | 'overlay' | 'opacity' | 'difference' | 'code_side_by_side' | 'code_inline';

/** A Compare layout chosen (Visual's Side by side / Overlay / Opacity / Difference, Code's Side by side / Inline). Never the artifact or its versions. */
export function trackArtifactCompareLayout(layout: CompareLayoutEvent): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_compare_layout', props: { layout } });
}

/** A past version restored, and from where (the grid's detail pane, the open view's History or Compare). Never the artifact or the version. */
export function trackArtifactVersionRestored(from: 'grid' | 'history' | 'compare', kind: ArtifactKind): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_version_restored', props: { from, kind } });
}

/** A design's Canvas view opened: how many frames it shows (bucketed). Never the artifact, its pages or sizes. */
export function trackDesignCanvasOpened(frames: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_canvas_opened', props: { frames: countBucket(frames) } });
}

/** A change to the Canvas's frames (`design_canvas_frame`): size, full height, duplicate, remove, undo, reset. */
export function trackDesignCanvasFrame(action: 'size' | 'drag_width' | 'full_height' | 'duplicate' | 'remove' | 'undo_remove' | 'reset_layout' | 'undo_reset'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_canvas_frame', props: { action } });
}

/**
 * Design variations: Explore variations… filled the composer (`requested`, count: the number the
 * template asks for), Use this one (`used`, count: the variations there were to choose from), Discard or
 * Discard the others (`discarded`, count: how many went), Open on a variant (`opened`) and Compare with
 * current (`compared`, count: the variations there are), Undo on the Use or Discard toast (`undone`,
 * count: the variations it brings back). Never names, pages or the design.
 */
export function trackArtifactVariants(action: 'requested' | 'opened' | 'compared' | 'used' | 'discarded' | 'undone', count: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'artifact_variants', props: { action, count: countBucket(count) } });
}

/**
 * The design Preview's Select tool (Design panel): the first selection and the first measure of each
 * time the tool is on, and every Copy CSS / Copy as Tailwind. Never the element, its styles or the design.
 */
export function trackDesignSelect(action: 'select' | 'measure' | 'copy_css' | 'copy_tailwind'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_select_used', props: { action } });
}

/**
 * The Design panel's Styles tab: variable edits saved (`edit_var`) or a colour made into a variable
 * (`make_var`). Never the names, values, colours or the design.
 */
export function trackDesignStyles(action: 'edit_var' | 'make_var'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_styles_action', props: { action } });
}

/** The Design panel's sections (direct edits). */
export type DesignEditSection = 'text' | 'fill' | 'stroke' | 'radius' | 'size' | 'spacing' | 'layout' | 'effects' | 'opacity' | 'classes' | 'layers' | 'insert';

/** A Layers panel action (`design_layers_action`). */
export type DesignLayersAction = 'duplicate' | 'delete' | 'group' | 'ungroup' | 'move_up' | 'move_down' | 'drag' | 'rename' | 'hide' | 'show_all' | 'filter' | 'range_select';

/** One Layers panel action: restructure (pending like every direct edit) or hide in the preview. Never the element, its name or the design. */
export function trackDesignLayersAction(action: DesignLayersAction): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_layers_action', props: { action } });
}

/** What the Insert tools and Assets add or change (`design_insert`). */
export type DesignInsertWhat = 'frame' | 'text' | 'image' | 'button' | 'input' | 'divider' | 'block' | 'replace_image' | 'make_block' | 'rename_block' | 'unblock';
/** Where an insert went: by the selection, where it was dropped or clicked, at the end of the page. */
export type DesignInsertPlace = 'selection' | 'drop' | 'click' | 'end';

/** One insert (a tool, a block or an image from Assets) and where it went, an image replaced, or a block made, renamed or unmarked. Never the content, names or the design. */
export function trackDesignInsert(what: DesignInsertWhat, place?: DesignInsertPlace): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_insert', props: { what, ...(place ? { place } : {}) } });
}

/** A gesture on the design canvas (`design_canvas_action`). */
export type DesignCanvasAction = 'resize' | 'padding' | 'gap' | 'reorder' | 'move' | 'align' | 'distribute';

/** One canvas gesture: a handle dragged, an element moved or reordered, a selection aligned or distributed. Never the element, values or the design. */
export function trackDesignCanvasAction(action: DesignCanvasAction): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_canvas_action', props: { action } });
}

/** What happened to Design panel edits (`design_edit` outcome). */
export type DesignEditOutcome = 'saved' | 'discarded' | 'via_agent' | 'queued' | 'restored' | 'reverted' | 'refused';

/**
 * Design panel direct edits leaving the pending list: saved, discarded (or brought back with Undo
 * discard: `restored`), taken back one by one from the list (`reverted`), refused by Save and kept as
 * requests (`refused`), or sent to the agent as a request (`via_agent`; `queued`: added to Feedback);
 * one event per section with how many edits (bucketed). Never the values, elements or design.
 */
export function trackDesignEdit(outcome: DesignEditOutcome, sections: Partial<Record<DesignEditSection, number>>): void {
  if (!usageOn()) return;
  for (const [section, n] of Object.entries(sections) as Array<[DesignEditSection, number]>) {
    if (n > 0) send({ type: 'event', name: 'design_edit', props: { section, outcome, count: countBucket(n) } });
  }
}

/**
 * The Design panel's fields: a changed field reset to the page's value, a typed value refused, Show in
 * Code, Edit text (F2) and a colour variable picked. Never the values, properties, variables or the design.
 */
export function trackDesignField(action: 'reset' | 'refused' | 'show_in_code' | 'edit_text' | 'use_variable'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'design_field_action', props: { action } });
}

/** A board column collapsed to a strip: its role and how many cards it holds. Never the board, the column or its cards. */
export function trackBoardColumnCollapsed(role: 'queue' | 'in_progress' | 'in_review' | 'done' | 'none', cards: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'board_column_collapsed', props: { role, cards: countBucket(cards) } });
}

/** Autopilot readiness opened on a board: from where, and how many of its stations were ready. Never the board. */
export function trackReadinessOpened(from: 'header' | 'switch' | 'board_settings' | 'menu' | 'autopilot_screen' | 'orchestrator', ready: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_readiness_opened', props: { from, ready: Math.max(0, Math.min(11, Math.round(ready))) } });
}

/** A past run opened in the Autopilot screen's Runs tab: how it ended and its send-backs as a bucket. Never its title, card or id. */
export function trackAutopilotRunOpened(outcome: 'merged' | 'discarded' | 'archived' | 'open', rounds: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_run_opened', props: { outcome, rounds: countBucket(rounds) } });
}

/** A station's action in Autopilot readiness, or its Go on with project setup: which one only. */
export function trackReadinessAction(station: 'project' | 'board' | 'cards' | 'checks' | 'gate' | 'human-paths' | 'landing' | 'merge' | 'main-ci' | 'accounts' | 'limits' | 'project-setup'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_readiness_action', props: { station } });
}

/** The action beside a board's Autopilot line was used: which hold it answers only. */
export function trackHoldAction(reason: AutopilotHoldReason): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_hold_action', props: { reason } });
}

/** The list behind the review limit's "Show them": opened, or an agent opened from it and what that one waits for. Never which agent. */
export function trackWaitingList(props: { action: 'opened' } | { action: 'open_agent'; wait: AutopilotPersonWait }): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_waiting_list', props });
}

/** A setting changed from the Autopilot screen's inspector: the part and the setting's name, never its value. */
export function trackLineSetting(node: LineSettingPart, setting: LineSettingKey): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_line_setting_changed', props: { node, setting } });
}

/** New artifact opened with Board chosen, from the Command bar's New board… or Create a board… on the Autopilot screen or in a project's setup list. */
export function trackNewBoardOpened(from: 'command_bar' | 'autopilot' | 'project_setup'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'new_board_opened', props: { from } });
}

/** An agent's card opened on its board, from Review's card or Focus's Board row. Never the board or the card. */
export function trackAgentCardOpened(from: 'review' | 'focus'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'agent_card_opened', props: { from } });
}

/** A setting change compared before and after on the Autopilot line: the stage it shapes and whether both sides had enough runs. Never the setting or its values. */
export function trackLineCompared(stage: LineNode, enough: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'autopilot_line_compared', props: { stage, enough } });
}

/** A Markdown or SVG tab in Files switched between its preview and editing beside it. Never the file. */
export function trackMarkdownView(view: 'preview' | 'edit', via: 'button' | 'shortcut', file: 'markdown' | 'svg' = 'markdown'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_markdown_view', props: { view, via, file } });
}

export type ImageTelemetryFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'bmp' | 'ico' | 'svg';

/** An image opened in the Files viewer: its format only (from a fixed list), never the file. */
export function trackImageOpened(format: ImageTelemetryFormat): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_image_opened', props: { format } });
}

/** The Files image tools saved an image: which tools changed it and the output format. Never the file or its name. */
export function trackImageEdited(props: {
  source: 'raster' | 'svg';
  format: 'png' | 'jpeg' | 'webp' | 'ico';
  cropped: boolean;
  resized: boolean;
  converted: boolean;
  optimized: boolean;
  target: 'copy' | 'replace';
}): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_image_edited', props });
}

/** Install or Don't ask again (`declined`; a dismissed prompt sends nothing) for a language server that is not installed (the Files toast, or the tab bar's server menu). Never the server or its command. */
export function trackLanguageServerInstall(choice: 'install' | 'declined', via: 'prompt' | 'menu'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'language_server_install', props: { choice, via } });
}

/** A changed file's tab in Files switched between its changes (unified, side by side) and the plain editor. Never the file. */
export function trackDiffView(view: 'off' | 'unified' | 'split'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_diff_view', props: { view } });
}

/** Files › package.json: a newer-version hint opened Spawn with an upgrade goal. */
export function trackDependencyUpgrade(bump: 'major' | 'minor' | 'patch' | 'prerelease', via: 'click' | 'menu'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_dependency_upgrade', props: { bump, via } });
}

/** Files: "Fix with an agent" opened Spawn with a goal to fix language-server problems. Never the messages, codes or the file. */
export function trackProblemFix(via: 'row' | 'all' | 'editor' | 'editor_all', severity: 'error' | 'warning' | 'info' | 'hint', problems: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'files_problem_fix', props: { via, severity, problems: countBucket(problems) } });
}

export type PromoId = 'marketplace' | 'product_hunt' | 'discord';

/** The Wall's promo card (Artifacts aside) was clicked: which promo only. */
export function trackPromoClicked(promo: PromoId): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_promo_clicked', props: { promo } });
}

/** Run again: Spawn opened with an agent's goal. Only the state it was started from. */
export function trackRunAgain(from: 'archived' | 'error' | 'stopped' | 'other'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'agent_run_again', props: { from } });
}

/** The Auto-mode block banner answered: Retry and ask me, or Dismiss, and where. Never the action or tool. */
export function trackAutoBlockAnswered(action: 'retry' | 'dismiss', surface: 'focus' | 'artifact_panel'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'auto_block_answered', props: { action, surface } });
}

/** Focus › Copy transcript as Markdown: how many events (bucketed), never the text. */
export function trackTranscriptCopied(events: number, archived: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'focus_transcript_copied', props: { events: countBucket(events), archived } });
}

/** Focus › Find in transcript: how many matches the last query had (bucketed), never the query. */
export function trackTranscriptFind(results: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'focus_transcript_find', props: { results: countBucket(results) } });
}

/** Focus › N or "Next that needs you": how, and whether it went on to the same kind of need. */
export function trackFocusNextNeedsYou(via: 'button' | 'key', sameKind: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'focus_next_needs_you', props: { via, same_kind: sameKind } });
}

/** Focus › the card above the message field: answered for every agent that asks the same, resumed after an error, or merged. */
export function trackFocusAskAnswered(ask: 'allow-all' | 'resume' | 'merge', agents: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'focus_ask_answered', props: { ask, agents: countBucket(agents) } });
}

export type WorktreeAction = 'copy-branch' | 'copy-path' | 'reveal' | 'open-files';

/** Focus header › worktree menu: which action only. */
export function trackWorktreeAction(action: WorktreeAction): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'focus_worktree_action', props: { action } });
}

/** Wall search: how many tiles matched out of how many (bucketed), never the query. */
export function trackWallSearch(results: number, agents: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_search_used', props: { results: countBucket(results), agents: countBucket(agents) } });
}

/** The Agents screen's switch: Line, Tiles or Archived was picked. */
export function trackWallView(view: 'line' | 'tiles' | 'archived'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_view_changed', props: { view } });
}

/** A status chip on the line's river was pinned (never sent for unpinning). */
export function trackLineChipPinned(chip: ChipMark): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_line_chip_pinned', props: { chip } });
}

/** An answer card on the line was clicked: its kind and how many agents it stood for (bucketed), and for a permission whether it was allowed or denied. Never the command. */
export function trackLineAnswered(card: 'permission' | 'question' | 'stopped' | 'limit' | 'merge' | 'review' | 'vault' | 'vault-request', agents: number, answer?: 'allow' | 'deny'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_line_answered', props: { card, agents: countBucket(agents), ...(answer && { answer }) } });
}

/** On the line, "and N more" (`cards`) or "Show them" (`rows`) was clicked, and how many of them there were (bucketed). */
export function trackLineRestShown(what: 'cards' | 'rows', count: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_line_rest_shown', props: { what, count: countBucket(count) } });
}

/** The way to Max running was clicked, from the Queued column of the line or a queued tile. */
export function trackWallLimitOpened(from: 'line' | 'tiles'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'wall_limit_opened', props: { from } });
}

/** The orchestrator's top bar button (ADR 0059): its panel opened, pinned or unpinned, Stop, an action line followed (`fix-link`: a failed one), held to talk, or scrolled back to older messages. */
export function trackOrchestratorPanel(action: 'open' | 'pin' | 'unpin' | 'stop' | 'link' | 'fix-link' | 'push-to-talk' | 'plan-step' | 'older' | 'start-again'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'orchestrator_panel', props: { action } });
}

/** Do not disturb was turned on (for how long) or off. */
export function trackNotificationsSnoozed(duration: '1h' | '4h' | 'tomorrow' | 'off'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'notifications_snoozed', props: { duration } });
}

/** The keyboard shortcuts overlay was opened. */
export function trackShortcutsOverlay(via: 'key' | 'command'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'shortcuts_overlay_opened', props: { via } });
}

/** A right-click menu opened (`useContextMenu`'s `onOpen`): which surface, and by pointer, long press or keyboard. Never the row. */
export function trackContextMenuOpened(surface: ContextMenuSurface, via: 'pointer' | 'touch' | 'key'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'context_menu_opened', props: { surface, via } });
}

type TerminalBarAction = BarKey | 'ctrl' | 'copy' | 'paste' | 'copy_link' | 'open_link';
const terminalBarSent = new Set<string>();

/** The terminal's key bar on touch: each button once per window, never what was typed, copied or pasted. `direct`: copy and paste without the box. */
export function trackTerminalBar(action: TerminalBarAction, direct?: boolean): void {
  const key = `${action} ${direct}`;
  if (!usageOn() || terminalBarSent.has(key)) return;
  terminalBarSent.add(key);
  send({ type: 'event', name: 'terminal_bar_used', props: { action, ...(direct === undefined ? {} : { direct }) } });
}

/** From where setup opens (`setup_opened`). */
export type SetupOpenedFrom = 'first_start' | 'status_bar' | 'command_bar' | 'settings' | 'project' | 'orchestrator';

/** First-run setup opened (lib/setup/open.ts): from where only. */
export function trackSetupOpened(from: SetupOpenedFrom): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'setup_opened', props: { from } });
}

/** First-run setup closed, in any way: the step it was on and how many of the six steps are done. Never an answer. */
export function trackSetupLeft(step: SetupStep | 'finish', done: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'setup_left', props: { step, done } });
}

/** A step of first-run setup became done while setup was open: which step only. */
export function trackSetupStepDone(step: SetupStep): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'setup_step_done', props: { step } });
}

/** A suggested setting of first-run setup taken: which one, and whether with the button for all. Never its value. */
export function trackSetupSuggestionUsed(setting: SuggestionId, all: boolean): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'setup_suggestion_used', props: { setting, all } });
}

/** Spawn › Minimize, and the status bar dock tab: restore or discard. Never the goal. */
export function trackSpawnDock(action: 'minimize' | 'restore' | 'discard'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'spawn_dock_used', props: { action } });
}

/** A one-time teaching tip (components/OnceTip.tsx) closed: which tip and how, never anything else. */
export function trackTipClosed(tip: TipId, how: 'dismissed' | 'acted' | 'gone'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'tip_closed', props: { tip, how } });
}

/** Settings › Appearance › Show tips again: how many known tips had been seen, nothing else. */
export function trackTipsReset(seen: number): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'tips_reset', props: { seen } });
}

// ----------------------------------------------------------------------------- vitals

interface Visit {
  screen: TelemetryScreen;
  section?: string;
  first: boolean;
  cls: number;
  clsWindow: { start: number; last: number; value: number };
  inp: Map<number, number>;
}

function screenOf(route: Route): { screen: TelemetryScreen; section?: string } | null {
  if (!(TELEMETRY_SCREENS as readonly string[]).includes(route.screen)) return null;
  const section = route.screen === 'settings' ? route.params.section : undefined;
  return { screen: route.screen as TelemetryScreen, ...(section ? { section } : {}) };
}

function observe(
  type: string,
  fn: (e: PerformanceEntry) => void,
  extra: Record<string, unknown> = {},
): () => void {
  try {
    const po = new PerformanceObserver((list) => list.getEntries().forEach(fn));
    po.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
    return () => po.disconnect();
  } catch {
    return () => undefined;
  }
}

/**
 * Starts the renderer's telemetry. Called once from `startStores` (lib/boot.ts). Cheap when the
 * switches are off: observers only count in memory and nothing is sent.
 */
export function connectTelemetry(
  opts: { summaryEveryMs?: number; firstSummaryMs?: number } = {},
): () => void {
  const offs: Array<() => void> = [];
  setInvokeTimer(recordIpc);
  offs.push(() => setInvokeTimer(null));
  const page = {
    fcp: undefined as number | undefined,
    lcp: undefined as number | undefined,
    ttfb: undefined as number | undefined,
  };
  let visit: Visit | null = null;

  offs.push(observe('paint', (e) => void (e.name === 'first-contentful-paint' && (page.fcp = e.startTime))));
  offs.push(observe('largest-contentful-paint', (e) => void (page.lcp = e.startTime)));
  offs.push(
    observe(
      'navigation',
      (e) => void (page.ttfb = Math.max(0, (e as PerformanceNavigationTiming).responseStart)),
    ),
  );
  offs.push(observe('longtask', () => void longTasks++));
  offs.push(
    observe('layout-shift', (e) => {
      const ls = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
      if (!visit || ls.hadRecentInput) return;
      const w = visit.clsWindow;
      // Session windows as in Umami's tracker: gaps under 1 s, windows under 5 s; the largest wins.
      if (w.value > 0 && e.startTime - w.last < 1000 && e.startTime - w.start < 5000) {
        w.value += ls.value;
        w.last = e.startTime;
      } else visit.clsWindow = { start: e.startTime, last: e.startTime, value: ls.value };
      visit.cls = Math.max(visit.cls, visit.clsWindow.value);
    }),
  );
  offs.push(
    observe(
      'event',
      (e) => {
        const ev = e as PerformanceEntry & { interactionId?: number };
        if (!visit || !ev.interactionId) return;
        visit.inp.set(ev.interactionId, Math.max(visit.inp.get(ev.interactionId) ?? 0, e.duration));
      },
      { durationThreshold: 40 },
    ),
  );

  const endVisit = () => {
    const v = visit;
    visit = null;
    if (!v || !usageOn()) return;
    const durations = [...v.inp.values()].sort((a, b) => b - a);
    const inp = durations.length
      ? durations[Math.min(durations.length - 1, Math.floor(0.02 * Math.max(durations.length, 10)))]
      : undefined;
    const vitals: Record<string, number> = {};
    if (v.first) {
      if (page.fcp !== undefined) vitals.fcp = page.fcp;
      if (page.lcp !== undefined) vitals.lcp = page.lcp;
      if (page.ttfb !== undefined) vitals.ttfb = page.ttfb;
    }
    if (v.cls > 0) vitals.cls = v.cls;
    if (inp !== undefined) vitals.inp = inp;
    if (!Object.keys(vitals).length) return;
    send({ type: 'vitals', screen: v.screen, ...(v.section ? { section: v.section } : {}), ...vitals });
  };

  let first = true;
  let lastKey = '';
  const onRoute = (route: Route) => {
    const s = screenOf(route);
    if (!s) return;
    const key = `${s.screen}/${s.section ?? ''}`;
    if (key === lastKey) return;
    lastKey = key;
    endVisit();
    visit = { ...s, first, cls: 0, clsWindow: { start: 0, last: 0, value: 0 }, inp: new Map() };
    first = false;
    // Always reported: main sends a bare, anonymous screen view when usage analytics is off.
    send({ type: 'pageview', ...s });
    if (s.screen === 'wall') {
      const t0 = performance.now();
      const { byId, order } = useAgents.getState();
      const n = order.filter((id) => byId[id] && onWall(byId[id])).length;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const { view } = useWall.getState();
          // Archived draws none of them.
          if (view !== 'archived') recordWallRender(view === 'line' ? 'line' : 'tiles', performance.now() - t0, n);
        }),
      );
    }
  };
  // The first pageview waits for settings, so main knows whether it carries the install id.
  let sentInitial = false;
  const initial = () => {
    if (sentInitial || !useSettings.getState().settings) return;
    sentInitial = true;
    onRoute(useRouter.getState().route);
  };
  initial();
  offs.push(useSettings.subscribe(initial));
  offs.push(
    useRouter.subscribe((s, prev) => {
      if (s.route !== prev.route && sentInitial) onRoute(s.route);
    }),
  );
  const onHidden = () => {
    if (document.visibilityState === 'hidden') endVisit();
  };
  document.addEventListener('visibilitychange', onHidden);
  offs.push(() => document.removeEventListener('visibilitychange', onHidden));

  // Uncaught errors and unhandled rejections (main scrubs them; dropped unless error reports are on).
  const onError = (e: ErrorEvent) => {
    if (!errorsOn() || !e.message || isBenignWindowError(e.message)) return;
    const err = e.error as { name?: unknown; stack?: unknown } | undefined;
    send({
      type: 'error',
      source: 'window',
      name: String(err?.name ?? 'Error').slice(0, 120),
      message: e.message.slice(0, 2000),
      ...(typeof err?.stack === 'string' ? { stack: err.stack.slice(0, 8000) } : {}),
    });
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    if (!errorsOn()) return;
    const r = e.reason as { name?: unknown; message?: unknown; stack?: unknown } | undefined;
    const message =
      typeof r?.message === 'string'
        ? r.message
        : typeof e.reason === 'string'
          ? e.reason
          : 'Unhandled rejection';
    send({
      type: 'error',
      source: 'unhandledrejection',
      name: String(r?.name ?? 'Error').slice(0, 120),
      message: message.slice(0, 2000),
      ...(typeof r?.stack === 'string' ? { stack: r.stack.slice(0, 8000) } : {}),
    });
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  offs.push(() => window.removeEventListener('error', onError));
  offs.push(() => window.removeEventListener('unhandledrejection', onRejection));

  // Perf summary: first after 10 minutes, then every 30 (aggregated, never per call).
  const every = opts.summaryEveryMs ?? 30 * 60_000;
  let since = performance.now();
  const summary = () => {
    const now = performance.now();
    const props = takePerfSummary((now - since) / 60_000);
    since = now;
    if (usageOn()) send({ type: 'event', name: 'perf_summary', props });
  };
  let interval: ReturnType<typeof setInterval> | undefined;
  const firstTimer = setTimeout(
    () => {
      summary();
      interval = setInterval(summary, every);
    },
    opts.firstSummaryMs ?? 10 * 60_000,
  );
  offs.push(() => {
    clearTimeout(firstTimer);
    if (interval) clearInterval(interval);
  });

  return () => offs.forEach((off) => off());
}

/** Review › Compare with design opened, and each switch of its mode. Never the design, the screenshot or the card. */
export function trackDesignCompareOpened(mode: 'side_by_side' | 'overlay'): void {
  if (!usageOn()) return;
  send({ type: 'event', name: 'review_design_compare_opened', props: { mode } });
}
