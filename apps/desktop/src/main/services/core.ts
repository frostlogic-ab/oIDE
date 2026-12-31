import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { rmdir } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGY_DEFAULT_MODEL, CODEX_DEFAULT_MODEL, oideNoticeSummary, oideNoticeText, ToolUseOrigins, type AgentDriver, type detectAntigravity, type detectCodex } from '@oide/agent-core';
import { Git, WorktreeManager, baseMergedInFiles, changedFiles as gitChangedFiles, commit as gitCommit, diffSince as gitDiffSince, isInside, mergedInOnly, onlyBaseMergedIn, resolvedBaseMerge, resolveTool, samePath, setRepoTrustResolver, status as gitStatus, worktreeFingerprint, type GhCli } from '@oide/git';
import { ArtifactWriteConflict, OideMcpServer, type ArtifactsBackend as McpArtifactsBackend } from '@oide/mcp-server';
import { z } from 'zod';
import { startsAfterUnlock, forgeAutoMergeOn, landingModeOf, notificationsPausedUntil, migrateLandingModes, appVersionValue, FLOW_CHECKS_HASH_LENGTH, shortCliVersion, BOARD_OIDE_AUTHOR, BOARD_OIDE_AUTHOR_NAME, BoardPlanError, BoardTriageError, boardDesignLinkActions, boardOpsArea, checkPlanningOps, checkTriageOps, resolveRoles, triageNeedsPersonComment, planProposal, type ProposalPlan, type ProposedBy, type BoardPlanRefusal, type BoardTriageRefusal, countBucket, durationBucket, landingTotalMs, DEFAULT_ACCOUNT, newAgentAccountId, reachCommands, parseBoard, PERMISSION_MODE_LABELS, autopilotAccountText, providerOf, resolveModel, resolveStrategy, serializeBoard, takesRunningSlot, isArtifactConversation, type AgentArtifactFileInput, type ArtifactMeta, type BoardOp, type AgentProvider, type ModelStrategy, type PermissionMode, type VaultStatus, checkProposedTriageOps, type BoardTriageScope, PROPOSED_TRIAGE_NO_VERDICT } from '@oide/protocol';
import { ArtifactError, ArtifactFolderError, ArtifactStore, SqliteSecretStore, secretKeys, type ArtifactFoldersRepo, openStore, readOideFile, type Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { CleanupQueue, CleanupScheduler, isLockedFileError, isRetryableDeleteError } from '../reliability/cleanup-queue.js';
import { TreeDeleter } from '../reliability/tree-deleter.js';
import { findFolderHolders, type FindHoldersOptions, type HolderResult } from '../reliability/folder-holders.js';
import { redactSecretReads } from '../reliability/redact.js';
import { confirmNative, safeDialogText } from '../security/confirm.js';
import { McpTokens } from '../security/mcp-tokens.js';
import { ModelKeys } from '../security/model-keys.js';
import { AgentsService } from './agents.js';
import { OrchestratorService } from './orchestrator.js';
import { createVoiceIn, createVoiceOut, PushToTalkOutcomes, voiceAvailability, VoiceSetupService, type VoiceAvailability, type VoiceInSetup, type VoiceOutSetup } from '../voice/index.js';
import { OrchestratorAgentsService } from './orchestrator-agents.js';
import { OrchestratorCommandsService } from './orchestrator-commands.js';
import { DriveWindow } from './drive-window.js';
import { OrchestratorDriveService } from './orchestrator-drive.js';
import { OrchestratorGuideService } from './orchestrator-guide.js';
import { OrchestratorPlansService } from './orchestrator-plans.js';
import { OrchestratorHandedOff } from './orchestrator-handed-off.js';
import { OrchestratorThreadService } from './orchestrator-thread.js';
import { OrchestratorTopicsService } from './orchestrator-topics.js';
import { OrchestratorWishesService } from './orchestrator-wishes.js';
import { OrchestratorHandoverService } from './orchestrator-handover.js';
import { OrchestratorHeardService } from './orchestrator-heard.js';
import { OrchestratorLiveState } from './orchestrator-live-state.js';
import { windowFor } from './orchestrator-window.js';
import { designRulesRef } from './design-rules.js';
import { runAgentSetup } from './agent-setup.js';
import { AgentStarterService } from './agent-starter.js';
import { AutopilotService } from './autopilot.js';
import { MainFixService } from './main-fix.js';
import { AccountGovernor } from './governor.js';
import { ScheduleService } from './schedules.js';
import { IssueSyncService } from './issue-sync.js';
import { MainCiWatcher, type MainCiCommit } from './main-ci.js';
import { BoardFollowService, isClosedColumn } from './board-follow.js';
import { CardChangeService } from './card-changes.js';
import { ArtifactAgentService, assertArtifactConversationRoom, liveArtifactAgents } from './artifact-agent.js';
import { agentFileBytes, ArtifactRetrievalService } from './artifact-retrieval.js';
import { ArtifactVideoExportService } from './artifact-video-export.js';
import { ResearchService } from './research.js';
import { AgyCliService, CliService, CodexCliService } from './cli.js';
import { AccountsService } from './accounts.js';
import { ExtensionsService } from './extensions.js';
import { LanguageServerService, lspLanguageBucket, type LanguageServerDef } from './lsp/language-servers.js';
import { ChecksService } from './checks.js';
import { BaseChecksService } from './base-checks.js';
import { CheckedTrees } from './checked-trees.js';
import { deltaSince, headOf, wholeListWhy } from './checks-carry.js';
import { LandingChecksService } from './landing-checks.js';
import { GateBatchService } from './gate-batch.js';
import { setupKeyAt } from './default-setup.js';
import { cpuLoadSampler } from './machine-load.js';
import { GitService, LandingChanged, type WatchFn } from './git.js';
import { LocalLandingService } from './local-landing.js';
import { bundledInitializationOptions, bundledServerScript } from '@oide/language-servers';
import { ArtifactNetwork } from './artifact-network.js';
import { ArtifactThumbnails } from './artifact-thumbnails.js';
import { ownDesign, ownDesignPageUrl, type OwnDesignDeps } from './artifact-capture.js';
import { PreviewDrafts, previewUrlOf } from './artifact-preview.js';
import { ARTIFACT_SCHEME } from './artifact-scheme.js';
import { PageCaptureService } from './page-capture.js';
import { WebReadService } from './web-read.js';
import { PeersService } from './peers.js';
import { OverlapNoticeService } from './overlap-notice.js';
import { AgentMessageService } from './agent-message.js';
import { uiOpen } from './ui-open.js';
import { autopilotRuns } from './autopilot-runs.js';
import { ConfirmationService, PromptApprovals } from './orchestrator-approvals.js';
import { OrchestratorCardApprovals } from './orchestrator-card-approvals.js';
import { LandedNoticeService } from './landed-notice.js';
import { DesignCompareService } from './design-compare.js';
import { NpmRegistryService } from './npm-registry.js';
import { OpenFiles } from './open-files.js';
import type { Platform } from './platform.js';
import { HumanPathsService } from './human-paths.js';
import { ProjectsService } from './projects.js';
import { ReviewerService, reviewerCliProblem } from './reviewer.js';
import { cleanupNotices, runStartupCleanup } from './startup-cleanup.js';
import { compactStoreHistory } from './store-compaction.js';
import { sendReviewFeedback } from './review-feedback.js';
import { checksPlan, RECHECKED_STATES, VerificationService, verifiedWithoutChecks } from './verification.js';
import { CardBudgetService } from './card-budget.js';
import type { TerminalService } from './terminals.js';
import type { UpdaterService } from './updater.js';
import { profileUsedBefore, SetupService } from './setup.js';
import { bundledChangelog, WhatsNewService } from './whats-new.js';
import { VaultAccess, type VaultAgent } from './vault/access.js';
import { VaultAsks } from './vault/ask.js';
import { VaultClipboard } from './vault/clipboard.js';
import { VaultEntries } from './vault/entries.js';
import { VaultFetches } from './vault/fetch.js';
import { VaultSystem } from './vault/move.js';
import { WatcherProcess } from '../watcher/watcher-process.js';
import { AgentSockets } from './vault/ssh/agent-sockets.js';
import { VaultPerson } from './vault/person.js';
import { noVaultForPlannerSubagents } from './vault/planner.js';
import { VaultRuns } from './vault/run.js';
import { VaultSshRuns } from './vault/ssh-run.js';
import { VaultService } from './vault/vault.js';
import { WorktreePool } from './worktree-pool.js';
import { OrphanSweep } from './orphan-sweep.js';
import { WorktreePrewarmer } from './worktree-prewarm.js';

/** ui_state key of the fingerprint an agent's work was last Verified on (VerificationService.verifiedStore). */
const VERIFIED_KEY = 'gate:verified:';
/** Main's answer to a board_update a planning agent's subagent made (kanban-boards.md › Plan with an agent). */
export const PLANNER_SUBAGENT_REFUSED =
  'Subagents only read: a subagent of the planning agent cannot change the board. Report what you found to the planning agent instead; it adds the cards itself.';
/** A triage agent's subagent may not change the board (it has none today: no Agent tool, ADR 0057). */
export const TRIAGE_SUBAGENT_REFUSED = 'Subagents only read: a subagent of the triage agent cannot change the board. The triage agent edits the cards of its round itself.';
const VerifiedFingerprint = z.string().max(100);

export interface Services {
  platform: Platform;
  terminals: TerminalService;
  store: Store;
  secrets: SqliteSecretStore;
  /** The Vault (ADR 0068): opened and locked by the person only. */
  vault: VaultService;
  /** The only way to the keys of custom models, wherever they are. */
  modelKeys: ModelKeys;
  /** The only way to the tokens and secret variables of MCP servers, wherever they are. */
  mcpTokens: McpTokens;
  /** What oIDE keeps in the Vault for itself, and the move there. */
  vaultSystem: VaultSystem;
  /** Whether a command comes from the person, for what the Vault lets only them do. */
  vaultPerson: VaultPerson;
  /** The Vault's entries: the rules for them, and their audit log. */
  vaultEntries: VaultEntries;
  /** Clears a value the person copied from the clipboard again. */
  vaultClipboard: VaultClipboard;
  /** Who may use an entry: agents' requests, the person's answers and the access they gave. Not part of the permission prompts. */
  vaultAccess: VaultAccess;
  /** The agents' calls to it, and the agents that wait for it. */
  vaultAsks: VaultAsks;
  worktrees: WorktreeManager;
  /** Warm worktrees: finished builders' worktrees kept ready for the next ones. */
  pool: WorktreePool;
  artifacts: ArtifactStore;
  mcp: OideMcpServer;
  cli: CliService;
  /** The Antigravity CLI, `agy` (ADR 0030). */
  agy: AgyCliService;
  /** The Codex CLI, `codex` (ADR 0040). */
  codex: CodexCliService;
  /** Claude Code accounts: one CLAUDE_CONFIG_DIR each, plan usage per account (ADR 0021). */
  accounts: AccountsService;
  projects: ProjectsService;
  agents: AgentsService;
  git: GitService;
  /** Measured checks: the project's `.oide/checks.json` run in agent worktrees (ADR 0033). */
  checks: ChecksService;
  extensions: ExtensionsService;
  /** Language servers for the Files editor (ADR 0019). */
  lsp: LanguageServerService;
  /** Latest npm versions for an open package.json (Files › Dependency versions). */
  npm: NpmRegistryService;
  /** Agent retrieval of linked claude.ai artifacts (ADR 0014). */
  retrieval: ArtifactRetrievalService;
  /** Artifact agents: an agent that edits one artifact from its open view. */
  artifactAgents: ArtifactAgentService;
  /** Export a design as a video made by an agent on the Wall (ADR 0052). */
  videoExport: ArtifactVideoExportService;
  /** Research with an agent (ADR 0056): a research record and its research agent (`artifacts.startResearch`). */
  research: ResearchService;
  /** Agents starting agents through `mcp__oide__agents_start` (ADR 0027). */
  agentStarter: AgentStarterService;
  /** Cards follow their agents: main moves a linked card to in progress, in review and done (kanban-boards.md). */
  boardFollow: BoardFollowService;
  /** Board changes reach the running agent: card edits since it started, Send the changes (kanban-boards.md). */
  cardChanges: CardChangeService;
  /** Autopilot: the board starts agents for cards a person approved (ADR 0039). */
  autopilot: AutopilotService;
  /** Fix main on its own: the fixer card of a project whose main fails a check. */
  mainFix: MainFixService;
  /** Local landing: the merge queue for Verified work (ADR 0038 amendment 2026-12-02). */
  localLanding: LocalLandingService;
  /** Schedules: saved Spawns that start at set times while oIDE is open (ADR 0039, Schedules). */
  schedules: ScheduleService;
  /** GitHub issues as board cards, through the user's gh (kanban-boards.md › Sources). */
  issueSync: IssueSyncService;
  /** Main stays green: a failing CI run on the default branch becomes a card (autopilot.md). */
  mainCi: MainCiWatcher;
  /** Independent read-only reviewer agents (Review › Request a review, ADR 0034). */
  reviewer: ReviewerService;
  /** The verification gate: checks, review, send back, until Verified (ADR 0036). */
  verification: VerificationService;
  /** Budget per card for unattended work: tokens and working time (ADR 0039). */
  budget: CardBudgetService;
  /** Artifacts grid thumbnails: cached design snapshots, doc excerpts (artifact-thumbnails.ts). */
  thumbnails: ArtifactThumbnails;
  /** Screenshots of the agent's dev server as evidence on its review (`capture_page`, ADR 0041); desktop only. */
  capture: PageCaptureService;
  /** Review › Compare with design: a design linked on the agent's card, rendered at a screenshot's width (ADR 0041 amendment). */
  designCompare: DesignCompareService;
  /** Web hosts artifact previews may load assets from: CSP per artifact, proxy bypass (ADR 0032). */
  artifactNetwork: ArtifactNetwork;
  /** Unsaved edits the open view previews live (`artifacts.previewDraft`), in memory only. */
  previewDrafts: PreviewDrafts;
  /** Worktree folders waiting to be removed, retried in the background (reliability/cleanup-queue.ts). */
  cleanup: CleanupScheduler;
  /** Which programs hold a folder open; unset in plain-Node runs. */
  findHolders?: (dir: string, opts?: FindHoldersOptions) => Promise<HolderResult>;
  /** Auto-update (Electron only; set by services/index.ts, absent in plain Node). */
  updates?: UpdaterService;
  /** What's new after an update: the bundled changelog since the last version that ran. */
  whatsNew: WhatsNewService;
  /** First-run setup: answers and progress, and whether this profile is new (ADR 0070). */
  setup: SetupService;
  /** Paths that always need a person: checked at each submit_for_review (ADR 0035). */
  humanPaths: HumanPathsService;
  /** The orchestrator (ADR 0059): one long-lived agent the person talks to; no Max running slot. */
  orchestrator: OrchestratorService;
  orchestratorPlans: OrchestratorPlansService;
  /** Writes the note a renewed orchestrator session starts from, and keeps which session still has to get it. */
  orchestratorHandover: OrchestratorHandoverService;
  /** Voice approvals: the countdowns in front of the orchestrator's risky steps (the pill's Cancel and Now). */
  confirmations: ConfirmationService;
  /** Drive or background: the orchestrator's drive and the person's take-over, Show me again and Stop. */
  drive: OrchestratorDriveService;
  /** Which parts of voice run here. */
  voiceAvailable: VoiceAvailability;
  /** Voice in (ADR 0060): on-device speech-to-text in front of the orchestrator. */
  voice: VoiceInSetup;
  /** What came of each press of push-to-talk: the log line, and the notification for a press in another app. */
  voicePresses: PushToTalkOutcomes;
  /** Voice out (ADR 0061): the orchestrator speaks with Kokoro in its voice helper process. */
  voiceOut: VoiceOutSetup;
  /** Voice setup: one offer that downloads both on-device models (wiki voice-in.md › Setting up voice). */
  voiceSetup: VoiceSetupService;
  /** The oIDE MCP server's loopback port, or undefined when it could not start. */
  mcpPort(): number | undefined;
  /** Paths the user picked in a native dialog (only these may be imported / loaded as extensions). */
  picked: Set<string>;
  /**
   * SEC-29: CLI binaries the user picked in `dialog.pickCli` this session (and nowhere else). Only
   * these skip the CLI path confirmation, once each; picks for other purposes never count.
   */
  pickedCli: Set<string>;
  /** Files opened from outside the app (file manager, command line, Dock) or Files › Open file…. */
  openFiles: OpenFiles;
  /** Notices raised before the window could show them (sent after load). */
  notices: Array<{ level: 'info' | 'warning' | 'error'; message: string; openArtifact?: { id: string } }>;
  /** Settles when the background start-up worktree cleanup is done (startup-cleanup.ts); never rejects. */
  startupCleanup: Promise<void>;
  flushNotices(): void;
  dispose(): Promise<void>;
}

export interface CoreOptions {
  ctx: MainContext;
  platform: Platform;
  terminals: TerminalService;
  /** Database file; default `<userData>/oide.db`. `':memory:'` in tests. */
  dbFile?: string;
  /** An already opened store (main opens it with recovery prompts, reliability/db-recovery.ts). */
  store?: Store;
  driver?: AgentDriver;
  /** Antigravity driver override (tests). */
  agyDriver?: AgentDriver;
  /** Antigravity CLI detection override (tests: no `agy models` call). */
  detectAgy?: typeof detectAntigravity;
  /** Codex driver override (tests). */
  codexDriver?: AgentDriver;
  /** Codex CLI detection override (tests: no `codex debug models` call). */
  detectCodex?: typeof detectCodex;
  watch?: WatchFn;
  gh?: GhCli;
  /** Test seam: the holder scan (default: the real one in the app, none in plain Node). */
  findHolders?: (dir: string, opts?: FindHoldersOptions) => Promise<HolderResult>;
  /** Test seam: Autopilot's clock (its pace, daily cap and rate-limit margin), default `Date.now`. */
  autopilotNow?: () => number;
  /** Test seam: the Schedules clock, default `Date.now`. */
  schedulesNow?: () => number;
  /** Test seam: how the MCP server starts (default `mcp.start()`), e.g. to simulate a failed bind. */
  startMcp?: (mcp: OideMcpServer) => Promise<{ port: number }>;
  /**
   * Test seam: the CPU load the checks' capacity check reads (0..1; default `cpuLoadSampler()`), so
   * integration tests do not wait on the load of the machine running them.
   */
  cpuLoad?: () => number | undefined;
}

/**
 * Artifacts store → the MCP server's ctx-based backend (agent attribution and project scoping).
 * SEC-26: artifacts committed in an untrusted repo (`.oide/artifacts/`) are a prompt-injection
 * channel, so agents neither list nor read them until the project is trusted; and an agent only
 * reaches its own project's artifacts (plus project-less ones).
 */
export interface McpArtifactsExtras {
  /** The calling agent's own working folder: `fromFile` is resolved inside it and nowhere else. */
  worktreeOf?: (agentId: string) => string | undefined;
  /** The retrieval service (created after the MCP server, hence a getter). */
  retrieval?: () => ArtifactRetrievalService | undefined;
  /** The artifact an artifact agent edits (its spec's `artifactId`): it may write only that one, and create none. */
  artifactOf?: (agentId: string) => string | undefined;
  /** A video export agent (`purpose: 'video-export'`, ADR 0052): it reads its design and writes no artifact at all. */
  videoExportOf?: (agentId: string) => boolean;
  /** The agent's title, kept on the board comments it writes. */
  agentTitle?: (agentId: string) => string | undefined;
  /** An agent changed a board (telemetry: the operations' kinds only). */
  onBoardChange?: (ops: BoardOp[]) => void;
  /**
   * A board's planning agent (`AgentSpec.boardPlan`, kanban-boards.md › Plan with an agent): its
   * board_update may only add cards to the plan column and change the cards it added there.
   */
  boardPlanOf?: (agentId: string) => boolean;
  /** A planning agent's batch was refused (telemetry: which rule only). */
  onBoardPlanRefused?: (reason: BoardPlanRefusal) => void;
  /**
   * A board's triage agent (`AgentSpec.boardTriage`, ADR 0057) and its current round, from main's own record
   * (`ArtifactAgentService.triageRoundOf`; none yet: an approved round of `[]`). Its board_update may only edit
   * and comment on those cards: in an `approved` round while they are in the queue, and the approved ones keep
   * their approval; in a `proposed` round while they are in the plan column. Undefined: not a triage agent.
   */
  boardTriageOf?: (agentId: string) => { scope: BoardTriageScope; cardIds: readonly string[] } | undefined;
  /** A triage agent's batch was refused (telemetry: which rule only). */
  onBoardTriageRefused?: (reason: BoardTriageRefusal) => void;
  /**
   * Whether the agent's tool call with this tool_use id was made by one of its subagents (or cannot be told
   * apart from one: `ToolUseOrigins.fromSubagent`). A planning agent's subagents may not change the board.
   */
  fromSubagent?: (agentId: string, toolUseId: string | undefined) => Promise<boolean>;
  /**
   * The card an agent's `propose_card` hangs off (kanban-boards.md › Found on the way): the card it was
   * started for. Undefined: the tool is not offered.
   */
  proposalCardOf?: (agentId: string) => { boardId: string; cardId: string; by: ProposedBy } | undefined;
  /** An agent filed a problem found on the way (telemetry: who, and card or comment). */
  onCardProposed?: (by: ProposedBy, outcome: 'card' | 'comment' | 'existing') => void;
  /**
   * Artifact folders (ADR 0053, amendment 2026-12-14): `artifacts_list` shows each artifact's folder path and
   * `artifacts_create` files into one. Agents never move, rename or delete folders.
   */
  folders?: ArtifactFoldersRepo;
  /** The artifact an agent works on (its own artifact, or its card's board): its new artifacts go to that folder. */
  parentArtifactOf?: (agentId: string) => string | undefined;
  /** The orchestrator (ADR 0059): parity with the person, so it sees every project's artifacts, trusted or not. */
  seesAll?: (agentId: string) => boolean;
  /** The project a new artifact of the orchestrator belongs to (it has none itself): the last opened one, if any. */
  openProject?: () => string | undefined;
  /** An agent's new artifact was filed into a folder (the screen refreshes; telemetry: how, and whether folders were made). */
  onAgentFiled?: (how: 'named' | 'inherited', createdFolders: number) => void;
}

export function mcpArtifacts(store: ArtifactStore, trusted: (projectId: string) => boolean, extras: McpArtifactsExtras = {}): McpArtifactsBackend {
  const hidden = (id: string) => `Artifact ${id} is not available to this agent (another project, or a repo artifact of an untrusted project).`;
  // An artifact agent always sees its own artifact: the user opened it and asked for the change.
  const visible = (ctx: { agentId?: string; projectId?: string }, m: ArtifactMeta) =>
    (!!ctx.agentId && (extras.artifactOf?.(ctx.agentId) === m.id || extras.seesAll?.(ctx.agentId) === true)) ||
    ((!m.projectId || !ctx.projectId || m.projectId === ctx.projectId) && !(m.location === 'repo' && m.projectId && !trusted(m.projectId)));
  const requireVisible = (ctx: { agentId?: string; projectId?: string }, id: string): ArtifactMeta => {
    const m = store.metaOf(id);
    if (!visible(ctx, m)) throw new Error(hidden(id));
    return m;
  };
  /** An artifact agent writes only its own artifact. */
  const requireWritable = (agentId: string, id: string) => {
    if (extras.videoExportOf?.(agentId)) throw new Error('You make a video of the design and only read it: you cannot change artifacts or boards.');
    const own = extras.artifactOf?.(agentId);
    if (own !== undefined && own !== id) throw new Error(`You are the artifact agent of ${own}: you can change only that artifact, not ${id}.`);
  };
  /** Agent file inputs as bytes (base64 for the store); `fromFile` only inside the caller's own folder. */
  const decode = async (agentId: string, files: AgentArtifactFileInput[] = []) => {
    const out: Array<{ path: string; encoding: 'base64'; data: string }> = [];
    for (const f of files) out.push({ path: f.path, encoding: 'base64', data: (await agentFileBytes(f, extras.worktreeOf?.(agentId))).toString('base64') });
    return out;
  };
  const retrieval = () => {
    const r = extras.retrieval?.();
    if (!r) throw new Error('Artifact retrieval is not available.');
    return r;
  };
  /**
   * Boards change only through board_update (ADR 0022): a raw write of board.json could sign a comment
   * as the user or another agent, or link agents to cards.
   */
  const refuseBoardWrite = (m: ArtifactMeta) => {
    if (m.kind === 'board') throw new Error(`${m.title} is a kanban board: change it with board_update (read it with board_read), not by writing its file.`);
  };
  /**
   * A board an agent creates is attributed to that agent, whatever its JSON says: every card and
   * comment is the agent's (author, name), no card links an agent, and it has no column roles or sources (only
   * the user sets them, ADR 0037: the queue is where a person's approval counts). Approvals are never
   * in the file, so nothing here can approve a card. Returns the content to store.
   */
  const ownNewBoard = (agentId: string, input: { kind: string; content?: string; files?: unknown[] }): string | undefined => {
    if (input.kind !== 'board') return input.content;
    if (input.files?.length) throw new Error('A board is one file: give its JSON as content, or leave content out for the default board.');
    if (input.content === undefined) return undefined;
    const board = parseBoard(input.content);
    delete board.roles;
    // Sources pick which strangers' text becomes cards (GitHub issues): only the user sets them.
    delete board.sources;
    const author = `agent:${agentId}`;
    const name = extras.agentTitle?.(agentId);
    for (const c of board.cards) {
      c.agents = [];
      c.createdBy = author;
      c.comments = c.comments.map(({ authorName: _drop, ...m }) => ({ ...m, author, ...(name ? { authorName: name } : {}) }));
    }
    return serializeBoard(board);
  };
  /** A version's author in words an agent can repeat (`changed since you read it (v4, by ...)`). */
  const authorName = (author: string): string => {
    if (author === 'user') return 'the user';
    if (author.startsWith('agent:')) {
      const title = extras.agentTitle?.(author.slice('agent:'.length));
      return title ? `agent "${title}"` : 'another agent';
    }
    if (author === 'oide') return 'oIDE';
    if (author === 'reviewer') return 'a reviewer';
    return 'someone else';
  };
  /** A whole write from a version the agent saw: the store's `seenVersion` conflict, named for the agent. */
  const fromSeen = async (write: () => Promise<ArtifactMeta>): Promise<ArtifactMeta> => {
    try {
      return await write();
    } catch (e) {
      if (e instanceof ArtifactError && e.newer) throw new ArtifactWriteConflict({ title: e.newer.title, version: e.newer.version, by: authorName(e.newer.author) });
      throw e;
    }
  };
  return {
    files: async (ctx, id) => {
      requireVisible(ctx, id);
      return store.files(id);
    },
    readFile: async (ctx, id, path) => {
      requireVisible(ctx, id);
      return store.readFile(id, path);
    },
    writeFiles: async (ctx, id, change) => {
      requireWritable(ctx.agentId, id);
      const m = requireVisible(ctx, id);
      refuseBoardWrite(m);
      const files = await decode(ctx.agentId, change.files);
      if (change.content !== undefined) files.push({ path: change.entry ?? m.entry, encoding: 'base64', data: Buffer.from(change.content, 'utf8').toString('base64') });
      const seen = change.baseVersion !== undefined ? { seenVersion: change.baseVersion } : {};
      return fromSeen(() => store.writeFilesForAgent(id, { files, ...(change.deletes ? { deletes: change.deletes } : {}), ...(change.entry ? { entry: change.entry } : {}), ...(change.note ? { note: change.note } : {}), ...seen }, ctx.agentId));
    },
    isRetrievalAgent: (agentId) => extras.retrieval?.()?.isRetrievalAgent(agentId) ?? false,
    retrievalAddFiles: (ctx, id, files) => retrieval().addFiles(ctx.agentId, id, files),
    retrievalFinish: (ctx, id, result) => retrieval().finish(ctx.agentId, id, result),
    list: async (ctx, f) => {
      const all = await store.list({ ...(f.kind ? { kind: f.kind } : {}) }, ctx.agentId);
      const q = f.query?.toLowerCase();
      const paths = extras.folders?.artifactPaths() ?? {};
      return all.filter((m) => visible(ctx, m) && (!q || m.title.toLowerCase().includes(q))).map((m) => (paths[m.id] ? { ...m, folder: paths[m.id] } : m));
    },
    read: async (ctx, id) => {
      const r = await store.read(id);
      if (!visible(ctx, r.meta)) throw new Error(hidden(id));
      store.recordUse(id, ctx.agentId, 'read');
      return r;
    },
    write: async (ctx, id, content, _note, opts) => {
      requireWritable(ctx.agentId, id);
      const m = (await store.read(id)).meta;
      if (!visible(ctx, m)) throw new Error(hidden(id));
      refuseBoardWrite(m);
      return fromSeen(() => store.write(id, content, ctx.agentId, opts?.baseVersion !== undefined ? { seenVersion: opts.baseVersion } : {}));
    },
    readBoard: async (ctx, id) => {
      requireVisible(ctx, id);
      const out = await store.readBoard(id);
      store.recordUse(id, ctx.agentId, 'read');
      return out;
    },
    updateBoard: async (ctx, id, ops, call) => {
      requireWritable(ctx.agentId, id);
      requireVisible(ctx, id);
      const name = extras.agentTitle?.(ctx.agentId);
      // An agent can't pin itself (or another agent) to a card: the user starts agents from a card.
      if (ops.some((o) => o.op === 'link_agent' || o.op === 'unlink_agent')) throw new Error('Agents are linked to cards when the user starts them from a card.');
      // Roles say which column is the queue a person approves cards into (ADR 0037): only the user sets them.
      if (ops.some((o) => o.op === 'set_roles')) throw new Error('Only the user sets column roles (Board settings > Columns). Leave set_roles out.');
      // Sources decide which strangers' text becomes cards (GitHub issues): only the user sets them.
      if (ops.some((o) => o.op === 'set_sources')) throw new Error('Only the user sets the sources of a board (Board settings > Sources). Leave set_sources out.');
      const author = `agent:${ctx.agentId}`;
      const opCtx = { author, ...(name ? { authorName: name } : {}) };
      // A triage agent (ADR 0057): checked against the board as it is under the lock, for the cards of its
      // round (main's record, never the agent's word) still in the queue. Its edits keep their approval
      // (`afterTriage`); every other agent's edit of an approved card still voids it (ADR 0037). A proposed
      // round (ADR 0057 amendment 2026-12-21): its cards still in the plan column, never a move, and a plain
      // prune (nothing in the round is approved, so there is no approval to keep).
      const triage = extras.boardTriageOf?.(ctx.agentId);
      if (triage) {
        let refused: BoardTriageRefusal | undefined;
        try {
          if (await extras.fromSubagent?.(ctx.agentId, call?.toolUseId)) {
            refused = 'subagent';
            throw new BoardTriageError(TRIAGE_SUBAGENT_REFUSED, 'subagent');
          }
          const cardIds = [...triage.cardIds];
          const proposed = triage.scope === 'proposed';
          const out = await store.updateBoardFrom(
            id,
            (board) => {
              try {
                return proposed ? checkProposedTriageOps(board, ops, { author, cardIds }) : checkTriageOps(board, ops, { author, cardIds, queue: resolveRoles(board).queue });
              } catch (e) {
                if (e instanceof BoardTriageError) refused = e.reason;
                throw e;
              }
            },
            opCtx,
            ...(proposed ? [] : [{ triage: { cardIds } }]),
          );
          if (!out) throw new Error('Nothing to change.');
          extras.onBoardChange?.(ops);
          return out;
        } finally {
          if (refused) extras.onBoardTriageRefused?.(refused);
        }
      }
      // A planning agent: checked against the board as it is under the lock, every add_card pinned to
      // the plan column. Nothing it sends moves a card, touches another's card or reaches the queue.
      if (extras.boardPlanOf?.(ctx.agentId)) {
        let refused: BoardPlanRefusal | undefined;
        try {
          // Its subagents read only (cli-integration.md › A planner's subagents): they see board_update too.
          if (await extras.fromSubagent?.(ctx.agentId, call?.toolUseId)) {
            refused = 'subagent';
            throw new BoardPlanError(PLANNER_SUBAGENT_REFUSED, 'subagent');
          }
          const out = await store.updateBoardFrom(
            id,
            (board) => {
              try {
                return checkPlanningOps(board, ops, { author });
              } catch (e) {
                if (e instanceof BoardPlanError) refused = e.reason;
                throw e;
              }
            },
            opCtx,
          );
          if (!out) throw new Error('Nothing to change.');
          extras.onBoardChange?.(ops);
          return out;
        } finally {
          if (refused) extras.onBoardPlanRefused?.(refused);
        }
      }
      // Never approves anything (no approveEntered): a card the agent moves into the queue is not
      // approved, and a card it moves out of the queue loses its approval (the store drops it).
      const out = await store.updateBoard(id, ops, opCtx);
      extras.onBoardChange?.(ops);
      return out;
    },
    isTriageAgent: (agentId) => !!extras.boardTriageOf?.(agentId),
    triageScopeOf: (agentId) => extras.boardTriageOf?.(agentId)?.scope,
    // triage_card (ADR 0057): the card must be in the agent's round (main's record) and still approved.
    triageCard: async (ctx, input) => {
      const triage = extras.boardTriageOf?.(ctx.agentId);
      const boardId = extras.artifactOf?.(ctx.agentId);
      if (!triage || !boardId) throw new Error('triage_card is only for the triage agent oIDE started for a board.');
      if (triage.scope === 'proposed') throw new Error(PROPOSED_TRIAGE_NO_VERDICT);
      requireVisible(ctx, boardId);
      if (!triage.cardIds.includes(input.cardId)) {
        throw new Error(`Card ${input.cardId} is not in your triage round. Give a verdict only on the cards of your round: ${triage.cardIds.length ? triage.cardIds.join(', ') : 'you have none right now'}.`);
      }
      const { board } = await store.readBoard(boardId);
      const card = board.cards.find((c) => c.id === input.cardId);
      if (!card) throw new Error(`No card with id ${input.cardId}: it was deleted. Leave it and carry on with the other cards.`);
      const gone = `"${card.title}" no longer holds a person's approval (it left the queue, or changed outside triage): leave it, a person decides. Carry on with the other cards.`;
      if ((await store.boardApprovalOf(boardId, card.id)) !== 'approved') throw new Error(gone);
      try {
        // Checked again under the board's lock.
        await store.setBoardTriage(boardId, card.id, input.verdict, input.note);
      } catch (e) {
        if (e instanceof ArtifactError) throw new Error(gone, { cause: e });
        throw e;
      }
      // A person reads why on the card itself: an oIDE comment, the note as plain text.
      if (input.verdict === 'needs_person') {
        try {
          await store.updateBoardFrom(boardId, (b): BoardOp[] => (b.cards.some((c) => c.id === card.id) ? [{ op: 'add_comment', cardId: card.id, text: triageNeedsPersonComment(input.note) }] : []), {
            author: BOARD_OIDE_AUTHOR,
            authorName: BOARD_OIDE_AUTHOR_NAME,
          });
        } catch {
          // The verdict stands (its note is in the triage record); a card at its comment cap gets no comment.
        }
      }
      return { boardId, cardId: card.id, title: card.title, verdict: input.verdict };
    },
    proposalCardOf: (ctx) => {
      const link = extras.proposalCardOf?.(ctx.agentId);
      if (!link) return undefined;
      try {
        requireVisible(ctx, link.boardId);
      } catch {
        return undefined;
      }
      return link;
    },
    proposeCard: async (ctx, input) => {
      const link = extras.proposalCardOf?.(ctx.agentId);
      if (!link) throw new Error('propose_card is only for an agent oIDE started for a kanban card.');
      const meta = requireVisible(ctx, link.boardId);
      const name = extras.agentTitle?.(ctx.agentId);
      // Decided under the board's lock: a card someone added a moment before is seen as a duplicate.
      // Only the text is the agent's; the board, source card and column are main's (never the queue).
      let plan: ProposalPlan | undefined;
      const out = await store.updateBoardFrom(
        link.boardId,
        (board) => {
          plan = planProposal(board, link.cardId, input, link.by);
          return plan.ops;
        },
        { author: `agent:${ctx.agentId}`, ...(name ? { authorName: name } : {}) },
      );
      if (!plan) throw new Error('Nothing to change.');
      extras.onCardProposed?.(link.by, plan.kind);
      // Already tracked in the queue or in work: nothing was written (updateBoardFrom skips an empty batch).
      if (plan.kind === 'existing') return { outcome: 'existing', boardId: meta.id, cardId: plan.cardId, title: plan.title, column: plan.column };
      if (!out) throw new Error('Nothing to change.');
      if (plan.kind === 'comment') return { outcome: 'comment', boardId: meta.id, cardId: plan.cardId, title: plan.title };
      const cardId = out.results[0]?.cardId ?? '';
      const columnId = plan.column;
      return { outcome: 'card', boardId: meta.id, cardId, title: input.title, column: out.board.columns.find((c) => c.id === columnId)?.name ?? columnId };
    },
    create: async (ctx, input) => {
      const own = extras.artifactOf?.(ctx.agentId);
      if (own !== undefined) throw new Error(`You are the artifact agent of ${own}: you change only that artifact and cannot create others. Add files to it with artifacts_write instead.`);
      const content = ownNewBoard(ctx.agentId, input);
      // The folder first: a refused path (too deep, too many folders) creates nothing. Never in artifact.json.
      const folders = extras.folders;
      let folderId: string | undefined;
      let created = 0;
      if (folders && input.folder) {
        if ('path' in input.folder) {
          if (input.folder.path.length) {
            try {
              ({ id: folderId, created } = folders.ensurePath(input.folder.path));
            } catch (e) {
              if (e instanceof ArtifactFolderError) throw new Error(`${e.message} Nothing was created.`, { cause: e });
              throw e;
            }
          }
        } else folderId = folders.folderOf(input.folder.sameAs);
      }
      const projectId = extras.seesAll?.(ctx.agentId) ? extras.openProject?.() : ctx.projectId;
      const meta = await store.createForAgent(
        {
          title: input.title,
          kind: input.kind,
          ...(content !== undefined ? { content } : {}),
          ...(input.files?.length ? { files: await decode(ctx.agentId, input.files) } : {}),
          ...(input.entry ? { entry: input.entry } : {}),
          ...(projectId ? { projectId } : {}),
        },
        ctx.agentId,
      );
      if (!folders || folderId === undefined) return meta;
      folders.place([meta.id], folderId);
      extras.onAgentFiled?.(input.folder && 'path' in input.folder ? 'named' : 'inherited', created);
      return { ...meta, folder: folders.pathOf(folderId) };
    },
    parentArtifactOf: (ctx) => extras.parentArtifactOf?.(ctx.agentId),
  };
}

/**
 * Build every domain service. Plain Node: Electron-only pieces come through `platform`.
 * Startup work: migrations (openStore), worktree prune + orphan listing, event compaction
 * (30 days), artifact rescan, extensions, and `restore()` of agents (working ones resume).
 */
export async function createCoreServices(opts: CoreOptions): Promise<Services> {
  const { ctx, platform } = opts;
  const store = opts.store ?? openStore(opts.dbFile ?? join(ctx.userDataDir, 'oide.db'), { backupDir: join(ctx.userDataDir, 'backups') });
  const notices: Services['notices'] = [];
  // A notice of the background start-up cleanup known after the window flushed `notices` is sent at once; before, it waits.
  let noticesFlushed = false;
  // True while the start-up run of the cleanup queue runs: its notices may come before the window flushed.
  let queueAtStart = false;
  const notify = (n: Services['notices'][number]) => {
    if (noticesFlushed) ctx.emit('notify', n);
    else notices.push(n);
  };
  // The queue's own notices: a tick or Retry now sends them at once (as before); the start-up run's go through `notify`.
  // Runs never overlap (CleanupScheduler), so the flag covers exactly the start-up run's callbacks.
  const queueNotice = (n: Services['notices'][number]) => (queueAtStart ? notify(n) : ctx.emit('notify', n));
  const settings = store.settings;
  for (const e of settings.loadErrors) notices.push({ level: 'warning', message: e });
  const secrets = new SqliteSecretStore(store.database, platform.cipher);
  // Keychain values are registered with the log redactor as they are read.
  if (ctx.reliability) redactSecretReads(secrets, ctx.reliability.logs.redactor);
  if (platform.cipher.available && !platform.cipher.available()) {
    notices.push({ level: 'warning', message: 'Secure storage (the OS keychain) is not available, so oIDE will not save API keys or tokens. Custom model keys and MCP secrets cannot be stored until it is.' });
  }
  settings.onChange((s) => ctx.emit('settings.changed', s));
  const vaultChanged = (status: VaultStatus) => {
    // First: a token that was refreshed while it was locked is written before anything reads the old one.
    mcpTokens.vaultChanged();
    ctx.emit('vault.changed', status);
    late.agents?.vaultChanged(status.state === 'locked');
    vaultAsks.vaultChanged();
    // Removed, and the model keys and tokens in it too.
    if (status.state === 'none') syncKeys();
    // Last: the unlock counts those that wait for a key or token before they start.
    late.agents?.supervisor.keysChanged();
  };
  const vault = new VaultService({ store: store.vault, changed: vaultChanged, log: ctx.log });
  const vaultPerson = new VaultPerson({ vault, web: !!ctx.activeTab });
  const vaultEntries = new VaultEntries({ store: store.vault, person: vaultPerson, changed: (id) => void ctx.emit('vault.entryChanged', { id }) });
  // The keys of custom models, in the secrets store or, once the person moved them, in the Vault.
  const systemChanged = () => {
    ctx.emit('vault.systemChanged', {});
    late.agents?.supervisor.keysChanged();
  };
  const modelKeys = new ModelKeys({ secrets, vault: store.vault, models: () => settings.get().models.custom, onRead: (key) => ctx.reliability?.logs.redactor.addStoredSecret(key), changed: systemChanged });
  // The same for what the person's MCP servers need. The secrets of extensions and the voice keys stay in the secrets store.
  const mcpTokens = new McpTokens({ secrets, vault: store.vault, servers: () => store.customServers.list(), onRead: (value) => ctx.reliability?.logs.redactor.addStoredSecret(value), changed: systemChanged, log: ctx.log.warn });
  // Notes what the Vault has, before any program can take away the rows that say so.
  mcpTokens.vaultChanged();
  /** The settings say which models have a key, and every window shows that. */
  const syncKeys = () => {
    const custom = settings.get().models.custom.map((m) => ({ ...m, hasKey: modelKeys.has(m) }));
    if (custom.some((m, i) => m.hasKey !== settings.get().models.custom[i]!.hasKey)) settings.update({ models: { custom } });
    systemChanged();
  };
  const vaultSystem = new VaultSystem({ store: store.vault, secrets, sources: [modelKeys, mcpTokens], changed: syncKeys });
  const vaultClipboard = new VaultClipboard({ clipboard: platform.clipboard, log: ctx.log });
  const vaultAgent = (id: string): VaultAgent | undefined => {
    const live = late.agents?.supervisor;
    const [summary, spec] = [live?.get(id), live?.spec(id)];
    if (summary && spec) return { title: summary.title, spec, live: true };
    const r = store.agents.get(id);
    return r && { title: r.summary?.title ?? r.spec.title, spec: r.spec, live: false };
  };
  const vaultAccess = new VaultAccess({
    store: store.vault,
    person: vaultPerson,
    agent: vaultAgent,
    projectName: (id) => store.projects.get(id)?.name,
    scheduleName: (id) => store.schedules.get(id)?.spec.title,
    changed: (entry) => void ctx.emit('vault.accessChanged', { entry }),
    log: ctx.log,
  });
  store.vault.log.onAdded = () => void ctx.emit('vault.logChanged', {});
  vaultEntries.onRemoved((id) => vaultAccess.entryRemoved(id));
  /** Locked or not. */
  const hasVault = () => ['locked', 'unlocked'].includes(vault.status().state);
  // Each agent's own SSH agent, for the Vault's SSH keys.
  const vaultSockets = new AgentSockets({
    store: store.vault,
    access: vaultAccess,
    available: hasVault,
    agent: vaultAgent,
    isRetrievalAgent: (id) => late.retrieval?.isRetrievalAgent(id) ?? false,
    pid: (id) => late.agents?.supervisor.pid(id),
    changed: (id) => void ctx.emit('vault.entryChanged', { id }),
    login: (id, outcome) => void ctx.telemetry?.service.track('vault_ssh_login', { provider: providerOf(vaultAgent(id)?.spec ?? {}), outcome }),
    log: ctx.log,
  });
  vaultAccess.onEnd((end) => vaultSockets.accessEnded(end));
  vaultAccess.countOpen(() => vaultSockets.openUses());
  vault.onLock(() => vaultSockets.locked());
  vaultEntries.onSaved((entry) => void vaultSockets.learn(entry));
  // `vault_list` and `vault_ask`.
  const vaultAsks: VaultAsks = new VaultAsks({
    store: store.vault,
    vault,
    access: vaultAccess,
    agent: vaultAgent,
    prepareSsh: (id, entry, use) => vaultSockets.prepare(id, entry, use),
    setWait: (id, wait) => late.agents?.supervisor.setVaultWait(id, wait),
    wake: (id, msg) => late.agents?.sendVaultNotice(id, msg),
    waitingForKey: () => (late.agents?.supervisor.list() ?? []).flatMap((a) => (startsAfterUnlock(a.vaultWait) ? [a.id] : [])),
    stopped: (id) => late.agents?.supervisor.get(id)?.status === 'stopped',
    noAnswer: (id, name) => {
      const msg = { kind: 'oide-notice' as const, notice: 'vault-no-answer' as const, ...(name === undefined ? {} : { name }) };
      if (late.agents?.supervisor.get(id)) late.agents.supervisor.recordNotice(id, oideNoticeSummary(msg), oideNoticeText(msg));
    },
    log: ctx.log,
    waited: (id, { outcome, locked, ms }) => void ctx.telemetry?.service.track('vault_ask_waited', { provider: providerOf(vaultAgent(id)?.spec ?? {}), outcome, locked, waited: durationBucket(ms) }),
    told: (id, { what, why, ms }) => void ctx.telemetry?.service.track('vault_agent_told', { provider: providerOf(vaultAgent(id)?.spec ?? {}), what, woken: why ?? 'yes', waited: durationBucket(ms) }),
  });
  // `vault_fetch`.
  const vaultFetches = new VaultFetches({
    store: store.vault,
    vault,
    access: vaultAccess,
    asks: vaultAsks,
    sent: (id, { kind, as, result, ms }) => void ctx.telemetry?.service.track('vault_fetch_ended', { provider: providerOf(vaultAgent(id)?.spec ?? {}), kind, as, result, took: durationBucket(ms) }),
  });
  // `vault_run`.
  const vaultRuns = new VaultRuns({
    store: store.vault,
    vault,
    access: vaultAccess,
    asks: vaultAsks,
    cwd: (id) => late.agents?.supervisor.get(id)?.worktreePath,
    dir: join(ctx.userDataDir, 'vault-run'),
    ran: (id, { ms, ...run }) => void ctx.telemetry?.service.track('vault_command_run', { provider: providerOf(vaultAgent(id)?.spec ?? {}), ...run, took: durationBucket(ms) }),
    log: ctx.log,
  });
  // `vault_ssh`, for planning agents: they have no shell.
  const isPlanner = (id: string) => late.agents?.supervisor.spec(id)?.boardPlan === true;
  const vaultSshRuns = new VaultSshRuns({ store: store.vault, vault, access: vaultAccess, asks: vaultAsks, sockets: vaultSockets, isPlanner, dir: join(ctx.userDataDir, 'vault-ssh'), log: ctx.log });
  // Do not disturb: while notifications are paused the orchestrator says nothing aloud (read at each line).
  const paused = () => notificationsPausedUntil(settings.get().agents.notifications) !== undefined;

  // Set below: the artifact store and the MCP server are created before the services they call into.
  const late: { localLanding?: LocalLandingService; agents?: AgentsService; retrieval?: ArtifactRetrievalService; videoExport?: ArtifactVideoExportService; starter?: AgentStarterService; reviewer?: ReviewerService; boardFollow?: BoardFollowService; cardChanges?: CardChangeService; verification?: VerificationService; autopilot?: AutopilotService; mainFix?: MainFixService; schedules?: ScheduleService; issueSync?: IssueSyncService; landedNotices?: LandedNoticeService; prewarmer?: WorktreePrewarmer; artifactAgents?: ArtifactAgentService; research?: ResearchService } = {};
  // What the orchestrator started, wrote to or follows: it hears every event of it (OrchestratorHeardService).
  const orchestratorHandedOff = new OrchestratorHandedOff({ kv: store.ui.kv, log: (m, d) => ctx.log.warn('[orchestrator]', m, d ?? '') });
  /** The boards an agent works on: its linked cards', its Autopilot card's (linked a moment after it starts), and the one it triages. */
  const orchestratorBoardsOf = (agentId: string): string[] => {
    const spec = late.agents?.supervisor.spec(agentId);
    return [
      ...(late.boardFollow?.cardsOf(agentId) ?? []).map((c) => c.boardId),
      ...(spec?.autopilot ? [spec.autopilot.boardId] : []),
      ...(spec?.boardTriage && spec.artifactId ? [spec.artifactId] : []),
    ];
  };
  // Worktree folders are deleted in a helper process (a big node_modules no longer stalls main's file
  // reads, artifact previews among them), after a move into `<userData>/worktree-trash` that frees the path at once.
  const treeDeleter = new TreeDeleter({
    ...(platform.forkTreeDelete ? { fork: platform.forkTreeDelete } : {}),
    trashDir: join(ctx.userDataDir, 'worktree-trash'),
    log: ctx.log,
    // A trashed folder that could not be deleted: retried by the cleanup queue (every 5 minutes and at the next start).
    onTrashFailed: (p, err) => {
      cleanup.schedule(p, undefined, { lastError: isLockedFileError(err) ? 'locked' : isRetryableDeleteError(err) ? 'denied' : 'other' });
    },
  });
  // Worktree folders a program kept us from deleting: retried in the folder-delete helper too.
  const cleanup = new CleanupQueue(ctx.userDataDir, { rm: (p) => treeDeleter.deleteInPlace(p, { retries: 0 }) });
  const worktrees = new WorktreeManager({ appDataDir: ctx.userDataDir, location: settings.get().agents.worktreeLocation, deleteTree: (p, o) => treeDeleter.deleteTree(p, o) });
  const previewDrafts = new PreviewDrafts();
  const artifacts = new ArtifactStore({
    db: store.database,
    appDataDir: ctx.userDataDir,
    projectPath: (id) => store.projects.pathOf(id),
    // Settings › Artifacts & claude.ai › Versions kept per artifact: read at every commit (ADR 0051).
    keepVersions: () => settings.get().artifacts.keepVersions,
    onChange: (id, info) => {
      // A new version (the user's own save or someone else's change) or a deleted artifact: the
      // preview drafts belonged to the version before (the open view sends them again while still unsaved).
      if (id && (info?.change === 'saved' || info?.change === 'deleted')) previewDrafts.clear(id);
      ctx.emit('artifacts.changed', id ? { id, ...info } : {});
      // Cards follow their agents: the agent → card index follows the boards.
      late.boardFollow?.artifactChanged(id, info);
      // Board changes reach the running agent: a card that reads differently from what its agent got.
      late.cardChanges?.boardChanged(id, info);
      late.localLanding?.noteCardsChanged();
      gateBatches.noteCardsChanged();
      // A board with Autopilot on changed (a card moved, approved, edited), or the list did.
      if (!id || late.autopilot?.watches(id)) late.autopilot?.poke();
      if (id && info?.change === 'deleted') late.autopilot?.forget(id);
      if (id && info?.change === 'deleted') late.issueSync?.forget(id);
      if (id && info?.change === 'deleted') orchestratorHandedOff.dropBoard(id);
    },
    // A person's card approvals (ADR 0037): pruned on every board change, added only by the user's path.
    approvals: store.boardApprovals,
    // A card links a repo design only of a trusted project (SEC-26, kanban-boards.md › Designs).
    trusted: (id) => store.projects.get(id)?.trusted === true,
  });
  ctx.roots.add(artifacts.root('app-data'), 'artifact');

  // Which agent of a session made a tool call (fed by the supervisor's events below).
  const toolUseOrigins = new ToolUseOrigins();
  const agentArtifacts = mcpArtifacts(artifacts, (id) => store.projects.get(id)?.trusted === true, {
    worktreeOf: (agentId) => late.agents?.supervisor.get(agentId)?.worktreePath,
    retrieval: () => late.retrieval,
    artifactOf: (agentId) => late.agents?.supervisor.spec(agentId)?.artifactId,
    videoExportOf: (agentId) => late.agents?.supervisor.spec(agentId)?.purpose === 'video-export',
    seesAll: (agentId) => late.agents?.supervisor.spec(agentId)?.kind === 'orchestrator',
    openProject: () => store.projects.list()[0]?.id,
    agentTitle: (agentId) => late.agents?.supervisor.get(agentId)?.title,
    onBoardChange: (ops) => {
      ctx.telemetry?.service.track('board_changed', { by: 'agent', area: boardOpsArea(ops), ops: countBucket(ops.length) });
      for (const action of boardDesignLinkActions(ops)) ctx.telemetry?.service.track('board_design_linked', { action, by: 'agent' });
    },
    boardPlanOf: (agentId) => late.agents?.supervisor.spec(agentId)?.boardPlan === true,
    onBoardPlanRefused: (reason) => ctx.telemetry?.service.track('board_plan_refused', { reason }),
    // A triage agent's round is main's own record (ArtifactAgentService), never the agent's word.
    boardTriageOf: (agentId) => (late.agents?.supervisor.spec(agentId)?.boardTriage === true ? (late.artifactAgents?.triageRoundOf(agentId) ?? { scope: 'approved', cardIds: [] }) : undefined),
    onBoardTriageRefused: (reason) => ctx.telemetry?.service.track('board_triage_refused', { reason }),
    fromSubagent: (agentId, toolUseId) => toolUseOrigins.fromSubagent(agentId, toolUseId),
    // The card the agent was started for (the board-follow index), newest link first. A reviewer is never
    // linked to a card itself: its proposals hang off the card of the builder it reviews (ADR 0034,
    // amendment 2026-12-02: a board write, never a repo write).
    proposalCardOf: (agentId) => {
      const reviewOf = late.agents?.supervisor.spec(agentId)?.reviewOf;
      const card = late.boardFollow?.cardsOf(reviewOf ?? agentId).at(-1);
      return card ? { ...card, by: reviewOf !== undefined ? 'reviewer' : 'builder' } : undefined;
    },
    onCardProposed: (by, outcome) => ctx.telemetry?.service.track('card_proposed', { by, outcome }),
    folders: store.artifactFolders,
    // An artifact agent's own artifact (it creates none today, ADR 0017), else the board of the card it was started for.
    parentArtifactOf: (agentId) => late.agents?.supervisor.spec(agentId)?.artifactId ?? late.boardFollow?.cardsOf(agentId).at(-1)?.boardId,
    onAgentFiled: (how, createdFolders) => {
      ctx.emit('artifacts.changed', { change: 'folders' });
      ctx.telemetry?.service.track('agent_artifact_filed', { how, made_folders: createdFolders > 0 });
    },
  });
  // A design's artifact agent captures pages of its own design (artifact_capture, ADR 0041 amendment
  // 2026-12-08): the artifact is the one in the agent's spec, never one the agent names.
  const ownDesignDeps: OwnDesignDeps = {
    artifactOf: (agentId) => late.agents?.supervisor.spec(agentId)?.artifactId,
    isPlanner: (agentId) => late.agents?.supervisor.spec(agentId)?.boardPlan === true,
    meta: (id) => {
      try {
        return artifacts.metaOf(id);
      } catch {
        return undefined;
      }
    },
    files: (id) => artifacts.files(id),
    previewUrl: (meta) => previewUrlOf(meta),
  };
  // Screenshots of the agent's running app (ADR 0041). No renderer in web mode: capture_page is not offered there.
  const capture = new PageCaptureService({
    appDataDir: ctx.userDataDir,
    ...(platform.capturePage ? { render: platform.capturePage } : {}),
    ...(platform.captureArtifactPage ? { renderArtifact: platform.captureArtifactPage, artifactPage: (agentId: string, page?: string) => ownDesignPageUrl(ownDesignDeps, agentId, page) } : {}),
    // Research agents open public pages (web_capture, ADR 0062): the desktop, or a web server with a sandboxed Chromium.
    ...(platform.capturePublicPage ? { renderWeb: platform.capturePublicPage, isResearch: (agentId: string) => late.agents?.supervisor.spec(agentId)?.purpose === 'research' } : {}),
    // Pruning never drops a screenshot the agent's current review shows.
    keep: (agentId) => late.agents?.supervisor.get(agentId)?.review?.evidence?.map((e) => e.id) ?? [],
    // The outcome only: never the URL, the caption or the image.
    track: (outcome, source) => void ctx.telemetry?.service.track('page_captured', { outcome, source }),
    log: ctx.log,
  });
  // The subagents of research agents read public pages word for word (web_read, ADR 0072). No browser, so in web mode too.
  const webRead = new WebReadService({
    isResearch: (agentId) => late.agents?.supervisor.spec(agentId)?.purpose === 'research',
    // The outcome only: never the URL, the host or the text.
    track: (outcome, how, kind) => void ctx.telemetry?.service.track('web_page_read', { outcome, how, kind }),
    ...(platform.forkPdf ? { forkPdf: platform.forkPdf } : {}),
    log: ctx.log,
  });
  // Review › Compare with design (ADR 0041 amendment): only designs linked on the agent's own card(s),
  // rendered like artifact_capture (same hidden window, the artifact's CSP).
  const designCompare = new DesignCompareService({
    cardsOf: (agentId) => {
      const own = late.agents?.supervisor.spec(agentId)?.autopilot;
      return [...(late.boardFollow?.cardsOf(agentId) ?? []), ...(own ? [{ boardId: own.boardId, cardId: own.cardId }] : [])];
    },
    readBoard: (boardId) => artifacts.readBoard(boardId).catch(() => undefined),
    meta: ownDesignDeps.meta,
    trusted: (id) => store.projects.get(id)?.trusted === true,
    files: (id) => artifacts.files(id),
    previewUrl: (meta) => previewUrlOf(meta),
    ...(platform.captureArtifactPage ? { render: platform.captureArtifactPage } : {}),
    log: ctx.log,
  });
  // Agents see their peers (ADR 0049): the other live branch agents of the caller's project and the files
  // they change. The card title is the Autopilot card's, else the first card the agent is linked to.
  const peers = new PeersService({
    agents: () => late.agents?.supervisor.list() ?? [],
    projectPath: (id) => store.projects.get(id)?.path,
    cardTitle: async (a) => {
      if (a.autopilot?.cardTitle) return a.autopilot.cardTitle;
      const ref = late.boardFollow?.cardsOf(a.id)[0];
      if (!ref) return undefined;
      const board = await artifacts.readBoard(ref.boardId).catch(() => undefined);
      return board?.board.cards.find((c) => c.id === ref.cardId)?.title;
    },
    // Counts only: never a path, a note, a title or an id.
    track: (props) => void ctx.telemetry?.service.track('peers_read', props),
    log: (m, d) => ctx.log.debug('[peers]', m, d ?? ''),
  });
  // Agents message each other (ADR 0049 amendment 2026-12-09): a capped note to a peer of the same project,
  // delivered mid-turn or held for an idle peer until its next message (never wakes it).
  const agentMessages = new AgentMessageService({
    peers,
    agent: (id) => late.agents?.supervisor.get(id),
    trusted: (id) => store.projects.get(id)?.trusted === true,
    sendOrHold: (id, msg) => {
      if (!late.agents) throw new Error('oIDE is still starting');
      return late.agents.supervisor.sendOrHold(id, msg);
    },
    recordNotice: (id, notice, text) => late.agents?.supervisor.recordNotice(id, notice, text),
    // The outcome and a refusal reason only: never the text, a title or an id.
    track: (props) => void ctx.telemetry?.service.track('agent_message_sent', props),
    log: (m, d) => ctx.log.debug('[agent-message]', m, d ?? ''),
  });
  // Voice approvals (ADR 0059 decision 8): the orchestrator's Allows go ahead only after a countdown the person can cancel.
  const confirmations = new ConfirmationService({
    emit: (e) => ctx.emit('orchestrator.event', e),
    // Voice out (ADR 0061): the countdown is spoken too, so the person hears what goes ahead.
    speak: (line) => void voiceOut.service.say(line, 'oide').catch(() => undefined),
    seconds: () => settings.get().orchestrator.confirmSeconds,
    bypass: () => settings.get().orchestrator.bypassApprovals,
    paused,
    hasWindow: () => ctx.hasWindow(),
    // The outcome and what it was for only: never the prompt, the label or an id.
    track: (props) => void ctx.telemetry?.service.track('orchestrator_confirmation', { ...props, via: 'countdown' }),
  });
  // Drive or background (ADR 0059): drive mode routes the window before each orchestrator command and pulses what
  // changed; after the person's own input it goes on in the background. The orchestrator service is made later (its notices and Stop).
  const orchestratorLate: { current?: OrchestratorService } = {};
  const driveWindow = new DriveWindow(ctx);
  const drive = new OrchestratorDriveService({
    settings: () => settings.get().orchestrator,
    show: (request) => {
      if (request.to !== 'agent') return driveWindow.show(request);
      // An agent opens in Focus, or an artifact conversation in its artifact's Agent panel; never the orchestrator.
      const a = late.agents?.supervisor.get(request.agentId);
      if (!a || late.agents?.supervisor.spec(request.agentId)?.kind === 'orchestrator') return false;
      return driveWindow.show({ to: 'agent', agentId: a.id, ...(a.artifactId && isArtifactConversation(a) ? { artifactId: a.artifactId } : {}) });
    },
    focus: () => driveWindow.focus(),
    emit: (e) => driveWindow.emit(e),
    hold: (onGone, asked) => driveWindow.hold(onGone, asked),
    release: () => driveWindow.release(),
    isDriven: (tab) => driveWindow.isDriven(tab),
    notify: (msg) => void orchestratorLate.current?.notify(msg),
    interrupt: async () => {
      // Drive mode's Stop (or Esc twice on its banner): stop speaking and end the running turn, as the panel's Stop.
      await orchestratorLate.current?.interruptTurn('button');
    },
    // The action only: never what it drove to.
    track: (props) => void ctx.telemetry?.service.track('orchestrator_drive', props),
  });
  const promptApprovals = new PromptApprovals({
    supervisor: {
      list: () => late.agents?.supervisor.list() ?? [],
      pendingPermissions: (id) => late.agents?.supervisor.pendingPermissions(id) ?? [],
      answerPermission: async (id, answer) => (await late.agents?.supervisor.answerPermission(id, answer)) ?? false,
    },
    confirmations,
  });
  // `cards_approve` (ADR 0037 amendment 2026-12-22): cards approved for the person, through the window's own router.
  const cardApprovals = new OrchestratorCardApprovals({
    turnFromPerson: () => orchestratorLate.current?.turnFromPerson() === true,
    readBoard: (id) => artifacts.readBoard(id),
    readVersion: (id, version) => artifacts.readVersion(id, version),
    dispatch: (request) => (ctx.invoke ? ctx.invoke(request) : Promise.resolve({ ok: false as const, error: { code: 'unavailable', message: 'oIDE is still starting. Try again in a moment.' } })),
    confirm: (label, spoken, signal) => confirmations.confirm({ for: 'command', label, spoken, ...(signal ? { signal } : {}) }),
    drive,
    // The outcome and how many cards only: never an id or a title.
    track: (props) => void ctx.telemetry?.service.track('orchestrator_cards_approve', props),
  });
  // The orchestrator's knowledge (ADR 0059): the bundled feature map and user guide, and a project's live state read
  // through the window's own commands (the readiness panel's, and its readinessStations).
  const isLiveOrchestrator = (agentId: string) => {
    const a = late.agents?.supervisor.get(agentId);
    return !!a && !a.archived && late.agents?.supervisor.spec(agentId)?.kind === 'orchestrator';
  };
  const orchestratorGuide = new OrchestratorGuideService({
    isOrchestrator: isLiveOrchestrator,
    dispatch: (request) => (ctx.invoke ? ctx.invoke(request) : Promise.resolve({ ok: false as const, error: { code: 'unavailable', message: 'oIDE is still starting. Try again in a moment.' } })),
  });
  // The orchestrator's plans (wiki orchestrator.md › Plans): kept across restarts, open steps checked against project_status.
  const orchestratorPlans = new OrchestratorPlansService({
    file: join(ctx.userDataDir, 'orchestrator', 'plans.json'),
    isOrchestrator: isLiveOrchestrator,
    status: (projectId) => orchestratorGuide.statusOf(projectId),
    emit: (plans) => ctx.emit('orchestrator.event', { kind: 'plans', plans }),
    // Counts only: never a title, a step or an id.
    track: (props) => void ctx.telemetry?.service.track('orchestrator_plan', props),
    log: (m, d) => ctx.log.warn('[orchestrator-plans]', m, d ?? ''),
  });
  // What the person asked the orchestrator to hold from now on (`wish_keep`), kept only in a turn their words started.
  const orchestratorWishes = new OrchestratorWishesService({
    file: join(ctx.userDataDir, 'orchestrator', 'wishes.json'),
    isOrchestrator: isLiveOrchestrator,
    turnFromPerson: () => orchestratorLate.current?.turnFromPerson() === true,
    // The outcome and how many there are only: never a wish.
    track: (props) => void ctx.telemetry?.service.track('orchestrator_wish', props),
    log: (m, d) => ctx.log.warn('[orchestrator-wishes]', m, d ?? ''),
  });
  // The person's topics (`topic_set`): which parts of the thread belong to each, never what was said.
  const orchestratorTopics = new OrchestratorTopicsService({
    file: join(ctx.userDataDir, 'orchestrator', 'topics.json'),
    isOrchestrator: isLiveOrchestrator,
    turnFromPerson: () => orchestratorLate.current?.turnFromPerson() === true,
    agents: () => store.agents.idsOfKind('orchestrator'),
    events: (agentId, opts) => store.events.list(agentId, opts),
    began: () => orchestratorLate.current?.topicBegan(),
    log: (m, d) => ctx.log.warn('[orchestrator-topics]', m, d ?? ''),
  });
  // The note a fresh orchestrator session starts from (wiki orchestrator.md › The handover note).
  const orchestratorHandover = new OrchestratorHandoverService({
    agents: () => store.agents.idsOfKind('orchestrator'),
    events: (agentId, opts) => store.events.list(agentId, opts),
    plans: () => orchestratorPlans.list(),
    handedOff: orchestratorHandedOff,
    summaries: () => late.agents?.supervisor.list() ?? [],
    wishes: () => orchestratorWishes.list(),
    topics: () => orchestratorTopics.recent(),
    kv: store.ui.kv,
    log: (m, d) => ctx.log.warn('[orchestrator]', m, d ?? ''),
  });
  const mcp = new OideMcpServer({
    appDataDir: ctx.userDataDir,
    artifacts: agentArtifacts,
    // Agents starting agents (ADR 0027); the service is created with the agents, below.
    agents: {
      canStart: (agentId) => late.starter?.canStart(agentId) ?? false,
      check: (c, request) => (late.starter ? late.starter.check(c, request) : Promise.reject(new Error('oIDE is still starting. Try again in a moment.'))),
      release: (c, request, outcome) => late.starter?.release(c, request, outcome),
      start: (c, request, approved) => (late.starter ? late.starter.start(c, request, approved) : Promise.reject(new Error('oIDE is still starting. Try again in a moment.'))),
      list: (c, request) => late.starter?.list(c, request) ?? { agents: [] },
    },
    // Reviewer agents (ADR 0034): main checks every call against the reviewer's `reviewOf`.
    reviews: {
      isReviewer: (agentId) => late.reviewer?.isReviewer(agentId) ?? false,
      diff: (c) => (late.reviewer ? late.reviewer.diff(c.agentId) : Promise.reject(new Error('oIDE is still starting. Try again in a moment.'))),
      submitVerdict: (c, input) => (late.reviewer ? late.reviewer.submitVerdict(c.agentId, input) : Promise.reject(new Error('oIDE is still starting. Try again in a moment.'))),
    },
    peers: {
      available: (c) => peers.available(c.agentId),
      list: (c, o) => peers.list(c.agentId, o),
    },
    messages: {
      available: (c) => agentMessages.available(c.agentId),
      send: (c, input) => agentMessages.send(c.agentId, input),
    },
    ...noVaultForPlannerSubagents(
      {
        vault: {
          available: (c) => vaultAsks.available(c),
          list: () => vaultAsks.list(),
          ask: (c, input, signal) => vaultAsks.ask(c, input, signal),
          fetch: (c, input, signal) => vaultFetches.fetch(c, input, signal),
        },
        vaultRun: vaultRuns,
        vaultSsh: vaultSshRuns,
      },
      {
        isPlanner,
        fromSubagent: (id, toolUseId) => toolUseOrigins.fromSubagent(id, toolUseId),
        isResearch: (id) => late.agents?.supervisor.spec(id)?.purpose === 'research',
        originOf: (id, toolUseId) => toolUseOrigins.originOf(id, toolUseId),
      },
    ),
    // Video export sessions (ADR 0052): the design of a video-export agent on the Wall (archived ones are not in
    // the supervisor), and its takes saved by the video export service.
    videoExport: {
      artifactOf: (agentId) => {
        const spec = late.agents?.supervisor.spec(agentId);
        return spec?.purpose === 'video-export' ? spec.artifactId : undefined;
      },
      finish: (c, id, result) => {
        const svc = late.videoExport;
        if (!svc) throw new Error('Video export is not available.');
        return svc.finish(c.agentId, id, result);
      },
    },
    // Research agents (ADR 0056): from the spec's purpose; the server refuses them cards, other artifacts and agents.
    research: {
      isResearch: (agentId) => late.agents?.supervisor.spec(agentId)?.purpose === 'research',
      // research_handoff (ADR 0056): ResearchService checks and starts; the server asks the person in between.
      handoff: {
        check: (c, request) => {
          if (!late.research) throw new Error('Handing research over is not available yet.');
          return late.research.handoffCheck(c.agentId, request);
        },
        release: (c, request, outcome) => late.research?.handoffRelease(c.agentId, request, outcome),
        start: (c, request, approved) => {
          if (!late.research) throw new Error('Handing research over is not available yet.');
          return late.research.handoff(c.agentId, request, approved);
        },
      },
    },
    webRead: {
      offered: (c) => webRead.mayRead(c.agentId),
      caller: (c, toolUseId) => toolUseOrigins.originOf(c.agentId, toolUseId),
      read: (c, input, signal) => webRead.read(c.agentId, input, signal),
      refused: (_c, input) => webRead.refused(input),
    },
    // A web server has no capture_page, and web_capture when it has a sandboxed Chromium (ADR 0062).
    ...(capture.available || capture.webAvailable
      ? {
          capture: {
            ...(capture.available ? { capture: (c: { agentId: string }, input: Parameters<typeof capture.capture>[1], signal?: AbortSignal) => capture.capture(c.agentId, input, signal) } : {}),
            checkEvidence: (c, evidence) => capture.checkEvidence(c.agentId, evidence),
            refused: () => capture.refused(),
            ...(capture.artifactsAvailable
              ? {
                  ownsDesign: (c: { agentId: string }) => ownDesign(ownDesignDeps, c.agentId) !== undefined,
                  captureArtifact: (c: { agentId: string }, input: { page?: string; width?: number; height?: number; fullPage?: boolean }, signal?: AbortSignal) => capture.captureArtifact(c.agentId, input, signal),
                  refusedArtifact: () => capture.refused('artifact'),
                }
              : {}),
            ...(capture.webAvailable
              ? {
                  research: (c: { agentId: string }) => capture.mayCaptureWeb(c.agentId),
                  captureWeb: (c: { agentId: string }, input: { url: string; width?: number; height?: number; fullPage?: boolean }, signal?: AbortSignal) => capture.captureWeb(c.agentId, input, signal),
                  webCaller: (c: { agentId: string }, toolUseId: string | undefined) => toolUseOrigins.originOf(c.agentId, toolUseId),
                  refusedWeb: () => capture.refused('web'),
                }
              : {}),
          },
        }
      : {}),
    // The orchestrator (ADR 0059): `ui_open` moves the window the user used last to what it names, after main checks the ids.
    orchestrator: {
      isOrchestrator: (agentId) => late.agents?.supervisor.spec(agentId)?.kind === 'orchestrator',
      uiOpen: (_c, input) =>
        uiOpen(
          {
            agent: (id) => {
              const s = late.agents?.supervisor.get(id);
              return s ? { kind: late.agents?.supervisor.spec(id)?.kind, artifactId: s.artifactId, purpose: s.purpose } : undefined;
            },
            artifactExists: (id) => {
              try {
                return Boolean(artifacts.metaOf(id));
              } catch {
                return false;
              }
            },
            boardHasProject: (id) => artifacts.metaOf(id).projectId !== undefined,
            boardCards: async (id) => (await artifacts.readBoard(id).catch(() => undefined))?.board.cards.map((c) => c.id),
            projectExists: (id) => store.projects.get(id) !== undefined,
            // A run to trace on the line: only whether it is there; its project and starter go back, never its title.
            autopilotRun: (id, range) => {
              const run = autopilotRuns(store, { range, startedBy: 'any' }).runs.find((r) => r.agentId === id);
              return run ? { projectId: run.projectId, startedBy: run.startedBy } : undefined;
            },
            // Background mode, or the person has the window: it stays.
            refuse: () => drive.open(drive.modeFor(input.mode)),
            show: (request) => driveWindow.show(request),
            // The target kind and outcome only: never an id.
            track: (target, outcome) => void ctx.telemetry?.service.track('orchestrator_ui_open', { target, outcome }),
          },
          input,
        ),
      setPresentation: (_c, mode) => drive.setPresentation(mode),
      // Voice approvals: the other agents' pending prompts, and answers to them through the countdown.
      listPrompts: () => promptApprovals.list(),
      answerPrompt: (_c, input, signal) => promptApprovals.answer(input, signal),
      approveCards: (_c, input, signal) => cardApprovals.approve(input, signal),
      // Voice out (ADR 0061): `say` queues a short spoken line behind the ones before it.
      say: (_c, input) => voiceOut.service.say(input.text),
    },
    // The orchestrator's agent tools (ADR 0059): start an artifact's conversation as from its Agent panel, write to any
    // live agent as the person (AgentsService.send: it wakes), read an agent's last messages, and follow work it did not start.
    orchestratorAgents: new OrchestratorAgentsService({
      agent: (id) => late.agents?.supervisor.get(id),
      spec: (id) => late.agents?.supervisor.spec(id),
      openProject: () => store.projects.list()[0]?.id,
      startArtifactAgent: (input) => (late.artifactAgents ? late.artifactAgents.start(input) : Promise.reject(new Error('oIDE is still starting. Try again in a moment.'))),
      send: (id, msg) => {
        if (!late.agents) throw new Error('oIDE is still starting. Try again in a moment.');
        return late.agents.send(id, msg);
      },
      events: (id, limit) => late.agents?.events(id, undefined, limit) ?? [],
      handedOff: (id) => orchestratorHandedOff.add(id),
      followed: orchestratorHandedOff,
      board: (id) => {
        try {
          const meta = artifacts.metaOf(id);
          return meta.kind === 'board' ? { title: meta.title } : undefined;
        } catch {
          return undefined;
        }
      },
      boardsOf: (id) => orchestratorBoardsOf(id),
      announces: () => (settings.get().orchestrator.announceEvents ? settings.get().orchestrator.announceScope : 'off'),
      // The tool, the outcome and the kind of target only: never the text, an id or a title.
      track: (props) => void ctx.telemetry?.service.track('orchestrator_agent_tool', props),
    }),
    // Parity with the person (ADR 0059): every IPC command through the window's own router (`ctx.invoke`), a command in
    // CONFIRM_COMMANDS only after the approval countdown.
    orchestratorCommands: new OrchestratorCommandsService({
      isOrchestrator: (agentId) => {
        const a = late.agents?.supervisor.get(agentId);
        return !!a && !a.archived && late.agents?.supervisor.spec(agentId)?.kind === 'orchestrator';
      },
      turnFromPerson: () => orchestratorLate.current?.turnFromPerson() === true,
      dispatch: (request) => (ctx.invoke ? ctx.invoke(request) : Promise.resolve({ ok: false as const, error: { code: 'unavailable', message: 'oIDE is still starting. Try again in a moment.' } })),
      bypass: () => settings.get().orchestrator.bypassApprovals,
      // With no window a dialog could wait unseen: the countdown then decides, as it always did.
      opensOwnDialog: async (command, input) => (await ctx.opensOwnDialog?.(command, input)) === true && ctx.hasWindow(),
      // The countdown's line would have been spoken: so is this one, but not while Bypass skips countdowns.
      asksInDialog: (label) => {
        if (!settings.get().orchestrator.bypassApprovals) void voiceOut.service.say(`${label}? Answer in the dialog.`, 'oide').catch(() => undefined);
      },
      dialogOpened: () => {
        const closed = orchestratorLate.current?.dialogOpened();
        return (ok) => {
          closed?.();
          void ctx.telemetry?.service.track('orchestrator_confirmation', { outcome: ok ? 'allowed' : 'cancelled', for: 'command', via: 'dialog' });
        };
      },
      confirm: (label, signal) => confirmations.confirm({ for: 'command', label, ...(signal ? { signal } : {}) }),
      nameOf: (target, id) => {
        if (target === 'artifact') return artifacts.metaOf(id).title;
        if (target === 'project') return store.projects.get(id)?.name;
        // An archived agent has left the supervisor; its row keeps the title.
        const archived = () => store.agents.get(id);
        return late.agents?.supervisor.get(id)?.title ?? archived()?.summary?.title ?? archived()?.title;
      },
      handedOff: (id) => orchestratorHandedOff.add(id),
      // The registered command name and the outcome only: never the input or output.
      track: (props) => void ctx.telemetry?.service.track('orchestrator_invoke', props),
      drive,
      saveDialog: () => platform.pickSavePath !== undefined,
      missingStations: (boardId) => orchestratorGuide.missingStations(boardId),
      // A boardApply batch that would approve a card waits for the countdown (ADR 0037): checked on the board as it is.
      board: async (id) => {
        const { board } = await artifacts.readBoard(id);
        const states = await artifacts.boardApprovals(id);
        return { board, approved: new Set(Object.keys(states).filter((c) => states[c]!.state === 'approved')) };
      },
    }),
    // The orchestrator's knowledge (ADR 0059): the bundled feature map and user guide, and a project's live state read
    // through the window's own commands (the readiness panel's, and its readinessStations).
    orchestratorGuide,
    // The orchestrator's plans: the plan it proposed for a task, kept in <userData>/orchestrator/plans.json.
    orchestratorPlans,
    // Earlier parts of the orchestrator's thread, read from the stored events of every orchestrator agent.
    orchestratorThread: new OrchestratorThreadService({
      isOrchestrator: isLiveOrchestrator,
      agents: () => store.agents.idsOfKind('orchestrator'),
      events: (agentId, opts) => store.events.list(agentId, opts),
      turnFromPerson: () => orchestratorLate.current?.turnFromPerson() === true,
      topicParts: (id) => orchestratorTopics.parts(id),
      // Which tool, how many lines and whether it stopped early only: never the words, a line or an id.
      track: (props) => void ctx.telemetry?.service.track('orchestrator_thread', props),
    }),
    // What the person asked to hold from now on, kept in <userData>/orchestrator/wishes.json.
    orchestratorWishes,
    // The person's topics, kept in <userData>/orchestrator/topics.json.
    orchestratorTopics,
    onArtifactUse: (u) => ctx.emit('artifacts.changed', u.artifactId && u.artifactId !== '*' ? { id: u.artifactId, change: 'used' } : {}),
    log: (m, d) => ctx.log.debug('[mcp]', m, d ?? ''),
    // SEC-11: secret-bearing custom stdio servers start through the launcher (needs an absolute node).
    ...(nodeForLauncher() ? { nodeBinary: nodeForLauncher()! } : {}),
  });
  // A failed bind (port in use, a firewall or security tool refusing loopback) must not stop the
  // app: retry, then start without it and tell the user. Agents cannot launch until it works.
  let mcpPort: number | undefined;
  for (let attempt = 1; attempt <= 3 && mcpPort === undefined; attempt++) {
    try {
      mcpPort = (await (opts.startMcp ? opts.startMcp(mcp) : mcp.start())).port;
    } catch (err) {
      ctx.log.warn('MCP server failed to start', { attempt, error: err });
      if (attempt < 3) await new Promise((r) => setTimeout(r, 200 * attempt));
      else notices.push({ level: 'error', message: `oIDE's MCP server could not start (${(err as Error).message}). Agents cannot be started until oIDE restarts. Check that no security tool blocks connections to 127.0.0.1.` });
    }
  }

  const cli = new CliService({ settings, kv: store.ui.kv, emit: ctx.emit, override: platform.cliPathOverride });
  const agy = new AgyCliService({ settings, emit: ctx.emit, override: platform.agyPathOverride, ...(opts.detectAgy ? { detect: opts.detectAgy } : {}) });
  const codex = new CodexCliService({ settings, emit: ctx.emit, override: platform.codexPathOverride, ...(opts.detectCodex ? { detect: opts.detectCodex } : {}) });
  const picked = new Set<string>();
  const pickedCli = new Set<string>();
  // gh: GitService (below) owns the GitHub CLI; read lazily.
  const projects = new ProjectsService({ ctx, store, platform, picked, gh: (): GhCli | undefined => git.gh });
  // How work lands (ADR 0038 amendment "One choice per project"): the switches from before become each open
  // project's landing mode once, so no project changes behaviour on upgrade. Local settings only.
  try {
    const migration = migrateLandingModes(settings.get(), projects.list().map((p) => p.id));
    if (migration) settings.update(migration);
  } catch (err) {
    ctx.log.warn('landing mode migration failed', (err as Error).message);
  }
  const accounts = new AccountsService({
    settings,
    kv: store.ui.kv,
    usage: store.usage,
    planUsage: store.planUsage,
    emit: ctx.emit,
    userDataDir: ctx.userDataDir,
    agentsOn: (id): number => late.agents?.supervisor.list().filter((a) => late.agents?.supervisor.spec(a.id)?.accountId === id).length ?? 0,
    onChange: () => {
      late.autopilot?.poke();
      late.schedules?.poke();
    },
  });
  // The holder scan spawns PowerShell / lsof: only in the app (not in plain-Node tests), unless injected.
  const findHolders = opts.findHolders ?? (platform.background ? findFolderHolders : undefined);
  // What main's tip needs installed; undefined is nothing, and a commit that cannot be read is an error, not nothing.
  const mainNeeds = async (projectId: string): Promise<string | undefined> => {
    const p = projects.require(projectId);
    const sha = await worktrees.baseCommit(p.path);
    if (!sha) throw new Error("The default branch's commit could not be read.");
    return setupKeyAt(p.path, sha, await settings.forProject(p.path, { trusted: true }));
  };
  // Warm worktrees: finished builders' worktrees kept, with their dependencies, for the project's next ones.
  const pool = new WorktreePool({
    kv: store.ui.kv,
    worktrees,
    settings: () => settings.get(),
    project: (id) => projects.get(id),
    afterPushes: (id, fn) => git.afterPushes(id, fn),
    drop: (projectPath, path, deleteBranch) => agents.deleteWorktreeFolder(projectPath, path, deleteBranch),
    // Made ready ahead of time: the same command, time limit and trust rule as an agent's setup.
    setup: async (projectId, path, signal) => {
      const p = projects.require(projectId);
      const effective = (projectPath: string) => settings.forProject(projectPath, { trusted: true });
      const key = await setupKeyAt(path, 'HEAD', await effective(p.path));
      const r = await runAgentSetup(
        { project: (id) => projects.get(id), effective, run: (dir, command, o) => worktrees.runSetup(dir, command, { ...o, signal }), log: ctx.log },
        { path, spec: { projectId, workIn: 'worktree-from-main' } },
      );
      return { ok: r.ok, ...(key ? { key } : {}) };
    },
    mainNeeds,
    track: (event, prewarmed) => ctx.telemetry?.service.track('worktree_pool', { event, ...(prewarmed !== undefined ? { prewarmed } : {}) }),
    onChange: (status) => {
      ctx.emit('git.readyWorktreesChanged', status);
      late.prewarmer?.poke();
    },
    log: ctx.log,
  });
  const agents = new AgentsService({ ctx, store, settings, modelKeys, worktrees, pool, mcp, projects, cli, agy, codex, accounts, platform, cleanup, ...(findHolders ? { findHolders } : {}), picked, mcpReady: () => mcpPort !== undefined, designRules: (id) => designRulesRef({ metaOf: (x) => artifacts.metaOf(x), project: (p) => projects.get(p) }, id), vaultRequestOpen: (id) => vaultAccess.isOpen(id), ...(opts.driver ? { driver: opts.driver } : {}), ...(opts.agyDriver ? { agyDriver: opts.agyDriver } : {}), ...(opts.codexDriver ? { codexDriver: opts.codexDriver } : {}) });
  const cleanupScheduler = new CleanupScheduler({
    queue: cleanup,
    afterRemove: async (e) => {
      if (e.projectPath && existsSync(e.projectPath)) await worktrees.prune(e.projectPath).catch(() => undefined);
    },
    onRemoved: (e) => {
      // A trashed folder's worktree was already gone for the person: no second "Finished removing".
      if (!treeDeleter.isTrash(e.path)) queueNotice(cleanupNotices.removed(e.path));
      ctx.telemetry?.service.track('worktree_delete_retried_ok', { attempts: countBucket(e.attempts), source: 'queue' });
    },
    // Every tick, after the queue: archived agents' worktrees (After 7 days comes without a restart; a failed or
    // interrupted delete is finished), then what a helper exit left in the worktree trash (queued folders skipped),
    // then orphaned worktree folders no agent owns (ADR 0055; at most once an hour per project).
    sweep: async () => {
      await git.sweepArchived(Date.now(), { dueOnly: true });
      await treeDeleter.sweepTrash((p) => cleanup.find(p) !== undefined);
      await orphans.sweep();
    },
    onGaveUp: (p) => queueNotice(cleanupNotices.gaveUp(p)),
    log: ctx.log,
  });
  const fileWatcher =
    platform.background && platform.forkWatcher && !opts.watch
      ? new WatcherProcess({
          fork: platform.forkWatcher,
          log: ctx.log,
          // Electron's `child-process-gone` leaves out a killed process, and web mode has no such event.
          onLost: (reason) => void ctx.telemetry?.service.error({ name: 'FileWatcherLost', message: reason, stack: '' }, { source: 'file-watcher', process: 'file-watcher', handled: true }),
        })
      : undefined;
  const git = new GitService({
    ctx,
    store,
    settings,
    worktrees,
    projects,
    agents: {
      // Internal lookups (worktree/project/status/branch fields, never sent to the renderer) skip the
      // contract repair `agents.list()` runs on every agent: the file watcher calls this per event.
      list: () => agents.supervisor.list(),
      get: (id) => agents.supervisor.get(id),
      setDiff: (id, d) => agents.supervisor.setDiff(id, d),
      setPr: (id, pr) => agents.supervisor.setPr(id, pr),
      // Merge conflicts handed back to the agent (git.askToResolve).
      setMergeConflict: (id, m) => agents.supervisor.setMergeConflict(id, m),
      // Keep branches current: "Conflicts with main".
      setBaseConflict: (id, c) => agents.supervisor.setBaseConflict(id, c),
      // Add/add conflicts oIDE resolved by keeping both sides (Review).
      setKeptBoth: (id, k) => agents.supervisor.setKeptBoth(id, k),
      // PR auto-fix: "Fixing CI" / "Fixing PR conflicts".
      setPrFix: (id, f) => agents.supervisor.setPrFix(id, f),
      // PR auto-fix could not send an Autopilot agent its PR's conflicts: why (Review).
      setPrFixHeld: (id, h) => agents.supervisor.setPrFixHeld(id, h),
      // It pushed its work to another branch's pull request (Review offers View pull request).
      setPushedTo: (id, p) => agents.supervisor.setPushedTo(id, p),
      archived: (id) => {
        try {
          return agents.getArchived(id);
        } catch {
          return undefined;
        }
      },
      unarchive: (id) => agents.unarchive(id),
      send: (id, msg, o) => agents.send(id, msg, o),
      resume: (id, o) => agents.resume(id, o),
    },
    ...(platform.isOnline ? { isOnline: platform.isOnline } : {}),
    // Landed work reaches working agents: a moved base goes to the landed notice (created with the agents, below).
    onBaseMoved: (move) => {
      void late.landedNotices?.baseMoved(move);
      // Work in the gate that lands on its own: the pre-flight looks again, and a branch that conflicts now stops its checks.
      late.verification?.noteBaseMoved(move);
      // Main's dependencies may have changed: ready worktrees are refreshed.
      late.prewarmer?.poke();
    },
    archiveMerged: async (id, o) => {
      const projectId = agents.supervisor.get(id)?.projectId;
      await agents.archiveAgent(id, { reason: 'merged', ...o });
      // Work merged into main (a PR merged on the forge, or a merge here): while main fails a check, look at
      // its tip at once (fetch first), so a fix ends Autopilot's hold without waiting for the next look.
      if (projectId && baseChecks.mainFailing(projectId)) void baseChecks.lookNow(projectId).catch((err: unknown) => ctx.log.debug('looking at main after a merge failed', (err as Error).message));
    },
    removeWorktreeOf: (id, o) => agents.removeWorktreeOf(id, o),
    readyWorktrees: (projectId) => pool.paths(projectId),
    watch: opts.watch ?? fileWatcher?.watch,
    background: platform.background,
    ...(opts.gh ? { gh: opts.gh } : {}),
  });
  // Orphaned worktree folders in oIDE's worktree roots (ADR 0055): folder only, never a branch, through the same
  // delete as an archive (the cleanup queue when it fails). Untrusted projects too: deleting a folder runs no code.
  const orphans = new OrphanSweep({
    leftovers: git.leftovers,
    projects: () => projects.list(),
    cleanup: () => settings.get().agents.cleanup,
    archivedKeeps: (agentId, path) => {
      const s = store.agents.get(agentId)?.summary;
      if (!s?.archived) return true;
      return !s.archived.worktreeRemoved && !!s.worktreePath && samePath(s.worktreePath, path);
    },
    inUse: (projectId, path) =>
      agents.supervisor.list().some((a) => !!a.worktreePath && samePath(a.worktreePath, path)) || pool.paths(projectId).some((r) => samePath(r, path)),
    queued: (path) => cleanup.find(path) !== undefined,
    deleteFolder: (projectPath, path) => agents.deleteWorktreeFolder(projectPath, path, false),
    prune: (projectPath) => worktrees.prune(projectPath),
    swept: (r) => ctx.telemetry?.service.track('worktree_orphans_swept', { removed: countBucket(r.removed.length), unregistered: countBucket(r.unregistered), failed: countBucket(r.failed) }),
    log: ctx.log,
  });
  // One CPU sampler for gate check runs and base runs (it compares counters between calls).
  const cpuLoad = opts.cpuLoad ?? cpuLoadSampler();
  // Gate batches (ADR 0050): several submissions checked once, together, on one stacked tree, in the project's own
  // batch worktree `<userData>/gate-batches/<projectId>` (no slot of its own: ChecksService holds one for the batch).
  // Never check the same tree twice (checked-trees.ts): passed answers of gate and landing batches, by tree.
  const checkedTrees = new CheckedTrees({
    kv: store.ui.kv,
    project: (id) => projects.get(id),
    setup: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).setup,
    installDependencies: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).installDependencies !== false,
    log: ctx.log,
  });
  const gateBatchChecks = new LandingChecksService({
    userDataDir: ctx.userDataDir,
    folder: 'gate-batches',
    deleteTree: (p, o) => treeDeleter.deleteTree(p, o),
    project: (id) => projects.get(id),
    checks: (projectId) => checks.forProject(projectId),
    setup: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).setup,
    installDependencies: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).installDependencies !== false,
    rerunFailed: () => settings.get().agents.verification.rerunFailedChecks,
    machine: { cpuLoad },
    trees: { store: checkedTrees, source: 'gate-batch' },
    log: ctx.log,
  });
  void gateBatchChecks.sweep(projects.list().map((p) => ({ id: p.id, path: p.path }))).catch((err: unknown) => ctx.log.warn('sweeping gate batch worktrees failed', (err as Error).message));
  const gateBatches = new GateBatchService({
    settings: () => settings.get(),
    kv: store.ui.kv,
    agent: (id) => agents.supervisor.get(id),
    agents: () => agents.supervisor.list(),
    // What is coming, on the whole computer: every board with Autopilot on, and the agent slots taken (Max running).
    autopilot: () => late.autopilot?.current(),
    agentsRunning: () => agents.supervisor.runningCount(),
    list: (projectId) => checks.forProject(projectId),
    check: (projectId, sha, signal, o) => gateBatchChecks.check(projectId, sha, signal, o),
    supported: (projectId) => git.canBatch(projectId),
    // What the work lands on: the landing target with Merge into main (pushed: the remote's), else the base branch.
    target: (projectId, base) => {
      const s = settings.get();
      const push = landingModeOf(s, projectId) === 'merge_main' && s.agents.landing.localMerge[projectId]?.push === true;
      return git.landingHead(projectId, base, push);
    },
    stack: (id, o) => git.stackForBatch(id, o),
    // The fingerprint ChecksService keeps on a run and compares in `changed` (the worktree's tree id).
    fingerprint: async (id) => {
      const p = agents.supervisor.get(id)?.worktreePath;
      return p && existsSync(p) ? worktreeFingerprint(p) : undefined;
    },
    needsPerson: async (id) => {
      const s = agents.supervisor.get(id);
      return s ? humanPaths.verdictFor(s) : true;
    },
    fixesMain: (id) => MainFixService.isFixer(agents.supervisor.spec(id)),
    cardClosed: async (id) => (await git.landing?.cardClosed?.(id)) ?? false,
    // A failed batch: main first (the hold applies as for any base comparison), then the members one half at a time.
    compareMain: async (projectId, baseRef, sha, checkIds) => {
      const r = await baseChecks.compare({ projectId, baseRef, sha, checkIds });
      return r && Object.keys(r.results).filter((k) => r.results[k] === 'failing');
    },
    changedFiles: (id) => git.changedFilesOf(id),
    comment: (id, text) => {
      const s = agents.supervisor.get(id);
      if (s && git.landing?.commentOnCard) void git.landing.commentOnCard(s, text).catch((err: unknown) => ctx.log.warn('could not comment on the board card', (err as Error).message));
    },
    // Does batching pay off: telemetry (buckets only) and Usage › Flow (runs per submission, failed batches).
    ended: (e) => {
      void ctx.telemetry?.service.track('gate_batch', { outcome: e.outcome, size: countBucket(e.size), runs: countBucket(e.runs), check_ms: durationBucket(e.checkMs), held_ms: durationBucket(e.heldMs) });
      if (e.size >= 2 && e.agentId) agents.noteFlow(e.agentId, 'gate_batch', { gateBatch: { size: Math.min(1000, e.size), runs: Math.min(10_000, e.runs), outcome: e.outcome } });
    },
    log: ctx.log,
  });
  const checks = new ChecksService({
    userDataDir: ctx.userDataDir,
    kv: store.ui.kv,
    settings,
    projects,
    agents: {
      get: (id) => agents.supervisor.get(id),
      setChecksRun: (id, run) => agents.supervisor.setChecksRun(id, run),
    },
    track: (props) => ctx.telemetry?.service.track('checks_run', props),
    // Usage › Flow: flaky checks per week, so a project sees its suite getting worse.
    onFlaky: (id, count) => agents.noteFlow(id, 'checks_flaky', { value: count }),
    // Usage › Flow: submit → the gate's checks done, next to the landing time.
    onGateChecksDone: (id) => agents.noteFlow(id, 'checks_done'),
    // The list changed while runs wait: one notice per project to accept it, and working builders get the new list.
    onAcceptNeeded: (projectId, id) => late.verification?.checksWaitForAccept(projectId, id),
    tellBuilder: (id, list) => void agents.supervisor.sendOrHold(id, { kind: 'oide-notice', notice: 'checks', checks: list.slice(0, 20).map((c) => ({ name: c.name.slice(0, 100), command: c.command.slice(0, 1000) })) }),
    trackList: (props) => ctx.telemetry?.service.track('checks_list_changed', props),
    // Overloaded machine: gate runs wait for the CPU, and one run at a time while agents are busy.
    machine: {
      cpuLoad,
      workingAgents: () => agents.supervisor.list().filter((a) => a.status === 'running' || a.status === 'starting').length,
    },
    batches: gateBatches,
    // The landing queue's re-check with main merged in (the whole queue waits on it) and a Fix main agent's runs go first.
    goesFirst: (id) => late.localLanding?.rechecking(id) === true || MainFixService.isFixer(agents.supervisor.spec(id)),
    // A gate run on a tree a batch already passed (the landing queue's recheck with main merged in); never a main fixer.
    passedBefore: async (e) => (MainFixService.isFixer(agents.supervisor.spec(e.agentId)) ? undefined : checkedTrees.find(e.projectId, e.tree, e.checks)),
    // Fix rounds rerun only the failed checks unless the setup, a lockfile or the history changed (checks-carry.ts).
    carry: { head: (cwd) => headOf(cwd), wholeListWhy: (cwd, from, now) => wholeListWhy(cwd, from, now), deltaSince: (cwd, from, now) => deltaSince(cwd, from, now) },
    // Before a queued gate run takes a slot: the gate's pre-flight looks again when main moved since its pass looked.
    beforeStart: (id) => late.verification?.beforeChecksStart(id),
    log: ctx.log,
  });
  agents.checks = checks;
  // Not caused by this branch (verification.md): failed gate checks run once on the branch's base, one base
  // run at a time, cached per base commit. What main fails holds Autopilot's starts for that project.
  const baseChecks = new BaseChecksService({
    userDataDir: ctx.userDataDir,
    deleteTree: (p, o) => treeDeleter.deleteTree(p, o),
    project: (id) => projects.get(id),
    checks: (projectId) => checks.forProject(projectId),
    setup: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).setup,
    // No `.oide/setup`: the base worktree's lockfile install runs instead, unless the project turned it off.
    installDependencies: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).installDependencies,
    // Base commands wait for the CPU like gate check runs (a run cut short by load says nothing about main).
    machine: { cpuLoad },
    // A failed check with `rerunFiles` runs its failing test files once more, as gate and landing checks do.
    rerunFailed: () => settings.get().agents.verification.rerunFailedChecks,
    // A hold that starts or ends: Autopilot evaluates at once (the next approved card starts, no restart), and
    // Fix main on its own adds its fixer card (or ends the fixer).
    onMainChanged: (projectId) => {
      late.autopilot?.poke();
      void late.mainFix?.mainChanged(projectId);
    },
    // While a project holds: only its default branch, every HOLD_LOOK_MS, also with the background fetch off.
    fetchMain: (projectId, branch) => git.fetchBranch(projectId, branch),
    onHold: (e) => ctx.telemetry?.service.track('autopilot_main_hold', e.kind === 'started' ? { kind: 'started' } : { kind: 'ended', outcome: e.why }),
    // Main's tip already passes what failed on an agent's older base: bring its `base-failing` work back now
    // (merge main in and gate again, as when main moves), not only once main moves again.
    onTipPasses: (projectId, baseSha) => {
      for (const a of agents.supervisor.list()) {
        const v = a.verification;
        if (a.projectId !== projectId || v?.state !== 'base-failing' || v.base?.sha !== baseSha) continue;
        void git.retryGateFailed(a.id).catch((err: unknown) => ctx.log.debug('could not bring base-failing work back', { agent: a.id, error: (err as Error).message }));
      }
    },
    log: ctx.log,
  });
  // Throwaway base worktrees a quit or a crash left behind.
  void baseChecks.sweep(projects.list().map((p) => ({ id: p.id, path: p.path }))).catch((err: unknown) => ctx.log.warn('sweeping base worktrees failed', (err as Error).message));
  // A landing batch's checks (ADR 0038, Batches): once on the commit main would end at, in oIDE's own landing worktree.
  const landingChecks = new LandingChecksService({
    userDataDir: ctx.userDataDir,
    deleteTree: (p, o) => treeDeleter.deleteTree(p, o),
    project: (id) => projects.get(id),
    checks: (projectId) => checks.forProject(projectId),
    setup: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).setup,
    installDependencies: async (projectPath) => (await settings.forProject(projectPath, { trusted: true })).installDependencies !== false,
    slot: (signal) => checks.takeSlot(signal),
    rerunFailed: () => settings.get().agents.verification.rerunFailedChecks,
    machine: { cpuLoad },
    trees: { store: checkedTrees, source: 'landing-batch' },
    log: ctx.log,
  });
  void landingChecks.sweep(projects.list().map((p) => ({ id: p.id, path: p.path }))).catch((err: unknown) => ctx.log.warn('sweeping landing worktrees failed', (err as Error).message));
  const extensions = new ExtensionsService({
    ctx,
    store,
    secrets,
    mcpTokens,
    serversChanged: () => agents.supervisor.keysChanged(),
    platform,
    projects,
    agents: { list: () => agents.list(), send: (id, text) => agents.send(id, { kind: 'text', text }) },
    readArtifact: async (id) => {
      const { meta, content } = await artifacts.read(id);
      return { id: meta.id, title: meta.title, kind: meta.kind, content, version: meta.version, ...(meta.projectId ? { projectId: meta.projectId } : {}) };
    },
  });
  agents.extensions = extensions;
  git.onCheckoutChange((path, projectId, paths) => extensions.checkoutChanged(path, projectId, paths));
  projects.onRemoved((p) => extensions.statuses.projectRemoved(p.id));
  late.agents = agents;
  // Files editor language servers: from extensions that are on for the project, trusted projects only.
  const lsp = new LanguageServerService({
    checkout: (root) => {
      for (const p of projects.list()) if (samePath(p.path, root)) return { projectId: p.id, trusted: p.trusted };
      for (const a of agents.supervisor.list()) {
        if (!a.worktreePath || !samePath(a.worktreePath, root)) continue;
        const p = projects.get(a.projectId);
        return p ? { projectId: p.id, trusted: p.trusted } : undefined;
      }
      return undefined;
    },
    servers: async (projectId) => {
      const on = await extensions.registry.enabledFor(projectId);
      return on.flatMap((rec) => {
        const loaded = extensions.registry.resolved(rec.id);
        // A language server is a process: only extensions that declare `capabilities.spawn` (shown
        // in the install consent) may start one; the others' languages are ignored.
        if (!loaded?.languages.length) return [];
        if (!loaded.manifest.oide.capabilities.spawn) {
          ctx.log.warn(`[lsp] ${rec.name} contributes languages without capabilities.spawn; not starting them`);
          return [];
        }
        return loaded.languages.map(
          (l): LanguageServerDef => ({
            key: `${rec.id}:${l.id}`,
            language: l.id,
            extensions: l.extensions,
            command: l.command,
            args: l.args,
            name: l.name ?? l.id,
            extension: rec.displayName || rec.name,
            install: l.install,
            initializationOptions: l.initializationOptions,
            builtin: rec.source === 'builtin',
          }),
        );
      });
    },
    bundled: (command) => bundledServerScript(command, platform.languageServerDirs ?? []),
    bundledInitOptions: (command) => bundledInitializationOptions(command, platform.languageServerDirs ?? []),
    emitDiagnostics: (e) => void ctx.emit('lsp.diagnostics', e),
    emitState: (e) => void ctx.emit('lsp.state', e),
    log: ctx.log,
    appVersion: ctx.appVersion,
    platform: ctx.platform,
    onOutcome: (def, outcome) => void ctx.telemetry?.service.track('language_server_started', { language: lspLanguageBucket(def), outcome }),
  });
  agents.releaseFolder = (path) => lsp.stopUnder(path);
  extensions.registry.onChange(() => void lsp.recheck());
  // What Spawn starts with for this project: its default mode (no bypass unless allowed), preset and, for Claude
  // Code, the "Default for new agents" account (`accountId`, none for the default account or a custom lead).
  // Autopilot, agent-starter and the reviewer pick their own account and ignore `accountId`.
  const agentDefaults = async (projectId: string, provider: AgentProvider = 'claude'): Promise<{ mode: PermissionMode; strategy: ModelStrategy; accountId?: string }> => {
    const p = projects.require(projectId);
    const eff = await settings.forProject(p.path, { trusted: p.trusted });
    if (provider === 'antigravity') {
      // Settings › Antigravity (ADR 0030): its own default mode and model (`default` = agy's own choice).
      const ag = eff.settings.antigravity;
      // The project's own default mode (`.oide/config.json`, trusted only) wins, as for Claude Code.
      const wanted = (p.trusted ? eff.config.defaultMode : undefined) ?? ag.defaultMode;
      const agMode = wanted === 'bypassPermissions' && !ag.allowBypass ? 'auto' : wanted;
      return { mode: agMode, strategy: { kind: 'single', lead: { model: ag.defaultModel ?? AGY_DEFAULT_MODEL } } };
    }
    if (provider === 'codex') {
      // Settings › Codex (ADR 0040): its own default mode and model (`default` = Codex's own choice).
      const cx = eff.settings.codex;
      const wanted = (p.trusted ? eff.config.defaultMode : undefined) ?? cx.defaultMode;
      // Without Allow Bypass, Edit automatically: Auto would let Codex skip oIDE's checks (ADR 0040).
      const cxMode = wanted === 'bypassPermissions' && !cx.allowBypass ? 'acceptEdits' : wanted;
      return { mode: cxMode, strategy: { kind: 'single', lead: { model: cx.defaultModel ?? CODEX_DEFAULT_MODEL } } };
    }
    const mode = eff.settings.claude.defaultMode === 'bypassPermissions' && !eff.settings.claude.allowBypass ? 'auto' : eff.settings.claude.defaultMode;
    // Bare family aliases follow Settings › Models › Model versions, as Spawn's applyVersions does.
    const pinned = resolveStrategy(settings.strategyFor(eff.settings.models.defaultPresetId), eff.settings.models.versions);
    const accountId = newAgentAccountId(settings.get().accounts, provider, pinned.lead.model);
    return { mode, strategy: pinned, ...(accountId ? { accountId } : {}) };
  };
  const artifactAgents = new ArtifactAgentService({
    metaOf: (id) => artifacts.metaOf(id),
    agents: () => agents.list(),
    spawn: (spec) => agents.spawn(spec, { artifactAgent: true }),
    hasProject: (id) => !!projects.get(id),
    defaults: agentDefaults,
    trusted: (id) => store.projects.get(id)?.trusted === true,
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    plan: {
      readBoard: (id) => artifacts.readBoard(id),
      projectPath: (id) => projects.get(id)?.path,
      designCards: (id) => artifacts.cardsLinking(id),
      designs: {
        metaOf: (id) => artifacts.metaOf(id),
        versions: (id) => artifacts.versions(id),
        files: (id, v) => artifacts.files(id, v),
        readFile: (id, path, v) => artifacts.readFile(id, path, v),
      },
      kv: { get: (key) => store.ui.kv.get(key), set: (key, value) => store.ui.kv.set(key, value) },
      writeScratch: (agentId, name, text) => agents.writeArtifactAgentFile(agentId, name, text),
    },
    // Autopilot triage (ADR 0057): the only path that starts a triage agent, and main's messages to it.
    triage: {
      spawn: (spec) => agents.spawn(spec, { artifactAgent: true, boardTriage: true }),
      send: (agentId, text) => agents.send(agentId, { kind: 'text', text }),
    },
    // A research record's conversations are research agents (ADR 0056).
    research: { spawn: (spec) => agents.spawn(spec, { artifactAgent: true, research: true }) },
    repo: {
      projectPath: (id) => projects.get(id)?.path,
      dirOf: (id) => artifacts.dirOf(id),
      git: {
        status: (cwd, paths) => gitStatus(cwd, { paths }),
        commit: (cwd, opts) => gitCommit(cwd, opts),
        ignoredFiles: async (cwd, folder) => {
          const out = await new Git({ cwd }).out(['--literal-pathspecs', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', folder], {
            env: { GIT_OPTIONAL_LOCKS: '0' },
          });
          return out.split('\0').filter(Boolean).length;
        },
      },
      lock: (id, fn) => artifacts.whileLocked(id, fn),
      changed: (projectId) => git.changed(projectId),
    },
  });
  // Research with an agent (ADR 0056): the only path that creates a research record and starts its first agent.
  const research = new ResearchService({
    project: (id) => projects.get(id),
    metaOf: (id) => artifacts.metaOf(id),
    folders: {
      exists: (id) => !!store.artifactFolders.get(id),
      folderOf: (id) => store.artifactFolders.folderOf(id),
      place: (id, folderId) => store.artifactFolders.place([id], folderId),
    },
    create: (input) => artifacts.create(input),
    delete: (id) => artifacts.delete(id),
    defaults: (projectId) => agentDefaults(projectId),
    spawn: (spec) => agents.spawn(spec, { artifactAgent: true, research: true }),
    // The research agent's hand-over (research.md › Hand-over by the agent): the planning agent, or a new design or doc and its agent.
    handoff: {
      recordOf: (agentId) => {
        const spec = late.agents?.supervisor.spec(agentId);
        return spec?.purpose === 'research' ? spec.artifactId : undefined;
      },
      boards: (projectId) => artifacts.list({ projectId, kind: 'board' }),
      assertRoom: (artifactId) => assertArtifactConversationRoom(liveArtifactAgents(agents.list(), artifactId)),
      plan: (input) => artifactAgents.plan(input),
      startAgent: (input) => artifactAgents.start(input),
      create: (input) => artifacts.create(input),
    },
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: (m, err) => ctx.log.warn(`[research] ${m}`, err),
  });
  late.research = research;
  agents.researchHandoff = () => true;
  late.artifactAgents = artifactAgents;
  const agentStarter = new AgentStarterService({
    settings: () => settings.get(),
    agent: (id) => agents.supervisor.get(id),
    spec: (id) => agents.supervisor.spec(id),
    agents: () => agents.list(),
    spawn: (spec) => agents.spawn(spec, { byAgent: true }),
    hasProject: (id) => !!projects.get(id),
    orchestratorProject: (boardId) => {
      let own: string | undefined;
      try {
        own = boardId === undefined ? undefined : artifacts.metaOf(boardId).projectId;
      } catch {
        // No such board: `cards.check` says so.
      }
      return own && projects.get(own) ? own : projects.list()[0]?.id;
    },
    defaults: agentDefaults,
    agyModels: () => agy.current().models?.map((m) => m.id),
    codexModels: () => codex.current().models?.map((m) => m.id),
    pinModel: async (projectId, model) => {
      const p = projects.require(projectId);
      return resolveModel(model, (await settings.forProject(p.path, { trusted: p.trusted })).settings.models.versions);
    },
    // What Spawn preselects: the techniques marked on by default, in Settings order.
    defaultTechniques: async (projectId) => {
      const p = projects.require(projectId);
      return (await settings.forProject(p.path, { trusted: p.trusted })).techniques.filter((t) => t.enabledByDefault).map((t) => t.id);
    },
    isRetrievalAgent: (id) => late.retrieval?.isRetrievalAgent(id) ?? false,
    artifactKind: (id) => {
      try {
        return artifacts.metaOf(id).kind;
      } catch {
        return undefined;
      }
    },
    cards: {
      check: async (c, boardId, cardId) => {
        // An artifact agent changes only its own artifact, so it links agents only to its own board's cards.
        const own = agents.supervisor.spec(c.agentId)?.artifactId;
        if (own !== undefined && own !== boardId) throw new Error(`You are the artifact agent of ${own}: you can link agents only to cards of that board, not of ${boardId}.`);
        // The same visibility rules as board_read (SEC-26).
        const { board } = await agentArtifacts.readBoard!(c, boardId);
        if (!board.cards.some((card) => card.id === cardId)) throw new Error(`Card ${cardId} is not on that board. Read the board again with board_read.`);
      },
      link: async (c, boardId, cardId, agentId) => {
        const name = agents.supervisor.get(c.agentId)?.title;
        // Flow: read the card's approval before the board changes (a change can drop it, ADR 0037); only one that still holds counts.
        const ap = (await artifacts.boardApprovals(boardId).catch(() => ({}) as Awaited<ReturnType<typeof artifacts.boardApprovals>>))[cardId];
        const approvedAt = ap?.state === 'approved' ? ap.at : undefined;
        await artifacts.updateBoard(boardId, [{ op: 'link_agent', cardId, agentId }], { author: `agent:${c.agentId}`, ...(name ? { authorName: name } : {}) });
        agents.noteCardStarted(agentId, boardId, cardId, approvedAt);
      },
    },
    handedOff: (id) => orchestratorHandedOff.add(id),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  late.starter = agentStarter;
  agents.canStartAgents = (id) => agentStarter.canStart(id);
  agents.capturePages = () => capture.available;
  agents.webCapture = () => capture.webAvailable;
  agents.hasVault = hasVault;
  agents.sshAgent = (spec, id, cwd) => vaultSockets.open(spec, id, cwd);
  // The builder's contract names the designs on its card (ADR 0041 amendment "Review compares with the design").
  agents.linkedDesigns = (spec, agentId) => designCompare.forBuilder(agentId, spec);
  // At most EVIDENCE_LIMITS.perTurn captures per agent turn: the count starts again when a turn ends
  // (its top-level result) or its process ends (Stop, Pause, a crash). Not on user text: the CLI writes
  // some itself mid-turn (auto-compaction, interrupts).
  agents.supervisor.on('event', (e) => {
    if ((e.type === 'result' && !e.parentToolUseId) || e.type === 'exit') {
      capture.endTurn(e.agentId);
      webRead.endTurn(e.agentId);
    }
  });
  agents.supervisor.on('removed', (id) => (capture.forget(id), webRead.endTurn(id)));
  agents.supervisor.on('archived', (s) => (capture.forget(s.id), webRead.endTurn(s.id)));
  // Which of an agent's tool calls its subagents made: a planner's subagents may not change the board.
  agents.supervisor.on('event', (e) => toolUseOrigins.observe(e));
  agents.supervisor.on('removed', (id) => toolUseOrigins.forget(id));
  agents.supervisor.on('archived', (s) => toolUseOrigins.forget(s.id));
  // Overlap heads-up: a running agent hears once, mid-turn, when another agent of its project starts
  // changing the same files (Settings › Agents › Tell agents when they change the same files).
  const overlapNotices = new OverlapNoticeService({
    peers,
    agents: () => agents.supervisor.list(),
    agent: (id) => agents.supervisor.get(id),
    trusted: (id) => projects.get(id)?.trusted === true,
    enabled: () => settings.get().agents.collaboration.overlapNotices,
    send: (id, msg) => agents.supervisor.send(id, msg),
    // The bucketed file count only: never a path, a title or an id.
    track: (props) => void ctx.telemetry?.service.track('overlap_notice_sent', props),
    log: (m, d) => ctx.log.debug('[overlap]', m, d ?? ''),
  });
  agents.supervisor.on('event', (e) => overlapNotices.observe(e));
  agents.supervisor.on('removed', (id) => overlapNotices.forget(id));
  agents.supervisor.on('archived', (s) => overlapNotices.forget(s.id));
  agents.supervisor.on('removed', (id) => agentMessages.forget(id));
  agents.supervisor.on('archived', (s) => agentMessages.forget(s.id));
  // Before its access ends: always access does not end with the agent, but its commands and web requests do.
  agents.supervisor.on('removed', (id) => vaultRuns.agentGone(id));
  agents.supervisor.on('archived', (s) => vaultRuns.agentGone(s.id));
  agents.supervisor.on('removed', (id) => vaultSshRuns.agentGone(id));
  agents.supervisor.on('archived', (s) => vaultSshRuns.agentGone(s.id));
  agents.supervisor.on('removed', (id) => vaultFetches.agentGone(id));
  agents.supervisor.on('archived', (s) => vaultFetches.agentGone(s.id));
  agents.supervisor.on('removed', (id) => (vaultAccess.agentRemoved(id), vaultAsks.agentGone(id)));
  agents.supervisor.on('archived', (s) => (vaultAccess.agentArchived(s.id), vaultAsks.agentGone(s.id)));
  agents.supervisor.on('summary', (s) => vaultAsks.agentChanged(s.id));
  agents.supervisor.on('removed', (id) => void vaultSockets.close(id));
  agents.supervisor.on('archived', (s) => void vaultSockets.close(s.id));
  // The cloud realtime voice (set once voice in is made, below): while it is connected it says the orchestrator's
  // replies and `say` lines in its own words, so local voice stays quiet.
  const realtimeVoice: { current?: VoiceInSetup['realtime'] } = {};
  // Voice setup (made once both voice services are, below): each model status change moves its one progress line.
  const voiceSetupLate: { current?: VoiceSetupService } = {};
  // Voice out (ADR 0061): the orchestrator's `say` lines and turn replies, spoken with Kokoro in the voice helper; the
  // audio goes to the window the person used last.
  const voiceAvailable = voiceAvailability();
  const voiceSettings = () => settings.get().orchestrator;
  const voiceOut = createVoiceOut({
    userDataDir: ctx.userDataDir,
    settings: voiceSettings,
    ...(platform.forkTts ? { forkTts: platform.forkTts } : {}),
    available: voiceAvailable.out,
    paused,
    ...(platform.fetch ? { fetch: platform.fetch } : {}),
    emit: (e) => {
      // Web mode: every tab hears a stop (the one that plays may no longer be the one used last) and the model's state.
      const everyTab = !!ctx.activeTab && (e.kind === 'stop' || e.kind === 'model');
      (everyTab ? ctx.emit : (ctx.emitActive ?? ctx.emit))('voiceOut.event', e);
      if (e.kind === 'model') voiceSetupLate.current?.modelChanged();
    },
    ...(ctx.activeTab ? { activeTab: ctx.activeTab } : {}),
    // Where a line came from, how it ended and a latency bucket; how speech was stopped: never text or audio.
    trackLine: (props) => void ctx.telemetry?.service.track('voice_out_line', props),
    trackStop: (props) => void ctx.telemetry?.service.track('voice_out_stopped', props),
    trackDownload: (outcome, source) => void ctx.telemetry?.service.track('voice_out_model_download', { outcome, source }),
    log: (m, d) => ctx.log.warn('[voice-out]', m, d ?? ''),
    relay: (text) => realtimeVoice.current?.relay(text) ?? false,
  });
  // The orchestrator (ADR 0059): one long-lived conversation main owns, filed under a reserved row of its own, no project.
  const heardLate: { current?: OrchestratorHeardService } = {};
  const orchestrator = new OrchestratorService({
    supervisor: agents.supervisor,
    spawn: (spec) => agents.spawnOrchestrator(spec),
    settings: () => settings.get(),
    turnOn: () => void settings.update({ orchestrator: { enabled: true } }),
    homeProject: () => store.projects.orchestratorHome(agents.orchestratorRoot).id,
    cliFound: (provider) => (provider === 'codex' ? codex : provider === 'antigravity' ? agy : cli).current().found,
    windowFor: (from) => windowFor(ctx, from),
    emit: (e) => ctx.emit('orchestrator.event', e.kind === 'reply' && e.speak && realtimeVoice.current?.relay(e.text) ? { ...e, speak: false } : e),
    track: (name, props) => void ctx.telemetry?.service.track(name, props as never),
    log: (m, d) => ctx.log.warn('[orchestrator]', m, d ?? ''),
    confirmations,
    // What changed since its last message (Autopilot, the line's settings) goes before the person's next words.
    liveState: new OrchestratorLiveState({
      kv: store.ui.kv,
      settings: () => settings.get(),
      autopilot: () => late.autopilot?.switches(),
      board: (id) => artifacts.metaOf(id),
      projectName: (id) => store.projects.get(id)?.name,
      log: (m, d) => ctx.log.warn('[orchestrator]', m, d ?? ''),
    }),
    // The routine events it was not woken for go there too (made below).
    keptEvents: () => heardLate.current?.kept(),
    // Its session is renewed when its context is large or cold: the note goes first, and held notices go out after it.
    handover: orchestratorHandover,
    ready: () => heardLate.current?.orchestratorChanged(),
    ...(platform.orchestratorRenewal ? { renewal: platform.orchestratorRenewal } : {}),
    // Whether a cloud realtime voice key is stored (Settings › Orchestrator); never the key.
    realtimeKeys: () => ({ 'openai-realtime': secrets.has(secretKeys.realtimeVoice('openai-realtime')), 'gemini-live': secrets.has(secretKeys.realtimeVoice('gemini-live')) }),
    drive,
    voice: voiceOut.service,
    clearResults: () => mcp.clearResults(),
  });
  orchestratorLate.current = orchestrator;
  // Bypass all permissions takes effect at once, also on what already waits and on its running session.
  settings.onChange(() => orchestrator.settingsChanged());
  // A prompt answered elsewhere (the window, a rule, its agent stopped) ends its countdown at once.
  agents.supervisor.on('event', (e) => {
    if (e.type === 'permission-resolved') promptApprovals.resolved(e.requestId);
  });
  // Voice in (ADR 0060): the microphone stream becomes text on this computer (web mode: on the server); only the text
  // reaches the orchestrator.
  const talkingIn = new Set<string>();
  const voice = createVoiceIn({
    userDataDir: ctx.userDataDir,
    settings: voiceSettings,
    ...(platform.forkStt ? { forkStt: platform.forkStt } : {}),
    ...(platform.scriptedStt ? { scriptedStt: platform.scriptedStt } : {}),
    available: voiceAvailable.in,
    ...(platform.fetch ? { fetch: platform.fetch } : {}),
    send: (text, tab) => orchestrator.send(text, 'voice', tab),
    ...(ctx.activeTab ? { activeTab: ctx.activeTab } : {}),
    emit: (e) => {
      ctx.emit('voice.event', e);
      if (e.kind === 'model') voiceSetupLate.current?.modelChanged();
      if (e.kind !== 'state' || !e.sessionId) return;
      // A held key, a tapped request or what follows the wake word; waiting for the wake word (`spotting`) is not talking.
      if (e.state === 'listening' || e.state === 'transcribing') talkingIn.add(e.sessionId);
      else talkingIn.delete(e.sessionId);
      orchestrator.setTalking(talkingIn.size > 0);
      heardLate.current?.setTalking(talkingIn.size > 0);
    },
    track: (name, props) => void ctx.telemetry?.service.track(name, props as never),
    trackDownload: (props) => void ctx.telemetry?.service.track('voice_model_download', props),
    listening: (active) => confirmations.setVoiceSession(active),
    heard: (text) => void confirmations.hear(text),
    // Barge-in: the person speaking stops the orchestrator's voice at once.
    speechStarted: () => voiceOut.service.bargeIn(),
    log: (m, d) => ctx.log.warn('[voice]', m, d ?? ''),
    // The cloud realtime voice (ADR 0059 Decision 10): its key is read from the secrets store by it alone.
    secrets,
    orchestratorBusy: () => orchestrator.busy(),
    paused,
    // Its sound goes to the window or tab that holds the voice session (`voice.open`); never to more than one.
    emitRealtime: (e) => (ctx.emitActive ?? ctx.emit)('realtime.event', e),
    trackMode: (mode) => void ctx.telemetry?.service.track('orchestrator_voice_mode', { mode }),
    trackFallback: (props) => void ctx.telemetry?.service.track('orchestrator_realtime_fallback', props),
  });
  realtimeVoice.current = voice.realtime;
  const voicePresses = new PushToTalkOutcomes({
    // The window used last is the one with focus, if any has it.
    focused: () => ctx.getWindow()?.isFocused() ?? false,
    // Straight to the platform: it answers the person's own key press, so a pause of notifications does not hold it.
    notify: (title, body) =>
      platform.notify(title, body, () => {
        const w = ctx.getWindow();
        if (!w || w.isDestroyed()) return;
        if (w.isMinimized()) w.restore();
        w.focus();
      }),
    track: (props) => void ctx.telemetry?.service.track('voice_press', props),
    log: (m) => ctx.log.info?.('[voice]', m),
  });
  // A pause of notifications starts (or gets a new end): what is being said stops at once; the running turn goes on.
  // Compared by its end time: a pause that ran out changes no setting, so "was paused" would go stale.
  let pausedUntil = notificationsPausedUntil(settings.get().agents.notifications);
  settings.onChange((s) => {
    const until = notificationsPausedUntil(s.agents.notifications);
    if (until === pausedUntil) return;
    pausedUntil = until;
    if (until === undefined) return;
    voiceOut.service.stop('paused');
    voice.realtime.pause();
  });
  // Voice setup: turning the orchestrator on offers both models at once; Set up downloads them one after the other.
  const voiceSetup = new VoiceSetupService({
    settings: voiceSettings,
    ...(platform.web ? { server: true } : {}),
    available: voiceAvailable.setup,
    stt: voice.models,
    tts: voiceOut.models,
    emit: (e) => ctx.emit('voiceSetup.event', e),
    prewarm: async () => void (await Promise.all([voice.service.prewarm(), voiceOut.service.prewarm()])),
    check: () => voiceOut.service.check(),
    // "Voice is ready" aloud when replies are spoken, unless a reply held for the voice is already being said.
    announce: (text) => void (voiceOut.service.speaking ? undefined : voiceOut.service.reply(text).catch(() => undefined)),
    log: (m, d) => ctx.log.warn('[voice-setup]', m, d ?? ''),
  });
  voiceSetupLate.current = voiceSetup;
  agents.supervisor.on('summary', (s) => orchestrator.onSummary(s));
  agents.supervisor.on('event', (e) => orchestrator.onEvent(e));
  agents.supervisor.on('removed', (id) => orchestrator.forget(id));
  agents.supervisor.on('archived', (s) => orchestrator.forget(s.id));
  // What the orchestrator hears (ADR 0059): agents that finished, failed or need the person, the gate's verdicts,
  // merges and red CI on main reach it as batched `oide-notice`s (Settings › Orchestrator › Tell me when agents…).
  const orchestratorHeard = new OrchestratorHeardService({
    enabled: () => {
      const o = settings.get().orchestrator;
      return o.enabled && o.announceEvents;
    },
    scope: () => settings.get().orchestrator.announceScope,
    handedOff: orchestratorHandedOff,
    boardsOf: orchestratorBoardsOf,
    deliver: (msg) => orchestrator.notify(msg),
    busy: () => orchestrator.busy(),
    pausedUntil: () => settings.get().agents.notifications.snoozedUntil,
    ignored: (id) => {
      const spec = agents.supervisor.spec(id);
      return spec?.kind === 'orchestrator' || spec?.reviewOf !== undefined;
    },
    gateHolds: (id) => agents.verification?.holdsReadyNotice(id) ?? false,
    projectName: (id) => store.projects.get(id)?.name,
    autopilot: () => late.autopilot?.switches(),
    track: (props) => void ctx.telemetry?.service.track('orchestrator_notice', { events: countBucket(props.events), needs_you: props.needs_you, delivery: props.delivery }),
  });
  heardLate.current = orchestratorHeard;
  agents.supervisor.on('summary', (s) => (s.kind === 'orchestrator' ? orchestratorHeard.orchestratorChanged() : orchestratorHeard.observe(s)));
  agents.vaultLockedNotice = (waiting) => orchestratorHeard.vaultLocked(waiting);
  agents.supervisor.on('archived', (s) => orchestratorHeard.archived(s));
  agents.supervisor.on('removed', (id) => orchestratorHeard.forget(id));
  // Resume, or another end of the pause: what it held goes out now, or waits for the new end.
  settings.onChange(() => orchestratorHeard.settingsChanged());
  overlapNotices.start();
  // Landed work reaches working agents: when the branch they land on moves (a local merge, or a fetch that finds
  // origin/<base> moved), the running agents whose files it touches are told to merge it in now (same setting).
  const landedNotices = new LandedNoticeService({
    peers,
    agent: (id) => agents.supervisor.get(id),
    projectPath: (id) => projects.get(id)?.path,
    trusted: (id) => projects.get(id)?.trusted === true,
    enabled: () => settings.get().agents.collaboration.overlapNotices,
    landsOn: (a) => git.landingRef(a),
    send: (id, msg) => agents.supervisor.send(id, msg),
    // Whether a conflict is predicted and the bucketed file count only: never a path, a title or an id.
    track: (props) => void ctx.telemetry?.service.track('landed_overlap_notice', props),
    log: (m, d) => ctx.log.debug('[landed]', m, d ?? ''),
  });
  late.landedNotices = landedNotices;
  // Cards follow their agents (kanban-boards.md): oIDE moves the card and comments as author `oide`.
  const boardFollow = new BoardFollowService({
    boards: () => artifacts.list({ kind: 'board' }),
    readBoard: (id) => artifacts.readBoard(id),
    metaOf: (id) => artifacts.metaOf(id),
    updateBoardFrom: (id, make, c) => artifacts.updateBoardFrom(id, make, c),
    agent: (id) => agents.supervisor.get(id),
    // Gate on, the card moves when the gate ends, not on the submit (set up further down).
    gateActive: (id) => late.verification?.active(id) ?? false,
    // A re-verify the gate ran on its own (changed work, main moved) gets a line on the card.
    gateTrigger: (id) => late.verification?.endTrigger(id),
    agentExists: (id) => !!agents.supervisor.get(id) || !!store.agents.get(id),
    hasProject: (id) => !!projects.get(id),
    trusted: (id) => projects.get(id)?.trusted === true,
    kv: { get: (key, schema) => store.ui.kv.get(key, schema), set: (key, value) => store.ui.kv.set(key, value), delete: (key) => store.ui.kv.delete(key), keys: () => store.ui.kv.keys() },
    track: (props) => void ctx.telemetry?.service.track('board_card_followed', props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  agents.supervisor.on('summary', (s) => boardFollow.observe(s));
  agents.supervisor.on('archived', (s) => boardFollow.archived(s));
  agents.supervisor.on('removed', (id) => boardFollow.removed(id));
  // Board changes reach the running agent (kanban-boards.md): what each linked agent last received of its card.
  const cardChanges = new CardChangeService({
    boards: () => artifacts.list({ kind: 'board' }),
    metaOf: (id) => {
      try {
        return artifacts.metaOf(id);
      } catch {
        return undefined;
      }
    },
    readBoard: (id) => artifacts.readBoard(id),
    agent: (id) => agents.supervisor.get(id),
    agentExists: (id) => !!agents.supervisor.get(id) || !!store.agents.get(id),
    hasProject: (id) => !!projects.get(id),
    trusted: (id) => projects.get(id)?.trusted === true,
    kv: { get: (key, schema) => store.ui.kv.get(key, schema), set: (key, value) => store.ui.kv.set(key, value), delete: (key) => store.ui.kv.delete(key), keys: () => store.ui.kv.keys() },
    setCardChange: (id, change) => agents.supervisor.setCardChange(id, change),
    // Only the person's Send the changes reaches this (agents.sendCardChanges): it may continue an agent
    // over its budget per card, as a message from the window does.
    send: (id, text) => agents.send(id, { kind: 'text', text }, { byPerson: true }),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  agents.supervisor.on('archived', (s) => cardChanges.forget(s.id));
  agents.supervisor.on('removed', (id) => cardChanges.forget(id));
  // The governor's account lines (hard rule 6), one instance for Autopilot and Schedules.
  const governor = new AccountGovernor({
    settings: () => settings.get(),
    agents: () => agents.supervisor.list(),
    spec: (id) => agents.supervisor.spec(id),
    runningCount: () => agents.supervisor.runningCount(),
    accounts: () => accounts.snapshot(),
    rateLimitedUntil: (account) => (account === 'antigravity' ? agy.current().rateLimitedUntil : account === 'codex' ? codex.current().rateLimitedUntil : accounts.rateLimitedUntil(account)),
    // Codex reports its sign-in and plan usage windows (ADR 0040); Antigravity reports neither here.
    providerCli: (provider) => (provider === 'codex' ? codex.current() : undefined),
  });
  // Autopilot (ADR 0039): started agents are built like a started agent above (Spawn's defaults).
  const autopilot = new AutopilotService({
    governor,
    settings: () => settings.get(),
    kv: store.ui.kv,
    boards: () => artifacts.list({ kind: 'board' }),
    metaOf: (id) => {
      try {
        return artifacts.metaOf(id);
      } catch {
        return undefined;
      }
    },
    readBoard: (id) => artifacts.readBoard(id),
    approvals: (id) => artifacts.boardApprovals(id),
    consumeApproval: (boardId, cardId, seen) => artifacts.consumeBoardApproval(boardId, cardId, seen),
    applyBoard: async (boardId, ops) => void (await artifacts.updateBoard(boardId, ops, { author: 'oide', authorName: 'Autopilot' })),
    project: (id) => {
      const p = projects.get(id);
      return p ? { trusted: p.trusted } : undefined;
    },
    agents: () => agents.supervisor.list(),
    spec: (id) => agents.supervisor.spec(id),
    runningCount: () => agents.supervisor.runningCount(),
    accounts: () => accounts.snapshot(),
    rateLimitedUntil: (account) => (account === 'antigravity' ? agy.current().rateLimitedUntil : account === 'codex' ? codex.current().rateLimitedUntil : accounts.rateLimitedUntil(account)),
    agyFound: () => agy.current().found,
    codexFound: () => codex.current().found && codex.current().signedIn !== 'no',
    // Codex's usage windows, for the pool's least usage pick.
    providerCli: (provider) => (provider === 'codex' ? codex.current() : undefined),
    // Also a (debounced) look at main's tip, so a hold never outlives a fix with the background fetch off.
    mainFailing: (projectId) => {
      baseChecks.poke(projectId);
      return baseChecks.mainHold(projectId);
    },
    checkMain: (projectId) => baseChecks.checkNow(projectId),
    mainFix: {
      fixerFor: (projectId, boardId) => mainFix.fixerFor(projectId, boardId),
      spend: (projectId, cardId) => mainFix.spend(projectId, cardId),
      started: (projectId, agent) => mainFix.started(projectId, agent),
      startFailed: (projectId) => mainFix.startFailed(projectId),
      status: (projectId) => mainFix.status(projectId),
    },
    defaults: agentDefaults,
    defaultTechniques: async (projectId) => {
      const p = projects.require(projectId);
      return (await settings.forProject(p.path, { trusted: p.trusted })).techniques.filter((t) => t.enabledByDefault).map((t) => t.id);
    },
    codeIndexReady: (projectId, allowed) => extensions.codeIndexReady(projectId, allowed),
    spawn: (spec) => agents.spawn(spec, { autopilot: true }),
    // Cards that touch different files first (autopilot.md): what a live agent changed in its worktree.
    changedFiles: async (a) => (a.worktreePath && a.baseRef && existsSync(a.worktreePath) ? gitChangedFiles(a.worktreePath, a.baseRef) : []),
    onStarted: (id, boardId, cardId, approvedAt, waits) => agents.noteCardStarted(id, boardId, cardId, approvedAt, waits),
    // Triage before dispatch (ADR 0057): the board's triage conversation, on the pool member Autopilot picked.
    triage: {
      account: async (projectId) => (await agentDefaults(projectId)).accountId ?? DEFAULT_ACCOUNT,
      start: async (boardId, cardIds, accountId) => {
        const r = await artifactAgents.triage({ boardId, cardIds, accountId });
        return r.status === 'started' ? { status: 'started', agentId: r.agent.id } : r;
      },
      sendRound: (agentId, cardIds) => artifactAgents.sendTriageRound(agentId, cardIds),
      // A person's Start triage conversation (proposed cards) never takes Autopilot's approved rounds.
      proposed: (agentId) => artifactAgents.triageRoundOf(agentId)?.scope === 'proposed',
    },
    confirmEnable: (info) =>
      confirmNative(ctx, {
        title: 'Switch Autopilot on for this board?',
        message: `oIDE will start an agent for each card you approve into "${safeDialogText(info.queueColumn, { max: 60 })}" on ${safeDialogText(info.boardTitle, { max: 80 })}, on its own, using your plan.`,
        detail: [
          `• Only cards you moved into "${safeDialogText(info.queueColumn, { max: 60 })}" yourself (or approved there) start, and only while they read as you approved them. Cards an agent moved or changed never start.`,
          `• Agents start in ${PERMISSION_MODE_LABELS[info.mode]} mode (never Bypass), in their own worktree. They still ask you for permissions and questions.`,
          `• Limits: at most ${info.maxRunning} running at once on this computer, across every account (Max running), one start a minute, ${info.limits.startsPerDay} starts a day per board, none while plan usage is at ${Math.round(info.limits.usageCeiling * 100)}% or more or the plan is rate-limited, none while ${info.limits.reviewWip} Autopilot agents wait for your review.`,
          ...(info.pool
            ? [
                `• Accounts: ${info.pool.pick === 'round_robin' ? 'in turn' : 'the least used first'}, of ${info.pool.members.map((m) => safeDialogText(autopilotAccountText(m), { max: 60 })).join(', ')}. A start skips an account that is held (rate-limited, signed out, at the usage ceiling or with no free slot).`,
              ]
            : []),
          '• It runs only while oIDE is open. Pause it from the status bar at any time.',
          '• "Ready" next to the switch lists what the line still lacks (checks, the gate, landing), station by station.',
        ].join('\n'),
        confirmLabel: 'Switch Autopilot on',
      }),
    emit: (status) => {
      void ctx.emit('autopilot.changed', status);
      late.prewarmer?.poke();
    },
    notify: (level, message, agentId) => void ctx.emit('notify', { level, message, ...(agentId ? { agentId } : {}) }),
    // The first evaluation after a start may come before the window has loaded: it waits for `flushNotices` then.
    notifyLongWait: (message, id) => notify({ level: 'warning', message, openArtifact: { id } }),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
    debug: (m, d) => ctx.log.debug(m, d ?? ''),
    ...(opts.autopilotNow ? { now: opts.autopilotNow } : {}),
  });
  late.autopilot = autopilot;
  // Warm worktrees, ahead of time: prepared in the background for the cards Autopilot will start (git-worktrees.md › Pre-warming).
  const prewarmer = new WorktreePrewarmer({
    pool,
    projects: () => projects.list(),
    autopilot: () => autopilot.status(),
    freeSlots: () => {
      const queued = agents.supervisor.list().filter((a) => a.status === 'queued' && takesRunningSlot(agents.supervisor.spec(a.id) ?? a)).length;
      return settings.get().agents.maxRunning - agents.supervisor.runningCount() - queued;
    },
    setupKey: (p) => mainNeeds(p.id),
    cpuLoad,
    log: ctx.log,
  });
  late.prewarmer = prewarmer;
  // Fix main on its own (autopilot.md): main failing a check adds a fixer card that Autopilot starts despite the hold.
  const mainFix = new MainFixService({
    settings: () => settings.get(),
    kv: { get: (key, schema) => store.ui.kv.get(key, schema), set: (key, value) => store.ui.kv.set(key, value), delete: (key) => store.ui.kv.delete(key) },
    project: (id) => projects.get(id),
    main: {
      failing: (projectId) => baseChecks.mainFailing(projectId),
      takeExcerpt: (projectId, sha, checkId) => baseChecks.takeExcerpt(projectId, sha, checkId),
      lastPassing: (projectId, checkId) => baseChecks.lastPassing(projectId, checkId),
    },
    // Red CI on main goes through the same fixer (MainCiWatcher below hands it over).
    ci: {
      red: (projectId) => mainCi.isRed(projectId),
      runJobs: async (cwd, runId) => (await git.gh.runJobs(cwd, runId)).jobs,
      failedLog: (cwd, runId) => git.gh.runFailedLog(cwd, runId),
      contains: async (cwd, ancestor, sha) => {
        if (!/^[0-9a-f]{7,64}$/.test(ancestor) || !/^[0-9a-f]{7,64}$/.test(sha)) return undefined;
        const r = await new Git({ cwd }).run(['merge-base', '--is-ancestor', ancestor, sha], { okExitCodes: [0, 1, 128] }).catch(() => undefined);
        return r?.exitCode === 0 ? true : r?.exitCode === 1 ? false : undefined;
      },
    },
    checks: (projectId) => checks.forProject(projectId),
    merges: (cwd, from, to, max) => firstParentCommits(cwd, from, to, max),
    boards: () => artifacts.list({ kind: 'board' }),
    readBoard: (id) => artifacts.readBoard(id),
    updateBoardFrom: (id, make, c) => artifacts.updateBoardFrom(id, make, c),
    autopilotOn: (id) => autopilot.watches(id),
    notify: (level, message, agentId) => void ctx.emit('notify', { level, message, ...(agentId ? { agentId } : {}) }),
    track: (outcome, source) => void ctx.telemetry?.service.track('main_fix', { outcome, source }),
    changed: () => autopilot.poke(),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  late.mainFix = mainFix;
  // Only a fixer's summaries matter (they come often): its mark is on the summary.
  agents.supervisor.on('summary', (s) => s.autopilot?.mainFix && mainFix.observe(s));
  agents.supervisor.on('archived', (s) => s.autopilot?.mainFix && mainFix.archived(s));
  agents.supervisor.on('removed', (id) => {
    for (const p of projects.list()) mainFix.removed(id, p.id);
  });
  // GitHub issues as cards (kanban-boards.md › Sources): after each background fetch, and on Sync now.
  const issueSync = new IssueSyncService({
    boards: () => artifacts.list({ kind: 'board' }),
    metaOf: (id) => {
      try {
        return artifacts.metaOf(id);
      } catch {
        return undefined;
      }
    },
    readBoard: (id) => artifacts.readBoard(id),
    updateBoardFrom: (id, make, c) => artifacts.updateBoardFrom(id, make, c),
    project: (id) => {
      const p = projects.get(id);
      return p ? { path: p.path, trusted: p.trusted } : undefined;
    },
    hasRemote: (id) => git.hasRemote(id),
    gh: git.gh,
    ...(platform.isOnline ? { isOnline: platform.isOnline } : {}),
    intervalMinutes: () => settings.get().agents.fetchIntervalMinutes,
    kv: store.ui.kv,
    emit: (status) => void ctx.emit('issues.changed', status),
    track: (props) => void ctx.telemetry?.service.track('issues_synced', props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  late.issueSync = issueSync;
  // Main stays green (autopilot.md): a failing CI run on the default branch becomes a card; auto-merge waits.
  const firstParentCommits = async (cwd: string, from: string, to: string, max: number): Promise<MainCiCommit[] | undefined> => {
    if (!/^[0-9a-f]{7,64}$/.test(from) || !/^[0-9a-f]{7,64}$/.test(to)) return undefined;
    const r = await new Git({ cwd }).run(['log', '--first-parent', '--format=%H%x1f%s', '-n', String(max), `${from}..${to}`], { okExitCodes: [0, 128] }).catch(() => undefined);
    if (!r || r.exitCode !== 0) return undefined;
    return r.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        const [sha = '', subject = ''] = l.split('\x1f');
        return { sha, subject };
      });
  };
  const mainCi = new MainCiWatcher({
    projects: () => projects.list().map((p) => ({ id: p.id, path: p.path, trusted: p.trusted })),
    hasRemote: (id) => git.hasRemote(id),
    defaultBranch: (id) => git.defaultBranch(id),
    gh: git.gh,
    commits: firstParentCommits,
    boards: () => artifacts.list({ kind: 'board' }),
    readBoard: (id) => artifacts.readBoard(id),
    updateBoardFrom: (id, make, c) => artifacts.updateBoardFrom(id, make, c),
    autopilotOn: (id) => autopilot.watches(id),
    // Fix main on its own: a red workflow goes to the fixer first (its card at the top of the queue).
    fixer: {
      failing: (projectId, cwd, f) => mainFix.ciFailing(projectId, cwd, f),
      looked: (projectId, cwd, red) => mainFix.ciLooked(projectId, cwd, red),
    },
    holdOn: (projectId) => {
      const st = settings.get();
      return forgeAutoMergeOn(st, projectId) && st.agents.landing.autoMerge[projectId]?.holdWhileMainRed !== false;
    },
    ...(platform.isOnline ? { isOnline: platform.isOnline } : {}),
    intervalMinutes: () => settings.get().agents.fetchIntervalMinutes,
    kv: store.ui.kv,
    track: (outcome) => void ctx.telemetry?.service.track('main_ci_watch', { outcome }),
    turnedRed: (projectId, workflow) => orchestratorHeard.mainCiFailing(projectId, workflow),
    changed: (projectId) => git.changed(projectId),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  git.afterFetch = async () => {
    await issueSync.syncAll();
    // Main may have moved: a project whose main failed a check looks at its new tip (one base run, not awaited).
    void baseChecks.refresh().catch((err: unknown) => ctx.log.warn('base checks refresh failed', (err as Error).message));
  };
  // A commit in a project folder (a local merge into main): the same look, for that project.
  git.onCheckoutChange((path) => {
    const p = projects.list().find((x) => samePath(x.path, path));
    // Debounced: a burst of file changes is one look, and only a project with a record is looked at.
    if (p) baseChecks.poke(p.id);
  });
  // Before the round's PR poll, so the auto-merge in it sees this round's main CI.
  git.mainCiPoll = () => mainCi.pollAll();
  // A fixer of a failing main (Fix main on its own) is asked for even while main's CI is red: it is the fix.
  git.mainCiHold = (projectId, base, agentId) => !MainFixService.isFixer(agents.supervisor.spec(agentId)) && mainCi.holding(projectId, base);
  // A pull request for an agent started from a card imported from a GitHub issue ends with "Closes #<n>".
  git.issueLink = async (a) => {
    for (const m of await artifacts.list({ kind: 'board' })) {
      if (m.projectId !== a.projectId) continue;
      const board = (await artifacts.readBoard(m.id).catch(() => undefined))?.board;
      const card = board?.cards.find((c) => c.agents.includes(a.id));
      if (!board || !card) continue;
      // Only the card oIDE made for the issue, still linking there: an agent editing an Issue link cannot pick what the PR closes.
      return issueSync.importedIssue(m.id, board, card);
    }
    return undefined;
  };
  // Re-evaluate when an agent's status or gate state changes (not on every activity line), or it leaves the Wall. A machine
  // retry and a checks list waiting for an accept count too: they decide whether the gate keeps a slot free (gate_reserve).
  const autopilotSeen = new Map<string, string>();
  agents.supervisor.on('summary', (s) => {
    const key = `${s.status}|${s.verification?.state ?? ''}|${s.verification?.retry ? 'retry' : ''}|${s.checksRun?.waiting === 'accept' ? 'accept' : ''}`;
    if (autopilotSeen.get(s.id) === key) return;
    autopilotSeen.set(s.id, key);
    autopilot.poke();
  });
  agents.supervisor.on('archived', (s) => {
    autopilotSeen.delete(s.id);
    autopilot.poke();
  });
  agents.supervisor.on('removed', (id) => {
    autopilotSeen.delete(id);
    autopilot.poke();
  });
  settings.onChange(() => autopilot.poke());
  projects.onTrustChanged(() => autopilot.poke());
  // Schedules (ADR 0039, Schedules): the same governor; started through Spawn's own path with a main-only mark.
  const schedules = new ScheduleService({
    repo: store.schedules,
    kv: store.ui.kv,
    project: (id) => {
      const p = projects.get(id);
      return p ? { trusted: p.trusted } : undefined;
    },
    agents: () => agents.supervisor.list(),
    governor,
    spawn: (spec) => agents.spawn(spec, { schedule: true }),
    confirmFirst: (info) =>
      confirmNative(ctx, {
        title: 'Switch this schedule on?',
        message: `oIDE will start an agent for "${safeDialogText(info.label, { max: 80 })}" ${safeDialogText(info.rule.toLowerCase(), { max: 60 })}, on its own, using your plan.`,
        detail: [
          `• Agents start in ${PERMISSION_MODE_LABELS[info.mode]} mode (never Bypass), in their own worktree, with nobody watching. They still ask you for permissions and questions.`,
          '• The same limits as Autopilot: a free slot (Max running), not rate-limited, under the usage ceiling. A run that cannot start within 30 minutes is skipped, and one is skipped while the previous run is still on the Agents screen.',
          '• Schedules run only while oIDE is open. A time missed while oIDE was closed or the computer asleep is skipped, not caught up. For always-on, run oIDE in web mode on a server.',
        ].join('\n'),
        confirmLabel: 'Switch on',
      }),
    emit: (list) => void ctx.emit('schedules.changed', list),
    notify: (level, message, agentId) => void ctx.emit('notify', { level, message, ...(agentId ? { agentId } : {}) }),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
    // A test clock stands in for both clocks (a test moves time as if awake, not a jump).
    ...(opts.schedulesNow ? { now: opts.schedulesNow, mono: opts.schedulesNow } : {}),
  });
  late.schedules = schedules;
  const scheduleSeen = new Map<string, string>();
  agents.supervisor.on('summary', (s) => {
    if (!schedules.watches(s)) return;
    if (scheduleSeen.get(s.id) === s.status) return;
    scheduleSeen.set(s.id, s.status);
    schedules.poke();
  });
  agents.supervisor.on('archived', (s) => {
    scheduleSeen.delete(s.id);
    if (s.schedule) schedules.poke();
  });
  agents.supervisor.on('removed', (id) => {
    scheduleSeen.delete(id);
    schedules.poke();
  });
  projects.onTrustChanged(() => schedules.poke());
  projects.onRemoved(() => schedules.refresh());
  const powerOff = platform.onPower?.({ suspend: () => schedules.suspend(), resume: () => schedules.resume() });
  const retrieval = new ArtifactRetrievalService({
    artifacts,
    stagingRoot: join(ctx.userDataDir, 'artifact-staging'),
    agents: {
      spawn: (spec) => agents.spawn(spec, { throwaway: true }),
      excludeFromFlow: (id) => agents.excludeFromFlow(id),
      get: (id) => agents.supervisor.get(id),
      stop: (id) => agents.supervisor.stop(id),
      // A decided delete either way: stamped before it starts, retried by the background sweep when it fails.
      cleanup: async (id) => {
        if (agents.supervisor.get(id)) await agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true });
        else await git.deleteDecided(id);
      },
      onSummary: (fn) => agents.supervisor.on('summary', fn),
      onGone: (fn) => {
        const offArchived = agents.supervisor.on('archived', (s) => fn(s.id));
        const offRemoved = agents.supervisor.on('removed', fn);
        return () => {
          offArchived();
          offRemoved();
        };
      },
      defaults: agentDefaults,
    },
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: ctx.log,
  });
  late.retrieval = retrieval;
  // Export video… (ADR 0052): before agents are restored, so a restored video agent's launch fills its folder.
  const videoExport = new ArtifactVideoExportService({
    metaOf: (id) => artifacts.metaOf(id),
    files: (id) => artifacts.files(id),
    readFile: (id, path) => artifacts.readFile(id, path),
    previewUrl: (meta) => previewUrlOf(meta),
    hasProject: (id) => !!projects.get(id),
    trusted: (id) => projects.get(id)?.trusted === true,
    pickFolder: (title) => platform.pickFolder(title),
    ...(platform.exportArtifactPage ? { render: platform.exportArtifactPage } : {}),
    agents: {
      spawn: (spec) => agents.spawn(spec, { artifactAgent: true, videoExport: true }),
      get: (id) => agents.supervisor.get(id),
      list: () => agents.supervisor.list(),
      // Takes stay playable after an archive (oide-video:, ADR 0052): the archived row's last summary.
      archived: (id) => {
        const r = store.agents.get(id);
        return r && r.archivedAt !== undefined ? r.summary : undefined;
      },
      setState: (id, state) => agents.supervisor.setVideoExport(id, state),
      onArchived: (fn) => agents.supervisor.on('archived', fn),
      defaults: agentDefaults,
    },
    stagingRoot: join(ctx.userDataDir, 'video-export-staging'),
    speakHelper: platform.videoSpeakHelperPath ?? fileURLToPath(new URL('../../../resources/video/speak.mjs', import.meta.url)),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: ctx.log,
  });
  late.videoExport = videoExport;
  agents.prepareArtifactFolder = (input) => videoExport.prepareFolder(input);
  const reviewer = new ReviewerService({
    agents: {
      spawn: (spec) => agents.spawn(spec, { reviewer: true }),
      get: (id) => agents.supervisor.get(id),
      spec: (id) => agents.supervisor.spec(id),
      list: () => agents.supervisor.list(),
      send: (id, text) => void agents.send(id, { kind: 'text', text }),
      // A decided delete either way: stamped before it starts, retried by the background sweep when it fails.
      cleanup: async (id) => {
        if (agents.supervisor.get(id)) await agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true });
        else await git.deleteDecided(id);
      },
      setVerdict: (id, v) => agents.supervisor.setReviewVerdict(id, v),
      onSummary: (fn) => agents.supervisor.on('summary', fn),
      onGone: (fn) => {
        const offArchived = agents.supervisor.on('archived', (s) => fn(s.id));
        const offRemoved = agents.supervisor.on('removed', fn);
        return () => {
          offArchived();
          offRemoved();
        };
      },
      defaults: agentDefaults,
    },
    trusted: (projectId) => projects.get(projectId)?.trusted,
    git: {
      commitForReview: (id) => git.commitForReview(id),
      diff: (id) => git.diff(id),
      fingerprint: (id) => git.workFingerprint(id),
      // Resolution review (ADR 0036): only main merged in since the last pass, conflicts resolved, nothing else.
      resolution: async (id, reviewed, current) => {
        const s = agents.supervisor.get(id);
        if (!s?.worktreePath || !s.baseRef || !existsSync(s.worktreePath)) return undefined;
        return resolvedBaseMerge(s.worktreePath, { reviewed, current, base: s.baseRef.replace(/^origin\//, '') });
      },
      // Follow-up review (ADR 0034 amendment 2026-12-14): the change since the commit an earlier failed review judged.
      since: async (id, commit) => {
        const s = agents.supervisor.get(id);
        if (!s?.worktreePath || !existsSync(s.worktreePath)) return undefined;
        return gitDiffSince(s.worktreePath, commit);
      },
    },
    addComments: (builderId, findings) => store.review.addReviewerComments(builderId, findings),
    comments: (builderId) => store.review.comments(builderId),
    onCommentsChanged: (agentId) => ctx.emit('review.commentsChanged', { agentId }),
    // The board card that links the builder (the user started it from that card), in its own project.
    // The criteria the builder last received through Send the changes, if it was sent any.
    sentCard: (id) => cardChanges.sentFor(id),
    card: async (builder) => {
      for (const m of await artifacts.list({ kind: 'board' })) {
        if (m.projectId && m.projectId !== builder.projectId) continue;
        const card = (await artifacts.readBoard(m.id).catch(() => undefined))?.board.cards.find((c) => c.agents.includes(builder.id));
        if (card) return { title: card.title, body: card.body };
      }
      return undefined;
    },
    reviewerModel: () => settings.get().agents.verification.reviewerModel,
    reviewerAgyModel: () => settings.get().agents.verification.reviewerAgyModel,
    reviewerCli: () => settings.get().agents.verification.reviewerCli,
    reviewerOrder: () => settings.get().agents.verification.reviewerOrder,
    // Cross-vendor review: the CLI must be found, not known to be signed out, and not out of quota (its default
    // account for Claude Code, where a Claude Code reviewer of an Antigravity builder runs).
    cliProblem: async (provider) => reviewerCliProblem(provider, provider === 'antigravity' ? await agy.ensure() : provider === 'codex' ? await codex.ensure() : await cli.ensure(), accounts.snapshot().find((a) => a.accountId === DEFAULT_ACCOUNT)),
    // The builder's screenshots (ADR 0041), as images on the reviewer's first message.
    evidence: (builderId, evidence, limits) => capture.attachments(builderId, evidence, limits),
    // The designs linked on the builder's card, rendered beside those screenshots (ADR 0034 amendment), as images after them.
    designs: async (builderId, shots, limits) => {
      const { linked, renders } = await designCompare.forReview(builderId, shots, limits);
      return { linked, renders: renders.map((r, i) => ({ title: r.title, page: r.page, screenshots: r.screenshots, image: { kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: r.dataBase64, name: `design-${i + 1}.png` } })) };
    },
    notify: (level, message, agentId) => ctx.emit('notify', { level, message, ...(agentId ? { agentId } : {}) }),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: ctx.log,
  });
  late.reviewer = reviewer;
  // Usage › Flow: how long each review took, asked → verdict, on its builder (`review_done`).
  reviewer.onEnded((e) => agents.flowWaits.reviewEnded(e));
  const verification = new VerificationService({
    settings,
    agents: {
      get: (id) => agents.supervisor.get(id),
      spec: (id) => agents.supervisor.spec(id),
      list: () => agents.supervisor.list(),
      send: (id, msg) => agents.send(id, msg),
      setVerification: (id, v) => agents.supervisor.setVerification(id, v),
    },
    projects,
    checks: {
      planned: async (id) => {
        const a = agents.supervisor.get(id);
        if (!a) return { run: false, reason: 'The agent is gone.' };
        // The list from main (the main checkout, else the default branch's commit), never the agent's copy.
        // Fail closed: a list oIDE could not read counts as declared (checks-missing), never as none.
        const list = await checks.forProject(a.projectId);
        return checksPlan(list);
      },
      run: (id, trigger, opts) => checks.run(id, trigger, opts),
      idle: (id) => checks.idle(id),
      cancel: (id) => checks.cancel(id),
      output: (id, checkId) => checks.output(id, checkId),
      failingFiles: (id) => checks.failingFiles(id),
      endReason: (id) => checks.endReason(id),
      settleFailure: (id, whose) => checks.settleFailure(id, whose),
      gateChecks: (id) => checks.gateChecks(id),
      ranList: (id) => {
        const list = checks.ranList(id);
        return list && checksPlan(list).list;
      },
      waits: (id) => checks.waits(id),
    },
    reviewer: {
      whyNot: (id) => reviewer.whyNot(id),
      start: (id, trigger, opts) => reviewer.start(id, trigger, opts),
      cancel: (id) => reviewer.cancel(id),
      onEnded: (fn) => reviewer.onEnded(fn),
      reviewedWork: (id, fingerprint) => git.reviewedTree(id, fingerprint),
    },
    // Every verdict records the oIDE version that ran the gate and the reviewer CLI's detected version.
    producedBy: {
      oideVersion: appVersionValue(ctx.appVersion),
      cliVersion: (provider) => shortCliVersion((provider === 'antigravity' ? agy : provider === 'codex' ? codex : cli).current().version),
    },
    sendFeedback: (id, note, opts) => sendReviewFeedback({ send: (agentId, m) => agents.send(agentId, m), review: store.review, verdict: (agentId) => agents.supervisor.get(agentId)?.reviewVerdict, setVerdict: (agentId, v) => agents.supervisor.setReviewVerdict(agentId, v) }, id, note, { onlyReviewer: true, ...opts }),
    // The worktree's content (tracked edits and untracked files; a commit of the same content keeps it).
    fingerprint: async (id) => {
      const wt = agents.supervisor.get(id)?.worktreePath;
      return wt && existsSync(wt) ? worktreeFingerprint(wt) : undefined;
    },
    // Not caused by this branch: the failed checks once on the merge-base with what the branch lands on.
    base: {
      compare: async (id, checkIds) => {
        const s = agents.supervisor.get(id);
        if (!s?.worktreePath || !s.baseRef) return undefined;
        const r = await baseChecks.compare({ projectId: s.projectId, worktree: s.worktreePath, baseRef: s.baseRef, checkIds });
        if (!r) return undefined;
        const ids = Object.keys(r.results);
        return { sha: r.sha, failing: ids.filter((k) => r.results[k] === 'failing'), unknown: ids.filter((k) => r.results[k] === 'unknown') };
      },
    },
    onNotBranch: (id) => agents.noteFlow(id, 'not_branch', { value: 1 }),
    onSentBack: (id, from) => agents.noteFlow(id, 'sent_back', { value: from === 'checks' ? 0 : from === 'review' ? 1 : 2 }),
    // A fixer of a failing main: its failed checks are always its own (never `base-failing`).
    fixesMain: (id) => MainFixService.isFixer(agents.supervisor.spec(id)),
    // Re-verify on its own: only main merged in cleanly since `from` keeps the reviewer's pass.
    mergedMainOnly: async (id, from, now) => {
      const s = agents.supervisor.get(id);
      if (!s?.worktreePath || !s.baseRef || !existsSync(s.worktreePath)) return false;
      // The local branch too: local landing merges main as it is on this machine (ahead of origin without push).
      return onlyBaseMergedIn(s.worktreePath, { fromTree: from, currentTree: now, base: s.baseRef.replace(/^origin\//, '') });
    },
    // Local landing's recheck: the files each side of that clean merge changed (the related tests run for them).
    mergedMainFiles: async (id, from, now) => {
      const s = agents.supervisor.get(id);
      if (!s?.worktreePath || !s.baseRef || !existsSync(s.worktreePath)) return undefined;
      return baseMergedInFiles(s.worktreePath, { fromTree: from, currentTree: now, base: s.baseRef.replace(/^origin\//, '') });
    },
    // Card comments: Verified again with only main merged in since (conflicts resolved or not) is one line.
    // The fingerprint each agent was last Verified on, across a restart (merge-only needs it after a person's message).
    verifiedStore: {
      get: (id) => store.ui.kv.get(`${VERIFIED_KEY}${id}`, VerifiedFingerprint),
      set: (id, fp) => void (fp === undefined ? store.ui.kv.delete(`${VERIFIED_KEY}${id}`) : store.ui.kv.set(`${VERIFIED_KEY}${id}`, fp)),
    },
    mergedIn: async (id, from, now) => {
      const s = agents.supervisor.get(id);
      if (!s?.worktreePath || !s.baseRef || !existsSync(s.worktreePath)) return undefined;
      return mergedInOnly(s.worktreePath, { fromTree: from, currentTree: now, base: s.baseRef.replace(/^origin\//, '') });
    },
    accountLimited: (id) => {
      const spec = agents.supervisor.spec(id);
      if (providerOf(spec) !== 'claude') return false;
      return accounts.limited(spec?.accountId ?? DEFAULT_ACCOUNT);
    },
    // Paths that always need a person (ADR 0035): set up further down, asked only once a pass is over.
    needsPerson: async (id) => {
      const s = agents.supervisor.get(id);
      return s ? humanPaths.verdictFor(s) : false;
    },
    // Not a gate end: the runs go on by themselves once the list is accepted, so no card moves.
    notifyListHeld: (id, message) => agents.notifyGateEnded(id, { outcome: 'checks-missing', message, held: { raised: true } }),
    notifyReady: (id, end) => {
      agents.notifyGateEnded(id, end);
      orchestratorHeard.gateEnded(id, end, agents.supervisor.get(id));
      // Cards follow the gate: a card linked to the agent moves to In review now, with the outcome.
      boardFollow.gateEnded(id, end);
      // A PR fix held for the gate: pushed now, or left to the user (GitService decides).
      const s = agents.supervisor.get(id);
      if (s?.prFix) git.noteSummary(s);
    },
    // Landing (ADR 0038): Settings › Projects › How work lands. "Merge into main" goes to the merge queue;
    // "Pull request" opens it (GitService checks the mode and the rest). One landing path per project.
    onVerified: (id) => {
      const s = agents.supervisor.get(id);
      // Keep branches current: a PR branch that got main merged in is pushed only now, Verified again.
      void git.pushKeptCurrent(id).catch((err: unknown) => ctx.log.warn('pushing a branch kept current failed', (err as Error).message));
      if (!s) return;
      if (landingModeOf(settings.get(), s.projectId) === 'merge_main') {
        late.localLanding?.poke();
        return;
      }
      void git.autoOpenPr(s).catch((err: unknown) => ctx.log.warn('landing failed', (err as Error).message));
    },
    track: (props) => ctx.telemetry?.service.track('verification_gate', props),
    // Gate failed work comes back when main moves: one oIDE comment on the agent's card.
    onMainRetry: (id, sha) => {
      const s = agents.supervisor.get(id);
      if (s && git.landing?.commentOnCard) void git.landing.commentOnCard(s, `Main moved (${sha.slice(0, 7)}): checking again`).catch((err: unknown) => ctx.log.warn('could not comment on the board card', (err as Error).message));
    },
    // Pre-flight (verification.md): work that lands on its own and conflicts with main goes back before any check runs.
    preflight: {
      applies: (id) => {
        const s = agents.supervisor.get(id);
        return !!s && git.landsOnItsOwn(s);
      },
      check: (id) => git.baseConflictPreflight(id),
      resolve: (id, pf) => git.preflightConflicts(id, pf),
      send: (id) => git.askToResolve(id, 'keep-current'),
      mark: (id, pf) => git.markPreflightConflicts(id, pf),
      target: (id) => git.landingSha(id),
      keepsBoth: (id, pf) => git.preflightKeepsBoth(id, pf),
      onOutcome: (id, outcome, at) => {
        ctx.telemetry?.service.track('gate_preflight', { outcome, when: at.when, ...(at.stopped ? { stopped: at.stopped } : {}) });
        const s = agents.supervisor.get(id);
        if (outcome === 'conflicts_sent' && s && git.landing?.commentOnCard) {
          const line =
            at.when === 'start'
              ? 'Conflicts with main before checks: sent to the agent'
              : `Main moved and this now conflicts with it: ${at.stopped === 'none' ? 'review' : 'checks'} stopped, conflicts sent to the agent`;
          void git.landing.commentOnCard(s, line).catch((err: unknown) => ctx.log.warn('could not comment on the board card', (err as Error).message));
        }
      },
    },
    // Flow (Usage › Flow): local only, never in the telemetry event above. A re-verify of changed work, or
    // gate failed work brought back when main moved or by "Run their checks again", is not a submission: none counts
    // towards first-pass yield.
    // A gate that went on from `base-failing` ends the submit's own gate (that submit never counted), so it does.
    onEnded: (id, end) => {
      // With what produced it, so Usage › Flow can split yield by oIDE version and by checks list.
      // A gate that went on from `base-failing` ends the submit's own gate (that submit never counted), so it does.
      if ((end.trigger !== 'changed' && end.trigger !== 'main_moved' && end.trigger !== 'line_rerun') || end.afterBase) {
        agents.noteFlow(id, end.outcome === 'failed' ? 'gate_failed' : end.outcome === 'needs_person' ? 'gate_needs_person' : 'gate_verified', {
          value: end.rounds,
          ...(end.producedBy ? { oideVersion: end.producedBy.oide, ...(end.producedBy.checksList ? { checksList: end.producedBy.checksList.hash.slice(0, FLOW_CHECKS_HASH_LENGTH) } : {}) } : {}),
        });
      }
    },
    // A retry after a failure that looks like the machine runs once the machine is quiet (the same CPU sampler).
    machine: { cpuLoad },
    log: ctx.log,
  });
  agents.verification = verification;
  late.verification = verification;
  // Budget per card (ADR 0039): unattended work is paused after the turn that takes it over its tokens
  // or working time, and handed over under Needs you; the gate stops as for a person's Pause.
  const budget = new CardBudgetService({
    agents: {
      get: (id) => agents.supervisor.get(id),
      spec: (id) => agents.supervisor.spec(id),
      setBudget: (id, b) => agents.supervisor.setBudget(id, b),
      pause: (id) => agents.supervisor.pause(id),
    },
    cardTokens: (id) => store.usage.cardTokens(id),
    settings: () => settings.get().agents.autopilot,
    stopGate: (id) => verification.noteUserAction(id),
    // As if the work were submitted again: the gate starts its pass on the Ready for review summary.
    restartGate: (id) => {
      if (verification.noteSubmitted(id)) verification.noteTurnEnded(id);
    },
    onHit: (id, kind) => {
      agents.noteFlow(id, 'budget_hit', { value: kind === 'tokens' ? 0 : 1 });
      ctx.telemetry?.service.track('autopilot_budget_hit', { kind });
      agents.notifyOverBudget(id);
    },
    log: ctx.log,
  });
  agents.budget = budget;
  agents.supervisor.on('archived', (s) => budget.forget(s.id));
  agents.supervisor.on('removed', (id) => budget.forget(id));
  // Re-verify on its own: a change in a Verified agent's worktree (or one whose declared checks did not
  // run) is looked at once it is quiet.
  git.onCheckoutChange((path) => {
    for (const a of agents.supervisor.list()) if (a.verification && RECHECKED_STATES.has(a.verification.state) && a.worktreePath && (samePath(a.worktreePath, path) || isInside(path, a.worktreePath))) verification.noteWorkChanged(a.id);
  });
  git.prGate = (id, kind) => verification.prPush(id, kind);
  // Keep branches current (ADR 0038): with the gate on, conflicts with main are a gated round; a clean
  // merge is looked at by re-verify on its own (the checkout watcher sees it too).
  // A send the gate refuses says why (`conflictRoundWhy`), so a held one is tried again on the next round.
  git.onBaseConflict = (id) => verification.conflictRoundWhy(id, () => git.askToResolve(id, 'keep-current'));
  // Work that lands on its own (ADR 0038 amendment 2026-12-09): linked to a card on a board with Autopilot on.
  git.onAutopilotBoard = (id) => {
    const own = agents.supervisor.spec(id)?.autopilot;
    return (own ? autopilot.watches(own.boardId) : false) || boardFollow.cardsOf(id).some((c) => autopilot.watches(c.boardId));
  };
  git.onKeptCurrent = (id) => verification.noteWorkChanged(id);
  // Gate failed work comes back when main moves (verification.md): the keep-current round asks the gate.
  git.gateRetry = {
    wants: (id, sha) => verification.wantsMainRetry(id, sha),
    start: (id, sha) => verification.retryOnMainMoved(id, sha),
    tried: (id, sha) => verification.noteMainTried(id, sha),
  };
  // Flow (Usage › Flow): every pull request oIDE creates, by the button or by landing (ADR 0038).
  git.onPrOpened = (id) => agents.noteFlow(id, 'pr_opened');
  // Verified with no check run while the project declares checks (a record from before the gate held such
  // work, ADR 0036 amendment 2026-12-02): never opened as a PR, auto-merged or landed. A list oIDE cannot
  // read counts as declared.
  const uncheckedDeclared = async (id: string): Promise<boolean> => {
    const s = agents.supervisor.get(id);
    if (!s) return true;
    if (!verifiedWithoutChecks(s.verification)) return false;
    return checks.forProject(s.projectId).then((l) => l.declared, () => true);
  };
  git.landing = {
    // The fingerprint it was Verified on, while the worktree still matches it exactly. A fingerprint that
    // cannot be computed (git failed, timed out) counts as changed: landing fails closed.
    verified: async (id) => {
      const s = agents.supervisor.get(id);
      const v = s?.verification;
      if (v?.state !== 'verified' || !v.fingerprint || !s?.worktreePath || !existsSync(s.worktreePath)) return undefined;
      if (await uncheckedDeclared(id)) return undefined;
      const now = await worktreeFingerprint(s.worktreePath).catch(() => undefined);
      const after = agents.supervisor.get(id)?.verification;
      return now !== undefined && now.slice(0, 100) === v.fingerprint && after?.state === 'verified' && after.fingerprint === v.fingerprint && after.checks === v.checks ? v.fingerprint : undefined;
    },
    uncheckedDeclared,
    needsPerson: async (id) => {
      const s = agents.supervisor.get(id);
      return s ? humanPaths.verdictFor(s) : true;
    },
    // The board card the agent is linked to (started from it), in its own project: an oIDE comment.
    // The landing guard: the card the agent is linked to sits in a closed column (Won't do).
    cardClosed: async (id) => {
      const s = agents.supervisor.get(id);
      if (!s) return false;
      for (const m of await artifacts.list({ kind: 'board' })) {
        if (m.projectId && m.projectId !== s.projectId) continue;
        const board = (await artifacts.readBoard(m.id).catch(() => undefined))?.board;
        if (!board) continue;
        for (const card of board.cards) {
          if (card.agents.includes(id) && isClosedColumn(board, card.column)) return true;
        }
      }
      return false;
    },
    commentOnCard: async (a, text) => {
      for (const m of await artifacts.list({ kind: 'board' })) {
        if (m.projectId && m.projectId !== a.projectId) continue;
        const card = (await artifacts.readBoard(m.id).catch(() => undefined))?.board.cards.find((c) => c.agents.includes(a.id));
        if (!card) continue;
        await artifacts.updateBoard(m.id, [{ op: 'add_comment', cardId: card.id, text }], { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME });
        return;
      }
    },
  };
  // Local landing (ADR 0038 amendment 2026-12-02): Settings › Projects › How work lands › Merge into main.
  const localLanding = new LocalLandingService({
    settings: () => settings.get(),
    kv: store.ui.kv,
    project: (id) => projects.get(id),
    agents: () => agents.supervisor.list(),
    agent: (id) => agents.supervisor.get(id),
    verified: (id) => git.landing!.verified(id),
    needsPerson: (id) => git.landing!.needsPerson(id),
    cardClosed: (id) => git.landing!.cardClosed!(id),
    // Work it pushed to a PR opened before it lands through that PR, never into main from here.
    pushedElsewhere: async (id) => Boolean(await git.notePushedTo(id)),
    // A fixer of a failing main merges first; any merge has main looked at again at once (the hold may end).
    fixesMain: (id) => MainFixService.isFixer(agents.supervisor.spec(id)),
    // Work a gate batch found to fail only together with other work: one at a time.
    landsAlone: (a, fp) => gateBatches.landsAlone(a, fp),
    onMerged: (projectId) => void baseChecks.lookNow(projectId).catch(() => undefined),
    // Usage › Flow: where the time from Verified to merged went, on the merge's own flow event (local only).
    onLanded: (id, landing, since) => {
      const total = durationBucket(landingTotalMs(landing));
      void ctx.telemetry?.service.track('local_landing_time', { total, checking: durationBucket(landing.ms.checking ?? 0), holding: durationBucket(landing.ms.holding ?? 0) });
      try {
        store.flow.setLanding(id, landing, since);
      } catch (err) {
        ctx.log.warn('landing time not recorded', err instanceof Error ? err.name : 'error');
      }
    },
    // Conflicts with main go to the agent as a gated round, the way keep-current sends them ("Conflicts with
    // main", set by mergeMainIntoBranch). Landing itself never conflicts: the target is in the branch first.
    // "Conflicts with main" goes through GitService so a held send is kept and tried again on the next round.
    onConflicts: (id) => (agents.supervisor.get(id)?.baseConflict ? git.sendBaseConflict(id, { isPr: false }) : verification.conflictRound(id, () => git.askToResolve(id, 'merge'))),
    landsOnItsOwn: (a) => git.landsOnItsOwn(a),
    // "Checks pass" means the project's own checks, declared and accepted here, pass on the merged tree.
    hasChecks: async (projectId) => {
      const c = await checks.forProject(projectId);
      return c.trusted && c.checks.length > 0 && c.accepted && c.errors.length === 0;
    },
    git: {
      mainCheck: (projectId, base, push) => git.landingTarget(projectId, base, push),
      branchHas: (id, sha) => git.branchHas(id, sha),
      filesState: (projectId, files) => git.mainFilesState(projectId, files),
      mergeMainIn: (id, base, sha, ref) => git.mergeMainIntoBranch(id, base, sha, ref),
      land: (id, o) => git.landCommit(id, o),
      identityMissing: (projectId) => git.identityMissing(projectId),
      targetHead: (projectId, base, push) => git.landingHead(projectId, base, push),
      checkoutBehind: (projectId, base, sha) => git.checkoutBehind(projectId, base, sha),
      revert: (projectId, sha, push, base) => git.revertLocalMerge(projectId, sha, push, base),
    },
    reverify: async (id) => {
      await verification.recheck(id);
      return verification.active(id);
    },
    gateActive: (id) => verification.active(id),
    // Several Verified changes checked together (ADR 0038, Batches).
    batch: {
      supported: (projectId) => git.canBatch(projectId),
      stack: (id, o) => git.stackForBatch(id, o),
      check: (projectId, sha, signal) => landingChecks.check(projectId, sha, signal),
      passedBefore: (projectId, sha) => landingChecks.passedBefore(projectId, sha),
      land: (projectId, o) => git.landBatch(projectId, o),
      retain: (ids) => landingChecks.retain(ids),
      track: (e) => void ctx.telemetry?.service.track('local_landing_batch', { outcome: e.outcome, size: countBucket(e.size), check_ms: durationBucket(e.checkMs), reused: e.reused }),
    },
    isChanged: (err) => err instanceof LandingChanged,
    emit: (status) => void ctx.emit('landing.changed', status),
    notify: (n) => void ctx.emit('notify', n),
    track: (outcome, extra) =>
      void ctx.telemetry?.service.track('local_landing', {
        outcome,
        ...(extra?.gated !== undefined ? { gated: extra.gated } : {}),
        ...(extra?.reason ? { reason: extra.reason } : {}),
        ...(extra?.queued !== undefined ? { queued: countBucket(extra.queued) } : {}),
      }),
    log: ctx.log,
  });
  late.localLanding = localLanding;
  git.inLandingBatch = (id) => localLanding.inBatch(id);
  // The queue moves on when an agent's status or gate state changes, a setting or a project's trust changes,
  // or the project folder changes (a person committed or stashed what held it back).
  const landingSeen = new Map<string, string>();
  agents.supervisor.on('summary', (s) => {
    const key = `${s.status}|${s.verification?.state ?? ''}|${s.verification?.fingerprint ?? ''}`;
    if (landingSeen.get(s.id) === key) return;
    landingSeen.set(s.id, key);
    localLanding.poke();
  });
  agents.supervisor.on('archived', (s) => {
    landingSeen.delete(s.id);
    localLanding.poke();
  });
  agents.supervisor.on('removed', (id) => landingSeen.delete(id));
  settings.onChange(() => localLanding.poke());
  projects.onTrustChanged(() => localLanding.poke());
  // A project that is removed takes its landing worktree with it.
  projects.onRemoved((p) => {
    void landingChecks.release(p.id);
    void gateBatchChecks.release(p.id);
  });
  git.onCheckoutChange((path) => {
    if (projects.list().some((p) => samePath(p.path, path))) localLanding.poke();
    else {
      localLanding.noteWorktreeChanged(path);
      gateBatches.noteWorktreeChanged(path);
    }
  });
  const thumbnails = new ArtifactThumbnails({
    artifacts,
    dir: join(ctx.userDataDir, 'artifact-thumbnails'),
    ...(platform.snapshotPage ? { snapshot: platform.snapshotPage } : {}),
    onSnapshot: (e) => void ctx.telemetry?.service.track('artifact_thumbnail_rendered', { outcome: e.outcome, duration_ms: Math.min(e.durationMs, 86_400_000), react: e.react }),
    log: ctx.log,
  });
  const artifactNetwork = new ArtifactNetwork(store.settings);
  const hostLog = ctx.reliability?.logs.channel('extension-host');
  extensions.host?.onState((s) => {
    const line = { extension: s.name, state: s.state, ...(s.error ? { error: s.error } : {}) };
    if (s.state === 'reloading' || s.state === 'failed') {
      hostLog?.warn('extension host', line);
      ctx.reliability?.crashReports.record('extension-host', { process: s.name, ...(s.error ? { reason: s.error } : {}) });
    } else hostLog?.info('extension host', line);
  });
  agents.git = git;

  // Paths that always need a person (ADR 0035): the project's list comes from the MAIN checkout's
  // `.oide/config.json`, never the agent's worktree. A config that cannot be read fails the check, so the
  // work ends "needs a person" rather than passing without the project's patterns.
  const humanPaths = new HumanPathsService({
    project: (id) => store.projects.get(id),
    globalPatterns: () => settings.get().permissions.humanPaths,
    projectPatterns: async (path) => {
      const f = await readOideFile(path, 'config');
      if (f.errors.length) throw new Error(f.errors.join('; '));
      return f.value.humanPaths;
    },
    // The package.json rule follows the scripts the ACCEPTED checks and the setup line run (ADR 0035
    // amendment 2026-12-02), both read from the main checkout.
    checkCommands: async (projectId) => {
      const list = await checks.forProject(projectId);
      if (!list.trusted || !list.accepted || list.errors.length) return undefined;
      const p = store.projects.get(projectId);
      const eff = p ? await settings.forProject(p.path, { trusted: p.trusted }) : undefined;
      return reachCommands(list.checks, eff?.setup);
    },
    set: (id, info) => agents.supervisor.setNeedsPerson(id, info),
    track: (name, props) => void ctx.telemetry?.service.track(name, props),
    log: (m, d) => ctx.log.warn(m, d ?? ''),
  });
  agents.supervisor.on('summary', (s) => humanPaths.observe(s));
  agents.supervisor.on('removed', (id) => humanPaths.forget(id));
  agents.supervisor.on('archived', (s) => humanPaths.forget(s.id));
  // The check runs git in the worktree: Windows cannot delete the folder under it, so let it finish first.
  const releaseLsp = agents.releaseFolder;
  agents.releaseFolder = async (path) => {
    await Promise.race([humanPaths.idle(), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
    await releaseLsp?.(path);
  };

  // SEC-03: the repo's own git config (hooks, filters, fsmonitor, ...) runs only in trusted checkouts.
  setRepoTrustResolver((cwd) => {
    try {
      return store.projects.list().some((p) => p.trusted && (isInside(p.path, cwd) || isInside(worktrees.root(p.id, p.path, 'app-data'), cwd) || isInside(worktrees.root(p.id, p.path, 'sibling'), cwd) || agents.supervisor.list().some((a) => a.projectId === p.id && a.worktreePath && isInside(a.worktreePath, cwd))));
    } catch {
      return false;
    }
  });

  // No watcher (status runs) and no background fetch until a project is trusted.
  projects.onOpened(async (p) => {
    if (p.trusted) git.watch(p.path, p.id);
    await artifacts.rescan([{ id: p.id, path: p.path }]).catch((err) => ctx.log.warn('artifact rescan failed', err));
  });
  // Settings › Projects › Keep up to N ready worktrees, or the worktree location: what no longer fits goes.
  settings.onChange(() => {
    pool.trim();
    prewarmer.poke();
  });
  projects.onTrustChanged(async (p) => {
    pool.trim();
    prewarmer.poke();
    await lsp.recheck();
    if (!p.trusted) return git.unwatchProject(p.id);
    git.watch(p.path, p.id);
    for (const a of agents.list()) if (a.projectId === p.id && a.worktreePath) git.watch(a.worktreePath, p.id);
  });
  projects.onRemoved(async (p, opts) => {
    // The project's rows are deleted with it: a hard delete, not an archive. Remove keeps the agents'
    // worktree folders; Remove & delete deletes them too (they live outside the project folder).
    const deleteFiles = opts?.deleteFiles ?? false;
    for (const a of agents.list().filter((x) => x.projectId === p.id)) await agents.purge(a.id, deleteFiles).catch(() => undefined);
    // oIDE's own, with no agent in them: they go either way.
    await prewarmer.stopProject(p.id);
    await pool.removeProject(p.id);
    if (deleteFiles) {
      // The worktree folders are gone: drop their now empty parents (rmdir fails on anything left).
      for (const loc of ['app-data', 'sibling'] as const) await rmdir(worktrees.root(p.id, p.path, loc)).catch(() => undefined);
    }
    await lsp.stopUnder(p.path);
    await lsp.recheck();
    await git.unwatchProject(p.id);
  });
  // After the agents are gone, so host code that reacts to them cannot leave a state behind.
  projects.onRemoved((p) => extensions.projectRemoved(p.id));
  projects.onRemoved((p) => vaultAccess.projectRemoved(p));

  // ---------------------------------------------------------------- startup
  // Each await here holds up the first window: marked for the `startup phases` log line (reliability.md).
  const startup = ctx.startup;
  startup?.mark('services.build');

  const list = await projects.restore();
  startup?.mark('projects.restore');
  // Ready worktrees from the last run: gone folders are dropped, what is over the limit is deleted (in the background).
  pool.restore();
  // Worktree folders a program kept us from deleting: every 5 minutes (backoff per folder); the start-up try of every
  // one of them runs in the background once agents are restored (startup-cleanup.ts).
  if (platform.background) cleanupScheduler.start();
  try {
    // Older token samples are summed per day into usage_daily first (the Usage screen's year view); plan-usage
    // readings older than 90 days go.
    compactStoreHistory(store);
  } catch (err) {
    ctx.log.warn('event compaction failed', err);
  }
  startup?.mark('compact');
  await artifacts.rescan(list.map((p) => ({ id: p.id, path: p.path }))).catch((err) => ctx.log.warn('artifact rescan failed', err));
  startup?.mark('artifacts.rescan');
  // The agent → card index, before agents are restored (their summaries are followed from here on).
  await boardFollow.start().catch((err) => ctx.log.warn('board follow index failed', err));
  startup?.mark('boardFollow.start');
  late.boardFollow = boardFollow;
  await extensions.start().catch((err) => ctx.log.error('extensions failed to start', err));
  startup?.mark('extensions.start');
  await agents.restore();
  // Agents that waited for the Vault when oIDE stopped: it is locked now, and the unlock sees to them.
  vaultAsks.restore(agents.supervisor.list());
  agents.vaultRestored();
  startup?.mark('agents.restore');
  // Before anything can archive an agent (the window, Autopilot, the reviewer recovery): keys of archives a quit cut short.
  git.dropStaleCleanupKeys();
  // In the background, not before the window opens (none of it is needed first): pending folder deletes, then each
  // project's `git worktree prune` and orphan scan (2 at a time), then the worktree trash and archived agents' worktrees.
  // "Project folder not found" is reported at once. Nothing below needs the prune: a new worktree never takes a path or
  // branch git still lists, and Unarchive prunes its project itself (WorktreeManager.restore).
  const startupCleanup = runStartupCleanup({
    runPendingAtStart: async () => {
      queueAtStart = true;
      try {
        return await cleanupScheduler.runAtStart();
      } finally {
        queueAtStart = false;
      }
    },
    projects: list,
    exists: existsSync,
    prune: (path) => worktrees.prune(path),
    orphans: (p) => {
      const known = [...store.agents.list({ projectId: p.id }).flatMap((a) => (a.worktreePath ? [a.worktreePath] : [])), ...pool.paths(p.id)];
      return worktrees.orphans(p.path, p.id, known);
    },
    sweeps: [
      // Folders a quit left in the worktree trash (their worktrees were already removed); queued folders are skipped.
      { name: 'sweeping the worktree trash', run: () => treeDeleter.sweepTrash((p) => cleanup.find(p) !== undefined) },
      // Archived agents' worktree deletes (cleanup "After 7 days", or one a quit interrupted).
      { name: 'archived worktree sweep', run: () => git.sweepArchived(Date.now()) },
    ],
    notify,
    log: ctx.log,
    // Set first by dispose.
    stopped: () => cleanupScheduler.stopped,
  }).catch((err: unknown) => ctx.log.warn('start-up worktree cleanup failed', err));
  // Restored agents on a card: followed from where they are (agents from an older build are baselined).
  boardFollow.afterRestore();
  // Restored agents on a card: baselined (first seen) or compared with what they last received.
  cardChanges.prune();
  late.cardChanges = cardChanges;
  cardChanges.boardChanged(undefined);
  // agy's used-up quota outlives a restart on the agents that wait for it (ADR 0030); the next turn that goes through clears it.
  for (const [provider, svc] of [['antigravity', agy], ['codex', codex]] as const) {
    const resets = agents.list().flatMap((a) => (providerOf(a) === provider && a.status === 'rate-limited' && a.rateLimitResetAt && a.rateLimitResetAt > Date.now() ? [a.rateLimitResetAt] : []));
    if (resets.length) svc.noteRateLimit(Math.max(...resets));
  }
  // After restore: retrievals whose agent is gone or ended fail; the rest keep going.
  startup?.mark('agents.afterRestore');
  await retrieval.recover().catch((err) => ctx.log.warn('artifact retrieval recovery failed', err));
  startup?.mark('retrieval.recover');
  // Video export sessions live on their agents (`videoExport`): watched from here, stale staging dropped.
  await videoExport.recover().catch((err) => ctx.log.warn('video export recovery failed', err));
  startup?.mark('videoExport.recover');
  // Reviewers left from the last run have no review any more: archived, worktrees deleted (in the background).
  await reviewer.recover().catch((err) => ctx.log.warn('reviewer recovery failed', err));
  startup?.mark('reviewer.recover');
  // A gate step that was running when oIDE quit has nobody to finish it: handed over with the reason.
  verification.recover();
  // After restore: agents that were running count, and cards they hold are not started again.
  autopilot.start();
  prewarmer.start();
  localLanding.start();
  // Times that passed while oIDE was closed are missed (never caught up).
  void schedules.start();
  // Settings › Orchestrator on: its conversation comes back (the CLI resumes the same session), in web mode too.
  if (settings.get().orchestrator.enabled) void orchestrator.start().catch((err) => ctx.log.warn('orchestrator start failed', err));
  void cli.ensure().catch((err) => ctx.log.warn('CLI detection failed', err));
  void agy.ensure().catch((err) => ctx.log.warn('Antigravity CLI detection failed', err));
  void codex.ensure().catch((err) => ctx.log.warn('Codex CLI detection failed', err));

  const usedBefore = () => profileUsedBefore({ projects: list.length, privacy: store.settings.get().privacy });
  // Before WhatsNewService (below), which records its version at once: without a version setup knows a new profile.
  const setup = new SetupService({ kv: store.ui.kv, usedBefore, changed: (s) => ctx.emit('setup.changed', s), log: ctx.log });
  if (platform.setupLeft) setup.update({ left: true, tabShown: false });

  let disposed = false;
  const services: Services = {
    platform,
    terminals: opts.terminals,
    store,
    secrets,
    vault,
    vaultPerson,
    modelKeys,
    mcpTokens,
    vaultSystem,
    vaultEntries,
    vaultClipboard,
    vaultAccess,
    vaultAsks,
    worktrees,
    pool,
    artifacts,
    mcp,
    cli,
    agy,
    codex,
    accounts,
    projects,
    agents,
    git,
    checks,
    extensions,
    lsp,
    npm: new NpmRegistryService({ ...(platform.fetch ? { fetch: platform.fetch } : {}), enabled: () => store.settings.get().editor.npmVersions, log: ctx.log }),
    retrieval,
    artifactAgents,
    videoExport,
    research,
    agentStarter,
    boardFollow,
    cardChanges,
    autopilot,
    mainFix,
    localLanding,
    schedules,
    issueSync,
    mainCi,
    reviewer,
    verification,
    budget,
    thumbnails,
    capture,
    designCompare,
    artifactNetwork,
    previewDrafts,
    humanPaths,
    orchestrator,
    orchestratorPlans,
    orchestratorHandover,
    confirmations,
    drive,
    voiceAvailable,
    voice,
    voicePresses,
    voiceOut,
    voiceSetup,
    cleanup: cleanupScheduler,
    ...(findHolders ? { findHolders } : {}),
    mcpPort: () => mcpPort,
    picked,
    pickedCli,
    openFiles: new OpenFiles({
      roots: ctx.roots,
      checkouts: { agents, projects },
      log: ctx.log,
      notify: (count) => {
        (ctx.emitActive ?? ctx.emit)('files.openRequested', { count });
        const w = ctx.getWindow();
        if (w && !w.isDestroyed()) {
          if (w.isMinimized()) w.restore();
          w.show();
          w.focus();
        }
      },
      track: (props) => ctx.telemetry?.service.track('files_opened_from_outside', props),
    }),
    setup,
    // Before any window asks: a fresh profile records its version now, so it never sees What's new.
    whatsNew: new WhatsNewService({
      currentVersion: ctx.appVersion,
      changelog: bundledChangelog(),
      kv: store.ui.kv,
      usedBefore,
      onClosed: (e) => void ctx.telemetry?.service.track('whats_new_closed', { via: e.via, releases: countBucket(e.releases) }),
    }),
    notices,
    startupCleanup,
    flushNotices() {
      noticesFlushed = true;
      for (const n of notices.splice(0)) ctx.emit('notify', n);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      vaultRuns.dispose();
      vaultSshRuns.dispose();
      vaultFetches.dispose();
      vault.dispose();
      await vaultClipboard.dispose();
      cleanupScheduler.stop();
      orphans.stop();
      // Trash folders not deleted yet are swept at the next start.
      treeDeleter.dispose();
      // First: nothing starts while oIDE shuts down.
      autopilot.dispose();
      const prewarmStopped = prewarmer.dispose();
      await vaultSockets.dispose();
      mainFix.dispose();
      schedules.dispose();
      await localLanding.dispose();
      powerOff?.();
      // Before agents stop: a running retrieval must not fail on the stop at quit (it resumes next start).
      retrieval.dispose();
      videoExport.dispose();
      reviewer.dispose();
      overlapNotices.dispose();
      landedNotices.dispose();
      // Before agents stop: their exits at quit are not crashes to restart.
      orchestrator.dispose();
      voiceSetup.dispose();
      voice.dispose();
      orchestratorHeard.dispose();
      voiceOut.dispose();
      confirmations.dispose();
      // No new board moves; the ones queued (a merge just before quit) are written before the store closes.
      boardFollow.dispose();
      await Promise.race([boardFollow.idle(), new Promise((r) => setTimeout(r, 5_000).unref?.())]);
      cardChanges.dispose();
      verification.dispose();
      artifactNetwork.dispose();
      previewDrafts.clearAll();
      // Check commands run in worktrees: end them before agents and watchers let go of the folders.
      await checks.dispose().catch(() => undefined);
      await baseChecks.dispose().catch(() => undefined);
      await landingChecks.dispose().catch(() => undefined);
      await gateBatchChecks.dispose().catch(() => undefined);
      await prewarmStopped.catch(() => undefined);
      // In one step with the shutdown, which closes the agents' connections first: no CLI gets an answer and goes on.
      vaultAsks.dispose();
      await agents.shutdown().catch((err) => ctx.log.warn('agent shutdown failed', err));
      // After agents: closes watchers and waits for in-flight git work, so nothing holds files
      // in a worktree when the process exits or the caller deletes it.
      // The watcher process ends right after git began: a frozen one would keep git waiting for its answers.
      const gitStopped = git.dispose();
      await Promise.allSettled([gitStopped, fileWatcher?.dispose()]);
      await lsp.dispose().catch(() => undefined);
      await extensions.dispose().catch(() => undefined);
      // Before the store closes: its throttled push reads tokens today from the database.
      accounts.dispose();
      pool.close();
      store.close();
    },
  };
  return services;
}

/** Absolute Node for the stdio MCP launcher, or undefined (then secrets fall back to env). */
function nodeForLauncher(): string | undefined {
  const n = process.versions.electron ? resolveTool('node') : process.execPath;
  return isAbsolute(n) ? n : undefined;
}

// ---------------------------------------------------------------- artifact preview protocol

export { ARTIFACT_SCHEME } from './artifact-scheme.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.excalidraw': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** The content type main serves an artifact file with, by its extension (unknown: octet-stream). */
export function artifactMimeOf(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/** The artifact preview CSP (artifact-network.ts, ADR 0032): re-exported for the protocol handlers. */
export { ARTIFACT_CSP, artifactCsp } from './artifact-network.js';

/**
 * Resolve `oide-artifact://<id>/<path>` to a file of the artifact's current version (any file: a
 * multi-file design's pages, styles and images, ADR 0014), or null. Refuses `..`, symlinks out of the
 * folder, the `.versions` folder, `artifact.json`, oIDE's other reserved names (`.staging`,
 * `__oide`), and every file of an artifact still at version 0 (nothing retrieved yet).
 */
export function resolveArtifactUrl(artifacts: ArtifactStore, url: string): { file: string; mime: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:`) return null;
  const id = decodeURIComponent(u.hostname || u.host);
  let dir: string;
  try {
    // `.native`: the OS's own answer, which expands Windows 8.3 short names (the JS one keeps them).
    dir = realpathSync.native(artifacts.dirOf(id));
    if (typeof artifacts.metaOf === 'function' && artifacts.metaOf(id).version === 0) return null;
  } catch {
    return null;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
  return fileInsideFolder(dir, rel);
}

/**
 * A file at `rel` inside the folder `dir` (already a real path), or null: the checks of SEC-17 and
 * SEC-32 that every preview request goes through. `noLinks` also refuses a path with a symbolic link
 * (or junction) in any component, even one that stays inside (past versions, ADR 0048).
 */
export function fileInsideFolder(dir: string, rel: string, opts: { noLinks?: boolean } = {}): { file: string; mime: string } | null {
  // SEC-17: Windows and macOS file systems ignore case (and Windows trailing dots/spaces), so the
  // deny checks compare a normalised form, and run again on the real path below.
  const fold = (s: string) => s.toLowerCase().replace(/[. ]+$/, '');
  const denied = (p: string) => {
    const segs = p.split(/[\\/]/).filter(Boolean).map(fold);
    return (
      // `~<digit>` is a Windows 8.3 short name (`VERSIO~1` is `.versions`): never needed by a page.
      segs.some((seg) => seg === '..' || seg === '.versions' || /~\d/.test(seg)) ||
      (segs.length === 1 && segs[0] === 'artifact.json') ||
      segs[0] === '.staging' ||
      segs[0] === '__oide'
    );
  };
  // SEC-32: `%5C` decodes to a backslash, so `/%5C%5Chost%5Cshare` would be a UNC path. Refuse
  // backslashes and anything not lexically inside the folder before the file system is touched
  // (realpath of `\\host\share` is an SMB connection that hands over the user's NTLM hash).
  if (!rel || rel.includes('\0') || rel.includes('\\') || denied(rel)) return null;
  const candidate = resolve(dir, rel);
  const lexical = relative(dir, candidate);
  if (!lexical || lexical.startsWith('..') || isAbsolute(lexical)) return null;
  if (opts.noLinks) {
    let cur = dir;
    for (const part of lexical.split(sep)) {
      cur = join(cur, part);
      try {
        if (lstatSync(cur).isSymbolicLink()) return null;
      } catch {
        return null;
      }
    }
  }
  let real: string;
  try {
    real = realpathSync.native(candidate);
  } catch {
    return null;
  }
  const r = relative(dir, real);
  if (!r || r.startsWith('..') || r.includes(`..${sep}`) || resolve(dir, r) !== real || denied(r)) return null;
  if (!statSync(real).isFile()) return null;
  return { file: real, mime: artifactMimeOf(real) };
}
