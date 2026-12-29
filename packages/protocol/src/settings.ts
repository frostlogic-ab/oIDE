import { z } from 'zod';
import { AgentProvider, Effort, ForgeMergeMethod, Id, ModelSlot, ModelStrategy, PermissionMode } from './agent.js';
import { HUMAN_PATHS_LIMITS, HumanPathPattern } from './human-paths.js';
import { UpdateChannel } from './updates.js';
import { AccountsSettings } from './accounts.js';
import { LOCAL_LANDING_BATCH_MAX } from './local-landing.js';
import { AutopilotPick, AutopilotPool } from './autopilot-pool.js';
import { ArtifactHost, DesignRulesSource, lenientOptional } from './artifacts.js';
import { DEFAULT_ORCHESTRATOR_SETTINGS, OrchestratorSettings } from './orchestrator.js';

/** Settings › Projects › Keep up to N ready worktrees (warm worktrees, `worktreePoolOf`): the most, and the default. */
export const WORKTREE_POOL_MAX = 8;
export const WORKTREE_POOL_DEFAULT = 2;

/** Settings › Artifacts & claude.ai › Versions kept per artifact: the fewest and most a number may be, and the default. */
export const ARTIFACT_KEEP_VERSIONS_MIN = 5;
export const ARTIFACT_KEEP_VERSIONS_MAX = 1000;
export const ARTIFACT_KEEP_VERSIONS_DEFAULT = 50;
/** The most snapshots a board keeps, whatever the setting (the store's `BOARD_KEEP_VERSIONS`, ADR 0022). */
export const ARTIFACT_BOARD_KEEP_VERSIONS = 200;
/** Snapshots each artifact keeps: a whole number, or `'all'` (boards still keep at most 200). */
export const ArtifactKeepVersions = z.union([
  z.number().int().min(ARTIFACT_KEEP_VERSIONS_MIN).max(ARTIFACT_KEEP_VERSIONS_MAX),
  z.literal('all'),
]);
export type ArtifactKeepVersions = z.infer<typeof ArtifactKeepVersions>;

export const Technique = z.object({
  id: Id,
  name: z.string(),
  description: z.string().default(''),
  text: z.string(),
  /** `first-message` is appended to the goal; `system-prompt` goes to --append-system-prompt. */
  placement: z.enum(['first-message', 'system-prompt']),
  builtIn: z.boolean().default(false),
  enabledByDefault: z.boolean().default(false),
  scope: z.enum(['global', 'project']).default('global'),
  /** Display name of the extension that contributes it (`contributes.techniques`); read-only in Settings. */
  extension: z.string().optional(),
});
export type Technique = z.infer<typeof Technique>;

/**
 * The built-in "Quality gates must pass" technique: its id and shipped text. Kept here so agent-core can
 * tell the shipped text from an edited one: when oIDE's verification gate runs the project's checks after
 * a submit, the shipped text is replaced by one that leaves those checks to the gate (agent-core
 * `gateAwareTechniques`).
 */
export const GATES_TECHNIQUE_ID = 'gates';
export const GATES_TECHNIQUE_TEXT =
  'You are not done until the build, the full test suite, lint, type checks and every other quality gate in this project pass. Run them, fix any failures, and report the results.';

export const FocusPreset = z.object({
  id: Id,
  name: z.string(),
  description: z.string().default(''),
  strategy: ModelStrategy,
  /** Shipped with oIDE (Cheap, Balanced, Quality); can be edited and reset, not deleted. */
  builtIn: z.boolean().default(false),
});
export type FocusPreset = z.infer<typeof FocusPreset>;

/** The ids of the presets shipped with oIDE (`BUILTIN_PRESETS` in `@oide/store`). */
export const BUILTIN_PRESET_IDS = ['cheap', 'balanced', 'quality'] as const;

/**
 * What Autopilot's builders start with in one project (`agents.autopilot.models`), per agent CLI. Claude Code: a focus
 * preset (`presetId`), or one model and effort for everything (`model`, which wins when both are set). Antigravity and
 * Codex: a model slug of that CLI. A CLI with no value starts with the project's default, as Spawn does.
 */
export const AutopilotModels = z.object({
  presetId: Id.optional(),
  model: ModelSlot.optional(),
  antigravity: z.string().min(1).max(200).optional(),
  codex: z.string().min(1).max(200).optional(),
});
export type AutopilotModels = z.infer<typeof AutopilotModels>;

export const CustomModel = z.object({
  id: Id,
  name: z.string(),
  provider: z.enum(['compatible-api', 'local', 'bedrock', 'vertex']),
  baseUrl: z.string().optional(),
  model: z.string(),
  /** True when a key is stored in the keychain. The key itself never crosses IPC. */
  hasKey: z.boolean().default(false),
  extraEnv: z.record(z.string(), z.string()).default({}),
});
export type CustomModel = z.infer<typeof CustomModel>;

/** Bounds every stored sidebar width must sit in; each panel narrows them further in the renderer. */
export const PANEL_WIDTH_LIMITS = { min: 120, max: 1600, maxPanels: 64 } as const;

const PanelWidthId = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/);
const PanelWidthPx = z.number().int().min(PANEL_WIDTH_LIMITS.min).max(PANEL_WIDTH_LIMITS.max);

/**
 * `settings.ui.panelWidths`: resizable sidebar id → width in px. Entries with a bad id or width are
 * dropped (and anything past `maxPanels`) rather than failing: one stale width, say after a later
 * version tightens the limits, must never reset the accent and the rest of `ui` on load.
 */
export const PanelWidths = z.preprocess((v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, w] of Object.entries(v)) {
    if (Object.keys(out).length >= PANEL_WIDTH_LIMITS.maxPanels) break;
    if (PanelWidthId.safeParse(k).success && PanelWidthPx.safeParse(w).success) out[k] = w as number;
  }
  return out;
}, z.record(PanelWidthId, PanelWidthPx));
export type PanelWidths = z.infer<typeof PanelWidths>;

/**
 * One-time teaching tips (renderer `OnceTip`, `@oide/ui` `TeachingTip`): each id names a spot in the
 * UI that explains itself the first time it matters. Add the id here when you add a tip.
 */
export const TIP_IDS = [
  /** The Spawn dialog was minimized to the status bar: click the tab to restore, × discards. */
  'spawn.minimized',
  /** First launch: the rail's Settings button (coding CLI, customizing oIDE). */
  'settings.intro',
  /** In place of `settings.intro` for who has the Setup tab: unfinished setup waits there and in Settings. */
  'setup.resume',
  // App frame
  /** The header's command bar trigger: spawn, jump to a session, run a command (Ctrl/⌘ K). */
  'commandbar.intro',
  /** Status bar › Tokens today: the only way into the Usage screen. */
  'status.usage',
  /** Status bar bell: pause desktop notifications (Do not disturb). */
  'status.notifications',
  /** Status bar plan meter: the CLI's own Session / Week limits, reset times on hover. */
  'status.plan-meter',
  /** Status bar "Rate limited": agents wait for the reset, they do not retry. */
  'status.rate-limited',
  /** Status bar › Autopilot › Pause (ADR 0039): stops every Autopilot start at once; running agents keep going. */
  'status.autopilot',
  // Wall
  /** Wall filter chips: J / K / N / Y / D and ? from the keyboard. */
  'wall.keyboard',
  /** Wall sidebar project row: click to scope Wall, Files and Source control; right-click for actions. */
  'wall.project-scope',
  /** A tile waiting on a permission: Allow once, Always in the project (a saved rule), Deny. */
  'wall.permission',
  /** A tile ready for review: Review diff (comment, send feedback, open a PR or merge). */
  'wall.review',
  /** A tile's context ring once it fills up: click to /compact. */
  'wall.context',
  /** A tile's subagent chips: one per subagent, letter = model, click to open its view. */
  'wall.subagents',
  /** Wall › Archived: finished, merged and discarded agents, with their history. */
  'wall.archived',
  /** Resume on a paused, stopped or interrupted agent: continues the same session. */
  'wall.resume',
  /** Verification gate (ADR 0036): a tile's gate is checking or reviewing the work before the user sees it. */
  'wall.verifying',
  /** Verification gate: the failures went back to the agent, which is fixing them. */
  'wall.gate-fixing',
  /** Verification gate: Verified is evidence, not proof. */
  'wall.verified',
  /** Verification gate: failed after its rounds, over to the user under Needs you (N). */
  'wall.gate-failed',
  /** Verification gate: the work touches paths that always need a person (ADR 0035), never Verified. */
  'wall.needs-person',
  /** Focus composer: the user's message stopped a running verification gate. */
  'wall.gate-cancelled',
  /** A tile's "Started by Autopilot" badge (ADR 0039): started for a card you approved; never Bypass, can't start agents. */
  'wall.started-by-autopilot',
  // Focus
  /** Focus inspector tabs: Plan, Subagents, Changes, Artifacts, Terminal. */
  'focus.inspector',
  /** Focus composer: / commands, attach files and artifacts. */
  'focus.composer',
  /** Focus › Plan: select text in the plan to comment on it. */
  'focus.plan-comments',
  // Spawn
  /** Spawn › Minimize: keep the draft while looking something up. */
  'spawn.minimize',
  /** Spawn › Add context: artifacts, files, links; paste or drop files. */
  'spawn.context',
  /** Spawn › Work in: own worktree (default) or the project folder. */
  'spawn.work-in',
  // Source control and Review
  /** Source control: an agent's worktree row (Review, and the ··· menu: open folder, remove). */
  'source-control.worktrees',
  /** Review: comment on lines, then send the comments to the agent. */
  'review.feedback',
  /** Review › Checks oIDE ran: real exit codes from oIDE's own run, not the agent's report. */
  'review.checks',
  /** Review › Independent review: a separate read-only agent's verdict; send its findings back or dismiss. */
  'review.verdict',
  /** Review › the verdict's acceptance criteria: each line is from the card; not met = no evidence found. */
  'review.criteria',
  /** Review: merge the worktree locally without a pull request. */
  'review.merge-locally',
  /** Review › Verification: the work changed after it was Verified, so it counts as not verified. */
  'review.changed-since-verified',
  // Files
  /** Files: a project's tree can show an agent's worktree instead of main. */
  'files.checkout',
  // Artifacts and boards
  /** Artifacts: Give to an agent starts Spawn with the artifact as context. */
  'artifacts.give-to-agent',
  /** Artifacts: every save is a version; view, compare or restore. */
  'artifacts.history',
  /** Kanban card: Start an agent on it; the card follows the agent. */
  'board.start-agent',
  /** Kanban card panel: moving a card into the queue column yourself approves it for an agent. */
  'board.queue-approves',
  /** Kanban "Not approved" chip: an agent or a pull put the card in the queue; press Approve. */
  'board.not-approved',
  /** Kanban card panel › Approve: the card changed after you approved it; read it, approve again. */
  'board.changed-since-approved',
  /** Kanban "Blocked" chip: the card waits until every Blocked by card reaches a done column. */
  'board.blocked',
  /** Board settings › Columns: roles mark the queue and the done columns. */
  'board.roles',
  /** Card panel of a queued card with no acceptance criteria (reviewer on): Add acceptance criteria. */
  'board.add-criteria',
  /** Kanban "Next" chip (ADR 0039): Autopilot starts this queue card as soon as a slot is free. */
  'board.autopilot-next',
  /** Board header › Autopilot's state line holding back: it starts again on its own when the reason changes. */
  'board.autopilot-holding',
  // Marketplace
  /** Marketplace › Add custom: any MCP server by URL, command or JSON, or a local extension. */
  'marketplace.add-custom',
] as const;
export const TipId = z.enum(TIP_IDS);
export type TipId = z.infer<typeof TipId>;

const TIPS_SEEN_MAX = 200;
const TipSeenId = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/);

/**
 * `settings.ui.tipsSeen`: the teaching tips already shown, never to show again. Plain ids rather
 * than `TipId` so a tip added by a newer build survives a downgrade; bad entries are dropped
 * rather than failing the whole `ui` object on load.
 */
export const TipsSeen = z.preprocess((v) => {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const id of v) {
    if (out.length >= TIPS_SEEN_MAX) break;
    if (TipSeenId.safeParse(id).success && !out.includes(id as string)) out.push(id as string);
  }
  return out;
}, z.array(TipSeenId).max(TIPS_SEEN_MAX));
export type TipsSeen = z.infer<typeof TipsSeen>;

/**
 * One project's "Ask the forge to merge verified pull requests" (ADR 0038). `on`: oIDE asks GitHub to
 * auto-merge the pull requests it opened, once their head is the verified commit. `method`: how GitHub
 * merges. `withoutRequiredChecks`: ask even when the base branch requires no check or review (GitHub
 * then merges at once; for solo repositories). All off by default, except `holdWhileMainRed`.
 */
export const AutoMergeProject = z.object({
  on: z.boolean().default(false),
  method: ForgeMergeMethod.default('squash'),
  withoutRequiredChecks: z.boolean().default(false),
  /**
   * Main stays green: while the latest CI run on the project's default branch fails, oIDE does not ask
   * GitHub to auto-merge (a person merges by hand, or it is asked once main is green again). On by default.
   */
  holdWhileMainRed: z.boolean().default(true),
});
export type AutoMergeProject = z.infer<typeof AutoMergeProject>;

/**
 * One project's settings for "Merge into main" (ADR 0038, local landing). `push`: after each merge, push
 * the main checkout's branch (on when a person picks "Merge into main"; kept from before for projects that
 * merged without pushing). `on` is the switch from before the landing mode: read only by the one-time
 * migration (`migrateLandingModes`), which turns it off; `landing.mode` decides now.
 */
export const LocalMergeProject = z.object({
  on: z.boolean().default(false),
  push: z.boolean().default(false),
});
export type LocalMergeProject = z.infer<typeof LocalMergeProject>;

/**
 * How a project lands Verified work (Settings › Projects › How work lands; ADR 0038 amendment
 * 2026-12-02 "One choice per project"). `manual`: nothing lands without a click (the default);
 * `pull_request`: oIDE opens or updates the pull request (and, with its switch, asks the forge to
 * merge it); `merge_main`: the local merge queue merges it into main after the checks pass on the
 * merged tree, and pushes. One per project, so the two never both apply.
 */
export const LANDING_MODES = ['manual', 'pull_request', 'merge_main'] as const;
export const LandingMode = z.enum(LANDING_MODES);
export type LandingMode = z.infer<typeof LandingMode>;

/**
 * Which agent CLI reviews a builder's work (Settings › Agents › Verify work before review › Reviewer).
 * `other`: another vendor's CLI (cross-vendor review), the first in `reviewerOrder` that can run; `same`: the
 * builder's own; or always one CLI.
 */
export const ReviewerCli = z.enum(['other', 'same', 'claude', 'antigravity', 'codex']);
export type ReviewerCli = z.infer<typeof ReviewerCli>;

/** The most submissions a gate batch may hold, whatever the setting says (ADR 0050). */
export const GATE_BATCH_MAX = 10;
/** The most submissions an `auto` gate batch holds (ADR 0050). */
export const GATE_BATCH_AUTO_CAP = 6;
/** How many submissions the gate may check together in one project: `auto`, or at most N (1: one at a time). */
export const GateBatch = z.union([z.literal('auto'), z.number().int().min(1).max(GATE_BATCH_MAX)]);
export type GateBatch = z.infer<typeof GateBatch>;

/**
 * The order `other` tries the other vendors' CLIs in (the builder's own CLI is skipped). The default keeps the
 * two-vendor behaviour: Antigravity reviews a Claude Code builder, Claude Code an Antigravity or a Codex one.
 */
export const DEFAULT_REVIEWER_ORDER: readonly AgentProvider[] = ['claude', 'antigravity', 'codex'];

/** A saved preference order made whole: each CLI once, in the saved order, the ones it leaves out after it. */
export function reviewerOrder(saved?: readonly AgentProvider[]): AgentProvider[] {
  const out: AgentProvider[] = [];
  for (const p of [...(saved ?? []), ...DEFAULT_REVIEWER_ORDER]) if (!out.includes(p)) out.push(p);
  return out;
}

/**
 * The CLIs that may review a builder on `builder`, best first, as Settings › Reviewer asks: `other` is every
 * other vendor's CLI in the preference order, `same` the builder's own, a named CLI only that one. When none of
 * them can run, the builder's own CLI reviews and the verdict says why.
 */
export function reviewerCandidates(setting: ReviewerCli | undefined, builder: AgentProvider, saved?: readonly AgentProvider[]): AgentProvider[] {
  const s = setting ?? 'other';
  if (s === 'same') return [builder];
  if (s !== 'other') return [s];
  return reviewerOrder(saved).filter((p) => p !== builder);
}

export const Settings = z.object({
  claude: z.object({
    cliPath: z.string().optional(),
    defaultMode: PermissionMode.default('auto'),
    allowBypass: z.boolean().default(true),
    extraFlags: z.string().default(''),
  }),
  /**
   * Settings › Agent CLIs › Antigravity (ADR 0030): the user's own `agy`, driven over the Agent Client
   * Protocol. Defaulted as a whole so older settings files parse.
   */
  antigravity: z
    .object({
      cliPath: z.string().optional(),
      defaultMode: PermissionMode.default('auto'),
      allowBypass: z.boolean().default(false),
      /** Extra `agy acp` flags (filtered: oIDE's own flags cannot be overridden). */
      extraFlags: z.string().default(''),
      /** `agy` model slug for new agents (`agy models`); unset = the CLI's own default. */
      defaultModel: z.string().min(1).max(200).optional(),
    })
    .default({ defaultMode: 'auto', allowBypass: false, extraFlags: '' }),
  /**
   * Settings › Agent CLIs › Codex (ADR 0040): the user's own OpenAI `codex`, driven over its app-server
   * protocol. Defaulted as a whole so older settings files parse.
   */
  codex: z
    .object({
      cliPath: z.string().optional(),
      /**
       * Edit automatically by default: oIDE accepts Codex's file changes inside the worktree (never a protected path
       * such as `.oide/` or `.claude/`) and asks before commands. In Auto, Codex writes and runs inside its sandbox
       * without asking oIDE, so protected paths and deny rules would not be checked (ADR 0040).
       */
      defaultMode: PermissionMode.default('acceptEdits'),
      allowBypass: z.boolean().default(false),
      /** Extra `codex app-server` flags (filtered: oIDE's own flags cannot be overridden). */
      extraFlags: z.string().default(''),
      /** Codex model slug for new agents (`model/list`); unset = the CLI's own default. */
      defaultModel: z.string().min(1).max(200).optional(),
    })
    .default({ defaultMode: 'acceptEdits', allowBypass: false, extraFlags: '' }),
  models: z.object({
    defaultPresetId: Id.default('balanced'),
    presets: z.array(FocusPreset).default([]),
    defaultEffort: Effort.optional(),
    custom: z.array(CustomModel).default([]),
    /** Model family (haiku, sonnet, opus, fable) → 'latest' or a pinned version from KNOWN_MODEL_VERSIONS. */
    versions: z.record(z.string(), z.string()).default({}),
    /** Strategy last used in Spawn, for the "Custom (last used)" default focus. */
    lastUsedStrategy: ModelStrategy.optional(),
  }),
  agents: z.object({
    maxRunning: z.number().int().min(1).max(32).default(3),
    worktreeLocation: z.enum(['app-data', 'sibling']).default('app-data'),
    cleanup: z.enum(['after-7-days', 'right-away', 'never']).default('after-7-days'),
    /**
     * Warm worktrees (git-worktrees.md › Warm worktrees). `pool`: Settings › Projects › "Keep up to N ready
     * worktrees", per project id (`worktreePoolOf`): where a finished agent's worktree would be deleted, it is emptied
     * and kept for the project's next agent, with its installed dependencies; oIDE also prepares some ahead for the
     * cards Autopilot will start (pre-warming). 0 turns it off;
     * `WORKTREE_POOL_DEFAULT` for every project not listed. Local settings only: never read from `.oide/`.
     */
    worktrees: z.object({ pool: z.record(Id, z.number().int().min(0).max(WORKTREE_POOL_MAX)).default({}) }).default({ pool: {} }),
    /**
     * Agents may start other agents with `mcp__oide__agents_start` (ADR 0027): in their own project,
     * queued behind Max running, never in Bypass, at most AGENT_START_LIMITS.live at a time each.
     */
    agentsCanStartAgents: z.boolean().default(true),
    contextWarnAt: z.number().min(0).max(1).default(0.7),
    contextSuggestCompactAt: z.number().min(0).max(1).default(0.85),
    // Settings saved before `hasQuestion` existed had one switch for "needs permission or has a question":
    // whoever turned it off keeps question notifications off too.
    notifications: z.preprocess(
      (v) => (v && typeof v === 'object' && !Array.isArray(v) && !('hasQuestion' in v) && (v as { needsPermission?: unknown }).needsPermission === false ? { ...v, hasQuestion: false } : v),
      z.object({
      needsPermission: z.boolean().default(true),
      /** An agent is ready for review, or ended its turn without submitting or asking anything (`turn-ended`). */
      readyForReview: z.boolean().default(true),
      error: z.boolean().default(true),
      /** An agent finished its turn with a question for you (`has-question`). */
      hasQuestion: z.boolean().default(true),
      /** Count agents that need you on the dock / taskbar icon, and flash the taskbar on Windows. */
      badge: z.boolean().default(true),
      /**
       * Do not disturb: no desktop notifications, no taskbar flash and nothing said aloud by the orchestrator
       * until this time (ms since the epoch); 0 = off. In-app toasts still show. Set from the status bar bell or
       * the command bar; read it with `notificationsPausedUntil`.
       */
      snoozedUntil: z.number().int().min(0).default(0),
    }),
    ),
    fetchIntervalMinutes: z.number().int().min(0).default(10),
    /**
     * How agents of one project work alongside each other. `overlapNotices` (Settings › Agents › Tell agents
     * when they change the same files): when two live branch agents of a project start changing the same
     * file, oIDE sends the one that is running a short `oide-notice` mid-turn (never wakes an idle one).
     */
    collaboration: z.object({ overlapNotices: z.boolean().default(true) }).default({ overlapNotices: true }),
    /**
     * Fix pull requests on their own: when an agent's open PR conflicts with its base branch, or its
     * CI fails, oIDE sends the agent the problem, and pushes its fix to the PR once it submits again.
     */
    autoFixPrs: z
      .object({
        conflicts: z.boolean().default(true),
        ci: z.boolean().default(true),
      })
      .default({ conflicts: true, ci: true }),
    /**
     * The verification gate. `checks`: run the project's `.oide/checks.json` in the agent's worktree
     * when it submits for review (trusted projects, accepted list only; ADR 0033). `reviewerModel`:
     * the model a Claude Code reviewer agent uses (ADR 0034); unset or empty = the lead model of the
     * project's default preset. `reviewer`: the gate also asks an independent reviewer agent (it uses
     * the plan; off by default). `maxRounds`: send-backs in a row before the gate hands the work over
     * (ADR 0036). Local settings only: nothing in a repository can switch the gate off. `reviewerCli`:
     * which agent CLI reviews (cross-vendor review): `other` (the default) has Antigravity review a Claude
     * Code builder and Claude Code an Antigravity or Codex one; `same` the builder's own CLI; `claude` /
     * `antigravity` always that CLI. When the chosen CLI is not found, signed out or out of quota, the
     * builder's own CLI reviews and the verdict says why. `codex` always Codex. `reviewerOrder`: the order
     * `other` tries the other vendors' CLIs in, the first that is found, not signed out and not out of quota
     * reviewing (unset = DEFAULT_REVIEWER_ORDER). `reviewerAgyModel`: the model an Antigravity reviewer uses
     * (an `agy models` slug); unset or empty = Settings › Antigravity › Model. A Codex reviewer uses
     * Settings › Codex › Model.
     * `rerunFailedChecks`: in a gate run, the checks that failed or timed out run once more on the same
     * worktree before anything goes back to the builder; one that passes then is `flaky` and counts as passed.
     * `rerunOnlyFailed` (on by default): when the builder submits again after a check-failure send-back, the gate runs
     * only the checks that failed; those that passed are carried (`ChecksRunCheck.carried`). The whole list runs when
     * the list, the setup or a lockfile changed, or the builder merged its base. After a review send-back or a conflict
     * round it runs only what the change since the checks last passed affects (a delta round: prose only runs the checks
     * that read prose, the others carried; code runs every check, one with `relatedFiles` on the changed files only); a
     * config file changed runs the whole list.
     * `gateBatch`, per project id (ADR 0050, `gateBatchOf`): how many submissions the gate may check together on one
     * stacked tree. `auto` (every project not listed) lets oIDE pick up to `GATE_BATCH_AUTO_CAP` from the recent
     * failure rate; a number 1..10 is the most it takes, still shrunk by that rate; 1 turns batching off.
     * `reviewWhileChecking` (off by default): while a submission's checks wait in the queue or run in a gate batch, its
     * reviewer starts at once instead of after them. Faster to Verified, but tokens go to reviewing work the checks
     * may then send back.
     */
    verification: z
      .object({
        checks: z.boolean().default(true),
        reviewer: z.boolean().default(false),
        maxRounds: z.number().int().min(1).max(5).default(3),
        reviewerModel: z.string().max(200).optional(),
        reviewerCli: ReviewerCli.default('other'),
        reviewerOrder: z.array(AgentProvider).max(AgentProvider.options.length).optional(),
        reviewerAgyModel: z.string().max(200).optional(),
        rerunFailedChecks: z.boolean().default(true),
        rerunOnlyFailed: z.boolean().default(true),
        gateBatch: z.record(Id, GateBatch).default({}),
        reviewWhileChecking: z.boolean().default(false),
      })
      .default({ checks: true, reviewer: false, maxRounds: 3, reviewerCli: 'other', rerunFailedChecks: true, rerunOnlyFailed: true, gateBatch: {}, reviewWhileChecking: false }),
    /**
     * Landing (ADR 0038, wiki verification.md): what oIDE publishes on its own. Local settings only:
     * nothing in a repository can switch any of it on.
     */
    landing: z
      .object({
        /**
         * Settings › Projects › How work lands, per project id (`landingModeOf`). `manual` for every
         * project not listed. Never read from `.oide/` or a board.
         */
        mode: z.record(Id, LandingMode).default({}),
        /**
         * The global "Open pull requests on their own" from before the landing mode. Read only by the
         * one-time migration (`migrateLandingModes`), which sets it back to `never`.
         */
        openPr: z.enum(['never', 'verified']).default('never'),
        /**
         * Settings › Projects › Ask the forge to merge verified pull requests, per project id (ADR 0038).
         * Off for every project not listed. Local settings only: never read from `.oide/` or a board.
         */
        autoMerge: z.record(Id, AutoMergeProject).default({}),
        /**
         * Keep waiting branches current with main (ADR 0038 amendment 2026-12-02): after each background
         * fetch round, an idle branch agent whose branch is behind the branch it lands on gets that branch
         * merged into its worktree when the merge is clean; a conflict changes nothing and offers Ask to
         * resolve. Never a rebase or force-push. Local settings only.
         */
        keepCurrent: z.boolean().default(false),
        /**
         * "Merge into main"'s "and push", per project id (ADR 0038, local landing). Local settings only.
         */
        localMerge: z.record(Id, LocalMergeProject).default({}),
        /**
         * "Merge into main"'s "Check up to N Verified changes together", per project id (ADR 0038 amendment
         * 2026-12-11, Batches; `landingBatchOf`): 1 is one at a time; `LANDING_BATCH_DEFAULT` for every project not
         * listed. Local settings only: never read from `.oide/` or a board.
         */
        batch: z.record(Id, z.number().int().min(1).max(LOCAL_LANDING_BATCH_MAX)).default({}),
        /**
         * Settings › Projects › Resolve conflicts where both sides only added lines, per project id (ADR 0038
         * amendment 2026-12-02): when keeping a branch current or local landing merges main in and every
         * conflicted hunk is add/add, oIDE keeps both sides and runs the gate, with no agent turn. On for every
         * project not listed (`false` turns it off). Local settings only.
         */
        keepBoth: z.record(Id, z.boolean()).default({}),
      })
      .default({ mode: {}, openPr: 'never', autoMerge: {}, keepCurrent: false, localMerge: {}, batch: {}, keepBoth: {} }),
    /**
     * Autopilot's limits (ADR 0039): no start while the account's tightest plan window is at or above
     * `usageCeiling` (0..1), at most `startsPerDay` starts per board per local day, and none while
     * `reviewWip` Autopilot agents wait for the person, nor (`holdWhileMainFails`) while the gate found
     * one of the project's declared checks failing on main. Local settings only: whether a board's
     * Autopilot is on is kept per board on this machine, never in a repository or in these settings'
     * project layer.
     *
     * Budget per card: an agent started by Autopilot or a schedule may spend `maxTokens` (its own and
     * its reviewers', cache reads not counted) and `maxHours` of working time; past either, oIDE pauses
     * it once its turn ends and hands it over under Needs you. `budgetHandStarted` applies the same
     * budget to agents started by hand (off by default).
     *
     * `fixMain`, per project id (on for every project not listed: it matters only for projects with a board
     * that has Autopilot on): when main fails a declared check, oIDE adds a fixer card to the Autopilot board
     * and starts it despite the hold (ADR 0037 and ADR 0039 amendments 2026-12-07). `false` turns it off.
     *
     * Account pool (`autopilot-pool.ts`): `pool` lists the agent CLIs and Claude Code accounts Autopilot may
     * start agents on (`{ provider, account? }`, `account` only for Claude Code; unique, in order), and `pick`
     * how it chooses one per start: `spawn_default` (the default) ignores the pool and uses Spawn's default
     * CLI and account, as before; `round_robin` the next member after the last one used that the governor does
     * not hold; `least_usage` the member whose tightest plan window is the least used. Members whose account
     * was removed or whose CLI is not found are skipped; with none left (or no pool) Spawn's default is used.
     *
     * `gateReserve` (ADR 0039 amendment 2026-12-14): while builders that take a running slot are idle and their gate is
     * checking (not waiting for a machine retry or a person's accept of the checks list), the reviewer is on and Max
     * running is 3 or more, Autopilot keeps up to this many running slots free for the gate's next turn (the reviewer,
     * or the builder's fix). 0 turns it off. Never more than Max running: it only holds starts back.
     *
     * `triage` (ADR 0057, Triage approved cards; on by default): an approved card starts only after the board's
     * triage agent gave it the verdict `ready`, and that agent's edits of the cards of its round keep their
     * approval. Off: Autopilot starts approved cards as written (ADR 0039).
     *
     * `models`, per project id (ADR 0039 amendment 2026-12-22): the preset or model Autopilot's builders start with,
     * the fixer of a failing main included (`autopilotStrategyFor`). A project not listed uses Spawn's defaults. Spawn,
     * schedules, triage and reviewers never read it. Local settings only.
     *
     * `extensions`, per project id (ADR 0039 amendment 2026-12-22): the ids of the extensions whose tools Autopilot's
     * builders may use, the fixer of a failing main included (`autopilotExtensionsFor`). A project not listed: every
     * extension on for the project. Listed: only those, `[]` for none; one installed or switched on later stays out
     * until the person ticks it. It only narrows, and custom MCP servers are not extensions. Local settings only.
     */
    autopilot: z
      .object({
        usageCeiling: z.number().min(0.1).max(1).default(0.8),
        startsPerDay: z.number().int().min(1).max(200).default(20),
        reviewWip: z.number().int().min(1).max(50).default(5),
        holdWhileMainFails: z.boolean().default(true),
        maxTokens: z.number().int().min(100_000).max(1_000_000_000).default(2_000_000),
        maxHours: z.number().min(0.25).max(72).default(3),
        budgetHandStarted: z.boolean().default(false),
        fixMain: z.record(Id, z.boolean()).default({}),
        pool: AutopilotPool.optional(),
        pick: AutopilotPick.default('spawn_default'),
        gateReserve: z.number().int().min(0).max(4).default(1),
        triage: z.boolean().default(true),
        models: z.record(Id, AutopilotModels).default({}),
        extensions: z.record(Id, z.array(Id)).default({}),
      })
      .default({ usageCeiling: 0.8, startsPerDay: 20, reviewWip: 5, holdWhileMainFails: true, maxTokens: 2_000_000, maxHours: 3, budgetHandStarted: false, fixMain: {}, pick: 'spawn_default', gateReserve: 1, triage: true, models: {}, extensions: {} }),
  }),
  techniques: z.array(Technique).default([]),
  /** Settings › Claude Code › Accounts: extra Claude Code sign-ins, each its own CLAUDE_CONFIG_DIR (ADR 0021). */
  accounts: AccountsSettings,
  /** Spawn's remembered choices. Defaulted as a whole so older settings files parse. */
  spawn: z
    .object({
      /** "Tools from extensions" as last spawned: extension id → on. Ids not listed use the project default. */
      lastExtensions: z.record(z.string().min(1).max(214), z.boolean()).default({}),
      /** Agent CLI Spawn picks first (Settings › Agents). Falls back to Claude Code when that CLI is not found. */
      defaultProvider: AgentProvider.default('claude'),
    })
    .default({ lastExtensions: {}, defaultProvider: 'claude' }),
  permissions: z.object({
    alwaysAllowed: z.array(z.string()).default([]),
    alwaysDenied: z.array(z.string()).default([]),
    /** Settings > Permissions > Defaults. Project rules override these. */
    defaults: z
      .object({
        editFiles: z.enum(['allow', 'ask']).default('allow'),
        shell: z.enum(['ask', 'allow']).default('ask'),
        network: z.enum(['ask', 'allow', 'block']).default('ask'),
      })
      .default({ editFiles: 'allow', shell: 'ask', network: 'ask' }),
    /**
     * Settings › Permissions › Paths that always need a person: gitignore-style patterns for every
     * project, on top of the built-ins (`BUILTIN_HUMAN_PATHS`, never stored) (ADR 0035).
     */
    humanPaths: z.array(HumanPathPattern).max(HUMAN_PATHS_LIMITS.patterns).default([]),
  }),
  ui: z.object({
    accent: z.string().default('#7AA2F7'),
    /**
     * @deprecated Never read. 0.1.x had a usage-statistics switch here while oIDE had no telemetry
     * code at all, so a `true` saved then is NOT consent to the opt-in telemetry that `privacy`
     * describes now (different wording, nothing was ever sent). Kept so old settings files parse.
     */
    telemetry: z.boolean().default(false),
    /**
     * Settings › Privacy › Save crash reports on this computer. Off by default; local files only,
     * never uploaded (sending reports is `privacy.errorReports`).
     */
    crashReports: z.boolean().default(false),
    /**
     * Sidebar widths the user dragged, panel id (`wall.projects`, `files.tree`…) → px. Only resized
     * panels are stored; a missing id uses the panel's default. The renderer clamps each value to
     * that panel's own min and max (see `PANEL_WIDTH_LIMITS`), so this schema only bounds the shape.
     */
    panelWidths: PanelWidths.default({}),
    /** The legend under the Files tree was closed (its ×): it stays hidden and the tree takes the room. */
    filesLegendHidden: z.boolean().default(false),
    /** The view the Agents screen opens on: the last one picked of the line and the tiles. Archived is never kept. */
    agentsView: z.enum(['line', 'tiles']).default('line'),
    /** Teaching tips already shown once (`TIP_IDS`); each tip appears at most once, ever. */
    tipsSeen: TipsSeen.default([]),
  }),
  /**
   * Settings › Privacy: opt-in usage analytics and error reports (ADR 0011, wiki telemetry.md). Both
   * off by default; the first-run question sets both. Defaulted as a whole so older settings parse.
   */
  privacy: z
    .object({
      /** "Share anonymous usage analytics": screen views, feature events and performance numbers. */
      usageAnalytics: z.boolean().default(false),
      /** "Send crash and error reports": scrubbed error name, message and app-relative stack. */
      errorReports: z.boolean().default(false),
      /** The first-run question was answered, or a switch was changed in Settings: never ask again. */
      consentAnswered: z.boolean().default(false),
      /** Launches on which the question was shown and closed without a choice (asked at most MAX_CONSENT_PROMPTS times). */
      consentPromptsShown: z.number().int().min(0).max(1000).default(0),
    })
    .default({ usageAnalytics: false, errorReports: false, consentAnswered: false, consentPromptsShown: 0 }),
  /** The Files editor. Defaulted as a whole so older settings files parse. */
  editor: z
    .object({
      /**
       * Settings › Privacy › Show newer npm versions: an open package.json asks the public npm
       * registry for each dependency's latest version (package names only).
       */
      npmVersions: z.boolean().default(true),
      /**
       * Settings › Editor › Auto save: an edited file is written to disk a moment after you stop
       * typing (and before its tab closes), with no need for Ctrl/Cmd+S. Off: only Ctrl/Cmd+S saves.
       */
      autoSave: z.boolean().default(true),
    })
    .default({ npmVersions: true, autoSave: true }),
  /**
   * Artifact previews (ADR 0032). `allowedHosts`: web hosts every artifact preview may load assets
   * from (fonts, images, scripts, styles), added with "Always allow" in a preview's "Allow this site?"
   * bar and removed in Settings › Privacy. Any other host stays blocked until the user allows it.
   * `keepVersions`: Settings › Artifacts & claude.ai › Versions kept per artifact (ADR 0051), the
   * snapshots each artifact keeps: a whole number from 5 to 1000 (default 50) or `'all'`. Older
   * versions are deleted at each artifact's next save; boards keep at most 200 whatever the setting.
   * Defaulted as a whole so older settings files parse.
   */
  artifacts: z
    .object({
      allowedHosts: z.array(ArtifactHost).max(500).default([]),
      keepVersions: ArtifactKeepVersions.default(ARTIFACT_KEEP_VERSIONS_DEFAULT),
    })
    .default({ allowedHosts: [], keepVersions: ARTIFACT_KEEP_VERSIONS_DEFAULT }),
  /** Settings › Updates (M7). Defaulted as a whole so settings saved before M7 still parse. */
  updates: z
    .object({
      channel: UpdateChannel.default('stable'),
      /** Look for updates at startup and every few hours. */
      checkAutomatically: z.boolean().default(true),
      /** Download a found update in the background (only when this build can install it itself). */
      downloadAutomatically: z.boolean().default(true),
      /** Install a downloaded update when oIDE quits (after agents stop), without asking again. */
      installOnQuit: z.boolean().default(true),
    })
    .default({ channel: 'stable', checkAutomatically: true, downloadAutomatically: true, installOnQuit: true }),
  /**
   * Settings › Extensions › Marketplace index URL. Empty (the default) means the index bundled with
   * the app is the only one: oIDE fetches no remote index. Setting an https URL needs a native
   * confirmation in main (`confirmExecSettings`). See packages/protocol/src/distribution.ts.
   */
  marketplace: z
    .object({ indexUrl: z.string().max(2048).default('') })
    .default({ indexUrl: '' }),
  /**
   * Settings › Keyboard shortcuts: the user's rebinds, action id → key combos ("Mod+K", "J").
   * Only changed actions are stored; a missing action uses the built-in default, `[]` unbinds it.
   */
  keybindings: z.record(z.string().min(1).max(100), z.array(z.string().min(1).max(40)).max(4)).default({}),
  /**
   * Settings › Orchestrator (ADR 0059, wiki orchestrator.md): the agent the person talks to. Off by default; the
   * orchestrator service reads its CLI, model and effort from here. Defaulted as a whole so older settings files parse.
   */
  orchestrator: OrchestratorSettings.default(DEFAULT_ORCHESTRATOR_SETTINGS),
});
export type Settings = z.infer<typeof Settings>;

/** `<repo>/.oide/config.json` */
export const ProjectConfig = z.object({
  version: z.literal(1).default(1),
  defaultMode: PermissionMode.optional(),
  presetId: Id.optional(),
  setup: z.string().optional(),
  /**
   * Without a `setup`, oIDE installs a base-check worktree's dependencies from its lockfile
   * (`pnpm install --frozen-lockfile`, `npm ci`, ...; wiki verification.md › Base comparison). `false` turns
   * that off. Trusted projects only.
   */
  installDependencies: z.boolean().optional(),
  /**
   * Paths that always need a person in this project (gitignore-style, ADR 0035). Read from the main
   * checkout only; it can only add to the built-ins and the global list. Lenient: entries that are not
   * strings are dropped rather than failing the whole file (that would drop the other entries too).
   */
  humanPaths: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, HUMAN_PATHS_LIMITS.patterns).map((x) => x.trim().slice(0, HUMAN_PATHS_LIMITS.patternLength)) : v),
    z.array(z.string()).optional(),
  ),
  /**
   * The project's default design rules (artifacts.md › Design rules): a doc artifact or a project file
   * every design of the project follows unless it has its own choice. Trusted projects only.
   */
  designRules: lenientOptional(DesignRulesSource),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

/** `<repo>/.oide/permissions.json` */
export const ProjectPermissions = z.object({
  version: z.literal(1).default(1),
  allow: z.array(z.string()).default([]),
  ask: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
});
export type ProjectPermissions = z.infer<typeof ProjectPermissions>;

/** `<repo>/.oide/techniques.json` */
export const ProjectTechniques = z.object({
  version: z.literal(1).default(1),
  techniques: z.array(Technique).default([]),
});
export type ProjectTechniques = z.infer<typeof ProjectTechniques>;

/** `<repo>/.oide/extensions.json` */
export const ProjectExtensions = z.object({
  version: z.literal(1).default(1),
  enabled: z.record(z.string(), z.string()).default({}),
});
export type ProjectExtensions = z.infer<typeof ProjectExtensions>;

/** Limits of `.oide/checks.json` (measured checks, ADR 0033). */
export const PROJECT_CHECK_LIMITS = {
  maxChecks: 20,
  maxCommand: 2000,
  /** The question before an accept cuts a longer command in its middle: show it in full before that. */
  maxCommandAsked: 300,
  maxName: 100,
  defaultTimeoutSec: 900,
  maxTimeoutSec: 3600,
  /** `rerunFiles.report`: the longest path. */
  maxReport: 300,
  /** A gate rerun runs at most this many failing files one by one; more, and the whole check reruns. */
  maxRerunFiles: 10,
  /** The longest failing-file path oIDE puts into `rerunFiles.command`. */
  maxRerunFile: 300,
} as const;

/**
 * Gate batches › Fast checks first (wiki verification.md): a check whose typical duration is at most this is *fast*.
 * A slower one with no `rerunFiles` gets a hint (Settings › Projects › Checks, the readiness panel): a flaky test reruns it whole.
 */
export const FAST_CHECK_MS = 60_000;

/** The placeholder a `rerunFiles.command` carries: oIDE puts one failing file's path there. */
export const RERUN_FILES_PLACEHOLDER = '{files}';

/** A relative path inside the worktree: plain segments of letters, digits, `.`, `_` and `-`; no `.` or `..` segment. */
const plainRelativePath = (p: string): boolean => /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(p) && !p.split('/').some((seg) => seg === '.' || seg === '..');

/**
 * How the verification gate reruns a failed check by its failing test files only (wiki verification.md).
 * `report` is a file the check's own command writes (Vitest JSON or JUnit XML), relative to the worktree
 * and git-ignored; oIDE reads the failing files from it and runs `command` once per file, one at a time,
 * with `{files}` replaced by that file. Without a usable report, the whole check runs again.
 */
export const ProjectCheckRerunFiles = z.object({
  command: z
    .string()
    .min(1)
    .max(PROJECT_CHECK_LIMITS.maxCommand)
    .refine((c) => c.trim().length > 0 && !/[\r\n\0]/.test(c), 'one line, not empty')
    .refine((c) => c.includes(RERUN_FILES_PLACEHOLDER), `must contain ${RERUN_FILES_PLACEHOLDER}`),
  report: z.string().min(1).max(PROJECT_CHECK_LIMITS.maxReport).refine(plainRelativePath, 'a relative path inside the worktree (letters, digits, . _ - and /)'),
});
export type ProjectCheckRerunFiles = z.infer<typeof ProjectCheckRerunFiles>;

/**
 * How a check runs on some changed files only, instead of in full (wiki verification.md): `command` with `{files}`
 * replaced by those files, space-separated, in one run (e.g. `pnpm vitest related --run --passWithNoTests {files}`).
 * The gate uses it for a resubmit after a review send-back or a conflict round (the files changed since the checks last
 * passed); local landing for a recheck after main merged in cleanly.
 */
export const ProjectCheckRelatedFiles = z.object({
  command: z
    .string()
    .min(1)
    .max(PROJECT_CHECK_LIMITS.maxCommand)
    .refine((c) => c.trim().length > 0 && !/[\r\n\0]/.test(c), 'one line, not empty')
    .refine((c) => c.includes(RERUN_FILES_PLACEHOLDER), `must contain ${RERUN_FILES_PLACEHOLDER}`),
});
export type ProjectCheckRelatedFiles = z.infer<typeof ProjectCheckRelatedFiles>;

/** One check command a project declares: run by oIDE in an agent's worktree (wiki verification.md). */
export const ProjectCheck = z.object({
  /** A plain word: letters, digits, `-` and `_` (also the output file name). */
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, 'a plain word: letters, digits, - and _'),
  name: z.string().trim().min(1).max(PROJECT_CHECK_LIMITS.maxName),
  /** A shell line, run like `.oide/setup` (`cmd.exe /d /s /c` on Windows, `/bin/sh -c` elsewhere). */
  command: z.string().min(1).max(PROJECT_CHECK_LIMITS.maxCommand).refine((c) => c.trim().length > 0 && !/[\r\n\0]/.test(c), 'one line, not empty'),
  timeoutSec: z.number().int().min(1).max(PROJECT_CHECK_LIMITS.maxTimeoutSec).default(PROJECT_CHECK_LIMITS.defaultTimeoutSec),
  /** Optional: a gate rerun runs only the failing test files, one at a time, instead of the whole check. */
  rerunFiles: ProjectCheckRerunFiles.optional(),
  /** Optional: runs on some changed files only (`{files}`), when oIDE knows what changed since the check last passed. */
  relatedFiles: ProjectCheckRelatedFiles.optional(),
});
export type ProjectCheck =z.infer<typeof ProjectCheck>;

/** The setup command as Settings › Projects saves it (`.oide/config.json` › `setup`): one line, as long as a check's at most. */
export const ProjectSetupCommand = z
  .string()
  .trim()
  .min(1)
  .max(PROJECT_CHECK_LIMITS.maxCommand)
  .refine((c) => !/[\r\n\0]/.test(c), 'one line');

/**
 * How a fresh worktree of a trusted project gets its dependencies (wiki git-worktrees.md › Setup), as
 * `checks.forProject` reports it for the Autopilot readiness panel: the project's `.oide/setup`; else the
 * install line for the lockfile in the main checkout (default-setup.ts); else nothing, because the project
 * turned it off (`"installDependencies": false`) or has no lockfile oIDE knows.
 */
export const ProjectSetupInfo = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('declared'), command: z.string().max(4000) }),
  z.object({ kind: z.literal('lockfile'), lockfile: z.string().max(100), command: z.string().max(300) }),
  z.object({ kind: z.literal('none'), reason: z.enum(['opted-out', 'no-lockfile']) }),
]);
export type ProjectSetupInfo = z.infer<typeof ProjectSetupInfo>;

/**
 * How an agent's worktree got its dependencies when its setup ran (wiki agent-supervisor.md › Setup): `fresh`, a new
 * worktree; `reused`, a worktree that already had them (a recycled one); `prewarmed`, one oIDE prepared ahead of the agent.
 */
export const AGENT_SETUP_HOWS = ['fresh', 'reused', 'prewarmed'] as const;
export const AgentSetupHow = z.enum(AGENT_SETUP_HOWS);
export type AgentSetupHow = z.infer<typeof AgentSetupHow>;

/**
 * The typical agent setup of a project (`checks.forProject` › `setupTypical`, kept by main's setup-times.ts in local
 * state `setup:typical:<projectId>`): the median of its last 5 successful setups, how many there were, and whether
 * oIDE prepares warm worktrees for the project (absent while that does not exist: off).
 */
export const SetupTypical = z.object({
  ms: z.number().int().nonnegative(),
  n: z.number().int().min(1).max(5),
  warm: z.boolean().optional(),
});
export type SetupTypical = z.infer<typeof SetupTypical>;

/**
 * `<repo>/.oide/checks.json`. Its own file, not a field of `config.json`: an older build strips
 * fields it does not know when it rewrites a file. Read only from the project's main checkout, and
 * run only while a person accepted this exact list on this machine.
 */
export const ProjectChecks = z.object({
  version: z.literal(1).default(1),
  checks: z
    .array(ProjectCheck)
    .max(PROJECT_CHECK_LIMITS.maxChecks)
    .default([])
    .refine((list) => new Set(list.map((c) => c.id)).size === list.length, 'check ids must be unique'),
});
export type ProjectChecks = z.infer<typeof ProjectChecks>;

/** A model an agent CLI offers (Antigravity: one line of `agy models`, slug and label). */
export const CliModel = z.object({ id: z.string().min(1).max(200), label: z.string().max(200) });
export type CliModel = z.infer<typeof CliModel>;

/** The model families Presets and Spawn refer to; each is also an alias the Claude Code CLI takes. */
export const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus', 'fable'] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

/** Which model the Claude Code CLI ran for a bare family alias (`--model opus`), as an agent's `init` reported it. */
export const LatestModel = z.object({
  /** The exact id, as reported (`claude-opus-5-6`). */
  id: z.string().min(1).max(200),
  /** The CLI version that ran it. */
  cliVersion: z.string().max(100).optional(),
  /** When this id and CLI version were first reported (ms). */
  at: z.number(),
});
export type LatestModel = z.infer<typeof LatestModel>;
/** Model family (`MODEL_FAMILIES`) → what the CLI last ran for its alias. */
export const LatestModels = z.partialRecord(z.enum(MODEL_FAMILIES), LatestModel);
export type LatestModels = z.infer<typeof LatestModels>;

export const CliInfo = z.object({
  /** Which agent CLI this describes. Unset = Claude Code. */
  provider: AgentProvider.optional(),
  found: z.boolean(),
  path: z.string().optional(),
  version: z.string().optional(),
  inTestedRange: z.boolean().default(false),
  signedIn: z.enum(['yes', 'no', 'unknown']).default('unknown'),
  /** Flags detected from `claude --help`, used to hide unsupported controls. */
  features: z.record(z.string(), z.boolean()).default({}),
  /** Models the CLI lists (Antigravity: `agy models`; Codex: `model/list`). Claude Code models come from Settings › Models. */
  models: z.array(CliModel).max(200).optional(),
  /** Antigravity: the plan agy reported when a session started ("Antigravity Starter Quota"). Codex: the plan type ("free", "plus"). */
  planName: z.string().max(200).optional(),
  /** Antigravity, Codex: the CLI said the quota is used up; it resets at this time (ms), when it said when. */
  rateLimitedUntil: z.number().optional(),
  /** Codex: its plan usage windows (`account/rateLimits/updated`): percent used, window length and reset time. */
  usage: z
    .array(z.object({ usedPercent: z.number().min(0).max(1000), windowMinutes: z.number().int().min(0).optional(), resetsAt: z.number().optional() }))
    .max(4)
    .optional(),
  /** Claude Code: the model each family alias really ran, learned from agents on Latest. A family no agent ran yet is absent. */
  latestModels: LatestModels.optional(),
});
export type CliInfo = z.infer<typeof CliInfo>;

/** Tested CLI range. Updated by the weekly fixture job. */
export const TESTED_CLI_RANGE = { min: '2.1.0', max: '2.99.99' } as const;

/** An Antigravity agent's model that leaves the choice to agy (no `session/set_model`; ADR 0030). */
export const AGY_DEFAULT_MODEL = 'default';

/** Tested Antigravity CLI range (`agy --version`; recorded fixtures are from 1.5.20). */
export const TESTED_AGY_RANGE = { min: '1.5.0', max: '1.99.99' } as const;

/** A Codex agent's model that leaves the choice to Codex (no `model` sent; ADR 0040). */
export const CODEX_DEFAULT_MODEL = 'default';

/** Tested Codex CLI range (`codex --version`; recorded fixtures are from 0.172.0). */
export const TESTED_CODEX_RANGE = { min: '0.172.0', max: '0.999.999' } as const;

/**
 * Context windows by model, used for the context ring until the CLI reports the real one
 * (`result.modelUsage[model].contextWindow` or `/context`), which always wins.
 * 1,000,000 is what CLI 2.1.325 reports for claude-opus-5-5, claude-sonnet-5-5 and claude-haiku-5-5
 * (fixtures tools/fake-claude/fixtures/real-context-*.jsonl), and what CLI 2.1.354 reports for
 * claude-opus-5-6 and claude-sonnet-5-6, which its `opus` and `sonnet` aliases resolve to
 * (docs/wiki/pages/cli-integration.md, "Model aliases and windows").
 * claude-fable-5-2 is 1,000,000 too: a real Fable session reached 224k tokens on its first turn, past
 * the old 200k fallback. Models not verified fall back to 200,000.
 */
export const CONTEXT_WINDOWS: Array<{ match: RegExp; tokens: number }> = [
  { match: /\[1m\]/i, tokens: 1_000_000 },
  { match: /^claude-(opus|sonnet)-5-6\b/i, tokens: 1_000_000 },
  { match: /^claude-(opus|sonnet|haiku)-5-5\b/i, tokens: 1_000_000 },
  { match: /^claude-fable-5-2\b/i, tokens: 1_000_000 },
  { match: /^(opus|sonnet|haiku|fable)$/i, tokens: 1_000_000 },
  { match: /opus|sonnet|haiku|fable|claude/i, tokens: 200_000 },
];
export function contextWindowFor(model: string | undefined): number {
  if (!model) return 200_000;
  for (const c of CONTEXT_WINDOWS) if (c.match.test(model.trim())) return c.tokens;
  return 200_000;
}

/** The model id as `result.modelUsage` keys it: no `[1m]` suffix, lowercase (`claude-opus-5-5[1m]` → `claude-opus-5-5`). */
export function baseModelId(model: string): string {
  return model
    .replace(/\[[^\]]*\]\s*$/, '')
    .trim()
    .toLowerCase();
}

/**
 * The versions oIDE knows for each model family (newest first).
 * Settings > Models > Model versions pins a family to one of these; "latest" passes the family alias
 * to the CLI so it follows new releases, even ones missing here.
 */
export const KNOWN_MODEL_VERSIONS: Record<ModelFamily, Array<{ version: string; id: string }>> = {
  haiku: [{ version: '5.5', id: 'claude-haiku-5-5' }],
  sonnet: [
    { version: '5.6', id: 'claude-sonnet-5-6' },
    { version: '5.5', id: 'claude-sonnet-5-5' },
  ],
  opus: [
    { version: '5.6', id: 'claude-opus-5-6' },
    { version: '5.5', id: 'claude-opus-5-5' },
    { version: '5', id: 'claude-opus-5' },
    { version: '4.8', id: 'claude-opus-4-8' },
  ],
  fable: [{ version: '5.2', id: 'claude-fable-5-2' }],
};

/** The family when `model` is a bare alias (`opus`): the CLI picks the version. Undefined for an exact id. */
export function bareModelFamily(model: string): ModelFamily | undefined {
  return MODEL_FAMILIES.find((f) => f === model.trim().toLowerCase());
}

/**
 * How the model the CLI ran for a family's alias compares with the versions this oIDE release knows: `behind` when
 * it is a known version but not the newest one, `current` when it is the newest or one oIDE does not know (a newer
 * CLI knows more models than oIDE does), `unknown` when no agent reported one yet.
 */
export function latestModelState(family: ModelFamily, entry: Pick<LatestModel, 'id'> | undefined): 'unknown' | 'current' | 'behind' {
  if (!entry) return 'unknown';
  const id = baseModelId(entry.id);
  return KNOWN_MODEL_VERSIONS[family].findIndex((v) => v.id === id) > 0 ? 'behind' : 'current';
}

/**
 * Turn a slot model ("opus", or an exact id) into what goes to `--model`: the family alias when the
 * family is on "latest" (or unknown), the pinned model id otherwise. Exact ids pass through.
 */
export function resolveModel(model: string, versions: Record<string, string> = {}): string {
  const fam = model.toLowerCase() as ModelFamily;
  if (!(MODEL_FAMILIES as readonly string[]).includes(fam)) return model;
  const pinned = versions[fam];
  if (!pinned || pinned === 'latest') return fam;
  return KNOWN_MODEL_VERSIONS[fam].find((v) => v.version === pinned || v.id === pinned)?.id ?? fam;
}

/** Every slot of a strategy through `resolveModel`: bare family aliases follow Settings › Models › Model versions. */
export function resolveStrategy(strategy: ModelStrategy, versions: Record<string, string> = {}): ModelStrategy {
  return Object.fromEntries(
    Object.entries(strategy).map(([k, v]) => [k, typeof v === 'object' ? { ...v, model: resolveModel(v.model, versions) } : v]),
  ) as ModelStrategy;
}

/**
 * A permission rule oIDE is willing to pass to `--allowedTools` / `--disallowedTools`:
 * a tool name (`Edit`, `mcp__srv__tool`) optionally followed by `(specifier)`. The specifier may not
 * contain rule or list syntax (`(`, `)`, `,`), quotes, backslashes or newlines, so one rule can never
 * turn into several (e.g. `Bash(x) Bash(*)`) when the CLI splits the list. A trailing `:*` prefix
 * wildcard is allowed only for rules a person typed; suggested rules never contain `*` (see
 * `isSafeSuggestedSpecifier`).
 */
export function isValidPermissionRule(rule: string): boolean {
  if (rule.length === 0 || rule.length > 300) return false;
  const m = /^([A-Za-z][A-Za-z0-9_-]*)(?:\((.*)\))?$/.exec(rule);
  if (!m) return false;
  const spec = m[2];
  if (spec === undefined) return true;
  if (spec.trim() === '' || /[(),"'`\\\r\n]/.test(spec)) return false;
  // `*` only as the CLI's trailing prefix wildcard `:*`, or as a whole-specifier glob in paths like `src/**`.
  const withoutTrailing = spec.endsWith(':*') ? spec.slice(0, -2) : spec;
  if (/\*/.test(withoutTrailing) && !/^[A-Za-z0-9_./~-]+$/.test(withoutTrailing.replace(/\*/g, ''))) return false;
  return true;
}

/** Characters allowed in an exact command we suggest for "Always in <project>". */
export function isSafeSuggestedSpecifier(spec: string): boolean {
  return spec.length > 0 && spec.length <= 200 && !/[(),"'`*:\r\n]/.test(spec);
}

/* ---------------------------------------------------------- warm worktrees */

/** How many ready worktrees one project keeps: 0 is off. */
export function worktreePoolOf(s: { agents: { worktrees?: { pool?: Record<string, number> } } }, projectId: string): number {
  return Math.min(WORKTREE_POOL_MAX, Math.max(0, s.agents.worktrees?.pool?.[projectId] ?? WORKTREE_POOL_DEFAULT));
}

/* ---------------------------------------------------------- landing mode */

/** The landing part of the settings, as loosely as tests and older documents may carry it. */
type LandingSettings = { agents: { landing: { mode?: Record<string, LandingMode>; openPr?: 'never' | 'verified'; autoMerge?: Record<string, { on?: boolean } | undefined>; localMerge?: Record<string, { on?: boolean; push?: boolean } | undefined> } } };

/** Settings › Projects › How work lands for one project: `manual` unless a person chose otherwise on this computer. */
export function landingModeOf(s: LandingSettings, projectId: string): LandingMode {
  return s.agents.landing.mode?.[projectId] ?? 'manual';
}

/** "Check up to N Verified changes together" for a project that never chose. */
export const LANDING_BATCH_DEFAULT = 4;

/** How many Verified changes the merge queue checks together in one project (1: one at a time). */
export function landingBatchOf(s: { agents: { landing: { batch?: Record<string, number> } } }, projectId: string): number {
  return Math.min(LOCAL_LANDING_BATCH_MAX, Math.max(1, s.agents.landing.batch?.[projectId] ?? LANDING_BATCH_DEFAULT));
}

/* ------------------------------------------------------------ gate batches */

/** The gate batch setting of one project: `auto` unless a person chose a number on this computer. */
export function gateBatchOf(s: { agents: { verification: { gateBatch?: Record<string, GateBatch> } } }, projectId: string): GateBatch {
  return s.agents.verification.gateBatch?.[projectId] ?? 'auto';
}

/** The most members a gate batch may take under a setting: `GATE_BATCH_AUTO_CAP` for `auto`; 1 means no batches. */
export function gateBatchCap(v: GateBatch): number {
  return v === 'auto' ? GATE_BATCH_AUTO_CAP : Math.min(GATE_BATCH_MAX, Math.max(1, Math.floor(v)));
}

/**
 * "Ask the forge to merge verified pull requests" applies: its switch is on and the project does not
 * merge into main itself (one landing path per project). Under "Manual" a switch left on from before
 * still asks for the pull requests a person opened, as it did before the landing mode.
 */
/**
 * Settings › Agents › Autopilot › Fix main on its own, for a project: on unless the person turned it off
 * (ADR 0039 amendment 2026-12-07). It only acts on a project whose board has Autopilot on.
 */
export function fixMainOn(s: { agents: { autopilot: { fixMain?: Record<string, boolean> } } }, projectId: string): boolean {
  return s.agents.autopilot.fixMain?.[projectId] !== false;
}

/* --------------------------------------- the model Autopilot's builders use */

/** What the functions below read of the settings, as loosely as tests and older documents may carry it. */
type AutopilotModelsSettings = {
  agents: { autopilot: { models?: Record<string, AutopilotModels> } };
  models: { presets: readonly FocusPreset[]; custom: readonly CustomModel[]; versions: Record<string, string> };
};

/**
 * The strategy a project chose for Autopilot's builders on `provider`, or undefined for the project's default: nothing
 * chosen for that CLI, or a preset or a "Your models" entry (`custom:<id>`) that was deleted since. Never the store's
 * `strategyFor`, which answers Balanced for a preset that is gone.
 */
export function autopilotStrategyFor(s: AutopilotModelsSettings, projectId: string, provider: AgentProvider): ModelStrategy | undefined {
  const own = s.agents.autopilot.models?.[projectId];
  if (!own) return undefined;
  if (provider !== 'claude') {
    const slug = own[provider];
    return slug ? { kind: 'single', lead: { model: slug } } : undefined;
  }
  const chosen: ModelStrategy | undefined = own.model ? { kind: 'single', lead: own.model } : s.models.presets.find((p) => p.id === own.presetId)?.strategy;
  if (!chosen) return undefined;
  const gone = Object.values(chosen).some((v) => typeof v === 'object' && v.model.startsWith('custom:') && !s.models.custom.some((c) => `custom:${c.id}` === v.model));
  return gone ? undefined : resolveStrategy(chosen, s.models.versions);
}

/** The choice as the line's Changes tab records it: an enum value, never a model's or an own preset's name. */
export function autopilotModelsValue(s: { agents: { autopilot: { models?: Record<string, AutopilotModels> } } }, projectId: string): 'project_default' | 'own' | (typeof BUILTIN_PRESET_IDS)[number] {
  const own = s.agents.autopilot.models?.[projectId];
  if (own?.model || own?.antigravity || own?.codex) return 'own';
  if (!own?.presetId) return 'project_default';
  return BUILTIN_PRESET_IDS.find((id) => id === own.presetId) ?? 'own';
}

/* ---------------------------------- the extensions Autopilot's builders use */

type AutopilotExtensionsSettings = { agents: { autopilot: { extensions?: Record<string, string[]> } } };

/** The exact list of extensions a project allows Autopilot's builders (`[]`: none), or undefined for every one that is on. */
export function autopilotExtensionsFor(s: AutopilotExtensionsSettings, projectId: string): string[] | undefined {
  return s.agents.autopilot.extensions?.[projectId];
}

/** The choice as the line's Changes tab records it: `all`, or how many are allowed; never an extension's id. */
export function autopilotExtensionsValue(s: AutopilotExtensionsSettings, projectId: string): 'all' | number {
  return autopilotExtensionsFor(s, projectId)?.length ?? 'all';
}

export function forgeAutoMergeOn(s: LandingSettings, projectId: string): boolean {
  return s.agents.landing.autoMerge?.[projectId]?.on === true && landingModeOf(s, projectId) !== 'merge_main';
}

/**
 * The one-time migration to the landing mode (ADR 0038 amendment "One choice per project"), for the
 * projects open at upgrade. A project with the local merge queue on starts on `merge_main`; one without
 * it, while the global "Open pull requests on their own" was on, starts on `pull_request`; every other
 * project stays `manual`. The old switches are turned off in the same patch, so running it again (or for
 * a project opened later) changes nothing. Undefined when there is nothing to migrate.
 */
export function migrateLandingModes(s: LandingSettings, projectIds: readonly string[]): { agents: { landing: Record<string, unknown> } } | undefined {
  const landing = s.agents.landing;
  const legacyOn = Object.entries(landing.localMerge ?? {}).filter(([, c]) => c?.on === true);
  if (landing.openPr !== 'verified' && legacyOn.length === 0) return undefined;
  const mode: Record<string, LandingMode> = {};
  for (const id of projectIds) {
    if (landing.mode?.[id]) continue;
    if (landing.localMerge?.[id]?.on === true) mode[id] = 'merge_main';
    else if (landing.openPr === 'verified') mode[id] = 'pull_request';
  }
  // Projects not open now keep their own entry: their old queue switch becomes the mode too.
  for (const [id] of legacyOn) if (!landing.mode?.[id] && !mode[id]) mode[id] = 'merge_main';
  return {
    agents: {
      landing: {
        mode,
        openPr: 'never',
        localMerge: Object.fromEntries(legacyOn.map(([id]) => [id, { on: false }])),
      },
    },
  };
}

/**
 * Do not disturb (`agents.notifications.snoozedUntil`): when the pause ends, or undefined when notifications are on.
 * The one check behind desktop notifications, the taskbar flash, the orchestrator's voice and the status bar bell.
 */
export function notificationsPausedUntil(n: { snoozedUntil?: number | undefined } | null | undefined, now = Date.now()): number | undefined {
  const until = n?.snoozedUntil ?? 0;
  return until > now ? until : undefined;
}

/** The lengths the status bar bell offers. */
export type SnoozeChoice = '1h' | '4h' | 'tomorrow';

const HOUR_MS = 3_600_000;

/** 08:00 local time on the next calendar day ("until tomorrow"), even when it is before 08:00 now. */
export function nextMorning(now: number): number {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

/** When a pause that starts now ends: the bell's choices, or a length in minutes (`notifications.pause`). */
export function snoozeEnd(choice: SnoozeChoice | { minutes: number }, now: number): number {
  if (typeof choice === 'object') return now + choice.minutes * 60_000;
  return choice === '1h' ? now + HOUR_MS : choice === '4h' ? now + 4 * HOUR_MS : nextMorning(now);
}

/** Shortest and longest pause `notifications.pause` takes in minutes. */
export const PAUSE_MINUTES = { min: 5, max: 1440 } as const;

/** `notifications.pause`: a length in whole minutes, or until tomorrow (`nextMorning`). */
export const NotificationsPauseInput = z.union([z.strictObject({ minutes: z.number().int().min(PAUSE_MINUTES.min).max(PAUSE_MINUTES.max) }), z.strictObject({ until: z.literal('tomorrow') })], {
  error: `Give minutes (a whole number from ${PAUSE_MINUTES.min} to ${PAUSE_MINUTES.max}) or until: 'tomorrow'`,
});
export type NotificationsPauseInput = z.infer<typeof NotificationsPauseInput>;

/** What `notifications.pause` and `notifications.resume` answer: the pause's end (ms since the epoch, and as local time text), or that notifications are on. */
export const NotificationsPauseState = z.discriminatedUnion('paused', [z.object({ paused: z.literal(true), until: z.number().int(), untilText: z.string() }), z.object({ paused: z.literal(false) })]);
export type NotificationsPauseState = z.infer<typeof NotificationsPauseState>;
