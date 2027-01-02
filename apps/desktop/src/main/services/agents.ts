import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { LaunchError, Supervisor, WORKTREE_GONE, type AgentDriver, type DesignRulesRef, type EventSink, type PermissionBroker, type SecretProvider, type SettingsProvider, type WorktreeProvider, type WorktreeResult } from '@oide/agent-core';
import { BranchGoneError, Git, WorktreePathTakenError, isInside, pathKey, readPrConventions, samePath, type CreatedWorktree, type CreateWorktreeOptions, type WorktreeManager } from '@oide/git';
import type { OideMcpServer } from '@oide/mcp-server';
import { ENTRY_FILES, entryFileOf, readOideFile, type PlanUsageRepo, type SettingsService, type Store } from '@oide/store';
import { askedQuestions, bareModelFamily, budgetHeld, landingModeOf, notificationsPausedUntil, cleanAgentTitle, DEFAULT_ACCOUNT, isArtifactConversation, isEmptyOideBoard, isOverBudget, overBudgetText, providerOf, waitsAfterAutoBlock, isImportStubContent, modelFamilyOf, needsPerson, restsOnVault, isSafeArtifactPath, LEGACY_IMPORT_STUB_MAX_BYTES, repairAgentSummary, type AgentEvent, type AgentSpec, type AgentSpecInput, type AgentStatus, type AgentSummary, type ArchiveReason, type ArtifactKind, type AutoBlocked, type Effort, type ModelFamily, type FlowDispatch, type FlowEventKind, type FlowGateBatch, type MessageAttachment, type PermissionAnswer, type PermissionMode, type Project, type Settings, type UserMessage, type VaultNotice, type VaultNotWoken, ORCHESTRATOR_HOME_ID } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError } from '../ipc/router.js';
import type { ModelKeys } from '../security/model-keys.js';
import { isLockedFileError, isRetryableDeleteError, lockedFolderMessage, type CleanupQueue } from '../reliability/cleanup-queue.js';
import { describeHolders, primaryCategory, type FindHoldersOptions, type HolderResult } from '../reliability/folder-holders.js';
import type { Redactor } from '../reliability/redact.js';
import { BufferedWriter, StorageErrorReporter } from '../reliability/storage-errors.js';
import { runAgentSetup, type AgentSetupDeps } from './agent-setup.js';
import { noteAgentSetup } from './setup-times.js';
import { titleFromGoal } from './agent-starter.js';
import { assertArtifactConversationRoom, liveArtifactAgents } from './artifact-agent.js';
import { copyAttachments, pickedFiles, validateAttachments } from './attachments.js';
import { setupKeyAt } from './default-setup.js';
import { noteSetupRecord } from './setup-record.js';
import type { AccountsService } from './accounts.js';
import type { ChecksService } from './checks.js';
import type { VerificationService } from './verification.js';
import type { CardBudgetService } from './card-budget.js';
import type { AgyCliService, CliService, CodexCliService, ProviderCliService } from './cli.js';
import type { ExtensionsService } from './extensions.js';
import { FlowWaits } from './flow-waits.js';
import type { GitService } from './git.js';
import { JobEndHold } from './job-end-hold.js';
import type { Platform } from './platform.js';
import type { ProjectsService } from './projects.js';
import type { VaultPush } from './vault/push.js';
import { VaultWaitNotices, whoWaits } from './vault/wait-notices.js';
import { UNKNOWN_SETUP_KEY, isBuilder, type WorktreePool } from './worktree-pool.js';

/** Claude Code's edit tools, and Antigravity's (`edit_file` / `write_file`, path in `Path`). */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit_file', 'write_file']);
const ACTIVE: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);
const RESUME_KEY = 'agents:resume-on-start';
const MCP_DOWN = "oIDE's MCP server is not running, so agents cannot ask for permission. Restart oIDE.";
const WORKTREE_BEING_DELETED = 'Its worktree is still being deleted after the merge. Try again in a moment.';
/** Unarchive could not make the worktree again in its old folder (the only one where the CLI finds its session). */
export const worktreeFolderTaken = (branch: string) => `Its worktree was deleted and its folder is in use now, so this session cannot be resumed. Its branch ${branch} is kept.`;
/** The old folder only holds files the cleanup could not delete (something held them). */
export const worktreeFolderLeftover = (branch: string) =>
  `Its worktree was deleted, but files are still left in its old folder, so it cannot be made again there yet. Its branch ${branch} is kept: once that folder is gone, archive and unarchive it again.`;
/** Statuses an agent can be archived from by hand: its process is not working on a turn. */
/** The cleanup key's reason for a worktree delete the archive decided (Discard is the person's own, as by hand). */
const DECIDED_REASON = { merged: 'merged', discarded: 'archived-by-user', completed: 'completed', 'archived-by-user': 'archived-by-user' } as const satisfies Record<ArchiveReason, 'merged' | 'completed' | 'archived-by-user'>;
const ARCHIVABLE: ReadonlySet<AgentStatus> = new Set(['has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'paused', 'stopped', 'rate-limited', 'error', 'done']);
/** How long after a stop the leftover-process check waits (taskkill /T finishing). */
const LEFTOVER_CHECK_DELAY_MS = 3000;

export interface ArchivedPage {
  items: AgentSummary[];
  total: number;
  nextCursor?: { at: number; id: string };
}

/**
 * The broker every launch goes through (spawn, resume after restart, relaunch on a mode change):
 * it refuses to launch while oIDE's MCP server is down (no permission-prompt server), and
 * registers each agent's MCP secret and secret env with the log redactor.
 */
export function guardedBroker(mcp: PermissionBroker, opts: { mcpReady?: () => boolean; redactor?: Redactor }): PermissionBroker {
  return {
    async registerAgent(agentId, handlers, extraServers, options) {
      if (opts.mcpReady && !opts.mcpReady()) throw new LaunchError(MCP_DOWN);
      for (const v of Object.values(options?.secretEnv ?? {})) opts.redactor?.addSecret(v);
      const reg = await mcp.registerAgent(agentId, handlers, extraServers, options);
      for (const v of Object.values(reg.env ?? {})) opts.redactor?.addSecret(v);
      return reg;
    },
    unregisterAgent: (agentId) => mcp.unregisterAgent(agentId),
    answer: (requestId, answer) => mcp.answer(requestId, answer),
    // ACP agents (Antigravity, ADR 0030) ask through the same pending prompts.
    ...(mcp.requestPermission ? { requestPermission: mcp.requestPermission.bind(mcp) } : {}),
  };
}

function safeJson(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Which files each agent is changing right now (from its Edit/Write tool calls), relative to its checkout. */
export class EditTracker {
  private readonly byAgent = new Map<string, { root: string; projectId: string; files: Set<string> }>();

  note(agent: AgentSummary, filePath: string): void {
    if (!agent.worktreePath) return;
    const abs = isAbsolute(filePath) ? filePath : resolve(agent.worktreePath, filePath);
    if (!isInside(agent.worktreePath, abs)) return;
    const rel = relative(agent.worktreePath, abs).split('\\').join('/');
    let e = this.byAgent.get(agent.id);
    if (!e) this.byAgent.set(agent.id, (e = { root: agent.worktreePath, projectId: agent.projectId, files: new Set() }));
    e.files.add(pathKey(rel));
  }

  clear(agentId: string): void {
    this.byAgent.delete(agentId);
  }

  /** Agents editing the same project-relative file as `abs` (in any checkout of the project). */
  agentsFor(abs: string, checkout: { root: string; projectId: string }): string[] {
    const rel = pathKey(relative(checkout.root, abs).split('\\').join('/'));
    const out: string[] = [];
    for (const [id, e] of this.byAgent) if (e.projectId === checkout.projectId && e.files.has(rel)) out.push(id);
    return out;
  }
}

export interface AgentsServiceOptions {
  ctx: MainContext;
  store: Store;
  settings: SettingsService;
  modelKeys: Pick<ModelKeys, 'state' | 'use'>;
  worktrees: WorktreeManager;
  /** Warm worktrees: finished builders' worktrees kept for the next ones (worktree-pool.ts). Absent: none are kept. */
  pool?: WorktreePool;
  mcp: OideMcpServer;
  projects: ProjectsService;
  cli: CliService;
  /** The Antigravity CLI (ADR 0030). Without it Antigravity agents cannot start. */
  agy?: AgyCliService;
  /** The Codex CLI (ADR 0040). Without it Codex agents cannot start. */
  codex?: CodexCliService;
  /** Claude Code accounts (ADR 0021): config folder per account, plan usage and sign-in per account. */
  accounts?: AccountsService;
  platform: Platform;
  /** Worktree folders to delete later when a program holds them open (retried in the background and at start). */
  cleanup?: CleanupQueue;
  /** Which programs hold a folder open (reliability/folder-holders.ts). Unset: messages stay generic. */
  findHolders?: (dir: string, opts?: FindHoldersOptions) => Promise<HolderResult>;
  /** False when oIDE's MCP server could not start (agents need it for permission prompts). */
  mcpReady?: () => boolean;
  /** Set after construction (cycle). */
  extensions?: ExtensionsService;
  git?: GitService;
  driver?: AgentDriver;
  /** Antigravity driver override (tests). */
  agyDriver?: AgentDriver;
  /** Codex driver override (tests). */
  codexDriver?: AgentDriver;
  /** `Services.picked`: paths picked in a native dialog or dropped this session (attachments may use only these). */
  picked?: Set<string>;
  /** A design's rules for its artifact agent's contract (services/design-rules.ts). Unset: no rules line. */
  designRules?: (artifactId: string) => Promise<DesignRulesRef | undefined>;
  /** Nobody has answered this request to the Vault yet (`VaultAccess.isOpen`). Unset: none is ever over. */
  vaultRequestOpen?: (request: string) => boolean;
}

/**
 * A desktop notification about agent `s` was clicked: bring the window forward. An artifact agent
 * lives in its artifact's Agent panel, not on the Wall (ADR 0017, amendment 2026-12-07): that window
 * opens the artifact (`artifacts.openRequested`) with the prompt or the turn in its panel. The orchestrator
 * (ADR 0059) has no tile either: that window opens its panel, where its permission prompt is answered.
 */
export function showAgentFromNotification(ctx: Pick<MainContext, 'getWindow' | 'emit' | 'emitActive'>, s: Pick<AgentSummary, 'id' | 'artifactId' | 'purpose' | 'kind'>): void {
  const w = ctx.getWindow();
  if (!w || w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  w.focus();
  if (s.kind === 'orchestrator') {
    (ctx.emitActive ?? ctx.emit)('orchestrator.event', { kind: 'open-panel' });
    return;
  }
  // A video export session (ADR 0052) is a Wall session: the window comes forward, nothing opens its design.
  if (s.artifactId && isArtifactConversation(s)) (ctx.emitActive ?? ctx.emit)('artifacts.openRequested', { id: s.artifactId, agentId: s.id });
}

/**
 * The family whose Latest an agent's `init` tells about: a Claude Code agent started with a bare alias (`opus`), so the
 * CLI picked the model. Not a pinned id, a custom model or another CLI, and not Plan mode, where the CLI may switch
 * models by itself. A model of another family is no answer either: the agent was just moved to this alias and its old
 * process is still finishing.
 */
export function latestFamilyOf(spec: AgentSpec | undefined, e: Pick<Extract<AgentEvent, { type: 'init' }>, 'model' | 'permissionMode'>): ModelFamily | undefined {
  if (!spec || providerOf(spec) !== 'claude' || spec.customModel || e.permissionMode === 'plan' || !e.model) return undefined;
  const family = bareModelFamily(spec.strategy.lead.model);
  const ran = modelFamilyOf(e.model);
  return ran === family || ran === 'other' ? family : undefined;
}

/**
 * Keep a Codex plan-usage reading in the plan-usage history (`codex`, window as the event names it: `<minutes>m`).
 * Claude Code accounts record theirs in AccountsService; Antigravity reports none. Never throws.
 */
export function recordProviderPlanUsage(repo: PlanUsageRepo, provider: string, e: Extract<AgentEvent, { type: 'plan-usage' }>): void {
  if (provider !== 'codex' || typeof e.utilization !== 'number') return;
  try {
    repo.add({ ts: e.ts, subscription: 'codex', window: (e.window || 'plan').slice(0, 64), utilization: Math.min(10, Math.max(0, e.utilization)), ...(e.resetsAt !== undefined ? { resetsAt: e.resetsAt } : {}) });
  } catch {
    /* a reading the store refuses (an odd value) is left out of the history */
  }
}

/**
 * A gate end that says nothing new to the person: a re-verify on its own that ended Verified (or found
 * nothing to check), or a submit Verified again whose only change since it was last Verified is main
 * merged in (`mergeOnly`). Failures always speak.
 */
export function quietGateEnd(end: { outcome: string; again?: boolean; mergeOnly?: boolean }): boolean {
  if (end.again && (end.outcome === 'verified' || end.outcome === 'skipped')) return true;
  return !!end.mergeOnly && end.outcome === 'verified';
}

/**
 * What Auto mode blocked, for its notice: "Auto mode blocked run curl … | python" (the prompt's summary, its first
 * word lower-cased when it is a plain word), and how many more when it blocked several.
 */
export function autoBlockedText(b: AutoBlocked): string {
  const s = b.last.summary.replace(/\s+/g, ' ').trim().slice(0, 200);
  const what = /^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s || `a ${b.last.tool} call`;
  return `Auto mode blocked ${what}${b.count > 1 ? ` (and ${b.count - 1} more)` : ''}`;
}

/** Do not disturb is on (Settings › agents.notifications.snoozedUntil is in the future). */
export function notificationsSnoozed(n: { snoozedUntil?: number }, now = Date.now()): boolean {
  return notificationsPausedUntil(n, now) !== undefined;
}

/**
 * The supervisor plus every port it needs: worktrees per `WorkIn` (setup only for trusted
 * projects), an event sink over the store that also fans out to the renderer, settings merged with
 * `.oide/` under workspace trust, extension tools, the keychain for custom model keys. Also raises
 * desktop notifications and tracks which files agents are editing.
 */
/** Statuses at which GitService.notePushedTo looks whether the agent pushed its work to another branch's PR. */
const PUSHED_TO_FROM: ReadonlySet<AgentSummary['status']> = new Set(['ready-for-review', 'has-question', 'turn-ended', 'waiting-on-job', 'done', 'stopped']);

/**
 * Builders are asked for a pull request draft (`LaunchContext.prDraft`) unless their project's How work lands
 * is Merge into main: the local merge queue lands the work there and oIDE opens no pull request. Open PR by
 * hand still works without a draft (`composePr` falls back to the project's template or a plain draft).
 */
export function prDraftFor(settings: Settings, projectId: string): boolean {
  return landingModeOf(settings, projectId) !== 'merge_main';
}

/**
 * `AgentSpec.purpose` is set only by main's video export service (ADR 0052, `opts.videoExport`): never from
 * Spawn, the Agent panel (`artifacts.startAgent`) or an agent (`invalid_input`). Such an agent is one Claude Code
 * artifact agent of its design, in its scratch folder, never in Bypass and nothing else oIDE starts.
 * `purpose: 'research'` (ADR 0056) likewise only from main's research paths (`opts.research`: `artifacts.startResearch`
 * and a new conversation on a research record): one Claude Code artifact agent of its record, never in Bypass.
 */
export function assertSpawnPurpose(input: AgentSpecInput, opts: { artifactAgent?: boolean; videoExport?: boolean; boardTriage?: boolean; research?: boolean }): void {
  assertSpawnTriage(input, opts);
  // `AgentSpec.kind` (the orchestrator, ADR 0059) is set only by main's orchestrator service, which does not spawn through here.
  if (input.kind !== undefined) throw new IpcError('The orchestrator starts only from Settings › Orchestrator.', 'invalid_input');
  if (input.purpose === 'research' || opts.research) {
    if (
      !opts.research ||
      opts.videoExport ||
      input.purpose !== 'research' ||
      !opts.artifactAgent ||
      input.workIn !== 'artifact-folder' ||
      !input.artifactId ||
      providerOf(input) !== 'claude' ||
      input.mode === 'bypassPermissions' ||
      (input.attempts ?? 1) > 1 ||
      input.boardPlan !== undefined ||
      input.startedBy !== undefined ||
      input.autopilot !== undefined ||
      input.schedule !== undefined ||
      input.reviewOf !== undefined
    ) {
      throw new IpcError(
        opts.research ? 'A research agent is one Claude Code agent in its record’s scratch folder, never in Bypass.' : 'A research agent starts only from Research with an agent….',
        'invalid_input',
      );
    }
    return;
  }
  if (input.purpose !== undefined && !opts.videoExport) throw new IpcError('A video export agent starts only from a design’s Export video….', 'invalid_input');
  if (
    opts.videoExport &&
    (input.purpose !== 'video-export' ||
      !opts.artifactAgent ||
      input.workIn !== 'artifact-folder' ||
      !input.artifactId ||
      providerOf(input) !== 'claude' ||
      input.mode === 'bypassPermissions' ||
      (input.attempts ?? 1) > 1 ||
      input.boardPlan !== undefined ||
      input.startedBy !== undefined ||
      input.autopilot !== undefined ||
      input.schedule !== undefined ||
      input.reviewOf !== undefined)
  ) {
    throw new IpcError('A video export agent is one Claude Code agent in its design’s scratch folder, never in Bypass.', 'invalid_input');
  }
}

/**
 * `AgentSpec.boardTriage` (ADR 0057): only main's board triage starts a triage agent (`opts.boardTriage`); from
 * Spawn, the Agent panel, an agent or an extension it is `forbidden`. Such an agent is one Claude Code artifact
 * agent of its board, in the board's artifact folder, never in Bypass and nothing else oIDE starts.
 */
export function assertSpawnTriage(input: AgentSpecInput, opts: { artifactAgent?: boolean; boardTriage?: boolean }): void {
  if (input.boardTriage !== undefined && !opts.boardTriage) throw new IpcError('Only Autopilot triage starts a triage agent.', 'forbidden');
  if (
    opts.boardTriage &&
    (input.boardTriage !== true ||
      !opts.artifactAgent ||
      input.workIn !== 'artifact-folder' ||
      !input.artifactId ||
      providerOf(input) !== 'claude' ||
      input.mode === 'bypassPermissions' ||
      (input.attempts ?? 1) > 1 ||
      input.boardPlan !== undefined ||
      input.purpose !== undefined ||
      input.startedBy !== undefined ||
      input.autopilot !== undefined ||
      input.schedule !== undefined ||
      input.reviewOf !== undefined)
  ) {
    throw new IpcError("A triage agent is one Claude Code agent in its board's artifact folder, never in Bypass.", 'invalid_input');
  }
}

export class AgentsService {
  readonly supervisor: Supervisor;
  readonly editing = new EditTracker();
  private readonly rows = new Set<string>();
  /**
   * Archived agents whose worktree is being deleted (`removeWorktreeOf`; cleanup "Right away" runs it in
   * the background after Merge answers). Unarchive refuses them until the folder is gone.
   */
  private readonly removing = new Set<string>();
  /** Unarchives in progress (a worktree may be being made again): a second call gets the same answer. */
  private readonly unarchiving = new Map<string, Promise<AgentSummary>>();
  /** Agents being archived as merged or discarded: their worktree may go to the pool instead of being deleted. */
  private readonly mayKeep = new Map<string, 'merged' | 'discarded'>();
  /** Agents that started in a ready worktree (their setup updates what is there): a finished agent's, or one prepared ahead. */
  private readonly reused = new Map<string, 'reused' | 'prewarmed'>();
  private readonly lastStatus = new Map<string, AgentStatus>();
  private readonly jobEnds = new JobEndHold();
  /** The last Auto-mode block each agent's notice told the person about (`autoBlocked.last.toolUseId`): told once. */
  private readonly autoBlockTold = new Map<string, string>();
  private readonly vaultNotices = new VaultWaitNotices((id) => this.o.vaultRequestOpen?.(id) ?? true);
  /** The last summary of each agent that waits for the Vault. */
  private readonly vaultWaiting = new Map<string, AgentSummary>();
  /** From `restore` until the Vault has looked at the agents too (`vaultRestored`): nothing is told yet. */
  private vaultRestoring = false;
  /** Told with the notice of a locked Vault that agents wait for (the orchestrator): set by core. */
  vaultLockedNotice: ((agents: readonly AgentSummary[]) => void) | undefined;
  /** The alerts on a phone (`followVaultWaits`). */
  private vaultPush: VaultPush | undefined;
  /** Agents whose summary failed the contract (logged once each; repaired or left out of `agents.list`). */
  private readonly contractWarned = new Set<string>();
  /** Agents restore() did not resume because the MCP server was down: still resumed on the next start. */
  private deferredResume: string[] = [];
  /** Agents with a leftover-process check pending (one at a time each). */
  private readonly leftoverChecks = new Set<string>();
  extensions: ExtensionsService | undefined;
  git: GitService | undefined;
  /** Measured checks (set by core after construction): runs on submit, cancels when the agent works. */
  checks: ChecksService | undefined;
  /** Agents whose `started` flow event this run has written (or found written). */
  private readonly flowStarted = new Set<string>();
  /** When this service started: agents spawned before it get their spawn time as `started`. */
  private readonly bootAt = Date.now();
  /** Agents left out of the flow besides reviewers and artifact agents (retrieval agents, `excludeFromFlow`). */
  private readonly noFlow = new Set<string>();
  /** Waits inside a session for Usage › Flow (a running slot, a person's answer, a review), timed in memory. */
  readonly flowWaits = new FlowWaits({ note: (id, kind, ms, at) => this.noteFlow(id, kind, { at, value: ms }), bootAt: this.bootAt });
  /** The verification gate (set by core): checks, review, send back, until Verified (ADR 0036). */
  verification: VerificationService | undefined;
  /** Budget per card (set by core, ADR 0039): pauses unattended work that goes over after its turn. */
  budget: CardBudgetService | undefined;
  /** Set by core once AgentStarterService exists: may this agent start agents (ADR 0027)? */
  canStartAgents: ((agentId: string) => boolean) | undefined;
  /** `capture_page` is offered (desktop, ADR 0041): set by core.ts. */
  capturePages: (() => boolean) | undefined;
  /** `web_capture` is offered to research agents (ADR 0062): set by core.ts. */
  webCapture: (() => boolean) | undefined;
  /** There is a Vault, locked or not: set by core. */
  hasVault: (() => boolean) | undefined;
  /** The Vault's SSH agent for an agent (`AgentSockets.open`); set by core. */
  sshAgent: SettingsProvider['sshAgent'];
  /** `research_handoff` is offered to research agents (ADR 0056): set by core.ts. */
  researchHandoff: (() => boolean) | undefined;
  /** Designs linked on the card an agent builds (ADR 0041 amendment): set by core.ts. */
  linkedDesigns: ((spec: AgentSpec, agentId: string) => Promise<readonly string[]>) | undefined;
  /** Let go of a worktree folder before it is deleted (language servers running in it). */
  releaseFolder: ((path: string) => Promise<void>) | undefined;
  /** Fill an artifact agent's new scratch folder before its first turn (the video export service, ADR 0052): set by core.ts. */
  prepareArtifactFolder: ((input: { agentId: string; spec: AgentSpec; path: string }) => Promise<void>) | undefined;
  /** Event appends: a full disk or a locked database queues events (bounded) and tells the user once. */
  private readonly eventWriter: BufferedWriter<{ e: AgentEvent; raw: string | undefined }>;

  constructor(private readonly o: AgentsServiceOptions) {
    this.extensions = o.extensions;
    this.git = o.git;
    this.releaseFolder = undefined;
    this.prepareArtifactFolder = undefined;
    const storeErrors = new StorageErrorReporter({ notify: (level, message) => o.ctx.emit('notify', { level, message }), log: o.ctx.log });
    // A raw line is the stdout line the event was parsed from, so valid JSON: stored as is. Only a
    // `stderr` event can carry a non-JSON line (the parser turns those into stderr), kept as a string.
    this.eventWriter = new BufferedWriter(
      ({ e, raw }) => void (e.type === 'stderr' ? o.store.events.append(e, safeJson(raw)) : o.store.events.appendJson(e, raw)),
      storeErrors,
    );
    this.supervisor = new Supervisor({
      worktrees: this.worktreeProvider(),
      sink: this.eventSink(),
      settings: this.settingsProvider(),
      secrets: this.secretProvider(),
      // Files attached to a message are copied into the agent's folder (`.oide/attachments/`) before they reach the CLI.
      // Those of a goal may have been picked before a restart: the ones saved for this agent count for its copy only.
      attachments: { materialize: ({ agentId, cwd, attachments }) => copyAttachments(cwd, attachments, new Set([...(this.o.picked ?? []), ...o.store.agents.goalAttachments(agentId).picked])) },
      broker: guardedBroker(o.mcp, { ...(o.mcpReady ? { mcpReady: o.mcpReady } : {}), ...(o.ctx.reliability ? { redactor: o.ctx.reliability.logs.redactor } : {}) }),
      ...(o.driver ? { driver: o.driver } : {}),
      ...(o.agyDriver || o.codexDriver ? { drivers: { ...(o.agyDriver ? { antigravity: o.agyDriver } : {}), ...(o.codexDriver ? { codex: o.codexDriver } : {}) } } : {}),
      log: (m, d) => o.ctx.log.debug('[supervisor]', m, d ?? ''),
    });
    this.supervisor.on('summary', (s) => this.onSummary(s));
    this.supervisor.on('removed', (id) => {
      void this.checks?.forget(id);
      this.verification?.forget(id);
      this.flowStarted.delete(id);
      this.flowWaits.forget(id);
      this.o.pool?.forgetAgent(id);
      this.reused.delete(id);
      this.lastStatus.delete(id);
      this.jobEnds.cancel(id);
      this.autoBlockTold.delete(id);
      if (this.vaultWaiting.delete(id)) this.vaultWaitsChanged();
      this.editing.clear(id);
      this.extensions?.revokeAgent(id);
      o.ctx.emit('agents.removed', { agentId: id });
      this.updateAttention();
    });
    this.supervisor.on('archived', (s) => {
      if (this.vaultWaiting.delete(s.id)) this.vaultWaitsChanged();
      // Flow (Usage › Flow): a merge carries the agent's tokens then, so tokens per merged change
      // survive the 90-day sample retention.
      if (s.archived?.reason === 'merged') this.noteFlow(s.id, 'merged', { at: s.archived.at, value: o.store.usage.totals({ agentId: s.id }).total });
      else if (s.archived?.reason === 'discarded') this.noteFlow(s.id, 'discarded', { at: s.archived.at });
      else if (s.archived) this.noteFlow(s.id, 'archived', { at: s.archived.at });
      this.checks?.noteArchived(s.id);
      this.verification?.forget(s.id);
      this.reused.delete(s.id);
      this.lastStatus.delete(s.id);
      this.jobEnds.cancel(s.id);
      this.autoBlockTold.delete(s.id);
      this.editing.clear(s.id);
      this.extensions?.revokeAgent(s.id);
      const safe = this.contractSafe(s);
      if (safe) o.ctx.emit('agents.archived', safe);
      if (!s.archived?.worktreeRemoved) {
        this.checkLeftovers(s);
        this.letGoOfWorktree(s);
      }
      this.updateAttention();
    });
    // Settings › Notifications › badge on or off: redraw (or clear) the app icon badge at once.
    // Settings › Agents › Max running raised: queued agents start up to the new limit at once (not
    // only when a running one finishes). A lower limit stops no running agent.
    let maxRunning = o.settings.get().agents.maxRunning;
    o.settings.onChange?.((s) => {
      this.updateAttention();
      if (s.agents.maxRunning !== maxRunning) {
        maxRunning = s.agents.maxRunning;
        this.supervisor.limitsChanged();
      }
    });
  }

  // ---------------------------------------------------------------- ports

  /** `<userData>/artifact-agents`: the scratch folders of artifact agents (never inside a repo). */
  get artifactAgentsRoot(): string {
    return join(this.o.ctx.userDataDir, 'artifact-agents');
  }

  /** `<userData>/orchestrator`: the orchestrator's scratch folders (ADR 0059), one per orchestrator agent, never a repo. */
  get orchestratorRoot(): string {
    return join(this.o.ctx.userDataDir, 'orchestrator');
  }

  private artifactAgentFolder(agentId: string): string {
    const safe = agentId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'agent';
    return join(this.artifactAgentsRoot, safe);
  }

  /**
   * Write a file into an artifact agent's scratch folder (a planning agent's design change list, too
   * long for its brief). `name` is a plain file name; the folder is made if the agent has not launched yet.
   */
  async writeArtifactAgentFile(agentId: string, name: string, text: string): Promise<void> {
    const s = this.supervisor.get(agentId);
    if (!s || s.workIn !== 'artifact-folder') throw new IpcError('Only an artifact agent has a scratch folder.', 'invalid_input');
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.startsWith('.')) throw new IpcError('Give a plain file name.', 'invalid_input');
    const dir = this.artifactAgentFolder(agentId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), text, 'utf8');
  }

  private worktreeProvider(): WorktreeProvider {
    const { o } = this;
    return {
      create: async ({ agentId, slug, spec }) => {
        if (spec.kind === 'orchestrator') {
          // The orchestrator (ADR 0059) works in an empty folder of its own, `<userData>/orchestrator/<agentId>`.
          const path = join(this.orchestratorRoot, agentId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'agent');
          await mkdir(path, { recursive: true });
          return { path };
        }
        const p = o.projects.require(spec.projectId);
        if (spec.workIn === 'artifact-folder') {
          // An artifact agent edits its artifact over MCP: it gets an empty folder of its own, never a repo.
          const path = this.artifactAgentFolder(agentId);
          await mkdir(path, { recursive: true });
          // A video export agent's design, screenshots and voice helper, before its first turn (ADR 0052).
          await this.prepareArtifactFolder?.({ agentId, spec, path }).catch((err: unknown) => o.ctx.log.warn('could not prepare the artifact agent folder', err));
          return { path };
        }
        if (spec.workIn === 'project-folder') {
          const sha = await new Git({ cwd: p.path }).revParse('HEAD');
          return { path: p.path, ...(sha ? { baseRef: sha } : {}) };
        }
        const want = this.wantedWorktree(p, slug, spec);
        // A builder of a trusted project starts in a finished one's worktree when one is ready (warm worktrees).
        if (isBuilder(spec)) o.pool?.noteSetup(agentId, 'running');
        const warm = p.trusted && isBuilder(spec) && !o.pool?.isThrowaway(agentId) ? await o.pool?.take(want) : undefined;
        if (warm) this.reused.set(agentId, warm.prewarmed ? 'prewarmed' : 'reused');
        const wt = warm ?? (await o.worktrees.create(want));
        this.openWorktree(wt.path, p);
        return { path: wt.path, branch: wt.branch, baseRef: wt.baseRef };
      },
      // .oide/setup, else the lockfile install (agent-setup.ts); trusted projects and new worktrees only.
      runSetup: async ({ agentId, path, spec, onStart, onOutput, signal }) => {
        const deps: AgentSetupDeps = {
          project: (id) => o.projects.get(id),
          effective: (projectPath) => o.settings.forProject(projectPath, { trusted: true }),
          run: (dir, command, opts) => o.worktrees.runSetup(dir, command, opts),
          log: o.ctx.log,
        };
        // How it ended decides whether this worktree may be kept for another agent: never a failed or half-done one.
        const note = isBuilder(spec) ? o.pool : undefined;
        note?.noteSetup(agentId, 'running');
        const how = this.reused.get(agentId);
        const reused = !!how;
        const r: Awaited<ReturnType<typeof runAgentSetup>> = await runAgentSetup(deps, { path, spec, ...(how ? { how } : {}), ...(onStart ? { onStart } : {}), ...(onOutput ? { onOutput } : {}), ...(signal ? { signal } : {}) }).catch((err: unknown) => {
          // A fresh worktree may still do (the folder was not fit to run in).
          if (!reused) throw err;
          return { ok: false, output: err instanceof Error ? err.message : String(err) };
        });
        // Ended because the agent was removed or archived: not a setup that failed (no timing, no fresh worktree).
        if (signal?.aborted) {
          note?.noteSetup(agentId, 'failed');
          return { ok: false, ...(r.output ? { output: r.output } : {}) };
        }
        // Each setup that ran is timed (setup-times.ts): the project's typical setup, Usage › Flow and `agent_setup`.
        if (r.ran) {
          const telemetry = o.ctx.telemetry?.service;
          noteAgentSetup(
            { kv: o.store.ui.kv, flow: (id, ms) => this.noteFlow(id, 'setup', { value: ms }), ...(telemetry ? { track: (e, p) => telemetry.track(e, p) } : {}), log: o.ctx.log },
            { agentId, projectId: spec.projectId, ok: r.ok, ms: r.ran.ms, how: r.ran.how, at: Date.now() },
          );
        }
        if (!r.ok) {
          const retryIn = reused ? await this.freshInstead(agentId, path, spec, onOutput) : undefined;
          note?.noteSetup(agentId, retryIn ? 'running' : 'failed');
          return { ...r, ...(retryIn ? { retryIn } : {}) };
        }
        const p = note || r.ran ? o.projects.get(spec.projectId) : undefined;
        const key = p?.trusted ? await deps.effective(p.path).then((eff) => setupKeyAt(path, 'HEAD', eff)).catch(() => UNKNOWN_SETUP_KEY) : undefined;
        note?.noteSetup(agentId, 'done', key);
        // What the gate's checks compare with: a merge that changes the lockfile installs again first (checks.ts).
        if (r.ran && key && key !== UNKNOWN_SETUP_KEY) noteSetupRecord(o.store.ui.kv, agentId, { path, key, modules: existsSync(join(path, 'node_modules')) });
        return r;
      },
      remove: async ({ agentId, path, projectId, branch, deleteBranch }) => {
        const scratch = [this.artifactAgentsRoot, this.orchestratorRoot].some((root) => isInside(root, path) && !samePath(path, root));
        if (scratch) {
          await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          o.ctx.roots.remove(path);
          return true;
        }
        const p = o.projects.get(projectId);
        if (!p || samePath(path, p.path)) return false;
        // Handed on already (a quit between that and this agent's summary): the folder is not this agent's to delete.
        if (o.pool && (o.pool.has(path) || this.supervisor.list().some((a) => a.id !== agentId && a.worktreePath && samePath(a.worktreePath, path)))) return 'recycled';
        await this.git?.unwatch(path);
        // Language servers run with the worktree as their folder: Windows cannot delete it under them.
        await this.releaseFolder?.(path).catch(() => undefined);
        const why = this.mayKeep.get(agentId);
        const spec = this.supervisor.spec(agentId) ?? o.store.agents.get(agentId)?.spec;
        const kept = !!o.pool && !!why && !!spec && isBuilder(spec) && (await o.pool.put({ agentId, projectId, path, ...(branch ? { branch } : {}), discarded: why === 'discarded' }));
        if (!kept) {
          await this.deleteWorktreeFolder(p.path, path, deleteBranch ?? true);
          o.pool?.forgetAgent(agentId);
        }
        o.ctx.roots.remove(path);
        this.git?.changed(projectId);
        return kept ? 'recycled' : true;
      },
    };
  }

  /** The worktree of an agent on the Wall: its files may be opened, and a change of one refreshes its diff counts (in a trusted project). */
  private openWorktree(path: string, p: Project): void {
    this.o.ctx.roots.add(path, 'worktree');
    if (p.trusted) this.git?.watch(path, p.id);
  }

  /**
   * An agent archived with its worktree kept: nothing shows its diff counts live any more, so the folder is not watched
   * (Unarchive watches it again). It stays a root, so its files still open. Not while another agent on the Wall works
   * there, and never a project's own folder. Not awaited: a delete of the folder waits for it (`GitService.unwatch`).
   */
  private letGoOfWorktree(s: AgentSummary): void {
    const wt = s.worktreePath;
    if (!wt || !this.git || this.o.projects.list().some((p) => samePath(p.path, wt))) return;
    if (this.supervisor.list().some((a) => a.id !== s.id && a.worktreePath && samePath(a.worktreePath, wt))) return;
    void this.git.unwatch(wt);
  }

  /** What `WorktreeManager.create` and `adopt` need for an agent's worktree. */
  private wantedWorktree(p: Project, slug: string, spec: AgentSpec): CreateWorktreeOptions {
    return {
      projectPath: p.path,
      projectId: p.id,
      agentSlug: slug,
      base: spec.baseRef ?? (spec.workIn === 'worktree-from-current' ? 'current' : 'main'),
      location: this.o.settings.get().agents.worktreeLocation,
      avoidBranches: this.o.store.agents.usedBranches(p.id),
    };
  }

  /**
   * The setup failed in a reused worktree, perhaps on what the agent before left there (a program holding a file in
   * `node_modules`, a broken install): a fresh one for this agent, and the reused one is deleted. Undefined when the
   * agent is no longer starting, or no worktree could be made: the failure stands.
   */
  private async freshInstead(agentId: string, path: string, spec: AgentSpec, onOutput?: (line: string) => void): Promise<WorktreeResult | undefined> {
    const { o } = this;
    const p = o.projects.get(spec.projectId);
    const a = this.supervisor.get(agentId);
    if (!p || a?.status !== 'starting') return undefined;
    let wt: CreatedWorktree;
    try {
      wt = await o.worktrees.create(this.wantedWorktree(p, spec.title, spec));
    } catch (err) {
      o.ctx.log.warn('no fresh worktree after the setup failed in a reused one', { project: p.id, error: err instanceof Error ? err.message : 'error' });
      return undefined;
    }
    onOutput?.('The setup failed in the reused worktree. Starting again in a fresh one.');
    this.reused.delete(agentId);
    this.openWorktree(wt.path, p);
    o.ctx.roots.remove(path);
    await this.git?.unwatch(path);
    await this.releaseFolder?.(path).catch(() => undefined);
    o.pool?.reject({ projectId: p.id, projectPath: p.path, path, ...(a.branch ? { branch: a.branch } : {}) });
    return { path: wt.path, branch: wt.branch, baseRef: wt.baseRef };
  }

  /**
   * Delete a worktree folder. An error that leaves the folder on disk inside oIDE's worktree roots does not fail this:
   * the folder goes into the cleanup queue, which keeps retrying in the background and at start. A program that still
   * holds it open (or Windows denying a file, after `removeTree`'s retries) is named; any other error (a git timeout,
   * `worktree prune` failing, an unexpected errno) is queued as `other`. A folder outside those roots still throws.
   */
  async deleteWorktreeFolder(projectPath: string, path: string, deleteBranch: boolean): Promise<void> {
    const { o } = this;
    try {
      await o.worktrees.remove(projectPath, path, { force: true, deleteBranch });
    } catch (err) {
      if (!o.cleanup || !existsSync(path) || !this.inWorktreeRoots(projectPath, path)) throw err;
      const retryable = isRetryableDeleteError(err);
      const locked = isLockedFileError(err);
      o.cleanup.schedule(path, projectPath, { lastError: locked ? 'locked' : retryable ? 'denied' : 'other' });
      o.ctx.log.warn('worktree folder could not be deleted; retrying in the background', { path, error: err });
      if (retryable) {
        void this.reportStuckFolder(path, locked);
        return;
      }
      o.ctx.emit('notify', { level: 'warning', message: `Could not delete the worktree folder ${path} yet. oIDE keeps trying in the background and at the next start (Settings › Diagnostics).` });
      o.ctx.telemetry?.service.track('worktree_delete_failed', { holder: 'unknown' });
    }
  }

  /** A folder in one of the project's worktree roots (app data or next to the project): oIDE's own to retry. */
  private inWorktreeRoots(projectPath: string, path: string): boolean {
    const p = this.o.projects.list().find((x) => samePath(x.path, projectPath));
    if (!p) return false;
    return (['app-data', 'sibling'] as const).some((loc) => {
      const root = this.o.worktrees.root(p.id, p.path, loc);
      return isInside(root, path) && !samePath(root, path);
    });
  }

  /** Archived agent whose folder went: no longer a root, unless the folder stayed for another agent. */
  private dropRoot(path: string): void {
    if (!existsSync(path)) this.o.ctx.roots.remove(path);
  }

  /**
   * A worktree folder could not be deleted: find who holds it (when a detector is set), tell the
   * user by name, remember the names for Settings › Diagnostics, and count the category.
   */
  private async reportStuckFolder(path: string, locked: boolean): Promise<void> {
    const { o } = this;
    const found = o.findHolders ? await o.findHolders(path, { excludePids: [process.pid] }).catch(() => undefined) : undefined;
    const holders = found?.holders ?? [];
    if (holders.length) {
      o.cleanup?.noteHolders(path, holders);
      o.ctx.log.warn('worktree folder held open', { holders: describeHolders(holders), pids: holders.flatMap((h) => h.pids) });
    } else if (found?.error) o.ctx.log.debug('could not list programs holding the folder', found.error);
    o.ctx.emit('notify', { level: 'warning', message: lockedFolderMessage(path, true, holders, locked || holders.length > 0) });
    o.ctx.telemetry?.service.track('worktree_delete_failed', { holder: primaryCategory(holders) });
  }

  /**
   * After an agent stopped or was archived (its process tree already ended with killTree): warn in
   * the agent's log when other programs still hold its worktree, typically a daemon started from it
   * (`docker` → Docker Desktop). oIDE never ends programs it did not start; this only reports.
   */
  private checkLeftovers(s: AgentSummary): void {
    const { o } = this;
    const wt = s.worktreePath;
    if (!o.findHolders || o.ctx.platform !== 'win32' || !wt || this.leftoverChecks.has(s.id)) return;
    const p = o.projects.get(s.projectId);
    if (!p || samePath(p.path, wt)) return;
    this.leftoverChecks.add(s.id);
    const t = setTimeout(() => {
      void (async () => {
        try {
          if (!existsSync(wt)) return;
          const r = await o.findHolders!(wt, { excludePids: [process.pid] });
          if (r.holders.length) o.ctx.reliability?.logs.agent(s.id).warn('programs still have this worktree open after the agent stopped; oIDE does not stop programs it did not start, and the folder cannot be deleted while they run', { holders: describeHolders(r.holders) });
        } catch {
        } finally {
          this.leftoverChecks.delete(s.id);
        }
      })();
    }, LEFTOVER_CHECK_DELAY_MS);
    t.unref?.();
  }

  /** Ensure the agents row exists before events reference it (foreign key). */
  private ensureRow(agentId: string): boolean {
    if (this.rows.has(agentId)) return true;
    if (this.o.store.agents.get(agentId)) {
      this.rows.add(agentId);
      return true;
    }
    const spec = this.supervisor.spec(agentId);
    const summary = this.supervisor.get(agentId);
    if (!spec || !summary) return false;
    this.o.store.agents.insert({ id: agentId, projectId: spec.projectId, spec, status: summary.status, summary, ...(summary.sessionId ? { sessionId: summary.sessionId } : {}) });
    this.rows.add(agentId);
    return true;
  }

  private eventSink(): EventSink {
    const { o } = this;
    return {
      append: (e, raw) => {
        o.ctx.agentEvents.push(e);
        if (e.type === 'partial') return;
        if (!this.ensureRow(e.agentId)) return;
        this.eventWriter.push({ e, raw });
        if (e.type === 'error') o.ctx.reliability?.logs.agent(e.agentId).warn('agent error event', { code: e.code });
        try {
          this.onEvent(e);
        } catch (err) {
          o.ctx.log.warn('event bookkeeping failed', e.type, err);
        }
      },
      saveSummary: (summary) => {
        if (!this.ensureRow(summary.id)) return;
        o.store.agents.writeSummary(summary);
      },
      saveHeld: (agentId, messages) => {
        if (this.ensureRow(agentId)) o.store.agents.saveHeld(agentId, messages);
      },
      saveFirstAttachments: (agentId, attachments) => {
        if (this.ensureRow(agentId)) o.store.agents.saveGoalAttachments(agentId, attachments, pickedFiles(attachments, o.picked ?? new Set()));
      },
      removeAgent: (agentId) => {
        this.rows.delete(agentId);
        o.store.agents.remove(agentId);
      },
    };
  }

  /** The agent's extra Claude Code account, or undefined for the default one. */
  private accountOf(agentId: string): string | undefined {
    return this.supervisor.spec(agentId)?.accountId;
  }

/**
   * The CLI service of an Antigravity or Codex agent (ADR 0030, ADR 0040): their sign-in and usage are not a Claude
   * Code account's. Undefined for a Claude Code agent.
   */
  private providerCliOf(agentId: string): ProviderCliService | undefined {
    const p = providerOf(this.supervisor.spec(agentId));
    return p === 'antigravity' ? this.o.agy : p === 'codex' ? this.o.codex : undefined;
  }

  private onEvent(e: AgentEvent): void {
    const { o } = this;
    const other = this.providerCliOf(e.agentId);
    const rpc = providerOf(this.supervisor.spec(e.agentId)) !== 'claude';
    if (o.accounts && !rpc && (e.type === 'init' || e.type === 'error' || e.type === 'plan-usage' || e.type === 'rate-limit' || e.type === 'usage')) {
      o.accounts.observe(this.accountOf(e.agentId) ?? DEFAULT_ACCOUNT, e);
    }
    switch (e.type) {
      case 'model-changed': {
        // Whoever changed it (the window, the orchestrator's settings): a restart of oIDE keeps it.
        const spec = this.supervisor.spec(e.agentId);
        if (spec) o.store.agents.saveSpec(e.agentId, spec);
        break;
      }
      case 'usage':
        o.store.usage.add({ agentId: e.agentId, ...(e.parentToolUseId ? { subagentId: e.parentToolUseId } : {}), ts: e.ts, ...(e.model ? { model: e.model } : {}), usage: e.usage });
        break;
      case 'subagent':
        o.store.subagents.upsert(e.subagent);
        break;
      case 'init':
        if (rpc) {
          other?.noteSignedIn('yes');
          if (e.planName) other?.notePlan(e.planName);
        }
        else {
          if (!this.accountOf(e.agentId)) o.cli.noteSignedIn('yes');
          const family = latestFamilyOf(this.supervisor.spec(e.agentId), e);
          if (family) o.cli.noteLatestModel(family, e.model, e.cliVersion, e.ts);
        }
        break;
      case 'rate-limit':
        // agy says when its quota resets ("Resets in 165h17m45s"); without that, an hour as a reminder.
        if (rpc) other?.noteRateLimit(e.resetAt ?? e.ts + 3_600_000, e.ts);
        break;
      case 'plan-usage':
        // Codex reports its plan's usage windows (account/rateLimits/updated).
        if (rpc) {
          other?.noteUsage(e.window, e.utilization, e.resetsAt);
          recordProviderPlanUsage(o.store.planUsage, providerOf(this.supervisor.spec(e.agentId)), e);
        }
        break;
      case 'error':
        if (e.code === 'auth' && rpc) other?.noteSignedIn('no');
        else if (e.code === 'auth' && !this.accountOf(e.agentId)) o.cli.noteSignedIn('no');
        break;
      case 'tool-use': {
        if (!EDIT_TOOLS.has(e.name)) break;
        const input = e.input as { file_path?: unknown; notebook_path?: unknown; Path?: unknown; files?: unknown } | null;
        const fp = typeof input?.file_path === 'string' ? input.file_path : typeof input?.notebook_path === 'string' ? input.notebook_path : typeof input?.Path === 'string' ? input.Path : undefined;
        // A Codex file change may touch several files (`files: [{path}]`, ADR 0040): each one is noted.
        const more = Array.isArray(input?.files) ? input.files.map((f) => (f as { path?: unknown } | null)?.path).filter((p): p is string => typeof p === 'string' && p !== '' && p !== fp) : [];
        const a = this.supervisor.get(e.agentId);
        if (a) for (const p of fp ? [fp, ...more] : more) this.editing.note(a, p);
        break;
      }
      case 'review-submitted': {
        this.noteFlow(e.agentId, 'submitted', { at: e.ts });
        // The verification gate (ADR 0036) takes the submit first: its checks are the run on submit, and
        // a PR fix waits for it.
        const gated = this.verification?.noteSubmitted(e.agentId) ?? false;
        // A PR fix oIDE sent (conflicts, failing CI) is pushed to the PR once the agent stops working.
        this.git?.notePrFixSubmitted(e.agentId);
        this.git?.scheduleDiff(e.agentId);
        // Settings › Agents › Run the project's checks when an agent submits: once the turn ends.
        if (!gated) this.checks?.noteSubmitted(e.agentId);
        break;
      }
      case 'tool-result':
        this.git?.scheduleDiff(e.agentId);
        break;
      case 'result':
        // A turn that went through: the Antigravity or Codex quota is back.
        if (rpc && !e.isError) other?.noteRateLimit(undefined);
        this.git?.scheduleDiff(e.agentId);
        // Budget per card first: a card over its budget stops the gate before the gate starts a step.
        this.budget?.noteTurnEnded(e.agentId);
        // A submit during this turn: its checks run now that the turn has ended.
        this.checks?.noteTurnEnded(e.agentId);
        this.verification?.noteTurnEnded(e.agentId);
        break;
      case 'title-changed': {
        // The supervisor updated the spec (new title, no autoTitle) before emitting: store it so a
        // restart neither shows the stand-in nor asks the agent again.
        const spec = this.supervisor.spec(e.agentId);
        if (spec) o.store.agents.saveSpec(e.agentId, spec);
        break;
      }
      default:
        break;
    }
  }

  private settingsProvider(): SettingsProvider {
    const { o } = this;
    return {
      get: () => o.settings.get(),
      cli: () => o.cli.ensure(),
      providerCli: async (provider) => {
        if (provider === 'antigravity' && o.agy) return o.agy.ensure();
        if (provider === 'codex' && o.codex) return o.codex.ensure();
        return { provider, found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
      },
      techniques: async (projectId) => {
        const p = o.projects.get(projectId);
        const ext = (await this.extensions?.techniques(projectId)) ?? [];
        if (!p) return [...o.settings.get().techniques, ...ext];
        return [...(await o.settings.forProject(p.path, { trusted: p.trusted })).techniques, ...ext];
      },
      project: async (projectId) => {
        const p = o.projects.get(projectId);
        if (!p) return undefined;
        const eff = await o.settings.forProject(p.path, { trusted: p.trusted });
        return { path: p.path, name: p.name, trusted: p.trusted, rules: { allow: eff.permissions.allow, ask: eff.permissions.ask, deny: eff.permissions.deny } };
      },
      extensionTools: async (spec, agentId) => (this.extensions ? (await this.extensions.agentConfig(spec, agentId)).tools : []),
      extensionInstructions: async (spec, agentId) => (this.extensions ? (await this.extensions.agentConfig(spec, agentId)).instructions : []),
      extraMcpServers: async (spec, agentId) => (this.extensions ? (await this.extensions.agentConfig(spec, agentId)).servers : {}),
      extraEnv: async (spec, agentId) => (this.extensions ? (await this.extensions.agentConfig(spec, agentId)).env : {}),
      sshAgent: async (spec, agentId, cwd) => this.sshAgent?.(spec, agentId, cwd),
      customModel: (id) => o.settings.get().models.custom.find((m) => m.id === id),
      accountConfigDir: (id) => o.accounts?.configDir(id),
      addAllowRule: async (projectId, rule) => {
        const p = o.projects.get(projectId);
        if (!p) return;
        const cur = await readOideFile(p.path, 'permissions');
        if (cur.value.allow.includes(rule)) return;
        await o.settings.saveProjectPermissions(p.path, { allow: [...cur.value.allow, rule], ask: cur.value.ask, deny: cur.value.deny });
      },
      orchestratorBypass: () => o.settings.get().orchestrator.bypassApprovals,
      startAgents: (_spec, agentId) => this.canStartAgents?.(agentId) ?? false,
      capturePages: () => this.capturePages?.() ?? false,
      webCapture: () => this.webCapture?.() ?? false,
      vault: () => this.hasVault?.() ?? false,
      researchHandoff: () => this.researchHandoff?.() ?? false,
      linkedDesigns: (spec, agentId) => this.linkedDesigns?.(spec, agentId) ?? [],
      // What the verification gate will run on this agent's submit: its prompt leaves those to the gate.
      gateChecks: async (spec, agentId, cwd) => (this.checks ? this.checks.gateChecksAtLaunch(agentId, { projectId: spec.projectId, cwd, workIn: spec.workIn }) : []),
      // Merge into main lands the work through the local merge queue: no pull request, so no draft (asked at every launch).
      prDraft: (spec) => prDraftFor(o.settings.get(), spec.projectId),
      // Said in every landing mode: a merge (by hand or Merge into main) puts the agent's own commits on main.
      conventionalCommits: async (_spec, _agentId, cwd) => (await readPrConventions(cwd)).conventional,
      designRules: (artifactId) => o.designRules?.(artifactId),
      resolveArtifact: (id) => {
        const r = o.store.database.db.prepare('SELECT title, kind, dir, meta FROM artifacts WHERE id = ?').get(id) as { title: string; kind: string; dir: string; meta: string } | undefined;
        if (!r) return undefined;
        let stored: { entry?: unknown; importedFrom?: unknown; version?: unknown; fileCount?: unknown } = {};
        try {
          stored = JSON.parse(r.meta) as typeof stored;
        } catch {
          stored = {};
        }
        // A linked artifact still waiting for its first retrieval (ADR 0014) has no files to point at.
        if (stored.version === 0) return { id, title: `${r.title} (not retrieved from its claude.ai or Figma link yet: it has no files)` };
        // A board is read and changed through the board tools, never by editing its JSON file.
        if (r.kind === 'board') return { id, title: r.title, kind: 'board' };
        const kind = ENTRY_FILES[r.kind as ArtifactKind] ? (r.kind as ArtifactKind) : undefined;
        const entry = kind ? (typeof stored.entry === 'string' && isSafeArtifactPath(stored.entry) ? stored.entry : entryFileOf(kind)) : undefined;
        const path = entry ? resolve(r.dir, ...entry.split('/')) : undefined;
        if (path && typeof stored.fileCount === 'number' && stored.fileCount > 1) {
          return { id, title: `${r.title} (${stored.fileCount} files; this is its entry file, the others are in the same folder)`, path, ...(kind ? { kind } : {}) };
        }
        // A claude.ai import from an older oIDE that never got its content: don't hand the agent the
        // placeholder file as if it were the artifact.
        if (path && stored.importedFrom && stored.version === 1) {
          try {
            const text = statSync(path).size <= LEGACY_IMPORT_STUB_MAX_BYTES ? readFileSync(path, 'utf8') : undefined;
            if (text !== undefined && (r.kind === 'whiteboard' ? isEmptyOideBoard(text) : isImportStubContent(text))) {
              return { id, title: `${r.title} (imported from claude.ai without its content: ask the user to press Update on it in oIDE)` };
            }
          } catch {
            /* unreadable: fall through with the path */
          }
        }
        // The kind picks the artifact agent's contract (a design's agent is asked to capture its pages: artifact_capture).
        return { id, title: r.title, ...(path ? { path } : {}), ...(kind ? { kind } : {}) };
      },
    };
  }

  private secretProvider(): SecretProvider {
    // SEC-09: only while the model still points at the origin the key was entered for.
    const model = (id: string) => this.o.settings.get().models.custom.find((x) => x.id === id);
    return {
      customModelKey: async (id, agent) => {
        const m = model(id);
        return m ? this.o.modelKeys.use(m, agent) : undefined;
      },
      keyIsLocked: (id) => {
        const m = model(id);
        return !!m?.hasKey && this.o.modelKeys.state(m) === 'locked';
      },
      serverSecretIsLocked: (spec) => this.extensions?.secretIsLocked(spec) ?? false,
    };
  }

  // ---------------------------------------------------------------- summaries, notifications

  /**
   * The summary as the IPC contract accepts it. A summary that fails the contract (a reducer bug, or
   * one restored from an older build) is repaired by dropping the invalid fields, or left out, and
   * logged once per agent, so one bad agent never empties the Wall (`agents.list` is all-or-nothing).
   */
  private contractSafe(s: AgentSummary): AgentSummary | undefined {
    const r = repairAgentSummary(s);
    if (!r.issues.length) return s;
    if (!this.contractWarned.has(s.id)) {
      this.contractWarned.add(s.id);
      this.o.ctx.log.error('agent summary does not match the IPC contract', { agent: s.id, repaired: Boolean(r.summary), dropped: r.dropped, issues: r.issues });
    }
    return r.summary;
  }

  private onSummary(s: AgentSummary): void {
    const { o } = this;
    const safe = this.contractSafe(s);
    if (safe) o.ctx.emit('agents.summary', safe);
    // Flow: the agent first runs (once per agent, across restarts: the store keeps the first).
    if ((s.status === 'starting' || s.status === 'running') && !this.flowStarted.has(s.id) && this.ensureRow(s.id)) {
      this.flowStarted.add(s.id);
      // An agent from before this build (or before a restart) keeps the time it was spawned.
      this.noteFlow(s.id, 'started', { at: s.createdAt < this.bootAt ? s.createdAt : Date.now() }, { once: true });
    }
    if (s.worktreePath && s.workIn !== 'artifact-folder' && !o.ctx.roots.list('worktree').some((r) => samePath(r, s.worktreePath!))) {
      const p = o.projects.get(s.projectId);
      if (p && !samePath(p.path, s.worktreePath)) o.ctx.roots.add(s.worktreePath, 'worktree');
      if (p?.trusted) this.git?.watch(s.worktreePath, s.projectId);
    }
    // The gate holds "ready for review" back while it works; asked before it sees this summary (which
    // may end it, and then it sends the notice itself).
    const gateHolds = this.verification?.holdsReadyNotice(s.id) ?? false;
    // Measured checks: cancel a run when the agent works again or is stopped; start a run on submit.
    this.checks?.noteSummary(s);
    // The verification gate: start on the summary after the submitting turn ended; follow a fix turn.
    this.verification?.noteSummary(s);
    // Budget per card: working time, and a pause that waited for the turn to end.
    this.budget?.noteSummary(s);
    // PR auto-fix: push a submitted fix once the agent stops (and the gate passed), or drop one it ended without submitting.
    // Auto-merge oIDE asked for: turned off as soon as the agent works again or leaves Verified.
    // Merge conflicts oIDE sent: dropped when the turn that had them ends without a submit (sent again later).
    if (s.prFix || s.mergeConflict || (s.pr?.autoMerge?.on && s.pr.autoMerge.byOide)) this.git?.noteSummary(s);
    // A wait for the Vault can begin, or get its request, without a new status.
    if (s.vaultWait) this.vaultWaiting.set(s.id, s);
    if (s.vaultWait || this.vaultWaiting.delete(s.id)) this.vaultWaitsChanged();
    const prev = this.lastStatus.get(s.id);
    if (prev === s.status) {
      // The paths check lands after the status change: a review that needs a person joins the badge then.
      if (s.status === 'ready-for-review') this.updateAttention();
      return;
    }
    this.lastStatus.set(s.id, s.status);
    this.jobEnds.cancel(s.id);
    // Its turn ended with an action Auto mode blocked (one the person has not heard about yet): it needs them.
    const autoBlock = this.newAutoBlock(s, prev);
    // Flow: a wait for a running slot or for a person's answer ends (written when a second or more), another may begin.
    this.flowWaits.status(s, prev);
    // Its turn is over: did it push its work to a pull request opened before it (asked to fix that PR)? Then Review
    // offers View pull request, never Open pull request or Merge into main, and landing leaves it alone.
    if (PUSHED_TO_FROM.has(s.status)) void this.git?.notePushedTo(s.id).catch(() => undefined);
    // Per-agent supervisor log: status changes, exit codes and errors (never prompts or output).
    const agentLog = o.ctx.reliability?.logs.agent(s.id);
    if (agentLog) {
      const detail = { ...(s.exitCode != null ? { exitCode: s.exitCode } : {}), ...(s.error ? { error: s.error } : {}), ...(s.sessionId ? { session: s.sessionId } : {}) };
      (s.status === 'error' ? agentLog.warn : agentLog.info)(`status ${prev ?? '(new)'} → ${s.status}`, detail);
    }
    if (!ACTIVE.has(s.status)) this.editing.clear(s.id);
    if (s.status === 'stopped' && prev !== undefined) this.checkLeftovers(s);
    // Finished agents go to the Archived view (after this publish completes).
    if (s.status === 'done' && prev !== undefined) setTimeout(() => void this.archiveAgent(s.id, { reason: 'completed' }).catch((err) => o.ctx.log.warn('auto-archive failed', s.id, err)), 0);
    this.updateAttention(prev === undefined ? undefined : s.status, autoBlock);
    if (prev === undefined && s.status !== 'needs-permission' && s.status !== 'error') return;
    // A reviewer's turn ending is the review's business (ADR 0034): only its errors notify.
    const reviewerSpec = this.supervisor.spec(s.id);
    if (reviewerSpec?.reviewOf !== undefined && s.status !== 'error') return;
    // A cross-vendor reviewer's error hands the review to the builder's own CLI (ReviewerService.fallBack): no toast.
    if (reviewerSpec?.reviewOf !== undefined && providerOf(reviewerSpec) !== providerOf(this.supervisor.spec(reviewerSpec.reviewOf))) return;
    // With the gate on, "ready for review" fires when the gate ends (notifyGateEnded), not on the submit.
    // A turn Auto mode stopped is told now, in place of that notice (the gate's own notice still follows).
    if (s.status === 'ready-for-review' && gateHolds && !autoBlock) return;
    // The command it waited on ended: its CLI usually wakes it at once, and then there is nothing to tell.
    if (prev === 'waiting-on-job' && s.status === 'turn-ended') {
      this.jobEnds.hold(s.id, () => this.notifyFor(this.supervisor.get(s.id) ?? s));
      return;
    }
    this.notifyFor(s, autoBlock);
  }

  /**
   * Whether this turn end is one Auto mode stopped that the person has not been told about: its turn ended
   * (`waitsAfterAutoBlock`) with a block newer than the last one told. The first summary seen of an agent (oIDE
   * started, an agent restored) only records its block: that turn ended before, and was told then.
   */
  private newAutoBlock(s: AgentSummary, prev: AgentStatus | undefined): boolean {
    const id = s.autoBlocked?.last.toolUseId;
    if (id === undefined || !waitsAfterAutoBlock(s) || this.autoBlockTold.get(s.id) === id) return false;
    this.autoBlockTold.set(s.id, id);
    return prev !== undefined;
  }

  /**
   * The verification gate ended on this agent (ADR 0036): the "ready for review" notice its submit held
   * back. Verified says so; a failed gate is a warning with the reason (over to you). `again`: the gate
   * re-verified changed Verified work on its own: Verified again (or nothing to report) is quiet, the
   * person already heard this work was ready; a failure still warns. `mergeOnly`: a submit Verified again
   * whose only change since it was last Verified is main merged in: quiet too. Declared checks that did not run
   * (`checks-missing`) warn like a failure: the work is not Verified and waits for a person. A changed
   * checks list that is not accepted (`held`) says so once for the project, not once per agent. `quiet`:
   * nothing new to tell (gate failed work that came back when main moved and still fails the same checks).
   */
  notifyGateEnded(agentId: string, end: { outcome: 'verified' | 'failed' | 'skipped' | 'needs-person' | 'base-failing' | 'checks-missing'; message?: string; again?: boolean; mergeOnly?: boolean; quiet?: boolean; line?: { agents: number; raised: boolean }; held?: { raised: boolean; first?: true } }): void {
    const s = this.supervisor.get(agentId);
    if (!s) return;
    // A failed gate counts on the app icon badge (its status did not change).
    this.updateAttention();
    if (end.quiet) return;
    // Held for the line alarm: one notice for the line when it is raised, none for each agent after that.
    if (end.line) {
      if (!end.line.raised) return;
      const message = end.message ?? `The line has a problem: same failures in ${end.line.agents} agents.`;
      this.o.ctx.emit('notify', { level: 'warning', message, agentId, kind: 'ready-for-review' });
      const n = this.o.settings.get().agents.notifications;
      if (!n.readyForReview || notificationsSnoozed(n)) return;
      this.o.platform.notify('The line has a problem', `Same failures in ${end.line.agents} agents. oIDE held their work instead of sending it back.`, () => {
        const w = this.o.ctx.getWindow();
        if (w && !w.isDestroyed()) {
          if (w.isMinimized()) w.restore();
          w.focus();
        }
      });
      return;
    }
    // Held for the project's checks list, not accepted here: its first agent raised the one notice.
    if (end.held && !end.held.raised) return;
    if (quietGateEnd(end)) return;
    if (end.again && end.outcome === 'base-failing') return;
    // Main fails the same checks: an in-app note only. It waits for main, not for the person.
    if (end.outcome === 'base-failing') {
      this.o.ctx.emit('notify', { level: 'info', message: end.message ?? `${s.title}: main fails these checks too. It waits for main.`, agentId });
      return;
    }
    if (end.outcome === 'skipped') {
      if (s.status === 'ready-for-review') this.notifyFor(s);
      return;
    }
    const n = this.o.settings.get().agents.notifications;
    const message =
      end.outcome === 'verified'
        ? `${s.title} is ready for review · Verified`
        : end.outcome === 'needs-person'
          ? `${s.title} passed its checks, but it changes paths that always need a person. Over to you.`
          : (end.message ?? `${s.title}: verification failed. Over to you.`);
    if (end.outcome !== 'verified') this.o.ctx.emit('notify', { level: 'warning', message, agentId, kind: 'ready-for-review' });
    else if (n.readyForReview) this.o.ctx.emit('notify', { level: 'info', message, agentId, kind: 'ready-for-review' });
    if (!n.readyForReview || notificationsSnoozed(n)) return;
    this.o.platform.notify(end.outcome === 'verified' ? `${s.title} is ready for review` : end.held ? (end.held.first ? 'Checks to accept' : 'The checks list changed') : `${s.title} needs you`, end.outcome === 'verified' ? 'Verified: its checks and review passed.' : message, () => {
      const w = this.o.ctx.getWindow();
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore();
        w.focus();
      }
    });
  }

  /**
   * Over its budget per card (ADR 0039): oIDE paused it after its turn; it waits under Needs you. A
   * warning toast and, unless notifications are off or snoozed, a desktop notification.
   */
  notifyOverBudget(agentId: string): void {
    const s = this.supervisor.get(agentId);
    if (!s?.budget?.over) return;
    this.updateAttention();
    const message = `${s.title}: ${overBudgetText(s.budget)}. Paused after its turn; Continue gives it one more budget.`;
    this.o.ctx.emit('notify', { level: 'warning', message, agentId });
    const n = this.o.settings.get().agents.notifications;
    if (!n.readyForReview || notificationsSnoozed(n)) return;
    this.o.platform.notify(`${s.title} needs you`, message, () => {
      const w = this.o.ctx.getWindow();
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore();
        w.focus();
      }
    });
  }

  /**
   * Statuses that wait on the user's answer: counted on the app icon badge, with reviews that touch
   * paths that always need a person (ADR 0035). Narrower than the Wall's `NEEDS_YOU` chip (which adds
   * error and rate-limited): the badge is for agents you can unblock now.
   */
  private static readonly WAITS_ON_USER: ReadonlySet<AgentStatus> = new Set(['needs-permission', 'has-question']);
  private attentionCount = -1;

  /**
   * Badge the app icon with the number of agents that need you; flash the taskbar (Windows) when an
   * agent just started to (`changed` is its new status), unless Do not disturb is on. Off in Settings
   * › Agents › Notifications clears the badge.
   */
  updateAttention(changed?: AgentStatus, autoBlocked = false): void {
    const { o } = this;
    if (!o.platform.setAttention) return;
    const n = o.settings.get().agents.notifications;
    // A failed verification gate (ADR 0036) and a review that needs a person (ADR 0035) are over to the user too;
    // the latter only once the gate stops checking or reviewing it (the renderer's Needs you count agrees).
    const verifying = (a: AgentSummary) => a.verification?.state === 'checking' || a.verification?.state === 'reviewing';
    // Its check run waits until a person accepts the project's changed list.
    const listHeld = (a: AgentSummary) => a.checksRun?.state === 'queued' && a.checksRun.waiting === 'accept';
    // The orchestrator (ADR 0059) waits for the person between every reply: only its permission prompts count.
    const waits = (a: AgentSummary) =>
      a.kind === 'orchestrator' ? a.status === 'needs-permission' :
      AgentsService.WAITS_ON_USER.has(a.status) ||
      isOverBudget(a) ||
      waitsAfterAutoBlock(a) ||
      (restsOnVault(a) && !verifying(a)) ||
      (a.status === 'ready-for-review' && needsPerson(a) && !verifying(a)) ||
      ((a.verification?.state === 'failed' || a.verification?.state === 'checks-missing' || listHeld(a)) && (a.status === 'ready-for-review' || a.status === 'done'));
    // Agents held for one line alarm count once, and so do a project's runs that wait for its changed list.
    const lines = new Set<string>();
    const once = (a: AgentSummary) => {
      const id = a.verification?.state === 'failed' ? a.verification.line?.id : listHeld(a) ? `checks-list:${a.projectId}` : undefined;
      if (!id) return true;
      if (lines.has(id)) return false;
      lines.add(id);
      return true;
    };
    const count = n.badge ? this.supervisor.list().filter((a) => waits(a) && once(a)).length : 0;
    const flash = changed !== undefined && (AgentsService.WAITS_ON_USER.has(changed) || autoBlocked) && !notificationsSnoozed(n);
    if (count === this.attentionCount && !flash) return;
    this.attentionCount = count;
    o.platform.setAttention(count, flash);
  }

  /** Before the agents hear of it (`VaultAsks.vaultChanged`). */
  vaultChanged(locked: boolean): void {
    this.vaultNotices.changed(locked);
    this.vaultPush?.changed(locked);
  }

  /** On the web server, once oIDE has started: alerts on a phone, whatever Settings › Agents says about notices. */
  followVaultWaits(push: VaultPush, locked: boolean): void {
    this.vaultPush = push;
    push.start(locked, [...this.vaultWaiting.values()]);
  }

  /** oIDE started, and the Vault knows which agents of the last run still wait for it. */
  vaultRestored(): void {
    this.vaultRestoring = false;
    this.vaultWaitsChanged();
  }

  /**
   * Agents began or stopped to wait for the Vault, or oIDE started and some still do: one notice for a locked Vault, one for
   * each new request. It names no entry, since a notification stays on the desktop and in its history.
   */
  private vaultWaitsChanged(): void {
    if (this.vaultRestoring) return;
    this.updateAttention();
    const all = [...this.vaultWaiting.values()];
    this.vaultPush?.waits(all);
    const { locked, requests } = this.vaultNotices.news(all);
    if (locked) this.vaultLockedNotice?.(locked);
    const n = this.o.settings.get().agents.notifications;
    if (!n.needsPermission) return;
    const tell = (s: AgentSummary, title: string, body: string) => {
      this.o.ctx.emit('notify', { level: 'warning', message: `${title}. ${body}`, agentId: s.id, kind: 'needs-permission' });
      if (!notificationsSnoozed(n)) this.o.platform.notify(title, body, () => showAgentFromNotification(this.o.ctx, s));
    };
    if (locked) tell(locked[0]!, 'Vault locked', `${whoWaits(locked)} until you unlock it.`);
    for (const s of requests) tell(s, `${s.title} waits for the Vault`, 'It asks to use an entry of the Vault.');
  }

  private notifyFor(s: AgentSummary, autoBlock = false): void {
    const n = this.o.settings.get().agents.notifications;
    // Do not disturb: in-app toasts still show, the desktop notification does not.
    const snoozed = notificationsSnoozed(n);
    const desktop = (title: string, body: string, onClick: () => void) => {
      if (!snoozed) this.o.platform.notify(title, body, onClick);
    };
    const focus = () => showAgentFromNotification(this.o.ctx, s);
    // The orchestrator (ADR 0059) answers the person in its own panel: only its permission prompts notify.
    if (s.kind === 'orchestrator' && s.status !== 'needs-permission') return;
    // Auto mode blocked an action and the agent ended its turn: it needs the person, like a permission prompt (same
    // setting), in place of "ready for review", "has a question" or "ended its turn". Open goes to the agent (an artifact's Agent panel).
    if (autoBlock && s.autoBlocked) {
      if (!n.needsPermission) return;
      const what = autoBlockedText(s.autoBlocked);
      this.o.ctx.emit('notify', { level: 'warning', message: `${s.title} stopped: ${what}`, agentId: s.id, kind: 'needs-permission' });
      desktop(`${s.title} stopped`, what, focus);
      return;
    }
    // `vaultWaitsChanged` tells that.
    if (s.status === 'needs-permission' && s.vaultWait && !s.vaultWait.noAnswer && !s.pendingPermission) return;
    if (s.status === 'needs-permission' && n.needsPermission) {
      const what = s.pendingPermission?.summary ?? 'a tool call';
      // An AskUserQuestion waits for answers, not a permission.
      const question = s.pendingPermission ? askedQuestions(s.pendingPermission)?.[0]?.question : undefined;
      const head = question !== undefined ? `${s.title} has a question` : `${s.title} needs permission`;
      const body = question !== undefined ? question.replace(/\s+/g, ' ').trim().slice(0, 200) : what;
      this.o.ctx.emit('notify', {
        level: 'warning',
        message: question !== undefined ? head : `${head}: ${what}`,
        agentId: s.id,
        kind: 'needs-permission',
        ...(s.pendingPermission ? { requestId: s.pendingPermission.requestId } : {}),
      });
      desktop(head, body, focus);
    } else if (s.status === 'ready-for-review' && n.readyForReview) {
      this.o.ctx.emit('notify', { level: 'info', message: `${s.title} is ready for review`, agentId: s.id, kind: 'ready-for-review' });
      // An artifact agent never submits: its report of the turn is the body.
      desktop(`${s.title} is ready for review`, (s.review?.summary ?? s.lastMessage ?? '').slice(0, 200), focus);
    } else if (s.status === 'error' && n.error) {
      this.o.ctx.emit('notify', { level: 'error', message: `${s.title} stopped with an error${s.error ? `: ${s.error}` : ''}`, agentId: s.id, kind: 'agent-error' });
      desktop(`${s.title} stopped with an error`, s.error ?? '', focus);
    } else if (s.status === 'has-question' && n.hasQuestion) {
      const question = (s.lastMessage ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      this.o.ctx.emit('notify', { level: 'info', message: `${s.title} has a question`, agentId: s.id, kind: 'has-question' });
      desktop(`${s.title} has a question`, question, focus);
    } else if (s.status === 'turn-ended' && n.readyForReview) {
      // It submitted nothing and asked nothing: a turn to look at, like a review (same setting), never a question.
      this.o.ctx.emit('notify', { level: 'info', message: `${s.title} ended its turn`, agentId: s.id, kind: 'turn-ended' });
      desktop(`${s.title} ended its turn`, (s.lastMessage ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), focus);
    }
  }

  // ---------------------------------------------------------------- commands

  require(agentId: string): AgentSummary {
    const a = this.supervisor.get(agentId);
    if (!a) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    return a;
  }

  /** Agents on the Wall (archived ones are not in the supervisor). Each one passes the IPC contract. */
  list(): AgentSummary[] {
    return this.supervisor.list().flatMap((s) => this.contractSafe(s) ?? []);
  }

  /**
   * Spawn. `artifactAgent` is set only by `artifacts.startAgent` (main): an artifact agent cannot be
   * spawned from the renderer's Spawn, so its narrower contract and folder are always main's choice.
   * `byAgent` only by AgentStarterService (`mcp__oide__agents_start`). `reviewer` only by
   * ReviewerService (ADR 0034): a reviewer is never spawned from the renderer. `autopilot` only by
   * AutopilotService (ADR 0039). `schedule` only by ScheduleService (ADR 0039, Schedules). `videoExport`
   * only by the video export service (ADR 0052): an artifact agent with `purpose: 'video-export'`. `research`
   * only by main's research paths (ADR 0056): an artifact agent of a research record with `purpose: 'research'`.
   */
  async spawn(input: AgentSpecInput, opts: { artifactAgent?: boolean; byAgent?: boolean; reviewer?: boolean; autopilot?: boolean; schedule?: boolean; throwaway?: boolean; videoExport?: boolean; boardTriage?: boolean; research?: boolean } = {}): Promise<AgentSummary[]> {
    const p = this.o.projects.require(input.projectId);
    assertSpawnPurpose(input, opts);
    // `reviewOf` is set only by main's reviewer service, never from Spawn or by an agent.
    if (input.reviewOf !== undefined && !opts.reviewer) throw new IpcError('Only oIDE starts reviewer agents (Review › Request a review).', 'forbidden');
    if (
      opts.reviewer &&
      (input.reviewOf === undefined ||
        !p.trusted ||
        input.workIn !== 'worktree-from-main' ||
        !input.baseRef ||
        input.mode !== 'default' ||
        (input.attempts ?? 1) > 1 ||
        input.artifactId !== undefined ||
        input.startedBy !== undefined ||
        input.techniques?.length ||
        input.extensions?.length)
    ) {
      throw new IpcError("A reviewer works read-only in its own worktree of the builder's branch, in a trusted project.", 'invalid_input');
    }
    // `startedBy` is set only by main for `mcp__oide__agents_start` (ADR 0027), never from Spawn.
    if (input.startedBy !== undefined && !opts.byAgent) throw new IpcError('Only oIDE marks an agent as started by another agent.', 'forbidden');
    if (opts.byAgent && (input.startedBy === undefined || input.workIn === 'artifact-folder' || input.workIn === 'project-folder' || input.artifactId !== undefined || input.mode === 'bypassPermissions')) {
      throw new IpcError('An agent started by an agent works in its own worktree, never in Bypass.', 'invalid_input');
    }
    // `autopilot` is set only by main's AutopilotService (ADR 0039), for a card a person approved: never
    // from Spawn, an agent or an extension. Such an agent works in its own worktree of a trusted
    // project, never in Bypass, and is not anything else oIDE starts.
    if (input.autopilot !== undefined && !opts.autopilot) throw new IpcError('Only Autopilot marks an agent as started by Autopilot.', 'forbidden');
    // `extensionsOnly` (the exact extension list) is the person's choice in Spawn (no `opts`), saved with a schedule
    // too, or their limit on Autopilot's agents. Every other path sets its own extensions, so it is refused there.
    if (input.extensionsOnly !== undefined && !opts.autopilot && !opts.schedule && Object.values(opts).some(Boolean)) {
      throw new IpcError('Only Spawn, a schedule or Autopilot starts an agent with an exact list of extensions.', 'forbidden');
    }
    if (
      opts.autopilot &&
      (input.autopilot === undefined ||
        !p.trusted ||
        input.workIn !== 'worktree-from-main' ||
        input.mode === 'bypassPermissions' ||
        (input.attempts ?? 1) > 1 ||
        input.artifactId !== undefined ||
        input.startedBy !== undefined ||
        input.reviewOf !== undefined)
    ) {
      throw new IpcError('An Autopilot agent works in its own worktree of a trusted project, never in Bypass.', 'invalid_input');
    }
    // `schedule` is set only by main's ScheduleService (ADR 0039, Schedules): never from Spawn, an agent
    // or an extension. A scheduled agent works in its own worktree of a trusted project, never in Bypass.
    if (input.schedule !== undefined && !opts.schedule) throw new IpcError('Only a schedule marks an agent as started by a schedule.', 'forbidden');
    if (
      opts.schedule &&
      (input.schedule === undefined ||
        !p.trusted ||
        input.workIn !== 'worktree-from-main' ||
        input.mode === 'bypassPermissions' ||
        (input.attempts ?? 1) > 1 ||
        input.artifactId !== undefined ||
        input.startedBy !== undefined ||
        input.autopilot !== undefined ||
        input.reviewOf !== undefined ||
        input.attachments !== undefined)
    ) {
      throw new IpcError('A scheduled agent works in its own worktree of a trusted project, never in Bypass.', 'invalid_input');
    }
    // A board's planning agent (`boardPlan`) is started only by main's artifacts.planBoard, as the board's artifact agent.
    if (input.boardPlan !== undefined && (!opts.artifactAgent || input.workIn !== 'artifact-folder' || !input.artifactId || providerOf(input) !== 'claude')) {
      throw new IpcError('Only Plan with an agent (a board) starts a planning agent, on Claude Code.', 'forbidden');
    }
    const isArtifact = input.workIn === 'artifact-folder' || input.artifactId !== undefined;
    if (isArtifact && !opts.artifactAgent) throw new IpcError('Artifact agents start from the artifact (Artifacts › open view).', 'forbidden');
    if (opts.artifactAgent && (input.workIn !== 'artifact-folder' || !input.artifactId || (input.attempts ?? 1) > 1)) throw new IpcError('An artifact agent needs its artifact and its own folder.', 'invalid_input');
    if (this.o.mcpReady && !this.o.mcpReady()) throw new IpcError(MCP_DOWN, 'unavailable');
    let spec = input;
    // Presets store a "Your models" slot as `custom:<id>`: that is AgentSpec.customModel.
    const lead = spec.strategy.lead.model;
    if (lead.startsWith('custom:') && !spec.customModel) {
      const id = lead.slice('custom:'.length);
      const m = this.o.settings.get().models.custom.find((x) => x.id === id);
      if (!m) throw new IpcError(`Unknown custom model ${id}`, 'not_found');
      spec = { ...spec, customModel: { id }, strategy: { ...spec.strategy, lead: { ...spec.strategy.lead, model: m.model } } };
    }
    if (spec.workIn === 'project-folder') {
      if ((spec.attempts ?? 1) > 1) throw new IpcError('Parallel attempts need worktrees; only one agent may hold the project folder.', 'conflict');
      const holder = this.list().find((a) => a.projectId === p.id && a.worktreePath && samePath(a.worktreePath, p.path) && !['stopped', 'error', 'done'].includes(a.status));
      if (holder) throw new IpcError(`"${holder.title}" already works in the project folder. Use a worktree, or stop it first.`, 'conflict');
    }
    if (spec.attachments?.length) {
      // Validated now so Spawn shows the problem; copied into the worktree once it exists (supervisor port).
      spec = { ...spec, attachments: await validateAttachments(spec.attachments, { picked: this.o.picked ?? new Set(), roots: [p.path] }) };
    }
    try {
      const out = await this.supervisor.spawn(spec);
      // Before its launch makes a worktree (that waits for the settings and the CLI first).
      if (opts.throwaway) for (const a of out) this.o.pool?.markThrowaway(a.id);
      void this.extensions?.host?.activate('onAgentSpawn');
      return out;
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'forbidden');
      throw err;
    }
  }

  /**
   * Start the orchestrator (ADR 0059): only main's orchestrator service calls this (`assertSpawnPurpose` refuses
   * `kind` on every other path). It takes no Max running slot (`takesRunningSlot`), so it starts at once.
   */
  async spawnOrchestrator(input: AgentSpecInput & { kind: 'orchestrator' }): Promise<AgentSummary> {
    if (input.projectId !== ORCHESTRATOR_HOME_ID) throw new IpcError('The orchestrator belongs to no project.', 'invalid_input');
    if (this.o.mcpReady && !this.o.mcpReady()) throw new IpcError(MCP_DOWN, 'unavailable');
    try {
      const [a] = await this.supervisor.spawn({ ...input, workIn: 'artifact-folder', attempts: 1 });
      if (!a) throw new IpcError('The orchestrator could not be started.', 'internal');
      return a;
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'forbidden');
      throw err;
    }
  }

  /**
   * Synchronous unless the message has attachments (then they are checked and copied first). `byPerson`:
   * the person sent it from the window (an IPC handler), the only sender that may continue an agent over
   * its budget per card; oIDE's own senders (PR fixes, extensions, the gate) are refused then.
   */
  send(agentId: string, msg: UserMessage, opts: { byPerson?: boolean } = {}): void | Promise<void> {
    const a = this.require(agentId);
    this.continueOverBudget(a, opts);
    // Back at work: the reason it was stopped for its card no longer applies.
    this.supervisor.setStoppedFor(agentId, undefined);
    if ((msg.kind === 'text' || msg.kind === 'artifact') && msg.attachments?.length) return this.sendWithAttachments(a, msg);
    try {
      this.supervisor.send(agentId, msg);
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'conflict');
      throw err;
    }
  }

  /**
   * The Vault's late answer to an agent (wiki vault.md › No answer yet), through `send`: an idle one wakes, queued under Max
   * running. Nothing is sent, and the answer says why, to one that only the person may start again: over its budget, stopped
   * by them or by its plan limit (hard rule 6), or without a folder to go on in.
   */
  sendVaultNotice(agentId: string, msg: VaultNotice): VaultNotWoken | undefined {
    const a = this.supervisor.get(agentId);
    if (!a) return undefined;
    if (budgetHeld(a)) return 'budget';
    if (a.status === 'stopped') return 'stopped';
    if (a.status === 'rate-limited') return 'limit';
    try {
      // At a permission prompt it goes out once that is answered: a message now would hide the prompt (`sendOrHold`).
      if (a.pendingPermission) this.supervisor.sendOrHold(agentId, msg);
      else void this.send(agentId, msg);
      return undefined;
    } catch (err) {
      this.o.ctx.log.warn('[vault] could not wake an agent', agentId, err);
      return 'blocked';
    }
  }

  /**
   * Budget per card (ADR 0039): an agent over its budget runs again only when the person continues it
   * (Continue, Resume or a message from the window): that gives it one more budget. oIDE's own senders
   * are refused, so nothing automated spends past the cap.
   */
  private continueOverBudget(a: AgentSummary, opts: { byPerson?: boolean }): void {
    if (!budgetHeld(a)) return;
    if (!opts.byPerson) throw new IpcError('This agent is over its budget per card. Continue it first.', 'conflict');
    // A message is new work: it takes over from a gate the hit stopped (as any message from the person does).
    this.budget?.noteContinue(a.id);
    // A message to a paused one goes out once it resumes.
    if (a.status === 'paused') void this.supervisor.resume(a.id).catch((err: unknown) => this.o.ctx.log.warn('resume after budget failed', a.id, err));
  }

  /** Resume a stopped, paused, crashed or interrupted agent (`--resume`). `byPerson` as for `send`; one its plan limit stopped goes on only with it. */
  async resume(agentId: string, opts: { byPerson?: boolean } = {}): Promise<void> {
    const a = this.require(agentId);
    // Held over its budget, whatever its status (an error at the turn that went over, a restart).
    if (budgetHeld(a)) {
      if (!opts.byPerson) throw new IpcError('This agent is over its budget per card. Continue it first.', 'conflict');
      // A plain Resume: the gate the hit stopped on submitted work runs again once it is back at Ready for review.
      this.budget?.noteContinue(agentId, { resumeGate: true });
    }
    this.supervisor.setStoppedFor(agentId, undefined);
    try {
      await this.supervisor.resume(agentId, opts);
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'conflict');
      throw err;
    }
  }

  private async sendWithAttachments(a: AgentSummary, msg: Extract<UserMessage, { kind: 'text' | 'artifact' }>): Promise<void> {
    const roots = a.worktreePath ? [a.worktreePath] : [];
    const checked = await validateAttachments(msg.attachments, { picked: this.o.picked ?? new Set(), roots });
    const hasFiles = checked.some((x) => x.kind === 'file');
    if (hasFiles && !a.worktreePath) throw new IpcError('This agent has no folder yet. Attach files once it has started.', 'conflict');
    const attachments = hasFiles && a.worktreePath ? await copyAttachments(a.worktreePath, checked, this.o.picked ?? new Set()) : checked;
    this.supervisor.send(a.id, { ...msg, attachments });
  }

  async answerPermission(agentId: string, answer: PermissionAnswer): Promise<void> {
    this.require(agentId);
    const ok = await this.supervisor.answerPermission(agentId, answer);
    if (!ok) throw new IpcError('No pending permission request with that id for this agent.', 'not_found');
  }

  /** Another model or effort, from the next turn (supervisor.setModel). The spec is stored (`onEvent`), so a restart keeps it. */
  async setModel(agentId: string, model: string, effort?: Effort): Promise<void> {
    const a = this.require(agentId);
    try {
      await this.supervisor.setModel(agentId, model, effort);
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'conflict');
      throw err;
    }
    this.o.ctx.telemetry?.service.track('agent_model_changed', { model: modelFamilyOf(model), effort: effort ?? 'default', artifact_agent: a.workIn === 'artifact-folder' });
  }

  async setMode(agentId: string, mode: PermissionMode): Promise<void> {
    this.require(agentId);
    try {
      await this.supervisor.setMode(agentId, mode);
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'forbidden');
      throw err;
    }
  }

  /**
   * Discard (Source control › Remove worktree, `agents.remove`): the agent is archived with reason
   * `discarded`, not deleted; its transcript stays readable in the Archived view.
   */
  async remove(agentId: string, deleteWorktree: boolean): Promise<void> {
    this.require(agentId);
    await this.archiveAgent(agentId, { reason: 'discarded', deleteWorktree });
  }

  /** Hard delete, no archive: the agent's project is being removed (its rows go with it). */
  async purge(agentId: string, deleteWorktree: boolean): Promise<void> {
    const a = this.require(agentId);
    await this.checks?.cancelAndWait(agentId);
    await this.supervisor.remove(agentId, { deleteWorktree });
    if (a.worktreePath && deleteWorktree) this.dropRoot(a.worktreePath);
  }

  // ---------------------------------------------------------------- archived agents

  /** "Archive" on a tile or in Focus: only when the agent is not working on a turn. */
  async archive(agentId: string): Promise<AgentSummary> {
    const a = this.require(agentId);
    if (!ARCHIVABLE.has(a.status)) throw new IpcError(`"${a.title}" is still working. Stop it first, then archive it.`, 'conflict');
    return this.archiveAgent(agentId, { reason: a.status === 'done' ? 'completed' : 'archived-by-user' });
  }

  /** Archive for any reason (merge, discard, done, by hand). Worktree removal follows `deleteWorktree`. */
  async archiveAgent(agentId: string, opts: { reason: ArchiveReason; mergeCommit?: string; deleteWorktree?: boolean }): Promise<AgentSummary> {
    const a = this.require(agentId);
    // End its check commands first: the result is kept with the archive, and the worktree may go.
    await this.checks?.cancelAndWait(agentId);
    if (opts.reason === 'merged' || opts.reason === 'discarded') this.mayKeep.set(agentId, opts.reason);
    // A delete decided here (reviewers, retrievals, an artifact agent, Discard with its folder) is stamped before it
    // starts and cleared once the folder is gone: one that fails is retried by the background sweep, never dropped.
    const decided = !!opts.deleteWorktree && !!a.worktreePath;
    if (decided) this.git?.markDecided(agentId, DECIDED_REASON[opts.reason]);
    // Kept this time: a decided delete an earlier archive left behind (a quit cut it short) must not take the folder.
    else this.git?.dropDecided(agentId);
    const out = await this.supervisor
      .archive(agentId, opts)
      .catch((err: unknown) => {
        // Not archived after all (the agent stays on the Wall): nothing was decided.
        if (decided && this.supervisor.get(agentId)) this.git?.clearCleanup(agentId);
        throw err;
      })
      .finally(() => this.mayKeep.delete(agentId));
    if (a.worktreePath && out.archived?.worktreeRemoved) this.dropRoot(a.worktreePath);
    if (decided && (out.archived?.worktreeRemoved || !existsSync(a.worktreePath!))) this.git?.clearCleanup(agentId);
    this.o.ctx.reliability?.logs.agent(agentId).info(`archived (${opts.reason})`, { worktreeRemoved: out.archived?.worktreeRemoved ?? false });
    // Done or archived by hand: its worktree follows Settings › Agents › Clean up worktrees, deleted in the background
    // after this returns (merged agents are GitService's own; Discard keeps its dialog's choice).
    if (!decided && (opts.reason === 'completed' || opts.reason === 'archived-by-user') && !out.archived?.worktreeRemoved) this.git?.noteArchived(out, opts.reason);
    return this.contractSafe(out) ?? out;
  }

  /**
   * Rename (Focus header, command bar). A Wall agent is renamed in the supervisor (which publishes the
   * summary and drops `autoTitle`); an archived one in its stored row, then `agents.archived` updates
   * the Archived list.
   */
  rename(agentId: string, raw: string): AgentSummary {
    const { o } = this;
    const live = this.supervisor.get(agentId);
    if (live) {
      let res: { title: string; wasAutoTitle: boolean } | undefined;
      try {
        res = this.supervisor.rename(agentId, raw);
      } catch (err) {
        throw new IpcError((err as Error).message, 'invalid_input');
      }
      if (!res) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
      const spec = this.supervisor.spec(agentId);
      if (spec) o.store.agents.saveSpec(agentId, spec);
      o.ctx.telemetry?.service.track('agent_renamed', { archived: false, was_auto_title: res.wasAutoTitle });
      return this.require(agentId);
    }
    const r = this.archivedRecord(agentId);
    const title = cleanAgentTitle(raw)?.slice(0, 200);
    if (!title) throw new IpcError('The title was empty.', 'invalid_input');
    const { autoTitle, ...spec } = r.spec;
    o.store.agents.saveSpec(agentId, { ...spec, title });
    const current = this.archivedSummary(r);
    if (!current) throw new IpcError(`No archived agent ${agentId}`, 'not_found');
    const next = { ...current, title };
    o.store.agents.saveSummary(next);
    o.ctx.emit('agents.archived', next);
    o.ctx.telemetry?.service.track('agent_renamed', { archived: true, was_auto_title: autoTitle === true });
    return next;
  }

  /**
   * Edit the goal of a queued agent that has not started (Focus). The supervisor refuses once it is
   * starting or has run (`conflict`); the spec is stored at once, so a restart starts it with the new goal.
   */
  setGoal(agentId: string, goal: string): AgentSummary {
    this.require(agentId);
    let res: { titleChanged: boolean };
    try {
      res = this.supervisor.setGoal(agentId, goal, titleFromGoal);
    } catch (err) {
      if (err instanceof LaunchError) throw new IpcError(err.message, 'conflict');
      if (err instanceof RangeError) throw new IpcError(err.message, 'invalid_input');
      throw err;
    }
    const spec = this.supervisor.spec(agentId);
    if (spec && this.ensureRow(agentId)) this.o.store.agents.saveSpec(agentId, spec);
    this.o.ctx.telemetry?.service.track('agent_goal_edited', { title_remade: res.titleChanged });
    return this.require(agentId);
  }

  /** The goal and project an agent was spawned with (Wall or archived), for Run again. */
  goal(agentId: string): { projectId: string; goal: string } {
    const spec = this.supervisor.spec(agentId) ?? this.o.store.agents.get(agentId)?.spec;
    if (!spec) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    return { projectId: spec.projectId, goal: spec.goal };
  }

  /** The archived agent's record, or not_found. */
  private archivedRecord(agentId: string) {
    const r = this.o.store.agents.get(agentId);
    if (!r || r.archivedAt === undefined || !r.summary) throw new IpcError(`No archived agent ${agentId}`, 'not_found');
    return r;
  }

  /** Summary of a row in the Archived view; `archived` comes from the columns when the stored summary lost it. */
  private archivedSummary(r: { summary?: AgentSummary; archivedAt?: number; archiveReason?: ArchiveReason; mergeCommit?: string }): AgentSummary | undefined {
    if (!r.summary) return undefined;
    const s = r.summary.archived ? r.summary : { ...r.summary, archived: { at: r.archivedAt ?? r.summary.updatedAt, reason: r.archiveReason ?? 'archived-by-user', ...(r.mergeCommit ? { mergeCommit: r.mergeCommit } : {}), worktreeRemoved: false } };
    return this.contractSafe(s);
  }

  listArchived(input: { projectId?: string; artifactId?: string; query?: string; limit: number; cursor?: { at: number; id: string } }): ArchivedPage {
    // The Wall's Archived view: an artifact agent's earlier conversations belong to its artifact (ADR 0017,
    // amendment 2026-12-07); with `artifactId`, only those (the artifact's Agent panel › History).
    const page = this.o.store.agents.listArchived(input.artifactId ? input : { ...input, artifactAgents: false });
    for (const sk of this.o.store.agents.skipped) this.o.ctx.log.warn('archived agent row unreadable; left out', sk);
    const items = page.records.flatMap((r) => (this.o.projects.get(r.projectId) ? (this.archivedSummary(r) ?? []) : []));
    for (const r of page.records) {
      const s = items.find((x) => x.id === r.id);
      if (s) this.allowArchivedWorktree(s, r.spec.workIn);
    }
    return { items, total: page.total, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }

  /**
   * An archived agent shown in the Archived list or Focus: its kept worktree (also a sibling one, outside the
   * app-data root) is a root again for Reveal and Open in Files, as it was before a restart (restore registers
   * only the Wall's worktrees). Never an artifact agent's private folder, a deleted worktree or the project folder.
   */
  private allowArchivedWorktree(s: AgentSummary, specWorkIn: AgentSummary['workIn']): void {
    const wt = s.worktreePath;
    // The spec always says where it works; older summaries may not.
    if (!wt || specWorkIn === 'artifact-folder' || s.workIn === 'artifact-folder' || s.archived?.worktreeRemoved) return;
    const p = this.o.projects.get(s.projectId);
    if (!p || samePath(p.path, wt) || this.o.ctx.roots.list('worktree').some((x) => samePath(x, wt)) || !existsSync(wt)) return;
    this.o.ctx.roots.add(wt, 'worktree');
  }

  getArchived(agentId: string): AgentSummary {
    const r = this.archivedRecord(agentId);
    const s = this.archivedSummary(r);
    if (!s) throw new IpcError(`No archived agent ${agentId}`, 'not_found');
    this.allowArchivedWorktree(s, r.spec.workIn);
    return s;
  }

  /**
   * Back to the Wall. Resumable when its session (or none yet: it never started) and worktree still exist. A worktree cleaned up while its branch was
   * kept is made again from that branch first (`recreateWorktree`); otherwise Resume is blocked.
   */
  unarchive(agentId: string): Promise<AgentSummary> {
    // Two clicks (or the Archived list and Focus) while the worktree is being made: one worktree, one answer.
    const running = this.unarchiving.get(agentId);
    if (running) return running;
    const p = this.unarchiveNow(agentId).finally(() => this.unarchiving.delete(agentId));
    this.unarchiving.set(agentId, p);
    return p;
  }

  private async unarchiveNow(agentId: string): Promise<AgentSummary> {
    if (this.supervisor.get(agentId)) return this.require(agentId);
    // Back on the Wall as resumable while its folder is being deleted, it would lose its worktree under it.
    if (this.removing.has(agentId)) throw new IpcError(WORKTREE_BEING_DELETED, 'conflict');
    const r = this.archivedRecord(agentId);
    const p = this.o.projects.get(r.projectId);
    if (!p) throw new IpcError('Its project is not open in oIDE. Open the project first.', 'conflict');
    let summary = r.summary!;
    // An artifact conversation comes back alongside the artifact's live ones, up to the cap (ADR 0017).
    // A video export session is a Wall session, not one of them (ADR 0052).
    if (summary.artifactId && isArtifactConversation(summary)) assertArtifactConversationRoom(liveArtifactAgents(this.list(), summary.artifactId));
    let wt = summary.worktreePath;
    let gone = Boolean(summary.archived?.worktreeRemoved) || (wt !== undefined && !existsSync(wt));
    // An artifact agent's folder is app data, never a worktree root (terminals, files, scripts): onSummary skips it too.
    const artifactFolder = r.spec.workIn === 'artifact-folder' || summary.workIn === 'artifact-folder';
    let goneWhy = WORKTREE_GONE;
    if (gone) {
      const out = await this.recreateWorktree(agentId, p, r.spec, summary);
      if (out?.made) {
        const made = out.made;
        // Deleted for good (Delete permanently waits for this, but a row can go other ways) or put back on the Wall by
        // another path while the worktree was made: it goes again, its branch kept, and nothing comes back.
        const still = this.o.store.agents.get(agentId);
        if (this.supervisor.get(agentId) || !still || still.archivedAt === undefined) {
          if (!this.supervisor.list().some((a) => a.worktreePath && samePath(a.worktreePath, made.path))) {
            await this.o.worktrees.remove(p.path, made.path, { force: true, deleteBranch: false }).catch((err: unknown) => this.o.ctx.log.warn('could not remove a worktree made for an unarchive that ended meanwhile', { agentId, error: err instanceof Error ? err.message : 'error' }));
          }
          if (this.supervisor.get(agentId)) return this.require(agentId);
          throw new IpcError(`No archived agent ${agentId}`, 'not_found');
        }
        summary = { ...summary, worktreePath: made.path, worktreeRecreated: { at: Date.now(), branch: made.branch } };
        wt = made.path;
        gone = false;
      } else {
        if (out?.blocked) goneWhy = out.blocked;
        // An earlier recreated folder whose setup never ran is gone as well: nothing to set up, no line about it.
        const { worktreeRecreated: _, ...rest } = summary;
        summary = rest;
      }
    }
    // Asked after any await: put back by another path meanwhile.
    if (this.supervisor.get(agentId)) return this.require(agentId);
    if (!this.o.store.agents.get(agentId)) throw new IpcError(`No archived agent ${agentId}`, 'not_found');
    // Codex and Antigravity name their session themselves: without one, only an agent known never to have run starts with its goal.
    const noSession = !summary.sessionId && summary.started !== false;
    if (wt && !gone && !artifactFolder && !samePath(p.path, wt)) this.openWorktree(wt, p);
    this.rows.add(agentId);
    const back = this.supervisor.unarchive({
      spec: r.spec,
      summary,
      lastSeq: this.o.store.events.lastSeq(agentId),
      firstAttachments: this.goalAttachments(agentId),
      ...(gone ? { resumeBlocked: goneWhy } : noSession ? { resumeBlocked: 'This agent never started a session, so there is nothing to resume.' } : {}),
    });
    this.lastStatus.set(agentId, back.status);
    // Back on the Wall, its worktree is in use again: no sweep may delete it (the sweep leaves a live agent's key alone).
    this.git?.clearCleanup(agentId);
    // Flow: back on the Wall, it is open again (a merge stays: the first merge counts).
    try {
      this.o.store.flow.deleteAgent(agentId, ['discarded', 'archived']);
    } catch {}
    this.o.ctx.reliability?.logs.agent(agentId).info('unarchived', { resumable: !back.resumeBlocked, worktreeRecreated: Boolean(back.worktreeRecreated) });
    return this.contractSafe(back) ?? back;
  }

  /**
   * Unarchive of an agent whose worktree folder was cleaned up while its branch was kept: a worktree on that branch
   * again (`WorktreeManager.restore`), at its old path only. The agent CLI keeps its sessions per folder (Claude Code:
   * per working directory), so `--resume` finds the session there and nowhere else; a fresh folder would offer a
   * Resume that fails. Only for an agent that worked in a worktree of an open, trusted project and still has its old
   * path (one the pool handed on has none). Its setup runs before its next turn (`worktreeRecreated` makes the
   * supervisor owe it). Undefined when the branch is gone (merged and deleted, or discarded) or git refused, and
   * `blocked` when the old folder is someone else's now: Resume stays blocked.
   */
  private async recreateWorktree(agentId: string, p: Project, spec: AgentSpec, s: AgentSummary): Promise<{ made?: { path: string; branch: string }; blocked?: string } | undefined> {
    const workIn = spec.workIn ?? s.workIn;
    if (!s.branch || !s.worktreePath || !p.trusted || (workIn !== undefined && workIn !== 'worktree-from-main' && workIn !== 'worktree-from-current')) return undefined;
    // The folder the pool handed to another agent (this one's `worktreePath` was cleared then), or any other agent's
    // recorded worktree, is someone else's even while nothing is there.
    const others = this.o.store.agents
      .list({ projectId: p.id })
      .flatMap((a) => (a.id !== agentId && a.worktreePath ? [a.worktreePath] : []))
      .concat(this.supervisor.list().flatMap((a) => (a.id !== agentId && a.worktreePath ? [a.worktreePath] : [])));
    const avoid = (path: string) => samePath(path, p.path) || !!this.o.pool?.has(path) || others.some((o) => samePath(o, path));
    try {
      const made = await this.o.worktrees.restore({
        projectPath: p.path,
        projectId: p.id,
        branch: s.branch,
        location: this.o.settings.get().agents.worktreeLocation,
        path: s.worktreePath,
        onlyPath: true,
        avoid,
      });
      this.git?.changed(p.id);
      return { made };
    } catch (err) {
      if (err instanceof WorktreePathTakenError) return { blocked: err.reason === 'leftover' ? worktreeFolderLeftover(s.branch) : worktreeFolderTaken(s.branch) };
      if (!(err instanceof BranchGoneError)) this.o.ctx.log.warn('could not recreate an unarchived agent\'s worktree', { agentId, error: err instanceof Error ? err.message : 'error' });
      return undefined;
    }
  }

  /**
   * Delete an agent's worktree (archived by now, or still on the Wall; `archivedOnly` leaves a Wall agent alone):
   * Settings › Agents › Clean up worktrees (GitService decides when, and whether the branch goes), reviewers and
   * retrievals. `deleteBranch: false` keeps its branch with the commits. True when the folder was removed,
   * `'recycled'` when it went to the warm pool.
   */
  async removeWorktreeOf(agentId: string, opts: { archivedOnly?: boolean; deleteBranch?: boolean } = {}): Promise<boolean | 'recycled'> {
    const live = this.supervisor.get(agentId);
    if (live) {
      if (opts.archivedOnly) return false;
      if (!live.worktreePath) return false;
      await this.checks?.cancelAndWait(agentId);
      await this.supervisor.remove(agentId, { deleteWorktree: true });
      this.o.ctx.roots.remove(live.worktreePath);
      return true;
    }
    const r = this.o.store.agents.get(agentId);
    const s = r?.summary;
    if (!r || !s?.archived || s.archived.worktreeRemoved || !s.worktreePath || this.removing.has(agentId)) return false;
    // Set before the first await: an Unarchive from now on is refused until the folder is gone.
    this.removing.add(agentId);
    if (s.archived.reason === 'merged' || s.archived.reason === 'discarded') this.mayKeep.set(agentId, s.archived.reason);
    let removed: Awaited<ReturnType<NonNullable<WorktreeProvider['remove']>>>;
    try {
      removed = await this.worktreeProvider().remove!({ agentId, path: s.worktreePath, projectId: r.projectId, ...(s.branch ? { branch: s.branch } : {}), ...(opts.deleteBranch === false ? { deleteBranch: false } : {}) });
    } finally {
      this.removing.delete(agentId);
      this.mayKeep.delete(agentId);
    }
    if (removed === false) return false;
    this.dropRoot(s.worktreePath);
    // The row as it is now (renamed, or deleted for good, while the folder went), never the copy read before.
    const now = this.o.store.agents.get(agentId)?.summary;
    if (!now?.archived || this.supervisor.get(agentId)) return removed === 'recycled' ? 'recycled' : true;
    const next: AgentSummary = { ...now, archived: { ...now.archived, worktreeRemoved: true }, resumeBlocked: WORKTREE_GONE, updatedAt: Date.now() };
    // The folder is the next agent's now: nothing may read or delete it through this one.
    if (removed === 'recycled') delete next.worktreePath;
    this.o.store.agents.saveSummary(next);
    const safe = this.contractSafe(next);
    if (safe) this.o.ctx.emit('agents.archived', safe);
    return removed === 'recycled' ? 'recycled' : true;
  }

  // ---------------------------------------------------------------- flow (Usage › Flow)

  /**
   * Record a moment of an agent's flow in `flow_events` (ids, kinds, times, one small number; never
   * titles, goals or paths). Only branch work counts: reviewers and artifact agents are left out.
   * Local only: no telemetry event carries any of it. Never throws.
   */
  noteFlow(agentId: string, kind: FlowEventKind, extra: { at?: number; value?: number; boardId?: string; cardId?: string; oideVersion?: string; checksList?: string; gateBatch?: FlowGateBatch; dispatch?: FlowDispatch } = {}, opts: { once?: boolean } = {}): void {
    try {
      const spec = this.supervisor.spec(agentId) ?? this.o.store.agents.get(agentId)?.spec;
      if (!spec || spec.reviewOf !== undefined || spec.artifactId !== undefined || spec.workIn === 'artifact-folder' || spec.workIn === 'project-folder') return;
      if (this.noFlow.has(agentId)) return;
      const value = extra.value === undefined ? undefined : Math.max(0, Math.round(extra.value));
      this.o.store.flow.add(
        {
          agentId,
          projectId: spec.projectId,
          kind,
          at: Math.round(extra.at ?? Date.now()),
          ...(value !== undefined ? { value } : {}),
          ...(extra.boardId ? { boardId: extra.boardId } : {}),
          ...(extra.cardId ? { cardId: extra.cardId } : {}),
          ...(extra.oideVersion ? { oideVersion: extra.oideVersion } : {}),
          ...(extra.checksList ? { checksList: extra.checksList } : {}),
          ...(extra.gateBatch ? { gateBatch: extra.gateBatch } : {}),
          ...(extra.dispatch ? { dispatch: extra.dispatch } : {}),
        },
        opts,
      );
    } catch (err) {
      this.o.ctx.log.warn('flow event not recorded', kind, err instanceof Error ? err.name : 'error');
    }
  }

  /**
   * Leave this agent out of the flow (a retrieval agent fetches an artifact; it is not branch work):
   * what it recorded before the caller could say so (its first summary can come before `spawn`
   * returns) is deleted, and nothing more is written.
   */
  excludeFromFlow(agentId: string): void {
    this.noFlow.add(agentId);
    try {
      this.o.store.flow.deleteAgent(agentId);
    } catch (err) {
      this.o.ctx.log.warn('flow events not deleted', err instanceof Error ? err.name : 'error');
    }
  }

  /**
   * The agent was started on a board card (Spawn from a card, or an agent's start_agent with a card):
   * `card_started`, and `card_approved` at the time a person approved that card (ADR 0037), when they
   * did. The caller reads the approval before the board changes (a change can drop it) and passes it
   * only when it still holds; Autopilot, which spends the approval before it starts the agent, passes
   * the time it spent, and why the card waited since (`dispatch`).
   */
  noteCardStarted(agentId: string, boardId: string, cardId: string, approvedAt?: number, dispatch?: FlowDispatch): void {
    this.noteFlow(agentId, 'card_started', { boardId, cardId }, { once: true });
    if (approvedAt !== undefined) this.noteFlow(agentId, 'card_approved', { at: approvedAt, boardId, cardId, ...(dispatch ? { dispatch } : {}) }, { once: true });
  }

  /**
   * "Delete permanently" (after the native confirmation in the handler): the row and its events
   * go, as `agents.remove` did before archiving existed. A worktree still on disk goes with it.
   */
  async deletePermanently(agentId: string): Promise<void> {
    // Unarchive is making its worktree again: deleting the row under it would leave that folder with no agent.
    if (this.unarchiving.has(agentId)) throw new IpcError('It is being unarchived. Try again in a moment.', 'conflict');
    if (this.supervisor.get(agentId)) {
      await this.purge(agentId, true);
      return;
    }
    const r = this.o.store.agents.get(agentId);
    if (!r) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    const s = r.summary;
    const wt = s?.worktreePath ?? r.worktreePath;
    if (wt && !s?.archived?.worktreeRemoved && existsSync(wt)) {
      await this.worktreeProvider().remove!({ agentId, path: wt, projectId: r.projectId, ...((s?.branch ?? r.branch) ? { branch: (s?.branch ?? r.branch)! } : {}) }).catch((err) => this.o.ctx.log.warn('worktree removal failed on delete', agentId, err));
      this.o.ctx.roots.remove(wt);
    }
    this.rows.delete(agentId);
    this.o.store.agents.remove(agentId);
    this.o.pool?.forgetAgent(agentId);
    this.lastStatus.delete(agentId);
    this.autoBlockTold.delete(agentId);
    await this.checks?.forget(agentId);
    this.o.ctx.emit('agents.removed', { agentId });
  }

  events(agentId: string, beforeSeq: number | undefined, limit: number): AgentEvent[] {
    return this.o.store.events.list(agentId, { ...(beforeSeq !== undefined ? { beforeSeq } : {}), limit });
  }

  /** What was attached to the goal of an agent that has not started yet, for the supervisor's record of it. */
  private goalAttachments(agentId: string): MessageAttachment[] {
    const { attachments, unreadable } = this.o.store.agents.goalAttachments(agentId);
    if (unreadable) this.o.ctx.log.error('goal attachments unreadable; left out', { agent: agentId, count: unreadable });
    return attachments;
  }

  /** Restore agents from the last run. Those that were working are resumed with `--resume`. */
  async restore(): Promise<AgentSummary[]> {
    // Archived agents stay in the database (Archived view); only the Wall's come back to the supervisor.
    const records = this.o.store.agents.list({ archived: false });
    // One unreadable row never hides the others (store.agents.list reads rows one by one).
    for (const sk of this.o.store.agents.skipped) this.o.ctx.log.error('agent row unreadable at restore; left out', sk);
    for (const rp of this.o.store.agents.repaired) this.o.ctx.log.warn('agent summary repaired at restore', rp);
    for (const r of records) if (!r.summary) this.o.ctx.log.warn('agent row has no usable summary; left out', { agent: r.id });
    // Working at quit (recorded by shutdown) or at a crash (status still live in the database).
    const marked = new Set(this.o.store.ui.kv.get<string[]>(RESUME_KEY) ?? []);
    this.o.store.ui.kv.delete(RESUME_KEY);
    const mcpDown = Boolean(this.o.mcpReady && !this.o.mcpReady());
    const entries = records
      .filter((r) => r.summary && (r.projectId === ORCHESTRATOR_HOME_ID || this.o.projects.get(r.projectId)))
      .map((r) => {
        const s = r.summary!;
        const working = ACTIVE.has(s.status) || marked.has(s.id);
        const interruption = !working ? undefined : mcpDown ? ('mcp-down' as const) : marked.has(s.id) ? ('restart' as const) : ('crash' as const);
        const held = this.o.store.agents.held(r.id);
        if (held.unreadable) this.o.ctx.log.error('held messages unreadable at restore; left out', { agent: r.id, count: held.unreadable });
        return { spec: r.spec, summary: s, lastSeq: this.o.store.events.lastSeq(r.id), ...(interruption ? { interruption } : {}), ...(held.messages.length ? { held: held.messages } : {}), firstAttachments: this.goalAttachments(r.id) };
      });
    // A reviewer is not resumed: its review ended with the last run (ReviewerService.recover archives it).
    const wasActive = entries.filter((e) => e.interruption && e.spec.reviewOf === undefined).map((e) => e.summary.id);
    for (const e of entries) {
      this.rows.add(e.summary.id);
      // An artifact agent's folder is app data, never a worktree root (as in onSummary).
      if (e.summary.worktreePath && e.spec.workIn !== 'artifact-folder' && e.summary.workIn !== 'artifact-folder') {
        const p = this.o.projects.get(e.spec.projectId);
        if (p && !samePath(p.path, e.summary.worktreePath)) this.openWorktree(e.summary.worktreePath, p);
      }
    }
    const restored = this.supervisor.restore(entries);
    this.vaultRestoring = true;
    for (const s of restored) if (s.vaultWait) this.vaultWaiting.set(s.id, s);
    for (const s of restored) this.lastStatus.set(s.id, s.status);
    // Agents restored waiting on you (a question, an interrupted prompt) count on the app icon at once.
    this.updateAttention();
    if (wasActive.length && mcpDown) {
      // No permission-prompt server: leave them stopped and resumable, and resume on the next start.
      this.o.store.ui.kv.set(RESUME_KEY, wasActive);
      this.deferredResume = wasActive;
      this.o.ctx.log.warn('MCP server down: not resuming agents', { count: wasActive.length });
      return this.list();
    }
    for (const id of wasActive) await this.supervisor.resume(id).catch((err) => this.o.ctx.log.warn('resume after restart failed', id, err));
    return this.list();
  }

  /** Quit: deny pending prompts (broker), stop processes; sessions stay resumable and resume on next start. */
  async shutdown(): Promise<void> {
    const live = this.list().filter((a) => ACTIVE.has(a.status) || this.deferredResume.includes(a.id)).map((a) => a.id);
    this.o.store.ui.kv.set(RESUME_KEY, live);
    this.jobEnds.dispose();
    await this.o.mcp.close().catch(() => undefined);
    await this.supervisor.shutdown();
    this.eventWriter.flush();
    if (this.eventWriter.queued || this.eventWriter.dropped) this.o.ctx.log.warn('agent events not saved at quit', { queued: this.eventWriter.queued, dropped: this.eventWriter.dropped });
  }
}
