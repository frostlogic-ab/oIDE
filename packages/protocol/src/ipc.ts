import { z } from 'zod';
import { AGENT_GOAL_MAX, AgentProvider, AgentSpec, BackgroundCommandInfo, BackgroundStopResult, AgentStatus, AgentSummary, ContextChip, Effort, GitRef, Id, LineRerunSkip, MESSAGE_ARTIFACT_LIMIT, MessageAttachments, ModelSlot, ModelStrategy, PermissionAnswer, PermissionMode, ReadImage, UserMessage } from './agent.js';
import { ARTIFACT_EXPORT_LIMITS, ArtifactCreatedFrom, ArtifactExportFormat, ArtifactExportMime, ArtifactExportScale, ArtifactFile, ArtifactFileContent, ArtifactHost, ArtifactHostScope, ArtifactKind, ArtifactMeta, ArtifactPath, ArtifactRepoState, ArtifactUploads, ArtifactUse, ArtifactVersion, ARTIFACT_LIMITS, DesignRules, DesignRulesInfo, DesignRulesOptions, DesignRulesSource, IMPORT_NEEDS_CONTENT } from './artifacts.js';
// Point and comment pins (kept per artifact in ui_state): its own line, so the list above merges cleanly.
import { ArtifactPins } from './artifacts.js';
// Design panel direct edits (artifacts.applyDesignEdits): its own line too.
import { DesignAsset, DesignAssets, DesignEdit, DesignEditsResult, DesignSourceInfo, DESIGN_ASSET_LIMITS, DESIGN_EDIT_LIMITS } from './artifacts.js';
// New artifact › Import from a Figma link: the connector check (ADR 0047). Its own line too.
import { FigmaConnectorStatus } from './artifacts.js';
// Artifact folders (ADR 0053). Its own line too.
import { ARTIFACT_FOLDER_LIMITS, ArtifactFiledVia, ArtifactFolder, ArtifactFolderName, ArtifactFolders } from './artifacts.js';
import { BOARD_LIMITS, BoardOps, KanbanBoard, ReviewCard } from './board.js';
import { BOARD_PLAN_LIMITS, BoardPlanDesignSince, BoardPlanSource, DesignPlanned } from './board-plan.js';
import { CARD_IMAGE_LIMITS, CardImageUpload } from './board-images.js';
import { RESEARCH_LIMITS, ResearchDepth, ResearchSource } from './research.js';
import { DesignShot, EVIDENCE_LIMITS, EvidenceId, EvidenceImage, ReviewDesign } from './evidence.js';
import { AutopilotStatus, MainCheckOutcome } from './autopilot.js';
import { AutopilotRuns } from './autopilot-runs.js';
import { LINE_CHANGES_KEEP, LineChange } from './line-changes.js';
import { ReadyWorktrees } from './ready-worktrees.js';
import { LocalLandingStatus, LocalMergeId } from './local-landing.js';
import { ScheduleSaveInput, ScheduleView } from './schedules.js';
import { IssueSyncStatus } from './issue-sync.js';
import { MainCiStatus } from './main-ci.js';
import { AgentEvent } from './events.js';
import { CustomServer, ExtensionProjectState, ExtensionSettingField, ExtensionSettingValue, ExtensionStatus, ExtensionUpdate, InstalledExtension, MarketplaceEntry } from './extensions.js';
import { CloneProgress, CloneUrl, FolderName, GithubRepo } from './newProject.js';
import { AgentLeftovers, BranchList, BranchSource, CommitInfo, FileChanges, FileDiff, FileNode, MergePrediction, OpenFileRequest, OverlapWarning, Project, ReviewComment, SyncState, WorktreeInfo } from './project.js';
import { CliInfo, CustomModel, FocusPreset, NotificationsPauseInput, NotificationsPauseState, ProjectCheck, ProjectSetupCommand, ProjectSetupInfo, Settings, SetupTypical, Technique } from './settings.js';
import { HUMAN_PATHS_LIMITS, HumanPathPattern } from './human-paths.js';
import { AccountId, AccountKey, AccountLabel, AccountUsage, ClaudeAccount } from './accounts.js';
import { UpdateInstallTrigger, UpdateStatus, WhatsNew, WhatsNewClose } from './updates.js';
import { FindByNameInput, FindByNameOutput, ReplaceInput, ReplaceOutput, SearchContentInput, SearchResultsEvent } from './search.js';
// The orchestrator (ADR 0059). Its own line, so the lists above merge cleanly.
import { OrchestratorDriveInput, OrchestratorEvent, OrchestratorSendInput, OrchestratorSetRealtimeKeyInput, OrchestratorStatus, OrchestratorThreadInput, OrchestratorThreadPage } from './orchestrator.js';
import { OrchestratorConfirmAnswerInput } from './orchestrator-approvals.js';
import { OrchestratorPlanIdInput, OrchestratorPlans } from './orchestrator-plans.js';
import { PUSH_NAME_MAX, PushDevice, PushStatus, PushSubscriptionInput, PushTestResult } from './push.js';
import { UiOpenRequest } from './ui-open.js';
// Voice in (ADR 0060). Its own line, so the lists above merge cleanly.
import { VoiceAudioInput, VoiceCloseInput, VoiceEvent, VoiceHoldInput, VoiceOpenInput, VoiceOpenOutput, VoicePressedInput, VoiceStatus, VoiceTapInput } from './voice-in.js';
// The cloud realtime voice (ADR 0059 Decision 10). Its own line, so the lists above merge cleanly.
import { RealtimeVoiceEvent } from './realtime-voice.js';
import { VoiceOutEvent, VoiceOutPlayedInput, VoiceOutStatus } from './voice-out.js';
import { VoiceModelDownloadInput, VoiceSetupDismissInput, VoiceSetupEvent, VoiceSetupStatus } from './voice-setup.js';
import { ProjectScript } from './scripts.js';
// First-run setup (ADR 0070). Its own line, so the lists above merge cleanly.
import { SetupClaimInput, SetupState, SetupStep, SetupUpdateInput } from './setup.js';
// The Vault (ADR 0068). Its own line, so the lists above merge cleanly.
import { VaultRemoved, VaultRemoveInput } from './vault.js';
import { VaultConfirmTabInput, VaultCreated, VaultCreateInput, VaultRecoverInput, VaultRecoveryCodeReplaced, VaultReplaceRecoveryCodeInput, VaultStatus, VaultTabConfirmed, VaultUnlocked, VaultUnlockInput } from './vault.js';
// Its entries.
import { VaultAccessChanged, VaultAccessInfo, VaultAccessList, VaultAccessRevoked, VaultAnswerRequestInput, VaultGiveAccessInput, VaultLastUse, VaultRequest, VaultRequestAnswered, VaultRevokeAccessInput, VaultWaitReason } from './vault.js';
import { VaultLogChanged, VaultLogCheck, VaultLogQuery, VaultLogRead, VaultMoved, VaultMoveInput, VaultSystemChanged, VaultSystemIdInput, VaultSystemList } from './vault.js';
import { VaultAddEntryInput, VaultClearCopiedInput, VaultClipboardCleared, VaultEditEntryInput, VaultEntryChanged, VaultEntryIdInput, VaultEntryList, VaultEntrySummary, VaultMakeSshKeyInput, VaultReplaceValueInput, VaultRevealInput, VaultValue } from './vault.js';
import {
  LspAt,
  LspCompletionItem,
  LspCompletionList,
  LspDiagnosticsEvent,
  LspDocument,
  LspFormatInput,
  LspHighlight,
  LspHover,
  LspLocation,
  LspSignatureHelp,
  LspStateEvent,
  LspStatus,
  LspSymbol,
  LspSync,
  LspTextEdit,
} from './lsp.js';
import { DependencyVersions, DependencyVersionsInput } from './dependencies.js';
import { TelemetryConsentInput, TelemetryStatus, TelemetryTrackInput } from './telemetry/index.js';
import { VideoExportOptions } from './video-export.js';
import { BoardFlow, FlowOideVersion, SubscriptionKey, SubscriptionUsage, UsageRange, UsageStats } from './usage.js';
import { WindowOpenTrigger } from './windows.js';
import { AppMenuWindowItem } from './menu.js';
import { WebBrowseResult, WebDialogAnswer, WebDialogRequest } from './web.js';

/** A `cardContentHash` (sha256 hex): a kanban card as the user saw it (ADR 0037). */
const ContentHash = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The IPC contract. Every renderer → main command is a request/response pair, validated with Zod
 * in main (input) and optionally in the renderer (output). Every main → renderer event is streamed.
 *
 * Preload exposes exactly one object, `window.oide`:
 *   window.oide.invoke(command, input) → Promise<output>
 *   window.oide.on(event, listener) → unsubscribe
 * No `ipcRenderer` leaks into React code.
 */

const cmd = <I extends z.ZodType, O extends z.ZodType>(input: I, output: O) => ({ input, output });
const Void = z.void().or(z.undefined()).or(z.null());
const Ok = z.object({ ok: z.literal(true) });

/** Largest image file the Files image viewer reads or its tools write (bytes). */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

/** An artifact in a folder being deleted that is busy (`reason`: why, for the person) or could not be deleted. */
export const ArtifactFolderItemIssue = z.object({ id: Id, title: z.string(), reason: z.string() });
export type ArtifactFolderItemIssue = z.infer<typeof ArtifactFolderItemIssue>;

/** `artifacts.folderContents`: what deleting a folder deletes. `folders` leaves out the folder itself. */
export const ArtifactFolderContents = z.object({
  artifacts: z.number().int().nonnegative(),
  folders: z.number().int().nonnegative(),
  repoArtifacts: z.number().int().nonnegative(),
  titles: z.array(z.string()).max(10),
  busy: z.array(ArtifactFolderItemIssue),
});
export type ArtifactFolderContents = z.infer<typeof ArtifactFolderContents>;

/** One row of Settings › Diagnostics. Values are redacted (home folder → `~`, no tokens). */
export const DiagnosticCheck = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(['ok', 'warn', 'error', 'info']),
  value: z.string(),
  detail: z.string().optional(),
});
export type DiagnosticCheck = z.infer<typeof DiagnosticCheck>;
export const Diagnostics = z.object({ generatedAt: z.string(), checks: z.array(DiagnosticCheck), report: z.string() });
export type Diagnostics = z.infer<typeof Diagnostics>;

/** `git merge-tree --write-tree` (overlap detection, local merge preview) needs git 2.38. */
export const MIN_GIT = [2, 38, 0] as const;

/** A worktree folder oIDE could not delete yet and keeps retrying (Settings › Diagnostics). */
export const PendingCleanupInfo = z.object({
  path: z.string(),
  /** The folder's own name. */
  name: z.string(),
  addedAt: z.number(),
  attempts: z.number().int(),
  nextAttemptAt: z.number().optional(),
  lastError: z.enum(['locked', 'denied', 'other']).optional(),
  /** oIDE stopped trying on its own; Retry now still tries it. */
  gaveUp: z.boolean().optional(),
  /** Friendly names of the programs last seen holding it. */
  holders: z.array(z.string()).default([]),
});
export type PendingCleanupInfo = z.infer<typeof PendingCleanupInfo>;

/** A program that holds a folder open (executable names only, never paths). */
export const FolderHolderInfo = z.object({
  label: z.string(),
  category: z.enum(['docker', 'editor', 'terminal', 'node', 'unknown']),
  exes: z.array(z.string()),
  pids: z.array(z.number().int()),
});
export type FolderHolderInfo = z.infer<typeof FolderHolderInfo>;

/** Files picked in `dialog.pickFiles` or dropped on an input (`OideBridge.attachDropped`). */
export const PickedAttachments = z.object({
  attachments: MessageAttachments,
  rejected: z.array(z.object({ name: z.string(), reason: z.string() })).default([]),
});
export type PickedAttachments = z.infer<typeof PickedAttachments>;

/**
 * A board card that links a design (`artifacts.designCards`): where it sits (`column`, the column's
 * name) and whether that column closes it (`done`: one of the board's done columns).
 */
export const DesignCardLink = z.object({
  boardId: Id,
  boardTitle: z.string(),
  cardId: z.string().max(64),
  cardTitle: z.string(),
  column: z.string(),
  done: z.boolean(),
});
export type DesignCardLink = z.infer<typeof DesignCardLink>;
/**
 * A design's cards (`artifacts.designCards`): the first 50 that link it, and the counts over all of them
 * (`total` cards, `done` of those in a done column), so progress stays right past the cap.
 */
export const DesignCardLinks = z.object({ cards: z.array(DesignCardLink).max(50), total: z.number().int().nonnegative(), done: z.number().int().nonnegative() });
export type DesignCardLinks = z.infer<typeof DesignCardLinks>;

export const Scope = z.union([z.literal('all'), Id]);
export type Scope = z.infer<typeof Scope>;

export const Commands = {
  // App / CLI
  /** oIDE's version, the platform and the user-data folder. */
  /** `openSetup`: tests only (`Platform.openSetup`), the step of setup a window starts on. */
  'app.info': cmd(Void, z.object({ version: z.string(), platform: z.string(), userData: z.string(), openSetup: SetupStep.optional() })),
  /**
   * Opens another oIDE window on the same profile (docs/wiki/pages/windows.md). `from` says which
   * control opened it (telemetry `window_opened`); main only accepts the in-window ones here.
   */
  'app.newWindow': cmd(z.object({ from: WindowOpenTrigger.extract(['shortcut', 'command']).optional() }), Ok),
  /** Settings › Diagnostics: CLI, git ≥ 2.38, gh, node, keychain, database, MCP port, logs; `report` is the copyable text. */
  'app.diagnostics': cmd(Void, Diagnostics),
  /** Settings › Diagnostics › Open logs folder (`<userData>/logs`). */
  'app.openLogsFolder': cmd(Void, Ok),
  /** Settings › Diagnostics › Folders waiting to be removed (worktrees a program held open). */
  'app.pendingCleanups': cmd(Void, z.array(PendingCleanupInfo)),
  /** "Retry now": one queued folder (`path` must be in the queue), or all of them. */
  'app.retryCleanup': cmd(z.object({ path: z.string().max(4096).optional() }), z.object({ removed: z.array(z.string()), stillPending: z.array(z.string()), gaveUp: z.array(z.string()) })),
  /** "Show holders": which programs hold a queued folder open (`path` must be in the queue). */
  'app.cleanupHolders': cmd(z.object({ path: z.string().max(4096) }), z.object({ supported: z.boolean(), holders: z.array(FolderHolderInfo), error: z.string().optional() })),
  /**
   * What's new after an update (docs/wiki/pages/whats-new.md): the changelog since the version the
   * user last ran, or null (fresh install, same version, nothing in the changelog). `whatsNewSeen`
   * records the running version so the dialog does not come back; `via` is for telemetry only.
   */
  'app.whatsNew': cmd(Void, WhatsNew.nullable()),
  /** Records the running version as seen, so What's new does not open again. */
  'app.whatsNewSeen': cmd(z.object({ via: WhatsNewClose }), Ok),
  /** First-run setup: the person's answers, the steps they went through, and whether setup opened, was left and shows in the status bar. */
  'setup.get': cmd(Void, SetupState),
  /**
   * Save answers of setup, steps the person has left, or whether unfinished setup shows in the status bar. Only what is
   * given changes; `visited` adds steps. Answers only make suggestions: no setting changes with them.
   */
  'setup.update': cmd(SetupUpdateInput, SetupState),
  /**
   * A window asks, before it draws anything, whether it should open setup by itself: true once per profile, for the first
   * window that asks on a new one. A file waiting to be opened, or `taken`, uses that one time up: setup then counts as left.
   */
  'setup.claimOpen': cmd(SetupClaimInput, z.boolean()),
  /** A screen's error boundary caught an error; main writes it (redacted) to the main log. No props, state, prompts or code. */
  'app.reportError': cmd(z.object({ screen: z.string().max(60), name: z.string().max(120), message: z.string().max(2000), stack: z.string().max(8000).optional(), componentStack: z.string().max(8000).optional() }), Ok),
  /**
   * Opt-in telemetry (ADR 0011). `track`: the renderer reports a screen view, a renderer catalogue event,
   * an error or web vitals; main validates it against the catalogue (packages/protocol/src/telemetry/),
   * applies consent and may drop it. Always answers ok, sent or not.
   */
  'telemetry.track': cmd(TelemetryTrackInput, Ok),
  /** Whether opt-in telemetry is on, and whether the first-run question was answered. */
  'telemetry.status': cmd(Void, TelemetryStatus),
  /** The first-run question: `shown` when it appears, then `accept` / `decline` / `later` (closed without a choice). */
  'telemetry.consent': cmd(TelemetryConsentInput, TelemetryStatus),
  /** Finds the Claude Code CLI (`claude`) and its version, signed in or not. */
  'cli.detect': cmd(Void, CliInfo),
  /** Starts `claude` in a pty for the sign-in dialog, which draws it (the size is the dialog's xterm). */
  'cli.openSignIn': cmd(z.object({ cols: z.number().int().optional(), rows: z.number().int().optional() }).optional(), z.object({ terminalId: Id })),
  /**
   * Any agent CLI (ADR 0030). `claude` answers like `cli.detect`; `antigravity` finds the user's `agy`,
   * its version and `agy models`. `refresh` detects again instead of answering from the last detection.
   */
  'providers.detect': cmd(z.object({ provider: AgentProvider, refresh: z.boolean().optional() }), CliInfo),
  /** A terminal running the CLI itself for its vendor's own sign-in (`claude`, or `agy`). oIDE never signs in for it. */
  'providers.openSignIn': cmd(z.object({ provider: AgentProvider, cols: z.number().int().optional(), rows: z.number().int().optional() }), z.object({ terminalId: Id })),

  // Claude Code accounts (ADR 0021). Main makes the id and the config folder; no path crosses IPC.
  /** Adds a Claude Code account under a label; sign in to it afterwards with its own CLI. */
  'accounts.add': cmd(z.object({ label: AccountLabel }), ClaudeAccount),
  /** Renames an account's label. */
  'accounts.rename': cmd(z.object({ id: AccountKey, label: AccountLabel }), Ok),
  /** Removes it from oIDE only: its folder (and the CLI's sign-in inside it) stays on disk. Refused while agents use it. */
  'accounts.remove': cmd(z.object({ id: AccountId }), Ok),
  /** A terminal running `claude` with this account's CLAUDE_CONFIG_DIR, for Anthropic's own sign-in. */
  'accounts.openSignIn': cmd(z.object({ id: AccountKey, cols: z.number().int().optional(), rows: z.number().int().optional() }), z.object({ terminalId: Id })),
  /** Plan usage, sign-in state and tokens today per account (status bar). */
  'accounts.usage': cmd(Void, z.array(AccountUsage)),

  // Projects
  /** Every project open in oIDE. */
  'projects.list': cmd(Void, z.array(Project)),
  /** Opens a git repository as a project: `path` is the folder (without it, a native folder picker asks the person). Asks for trust. */
  'projects.open': cmd(z.object({ path: z.string().optional() }), Project.nullable()),
  /** Remove from oIDE only: the folder stays; agents are removed, their worktree folders kept. */
  'projects.remove': cmd(z.object({ projectId: Id }), Ok),
  /**
   * Remove & delete (Projects sidebar › right click): remove the project, delete its agents' worktrees
   * and move its folder to the system trash. `confirmName` must equal the project's name (typed by the
   * user). `deleted: false` + `error`: removed, but the folder could not be moved to the trash.
   */
  'projects.delete': cmd(z.object({ projectId: Id, confirmName: z.string().max(512) }), z.object({ deleted: z.boolean(), error: z.string().optional() })),
  /**
   * Trusts or untrusts a project: untrusted projects ignore `.oide/setup`, allow rules and project MCP servers.
   * `ask` (the window's Trusted switch): trusting first shows the native question an open shows; "Not now" is
   * `declined` and changes nothing. Ignored when `trusted` is false.
   */
  'projects.trust': cmd(z.object({ projectId: Id, trusted: z.boolean(), ask: z.literal(true).optional() }), Project),
  /**
   * Initialise git in a folder that is not a repository yet (Open folder › "Initialize git"), with
   * a first commit so agents have a base: the folder's files (`commitFiles`) or an empty commit.
   * `path` must be a folder the user picked this session (SEC-08). Asks for trust like an open.
   */
  'projects.initFolder': cmd(z.object({ path: z.string().min(1).max(4096), commitFiles: z.boolean().default(true) }), Project),
  /**
   * New repository: `<parent>/<name>` (must not exist, or be empty), `git init` on `main`, a README
   * (or an empty first commit), then opened and trusted (the user made it). `parent` must be picked
   * this session or hold an open project.
   */
  'projects.create': cmd(z.object({ parent: z.string().min(1).max(4096), name: FolderName, readme: z.boolean().default(true) }), Project),
  /**
   * Clone `url` into `<parent>/<name>` and open it (asks for trust: it is someone else's code).
   * Streams `projects.cloneProgress`; one clone at a time (`conflict` while one runs). Resolves null
   * when cancelled (`projects.cancelClone`); a failed or cancelled clone leaves no folder behind.
   */
  'projects.clone': cmd(z.object({ url: CloneUrl, parent: z.string().min(1).max(4096), name: FolderName, source: z.enum(['url', 'github']).default('url') }), Project.nullable()),
  /** Cancels the running `projects.clone`; nothing is left behind. */
  'projects.cancelClone': cmd(Void, Ok),
  /** The user's GitHub repositories through their own `gh` login (never its token). `available: false` when gh is missing or signed out. */
  'projects.githubRepos': cmd(Void, z.object({ available: z.boolean(), reason: z.string().optional(), repos: z.array(GithubRepo) })),
  /** The Wall scope: every project (`all`) or one project id. */
  'scope.get': cmd(Void, Scope),
  /** Sets the Wall scope: every project (`all`) or one project id. */
  'scope.set': cmd(z.object({ scope: Scope }), Scope),

  // Agents
  /** Every agent on the Wall (not archived): status, title, project, branch, pending prompt and review. */
  'agents.list': cmd(Void, z.array(AgentSummary)),
  /** Spawn: `artifactId` and `workIn: 'artifact-folder'` are refused here (artifact agents start with `artifacts.startAgent`). */
  'agents.spawn': cmd(AgentSpec, z.array(AgentSummary)),
  /**
   * `merge-conflicts`, `ci-failure`, `check-failure` and `oide-notice` messages come from main only (`git.askToResolve`,
   * PR auto-fix, the verification gate, the overlap notice): the renderer cannot send one.
   */
  'agents.send': cmd(
    z.object({
      agentId: Id,
      message: UserMessage.refine((m) => m.kind !== 'merge-conflicts' && m.kind !== 'ci-failure' && m.kind !== 'check-failure' && m.kind !== 'oide-notice', {
        message: 'merge-conflicts, ci-failure, check-failure and oide-notice messages are sent by oIDE only',
      }),
    }),
    Ok,
  ),
  /** Answers an agent's pending permission prompt or question, for the exact `requestId` (allow, optionally always, or deny). */
  'agents.answerPermission': cmd(z.object({ agentId: Id, answer: PermissionAnswer }), Ok),
  /** Changes an agent's permission mode (default, acceptEdits, plan, auto, or Bypass where Settings allows it). */
  'agents.setMode': cmd(z.object({ agentId: Id, mode: PermissionMode }), Ok),
  /**
   * Another model or effort for the lead. Applied from the next turn: an idle process restarts with
   * `--resume` and the new flags when the next message is sent; a working turn is left to finish.
   * Refused (`conflict`) for an agent on a custom model.
   */
  'agents.setModel': cmd(z.object({ agentId: Id, model: z.string().trim().min(1).max(200), effort: Effort.optional() }), Ok),
  /** Stops an agent's running turn; it stays on the Wall and can be sent a message again. */
  'agents.stop': cmd(z.object({ agentId: Id }), Ok),
  /**
   * Stop on the board's "Stop the agent working on this card?" (kanban-boards.md › Board changes reach
   * the agent). Main checks the card is closed (in a done column that is not the merged one, the agent
   * still linked) or gone from the board, stops the agent and records why (`stoppedFor`). The worktree
   * stays. `cardTitle` is used only for a deleted card (main reads the title of a closed one).
   */
  'agents.stopForCard': cmd(z.object({ agentId: Id, boardId: Id, cardId: z.string().min(1).max(64), cardTitle: z.string().max(500).optional() }), Ok),
  /**
   * Send the changes: main sends the agent a message with what changed on its card since it last
   * received it (title, description, criteria). Refused (`conflict`) unless the card changed and
   * every changed part was written by the person (`cardChange.canSend`).
   */
  'agents.sendCardChanges': cmd(z.object({ agentId: Id }), Ok),
  /** Pauses an agent: its process stops and its pending prompts are denied; resume continues the session. */
  'agents.pause': cmd(z.object({ agentId: Id }), Ok),
  /** Resumes a paused agent in the same session. */
  'agents.resume': cmd(z.object({ agentId: Id }), Ok),
  /** Compacts an agent's session (the CLI's /compact) to free context. */
  'agents.compact': cmd(z.object({ agentId: Id }), Ok),
  /** Removes an agent from oIDE; `deleteWorktree` also deletes its worktree folder. */
  'agents.remove': cmd(z.object({ agentId: Id, deleteWorktree: z.boolean().default(false) }), Ok),
  /** An agent's stored transcript events, newest `limit` before `beforeSeq`, oldest first. */
  'agents.events': cmd(
    z.object({ agentId: Id, beforeSeq: z.number().int().optional(), limit: z.number().int().min(1).max(5000).default(500) }),
    z.array(AgentEvent),
  ),
  /** Stops one running subagent of an agent. */
  'agents.stopSubagent': cmd(z.object({ agentId: Id, subagentId: Id }), Ok),
  /**
   * Stop one command the agent left running in the background, not the agent (ADR 0054): Claude Code's `stop_task`,
   * Codex's `thread/backgroundTerminals/terminate`, or (agy) that command's process tree under the agent's own CLI
   * process. Refused (`not_found`) for an unknown or finished command. Resolves once the CLI confirms the end, or
   * with `outcome: failed` (and `message`) when it refused or the command still runs after a few seconds.
   */
  'agents.stopBackgroundCommand': cmd(z.object({ agentId: Id, commandId: BackgroundCommandInfo.shape.id }), BackgroundStopResult),
  /**
   * One screenshot an agent made with capture_page or artifact_capture (ADR 0041), shown under the tool
   * call in its transcript: only from that agent's own evidence folder, checked as PNG.
   */
  'agents.capture': cmd(z.object({ agentId: Id, id: EvidenceId }), EvidenceImage),
  /**
   * The image file one of this agent's Read / read_file calls read, shown under the call in Focus.
   * Main takes the path from that agent's own stored tool call (never from the window) and sends it
   * only when it sits inside the agent's working folder (after symlinks), is PNG/JPEG/GIF/WebP by its
   * bytes and at most READ_IMAGE_MAX_BYTES. `not_found` when the call or the file is gone.
   */
  'agents.readImage': cmd(z.object({ agentId: Id, toolUseId: z.string().min(1).max(200) }), ReadImage),
  /**
   * Rename an agent (Focus header, command bar). Works for agents on the Wall and archived ones. The
   * title replaces the stand-in Spawn made, so a later `set_title` from the agent is refused.
   */
  'agents.rename': cmd(z.object({ agentId: Id, title: z.string().trim().min(1).max(200) }), AgentSummary),
  /** The goal and project an agent was spawned with (Run again prefills Spawn with them). Also for archived agents. */
  'agents.goal': cmd(z.object({ agentId: Id }), z.object({ projectId: Id, goal: z.string() })),
  /**
   * Edit the goal of a queued agent that has not started yet (`goalEditable`, Focus). Its first message
   * becomes the new goal; a stand-in title Spawn made from the old goal is remade from the new one.
   * Refused (`conflict`) once it is starting or has run; files attached at Spawn are kept.
   */
  'agents.setGoal': cmd(z.object({ agentId: Id, goal: z.string().trim().min(1).max(AGENT_GOAL_MAX) }), AgentSummary),
  // Archived agents: finished, merged, discarded or archived by hand. Row, summary and transcript stay.
  /** Archive a finished or stopped agent (Wall tile, Focus header). Refused while it works (`conflict`). */
  'agents.archive': cmd(z.object({ agentId: Id }), AgentSummary),
  /** Back to the Wall; resumable when its session and worktree still exist (else `resumeBlocked`). */
  'agents.unarchive': cmd(z.object({ agentId: Id }), AgentSummary),
  /**
   * Archived agents, most recently archived first, paged with `cursor` (the last item's `archived.at` and id).
   * Without `artifactId`: the Wall's Archived view, which leaves out artifact agents' earlier conversations.
   * With it: only that artifact's earlier conversations (its Agent panel's History, ADR 0017).
   */
  'agents.listArchived': cmd(
    z.object({
      projectId: Id.optional(),
      artifactId: Id.optional(),
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(200).default(50),
      cursor: z.object({ at: z.number(), id: Id }).optional(),
    }),
    z.object({ items: z.array(AgentSummary), total: z.number().int().nonnegative(), nextCursor: z.object({ at: z.number(), id: Id }).optional() }),
  ),
  /** One archived agent (Focus opens it read-only, transcript from `agents.events`). */
  'agents.getArchived': cmd(z.object({ agentId: Id }), AgentSummary),
  /** Delete the agent's row and events after a native confirmation in main; `deleted: false` when the user cancels. */
  'agents.deletePermanently': cmd(z.object({ agentId: Id }), z.object({ deleted: z.boolean() })),

  // Git / source control
  /** The main checkout's sync state (branch, behind and ahead of its remote, last fetch) without fetching. */
  'git.sync': cmd(z.object({ projectId: Id }), SyncState),
  /** Fetches the project's remote; answers how far the main checkout is behind or ahead. */
  'git.fetch': cmd(z.object({ projectId: Id }), SyncState),
  /** `git pull --ff-only` in the main checkout. `from` says where it was clicked (telemetry only). */
  'git.pull': cmd(z.object({ projectId: Id, from: z.enum(['sidebar', 'source-control']).optional() }), SyncState),
  /** Pushes the main checkout's current branch. */
  'git.push': cmd(z.object({ projectId: Id }), SyncState),
  /**
   * The way out of a diverged main checkout ("2 behind origin · 1 to push", where `git.pull` can't
   * fast-forward). `rebase` replays the local commits on top of the upstream, `merge` makes a merge
   * commit; uncommitted files are stashed and put back. `push: true` pushes once the pull worked
   * (`pushError` when only that failed). A conflict aborts and changes nothing: `conflicts` lists the files.
   */
  'git.pullDiverged': cmd(
    z.object({ projectId: Id, strategy: z.enum(['rebase', 'merge']), push: z.boolean().default(false), from: z.enum(['sidebar', 'source-control']).optional() }),
    z.object({ sync: SyncState, conflicts: z.array(z.string()).default([]), pushed: z.boolean(), pushError: z.string().optional() }),
  ),
  /**
   * When `git.pullDiverged` conflicts: an agent on a new worktree from the local branch merges the
   * upstream in and resolves the conflicts there. Merging its branch back brings both sides to the main checkout.
   */
  'git.resolveDiverged': cmd(z.object({ projectId: Id, conflicts: z.array(z.string().max(4096)).max(500).default([]) }), z.array(AgentSummary)),
  /** Commits in the main checkout: `files` (else every change) with `message`. */
  'git.commit': cmd(z.object({ projectId: Id, message: z.string().min(1), files: z.array(z.string()).optional() }), CommitInfo),
  /**
   * Revert uncommitted changes in the main checkout: tracked files go back to HEAD, untracked files are
   * deleted. `files` limits it to those paths (only paths git reports as changed are touched).
   */
  'git.discard': cmd(z.object({ projectId: Id, files: z.array(z.string().min(1).max(4096)).min(1).optional() }), z.object({ reverted: z.number().int() })),
  /** Local branches and remote-only branches of the main checkout (the branch chip in Source control). */
  'git.branches': cmd(z.object({ projectId: Id }), BranchList),
  /**
   * Switch the main checkout to another branch: an existing local one, a remote one (creates the local
   * branch tracking it), or a new one from the current commit. Uncommitted changes come along; when
   * they clash with the other branch nothing changes. Refused while an agent works in the project folder.
   */
  'git.switchBranch': cmd(
    z.object({ projectId: Id, branch: GitRef, source: BranchSource.default('local') }),
    SyncState,
  ),
  /** The newest commits of `ref` (default HEAD) in the main checkout. */
  'git.log': cmd(z.object({ projectId: Id, ref: GitRef.default('HEAD'), limit: z.number().int().default(20) }), z.array(CommitInfo)),
  /** The project's git worktrees (oIDE agents' and others). */
  'git.worktrees': cmd(z.object({ projectId: Id }), z.array(WorktreeInfo)),
  /** Files that two or more of the project's agents change at once. */
  'git.overlaps': cmd(z.object({ projectId: Id }), z.array(OverlapWarning)),
  /** An agent's changes against its base, file by file. */
  'git.diff': cmd(z.object({ agentId: Id }), z.array(FileDiff)),
  /**
   * Merge the agent branch into the main checkout. Uncommitted main-checkout files in the way are
   * stashed and put back (`autoStash`); `restored: false` means they clashed and stay in the stash (`note` says how to get them).
   * `unread`: nobody read the work (merging from the line), so main refuses unless it is still exactly what was Verified,
   * needs no person and changes no file that configures agents, git or MCP.
   */
  'git.mergeLocal': cmd(
    z.object({ agentId: Id, unread: z.boolean().optional() }),
    z.object({
      ok: z.boolean(),
      conflicts: z.array(z.string()).default([]),
      autoStash: z.object({ files: z.array(z.string()), restored: z.boolean(), note: z.string() }).optional(),
    }),
  ),
  /**
   * Would merging the agent branch into the main checkout conflict? `git merge-tree`, no checkout touched;
   * cached per (HEAD, branch) commits unless `refresh`. `withMainStatus` adds the main checkout's uncommitted files.
   */
  'git.predictMerge': cmd(z.object({ agentId: Id, refresh: z.boolean().default(false), withMainStatus: z.boolean().default(false) }), MergePrediction),
  /**
   * "Ask <agent> to resolve": sends the agent its merge conflicts (target branch and commit, files, what
   * to do) as a message from oIDE, unarchiving or resuming it first (queued under Max running). Never merges.
   */
  'git.askToResolve': cmd(
    z.object({ agentId: Id, source: z.enum(['prediction', 'merge', 'keep-current']).default('prediction') }),
    z.object({ status: AgentStatus, files: z.number().int().nonnegative(), unarchived: z.boolean(), resumed: z.boolean() }),
  ),
  /** Idempotent: when the branch already has a pull request, it is returned instead of opening another one (`existing: true`). */
  'git.openPr': cmd(
    /** Without `title`/`body`, main writes them: the agent's own draft, else the project's PR template and title rules. */
    z.object({ agentId: Id, title: z.string().max(300).optional(), body: z.string().max(60_000).optional() }),
    z.object({
      url: z.string(),
      number: z.number().int().optional(),
      state: z.enum(['open', 'draft', 'merged', 'closed']).optional(),
      existing: z.boolean().optional(),
      /** Where the new PR's title and body came from: the agent's draft, the project's template, or the plain summary. */
      draft: z.enum(['agent', 'template', 'plain', 'given']).optional(),
    }),
  ),
  /**
   * Push follow-up work to the branch's open pull request: uncommitted worktree files are committed
   * first, on the agent's behalf (Oide-Agent trailer), then the branch is pushed. Fails with `conflict`
   * when the branch has no open or draft PR (use `git.openPr`). `pushed: 0` and `committed: false` = it was already up to date.
   */
  'git.pushToPr': cmd(
    z.object({ agentId: Id }),
    z.object({
      url: z.string(),
      number: z.number().int(),
      state: z.enum(['open', 'draft']),
      /** Uncommitted files were committed before the push. */
      committed: z.boolean(),
      /** Commits the push sent to the PR (including the one made for uncommitted files). */
      pushed: z.number().int().nonnegative(),
    }),
  ),
  /** Starts an agent that reconciles the work of two agents of a project whose changes overlap. */
  'git.reconcile': cmd(z.object({ projectId: Id, agentIds: z.tuple([Id, Id]) }), z.array(AgentSummary)),
  /** Removes worktree folders oIDE made that no agent uses any more. */
  'git.pruneOrphans': cmd(z.object({ projectId: Id }), z.object({ removed: z.array(z.string()) })),
  /**
   * Settings › Projects › Agent branches and worktrees: every local `oide/*` branch and every folder in
   * oIDE's worktree folders for the project, with its agent, last commit, merged or not, and why it
   * cannot be deleted (live agent, open PR). Never changes anything.
   */
  'git.leftovers': cmd(z.object({ projectId: Id }), AgentLeftovers),
  /** Warm worktrees: how many are ready for the project's next agents, and whether one is being prepared. */
  'git.readyWorktrees': cmd(z.object({ projectId: Id }), ReadyWorktrees),
  /** Bytes on disk of one row's worktree folder (walked without following links; `capped` = stopped early). Only folders the list shows. */
  'git.leftoverSize': cmd(
    z.object({ projectId: Id, path: z.string().min(1).max(4096) }),
    z.object({ bytes: z.number().nonnegative(), files: z.number().int().nonnegative(), capped: z.boolean() }),
  ),
  /**
   * Delete rows of `git.leftovers`, checked again in main. An item with `branch` deletes the branch
   * (and its worktree folder, if any); an item with only `path` removes the folder and keeps any branch.
   * Refused per item: a live agent, an open PR (or one oIDE could not check), an unmerged branch whose
   * tip is not `confirmSha` (the commits the person was shown), a folder with uncommitted files without
   * `discardUncommitted`. Never automatic: only a person's click sends this.
   */
  'git.leftoverRemove': cmd(
    z.object({
      projectId: Id,
      items: z
        .array(
          z.object({
            branch: z.string().min(1).max(255).optional(),
            path: z.string().min(1).max(4096).optional(),
            confirmSha: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
            discardUncommitted: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(500),
      /** What the person clicked (telemetry only). */
      action: z.enum(['row', 'merged', 'orphan-folders']).optional(),
    }),
    z.object({
      results: z.array(
        z.object({
          branch: z.string().optional(),
          path: z.string().optional(),
          ok: z.boolean(),
          removedFolder: z.boolean().default(false),
          deletedBranch: z.boolean().default(false),
          error: z.string().optional(),
        }),
      ),
    }),
  ),
  /** Whether PRs can be opened for this project (gh installed and signed in). Source control hides PR state and Review disables Open pull request when false. */
  /** Without `projectId`: only whether `gh` is installed and signed in. `missing` says which of the two a no is about: the project's git remote, or `gh`. `refresh`: ask `gh` now, not a no from a moment ago (Check again). */
  'git.prAvailable': cmd(z.object({ projectId: Id.optional(), refresh: z.boolean().optional() }), z.object({ available: z.boolean(), reason: z.string().optional(), missing: z.enum(['remote', 'gh']).optional() })),
  /**
   * Main stays green (autopilot.md): the project's main CI as oIDE's last look found it, or why it is not
   * watched (untrusted, offline, no gh, no remote). Read only: the watch runs after each background fetch.
   */
  'git.mainCi': cmd(z.object({ projectId: Id }), MainCiStatus),
  /**
   * Settings › Projects › Ask the forge to merge verified pull requests (ADR 0038): what oIDE found about
   * the rules of the project's base branches (cached an hour per project and base; `refresh` reads them
   * again). Trusted projects only; `bases` is empty when gh or a remote is missing (`reason` says why).
   */
  'git.autoMergeGuard': cmd(
    z.object({ projectId: Id, refresh: z.boolean().optional() }),
    z.object({
      bases: z.array(
        z.object({
          base: z.string().max(255),
          state: z.enum(['protected', 'unprotected', 'unknown']),
          requiredChecks: z.number().int().nonnegative(),
          requiredReviews: z.number().int().nonnegative(),
          /** Why the rules could not be read (gh's message). */
          error: z.string().max(300).optional(),
          checkedAt: z.number(),
        }),
      ),
      reason: z.string().max(300).optional(),
    }),
  ),
  /** Review › Turn off: turn GitHub's auto-merge off for the agent's PR (`gh pr merge --disable-auto`); oIDE does not ask again for that PR. */
  'git.autoMergeOff': cmd(z.object({ agentId: Id }), Ok),

  // Review
  // Measured checks (ADR 0033, wiki verification.md): the project's `.oide/checks.json`, run by oIDE.
  /**
   * The project's checks as its main checkout declares them. `hash` identifies this exact list;
   * `accepted` is true when a person accepted it on this machine. Untrusted projects: no checks.
   */
  'checks.forProject': cmd(
    z.object({ projectId: Id }),
    z.object({
      checks: z.array(ProjectCheck),
      trusted: z.boolean(),
      accepted: z.boolean(),
      /** Some list of this project was accepted on this computer before: false asks to accept its checks, true says they changed. */
      acceptedBefore: z.boolean().optional(),
      hash: z.string(),
      /** The file exists in the main checkout. */
      exists: z.boolean(),
      /** Problems reading the file (it then counts as empty). */
      errors: z.array(z.string()).default([]),
      /** The main checkout has no file: the list is the one committed on this ref (the default branch). */
      fromRef: z.string().max(300).optional(),
      /** The project declares checks (a list, or a file that could not be read): the gate never skips them. */
      declared: z.boolean().optional(),
      /** How a fresh worktree gets its dependencies (trusted projects only; absent when untrusted). */
      setup: ProjectSetupInfo.optional(),
      /** How long an agent's setup typically takes in this project (trusted projects with a recorded setup only). */
      setupTypical: SetupTypical.optional(),
      /**
       * Each listed check's typical passing duration in ms (the median of its last runs, `checks:typical:<projectId>`),
       * by check id; only checks with one known (trusted projects only). Settings and the readiness panel flag a slow
       * one without `rerunFiles`.
       */
      typicalMs: z.record(z.string().max(40), z.number().int().nonnegative()).optional(),
    }),
  ),
  /** Accept the list whose hash is `hash` (refused when the file changed since it was shown). */
  'checks.accept': cmd(z.object({ projectId: Id, hash: z.string().regex(/^[0-9a-f]{64}$/) }), Ok),
  /** Settings › Projects › Checks: write `.oide/checks.json` (trusted projects only) and accept it. */
  'checks.save': cmd(z.object({ projectId: Id, checks: z.array(ProjectCheck).max(20) }), z.object({ hash: z.string() })),
  /** Run the checks now on the agent's worktree ("Run checks" / "Run again"). */
  'checks.run': cmd(z.object({ agentId: Id }), Ok),
  /** Cancels the running checks of an agent's worktree. */
  'checks.cancel': cmd(z.object({ agentId: Id }), Ok),
  /** The last 64 KB of one check's output (ANSI codes stripped): plain text, never HTML. */
  // `first`: the first try's output when the gate ran the check a second time (`ChecksRunCheck.firstTry`).
  'checks.output': cmd(z.object({ agentId: Id, checkId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/) }), z.object({ text: z.string(), truncated: z.boolean(), first: z.object({ text: z.string(), truncated: z.boolean() }).optional() })),
  /** The last 64 KB of the setup oIDE ran before the checks (`ChecksRun.setup`): plain text, never HTML. */
  'checks.setupOutput': cmd(z.object({ agentId: Id }), z.object({ text: z.string(), truncated: z.boolean() })),
  /** Whether the worktree changed since the last run (tracked edits and untracked files count). */
  'checks.changed': cmd(z.object({ agentId: Id }), z.object({ changed: z.boolean() })),
  /** The verification gate (ADR 0036): whether the worktree changed since the agent was Verified ("Changed since verified"). */
  'verification.changed': cmd(z.object({ agentId: Id }), z.object({ changed: z.boolean() })),
  /**
   * "Run their checks again" on the banner of a line alarm (several agents failed the same tests): starts the gate
   * again for every agent held for the alarm `lineId` (`AgentVerification.line.id`). Main finds the agents;
   * `skipped` names the ones it could not start, and why.
   */
  'verification.rerunLine': cmd(
    z.object({ lineId: z.string().min(1).max(60) }),
    z.object({ started: z.array(Id), skipped: z.array(z.object({ agentId: Id, reason: LineRerunSkip })) }),
  ),
  /** The review comments on an agent's diff. */
  'review.comments': cmd(z.object({ agentId: Id }), z.array(ReviewComment)),
  /** Adds a review comment on a file (and line) of an agent's diff. */
  'review.addComment': cmd(z.object({ agentId: Id, path: z.string(), line: z.number().int().optional(), side: z.enum(['old', 'new']).default('new'), body: z.string().min(1) }), ReviewComment),
  /** Rewords a comment of the person's that is not sent yet. */
  'review.updateComment': cmd(z.object({ commentId: Id, body: z.string().min(1) }), ReviewComment),
  /** Deletes one review comment. */
  'review.deleteComment': cmd(z.object({ commentId: Id }), Ok),
  /** Sends the review comments (and an optional note) to the agent as its next message. */
  'review.sendFeedback': cmd(z.object({ agentId: Id, note: z.string().optional() }), Ok),
  /** Marks a file of an agent's diff as viewed or not. */
  'review.setViewed': cmd(z.object({ agentId: Id, path: z.string(), viewed: z.boolean() }), Ok),
  /** The files of an agent's diff marked as viewed. */
  'review.viewed': cmd(z.object({ agentId: Id }), z.array(z.string())),
  /** One screenshot of an agent's review (ADR 0041): only from that agent's own evidence folder, checked as PNG. */
  'review.evidence': cmd(z.object({ agentId: Id, id: EvidenceId }), EvidenceImage),
  /** Review › The card: the board card this agent was started for or is linked to (`ReviewCard`); null when it has none. */
  'review.card': cmd(z.object({ agentId: Id }), ReviewCard.nullable()),
  /**
   * Review › Compare with design (ADR 0041 amendment): the designs linked on the board card of this
   * agent (kanban-boards.md › Designs), each available (title, version), deleted or hidden. Empty when
   * the agent is on no card or its card links none.
   */
  'review.designs': cmd(z.object({ agentId: Id }), z.array(ReviewDesign).max(BOARD_LIMITS.designs)),
  /**
   * A design linked on the agent's card rendered at `width` CSS pixels as a PNG (its entry, or `page`:
   * an .html or .svg file of its current version), in the same hidden window and with the same CSP as
   * `artifact_capture`. Refused for a design not linked on the agent's card, deleted or not visible to
   * the board's project. Cached per design version, width and page.
   */
  'review.designShot': cmd(
    z.object({ agentId: Id, artifactId: Id, width: z.number().int().min(EVIDENCE_LIMITS.minWidth).max(EVIDENCE_LIMITS.maxWidth), page: ArtifactPath.optional() }),
    DesignShot,
  ),
  /**
   * Request a review (ADR 0034): main commits the agent's pending files and starts a read-only
   * reviewer agent on its branch. Refused with the reason when it cannot start (see `review.reviewerState`).
   */
  'review.requestReview': cmd(z.object({ agentId: Id }), AgentSummary),
  /** Whether a review can start for this agent (and why not), its live reviewer, and whether the work changed since the last verdict. */
  'review.reviewerState': cmd(
    z.object({ agentId: Id }),
    z.object({
      canStart: z.boolean(),
      reason: z.string().optional(),
      reviewerId: Id.optional(),
      changedSinceReview: z.boolean().optional(),
    }),
  ),

  // Files
  /** One folder of a project or worktree checkout (`root`), relative `dir`. */
  'files.tree': cmd(z.object({ root: z.string(), dir: z.string().default('') }), z.array(FileNode)),
  /** A text file of a project or worktree checkout (`binary: true` when it is not text). */
  'files.read': cmd(z.object({ root: z.string(), path: z.string() }), z.object({ content: z.string(), binary: z.boolean() })),
  /** Writes a text file in a project or worktree checkout, as the Files editor saves it. */
  'files.write': cmd(z.object({ root: z.string(), path: z.string(), content: z.string() }), Ok),
  /**
   * Files › image viewer: an image file (png, jpg, gif, webp, avif, bmp, ico) as base64, up to
   * MAX_IMAGE_BYTES. Other extensions are refused; SVG is text and goes through `files.read`.
   */
  'files.readImage': cmd(z.object({ root: z.string(), path: z.string().min(1).max(4096) }), z.object({ base64: z.string(), size: z.number().int().min(0) })),
  /**
   * Files › image tools: writes an edited image (png, jpg, webp or ico, checked against its bytes).
   * Refuses an existing file unless `overwrite`. Returns the checkout-relative path written.
   */
  'files.writeImage': cmd(
    z.object({ root: z.string(), path: z.string().min(1).max(1024), base64: z.string().min(1).max(MAX_IMAGE_BASE64), overwrite: z.boolean().default(false) }),
    z.object({ path: z.string() }),
  ),
  /** Files tree › New file / New folder: `path` may hold `/` (missing folders are created); refuses an existing path. */
  'files.create': cmd(z.object({ root: z.string(), path: z.string().min(1).max(1024), kind: z.enum(['file', 'dir']) }), Ok),
  /** Files tree › Rename: `to` is the new relative path in the same checkout; refuses an existing target. */
  'files.rename': cmd(z.object({ root: z.string(), from: z.string().min(1), to: z.string().min(1).max(1024) }), Ok),
  /**
   * Files tree › Paste: copies (or with `move`, moves) a file or folder into `toDir` of `toRoot`
   * (any project or worktree). A name already taken gets " copy", " copy 2"... Returns the new path.
   */
  'files.copy': cmd(
    z.object({ fromRoot: z.string(), from: z.string().min(1), toRoot: z.string(), toDir: z.string().default(''), move: z.boolean().default(false) }),
    z.object({ path: z.string() }),
  ),
  /** Files tree › Delete: moves the file or folder to the system trash (Recycle Bin). */
  'files.delete': cmd(z.object({ root: z.string(), path: z.string().min(1) }), Ok),
  /**
   * Files tree git colours: what the checkout changed (main checkout: uncommitted, against HEAD; agent
   * worktree: against the merge-base with its base branch, committed or not), untracked files included.
   */
  'files.changes': cmd(z.object({ root: z.string() }), FileChanges),
  /**
   * Files tree › Discard changes: each path goes back to the version `files.changes` compares against
   * (a new file is deleted, a deleted one comes back). Only paths reported as changed are touched.
   */
  'files.discardChanges': cmd(
    z.object({ root: z.string(), paths: z.array(z.string().min(1).max(4096)).min(1).max(5000) }),
    z.object({ reverted: z.number().int(), against: z.enum(['head', 'branch']) }),
  ),
  /**
   * Files editor diff: the version of a changed file that `files.changes` compares against (pass the
   * rename source as `oldPath`). `missing` for a new file; `binary` for binary or very large files.
   */
  'files.original': cmd(
    z.object({ root: z.string(), path: z.string().min(1).max(4096), oldPath: z.string().min(1).max(4096).optional() }),
    z.object({ kind: z.enum(['text', 'binary', 'missing']), content: z.string().default(''), against: z.enum(['head', 'branch']) }),
  ),
  /** The commits that touched a file. */
  'files.history': cmd(z.object({ root: z.string(), path: z.string() }), z.array(CommitInfo)),
  /** Agents whose worktree changes the file at `path`. */
  'files.editingAgents': cmd(z.object({ path: z.string() }), z.array(Id)),
  /** Artifacts that mention this file (Files › Mentioned in). Path is relative to root. */
  'files.mentionedIn': cmd(z.object({ root: z.string(), path: z.string() }), z.array(ArtifactMeta)),
  /** Quick open (Ctrl/Cmd+K): fuzzy file-name search over each root's index (git ls-files, kept fresh by the watchers). */
  'files.findByName': cmd(FindByNameInput, FindByNameOutput),
  /** Files › Search: starts a content search; results stream as `files.searchResults { searchId }`. */
  'files.searchContent': cmd(SearchContentInput, Ok),
  /** Cancels a running `files.searchContent`. */
  'files.cancelSearch': cmd(z.object({ searchId: z.string().min(1).max(64) }), Ok),
  /** Files › Search › Replace: replaces exactly the confirmed matches; files changed since the search are refused. */
  'files.replace': cmd(ReplaceInput, ReplaceOutput),
  /**
   * Files opened from outside the app (file manager, command line, macOS Dock) that wait for a window.
   * Returns them and empties the queue; a window calls it at start and on `files.openRequested`.
   */
  'files.takeOpenRequests': cmd(Void, z.array(OpenFileRequest)),
  /** Files › Open file…: the native picker (several files). Each picked file opens in its project, or alone when it is in none. */
  'files.openDialog': cmd(Void, z.array(OpenFileRequest)),

  // Language servers (ADR 0019): the Files editor's open documents and the features it asks for.
  // Only for project / worktree checkouts of trusted projects; every path goes through the guard.
  /** A tab opened (or its model was created): starts the matching server on first use. */
  'lsp.open': cmd(LspSync, LspStatus),
  /** The document changed (full text, the editor's version id). */
  'lsp.change': cmd(LspSync, Ok),
  /** A Files editor tab closed: the language server forgets the document. */
  'lsp.close': cmd(LspDocument, Ok),
  /** The server state for a document, without opening it. */
  'lsp.status': cmd(LspDocument, LspStatus),
  /** Stop and start the document's server again (the status menu's Restart). */
  'lsp.restart': cmd(LspDocument, LspStatus),
  /**
   * The open document's language server is not installed and the user chose Install: a new
   * interactive shell in the checkout that types the server's install command. Only the document
   * goes in; main takes the command from the extension's manifest (SEC-05), then starts the server
   * on its own once the command shows up on PATH.
   */
  'lsp.install': cmd(
    LspDocument.extend({ cols: z.number().int().default(100), rows: z.number().int().default(30) }),
    z.object({ terminalId: Id, command: z.string(), server: z.string() }),
  ),
  /** Hover information at a position in a document. */
  'lsp.hover': cmd(LspAt, LspHover.nullable()),
  /** Completions at a position in a document. */
  'lsp.completion': cmd(LspAt.extend({ triggerCharacter: z.string().max(4).optional() }), LspCompletionList.nullable()),
  /** Documentation and detail of one item of the last `lsp.completion` result. */
  'lsp.resolveCompletion': cmd(LspDocument.extend({ resultId: z.number().int(), index: z.number().int().min(0) }), LspCompletionItem.nullable()),
  /** Signature help at a position in a document. */
  'lsp.signatureHelp': cmd(LspAt.extend({ triggerCharacter: z.string().max(4).optional() }), LspSignatureHelp.nullable()),
  /** Where the symbol at a position is defined. */
  'lsp.definition': cmd(LspAt, z.array(LspLocation)),
  /** Where the type of the symbol at a position is defined. */
  'lsp.typeDefinition': cmd(LspAt, z.array(LspLocation)),
  /** Implementations of the symbol at a position. */
  'lsp.implementation': cmd(LspAt, z.array(LspLocation)),
  /** References to the symbol at a position. */
  'lsp.references': cmd(LspAt.extend({ includeDeclaration: z.boolean().default(true) }), z.array(LspLocation)),
  /** Other occurrences of the symbol at a position in the same document. */
  'lsp.highlights': cmd(LspAt, z.array(LspHighlight)),
  /** A document's symbols (outline). */
  'lsp.symbols': cmd(LspDocument, z.array(LspSymbol)),
  /** Edits that format a document (or a range of it). */
  'lsp.format': cmd(LspFormatInput, z.array(LspTextEdit)),

  /**
   * Files › package.json: the latest published version of each named dependency, from the public
   * npm registry (cached in main). Only project / worktree checkouts; off when Settings › Privacy ›
   * Show newer npm versions is off; scopes the checkout's `.npmrc` sends elsewhere are never asked.
   */
  'deps.latest': cmd(DependencyVersionsInput, DependencyVersions),

  // Terminals
  // No `command` (SEC-05): renderers get interactive shells only; the sign-in terminal runs in main.
  /** Opens an interactive shell in `cwd` (a project or worktree checkout); output streams as `terminal.data`. */
  'terminal.create': cmd(z.strictObject({ cwd: z.string(), cols: z.number().int().default(100), rows: z.number().int().default(30) }), z.object({ terminalId: Id })),
  /** Types `data` into a terminal, as keystrokes. */
  'terminal.write': cmd(z.object({ terminalId: Id, data: z.string() }), Ok),
  /** Resizes a terminal. */
  'terminal.resize': cmd(z.object({ terminalId: Id, cols: z.number().int(), rows: z.number().int() }), Ok),
  /** Stops a terminal and its shell. */
  'terminal.kill': cmd(z.object({ terminalId: Id }), Ok),
  /** Files › Run: the run scripts main finds in a project or worktree checkout (package.json, Makefile, Cargo…). */
  'scripts.list': cmd(z.object({ root: z.string() }), z.array(ProjectScript)),
  /**
   * Files › Run › a script: a new interactive shell in `cwd` that runs the script's command, like
   * VS Code's "Run Script". Only a script id goes in; main finds the script in `cwd` again and builds
   * the command line itself, so this is no way to run an arbitrary command (SEC-05).
   */
  'terminal.runScript': cmd(
    z.strictObject({ cwd: z.string(), scriptId: z.string().min(1).max(300), cols: z.number().int().default(100), rows: z.number().int().default(30) }),
    z.object({ terminalId: Id, script: ProjectScript }),
  ),

  // Settings
  /** All of oIDE's settings. */
  'settings.get': cmd(Void, Settings),
  /** Changes settings: `patch` is a deep partial of the settings (`null` resets a key to its default). Some changes ask the person natively in main. Answers all settings; `say`, when set, is what the person must still hear: the change is saved but has no effect yet (Merge into main without accepted checks). */
  'settings.update': cmd(z.object({ patch: z.record(z.string(), z.unknown()) }), Settings.extend({ say: z.string().optional() })),
  /** Techniques (reusable instructions for agents): built-in, the user's and, with `projectId`, the project's. */
  'settings.techniques': cmd(z.object({ projectId: Id.optional() }), z.array(Technique)),
  /**
   * The project's effective Spawn defaults: global Settings with `.oide/config.json` applied under
   * workspace trust (default mode only when trusted, preset when it exists), and the techniques list
   * (global + the project's + extensions'), as `settings.techniques { projectId }` returns it.
   */
  /**
   * The project's effective defaults. `defaultMode` is Claude Code's (the project's own when set and trusted);
   * `projectMode` is only the mode the project's `.oide/config.json` sets (trusted), for other CLIs (ADR 0030).
   */
  'settings.forProject': cmd(z.object({ projectId: Id }), z.object({ defaultMode: PermissionMode, projectMode: PermissionMode.optional(), presetId: Id, techniques: z.array(Technique) })),
  /** Saves a technique (the user's, or with `projectId` the project's). */
  'settings.saveTechnique': cmd(z.object({ technique: Technique, projectId: Id.optional() }), Technique),
  /** Deletes a technique (the user's, or with `projectId` the project's). */
  'settings.deleteTechnique': cmd(z.object({ id: Id, projectId: Id.optional() }), Ok),
  /** Saves a custom model (an OpenAI-compatible endpoint); its API key goes to the keychain, or to the Vault once the model keys are there. */
  'settings.saveCustomModel': cmd(z.object({ model: CustomModel, apiKey: z.string().optional() }), CustomModel),
  /** Where the keys of custom models are: `place` for the next one that is entered, `inVault` the models whose key is in the Vault. */
  'settings.modelKeys': cmd(Void, z.object({ place: z.enum(['keychain', 'vault']), inVault: z.array(Id) })),
  /** Removes a custom model and its key. */
  'settings.deleteCustomModel': cmd(z.object({ id: Id }), Ok),
  /** Tests a custom model with one short request. */
  'settings.testCustomModel': cmd(z.object({ id: Id }), z.object({ ok: z.boolean(), detail: z.string() })),
  /** A project's permission rules (`.oide/permissions.json`): allow, ask, deny. */
  'settings.projectPermissions': cmd(z.object({ projectId: Id }), z.object({ allow: z.array(z.string()), ask: z.array(z.string()), deny: z.array(z.string()) })),
  /** Saves a project's permission rules (`.oide/permissions.json`). */
  'settings.saveProjectPermissions': cmd(z.object({ projectId: Id, allow: z.array(z.string()), ask: z.array(z.string()), deny: z.array(z.string()) }), Ok),
  /**
   * Settings › Permissions › Paths that always need a person (ADR 0035): the built-ins (read-only), the
   * global list, and with `projectId` the project's list from its main checkout's `.oide/config.json`.
   */
  'settings.humanPaths': cmd(
    z.object({ projectId: Id.optional() }),
    z.object({ builtIn: z.array(z.string()), global: z.array(z.string()), project: z.array(z.string()).optional(), projectTrusted: z.boolean().optional(), projectError: z.string().optional() }),
  ),
  /** Save fields of `<project>/.oide/config.json` (trusted projects only). Only `humanPaths` for now. */
  'settings.saveProjectConfig': cmd(z.object({ projectId: Id, humanPaths: z.array(HumanPathPattern).max(HUMAN_PATHS_LIMITS.patterns) }), Ok),
  /**
   * Settings › Projects › Setup command: save (or with `null` clear) `setup` in `<project>/.oide/config.json`. Trusted
   * projects only; a new command is confirmed in a native dialog in main. `checks.forProject` › `setup` reads it.
   */
  'settings.saveProjectSetup': cmd(z.object({ projectId: Id, setup: ProjectSetupCommand.nullable() }), Ok),
  /** Settings › Projects › Design rules: the project's default for its designs (`.oide/config.json` › `designRules`). */
  'settings.projectDesignRules': cmd(z.object({ projectId: Id }), z.object({ rules: DesignRulesSource.optional(), label: z.string().optional(), problem: z.string().optional(), trusted: z.boolean() })),
  /** Save (or with `null` clear) the project's default design rules. Trusted projects only; a project file must sit inside it. */
  'settings.saveProjectDesignRules': cmd(z.object({ projectId: Id, rules: DesignRulesSource.nullable() }), Ok),
  /** Shipped focus presets and techniques, for "edited" markers and "Reset to default" (Settings › Models, Techniques). */
  'settings.builtIns': cmd(Void, z.object({ presets: z.array(FocusPreset), techniques: z.array(Technique) })),
  /** Problems found while loading settings and `.oide/*.json` (bad JSON, schema errors); shown at the top of Settings. */
  'settings.loadErrors': cmd(z.object({ projectId: Id.optional() }), z.array(z.object({ projectId: Id.optional(), file: z.string(), message: z.string() }))),

  // Notifications (Do not disturb)
  /**
   * Pauses notifications (Do not disturb, the status bar bell) for `minutes` (a whole number, 5 to 1440) or `until: 'tomorrow'`
   * (the next day, 08:00 local time): no desktop notifications, no taskbar flash and nothing said aloud by the orchestrator;
   * its replies still show in the panel. Replaces a pause that is already on. Answers when it ends (`until` in ms, `untilText` in local time).
   */
  'notifications.pause': cmd(NotificationsPauseInput, NotificationsPauseState),
  /** Ends the pause of notifications (Do not disturb) now: desktop notifications and the orchestrator's voice are on again. */
  'notifications.resume': cmd(Void, NotificationsPauseState),

  // Usage
  /** Usage now: sessions, worktrees, active subagents, open projects, tokens today and the rate-limit reset. */
  'usage.summary': cmd(Void, z.object({
    sessions: z.number().int(),
    worktrees: z.number().int(),
    subagentsActive: z.number().int(),
    projectsOpen: z.number().int(),
    tokensToday: z.number().int(),
    rateLimitResetAt: z.number().optional(),
  })),
  /** The Usage screen (status bar › Tokens today): tokens, sessions and habits over the last 7 days, 30 days or year. */
  /** `oideVersion`: Flow counts only the gates that oIDE version ran (and the agents they ran on). */
  'usage.stats': cmd(z.object({ range: UsageRange, oideVersion: FlowOideVersion.optional() }), UsageStats),
  /**
   * Usage › Per subscription: per day (per week in the year view) tokens, cache reads and plan-window burn per active
   * hour of one subscription (`key`, default the one with most tokens) and window (default `seven_day`). An unknown
   * key gets empty buckets.
   */
  'usage.subscriptions': cmd(z.object({ range: UsageRange, key: SubscriptionKey.optional(), window: z.string().max(64).optional() }), SubscriptionUsage),
  /**
   * The board header's flow line: the board's cards merged in the last 30 days and their median lead
   * time (from `flow_events`, local only; never sent).
   */
  'usage.boardFlow': cmd(z.object({ id: Id }), BoardFlow),

  // Extensions & marketplace
  /** Installed extensions. */
  'extensions.installed': cmd(Void, z.array(InstalledExtension)),
  /**
   * Ids of the extensions on for one project: what its agents get tools from. Unlike the installed records it counts the
   * project's `.oide/extensions.json` (trusted projects only), so ask this instead of working it out from them.
   */
  'extensions.enabledFor': cmd(z.object({ projectId: Id }), z.array(Id)),
  /** The marketplace index (`refresh` reads it again). */
  'extensions.index': cmd(z.object({ refresh: z.boolean().default(false) }), z.array(MarketplaceEntry)),
  /** Installs an extension from the marketplace (by name, optionally a version). */
  'extensions.install': cmd(z.object({ name: z.string(), version: z.string().optional() }), InstalledExtension),
  /** Uninstalls an extension. */
  'extensions.uninstall': cmd(z.object({ id: Id }), Ok),
  /** Turns an extension on or off (for one project with `projectId`). The first turn-on asks natively. */
  'extensions.setEnabled': cmd(z.object({ id: Id, projectId: Id.optional(), enabled: z.boolean() }), InstalledExtension),
  /** Turn one of an extension's tools on or off. `tool` is the tool name in the manifest, or the full `mcp__<server>__<tool>`. */
  'extensions.setToolEnabled': cmd(z.object({ id: Id, tool: z.string().min(1), server: z.string().optional(), enabled: z.boolean() }), InstalledExtension),
  /** Adds an extension from a local folder (`path`; without it, a native folder picker asks). `devMode` reloads it on change. */
  'extensions.addFromFolder': cmd(z.object({ path: z.string().optional(), devMode: z.boolean().default(false) }), InstalledExtension.nullable()),
  /** Runs one of an extension's contributed commands. */
  'extensions.runCommand': cmd(z.object({ commandId: z.string(), args: z.array(z.unknown()).default([]) }), z.unknown()),
  /** URL of a panel or artifact viewer (`oide-ext://<origin>/<entry>`); main serves only files inside that extension's folder. */
  'extensions.uiUrl': cmd(z.object({ extension: z.string(), kind: z.enum(['panel', 'artifactType']), id: z.string() }), z.object({ url: z.string() })),
  /** Data a panel iframe posted to its host code. Main checks the extension and panel id, and the size. */
  'extensions.panelMessage': cmd(z.object({ extension: z.string(), panelId: z.string(), data: z.unknown() }), Ok),
  /** Settings › Extensions: an extension's `contributes.settings` with their values (secret ones never). */
  'extensions.settings': cmd(z.object({ id: Id }), z.array(ExtensionSettingField)),
  /** Secret values go to the keychain; `null` clears. */
  'extensions.setSetting': cmd(z.object({ id: Id, key: z.string(), value: ExtensionSettingValue }), Ok),
  /** Review: run a `contributes.deployTargets` action in the extension's host code for this agent's worktree. */
  'extensions.runDeployTarget': cmd(z.object({ extension: z.string(), targetId: z.string(), agentId: Id }), z.unknown()),
  /**
   * Projects sidebar right-click menu: run a `contributes.menus` (`context: 'project'`) command for this project.
   * Main checks the extension is on for the project and passes `{ projectId, projectPath, projectName }`; never a renderer path.
   */
  'extensions.runProjectCommand': cmd(z.object({ commandId: z.string().min(1).max(200), projectId: Id }), z.unknown()),
  /** The state each extension gave each project, for `contributes.menus[].when`. For display only: a command checks for itself. */
  'extensions.projectStates': cmd(Void, z.array(ExtensionProjectState)),
  /** What extensions report they are doing (`ctx.status`): the latest status of each, overall and per project. */
  'extensions.statuses': cmd(Void, z.array(ExtensionStatus)),
  /**
   * Runs an action an extension's current status offers. Main refuses any other command, and passes a project's
   * `{ projectId, projectPath, projectName }` itself; never a renderer path.
   */
  'extensions.runStatusAction': cmd(z.object({ extension: z.string().min(1).max(214), projectId: Id.optional(), command: z.string().min(1).max(200) }), z.unknown()),
  /** Custom MCP servers the user added. */
  'custom.list': cmd(Void, z.array(CustomServer)),
  /** Installed extensions with a newer version in the marketplace. */
  'extensions.updates': cmd(Void, z.array(ExtensionUpdate)),
  /** Updates an extension; `consent` is needed when the update adds tools or capabilities. */
  'extensions.update': cmd(z.object({ id: Id, consent: z.boolean().default(false) }), InstalledExtension),
  /** Adds an extension by cloning a git URL, after a native confirmation. */
  'extensions.addFromGit': cmd(z.object({ url: z.string().url() }), InstalledExtension),
  /** Probes a remote MCP server URL: reachable, transport and server info. */
  'custom.probeUrl': cmd(z.object({ url: z.string().url() }), z.object({ reached: z.boolean(), transport: z.string().optional(), serverInfo: z.string().optional(), serverName: z.string().optional(), serverVersion: z.string().optional(), needsAuth: z.boolean().default(false), tools: z.array(z.object({ name: z.string(), description: z.string().optional(), readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional() })).default([]), error: z.string().optional() })),
  /** Starts a local MCP server command once (after a native confirmation) to list its tools. */
  'custom.probeCommand': cmd(z.object({ command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}) }), z.object({ started: z.boolean(), tools: z.array(z.object({ name: z.string(), description: z.string().optional(), readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional() })).default([]), error: z.string().optional() })),
  /** MCP servers found in other tools' config files that can be imported. */
  'custom.scanImports': cmd(Void, z.array(z.object({ source: z.string(), file: z.string(), name: z.string(), alreadyAdded: z.boolean(), config: z.unknown(), display: z.string().optional(), kind: z.enum(['stdio', 'http']).optional() }))),
  /** Copies the chosen scanned entries; env values go straight to the keychain, or to the Vault once the tokens are there, and never cross IPC. */
  'custom.importSelected': cmd(z.object({ items: z.array(z.object({ file: z.string(), name: z.string() })), savedTo: z.enum(['my-settings', 'project-mcp-json']).default('my-settings'), projects: z.array(Id).default([]), allProjects: z.boolean().default(true) }), z.array(CustomServer)),
  /** Open question 13 fallback: a token sent as a header secret for a remote server. `url`: the address the person saw; refused when the server has another one by now. */
  'custom.setHeaderToken': cmd(z.object({ id: Id, url: z.string(), header: z.string().default('Authorization'), token: z.string() }), Ok),
  /** Where the tokens and secret variables of MCP servers are: `place` for the next one, `inVault` the servers with one in the Vault. */
  'custom.tokens': cmd(Void, z.object({ place: z.enum(['keychain', 'vault']), inVault: z.array(Id) })),
  /** Saves a custom MCP server; its secrets go to the keychain, or to the Vault once the tokens are there. */
  'custom.save': cmd(z.object({ server: CustomServer, secrets: z.record(z.string(), z.string()).default({}) }), CustomServer),
  /** Removes a custom MCP server. */
  'custom.remove': cmd(z.object({ id: Id }), Ok),
  /** Signs in to a remote MCP server through its OAuth flow in the system browser. `url` as in `custom.setHeaderToken`. */
  'custom.authorize': cmd(z.object({ id: Id, url: z.string(), clientId: z.string().optional() }), z.object({ ok: z.boolean(), error: z.string().optional() })),

  // Artifacts
  /** Artifacts (designs, docs, whiteboards, boards, …), optionally of one project or kind. */
  'artifacts.list': cmd(z.object({ projectId: Id.optional(), kind: ArtifactKind.optional() }), z.array(ArtifactMeta)),
  /** One artifact: its meta, entry content, uses and versions. */
  'artifacts.get': cmd(z.object({ id: Id }), z.object({ meta: ArtifactMeta, content: z.string(), uses: z.array(ArtifactUse), versions: z.array(ArtifactVersion) })),
  /** `from`: what it started from, for telemetry only (`artifact_created`); unset is `blank`. */
  'artifacts.create': cmd(
    z.object({ title: z.string(), kind: ArtifactKind, projectId: Id.optional(), location: z.enum(['repo', 'app-data']).default('app-data'), content: z.string().optional(), from: ArtifactCreatedFrom.optional() }),
    ArtifactMeta,
  ),
  /**
   * Saves a new numbered version. With `baseVersion` (the version the editor started from), main
   * refuses with code `conflict` when someone (an agent) saved a newer version in the meantime.
   */
  'artifacts.save': cmd(z.object({ id: Id, content: z.string(), note: z.string().optional(), baseVersion: z.number().int().positive().optional() }), ArtifactMeta),
  /** Deletes an artifact and its versions. */
  'artifacts.delete': cmd(z.object({ id: Id }), Ok),
  /** New title (the folder slug stays, so links and git history keep working). */
  'artifacts.rename': cmd(z.object({ id: Id, title: z.string().trim().min(1).max(200) }), ArtifactMeta),
  /**
   * Move an artifact between Personal (`app-data`) and its project's repository (`repo`); the id,
   * versions and history stay. `repo` needs a project: the artifact's own, else `projectId`. Refused
   * with `busy` while a retrieval or one of its agents is working. Sends `artifacts.changed` with `change: 'moved'`.
   */
  'artifacts.move': cmd(z.object({ id: Id, location: z.enum(['repo', 'app-data']), projectId: Id.optional() }).strict(), ArtifactMeta),
  /** A design's rules (artifacts.md › Design rules): its own choice, the project's default and what the agent follows. */
  'artifacts.designRules': cmd(z.object({ id: Id }), DesignRulesInfo),
  /**
   * Set a design's rules: a doc artifact, a project file (relative to the project root; main refuses a
   * path that is not an existing file inside the project), `none`, or `null` to follow the project's default.
   */
  'artifacts.setDesignRules': cmd(z.object({ id: Id, rules: DesignRules.nullable() }), ArtifactMeta),
  /**
   * The Design rules picker: doc artifacts (all, the project's first; with `repoOnly` only the project's repo
   * docs, for a repo design or the project default, which teammates get through git) and the project's Markdown files.
   */
  'artifacts.designRulesOptions': cmd(z.object({ projectId: Id.optional(), repoOnly: z.boolean().optional() }), DesignRulesOptions),
  /**
   * Design rules › Write them from the project… (artifacts.md › Design rules): a doc "Design rules" in the
   * project's repo location, set as the project's default (trusted projects only), and its doc agent started
   * with a fixed goal (`WRITE_DESIGN_RULES_GOAL`): the project's colours, type, spacing, radii, shadows and
   * components, each with the file it came from. With `designId` (a design of that project) the design
   * follows the project's default.
   */
  'artifacts.writeDesignRules': cmd(z.object({ projectId: Id, designId: Id.optional() }), z.object({ doc: ArtifactMeta, agent: AgentSummary })),
  /**
   * Import from claude.ai. `url` + `content` stores the content the user copied on claude.ai (main
   * cannot fetch it: no public content API, and oIDE never uses the claude.ai sign-in); `filePath`
   * (picked with dialog.pickFile or dropped) imports a downloaded file, with `url` kept as its origin.
   * A link alone is refused: nothing is created without the artifact's real content. `content`
   * without `url` imports the pasted code with no origin (replacing an old import whose link is no
   * longer accepted).
   */
  'artifacts.import': cmd(
    z
      .object({
        url: z.string().url().max(2048).optional(),
        content: z.string().max(10 * 1024 * 1024).optional(),
        filePath: z.string().optional(),
        title: z.string().max(200).optional(),
        kind: ArtifactKind.optional(),
        projectId: Id.optional(),
        location: z.enum(['repo', 'app-data']).optional(),
      })
      .refine((i) => !!i.filePath || !!i.content?.trim(), { message: IMPORT_NEEDS_CONTENT }),
    ArtifactMeta,
  ),
  /**
   * Point and comment: an artifact's comment pins, kept in oIDE's database (`ui_state` key
   * `artifact-pins:<id>`) so they outlive a restart; read when the artifact opens.
   */
  'artifacts.pins': cmd(z.object({ id: Id }), z.object({ pins: ArtifactPins })),
  /** Replace an artifact's pins (at most 100, text limits as `ArtifactPin`). No pins: the key is removed. */
  'artifacts.setPins': cmd(z.object({ id: Id, pins: ArtifactPins }), Ok),
  /** Uses log for several artifacts at once (the grid's "Read by 2 agents" lines), keyed by artifact id. */
  /**
   * Artifact folders (ADR 0053): the person's own organisation of the library, in oIDE's database, never in
   * `artifact.json`. Library-wide (every project scope shows every folder). Each change below sends
   * `artifacts.changed` with `change: 'folders'`.
   */
  'artifacts.folders': cmd(z.object({}).strict(), ArtifactFolders),
  /** A new folder (in `parentId`, else at the top). A name taken among its siblings gets ` 2`, ` 3`, …; at most 8 deep and 500 folders. */
  'artifacts.folderCreate': cmd(z.object({ name: ArtifactFolderName, parentId: Id.optional() }).strict(), ArtifactFolder),
  /** Rename a folder; a name taken among its siblings (without case) is refused with `conflict`. */
  'artifacts.folderRename': cmd(z.object({ id: Id, name: ArtifactFolderName }).strict(), ArtifactFolder),
  /**
   * Move a folder into `parentId` (`null`: the top). Refused for a cycle, past 8 deep, or onto a taken name.
   * `via`: how, for telemetry only (`artifact_folder_moved`).
   */
  'artifacts.folderMove': cmd(z.object({ id: Id, parentId: Id.nullable(), via: ArtifactFiledVia.optional() }).strict(), ArtifactFolder),
  /**
   * What Delete folder… would delete (ADR 0053 amendment 2026-12-15), counted over the whole subtree in every project
   * (not only what the screen's filters show): its artifacts, its folders under it, how many artifacts sit in a
   * repository, the first 10 titles, and the artifacts that are busy (being retrieved, or an agent is working on them).
   */
  'artifacts.folderContents': cmd(z.object({ id: Id }).strict(), ArtifactFolderContents),
  /**
   * Delete a folder with everything in it: every artifact in its subtree goes as with `artifacts.delete` (a repo
   * artifact's removal waits in Source Control), then its folders, deepest first. Refused with `busy`, deleting
   * nothing, while any of them is busy. An artifact that fails is listed in `failed` and keeps its folder (and the
   * folders above it); the ones already deleted stay deleted.
   */
  'artifacts.folderDelete': cmd(
    z.object({ id: Id }).strict(),
    z.object({ deletedArtifacts: z.number().int().nonnegative(), deletedFolders: z.number().int().nonnegative(), failed: z.array(ArtifactFolderItemIssue) }),
  ),
  /**
   * File artifacts into a folder (`null`: back to the root). Unknown artifact ids are refused with `invalid_input`.
   * `via`: how, for telemetry only (`artifacts_filed`).
   */
  'artifacts.place': cmd(z.object({ ids: z.array(Id).min(1).max(ARTIFACT_FOLDER_LIMITS.place), folderId: Id.nullable(), via: ArtifactFiledVia.optional() }).strict(), Ok),
  /** Which agents used each artifact, and how. */
  'artifacts.uses': cmd(z.object({ ids: z.array(Id).max(500) }), z.record(z.string(), z.array(ArtifactUse))),
  /** Content of one numbered snapshot (History › view version). */
  'artifacts.readVersion': cmd(z.object({ id: Id, version: z.number().int().positive() }), z.object({ content: z.string() })),
  /**
   * What changed in a design from version `from` to `to` (default: the current one), for a planner
   * (screen-artifacts.md › History › What changed): the counts and the Markdown an agent reads (summary,
   * version notes, file list, line diffs; diffs left out past the length limit, `cut`). A `from` that is
   * no longer kept (ADR 0051) lists the changes from the oldest kept version after it instead: `from` is
   * that version and `notKept` the one asked for. Refused with `invalid_input` for `from` ≥ `to`, a `to`
   * that is not kept, no kept version between them, or an artifact that is not a design.
   */
  'artifacts.designChanges': cmd(
    z.object({ id: Id, from: z.number().int().positive(), to: z.number().int().positive().optional() }),
    z.object({
      from: z.number().int().positive(),
      to: z.number().int().positive(),
      notKept: z.number().int().positive().optional(),
      versions: z.number().int().nonnegative(),
      files: z.number().int().nonnegative(),
      added: z.number().int().nonnegative(),
      removed: z.number().int().nonnegative(),
      text: z.string(),
      cut: z.boolean(),
    }),
  ),
  /**
   * History > Restore: commits the full snapshot of `version` (every file, and the entry it had) as a
   * new version with the note `Restored v<n>`. `baseVersion` (the version the user was looking at)
   * refuses with code `conflict` when the artifact has moved on, like `artifacts.save`.
   */
  'artifacts.restore': cmd(z.object({ id: Id, version: z.number().int().positive(), baseVersion: z.number().int().nonnegative().optional() }), ArtifactMeta),
  /**
   * Kanban boards (ADR 0022): apply operations (the ones agents send with `board_update`) as one new
   * version, under the artifact's lock. All or nothing: `invalid_input` with the reason when one can't
   * apply. Returns the new board and what each operation made (new card ids). This is the user's path:
   * a card it moves or adds into the queue column is approved by the user (ADR 0037); the same move
   * through `board_update` approves nothing.
   */
  'artifacts.boardApply': cmd(
    z.object({
      id: Id,
      ops: BoardOps,
      /**
       * The `cardContentHash` of each existing card this batch moves into the queue column, as the
       * screen showed it: main approves such a card only when it still reads that way (ADR 0037).
       */
      seen: z
        .record(z.string().max(64), ContentHash)
        .refine((r) => Object.keys(r).length <= BOARD_LIMITS.cards, 'Too many cards')
        .optional(),
      /**
       * Images pasted into a card's description (kanban-boards.md › Images), saved in the same version
       * as the text that shows them. Main checks each one's type, size and that it hashes to its name,
       * and keeps only the ones a card of the new board shows.
       */
      images: z.array(CardImageUpload).max(CARD_IMAGE_LIMITS.perSave).optional(),
    }),
    z.object({
      meta: ArtifactMeta,
      board: KanbanBoard,
      results: z.array(z.object({ op: z.string(), cardId: z.string().optional(), columnId: z.string().optional(), propertyId: z.string().optional(), optionId: z.string().optional(), commentId: z.string().optional() })),
      /** Cards this batch put into the queue column: the user approved them (ADR 0037). */
      approved: z.array(z.string()).optional(),
      /**
       * Cards this batch closed (moved into a done column that is not the merged one, e.g. Won't do) or
       * deleted while a linked agent is live: the board asks "Stop the agent working on this card?".
       */
      closed: z
        .array(
          z.object({
            cardId: z.string(),
            cardTitle: z.string(),
            how: z.enum(['moved', 'deleted']),
            column: z.string().optional(),
            agents: z.array(z.object({ id: Id, title: z.string(), autopilot: z.boolean() })),
          }),
        )
        .optional(),
    }),
  ),
  /**
   * A person's approvals of the cards in the board's queue column (ADR 0037). Kept in oIDE's database,
   * never in board.json. Cards without an approval are left out; `changed` means the title, body or
   * blockers changed after the approval (it no longer holds until the person approves again). `by: 'setting'`:
   * oIDE's own fixer card for a failing main, approved by the person's Fix main on its own setting, not by a
   * move (ADR 0037 amendment 2026-12-07); unset means a person. `triage` (ADR 0057): Autopilot triage of the
   * approval: when it last edited the card or decided, its verdict (unset while pending), its note (plain text,
   * from the agent) and the board version that shows the card as the person approved it.
   * `approvedVersion` (with `approvedHash`, the `cardContentHash` of the card in it): a board version that shows
   * the card as the person approved it, so the panel can show what changed since. Missing on older records. Show
   * that version's text only when the card in it hashes to `approvedHash`.
   */
  'artifacts.boardApprovals': cmd(
    z.object({ id: Id }),
    z.object({
      cards: z.record(
        z.string(),
        z.object({
          at: z.number(),
          state: z.enum(['approved', 'changed']),
          by: z.enum(['person', 'setting']).optional(),
          approvedVersion: z.number().int().nonnegative().optional(),
          approvedHash: ContentHash.optional(),
          triage: z.object({ at: z.number(), verdict: z.enum(['ready', 'needs_person']).optional(), note: z.string().max(500).optional(), approvedVersion: z.number().int().nonnegative() }).optional(),
        }),
      ),
    }),
  ),
  /**
   * The Approve button: the user approves a card in the queue column as it is now (refused unless the
   * card is in the queue). `seen` is the `cardContentHash` of the card as the user read it: `conflict`
   * when it changed since. Sends `artifacts.changed` with `change: 'approval'`. `ready` (Approve as it is, ADR 0057):
   * on a card triage sent back to the person, the person approves it as it is and gives it the verdict `ready`, so
   * Autopilot may start it without another triage round. `via`: where the person approved it (the card's panel, its menu
   * or the Approve cards list), for telemetry only.
   */
  'artifacts.boardApprove': cmd(
    z.object({ id: Id, cardId: z.string().min(1).max(64), seen: ContentHash, ready: z.literal(true).optional(), via: z.enum(['button', 'menu', 'list']).optional() }),
    z.object({ at: z.number() }),
  ),
  /**
   * Autopilot (ADR 0039): per board (all boards with it on, plus `boardId` when given) whether it is on,
   * the card that starts next, why it holds back, and the counts; and the global Pause.
   */
  'autopilot.status': cmd(z.object({ boardId: Id.optional() }).optional(), AutopilotStatus),
  /**
   * Switch Autopilot on or off for a board, on this machine only (never in board.json or .oide/). On:
   * trusted projects only, and the first time for a board main asks the person in a native dialog
   * (`forbidden` when declined). Agents and extensions have no path to this.
   */
  'autopilot.setEnabled': cmd(z.object({ boardId: Id, enabled: z.boolean() }), AutopilotStatus),
  /** Pause (or resume) every Autopilot start, at once. */
  'autopilot.pause': cmd(z.object({ paused: z.boolean() }), AutopilotStatus),
  /**
   * Check main again (Autopilot holding: main fails a check): fetch the board's project's default branch,
   * drop the kept answer for its tip, run the hold's checks there now, and end the hold when they pass.
   * Then Autopilot evaluates. The user's path only.
   */
  'autopilot.checkMain': cmd(z.object({ boardId: Id }), z.object({ status: AutopilotStatus, outcome: MainCheckOutcome })),
  /**
   * Triage again (autopilot.md › Triage before dispatch): the board's triage stopped (`triageProblem`); forget the
   * problem and its 10 minute wait and evaluate now. The user's path only: no MCP tool or extension API reaches it.
   */
  'autopilot.triageAgain': cmd(z.object({ boardId: Id }), AutopilotStatus),
  /**
   * Past runs on the Autopilot line (autopilot.md › Past runs) over `range` (local calendar days, as Usage), or over a
   * `from`/`to` window instead (screen-autopilot.md › Before and after: the runs that began in `[from, to)`): per stage
   * how many runs reached it and how long they stayed, how often each edge was taken, and the runs newest first
   * with their steps. `startedBy`: `autopilot` (default) only Autopilot's agents; `any` adds schedule and
   * hand-started branch agents. Local only: the user's path; no MCP tool, extension API or telemetry reaches it.
   */
  'autopilot.runs': cmd(
    z
      .object({
        range: UsageRange.optional(),
        from: z.number().int().nonnegative().optional(),
        to: z.number().int().nonnegative().optional(),
        projectId: Id.optional(),
        startedBy: z.enum(['autopilot', 'any']).optional(),
      })
      .refine((i) => (i.range !== undefined) !== (i.from !== undefined && i.to !== undefined) && (i.from === undefined) === (i.to === undefined), { message: 'Give a range, or a from and a to' })
      .refine((i) => i.from === undefined || i.to === undefined || i.from <= i.to, { message: 'from must not be after to' }),
    AutopilotRuns,
  ),
  /**
   * The line's setting changes (screen-autopilot.md › Before and after), newest first: the global ones and, with
   * `projectId`, that project's own (without it, every project's). Typed values only; local only, like `autopilot.runs`.
   */
  'autopilot.lineChanges': cmd(z.object({ projectId: Id.optional() }).optional(), z.array(LineChange).max(LINE_CHANGES_KEEP)),
  /**
   * Local landing (ADR 0038 amendment 2026-12-02): per project with "Merge Verified work into main on this
   * machine" on, what the merge queue works on, who waits, and why it holds; and the global Pause.
   */
  'landing.status': cmd(Void, LocalLandingStatus),
  /** Pause (or resume) the local merge queue of every project, at once. A step already running finishes. */
  'landing.pause': cmd(z.object({ paused: z.boolean() }), LocalLandingStatus),
  /**
   * Try again after the remote refused a push (`push_refused`): this project's queue runs once more, every other
   * project's is left alone. Refused again, it holds again. Nothing happens when no refused push holds it, or while paused.
   */
  'landing.retry': cmd(z.object({ projectId: Id }), LocalLandingStatus),
  /**
   * The toast's Revert this merge: a revert commit (`git revert -m 1`, never a reset) of a merge the queue
   * made, named by the id main gave it (only the last 20 are known). Pushed when that merge was pushed.
   * Refused when the main checkout has local changes (`conflict`) or the revert conflicts.
   */
  'landing.revert': cmd(z.object({ mergeId: LocalMergeId }), z.object({ sha: z.string(), pushed: z.boolean() })),
  /**
   * Schedules (ADR 0039, Schedules): saved Spawns that start at set times while oIDE is open. Local to
   * this machine, the user's path only: no MCP tool, extension or repository file reaches them.
   */
  'schedules.list': cmd(Void, z.array(ScheduleView)),
  /**
   * Create (no id) or update a schedule. Refused for an untrusted project (`forbidden`) or a closed one,
   * and for Bypass (the input schema refuses it: `invalid_input`). Saving it on asks the person in a native dialog the first time any schedule is on.
   */
  'schedules.save': cmd(ScheduleSaveInput, ScheduleView),
  /** Deletes a schedule. */
  'schedules.delete': cmd(z.object({ id: Id }), z.object({ ok: z.literal(true) })),
  /** Switch a schedule on (its next time counts from now) or off. On asks the first time, as save does. */
  'schedules.setEnabled': cmd(z.object({ id: Id, enabled: z.boolean() }), ScheduleView),
  /**
   * Start the schedule's agent now, through the same checks as a timed run (trusted, never Bypass, no
   * live previous run, the governor). Its next time does not change. `conflict` with the reason when held.
   */
  'schedules.runNow': cmd(z.object({ id: Id }), z.object({ agentId: Id })),
  /**
   * GitHub issues as cards (kanban-boards.md › Sources): whether a board syncs its issues (and why not),
   * its last sync, and the cards whose issue changed since. Kept on this machine, never in board.json.
   */
  'issues.status': cmd(z.object({ boardId: Id }), IssueSyncStatus),
  /** Sync now: read the sources' issues with the user's gh and add or note them (at most every 2 minutes). */
  'issues.sync': cmd(z.object({ boardId: Id }), IssueSyncStatus),
  /**
   * Refresh from issue (the user's path only): replace the card's body with the issue's text as it is on
   * GitHub now. Only cards oIDE imported from an issue. A card approved for the queue loses its approval.
   */
  'issues.refreshCard': cmd(z.object({ boardId: Id, cardId: z.string().min(1).max(64) }), IssueSyncStatus),
  /**
   * The `oide-artifact://` URL of a design's entry, or of another page of its current version (`page`:
   * an .html or .svg file path; the design canvas shows every page side by side), or of a past
   * version's entry (`version`: `oide-artifact://<id>/__oide/v/<n>/…`, served read-only from its
   * snapshot, ADR 0048), or (`draft`) the open view's live preview of unsaved edits, which answers
   * files with a draft (`artifacts.previewDraft`) with the draft and every other file from disk.
   * `invalid_input` for version 0, a version that does not exist (any more), or `page`, `version`
   * and `draft` together.
   */
  'artifacts.previewUrl': cmd(
    z.object({ id: Id, page: z.string().min(1).max(500).optional(), version: z.number().int().min(0).max(1_000_000_000).optional(), draft: z.boolean().optional() }),
    z.object({ url: z.string() }),
  ),
  /**
   * Live preview of unsaved edits: the text of one file of the current version as the user is
   * editing it (Code, or the Files panel's editor), or null to drop it. Main keeps it in memory only
   * (never on disk) and serves it to the draft preview URL; refused for a path that is not a text
   * file of the current version. Dropped on a new version (any save), and at quit.
   */
  'artifacts.previewDraft': cmd(z.object({ id: Id, path: ArtifactPath, content: z.string().max(ARTIFACT_LIMITS.fileBytes).nullable() }), Ok),
  /**
   * The user answered a preview's "Allow this site?" bar (ADR 0032): let the artifact load assets
   * from `host`, for this view (`once`, until `artifacts.forgetOnceHosts`) or for every artifact from
   * now on (`always`, kept in `settings.artifacts.allowedHosts`). Reload the frame afterwards.
   */
  'artifacts.allowHost': cmd(z.object({ id: Id, host: ArtifactHost, scope: ArtifactHostScope }), Ok),
  /** The view closed: drop the artifact's `once` grants. */
  'artifacts.forgetOnceHosts': cmd(z.object({ id: Id }), Ok),
  /**
   * What an Artifacts grid card (and the Wall's Artifacts aside) shows, without running the design or
   * reading a big file: a design is a JPEG snapshot that main renders once per version in a hidden,
   * sandboxed, network-less window and caches under userData (`image`, a data: URL); a doc is the
   * start of its Markdown (`text`, `truncated` when cut); a board or whiteboard is its JSON (`text`)
   * unless it is very big. `none` (nothing yet, too big, the snapshot failed): the card keeps its
   * stylised placeholder.
   */
  /**
   * The cards that link a design or whiteboard (kanban-boards.md › Designs): the design's "On cards"
   * back-links in its details and open view, and Plan the build's "Already on N cards". Each with the
   * name of the column it sits in and `done` when that column is one of the board's done columns
   * (`resolveRoles`), so the design shows how much of it is built. At most 50 cards; `total` and
   * `done` count every card that links it.
   */
  'artifacts.designCards': cmd(z.object({ id: Id }), DesignCardLinks),
  /** An artifact's thumbnail: an image, or the start of its text. */
  'artifacts.thumbnail': cmd(
    z.object({ id: Id }),
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('image'), url: z.string().regex(/^data:image\/(?:jpeg|png);base64,/), version: z.number().int() }),
      z.object({ type: z.literal('text'), content: z.string(), truncated: z.boolean(), version: z.number().int() }),
      z.object({ type: z.literal('none') }),
    ]),
  ),
  /**
   * A design's More actions › Export (artifacts.md › Export). Main renders the page (the entry, or `page`:
   * an HTML or SVG file of the current version) in the hidden, sandboxed window the thumbnails use, with
   * the artifact's own CSP, at `width` x `height` CSS pixels (default 1280 x 800); `fullPage` grows it to
   * the page's height; `scale` 2 renders a PNG (or the clipboard's) at twice the pixels, same layout. `png`
   * and `pdf` are written where the user says in the native save dialog main shows; `clipboard` puts the
   * PNG on the clipboard; `files` copies every file of the current version into a new folder inside the
   * one the user picks in the native folder dialog (an existing name gets a suffix, nothing is
   * overwritten). The renderer never gives a path: the input is strict, so one is refused. `saved` names
   * the file or folder and gives its full `path` back, for Show in folder (`artifacts.revealExport`).
   * `cancelled`: the user closed the dialog.
   * Web mode (ADR 0025 amendment 2026-12-08): no save dialog or clipboard on a server, so `png` and `pdf`
   * answer `download` (the file's base name, its type and its bytes as base64, at most
   * ARTIFACT_EXPORT_LIMITS.downloadBytes) for the browser to download, when the server has a headless
   * Chromium to render in; `clipboard` is `unavailable` there, and so is everything but `files` without one.
   */
  'artifacts.export': cmd(
    z
      .object({
        id: Id,
        format: ArtifactExportFormat,
        width: z.number().int().min(ARTIFACT_EXPORT_LIMITS.minWidth).max(ARTIFACT_EXPORT_LIMITS.maxWidth).optional(),
        height: z.number().int().min(ARTIFACT_EXPORT_LIMITS.minHeight).max(ARTIFACT_EXPORT_LIMITS.maxHeight).optional(),
        fullPage: z.boolean().optional(),
        page: ArtifactPath.optional(),
        scale: ArtifactExportScale.optional(),
      })
      .strict(),
    z.discriminatedUnion('status', [
      /** `name`: the file or folder written (its base name); `path`: its full path; `files`: how many files went into it. */
      z.object({ status: z.literal('saved'), name: z.string().max(260), path: z.string().max(4096).optional(), files: z.number().int().nonnegative().optional() }),
      z.object({ status: z.literal('copied') }),
      z.object({ status: z.literal('cancelled') }),
      z.object({
        status: z.literal('download'),
        name: z.string().max(260),
        mime: ArtifactExportMime,
        data: z
          .string()
          .max(Math.ceil(ARTIFACT_EXPORT_LIMITS.downloadBytes / 3) * 4)
          .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      }),
    ]),
  ),
  /**
   * The done toast of an export › Show in folder: the file (or folder) in the system file manager. Main
   * accepts only a `path` an `artifacts.export` of this session wrote; anything else is `forbidden_path`.
   * `unavailable` in web mode (no file manager of this computer from a server).
   */
  'artifacts.revealExport': cmd(z.object({ path: z.string().min(1).max(4096) }).strict(), Ok),
  /**
   * A design's More actions › Export video… (ADR 0052, wiki video-export.md). Main asks for the folder the takes go
   * to in the native folder dialog (`cancelled` when the user closes it; nothing starts), then starts the video agent
   * (the user's own `claude` CLI, on the Wall, counted toward Max running) with `videoExportBrief` as its first
   * message, and answers with its id. The input is strict: the renderer never gives a path. `projectId` is the
   * project whose settings the agent runs under when the design has none (a Personal design, or one of a closed
   * project): main checks it before the folder dialog and answers `needs_project` without it, as
   * `artifacts.startAgent` does. There is no cancel command: the user stops or archives the agent on the Wall.
   * `unavailable` in web mode.
   */
  'artifacts.exportVideo': cmd(
    z.object({ id: Id, options: VideoExportOptions, projectId: Id.optional() }).strict(),
    z.discriminatedUnion('status', [z.object({ status: z.literal('started'), agentId: Id }), z.object({ status: z.literal('cancelled') })]),
  ),
  /**
   * New artifact › Import from a Figma link (ADR 0047): whether the user's `claude` CLI has a Figma MCP
   * server, before Retrieve starts an agent. Main runs the CLI's own `claude mcp list` (no model call;
   * oIDE reads no config or credential file) in the project's folder when it is trusted, else in the
   * home folder, and keeps the answer for two minutes; `refresh` (Check again) asks the CLI again.
   */
  'artifacts.figmaConnector': cmd(z.object({ projectId: Id.optional(), refresh: z.boolean().optional() }), FigmaConnectorStatus),
  /**
   * New artifact from a claude.ai or Figma frame link (ADR 0014, ADR 0047). Main never downloads it: it creates the artifact at version 0
   * with `retrieval.status: 'retrieving'` and starts an agent in `projectId` (queued behind Max running)
   * that reads the link with the user's `claude` CLI and hands the files back over MCP. The link is
   * checked with `classifyDesignLink` first (`invalid_input`, reason `bad_link`).
   */
  'artifacts.importLink': cmd(
    z.object({
      url: z.string().url().max(2048),
      title: z.string().max(200).optional(),
      kind: ArtifactKind.optional(),
      projectId: Id,
      location: z.enum(['repo', 'app-data']).default('app-data'),
    }),
    ArtifactMeta,
  ),
  /**
   * Update (or retry) a linked artifact: starts a new retrieval agent for `importedFrom`. The current
   * version stays until the agent finishes; the result is the next version. `projectId` is where the
   * agent runs when the artifact has no project. Refused with `busy` while a retrieval is running.
   */
  'artifacts.refresh': cmd(z.object({ id: Id, projectId: Id.optional() }), ArtifactMeta),
  /** Stops a running retrieval: the agent is stopped, nothing is written, the status becomes `failed`. */
  'artifacts.cancelRetrieval': cmd(z.object({ id: Id }), ArtifactMeta),
  /**
   * The artifact agent (Artifacts › open view): starts an agent that edits this artifact's files (and
   * only this artifact's) through oIDE's MCP artifact tools, with the user's first direction. It works
   * in an empty scratch folder of its own, never in a repo, and takes no Max running slot (ADR 0017).
   * `projectId` is the project whose settings it runs under when the artifact has none
   * (`needs_project` otherwise). It starts alongside the artifact's other live conversations; refused
   * with `busy` when the artifact already has `MAX_LIVE_ARTIFACT_CONVERSATIONS` live ones.
   * `context`: other artifacts the first message hands the agent (artifact chips only, at most
   * `MESSAGE_ARTIFACT_LIMIT`). Main looks each up (titles from the store), drops the conversation's own
   * artifact and refuses one of another project or a repo artifact of an untrusted project.
   */
  'artifacts.startAgent': cmd(
    z.object({
      id: Id,
      projectId: Id.optional(),
      text: z.string().trim().min(1).max(100_000),
      attachments: MessageAttachments.optional(),
      context: z
        .array(ContextChip.refine((c) => c.kind === 'artifact', 'Attach artifacts only: give files as attachments, and links in the message.'))
        .max(MESSAGE_ARTIFACT_LIMIT, `At most ${MESSAGE_ARTIFACT_LIMIT} artifacts per message`)
        .optional(),
      mode: PermissionMode.optional(),
      model: ModelSlot.optional(),
      /**
       * The Agent panel's preset (its lead, and how subagents are used): wins over `model`. Claude Code
       * only: Codex and Antigravity refuse any but `single` (`invalid_input`). Unset = the project's
       * strategy with `model` as its lead.
       */
      strategy: ModelStrategy.optional(),
      /** The agent CLI it runs on (ADR 0030); unset = Claude Code. */
      provider: AgentProvider.optional(),
      /** Never given: a video export agent (`AgentSpec.purpose`) starts only from Export video… (`artifacts.exportVideo`). */
      purpose: z.undefined('A video export agent starts from Export video…, not from the Agent panel.').optional(),
    }),
    AgentSummary,
  ),
  /**
   * Plan with an agent (kanban-boards.md › Plan with an agent): start the board's artifact agent in
   * planning mode with a brief main builds from `goal` and the board. It reads the project read-only
   * and may only add cards to the board's first column without a role and set what they wait for
   * (main checks every board_update it makes). `context`: files of the project (relative paths, checked
   * inside the project) and artifacts. `attachments`: as for `artifacts.startAgent` (main re-checks
   * them when it spawns). Claude Code only. Refused with `needs_project` without a project, `conflict`
   * when the board has no column for proposed cards. It starts alongside the board's live conversations
   * (they keep going); refused with `busy` when the board already has `MAX_LIVE_ARTIFACT_CONVERSATIONS`.
   */
  'artifacts.planBoard': cmd(
    z.object({
      id: Id,
      projectId: Id.optional(),
      goal: z.string().trim().min(1).max(BOARD_PLAN_LIMITS.goal),
      context: z
        .array(ContextChip.refine((c) => c.kind !== 'url', 'Give files of the project or artifacts: the planning agent does not browse.'))
        .max(BOARD_PLAN_LIMITS.context)
        .default([]),
      /** Screenshots (and files) pasted, dropped or picked with the goal: they go with the planning agent's first message. */
      attachments: MessageAttachments.optional(),
      /**
       * A design's Plan the build… when the design is already on cards: `missing` puts the cards that
       * link the context's designs in the brief so the planner plans only what they don't cover; `all`
       * plans it again as asked. Absent: the design was on no card (or the dialog came from a board).
       */
      covered: z.enum(['missing', 'all']).optional(),
      mode: PermissionMode.optional(),
      model: ModelSlot.optional(),
      /** Where the dialog was opened (telemetry only): the board header, or the Agent panel's empty state. */
      source: BoardPlanSource.default('header'),
      /**
       * Planning a design again: per design in `context`, the version to list the changes from (to its
       * current one). At most one per design; a design that is not in `context` is refused (`invalid_input`).
       */
      designSince: z
        .array(z.object({ id: Id, version: z.number().int().positive() }))
        .max(BOARD_PLAN_LIMITS.context)
        .refine((a) => new Set(a.map((d) => d.id)).size === a.length, 'Give at most one version per design.')
        .optional(),
      /** Plan the build…'s Changes since: the default kept (and which) or what was picked instead (telemetry only). */
      designSinceChoice: BoardPlanDesignSince.optional(),
    }),
    AgentSummary,
  ),
  /**
   * Start triage (ADR 0057 amendment 2026-12-21, autopilot.md › Triage of proposed cards): starts the board's
   * triage agent (`AgentSpec.boardTriage`, the board's artifact agent, Claude Code, the project's default mode
   * capped at Auto) on the cards in the board's plan column (`boardPlanColumn`), a proposed round main records
   * itself. It may edit and comment on those cards while they stay in the plan column, never move one.
   * `projectId`: the project it runs under when the board has none. Refused: not a board (`invalid_input`),
   * no plan column or nothing in it (`conflict`), no open project (`needs_project`), a proposed triage already
   * live on the board or the board's live-conversation cap (`busy`). The person's own: no agent starts it.
   */
  'artifacts.triageProposed': cmd(z.object({ id: Id, projectId: Id.optional() }).strict(), AgentSummary),
  /**
   * The plan a design was last planned in (kanban-boards.md › Plan with an agent › From a design): the
   * design's version then, the board and when; null when it was never planned. Recorded by main when
   * `artifacts.planBoard` starts with the design in its context.
   */
  'artifacts.designPlanned': cmd(z.object({ id: Id }), DesignPlanned.nullable()),
  /**
   * Research (ADR 0056, wiki research.md): creates a research record (a doc marked `ArtifactMeta.research`,
   * version 1 `researchSkeleton(question)`, titled `title` or `researchTitle(question)`) in `location` and
   * `folderId`, and starts its research agent (`AgentSpec.purpose: 'research'`, Claude Code only, in `mode`
   * or the project's default capped at Auto, never Bypass) with `researchBrief` as its first message.
   * It reads the project `projectId` read-only, the web through the user's own CLI and subagents' reports,
   * and writes only its record. `from`: the artifact the research was started on (a board, for example).
   * `context`: artifacts, files of the project and links (at most `RESEARCH_LIMITS.context`); main checks
   * each as for `artifacts.planBoard`. `attachments`: as for `artifacts.startAgent`. `depth`: `thorough`
   * (the default) or `quick`. `source`: where it was started, for telemetry only. The agent is one of the
   * record's conversations and takes no Max running slot (ADR 0017 amendment 2026-12-07).
   */
  'artifacts.startResearch': cmd(
    z
      .object({
        projectId: Id,
        question: z.string().trim().min(1).max(RESEARCH_LIMITS.question),
        title: z.string().trim().min(1).max(200).optional(),
        location: z.enum(['repo', 'app-data']).default('app-data'),
        folderId: Id.optional(),
        from: Id.optional(),
        context: z.array(ContextChip).max(RESEARCH_LIMITS.context, `At most ${RESEARCH_LIMITS.context} artifacts, files or links`).default([]),
        attachments: MessageAttachments.optional(),
        mode: PermissionMode.exclude(['bypassPermissions'], 'A research agent reads web pages: it never runs in Bypass.').optional(),
        model: ModelSlot.optional(),
        depth: ResearchDepth.default('thorough'),
        source: ResearchSource,
      })
      .strict(),
    z.object({ meta: ArtifactMeta, agent: AgentSummary }),
  ),
  /**
   * A repo artifact's folder in its project's git checkout: whether it can be committed and how many
   * uncommitted files it has. App-data artifacts are never in a repository (`committable: false`).
   */
  'artifacts.repoState': cmd(z.object({ id: Id }), ArtifactRepoState),
  /**
   * Commit a repo artifact's folder (and nothing else) in its project folder, on the branch checked
   * out there. oIDE never commits artifacts on its own: the user asks for it (the artifact agent's
   * tile or panel). `agentId` (the artifact's own agent) adds its `Oide-Agent` trailer. Refused while
   * that agent is working, and when the folder has nothing to commit.
   */
  'artifacts.commit': cmd(
    z.object({ id: Id, agentId: Id.optional(), message: z.string().trim().min(1).max(5000).optional() }),
    z.object({ commit: CommitInfo, state: ArtifactRepoState }),
  ),
  /** Files of the current version, or of `version`. */
  'artifacts.files': cmd(z.object({ id: Id, version: z.number().int().positive().optional() }), z.array(ArtifactFile)),
  /** One file of the current version, or of `version`. */
  'artifacts.readFile': cmd(z.object({ id: Id, path: ArtifactPath, version: z.number().int().positive().optional() }), ArtifactFileContent),
  /**
   * Writes and deletes files as one new version (the viewer's Files panel). `entry` moves the entry
   * to another file of the new version. `baseVersion` refuses with `conflict` like `artifacts.save`.
   */
  'artifacts.writeFiles': cmd(
    z.object({
      id: Id,
      files: z.array(z.object({ path: ArtifactPath }).merge(ArtifactFileContent)).max(ARTIFACT_LIMITS.files).default([]),
      deletes: z.array(ArtifactPath).max(ARTIFACT_LIMITS.files).default([]),
      entry: ArtifactPath.optional(),
      note: z.string().max(500).optional(),
      baseVersion: z.number().int().nonnegative().optional(),
    }),
    ArtifactMeta,
  ),
  /**
   * Design panel direct edits (screen-artifacts.md › Design panel): merge each `style` edit into its
   * element's `style` attribute (a React element's Tailwind class, or its `style={{…}}` object),
   * replace a `text` edit's element text, set an `attr` edit's attribute, add or remove a `class`,
   * locating every element by its source reference (ADR 0046, `locateSource`) in the files of
   * `baseVersion`; then write the changed files as one version noted "Edited in the Design panel: N
   * changes". `conflict` when the artifact is no longer at `baseVersion`, unless `over` names the
   * version it is at now (the conflict banner's Keep mine: the edited files of `baseVersion` win).
   * Edits whose element moved are refused, by index; nothing is written when all are. `insert`
   * writes a fixed template or copies a block (any other HTML is refused), `image` points an `img`
   * at an asset, `block` marks an element as a block (`data-oide-block`).
   */
  'artifacts.applyDesignEdits': cmd(
    z.object({
      id: Id,
      baseVersion: z.number().int().positive(),
      edits: z.array(DesignEdit).min(1).max(DESIGN_EDIT_LIMITS.edits),
      over: z.number().int().positive().optional(),
      /**
       * New images (Insert › Image, Replace image): each written as `assets/<name>`, renamed
       * `<name>-2` and so on when the version has that file, with the edits naming it following.
       */
      assets: z.array(DesignAsset).max(DESIGN_ASSET_LIMITS.files).optional(),
    }),
    DesignEditsResult,
  ),
  /**
   * A design's Assets (screen-artifacts.md › Insert and Assets): its blocks (elements marked
   * `data-oide-block` in any HTML page) and its image files, read from `version` (the current one when absent).
   */
  'artifacts.designAssets': cmd(z.object({ id: Id, version: z.number().int().positive().optional() }), DesignAssets),
  /**
   * What the Design panel can edit of a React element in its own source (DesignSourceInfo): its
   * `className` classes when that is a string (the class chips), and what its text is. `src` is the
   * preview's `<file>.jsx:<line>:<column>` reference into `version` (the current one when absent).
   */
  'artifacts.designSource': cmd(z.object({ id: Id, version: z.number().int().positive().optional(), src: z.string().min(3).max(600) }), DesignSourceInfo),
  /**
   * New artifact from files the user picked (`dialog.pickArtifactFiles`), dropped, or a folder picked
   * there with `folder: true` (its files, recursively, keeping relative paths). Main accepts only paths
   * picked or dropped in this session. `uploads`: files of the device the browser runs on (web mode), by
   * name and content, instead of or beside the picked ones; the same limits. The kind and entry follow the files unless given.
   */
  'artifacts.importFiles': cmd(
    z
      .object({
        filePaths: z.array(z.string().min(1).max(4096)).max(ARTIFACT_LIMITS.files).default([]),
        folderPath: z.string().min(1).max(4096).optional(),
        uploads: ArtifactUploads.optional(),
        entry: ArtifactPath.optional(),
        url: z.string().url().max(2048).optional(),
        title: z.string().max(200).optional(),
        kind: ArtifactKind.optional(),
        projectId: Id.optional(),
        location: z.enum(['repo', 'app-data']).default('app-data'),
      })
      .refine((i) => i.filePaths.length > 0 || !!i.folderPath || !!i.uploads?.length, { message: 'Pick files or a folder.' }),
    ArtifactMeta,
  ),

  // Auto-update (Settings › Updates, header Update button). Downloads in the background when
  // Settings › Updates › Download automatically is on; restarting to install is always a click.
  /** oIDE's update state: current, available, downloading, ready to install. */
  'updates.status': cmd(Void, UpdateStatus),
  /** Checks for an oIDE update now. */
  'updates.check': cmd(Void, UpdateStatus),
  /** Downloads the available oIDE update. */
  'updates.download': cmd(Void, UpdateStatus),
  /**
   * Quit and install the downloaded update. `consent: true` is the user's click; anything else is
   * refused. `from` names the button (telemetry `update_install_started`).
   */
  'updates.install': cmd(z.object({ consent: z.literal(true), from: UpdateInstallTrigger.exclude(['quit']).optional() }), Ok),

  // Shell helpers
  /** Opens an allow-listed URL in the system browser. */
  'shell.openExternal': cmd(z.object({ url: z.string().url() }), Ok),
  /**
   * A link the user clicked in text oIDE does not write (chat Markdown, or a terminal by touch: `from`). http(s) only. An
   * allow-listed URL opens in the system browser at once; any other one only after main's own
   * "Open this link?" confirmation, which shows the whole URL. `opened` is false when declined;
   * `asked` tells whether the confirmation was shown.
   */
  'shell.openLink': cmd(z.object({ url: z.string().url().max(8192), from: z.enum(['chat', 'terminal']).optional() }), z.object({ opened: z.boolean(), asked: z.boolean() })),
  /** Shows a file or folder in the system's file manager. */
  'shell.revealPath': cmd(z.object({ path: z.string() }), Ok),
  /** Native folder picker. Main remembers the picked path for the follow-up command. */
  'dialog.pickFolder': cmd(z.object({ title: z.string().optional() }), z.string().nullable()),
  /** Native open-file dialog (Import from claude.ai › pick a file). Main remembers the picked path for the follow-up command. */
  'dialog.pickFile': cmd(z.object({ title: z.string().optional(), filters: z.array(z.object({ name: z.string(), extensions: z.array(z.string()) })).default([]) }), z.string().nullable()),
  /**
   * Native multi-file picker for "Attach file" (Focus composer, Wall reply, Spawn goal). Main registers the
   * picked paths for this session and returns them as attachments: images (≤ 5 MB) inline as base64, other
   * files (≤ 25 MB) by path. Files over the limits come back in `rejected` with the reason.
   */
  'dialog.pickFiles': cmd(z.object({ title: z.string().optional() }), PickedAttachments),
  /**
   * Native multi-select open dialog for artifact files (New artifact › From files). Returns the picked
   * paths, any type (images too), and registers each as picked so `artifacts.importFiles` accepts it.
   * `folder: true` picks one folder instead (registered the same way).
   */
  'dialog.pickArtifactFiles': cmd(z.object({ folder: z.boolean().default(false) }), z.array(z.string())),
  /** Native open-file dialog for Settings › Claude Code › CLI path. Only a path picked here skips the CLI path confirmation (SEC-29). */
  /** Pick an agent CLI binary (Settings › Agent CLIs). Unset provider = Claude Code. */
  'dialog.pickCli': cmd(z.object({ provider: AgentProvider.optional() }).optional(), z.string().nullable()),

  // Web mode only (ADR 0025): the browser answers the dialogs main asks for, and lists server folders
  // for its folder/file browser. The desktop app does not register these (`not_implemented`).
  /** Answer the pending `web.dialog` with this id; any other id is refused. */
  'web.dialogAnswer': cmd(z.object({ id: z.string().min(8).max(64), answer: WebDialogAnswer }), Ok),
  /** Folders and files of one server folder (inside the browse root), for the browser's picker. */
  'web.browse': cmd(z.object({ path: z.string().max(4096).optional() }), WebBrowseResult),

  // Notifications on a phone or another device (ADR 0069). Web mode only, as `web.*` above.
  /** Web mode only: the devices that get notifications (name, when they were turned on, last success), the server's public key and, with a browser's own push `endpoint`, which device it is. */
  'push.status': cmd(z.object({ endpoint: z.string().max(2048).optional() }), PushStatus),
  /** Web mode only: turn notifications on for the browser that asks. Its push address must be HTTPS and public. */
  'push.subscribe': cmd(z.object({ name: z.string().trim().min(1).max(PUSH_NAME_MAX), subscription: PushSubscriptionInput }), PushDevice),
  /** Web mode only: stop notifications to a device and remove it from the list. */
  'push.remove': cmd(z.object({ id: z.string().min(1).max(64) }), Ok),
  /** Web mode only: whether a device is told that the Vault is locked and that an agent asks for access. */
  'push.setVaultAlerts': cmd(z.object({ id: z.string().min(1).max(64), on: z.boolean() }), Ok),
  /** Web mode only: send a test notification to one device. Not sent while notifications are paused, and only a few an hour. */
  'push.test': cmd(z.object({ id: z.string().min(1).max(64) }), PushTestResult),

  // The orchestrator (ADR 0059, wiki orchestrator.md): the one agent per computer the person talks to. The same in
  // web mode: one per server, shared by every browser tab (main/handlers/orchestrator.ts).
  /** Start the orchestrator's session (Settings › Orchestrator on). Takes no Max running slot. */
  'orchestrator.start': cmd(Void, OrchestratorStatus),
  /** Stop its session; a pending approval countdown is denied. */
  'orchestrator.stop': cmd(Void, OrchestratorStatus),
  /** One request from the person: a final voice transcript or the chat box. Starts the session when it is off. */
  'orchestrator.send': cmd(OrchestratorSendInput, Ok),
  /** The orchestrator's state, voice mode and way of working (never a key). */
  'orchestrator.status': cmd(Void, OrchestratorStatus),
  /**
   * The orchestrator panel's thread: the events of every orchestrator agent this computer has had, archived ones
   * included, newest first by time. `before` is the `next` cursor of the page before; no `next` at the start.
   */
  'orchestrator.thread': cmd(OrchestratorThreadInput, OrchestratorThreadPage),
  /**
   * Store (or with `key: null`, remove) the person's own API key for a cloud realtime voice provider, with
   * `safeStorage`. The key never comes back: the status says only whether one is stored.
   */
  'orchestrator.setRealtimeKey': cmd(OrchestratorSetRealtimeKeyInput, OrchestratorStatus),
  // Voice in (ADR 0060, wiki voice-in.md): on-device speech-to-text for the orchestrator. Desktop only (web mode:
  // `unavailable`). Audio stays on this computer; only the final transcript goes to `orchestrator.send`.
  /** The speech model of Settings › Orchestrator: installed, its size, a download under way. */
  'voice.status': cmd(Void, VoiceStatus),
  /** Download the speech model of Settings › Orchestrator (once; progress on `voice.event`). */
  'voice.downloadModel': cmd(VoiceModelDownloadInput, VoiceStatus),
  /** Stop a download under way; the partial files are removed. */
  'voice.cancelDownload': cmd(Void, VoiceStatus),
  /** Delete the speech model of Settings › Orchestrator from this computer (Settings › Orchestrator › Remove). */
  'voice.removeModel': cmd(Void, VoiceStatus),
  /** Start a voice session (push-to-talk held or tapped, or the wake word's always-open microphone). */
  'voice.open': cmd(VoiceOpenInput, VoiceOpenOutput),
  /** One chunk of the session's microphone stream (16 kHz mono 16-bit). Never stored. */
  'voice.audio': cmd(VoiceAudioInput, Ok),
  /**
   * The shortcut was only tapped: the held (`push`) session becomes a `toggle` one that ends at a pause or the next
   * press. `needs_model`: it is to be transcribed on this computer (a cloud voice, `tapSend: 'press'`) and cannot be.
   */
  'voice.tap': cmd(VoiceTapInput, Ok),
  /** The shortcut is held, not tapped: with a cloud voice and `tapSend: 'press'`, streaming starts now. */
  'voice.hold': cmd(VoiceHoldInput, Ok),
  /** End a session: what was heard is transcribed and sent, unless `cancel`. */
  'voice.close': cmd(VoiceCloseInput, Ok),
  /**
   * The window reports what came of one press of push-to-talk (it listens, or why not). Main logs it, and shows a
   * desktop notification when a press in another app failed. Never what was said or the microphone's name.
   */
  'voice.pressed': cmd(VoicePressedInput, Ok),
  // Voice out (ADR 0061, wiki voice-out.md): the orchestrator speaks with Kokoro on this computer. Desktop only.
  /** The Kokoro model (installed, its size, a download under way) and whether a line is being spoken. */
  'voiceOut.status': cmd(Void, VoiceOutStatus),
  /** Download the Kokoro model (once; progress on `voiceOut.event`). */
  'voiceOut.downloadModel': cmd(VoiceModelDownloadInput, VoiceOutStatus),
  /** Stop a download under way; the partial files are removed. */
  'voiceOut.cancelDownload': cmd(Void, VoiceOutStatus),
  /** Delete the Kokoro model from this computer (Settings › Orchestrator › Remove). */
  'voiceOut.removeModel': cmd(Void, VoiceOutStatus),
  /** The window finished (or stopped) playing a spoken line. */
  'voiceOut.played': cmd(VoiceOutPlayedInput, Ok),
  /** Stop speaking now (the turn goes on). */
  'voiceOut.stop': cmd(Void, Ok),
  // Voice setup (wiki voice-in.md › Setting up voice): one offer that downloads both on-device models. Desktop only.
  /** Both models, whether to offer the setup, and a setup under way. */
  'voiceSetup.status': cmd(Void, VoiceSetupStatus),
  /** Set up (or Retry): download the missing models one after the other (progress on `voiceSetup.event`). */
  'voiceSetup.start': cmd(Void, VoiceSetupStatus),
  /** Stop the setup; the partial files are removed. */
  'voiceSetup.cancel': cmd(Void, VoiceSetupStatus),
  /** Not now (no offer again this session), or close the ready or error line. */
  'voiceSetup.dismiss': cmd(VoiceSetupDismissInput, VoiceSetupStatus),
  /** Stop speaking and interrupt the orchestrator's running turn (Esc twice, or its Stop button). */
  'orchestrator.interrupt': cmd(z.object({ by: z.enum(['esc', 'button']) }).strict(), Ok),
  /**
   * The approval pill (voice approvals): Cancel (or Esc) denies the countdown `id`, Now lets it go ahead at once.
   * Only the exact open countdown id is accepted (`not_found` otherwise).
   */
  'orchestrator.confirmAnswer': cmd(OrchestratorConfirmAnswerInput, Ok),
  // The orchestrator's plans (wiki orchestrator.md › Plans): the plan it proposed for a task, kept across restarts in
  // `<userData>/orchestrator/plans.json` (the newest 20). It writes them with its `plan_update` tool; these are the panel's.
  /** The kept plans, newest first, and the active one (the panel's stepper). */
  'orchestrator.listPlans': cmd(Void, OrchestratorPlans),
  /** Make a kept plan the active one (the stepper's Switch plan); its open steps are checked against the project's live state. */
  'orchestrator.switchPlan': cmd(OrchestratorPlanIdInput, OrchestratorPlans),
  /** End a plan (the stepper's End plan): kept for `plans_list`, no longer active. */
  'orchestrator.endPlan': cmd(OrchestratorPlanIdInput, OrchestratorPlans),
  /**
   * The person's controls over a drive (drive mode): `pause` (their own click, key or scroll in the window while it
   * drives: the window is theirs and the request goes on in the background), `resume` (Show me again) and `stop` (Stop, or Esc twice: the drive ends and the running turn stops).
   */
  'orchestrator.drive': cmd(OrchestratorDriveInput, Ok),
  // The Vault (ADR 0068, wiki vault.md): the person's alone. Every `vault.*` command is in `ORCHESTRATOR_LEFT_OUT`.
  /** Whether there is a Vault, whether it is unlocked and since when, and since when oIDE runs. */
  'vault.status': cmd(Void, VaultStatus),
  /** Make the Vault with a passphrase and leave it unlocked. The answer holds the recovery code, this one time. */
  'vault.create': cmd(VaultCreateInput, VaultCreated),
  /** Unlock with the passphrase, until oIDE stops or someone locks it, and say how many agents go on. While unlocked it only checks the passphrase. */
  'vault.unlock': cmd(VaultUnlockInput, VaultUnlocked),
  /** Lock it now, for everyone. An unlock still under way fails. */
  'vault.lock': cmd(Void, VaultStatus),
  /** Remove a locked Vault nobody can open, with all it holds, after a copy of the database. No passphrase; `unlocked` while it is open. */
  'vault.remove': cmd(VaultRemoveInput, VaultRemoved),
  /** Unlock with the recovery code and set a new passphrase; the old passphrase stops working, the code stays valid. */
  'vault.recover': cmd(VaultRecoverInput, VaultUnlocked),
  /** A new recovery code, given this one time; the old one stops working. Needs the Vault unlocked and its passphrase. */
  'vault.replaceRecoveryCode': cmd(VaultReplaceRecoveryCodeInput, VaultRecoveryCodeReplaced),
  /**
   * On a server only: the passphrase, so that this browser tab may approve for 12 hours, until it closes or the Vault locks.
   * The web bridge keeps the proof from the answer and sends it with this tab's later `vault.*` commands.
   */
  'vault.confirmTab': cmd(VaultConfirmTabInput, VaultTabConfirmed),
  // The Vault's entries, while it is unlocked. No answer holds a value but the one to `vault.reveal`.
  /** Every entry, by name, and the ids of those that cannot be read. */
  'vault.listEntries': cmd(Void, VaultEntryList),
  /** One entry, without its value. */
  'vault.readEntry': cmd(VaultEntryIdInput, VaultEntrySummary),
  /** A new entry with at least one host or command. Nobody has access to it yet. */
  'vault.addEntry': cmd(VaultAddEntryInput, VaultEntrySummary),
  /** Make an SSH key in main and keep it as a new entry. The answer holds its public half only. */
  'vault.makeSshKey': cmd(VaultMakeSshKeyInput, VaultEntrySummary),
  /** Change the name, the note, or where it may be used. A new host or command needs the passphrase (`needs_passphrase`). */
  'vault.editEntry': cmd(VaultEditEntryInput, VaultEntrySummary),
  /** Another value for the same entry; who has access keeps it. */
  'vault.replaceValue': cmd(VaultReplaceValueInput, VaultEntrySummary),
  /** Make another SSH key in main for the same entry. The answer holds its public half only. */
  'vault.replaceSshKey': cmd(VaultEntryIdInput, VaultEntrySummary),
  /** Remove it for good, and with it all access. Its rows in the log stay. */
  'vault.removeEntry': cmd(VaultEntryIdInput, Ok),
  /** The value, to show or to copy. Needs the passphrase each time, and is logged. */
  'vault.reveal': cmd(VaultRevealInput, VaultValue),
  /** The window put a value on the clipboard: main takes it off again after a minute, on the desktop. */
  'vault.clearCopied': cmd(VaultClearCopiedInput, VaultClipboardCleared),
  // Who may use an entry, while the Vault is unlocked. Apart from the permission prompts: nothing that answers those answers these.
  /** The open requests of agents, oldest first. */
  'vault.listRequests': cmd(Void, z.array(VaultRequest)),
  /** Why the agents that wait for the Vault asked, also while it is locked. It names no entry, but a reason is the agent's own text. */
  'vault.listReasons': cmd(Void, z.array(VaultWaitReason)),
  /** Allow an open request once, for this session or always, or deny it. Always needs the passphrase; on a server, once and session need the tab's proof. */
  'vault.answerRequest': cmd(VaultAnswerRequestInput, VaultRequestAnswered),
  /** Who has access to which entry, oldest first. */
  'vault.listAccess': cmd(Void, VaultAccessList),
  /** Give access before an agent asks. Always needs the passphrase. */
  'vault.giveAccess': cmd(VaultGiveAccessInput, VaultAccessInfo),
  /** End access at once, also for uses under way. Needs no passphrase. */
  'vault.revokeAccess': cmd(VaultRevokeAccessInput, VaultAccessRevoked),
  /** When each entry was last used, and by which agent. An entry that was never used is not in it. */
  'vault.listUses': cmd(Void, z.array(VaultLastUse)),
  /** The audit log, newest first, a page at a time. */
  'vault.readLog': cmd(VaultLogQuery, VaultLogRead),
  /** Reads the whole log and says where rows were changed or are missing. */
  'vault.checkLog': cmd(Void, VaultLogCheck),
  // What oIDE keeps in the Vault for itself: only its names, never a value. No agent sees these entries.
  /** Every system entry by name, the ids of those that cannot be read, and what oIDE still keeps outside the Vault. */
  'vault.listSystem': cmd(Void, VaultSystemList),
  /** Move every secret of this kind into the Vault, all or none. New ones are then saved there too. */
  'vault.moveIn': cmd(VaultMoveInput, VaultMoved),
  /** Remove a system entry for good: what it was for has no key then. */
  'vault.removeSystem': cmd(VaultSystemIdInput, Ok),
} as const;

export type CommandName = keyof typeof Commands;
export type CommandInput<K extends CommandName> = z.input<(typeof Commands)[K]['input']>;
export type CommandOutput<K extends CommandName> = z.output<(typeof Commands)[K]['output']>;

/** Main → renderer streamed events. Agent events are batched per animation frame. */
export const Events = {
  'agents.batch': z.object({ events: z.array(AgentEvent) }),
  'agents.summary': AgentSummary,
  'agents.removed': z.object({ agentId: Id }),
  /** An agent moved to (or changed in) the Archived view. It is no longer on the Wall. */
  'agents.archived': AgentSummary,
  'projects.changed': z.array(Project),
  /** Progress of the running `projects.clone`. */
  'projects.cloneProgress': CloneProgress,
  'git.changed': z.object({ projectId: Id }),
  /** A project's ready worktrees changed: one was kept, taken, deleted, or its preparation started or ended. */
  'git.readyWorktreesChanged': ReadyWorktrees,
  /** A person accepted or saved a project's checks (any window, or through the orchestrator): read `checks.forProject` again. */
  'checks.listChanged': z.object({ projectId: Id }),
  /** An agent's review comments changed in main (a reviewer agent's findings arrived). */
  'review.commentsChanged': z.object({ agentId: Id }),
  'settings.changed': Settings,
  /** First-run setup changed: an answer, a step, that it opened or was left, or its place in the status bar. To every window. */
  'setup.changed': SetupState,
  'cli.changed': CliInfo,
  /** Any agent CLI's detection changed (ADR 0030); provider is always set. */
  'providers.cliChanged': CliInfo,
  'accounts.usage': z.array(AccountUsage),
  /** Autopilot's state changed (a board switched, a start, a new hold reason, Pause). */
  'autopilot.changed': AutopilotStatus,
  /** The local merge queue changed (a step, a hold, a switch, Pause). */
  'landing.changed': LocalLandingStatus,
  /** A schedule was saved, switched, deleted, ran or was skipped (the whole list). */
  'schedules.changed': z.array(ScheduleView),
  /** A board's issue sync changed (a sync ran, a card was refreshed): its status, for the board's header. */
  'issues.changed': IssueSyncStatus,
  'terminal.data': z.object({ terminalId: Id, data: z.string() }),
  'terminal.exit': z.object({ terminalId: Id, code: z.number().nullable() }),
  'extensions.changed': z.array(InstalledExtension),
  /** The extension host crashed (panels show "reloading") or came back. */
  'extensions.hostState': z.object({ name: z.string(), state: z.enum(['starting', 'running', 'reloading', 'failed', 'stopped']), panelIds: z.array(z.string()).default([]), error: z.string().optional() }),
  /** An extension set a project's state (`ctx.menus.setProjectState`), or it was dropped (`none`). */
  'extensions.projectStateChanged': ExtensionProjectState,
  /** Host code asked to open one of its panels (`ctx.panels.open`). */
  'extensions.panelOpen': z.object({ extension: z.string(), panelId: z.string(), agentId: Id.optional(), projectId: Id.optional() }),
  /** Host code sent data to a panel (`ctx.panels.postMessage`); the renderer posts it into that panel's iframes. */
  'extensions.panelMessage': z.object({ extension: z.string(), panelId: z.string(), data: z.unknown() }),
  /** An extension setting changed (Settings › Extensions or host code). Secret values are never sent. */
  'extensions.settingChanged': z.object({ id: Id, key: z.string() }),
  /** An extension's status changed, overall or for one project; `status: null` clears it. `builtin`: it ships with oIDE. */
  'extensions.statusChanged': z.object({ extension: z.string(), projectId: Id.optional(), builtin: z.boolean(), status: ExtensionStatus.nullable() }),
  /**
   * An artifact (or the list) changed. `change` says what happened; for `saved`, `version` and
   * `author` (`user` or `agent:<id>`) let an open editor say "updated by <agent>" without a refetch.
   */
  'artifacts.changed': z.object({ id: Id.optional(), change: z.enum(['created', 'saved', 'renamed', 'moved', 'deleted', 'used', 'retrieval', 'approval', 'settings', 'folders']).optional(), version: z.number().int().nonnegative().optional(), author: z.string().optional() }),
  'notify': z.object({
    level: z.enum(['info', 'warning', 'error']),
    message: z.string(),
    agentId: Id.optional(),
    /** What the notice is about, so the renderer can retire it (a needs-permission toast goes when its prompt resolves). */
    kind: z.enum(['needs-permission', 'ready-for-review', 'agent-error', 'has-question', 'turn-ended']).optional(),
    /** The permission request a `needs-permission` notice is for. */
    requestId: z.string().optional(),
    /** A pull request page the notice is about: the toast offers View (opened in the system browser). */
    url: z.string().url().max(2000).regex(/^https:\/\//).optional(),
    /** A merge the local merge queue made: the toast offers Revert this merge (`landing.revert`). */
    revert: z.object({ mergeId: LocalMergeId }).optional(),
    /** A landing hold on the main checkout: the toast offers Show changes (Source control on that project). */
    showChanges: z.object({ projectId: Id }).optional(),
    /** A board the notice is about (approved cards that wait too long): the toast offers Open board. */
    openArtifact: z.object({ id: Id }).optional(),
  }),
  /**
   * The user clicked a desktop notification about an artifact agent (needs permission, a question,
   * finished, error): the window opens the artifact `id` with its Agent panel showing (ADR 0017,
   * amendment 2026-12-07). Sent to the window the user used last.
   */
  'artifacts.openRequested': z.object({ id: Id, agentId: Id }),
  'command.invoke': z.object({ commandId: z.string() }),
  /** A macOS menu bar item was chosen; sent to the window the user used last (main/app-menu.ts). */
  'menu.run': z.object({ item: AppMenuWindowItem }),
  /** A batch of `files.searchContent` results (the last one has `done: true`). */
  'files.searchResults': SearchResultsEvent,
  /** Files were opened from outside the app: the window the user used last calls `files.takeOpenRequests`. */
  'files.openRequested': z.object({ count: z.number().int().nonnegative() }),
  'updates.changed': UpdateStatus,
  /** A language server published diagnostics for a file of a checkout (an empty list clears them). */
  'lsp.diagnostics': LspDiagnosticsEvent,
  /** A language server started, stopped, failed or is not installed. */
  'lsp.state': LspStateEvent,
  /** Web mode only: show this dialog and answer it with `web.dialogAnswer`. */
  'web.dialog': WebDialogRequest,
  /** Web mode only: a `web.dialog` was answered (in another tab) or given up; close it. */
  'web.dialogClosed': z.object({ id: z.string().min(8).max(64) }),
  /** Web mode only: open this allow-listed https URL in a new browser tab (main's `openExternal`). */
  'web.openUrl': z.object({ url: z.string().url() }),
  /** The orchestrator (ADR 0059): its status, a reply line, an approval countdown and how it ended. */
  'orchestrator.event': OrchestratorEvent,
  /** The orchestrator's `ui_open` (ADR 0059): open this screen, artifact, card, agent or Settings block. Sent to the window the user used last. */
  'ui.open': UiOpenRequest,
  /** Voice in (ADR 0060): session state, partial and final transcripts, voice activity and the model download. */
  'voice.event': VoiceEvent,
  /** The cloud realtime voice (ADR 0059 Decision 10): the model's voice to play, barge-in, its connection and a fallback. */
  'realtime.event': RealtimeVoiceEvent,
  /** Voice out (ADR 0061): spoken audio, stop, the "heard you" earcon and the Kokoro model download. To the window used last. */
  'voiceOut.event': VoiceOutEvent,
  /** Voice setup: both models' state and the setup's combined progress. To every window. */
  'voiceSetup.event': VoiceSetupEvent,
  /** The Vault was made, unlocked, locked or removed, or wrong tries made it wait. To every window and tab; never a secret. */
  'vault.changed': VaultStatus,
  /** An entry of the Vault was added, edited, replaced or removed. To every window and tab; only its id. */
  'vault.entryChanged': VaultEntryChanged,
  /** A request for an entry or the access to it changed, or it was used. To every window and tab; only the entry's id. */
  'vault.accessChanged': VaultAccessChanged,
  /** The audit log has a new row. To every window and tab. */
  'vault.logChanged': VaultLogChanged,
  /** What oIDE keeps in the Vault for itself changed. To every window and tab; it says nothing of it. */
  'vault.systemChanged': VaultSystemChanged,
} as const;

export type EventName = keyof typeof Events;
export type EventPayload<K extends EventName> = z.output<(typeof Events)[K]>;

export const IPC_INVOKE_CHANNEL = 'oide:invoke';
export const IPC_EVENT_CHANNEL = 'oide:event';
/**
 * Preload-only channel: the paths of files the user dropped (or pasted) on an input, read in preload with
 * `webUtils.getPathForFile` from real `File` objects. Not a contract command, so page code cannot send
 * arbitrary paths; main registers them like native picks and answers with `PickedAttachments`.
 */
export const IPC_DROP_CHANNEL = 'oide:dropped-files';

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: { message: string; code?: string } };

/** Shape of `window.oide`, implemented by preload. */
export interface OideBridge {
  invoke<K extends CommandName>(command: K, input: CommandInput<K>): Promise<CommandOutput<K>>;
  on<K extends EventName>(event: K, listener: (payload: EventPayload<K>) => void): () => void;
  platform: string;
  /**
   * Attach files the user dropped or pasted (real DOM `File` objects only; anything else is skipped).
   * Absent in the browser mock, which has no file paths.
   */
  attachDropped?(files: readonly object[]): Promise<PickedAttachments>;
}
