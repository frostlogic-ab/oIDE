import type {
  AgentEvent,
  AgentProvider,
  AgentSpec,
  AgentSummary,
  CheckResult,
  CliInfo,
  CustomModel,
  MessageAttachment,
  PermissionAnswer,
  PermissionRequest,
  PermissionResolvedReason,
  ReviewEvidence,
  Settings,
  Technique,
  UserMessage,
} from '@oide/protocol';
import type { ExtensionInstructions, ExtensionToolRef, GateCheck, SshAgentRef } from './args.js';
import type { ArtifactResolver, DesignRulesRef } from './messages.js';

/**
 * Dependencies the Supervisor needs from the rest of main. Implemented by other packages:
 * WorktreeProvider (packages/git), EventSink + SettingsProvider + SecretProvider (packages/store,
 * apps/desktop main), PermissionBroker (packages/mcp-server's OideMcpServer satisfies it structurally).
 */

export interface WorktreeResult {
  /** Absolute path the agent runs in (its worktree, or the project folder for workIn=project-folder). */
  path: string;
  branch?: string;
  baseRef?: string;
}

export interface WorktreeProvider {
  /** Create the agent's worktree (`git worktree add -b oide/<slug> <path> <base>`), or return the project folder. */
  create(input: { agentId: string; slug: string; spec: AgentSpec }): Promise<WorktreeResult>;
  /**
   * Prepare a new worktree: `.oide/setup`, or the lockfile install when none is declared (only for trusted
   * projects; the provider decides). `onStart(label)` names what runs; output lines go to the tile.
   * `retryIn`: it failed in a reused worktree, which the provider drops. The agent moves to this fresh one, and its
   * setup runs there.
   */
  runSetup?(input: { agentId: string; path: string; spec: AgentSpec; onStart?: (label?: string) => void; onOutput?: (line: string) => void; /** Aborted when the agent is removed or archived: end the setup's process tree. */ signal?: AbortSignal }): Promise<{ ok: boolean; output?: string; retryIn?: WorktreeResult }>;
  /**
   * `git worktree remove` + branch delete, used by `remove(agentId, { deleteWorktree: true })` and
   * `archive`. Resolves `false` when it left the folder alone (the project folder itself), and `'recycled'`
   * when the folder stays for another agent (warm worktrees): this agent must forget its path. `deleteBranch: false`
   * deletes the folder and keeps the branch with its commits (worktree cleanup of unmerged work); default true.
   */
  remove?(input: { agentId: string; path: string; branch?: string; projectId: string; deleteBranch?: boolean }): Promise<void | boolean | 'recycled'>;
}

export interface EventSink {
  /** Persist one normalized event plus the raw stdout JSON it came from (when any). */
  append(event: AgentEvent, raw?: string): void | Promise<void>;
  /** Optional: every stdout line, including lines that produce no events (hooks, message_start, …). */
  appendRaw?(agentId: string, line: string): void | Promise<void>;
  /** Persist the latest summary and spec so agents can be restored after an app restart. */
  saveSummary?(summary: AgentSummary, spec: AgentSpec): void | Promise<void>;
  /**
   * Persist the messages that wait for the agent (in the queue, paused, starting), oldest first, in place of those
   * saved before; an empty list: none wait any more. `RestoreEntry.held` gives them back after an app restart.
   */
  saveHeld?(agentId: string, messages: readonly UserMessage[]): void | Promise<void>;
  /**
   * Persist what was attached to the goal of an agent that has not started, once per spawned agent; an empty list: the
   * goal was sent, forget them. `RestoreEntry.firstAttachments` gives them back after an app restart or from the archive.
   */
  saveFirstAttachments?(agentId: string, attachments: readonly MessageAttachment[]): void | Promise<void>;
  /** Forget the agent, its saved held messages and goal attachments included. */
  removeAgent?(agentId: string): void | Promise<void>;
}

export interface ProjectInfo {
  path: string;
  /** The project's name in oIDE (an artifact agent's contract names it). */
  name?: string;
  trusted: boolean;
  /** `.oide/permissions.json`. */
  rules?: { allow: string[]; ask?: string[]; deny: string[] };
}

export type McpServerEntry =
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; /** Claude Code loads the tools from the start instead of deferring them. */ alwaysLoad?: true };

/** An MCP server in ACP `session/new` form (structurally the same as packages/mcp-server's). */
export type AcpMcpServer =
  | { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

export interface SettingsProvider {
  get(): Settings | Promise<Settings>;
  /** The Claude Code CLI. */
  cli(): CliInfo | Promise<CliInfo>;
  /** Another agent CLI (ADR 0030): the user's `agy` for Antigravity. Without it those agents cannot start. */
  providerCli?(provider: Exclude<AgentProvider, 'claude'>): CliInfo | Promise<CliInfo>;
  /** Techniques available for this project, in Settings order (global then project). */
  techniques?(projectId: string): Technique[] | Promise<Technique[]>;
  project?(projectId: string): ProjectInfo | undefined | Promise<ProjectInfo | undefined>;
  /** Extension and custom-server tools for this agent, with risk labels. */
  extensionTools?(spec: AgentSpec, agentId: string): ExtensionToolRef[] | Promise<ExtensionToolRef[]>;
  /** What built-in extensions say about their servers in `extraMcpServers`, for the system prompt. */
  extensionInstructions?(spec: AgentSpec, agentId: string): readonly ExtensionInstructions[] | Promise<readonly ExtensionInstructions[]>;
  /** Extension / custom MCP servers to merge into the agent's mcp.json (never named `oide`). */
  extraMcpServers?(spec: AgentSpec, agentId: string): Record<string, McpServerEntry> | Promise<Record<string, McpServerEntry>>;
  /**
   * Extra env for this agent's process on every launch: values for the `${VAR}` placeholders of
   * custom MCP servers (from oIDE's keychain store). Never Claude credentials; never written to disk.
   */
  extraEnv?(spec: AgentSpec, agentId: string): Record<string, string> | Promise<Record<string, string>>;
  /**
   * The agent's own SSH agent for keys in the Vault, asked at every launch; `cwd` is its folder. Undefined without a
   * Vault. Never asked for an agent that may not log in with a key of it (`mayUseVaultSsh`).
   */
  sshAgent?(spec: AgentSpec, agentId: string, cwd: string): Promise<SshAgentRef | undefined>;
  customModel?(id: string): CustomModel | undefined | Promise<CustomModel | undefined>;
  /**
   * CLAUDE_CONFIG_DIR of a Claude Code account (ADR 0021), created if missing; undefined when the
   * account was removed. Main derives it from the id; oIDE never reads what the CLI writes there.
   */
  accountConfigDir?(accountId: string): string | undefined | Promise<string | undefined>;
  /** "Always in <project>": save an allow rule (e.g. `Bash(npm test)`) to `.oide/permissions.json`. */
  addAllowRule?(projectId: string, rule: string): void | Promise<void>;
  resolveArtifact?: ArtifactResolver;
  /**
   * The rules an artifact agent's design follows (artifacts.md › Design rules): its own, else its project's
   * default, with a project file resolved and checked to sit inside the project. Asked at every launch.
   */
  designRules?(artifactId: string): DesignRulesRef | undefined | Promise<DesignRulesRef | undefined>;
  /**
   * Settings › Orchestrator › Bypass all permissions, read at every prompt of the orchestrator's own: oIDE then allows it
   * instead of asking the person. Unset: off.
   */
  orchestratorBypass?(): boolean;
  /** Main's check that this agent may start agents (ADR 0027); tells buildLaunch whether to describe the tools. */
  startAgents?(spec: AgentSpec, agentId: string): boolean;
  /** `mcp__oide__capture_page` is offered (desktop only, ADR 0041): the contract then asks for screenshots as evidence. */
  capturePages?(): boolean;
  /** `mcp__oide__web_capture` is offered to research agents (ADR 0062: the desktop, or a web server with a sandboxed Chromium). */
  webCapture?(): boolean;
  /** There is a Vault, locked or not (ADR 0068), read at every launch: the contract of an agent that may use it can then say so. */
  vault?(): boolean;
  /** A research agent is offered `mcp__oide__research_handoff` (ADR 0056): its contract says when to call it. */
  researchHandoff?(): boolean;
  /**
   * Designs linked on the board card this agent builds (artifact ids, still there and visible to its
   * project), asked at every launch: with capture_page offered, the contract asks for screenshots at the
   * design's widths, captioned with the design page each matches (ADR 0041 amendment).
   */
  linkedDesigns?(spec: AgentSpec, agentId: string): readonly string[] | Promise<readonly string[]>;
  /**
   * The checks oIDE's verification gate will run on this agent's work after it submits (main's
   * ChecksService.gateChecksFor), read at every launch. Empty when the gate will not run checks for it:
   * the prompt then says nothing about them. `cwd`: the agent's folder (its worktree, or the project).
   */
  gateChecks?(spec: AgentSpec, agentId: string, cwd: string): readonly GateCheck[] | Promise<readonly GateCheck[]>;
  /**
   * The contract asks this agent for a pull request draft (`pr` in submit_for_review), asked at every launch.
   * Main says false when the agent's project lands with Merge into main (oIDE opens no pull request there).
   * Unset or a failure: true, the prompt as before.
   */
  prDraft?(spec: AgentSpec, agentId: string): boolean | Promise<boolean>;
  /**
   * The project uses Conventional Commits, asked at every launch: the contract then asks for them in every commit
   * subject. `cwd`: the agent's folder (its worktree, or the project). Unset or a failure: false, no such line.
   */
  conventionalCommits?(spec: AgentSpec, agentId: string, cwd: string): boolean | Promise<boolean>;
}

/**
 * Prepares a message's attachments in the agent's folder before they reach the CLI: copies picked or
 * dropped files under `.oide/attachments/` and returns them with paths relative to `cwd`. Images pass
 * through. Implemented in main; without it, file attachments keep the paths they came with.
 */
export interface AttachmentProvider {
  materialize(input: { agentId: string; projectId: string; cwd: string; attachments: readonly MessageAttachment[] }): Promise<MessageAttachment[]>;
}

export interface SecretProvider {
  /** Key of a custom model endpoint, for this agent's launch, from oIDE's keychain store or the Vault. Never Claude credentials. */
  customModelKey(customModelId: string, agent: { id: string; name: string }): Promise<string | undefined>;
  /** Its key is in the Vault, which is locked: an agent on it waits in the queue until `keysChanged`. */
  keyIsLocked?(customModelId: string): boolean;
  /** A token or a secret variable of an MCP server this agent gets is in the locked Vault: it waits the same way. */
  serverSecretIsLocked?(spec: AgentSpec): boolean;
}

/** Callbacks the MCP server calls for one agent. */
export type TitleResult = { ok: true; title: string } | { ok: false; message: string };

export interface AgentToolHandlers {
  onPermissionRequest(request: PermissionRequest): void;
  /** `reason`: `quit` when oIDE denied the prompt because it was closing, `expired` when the CLI dropped the call that asked. */
  onPermissionResolved(requestId: string, behavior: 'allow' | 'deny', reason?: PermissionResolvedReason): void;
  onReview(review: { summary: string; checks: CheckResult[]; pr?: { title: string; body: string }; evidence?: ReviewEvidence[] }): void;
  /**
   * `set_title`: the agent names its task. Returns the title oIDE kept, or why it was refused (the
   * user gave the title, or it was empty after cleaning). Optional: without it the tool is refused.
   */
  onTitle?(title: string): TitleResult;
}

export interface PermissionBroker {
  /**
   * Create the agent's endpoint and write `<app-data>/agents/<id>/mcp.json`. Called on every
   * launch. `secretEnv` holds custom-server secrets for `${VAR}` placeholders; the broker keeps what
   * it can out of the agent env (stdio launcher, SEC-11) and returns in `env` what the agent process
   * must carry (its own MCP secret for the header placeholder, SEC-16, plus leftovers).
   */
  registerAgent(
    agentId: string,
    handlers: AgentToolHandlers,
    extraServers?: Record<string, McpServerEntry>,
    options?: { projectId?: string; secretEnv?: Record<string, string> },
  ): Promise<{ mcpConfigPath: string; env?: Record<string, string>; acpServers?: AcpMcpServer[] }>;
  /**
   * An ACP agent's permission request (ADR 0030): the same prompt, pending list and exact-id answer as
   * the Claude Code CLI's `permission_prompt` tool. Optional: without it ACP agents' requests are denied.
   */
  requestPermission?(agentId: string, toolName: string, input: unknown, toolUseId?: string, signal?: AbortSignal): Promise<{ behavior: 'allow' } | { behavior: 'deny'; message: string }>;
  /** Deny the agent's pending prompts and drop its endpoint. */
  unregisterAgent(agentId: string): Promise<void>;
  /** Resolve a pending prompt. Returns false unless `requestId` is exactly a pending id. */
  answer(requestId: string, answer: PermissionAnswer): boolean;
}
