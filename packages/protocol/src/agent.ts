import { z } from 'zod';
import { AccountId } from './accounts.js';
import { AutopilotHoldReason } from './autopilot-holds.js';
import { ACCEPTANCE_CRITERIA_LIMITS } from './board.js';
import { NeedsPerson } from './human-paths.js';
import { EVIDENCE_LIMITS, ReviewEvidence } from './evidence.js';
import { Id } from './id.js';
import { VAULT_ENTRY_LIMITS, VaultNotWoken, VaultUse } from './vault.js';
import { VideoExportState } from './video-export.js';

/**
 * Agent-level schemas shared by main, renderer and extensions.
 * See docs/wiki/pages/agent-supervisor.md and the build brief (raw/build-brief.md).
 */

export { Id };

/** A git ref, branch or sha safe on a git command line: no leading '-', no whitespace or '..' (SEC-21). */
export const GitRef = z.string().regex(/^(?!-)(?!.*\.\.)[A-Za-z0-9._/@{}~^+-]{1,255}$/, 'Not a valid git ref');

/** Permission modes as shown in Spawn. Values are the CLI's `--permission-mode` values. */
export const PermissionMode = z.enum(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  default: 'Manual',
  acceptEdits: 'Edit automatically',
  plan: 'Plan',
  auto: 'Auto',
  bypassPermissions: 'Bypass',
};

/**
 * The agent CLI an agent runs on (ADR 0030, wiki agent-providers.md): the user's own `claude`
 * (stream-json), the user's own Antigravity `agy` (Agent Client Protocol) or the user's own OpenAI
 * `codex` (its app-server protocol, ADR 0040). Cursor can join later.
 */
export const AgentProvider = z.enum(['claude', 'antigravity', 'codex']);
export type AgentProvider = z.infer<typeof AgentProvider>;
export const AGENT_PROVIDERS: readonly AgentProvider[] = AgentProvider.options;

export const AGENT_PROVIDER_LABELS: Record<AgentProvider, string> = {
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
};

export interface CliInstall {
  /** The vendor's own installer for macOS and Linux, run in any terminal. */
  posix: string;
  /** The vendor's own installer for Windows, run in PowerShell. */
  windows: string;
  /** The vendor's page these commands are on. Main opens only allow-listed pages (`main/security/external.ts`). */
  url: string;
}

/**
 * How to install each agent CLI, copied from the vendor's own page (`url`, read 2026-12-27). oIDE shows the command and
 * never runs it. Each installer puts the CLI in a folder detection tries after PATH (agent-core `cli.ts`, `known*Paths`),
 * so Check again finds it without a restart.
 */
export const AGENT_CLI_INSTALL: Record<AgentProvider, CliInstall> = {
  claude: {
    posix: 'curl -fsSL https://claude.ai/install.sh | bash',
    windows: 'irm https://claude.ai/install.ps1 | iex',
    url: 'https://code.claude.com/docs/en/setup',
  },
  antigravity: {
    posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
    url: 'https://antigravity.google/docs/cli',
  },
  codex: {
    posix: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    windows: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
    url: 'https://github.com/openai/codex',
  },
};

/** The install command of a CLI for the operating system oIDE (or its web server) runs on (`OideBridge.platform`). */
export function cliInstallCommand(provider: AgentProvider, platform: string): string {
  const i = AGENT_CLI_INSTALL[provider];
  return platform === 'win32' ? i.windows : i.posix;
}

/**
 * The CLIs other than Claude Code (ADR 0030, ADR 0040): driven over JSON-RPC, their session id is their own
 * (known once the session started), they ask oIDE before tool calls, and oIDE applies the permission rules.
 */
export function isRpcProvider(p: AgentProvider): p is Exclude<AgentProvider, 'claude'> {
  return p !== 'claude';
}

/** The provider of a spec or summary; agents saved before providers existed are Claude Code agents. */
export function providerOf(x: { provider?: AgentProvider | undefined } | undefined): AgentProvider {
  return x?.provider ?? 'claude';
}

/**
 * Whether an agent takes a Settings › Agents › Max running slot. Artifact agents (`workIn: 'artifact-folder'`)
 * do not (ADR 0017 §1): a chat in a scratch folder is not a builder's load, so it neither waits for a slot
 * nor holds one back from a builder, Autopilot or a schedule. A research agent (`purpose: 'research'`,
 * ADR 0056) is one of those conversations and takes no slot either.
 */
export function takesRunningSlot(x: { workIn?: string | undefined; purpose?: string | undefined; kind?: string | undefined } | undefined): boolean {
  // The orchestrator (ADR 0059) takes no slot either; the agents it starts are ordinary agents and do.
  if (x?.kind === 'orchestrator') return false;
  // A video export (ADR 0052) renders for minutes in a headless browser: a builder's load, so it waits for a slot.
  return x?.workIn !== 'artifact-folder' || x.purpose === 'video-export';
}

/** Statuses that hold a running slot. Idle agents (has-question, turn-ended, waiting-on-job, ready-for-review) do not. */
export const RUNNING_SLOT_STATUSES: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);

/**
 * Whether this agent holds a Max running slot now, read from its summary: what the window counts. The supervisor's
 * `runningCount` goes by the same two rules, and also knows whether the process lives.
 */
export function holdsRunningSlot(a: Pick<AgentSummary, 'status' | 'workIn' | 'purpose' | 'kind'>): boolean {
  return RUNNING_SLOT_STATUSES.has(a.status) && takesRunningSlot(a);
}

/**
 * What an agent oIDE started for one job is for, when it is not an ordinary or artifact agent.
 * `video-export` (ADR 0052, wiki video-export.md): a Wall session that makes a video of the design
 * `artifactId` in its scratch folder. It reads the design and never writes it; every render is a take
 * handed back with `video_export_finish`. Set by main only (the video export service); refused from Spawn
 * and from `artifacts.startAgent`.
 * `research` (ADR 0056, wiki research.md): the artifact agent of a research record (a doc marked
 * `ArtifactMeta.research`). It reads the project read-only, the web and its subagents' reports, and writes
 * only its record: no cards, no other artifact, no agents. Set by main only (`artifacts.startResearch`),
 * Claude Code only, never in Bypass; refused from Spawn and from `artifacts.startAgent`.
 */
export const AgentPurpose = z.enum(['video-export', 'research']);
export type AgentPurpose = z.infer<typeof AgentPurpose>;

/**
 * Whether an agent is one of its artifact's design conversations (the Agent panel's tabs, counted toward
 * `MAX_LIVE_ARTIFACT_CONVERSATIONS`). A video export session is a Wall session, not a conversation; a
 * research agent (`purpose: 'research'`, ADR 0056) is one of its record's conversations.
 */
export function isArtifactConversation(x: { artifactId?: string | undefined; purpose?: string | undefined }): boolean {
  return x.artifactId !== undefined && x.purpose !== 'video-export';
}

/**
 * The most live (not archived) conversations one artifact has at once (ADR 0017, amendment 2026-12-07:
 * several conversations): a board's chat next to a planning agent, or two plans side by side. They take
 * no Max running slot, so this cap keeps them in check. A start, a plan or a Continue beyond it is `busy`.
 */
export const MAX_LIVE_ARTIFACT_CONVERSATIONS = 3;

/** Why another conversation can't start on an artifact that has `MAX_LIVE_ARTIFACT_CONVERSATIONS` live ones. */
export function artifactConversationCapMessage(endFirst?: string): string {
  const which = endFirst ? `End one first ("${endFirst}", for example)` : 'End one first';
  return `This artifact already has ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations, the most at once. ${which}: the × on its tab at the top of the Agent panel. It stays in History.`;
}

/**
 * A kind of agent oIDE runs for itself, not for a task. `orchestrator` (ADR 0059, wiki orchestrator.md): the one
 * agent per computer the person talks to, in its scratch folder `<userData>/orchestrator/<agentId>`; not on the
 * Wall, no Max running slot. Set by main only (the orchestrator service); refused from Spawn and from agents.
 */
export const AgentKind = z.enum(['orchestrator']);
export type AgentKind = z.infer<typeof AgentKind>;

export const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof Effort>;

/**
 * Where an agent works. `artifact-folder`: an artifact agent (Artifacts › open view) works in an
 * empty scratch folder of its own under oIDE's app data, never in a repo; it edits its artifact
 * through oIDE's MCP artifact tools.
 */
export const WorkIn = z.enum(['worktree-from-main', 'worktree-from-current', 'project-folder', 'artifact-folder']);
export type WorkIn = z.infer<typeof WorkIn>;

export const ModelSlot = z.object({
  /** Alias ("opus", "sonnet", "haiku") for "Latest", or an exact model id when pinned. */
  model: z.string().min(1),
  effort: Effort.optional(),
});
export type ModelSlot = z.infer<typeof ModelSlot>;

export const ModelStrategy = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single'), lead: ModelSlot }),
  z.object({ kind: z.literal('subagent-model'), lead: ModelSlot, subagents: ModelSlot }),
  z.object({
    kind: z.literal('routed'),
    lead: ModelSlot,
    simple: ModelSlot,
    standard: ModelSlot,
    complex: ModelSlot,
  }),
]);
export type ModelStrategy = z.infer<typeof ModelStrategy>;

/** The board card an Autopilot agent was started for (ADR 0039); the title as it was when it started. */
export const AutopilotMark = z.object({
  boardId: Id,
  cardId: z.string().min(1).max(64),
  cardTitle: z.string().max(500).optional(),
  /**
   * The card is oIDE's own fixer card for a failing main (ADR 0039 amendment 2026-12-07): its gate never ends
   * `base-failing`, and landing lets it through the holds on a red main. Set by main only, like the mark.
   */
  mainFix: z.literal(true).optional(),
});
export type AutopilotMark = z.infer<typeof AutopilotMark>;

export const ContextChip = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('artifact'), id: Id, title: z.string() }),
  z.object({ kind: z.literal('file'), path: z.string(), title: z.string().optional() }),
  z.object({ kind: z.literal('url'), url: z.string().url(), title: z.string().optional() }),
]);
export type ContextChip = z.infer<typeof ContextChip>;

/**
 * Attachments on a user message (Focus composer, Wall reply, Spawn goal). Images travel as
 * stream-json image content blocks (verified on CLI 2.1.325); other files are copied into the
 * agent's folder under `.oide/attachments/` and named in the text. Main re-checks every limit.
 */
export const ATTACHMENT_LIMITS = {
  /** Decoded bytes per image (the API's own per-image limit). */
  imageBytes: 5 * 1024 * 1024,
  /** Decoded image bytes in one message (keeps the request under the API's request size). */
  imagesTotalBytes: 20 * 1024 * 1024,
  fileBytes: 25 * 1024 * 1024,
  count: 10,
} as const;

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const ImageMediaType = z.enum(IMAGE_MEDIA_TYPES);
export type ImageMediaType = z.infer<typeof ImageMediaType>;

/** Largest image file `agents.readImage` sends to the window (an image an agent Read, under its line in Focus). */
export const READ_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** An image file an agent read with Read / read_file, as main sends it (`agents.readImage`). */
export const ReadImage = z.object({
  mediaType: ImageMediaType,
  dataBase64: z.string().min(4),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
});
export type ReadImage = z.infer<typeof ReadImage>;

/** Decoded size of a base64 string (no whitespace). */
export function base64Bytes(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const AttachmentName = z.string().min(1).max(255);

export const ImageAttachment = z.object({
  kind: z.literal('image'),
  mediaType: ImageMediaType,
  dataBase64: z
    .string()
    .min(4)
    .max(Math.ceil(ATTACHMENT_LIMITS.imageBytes / 3) * 4)
    .refine((s) => s.length % 4 === 0 && BASE64.test(s), 'Image data is not valid base64'),
  name: AttachmentName.optional(),
});
export type ImageAttachment = z.infer<typeof ImageAttachment>;

export const FileAttachment = z.object({
  kind: z.literal('file'),
  /** From the renderer: the absolute path picked or dropped. Once delivered: the copy's path relative to the agent's folder. */
  path: z.string().min(1).max(4096),
  name: AttachmentName,
  size: z.number().int().nonnegative().max(ATTACHMENT_LIMITS.fileBytes),
});
export type FileAttachment = z.infer<typeof FileAttachment>;

export const MessageAttachment = z.discriminatedUnion('kind', [ImageAttachment, FileAttachment]);
export type MessageAttachment = z.infer<typeof MessageAttachment>;
export const MessageAttachments = z.array(MessageAttachment).max(ATTACHMENT_LIMITS.count, `At most ${ATTACHMENT_LIMITS.count} attachments per message`);

/** A custom model endpoint ("Your models"). The secret lives in the keychain or the Vault, referenced by id. */
export const CustomModelRef = z.object({ id: Id });
export type CustomModelRef = z.infer<typeof CustomModelRef>;

/** Longest goal an agent may be given (Spawn, `agents.setGoal`). */
export const AGENT_GOAL_MAX = 100_000;

/** Everything Spawn collects. The supervisor turns this into flags, env and the first message. */
export const AgentSpec = z.object({
  /**
   * The agent CLI it runs on. Unset = Claude Code (specs saved before providers existed). Fixed for
   * the agent's life: its session lives in that CLI. Antigravity agents use `strategy: single` with an
   * `agy` model slug, and never set `accountId` or `customModel`.
   */
  provider: AgentProvider.optional(),
  projectId: Id,
  title: z.string().min(1).max(200),
  /**
   * The title is only a stand-in made from the start of the goal (Spawn): the agent is asked to name
   * the task itself through `mcp__oide__set_title`. Cleared once it has. Unset when a title was given.
   */
  autoTitle: z.boolean().optional(),
  goal: z.string().min(1).max(AGENT_GOAL_MAX),
  context: z.array(ContextChip).default([]),
  /** Images and files sent with the first message (not persisted with the spec; see supervisor). */
  attachments: MessageAttachments.optional(),
  workIn: WorkIn.default('worktree-from-main'),
  /** Start the worktree from this branch or ref instead of the one `workIn` picks (reconcile agents). */
  baseRef: GitRef.optional(),
  mode: PermissionMode.default('auto'),
  strategy: ModelStrategy,
  customModel: CustomModelRef.optional(),
  /**
   * Claude Code account the agent runs on (its own CLAUDE_CONFIG_DIR, ADR 0021). Unset = the CLI's
   * default config. Fixed for the agent's life: its sessions live in that account's folder.
   */
  accountId: AccountId.optional(),
  /** Technique ids, applied in Settings order. */
  techniques: z.array(Id).default([]),
  /**
   * Extension ids whose tools this agent gets, out of those on for the project. Empty = every extension
   * on for the project, unless `extensionsOnly` is set.
   */
  extensions: z.array(Id).default([]),
  /**
   * `extensions` is the exact list: an empty one means no extension at all. It still only narrows (an
   * extension that is off for the project stays off), and custom MCP servers are not extensions. Set by
   * Spawn when every offered extension is unticked (a schedule keeps it), and by main for an agent
   * Autopilot starts; refused for every other agent oIDE or an agent starts.
   */
  extensionsOnly: z.literal(true).optional(),
  attempts: z.number().int().min(1).max(6).default(1),
  /** Shared by parallel attempts. */
  attemptGroup: Id.optional(),
  /**
   * An artifact agent: it lives in the artifact's open view and edits this artifact's files (only
   * this one) through oIDE's MCP artifact tools. Set by main (`artifacts.startAgent`), with
   * `workIn: 'artifact-folder'`; refused from Spawn.
   */
  artifactId: Id.optional(),
  /**
   * What the agent is for (`AgentPurpose`): `video-export` or `research`, only with `workIn: 'artifact-folder'`
   * and `artifactId`, Claude Code only. Set by main only (the video export service, `artifacts.startResearch`);
   * refused from Spawn.
   */
  purpose: AgentPurpose.optional(),
  /**
   * A board's planning agent (kanban-boards.md › Plan with an agent): the artifact agent of the board
   * `artifactId`, started by the board header's Plan with an agent… It reads the project read-only and
   * may only add cards to the board's first column without a role and set what they wait for. Set by
   * main only (`artifacts.planBoard`); refused from Spawn. Claude Code only.
   */
  boardPlan: z.literal(true).optional(),
  /**
   * A board's triage agent (ADR 0057): the artifact agent of the board `artifactId` that triages the
   * approved cards of its round before Autopilot starts them; its edits of those cards keep their
   * approval. Read-only on the project, never Bypass. Set by main only; refused from Spawn, agents and
   * extensions. Claude Code only.
   */
  boardTriage: z.literal(true).optional(),
  /**
   * Started by another agent through `mcp__oide__agents_start` (ADR 0027): that agent's id. Set by
   * main only (refused from Spawn). An agent started by an agent cannot start agents itself.
   */
  startedBy: Id.optional(),
  /**
   * Started by Autopilot (ADR 0039) for this card of this board, which a person approved. Set by main
   * only (refused from Spawn and from agents). Such an agent cannot start agents (one level, ADR 0027).
   */
  autopilot: AutopilotMark.optional(),
  /**
   * Started by this schedule (ADR 0039, Schedules) at one of its times, or by its Run now. Set by main
   * only (refused from Spawn and from agents). Such an agent cannot start agents (one level, ADR 0027).
   */
  schedule: Id.optional(),
  /**
   * A reviewer (ADR 0034): it reviews this builder agent's work, read-only, in a throwaway worktree
   * from the builder's branch, and ends with `mcp__oide__submit_verdict`. Set by main only
   * (`ReviewerService`); refused from Spawn.
   */
  reviewOf: Id.optional(),
  /** What kind of agent oIDE runs for itself (`AgentKind`): `orchestrator` (ADR 0059). Set by main only; refused from Spawn. */
  kind: AgentKind.optional(),
});
export type AgentSpec = z.infer<typeof AgentSpec>;
export type AgentSpecInput = z.input<typeof AgentSpec>;

/**
 * Limits on agents started by agents (`mcp__oide__agents_start`, ADR 0027). `live`: most agents one
 * agent may have on the Wall at once (archived ones do not count). `goal`: longest goal it may give.
 */
export const AGENT_START_LIMITS = { live: 8, goal: 50_000 } as const;

/** Longest title an agent may give itself (`mcp__oide__set_title`). */
export const AGENT_TITLE_MAX = 80;

/**
 * Clean a title an agent proposed: one line, no control characters, no wrapping quotes or trailing
 * full stop, at most AGENT_TITLE_MAX characters. Undefined when nothing is left.
 */
export function cleanAgentTitle(raw: string): string | undefined {
  let t = raw
    // eslint-disable-next-line no-control-regex -- stripping control and bidi characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[\u00ad\u061c\u180e\u2060-\u2064\u3164\ufeff\u{e0000}-\u{e007f}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const pairs: Record<string, string> = { '"': '"', "'": "'", '`': '`', '\u201c': '\u201d', '\u2018': '\u2019', '*': '*', _: '_' };
  for (;;) {
    const label = t.replace(/^title:\s*/i, '');
    const inner = t.slice(1, -1);
    const bold = /^(\*\*|__)(.+)\1$/.exec(t);
    // Strip a wrapping pair only when it is not also used inside ("`a` and `b`" stays as it is).
    if (label !== t) t = label;
    else if (bold && bold[2]!.trim() && !bold[2]!.includes(bold[1]!)) t = bold[2]!.trim();
    else if (t.length >= 2 && pairs[t[0]!] === t[t.length - 1] && inner.trim() && !inner.includes(t[0]!) && !inner.includes(t[t.length - 1]!)) t = inner.trim();
    else break;
  }
  t = t.replace(/[.\s]+$/, '');
  const chars = [...t];
  if (chars.length > AGENT_TITLE_MAX) t = `${chars.slice(0, AGENT_TITLE_MAX - 1).join('').trimEnd()}…`;
  return t || undefined;
}

export const AgentStatus = z.enum([
  'queued',
  'starting',
  'running',
  'needs-permission',
  'has-question',
  'turn-ended',
  'waiting-on-job',
  'ready-for-review',
  'paused',
  'stopped',
  'rate-limited',
  'error',
  'done',
]);
export type AgentStatus = z.infer<typeof AgentStatus>;

/**
 * Statuses that count as "Needs you" on the Wall. `turn-ended` (a turn that submitted nothing and asked nothing) is not
 * one, nor is `waiting-on-job` (such a turn, with a command the agent started still running in the background).
 */
export const NEEDS_YOU: ReadonlySet<AgentStatus> = new Set(['needs-permission', 'has-question', 'error', 'rate-limited']);

export const SubagentTier = z.enum(['simple', 'standard', 'complex', 'custom']);
export type SubagentTier = z.infer<typeof SubagentTier>;

export const SubagentStatus = z.enum(['queued', 'running', 'needs-permission', 'done', 'error', 'stopped']);
export type SubagentStatus = z.infer<typeof SubagentStatus>;

export const TokenUsage = z.object({
  input: z.number().int().nonnegative().default(0),
  output: z.number().int().nonnegative().default(0),
  cacheRead: z.number().int().nonnegative().default(0),
  cacheCreation: z.number().int().nonnegative().default(0),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

export const SubagentInfo = z.object({
  /** The lead's Task tool_use id. */
  id: Id,
  agentId: Id,
  name: z.string(),
  task: z.string(),
  subagentType: z.string().optional(),
  tier: SubagentTier.optional(),
  model: z.string().optional(),
  effort: Effort.optional(),
  status: SubagentStatus,
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  usage: TokenUsage.optional(),
  contextUsed: z.number().optional(),
  /** The subagent model's own context window, when its model is known (else the lead's applies). */
  contextWindow: z.number().positive().optional(),
  report: z.string().optional(),
});
export type SubagentInfo = z.infer<typeof SubagentInfo>;

/**
 * A background command's state (ADR 0054). `stopped`: ended by the agent's kill tool, by oIDE, or by the agent's
 * process ending; `timed-out`: the CLI killed it at its time limit.
 */
export const BackgroundCommandStatus = z.enum(['running', 'done', 'failed', 'timed-out', 'stopped']);
export type BackgroundCommandStatus = z.infer<typeof BackgroundCommandStatus>;

/** How much of a background command's output a summary keeps (its end). */
export const BACKGROUND_OUTPUT_TAIL = 4096;

/**
 * One command an agent left running in the background (Claude Code's Bash `run_in_background`, or a foreground one
 * moved there past its timeout; a Codex unified-exec terminal; an agy `run_command` past `WaitMsBeforeAsync`),
 * built from the CLI's stream by agent-core's BackgroundCommandTracker.
 */
export const BackgroundCommandInfo = z.object({
  /** The CLI's own id: Claude Code's task id, Codex's `processId`; the tool call id where the CLI has none (agy). */
  id: z.string().min(1).max(200),
  agentId: Id,
  /** The tool call that started it (Bash / run_command). */
  toolUseId: z.string(),
  /** Started by a subagent: that subagent's id (the lead's Agent tool_use id, as `SubagentInfo.id`). */
  subagentId: z.string().optional(),
  command: z.string(),
  description: z.string().optional(),
  status: BackgroundCommandStatus,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  /** The limit the CLI kills it at, when known. */
  timeoutMs: z.number().int().positive().optional(),
  exitCode: z.number().int().optional(),
  /** The last ~4 KB of output oIDE has seen (the agent's reads of its output, or the final result). */
  outputTail: z.string().max(BACKGROUND_OUTPUT_TAIL * 2).optional(),
  /** oIDE asked the CLI to stop it (ADR 0054). */
  stopRequested: z.boolean().optional(),
});
export type BackgroundCommandInfo = z.infer<typeof BackgroundCommandInfo>;

/**
 * A background command's name: the agent's description of it, else the start of its first command line. The agent
 * wrote it, so it is made one line without control or bidi characters, at most `max` characters.
 */
export function commandLabel(c: Pick<BackgroundCommandInfo, 'command' | 'description'>, max = 48): string {
  const clean = (s: string) =>
    s
      // eslint-disable-next-line no-control-regex -- stripping control and bidi characters is the point
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const text = clean(c.description ?? '') || c.command.split('\n').map(clean).find(Boolean) || 'Background command';
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}

/**
 * What a Stop on one background command came to (ADR 0054): `stopped` (the CLI confirmed it), `failed` (the CLI
 * refused, or it was still running after a few seconds: it stays `running`), `already_ended` (it ended by itself first).
 */
export const BackgroundStopOutcome = z.enum(['stopped', 'failed', 'already_ended']);
export type BackgroundStopOutcome = z.infer<typeof BackgroundStopOutcome>;

/** `agents.stopBackgroundCommand`'s answer: the outcome, the CLI and how long the command ran (for telemetry). */
export const BackgroundStopResult = z.object({
  ok: z.literal(true),
  outcome: BackgroundStopOutcome,
  cli: AgentProvider,
  ranForMs: z.number().int().min(0),
  /** Why it failed, for the error toast (the CLI's own answer, or oIDE's). */
  message: z.string().max(2000).optional(),
});
export type BackgroundStopResult = z.infer<typeof BackgroundStopResult>;

export const PermissionRequest = z.object({
  /** Unique id of this pending request; answers must quote it exactly. */
  requestId: Id,
  agentId: Id,
  subagentId: Id.optional(),
  /** The CLI's tool_use id for the call being approved (from the prompt tool's `tool_use_id`). */
  toolUseId: z.string().optional(),
  toolName: z.string(),
  input: z.unknown(),
  /** Short human summary, e.g. "Run npm test". */
  summary: z.string(),
  /** Suggested rule for "Always in <project>", e.g. "Bash(npm test)". */
  suggestedRule: z.string().optional(),
  createdAt: z.number(),
});
export type PermissionRequest = z.infer<typeof PermissionRequest>;

/** The CLI tool an agent in plan mode calls to present its plan; allowing it approves the plan. */
export const EXIT_PLAN_TOOL = 'ExitPlanMode';
/** Modes a plan can be implemented in when it is approved: auto-accept edits, or ask before each edit. */
export const PlanImplementMode = z.enum(['acceptEdits', 'default']);
export type PlanImplementMode = z.infer<typeof PlanImplementMode>;
/** Sent to the agent when the user keeps planning instead of approving its plan. */
export const KEEP_PLANNING_MESSAGE =
  'The user did not approve this plan yet and wants to keep planning. Stay in plan mode, do not start implementing, and wait for their feedback.';

export const PermissionAnswer = z.discriminatedUnion('behavior', [
  z.object({
    requestId: Id,
    behavior: z.literal('allow'),
    always: z.boolean().default(false),
    updatedInput: z.unknown().optional(),
    /**
     * Only for `ExitPlanMode` (approving the plan): the mode the agent implements it in, set once the
     * tool has run. Ignored for every other tool.
     */
    implementIn: PlanImplementMode.optional(),
  }),
  z.object({ requestId: Id, behavior: z.literal('deny'), message: z.string().default('Denied by user') }),
]);
export type PermissionAnswer = z.infer<typeof PermissionAnswer>;

/**
 * Claude Code's built-in `AskUserQuestion` tool. With `--permission-prompt-tool` it reaches oIDE as a
 * permission request; the answer is not Allow/Deny but the user's choices, sent back as
 * `updatedInput: { questions, answers }` with `answers` keyed by the exact question text (several
 * choices of a multi-select joined with ", "). An Allow without `answers` makes the CLI tell the model
 * "The user did not answer the questions."
 */
export const ASK_USER_QUESTION_TOOL = 'AskUserQuestion';
export const QUESTION_LIMITS = { questions: 8, answer: 4000 } as const;

export const AskUserQuestionOption = z.looseObject({
  label: z.string().min(1),
  description: z.string().optional(),
});
export const AskUserQuestionItem = z.looseObject({
  question: z.string().min(1),
  header: z.string().optional(),
  options: z.array(AskUserQuestionOption).default([]),
  multiSelect: z.boolean().optional(),
});
export type AskUserQuestionItem = z.infer<typeof AskUserQuestionItem>;
export const AskUserQuestionInput = z.looseObject({
  questions: z.array(AskUserQuestionItem).min(1).max(QUESTION_LIMITS.questions),
});

/** The questions of an AskUserQuestion request, or undefined when its input is not one. */
export function askedQuestions(req: Pick<PermissionRequest, 'toolName' | 'input'>): AskUserQuestionItem[] | undefined {
  if (req.toolName !== ASK_USER_QUESTION_TOOL) return undefined;
  const p = AskUserQuestionInput.safeParse(req.input);
  return p.success ? p.data.questions : undefined;
}

/** What the renderer sends as `updatedInput` for an AskUserQuestion: question text → answer. */
export const QuestionAnswers = z.object({
  answers: z.record(z.string(), z.string().max(QUESTION_LIMITS.answer)),
});

/**
 * The input oIDE hands back to the CLI for an answered AskUserQuestion: the agent's own questions, plus
 * only answers to questions it asked (non-empty, trimmed). Undefined when nothing usable was answered.
 */
export function answeredQuestionInput(original: unknown, updated: unknown): Record<string, unknown> | undefined {
  const q = AskUserQuestionInput.safeParse(original);
  const a = QuestionAnswers.safeParse(updated);
  if (!q.success || !a.success) return undefined;
  const asked = new Set(q.data.questions.map((x) => x.question));
  const answers: Record<string, string> = {};
  for (const [question, answer] of Object.entries(a.data.answers)) {
    const t = answer.trim();
    if (asked.has(question) && t) answers[question] = t;
  }
  if (!Object.keys(answers).length) return undefined;
  return { ...(original as Record<string, unknown>), answers };
}

export const CheckResult = z.object({
  name: z.string(),
  status: z.enum(['passed', 'failed', 'warning', 'skipped']),
  detail: z.string().optional(),
});
export type CheckResult = z.infer<typeof CheckResult>;

/** How much a reviewer's finding matters. Any blocker or major finding makes the verdict `fail`. */
export const FindingSeverity = z.enum(['blocker', 'major', 'minor']);
export type FindingSeverity = z.infer<typeof FindingSeverity>;
export const FINDING_SEVERITIES: readonly FindingSeverity[] = FindingSeverity.options;

/** Limits on what a reviewer hands over (`mcp__oide__submit_verdict`) and on the diff it reads. */
export const REVIEW_LIMITS = {
  findings: 50,
  findingBody: 4000,
  summary: 8000,
  /** A reviewer's note on one acceptance criterion. */
  criterionNote: 2000,
  /** Differences between the built screens and the linked design (`design.findings`), and the characters of one. */
  designFindings: 30,
  designFinding: 2000,
  /** `review_diff`: characters of one file's patch, and of the whole answer. */
  diffFile: 40_000,
  diffTotal: 200_000,
} as const;

/** An acceptance criterion as reviewed: its text then, and the reviewer's answer. */
export const ReviewedCriterion = z.object({
  text: z.string().min(1).max(ACCEPTANCE_CRITERIA_LIMITS.item),
  met: z.boolean(),
  note: z.string().max(2000).optional(),
});
export type ReviewedCriterion = z.infer<typeof ReviewedCriterion>;

/**
 * How the built screens compare with the design linked on the card (ADR 0034, amendment "The reviewer checks
 * the built screens against the design"): `matches`, `minor` (small differences, not blocking) or `mismatch`
 * (the build does not follow the design: counts as an unmet criterion and fails the verdict).
 */
export const ReviewDesignResult = z.enum(['matches', 'minor', 'mismatch']);
export type ReviewDesignResult = z.infer<typeof ReviewDesignResult>;

/**
 * The design section of a verdict. `not_checked` when the card links a design but the reviewer had nothing
 * to compare: the builder handed over no screenshots (`no_evidence`), or no design rendered (`not_rendered`).
 * Neither is a failure.
 */
export const ReviewDesignVerdict = z.object({
  result: z.enum(['matches', 'minor', 'mismatch', 'not_checked']),
  reason: z.enum(['no_evidence', 'not_rendered']).optional(),
  /** The differences the reviewer listed, each one concrete ("The primary button is outlined in the design, filled in the build"). */
  findings: z.array(z.string().min(1).max(REVIEW_LIMITS.designFinding)).max(REVIEW_LIMITS.designFindings).default([]),
  /** Design renders the reviewer was shown. */
  designs: z.number().int().nonnegative().max(50).optional(),
});
export type ReviewDesignVerdict = z.infer<typeof ReviewDesignVerdict>;

/** "Design: matches", "Design: Not checked: no evidence" (Review, under the reviewer verdict). */
export function designVerdictLine(d: Pick<ReviewDesignVerdict, 'result' | 'reason'>): string {
  if (d.result === 'matches') return 'Design: matches';
  if (d.result === 'minor') return 'Design: minor differences';
  if (d.result === 'mismatch') return 'Design: does not match';
  return d.reason === 'not_rendered' ? 'Design: Not checked: the design could not be rendered' : 'Design: Not checked: no evidence';
}

/**
 * The verdict of an independent reviewer agent on a builder's work (ADR 0034). Recorded by main;
 * a pass with any blocker or major finding is stored as `fail`. A verdict alone never merges anything.
 */
export const ReviewVerdict = z.object({
  result: z.enum(['pass', 'fail']),
  summary: z.string().max(20_000),
  /** Findings the reviewer reported (after the cap). */
  findings: z.number().int().nonnegative().max(1000),
  /** The same findings by severity. */
  severities: z.object({ blocker: z.number().int().nonnegative(), major: z.number().int().nonnegative(), minor: z.number().int().nonnegative() }).default({ blocker: 0, major: 0, minor: 0 }),
  reviewerId: Id,
  /** The CLI the reviewer ran on. */
  provider: AgentProvider,
  /** The CLI the builder ran on: the review is cross-vendor when it differs from `provider`. */
  builderProvider: AgentProvider.optional(),
  /**
   * Why the reviewer ran on another CLI than Settings › Reviewer asked for (that CLI is not found, signed
   * out or out of quota), as the verdict says it: "Antigravity is not signed in".
   */
  fallbackReason: z.string().max(300).optional(),
  /** The builder's work the review saw (its branch tip and pending changes): "Changed since this review". */
  fingerprint: z.string().min(1).max(200),
  /**
   * The commit the review judged: the branch tip the reviewer's worktree was made from (oIDE commits the builder's
   * pending files first). A later follow-up review (`followUp`) is shown the diff from it to the branch then.
   */
  commit: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
  /** What started the review: Request a review (`manual`) or the verification gate (`gate`). */
  trigger: z.enum(['manual', 'gate']).default('manual'),
  at: z.number(),
  /**
   * The acceptance criteria the reviewer answered (`acceptanceCriteria` of the builder's goal, else of
   * its card), with the text as it was when reviewed: the card can change later. Absent when the work
   * had no criteria.
   */
  criteria: z.array(ReviewedCriterion).max(ACCEPTANCE_CRITERIA_LIMITS.items).optional(),
  /** The linked card's criteria are no longer the ones the builder was given (the card changed since it started). */
  criteriaChanged: z.boolean().optional(),
  /** The unmet criteria went to the builder with Send feedback (they go once, first). */
  criteriaSent: z.boolean().optional(),
  /**
   * A resolution review (ADR 0036): the work was reviewed before and only main was merged in since, with
   * conflicts resolved and nothing else changed. The reviewer judged the resolution, not the whole branch:
   * the conflicted files, and the commit the feature itself was reviewed at.
   */
  resolution: z.object({ files: z.array(z.string().min(1).max(4096)).max(500), featureReviewedAt: z.string().min(1).max(200) }).optional(),
  /**
   * A follow-up review (ADR 0034, amendment 2026-12-14): the gate sent an earlier failed verdict back, the builder fixed
   * it, and this reviewer was shown that verdict's findings and the diff since the commit it judged (`of`), checking
   * each finding first. `findings`: the earlier findings it was shown.
   */
  followUp: z.object({ of: z.string().regex(/^[0-9a-f]{40,64}$/), findings: z.number().int().nonnegative().max(1000) }).optional(),
  /** The built screens against the design linked on the card; absent when the card links none (or a resolution review). */
  design: ReviewDesignVerdict.optional(),
  /** A design mismatch went to the builder with Send feedback (it goes once). */
  designSent: z.boolean().optional(),
});
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

/**
 * Which CLI gave a verdict, as Review and the tiles say it: "Reviewed by Antigravity", or when Settings › Reviewer
 * asked for a CLI that could not run, "Reviewed by the same CLI (Claude Code): Antigravity is not signed in" (the
 * builder's own CLI reviewed), or "Reviewed by Claude Code instead: the branch contains …" (another CLI did).
 */
export function reviewedByLine(v: Pick<ReviewVerdict, 'provider' | 'builderProvider' | 'fallbackReason'>): string {
  const name = AGENT_PROVIDER_LABELS[v.provider];
  if (!v.fallbackReason) return `Reviewed by ${name}`;
  const same = (v.builderProvider ?? v.provider) === v.provider;
  return same ? `Reviewed by the same CLI (${name}): ${v.fallbackReason}` : `Reviewed by ${name} instead: ${v.fallbackReason}`;
}

/**
 * What a resolution review covered, as the gate and Review say it: "Resolution reviewed (2 files); feature
 * reviewed at 1a2b3c4". Undefined for a review of the whole change.
 */
export function resolutionLine(v: Pick<ReviewVerdict, 'resolution'> | undefined): string | undefined {
  const r = v?.resolution;
  if (!r) return undefined;
  const at = /^[0-9a-f]{40,64}$/.test(r.featureReviewedAt) ? r.featureReviewedAt.slice(0, 7) : r.featureReviewedAt;
  return `Resolution reviewed (${r.files.length} file${r.files.length === 1 ? '' : 's'}); feature reviewed at ${at}`;
}

/**
 * What a follow-up review covered, as Review and the tile's tooltip say it: "Follow-up review: 3 earlier findings
 * checked". Undefined for any other review.
 */
export function followUpLine(v: Pick<ReviewVerdict, 'followUp'> | undefined): string | undefined {
  const f = v?.followUp;
  if (!f) return undefined;
  return `Follow-up review: ${f.findings} earlier finding${f.findings === 1 ? '' : 's'} checked`;
}

/** The unmet criteria of a verdict, numbered as the reviewer saw them (1-based). */
export function unmetCriteria(verdict: Pick<ReviewVerdict, 'criteria'> | undefined): Array<{ index: number; text: string; note?: string }> {
  return (verdict?.criteria ?? []).flatMap((c, i) => (c.met ? [] : [{ index: i + 1, text: c.text, ...(c.note ? { note: c.note } : {}) }]));
}

/**
 * Why a reviewer's criteria answers do not cover `count` criteria, or undefined when there is exactly
 * one answer for each of 1 to `count`. The reason names what to do: "answer criteria 1 to 4".
 */
export function criteriaAnswersProblem(count: number, answers: readonly ReviewCriterionAnswer[] | undefined): string | undefined {
  if (count === 0) return undefined;
  const range = count === 1 ? 'criterion 1' : `criteria 1 to ${count}`;
  const how = `Answer ${range} in criteria: [{ index, met, note? }], one answer per criterion, then call submit_verdict again.`;
  const seen = new Set<number>();
  for (const a of answers ?? []) {
    if (a.index > count) return `This review has ${count} acceptance ${count === 1 ? 'criterion' : 'criteria'}: there is no criterion ${a.index}. ${how}`;
    if (seen.has(a.index)) return `Criterion ${a.index} is answered twice. ${how}`;
    seen.add(a.index);
  }
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter((i) => !seen.has(i));
  if (!missing.length) return undefined;
  return `Your verdict is not recorded: this review has ${count} acceptance ${count === 1 ? 'criterion' : 'criteria'} and ${missing.length === count ? 'none is answered' : `${missing.length === 1 ? 'criterion' : 'criteria'} ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not answered`}. ${how}`;
}

/** A reviewer's answer to one acceptance criterion (`mcp__oide__submit_verdict`), numbered from 1. */
export const ReviewCriterionAnswer = z.object({
  index: z.number().int().min(1).max(ACCEPTANCE_CRITERIA_LIMITS.items),
  met: z.boolean(),
  /** Longer notes are cut to REVIEW_LIMITS.criterionNote. */
  note: z.string().trim().max(100_000).transform((n) => (n.length > REVIEW_LIMITS.criterionNote ? `${n.slice(0, REVIEW_LIMITS.criterionNote - 1)}…` : n)).optional(),
});
export type ReviewCriterionAnswer = z.infer<typeof ReviewCriterionAnswer>;

/** One finding as a reviewer hands it over (`mcp__oide__submit_verdict`). */
export const ReviewFindingInput = z.object({
  path: z.string().trim().min(1).max(1000).optional(),
  line: z.number().int().positive().max(10_000_000).optional(),
  side: z.enum(['old', 'new']).optional(),
  severity: FindingSeverity,
  /** Longer bodies are cut to REVIEW_LIMITS.findingBody. */
  body: z.string().trim().min(1).max(100_000).transform((b) => (b.length > REVIEW_LIMITS.findingBody ? `${b.slice(0, REVIEW_LIMITS.findingBody - 1)}…` : b)),
});
export type ReviewFindingInput = z.infer<typeof ReviewFindingInput>;

/** What a reviewer submits once (`mcp__oide__submit_verdict`, ADR 0034). */
export const ReviewVerdictInput = z.object({
  verdict: z.enum(['pass', 'fail']),
  summary: z.string().trim().min(1).max(100_000).transform((t) => (t.length > REVIEW_LIMITS.summary ? `${t.slice(0, REVIEW_LIMITS.summary - 1)}…` : t)),
  findings: z.array(ReviewFindingInput).max(REVIEW_LIMITS.findings, `At most ${REVIEW_LIMITS.findings} findings`).default([]),
  /** One answer per acceptance criterion of the review (required by main when it has criteria). */
  criteria: z.array(ReviewCriterionAnswer).max(ACCEPTANCE_CRITERIA_LIMITS.items).optional(),
  /** How the screenshots compare with the design renders (required by main when the first message attached both). */
  design: z
    .object({
      result: ReviewDesignResult,
      /** Longer findings are cut to REVIEW_LIMITS.designFinding. */
      findings: z
        .array(z.string().trim().min(1).max(100_000).transform((t) => (t.length > REVIEW_LIMITS.designFinding ? `${t.slice(0, REVIEW_LIMITS.designFinding - 1)}…` : t)))
        .max(REVIEW_LIMITS.designFindings, `At most ${REVIEW_LIMITS.designFindings} design findings`)
        .default([]),
    })
    .optional(),
});
export type ReviewVerdictInput = z.infer<typeof ReviewVerdictInput>;

/**
 * The verdict main records: any blocker or major finding, any unmet criterion, or a design `mismatch` makes it
 * `fail`, whatever the reviewer said.
 */
export function normalizeVerdict(input: Pick<ReviewVerdictInput, 'verdict' | 'findings'> & { criteria?: ReadonlyArray<{ met: boolean }> | undefined; design?: { result: string } | undefined }): 'pass' | 'fail' {
  return input.verdict === 'fail' || input.findings.some((f) => f.severity === 'blocker' || f.severity === 'major') || (input.criteria ?? []).some((c) => !c.met) || input.design?.result === 'mismatch' ? 'fail' : 'pass';
}

/**
 * Why a reviewer's design answer is refused, or undefined: a review that attached design renders needs one
 * (`asked`), and a `mismatch` lists what differs. The reason names what to do.
 */
export function designAnswerProblem(asked: boolean, design: ReviewVerdictInput['design']): string | undefined {
  if (!asked) return undefined;
  const how = 'Answer design: { result (matches, minor or mismatch), findings (each difference, in a sentence) }, then call submit_verdict again.';
  if (!design) return `Your verdict is not recorded: your first message attached renders of the design linked on the card, and design is not answered. ${how}`;
  if (design.result === 'mismatch' && !design.findings.length) return `Your verdict is not recorded: a design mismatch lists each difference in design.findings. ${how}`;
  return undefined;
}

/** The design differences of a verdict that does not match its design, else none. */
export function designMismatch(verdict: Pick<ReviewVerdict, 'design'> | undefined): string[] {
  return verdict?.design?.result === 'mismatch' ? verdict.design.findings : [];
}

/**
 * The pull request an agent drafted for its branch, written to the project's own conventions (PR
 * template, title rules). oIDE opens the PR with it when the user clicks Open pull request.
 */
export const PrDraft = z.object({
  title: z.string().min(1).max(300),
  body: z.string().max(60_000).default(''),
});
export type PrDraft = z.infer<typeof PrDraft>;

/** What an agent sends through `oide.submit_for_review`. */
export const ReviewSubmission = z.object({
  agentId: Id,
  summary: z.string(),
  checks: z.array(CheckResult).default([]),
  pr: PrDraft.optional(),
  /** Screenshots the agent captured with `capture_page` (ids and captions; the images stay on disk, ADR 0041). */
  evidence: z.array(ReviewEvidence).max(EVIDENCE_LIMITS.perReview).optional(),
  submittedAt: z.number(),
});
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

export const TodoItem = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
  activeForm: z.string().optional(),
});
export type TodoItem = z.infer<typeof TodoItem>;

export const DiffStat = z.object({
  files: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type DiffStat = z.infer<typeof DiffStat>;

/**
 * Why an agent left the Wall for the Archived view: its branch was merged, it was discarded (Source
 * control › Remove worktree), it finished (`done`), or the user archived it by hand.
 */
export const ArchiveReason = z.enum(['merged', 'discarded', 'completed', 'archived-by-user']);
export type ArchiveReason = z.infer<typeof ArchiveReason>;

/** Set on an archived agent's summary. Its row, summary and transcript stay in the database. */
export const AgentArchiveInfo = z.object({
  at: z.number(),
  reason: ArchiveReason,
  /** The merge commit in the main checkout (reason `merged`). */
  mergeCommit: z.string().optional(),
  /** The worktree folder was deleted (Settings › Agents › Clean up, or Remove worktree). */
  worktreeRemoved: z.boolean().default(false),
});
export type AgentArchiveInfo = z.infer<typeof AgentArchiveInfo>;

/**
 * An agent whose process was gone after oIDE restarted while it was working: a normal quit
 * (`restart`), a crash of oIDE (`crash`), or not resumed because oIDE's MCP server was down
 * (`mcp-down`). Shown on the Wall as "Interrupted" with Resume; cleared once it runs again.
 */
export const AgentInterruption = z.object({ at: z.number(), reason: z.enum(['restart', 'crash', 'mcp-down']) });
export type AgentInterruption = z.infer<typeof AgentInterruption>;

/**
 * The pull request for an agent's branch (opened from oIDE or anywhere else), from the user's own
 * `gh`. An open or draft PR is polled; once merged the agent is archived (reason `merged`).
 */
/**
 * The PR head's CI checks (GitHub's status check rollup: check runs and commit statuses), counted.
 * `pending` while any check has not finished; `failure` once all finished and at least one failed;
 * `success` when all finished without a failure (skipped and neutral count as passed).
 */
export const AgentPrChecks = z.object({
  state: z.enum(['pending', 'success', 'failure']),
  total: z.number().int().positive().max(10_000),
  /** Checks that finished (passed or failed). */
  completed: z.number().int().nonnegative().max(10_000),
  /** Finished checks that failed (failure, error, cancelled, timed out, action required). */
  failed: z.number().int().nonnegative().max(10_000),
  /**
   * The failed checks by name (workflow / job, or status context) with their details page, so a
   * CI-failure message can point the agent at the logs. Names come from the repository: data only.
   */
  failing: z
    .array(z.object({ name: z.string().min(1).max(200), url: z.string().url().max(2000).optional() }))
    .max(20)
    .optional(),
  /**
   * The failed checks (names from `failing`) that produced no result about the code, sorted by the PR
   * watcher from the GitHub Actions jobs behind them: `no-runner` (never picked up by a runner, no steps
   * ran) or `knock-on` (cancelled because another job failed). They never wake the agent.
   */
  notRun: z
    .array(z.object({ name: z.string().min(1).max(200), reason: z.enum(['no-runner', 'knock-on']) }))
    .max(20)
    .optional(),
});
export type AgentPrChecks = z.infer<typeof AgentPrChecks>;

/** How the forge merges a pull request it was asked to merge (`gh pr merge --auto --squash | --merge | --rebase`). */
export const ForgeMergeMethod = z.enum(['squash', 'merge', 'rebase']);
export type ForgeMergeMethod = z.infer<typeof ForgeMergeMethod>;

export const AgentPrInfo = z.object({
  number: z.number().int().positive(),
  url: z.string().url(),
  state: z.enum(['open', 'draft', 'merged', 'closed']),
  /** The merge commit on the base branch, when gh reports it (merged PRs). */
  mergeCommit: z.string().optional(),
  /** CI checks on the PR's head commit; absent when the PR has none (or gh is too old to say). */
  checks: AgentPrChecks.optional(),
  /**
   * Whether GitHub can merge the PR into its base (`conflicting` = merge conflicts on the forge).
   * `unknown` while GitHub is still computing it. Open and draft PRs only.
   */
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']).optional(),
  /** The PR's head commit (what its checks ran on). */
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
  /** The branch the PR merges into, e.g. `main`. */
  baseBranch: z.string().min(1).max(255).optional(),
  /** When oIDE last saw this state. */
  checkedAt: z.number().optional(),
  /** `oide`: oIDE opened it on its own once the work was Verified (Settings › Agents › landing, ADR 0038). */
  openedBy: z.literal('oide').optional(),
  /**
   * GitHub's auto-merge on this PR (open and draft PRs; absent when gh cannot say). `byOide`: oIDE asked
   * for it (Settings › Projects › Ask the forge to merge verified pull requests, ADR 0038).
   */
  autoMerge: z.object({ on: z.boolean(), method: ForgeMergeMethod.optional(), byOide: z.literal(true).optional() }).optional(),
});
export type AgentPrInfo = z.infer<typeof AgentPrInfo>;

/**
 * The agent pushed its work to a branch that is not its own: the head branch of a pull request that was open
 * before it started (it was asked to fix that PR's conflicts, or to finish it). Its worktree's HEAD is the tip
 * of `<remote>/<branch>`. That PR is where the work lands: Review, the tile and Focus offer View pull request,
 * never Open pull request or Merge into main, and landing (ADR 0038) leaves it alone.
 */
export const AgentPushedTo = z.object({
  remote: z.string().min(1).max(255),
  branch: z.string().min(1).max(255),
  /** That branch's pull request, when gh found one. */
  pr: AgentPrInfo.pick({ number: true, url: true, state: true }).optional(),
  /** When oIDE saw it. */
  at: z.number(),
});
export type AgentPushedTo = z.infer<typeof AgentPushedTo>;

/**
 * Set while the agent fixes its pull request on its own (Settings › Agents › Fix pull requests):
 * oIDE saw the PR conflict with its base, or its CI fail, and sent the agent the problem. When the
 * agent submits for review again oIDE pushes its branch to the PR and clears this.
 */
export const AgentPrFix = z.object({
  kind: z.enum(['conflicts', 'ci']),
  pr: z.number().int().positive(),
  /** The PR head the problem was seen on. */
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  sentAt: z.number(),
  /** 1-based: how many fixes of this kind in a row oIDE sent for this PR. */
  attempt: z.number().int().positive().max(100),
  /** The agent submitted for review: oIDE pushes once it stops working. */
  submitted: z.boolean().default(false),
});
export type AgentPrFix = z.infer<typeof AgentPrFix>;

/**
 * Why PR auto-fix could not send an Autopilot agent its PR's conflicts: over its budget per card (ADR 0039),
 * the verification gate is working on it, it cannot be resumed, or its status (an error, a question, a pause).
 */
export const PrFixHeldReason = z.enum(['budget', 'gate', 'resume_blocked', 'status']);
export type PrFixHeldReason = z.infer<typeof PrFixHeldReason>;

/**
 * Set while the agent's open PR conflicts with its base and PR auto-fix cannot send it the conflicts
 * (Autopilot agents): Review says why, so the card is never silently stuck. Cleared once the conflicts are
 * sent, the PR merges cleanly again, or it is closed.
 */
export const AgentPrFixHeld = z.object({
  pr: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** The PR's base branch, e.g. `main`. */
  base: z.string().min(1).max(255).optional(),
  reason: PrFixHeldReason,
  since: z.number(),
});
export type AgentPrFixHeld = z.infer<typeof AgentPrFixHeld>;

/**
 * "PR #12 conflicts with main, but Agent A is over its budget": the sentence main notifies once per PR head
 * and Review shows next to the auto-merge line.
 */
export function prFixHeldLine(held: AgentPrFixHeld, a: Pick<AgentSummary, 'title' | 'status' | 'resumeBlocked'>): string {
  const head = `PR #${held.pr} conflicts with ${held.base ?? 'its base'}, but`;
  switch (held.reason) {
    case 'budget':
      return `${head} ${a.title} is over its budget, so oIDE did not send it the conflicts. Continue it to let it fix them.`;
    case 'gate':
      return `${head} the verification gate is still working on ${a.title}. oIDE sends it the conflicts once the gate is done.`;
    case 'resume_blocked':
      return `${head} ${a.title} cannot be resumed${a.resumeBlocked ? `: ${a.resumeBlocked.replace(/\.$/, '')}` : ''}. Resolve the conflicts by hand.`;
    case 'status':
      return `${head} ${a.title} ${HELD_STATUS[a.status] ?? 'is not idle'}, so oIDE did not send it the conflicts.`;
  }
}

const HELD_STATUS: Partial<Record<AgentStatus, string>> = {
  'has-question': 'is waiting for your answer',
  'turn-ended': 'ended its turn without submitting its work',
  'waiting-on-job': 'waits on a command it left running',
  error: 'stopped with an error',
  paused: 'is paused',
  'rate-limited': 'is rate-limited',
};

/**
 * Set while the agent is resolving merge conflicts that oIDE sent it ("Ask <agent> to resolve" in
 * Review's merge dialog). Cleared when it submits for review again; the user then merges by hand.
 */
export const AgentMergeConflict = z.object({
  /** The branch it merges in (the main checkout's branch), or the commit on a detached HEAD. */
  target: z.string().min(1).max(255),
  /** The target's commit when the conflicts were sent. */
  targetSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** Conflicted paths (as predicted, or as the merge reported them). */
  files: z.array(z.string()).max(1000).default([]),
  sentAt: z.number(),
});
export type AgentMergeConflict = z.infer<typeof AgentMergeConflict>;

/**
 * Why oIDE could not send "Conflicts with main" to an agent whose work lands on its own: its account is
 * rate-limited, it is over its budget per card, the verification gate works on it, a PR fix is on its way, its
 * status (not idle), conflicts it was sent earlier are still marked, it cannot be resumed, or the send failed.
 */
export const BaseConflictHeldReason = z.enum(['rate_limit', 'budget', 'gate', 'busy', 'status', 'conflict_mark', 'resume_blocked', 'send_failed']);
export type BaseConflictHeldReason = z.infer<typeof BaseConflictHeldReason>;

/**
 * Keep waiting branches current (ADR 0038): merging the branch the agent lands on (`main`, or
 * `origin/main` for a pull request) into its worktree would conflict, so oIDE merged nothing. The tile
 * says "Conflicts with main" and Review offers Ask to resolve. Cleared once the branch is current again.
 */
export const AgentBaseConflict = z.object({
  /** What would be merged in: the local base branch, or its remote-tracking ref. */
  target: z.string().min(1).max(255),
  targetSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** Conflicted paths as `git merge-tree` predicted them. */
  files: z.array(z.string()).max(1000).default([]),
  binary: z.array(z.string()).max(1000).default([]),
  submodules: z.array(z.string()).max(1000).default([]),
  at: z.number(),
  /**
   * Work that lands on its own (ADR 0038 amendment 2026-12-09): oIDE tried to send these conflicts to the agent
   * as a gated round and could not yet. Review and the Wall say why; a reason that clears is tried again on the
   * next round, at most `maxRounds` times on this commit of what it lands on.
   */
  held: z
    .object({
      reason: BaseConflictHeldReason,
      /** Sends tried on this commit and refused. */
      tries: z.number().int().positive().max(100),
      /** Tried `maxRounds` times on this commit: over to the person (Ask to resolve). */
      gaveUp: z.literal(true).optional(),
      since: z.number(),
    })
    .optional(),
});
export type AgentBaseConflict = z.infer<typeof AgentBaseConflict>;

/** Reasons that clear on their own: the next round tries the send again (budget and resume_blocked need a person). */
export const BASE_CONFLICT_RETRIED: ReadonlySet<BaseConflictHeldReason> = new Set(['rate_limit', 'gate', 'busy', 'status', 'conflict_mark', 'send_failed']);

/** "Conflicts with main could not be sent to Agent A yet: …": Review and the Wall's tile say it while it lasts. */
export function baseConflictHeldLine(bc: Pick<AgentBaseConflict, 'target' | 'held'>, a: Pick<AgentSummary, 'title'>): string | undefined {
  const h = bc.held;
  if (!h) return undefined;
  const target = bc.target.replace(/^origin\//, '');
  const why: Record<BaseConflictHeldReason, string> = {
    rate_limit: 'its account is rate-limited',
    budget: 'it is over its budget. Continue it to let it resolve them',
    gate: 'the verification gate is still working on it',
    busy: 'a pull request fix is on its way to it',
    status: 'it is not idle',
    conflict_mark: 'conflicts oIDE sent it earlier are still marked',
    resume_blocked: 'it cannot be resumed. Resolve them by hand',
    send_failed: 'the message could not be sent',
  };
  const head = `oIDE could not send ${a.title} its conflicts with ${target}: ${why[h.reason]}.`;
  if (h.gaveUp) return `${head} It tried ${h.tries} ${h.tries === 1 ? 'time' : 'times'} on this commit; over to you (Ask to resolve).`;
  return BASE_CONFLICT_RETRIED.has(h.reason) ? `${head} oIDE tries again on the next round.` : head;
}

/** One hunk oIDE resolved by keeping both sides: the lines the base branch added (kept first), then the branch's. */
export const KeptBothHunk = z.object({
  base: z.array(z.string().max(300)).max(40),
  branch: z.array(z.string().max(300)).max(40),
  /** Lines of that side left out here (at most 40 per side are kept). */
  moreBase: z.number().int().nonnegative().optional(),
  moreBranch: z.number().int().nonnegative().optional(),
});
export type KeptBothHunk = z.infer<typeof KeptBothHunk>;

/**
 * A merge of the branch it lands on that oIDE resolved on its own (ADR 0038 amendment 2026-12-02, "Keep
 * both sides"): every conflicted hunk only added lines on both sides, so each kept both, the base branch's
 * lines first. Review shows "Resolved by oIDE: kept both sides in N files" with the hunks.
 */
export const AgentKeptBoth = z.object({
  /** What was merged in (`main`, `origin/main`). */
  target: z.string().min(1).max(255),
  targetSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** The merge commit oIDE made. */
  sha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** Every resolved file with its hunk count; `shown` holds the hunks for Review (at most 50 over all files). */
  files: z
    .array(z.object({ path: z.string().max(4096), hunks: z.number().int().positive(), shown: z.array(KeptBothHunk).max(50).default([]) }))
    .max(100),
  at: z.number(),
});
export type AgentKeptBoth = z.infer<typeof AgentKeptBoth>;

/**
 * One measured check: `pending` (waiting its turn in the run), `running`, then a result. `flaky`: in a
 * run the verification gate started, it failed (or timed out), then passed when oIDE ran it once more
 * on the same worktree; it counts as passed.
 */
export const ChecksRunCheckStatus = z.enum(['pending', 'running', 'passed', 'failed', 'timed-out', 'cancelled', 'flaky']);
export type ChecksRunCheckStatus = z.infer<typeof ChecksRunCheckStatus>;

export const ChecksRunCheck = z.object({
  id: z.string().min(1).max(40),
  name: z.string().max(100),
  status: ChecksRunCheckStatus,
  exitCode: z.number().int().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /**
   * Set when oIDE ran the check a second time (a gate run, Settings › Agents › Rerun a failed check
   * once): how the first try ended. `status`, `exitCode` and `durationMs` above are the rerun's.
   */
  firstTry: z
    .object({
      status: z.enum(['failed', 'timed-out']),
      exitCode: z.number().int().optional(),
      durationMs: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /**
   * Set when the rerun ran only the failing test files from the first try's report (the check's
   * `rerunFiles`, one file at a time) instead of the whole check: those files, relative to the worktree.
   */
  rerunFiles: z.array(z.string().max(300)).max(10).optional(),
  /**
   * Not run in this run: a fix round after a check failure reruns only the checks that failed (wiki verification.md ›
   * Fix rounds, Settings › Agents › After a fix, rerun only the checks that failed). This check passed in gate round
   * `round` (1 = the first submit's checks), finished at `at` (ms), and keeps that result: `status` is `passed` and
   * `durationMs` that run's. Never in a whole-list answer (CheckedTrees); landing runs the full list again.
   */
  carried: z
    .object({
      round: z.number().int().min(1).max(99),
      at: z.number(),
      /**
       * Delta rounds (wiki verification.md › Fix rounds): a resubmit after a review send-back or a conflict round did not
       * run it because nothing that changed since it passed is something it reads. `on`: the commit it passed on (short).
       */
      unaffected: z.literal(true).optional(),
      on: z.string().regex(/^[0-9a-f]{4,40}$/).optional(),
    })
    .optional(),
  /**
   * Run on some changed files only (the check's `relatedFiles`), not in full: how many, and why. `delta`: a resubmit after a
   * review send-back or a conflict round, on the files changed since the checks last passed; `merged-in`: local landing's
   * recheck after main merged in cleanly. Never in a whole-list answer (CheckedTrees).
   */
  related: z.object({ files: z.number().int().min(0).max(1000), why: z.enum(['merged-in', 'delta']) }).optional(),
});
export type ChecksRunCheck = z.infer<typeof ChecksRunCheck>;

/**
 * The checks oIDE ran itself on the agent's worktree ("Checks oIDE ran" in Review; ADR 0033), set by
 * main's ChecksService. `queued` waits for a free slot (at most 2 runs at once). Output is not here
 * (it travels on every update): `checks.output` reads it from a file on demand.
 */
export const ChecksRun = z.object({
  state: z.enum(['queued', 'running', 'done', 'cancelled']),
  trigger: z.enum(['submit', 'manual']),
  /** Hash of the worktree as it was (tracked edits and untracked files included); unset until computed. */
  fingerprint: z.string().max(100).optional(),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  checks: z.array(ChecksRunCheck).max(20),
  /**
   * While `queued`: `machine` when the run waits for the machine to have room (a gate run waits while the
   * CPU is busy, and only one run goes at a time while agents are busy), not just for a free slot;
   * `accept` when the project's checks list changed and no person accepted it yet (`checks` is the new
   * list; the run starts once it is accepted); `batch` when a free slot is held a moment so more submissions can be
   * checked with it (ADR 0050, the planner's hold), until `waitingUntil` at the latest.
   */
  waiting: z.enum(['machine', 'accept', 'batch']).optional(),
  /** With `waiting: 'accept'`: no list of the project was ever accepted on this computer, so nothing "changed". */
  firstAccept: z.literal(true).optional(),
  /** With `waiting: 'batch'`: when the hold ends (ms since the epoch). */
  waitingUntil: z.number().optional(),
  /** How long the run waited in the queue before it started (a wait for an accept not counted). */
  waitedMs: z.number().int().nonnegative().optional(),
  /**
   * `done` with failures that look like the machine, not the code (wiki verification.md › Overloaded
   * machine): `timeout` a check hit its own timeout, `slow` it took more than twice its typical time, and
   * `load-errors` every failure is a timeout, EPERM/EBUSY or a worker that could not start. Never set
   * when any failed check shows an assertion failure. `setup`: the dependencies oIDE installed again before the checks
   * (`setup` below) could not be installed, so no check ran. The gate retries such a run later instead of
   * sending it to the builder.
   */
  environment: z.enum(['timeout', 'slow', 'load-errors', 'setup']).optional(),
  /**
   * oIDE ran the worktree's setup before the checks (wiki verification.md › Dependencies before checks): `lockfile` the
   * setup command or the lockfiles changed since the worktree's dependencies were installed (a merge of main, say),
   * `modules` its `node_modules` is gone. Its output: `checks.setupOutput`. Unset when no setup ran in this run.
   */
  setup: z
    .object({
      why: z.enum(['lockfile', 'modules']),
      status: z.enum(['running', 'passed', 'failed', 'timed-out', 'cancelled']),
      exitCode: z.number().int().optional(),
      durationMs: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /**
   * Set when the gate checked this work together with other submissions (ADR 0050, gate batches): the rows above are
   * the batch's, run once on a tree that stacks every member's pinned commit onto what they land on. `members`: the
   * agent ids, oldest submit first; `sha`: the stacked commit the checks ran on. `mainFails`: checks that failed there
   * and fail on what the members land on too (`sha`, the target), by id: main's failure, not these members'.
   */
  batch: z
    .object({
      id: z.string().min(1).max(64),
      size: z.number().int().min(2).max(20),
      members: z.array(z.string().max(100)).max(20),
      sha: z.string().max(64),
      mainFails: z.object({ sha: z.string().max(64), checks: z.array(z.string().max(100)).min(1).max(20) }).optional(),
    })
    .optional(),
  /**
   * Only while `running`: the agents being checked together right now, this one included (ADR 0050). The rows above
   * are theirs together; `batch` records it once that run passed.
   */
  together: z.array(z.string().max(100)).min(2).max(20).optional(),
  /**
   * This work was in a gate batch whose checks failed, and this run is (part of) finding which member broke it: the
   * batch's members and stacked commit. `culprits`: the members the gate pinned a failure on afterwards, as far as
   * known. With `batch` too, this work was cleared in a smaller group; without it, the run was this work's alone.
   * `failure`: this run failed alone, and whose failure the gate found it to be after running the checks on main: this
   * work's `own`, `main`'s, or `unknown` (it could not tell). Unset while it has not decided.
   */
  failedBatch: z
    .object({
      id: z.string().min(1).max(64),
      members: z.array(z.string().max(100)).max(20),
      sha: z.string().max(64),
      culprits: z.array(z.string().max(100)).max(20).default([]),
      failure: z.enum(['own', 'main', 'unknown']).optional(),
    })
    .optional(),
  /**
   * Gate batches › Fast checks first (wiki verification.md): the run is the gate's fast checks alone, on this work's own
   * worktree, before it may join a batch; `checks` holds only them. Set while they run, and on a run that ended there
   * (one failed: that is the gate's answer, and the slow checks never ran).
   */
  fastOnly: z.literal(true).optional(),
  /**
   * The fast checks that passed on this work alone before it joined a batch (Review: "Typecheck, Lint passed alone").
   * `checks` are then the batch's rows: the whole list again, on the stacked tree. Dropped when it runs alone.
   */
  pre: z.array(ChecksRunCheck).max(20).optional(),
});
export type ChecksRun = z.infer<typeof ChecksRun>;

/**
 * The checks step of a verification round: not yet, running, its result, or skipped (none declared, not
 * accepted, setting off). `base-failing`: every check that failed on the branch failed on its base too
 * (the merge-base with main), so the failure is not the branch's.
 */
export const VerificationChecksStep = z.enum(['pending', 'running', 'passed', 'failed', 'skipped', 'base-failing']);
export type VerificationChecksStep = z.infer<typeof VerificationChecksStep>;
/** The reviewer step: `off` in Settings, not yet, running, the verdict, no verdict, or skipped (it could not start). */
export const VerificationReviewerStep = z.enum(['off', 'pending', 'running', 'pass', 'fail', 'no_verdict', 'skipped']);
export type VerificationReviewerStep = z.infer<typeof VerificationReviewerStep>;

/**
 * What produced a gate's verdict (wiki verification.md › What produced the verdict): the oIDE version that
 * ran the gate, the checks list it used (its hash, where it was read from, and whether a person had accepted
 * it on this machine), and the reviewer CLI with its version. Written by main only; no repository text.
 *
 * - `checksList` is absent when the project declares no checks.
 *   `source`: `checkout` (the project's main checkout, its working tree) or `default-branch` (the default
 *   branch's commit, when the checkout has no `.oide/checks.json`).
 * - `reviewer` is absent when no reviewer gave this pass a verdict (off, skipped, no verdict, an error).
 *   `version`: the version oIDE detected for that CLI (`--version`), when known. `kept`: the reviewer's
 *   earlier pass was kept (main merged in cleanly, or checks run on work verified without them); `cli` is
 *   absent when that earlier verdict is from before oIDE recorded it.
 */
export const GateProducedBy = z.object({
  oide: z.string().min(1).max(40),
  checksList: z
    .object({
      hash: z.string().regex(/^[0-9a-f]{6,64}$/),
      source: z.enum(['checkout', 'default-branch']),
      accepted: z.boolean(),
    })
    .optional(),
  reviewer: z.object({ cli: AgentProvider.optional(), version: z.string().max(40).optional(), kept: z.literal(true).optional() }).optional(),
});
export type GateProducedBy = z.infer<typeof GateProducedBy>;

/** Characters of a checks-list hash shown to a person ("a1b2c3"). */
export const CHECKS_HASH_SHOWN = 6;

/** `2.1.3` out of `2.1.3 (Claude Code)` or `codex-cli 0.46.0`; undefined when there is none. */
export function shortCliVersion(v: string | undefined | null): string | undefined {
  return /\d{1,4}\.\d{1,4}(?:\.\d{1,6})?(?:-[0-9A-Za-z.]{1,20})?/.exec(v ?? '')?.[0];
}

/**
 * The one line under a verdict (Review) and at the end of the card's gate comment:
 * "oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3". A list read from the default
 * branch says so ("accepted, from the default branch"); no list read (none declared, or unreadable): "no checks list read"; no reviewer: "no reviewer".
 * A kept review says so: "reviewer Codex 1.3 (earlier pass kept)", or "reviewer not recorded (earlier pass
 * kept)" when that pass is from before oIDE recorded its reviewer.
 */
export function gateProducedByLine(p: GateProducedBy): string {
  const parts = [`oIDE ${p.oide}`];
  const l = p.checksList;
  if (l) {
    const state = l.accepted ? 'accepted' : 'not accepted';
    parts.push(`checks list ${l.hash.slice(0, CHECKS_HASH_SHOWN)} (${l.source === 'default-branch' ? `${state}, from the default branch` : state})`);
  } else parts.push('no checks list read');
  const r = p.reviewer;
  if (r) {
    const who = r.cli ? `reviewer ${AGENT_PROVIDER_LABELS[r.cli]}${r.version ? ` ${r.version}` : ''}` : 'reviewer not recorded';
    parts.push(r.kept ? `${who} (earlier pass kept)` : who);
  } else parts.push('no reviewer');
  return parts.join(' · ');
}

/**
 * Why "Run their checks again" on a line alarm (`verification.rerunLine`) did not start an agent's gate:
 * - `limit`: its account is at its plan limit;
 * - `busy`: it is not idle, or its gate already runs;
 * - `conflict`: its branch conflicts with main;
 * - `pr_fix`: a fix for its pull request is on its way;
 * - `budget`: its card is over its budget;
 * - `gate_off`: the gate does not apply to it any more (turned off in Settings, project not trusted).
 */
export const LineRerunSkip = z.enum(['limit', 'busy', 'conflict', 'pr_fix', 'budget', 'gate_off']);
export type LineRerunSkip = z.infer<typeof LineRerunSkip>;

/**
 * Why a failed gate was not the branch's fault, so it comes back on its own when main moves:
 * - `no-change`: every check-failure round was answered with no change to the worktree (the builder
 *   found nothing of its own to fix);
 * - `base-failing`: the same checks fail on the base too;
 * - `environment`: the run failed for reasons of the machine (cancelled, timeouts under load) every
 *   time it was retried;
 * - `line`: held for the line alarm (the same test files failed in two or more agents' runs).
 * A branch whose own checks or review failed carries none: it stays Gate failed.
 */
export const GateRetryCause = z.enum(['no-change', 'base-failing', 'environment', 'line']);
export type GateRetryCause = z.infer<typeof GateRetryCause>;
export const GateMainRetry = z.object({
  cause: GateRetryCause,
  /** The ids of the checks that failed (a retry that sees only these fail again sends nothing back). */
  checks: z.array(z.string().max(100)).max(20).default([]),
  /** The head of the branch it lands on that the gate last tried it on: never twice for the same head. */
  mainSha: z.string().max(64).optional(),
  /**
   * A retry that a plan limit or a restart stopped before it could answer: try again on the head the
   * branch already has (once the limit has reset), not only on a new one.
   */
  again: z.boolean().optional(),
});
export type GateMainRetry = z.infer<typeof GateMainRetry>;

/**
 * The verification gate (ADR 0036, wiki verification.md): when an agent submits for review, oIDE runs
 * the project's checks, then (when on) an independent reviewer, sends failures back to the agent and
 * repeats, at most `maxRounds` send-backs in a row. Set by main's VerificationService only.
 *
 * - `checking`, `reviewing`: a step runs (the tile says Verifying; the agent counts under Running).
 * - `fixing`: oIDE sent the failures back (`fixing` says which); the next submit starts a new round.
 * - `verified`: every step that ran passed, on the worktree whose `fingerprint` this is. A change to the
 *   worktree after that ("Changed since verified") means the work is no longer verified.
 * - `failed`: the bound was reached, or a step could not give an answer (`reason`); over to the user.
 * - `needs-person`: every step that ran passed, but the work touches paths that always need a person
 *   (`needsPerson`, ADR 0035): it is never Verified; a person reads it.
 * - `base-failing`: the checks that failed on the branch fail on its base (the merge-base with main) too
 *   (`base`): not the branch's failures. Nothing went to the agent and no round was spent; it waits as
 *   "Main fails this check too" and the gate runs again on its own when its worktree changes (main merged in).
 * - `checks-missing`: the project declares checks (on main) but none ran on this work (`missing` says
 *   why): never Verified, whatever the reviewer said. Over to a person; a change to the worktree (main
 *   merged in, by hand or by Keep waiting branches current) runs the gate again on its own.
 */
export const AgentVerification = z.object({
  state: z.enum(['checking', 'reviewing', 'fixing', 'verified', 'failed', 'needs-person', 'base-failing', 'checks-missing']),
  /** Send-backs in a row so far (0 on the first pass). */
  round: z.number().int().nonnegative().max(100),
  /** The bound in force when the gate started (Settings › Agents › Verify work before review). */
  maxRounds: z.number().int().min(1).max(5),
  checks: VerificationChecksStep.default('pending'),
  reviewer: VerificationReviewerStep.default('off'),
  /** While `fixing`: what was sent back (`conflicts`: main no longer merges cleanly into the branch). */
  fixing: z.enum(['checks', 'review', 'conflicts']).optional(),
  /** Why a step was skipped, or why the gate failed (written by oIDE, no repository text). */
  reason: z.string().max(500).optional(),
  /**
   * `checks-missing` only: why the declared checks did not run. `not-accepted`: the list is new or changed and
   * nobody accepted it on this machine (one notice per project; accepting it runs the held work's gates
   * again); `unreadable`: `.oide/checks.json` could not be read or parsed (in the main checkout or on the
   * default branch); `off`: checks are off in Settings › Agents; `not-run`: they could not start
   * (merging main usually fixes it).
   */
  missing: z.enum(['not-accepted', 'unreadable', 'off', 'not-run']).optional(),
  /** With `missing: 'not-accepted'`: no list of the project was ever accepted on this computer, so nothing "changed". */
  firstAccept: z.literal(true).optional(),
  /** `verified`, `base-failing` and `checks-missing`: the worktree fingerprint it was reached on (`worktreeFingerprint`). */
  fingerprint: z.string().max(100).optional(),
  /**
   * The base comparison (`base-failing`, or a send-back where some checks failed on main too): the
   * merge-base commit the checks ran on, and the names of the checks that failed there as well.
   */
  base: z
    .object({
      sha: z.string().max(64),
      failing: z.array(z.string().max(100)).max(20),
    })
    .optional(),
  /**
   * While `fixing` checks, and on the `checking` the agent's answer starts until its pass runs: the worktree
   * fingerprint the failures were sent on and which checks they were, so an answer with no change is known as
   * one after a restart too (the checks do not run again).
   */
  sent: z
    .object({
      fingerprint: z.string().max(100),
      checks: z.array(z.object({ id: z.string().max(40), name: z.string().max(100) })).max(20),
    })
    .optional(),
  /**
   * On `failed`, only when the failure was not the branch's fault: the gate tries again on its own when
   * main moves (verification.md › Gate failed work comes back when main moves). On `checking` and
   * `reviewing`, the failure such a retry is checking again, so a restart carries it on.
   */
  mainRetry: GateMainRetry.optional(),
  /**
   * While `checking`: the last check run failed because of the machine (cancelled, timed out, far slower
   * than usual, or only load errors), so the gate runs the checks again at `at` (`attempt` of 3). Not a
   * round, and nothing was sent to the builder.
   */
  retry: z.object({ attempt: z.number().int().min(1).max(10), at: z.number() }).optional(),
  /**
   * On `failed`: held for the line alarm. Two or more agents' gate runs failed in the same test files
   * within an hour, so the problem is likely in main or the machine, not in this agent's work: one
   * "The line has a problem" under Needs you (grouped by `id`) instead of a send-back to each builder.
   * `files`: the failing test files they share (relative to the worktree). Also on the `checking` that "Run
   * their checks again" starts (`verification.rerunLine`), until those checks pass or fail.
   */
  line: z
    .object({
      id: z.string().max(60),
      agents: z.number().int().min(2).max(1000),
      files: z.array(z.string().max(300)).max(20),
    })
    .optional(),
  /**
   * `verified` only: the only change since the work was last Verified is main merged in (`merges` times,
   * the latest `commit`), with the files whose conflicts were resolved; the branch's own changes are the
   * same (`mergedInOnly`, `@oide/git`). Such a re-verify is quiet: no "ready for review" notice, and its
   * card gets one line instead of the agent's summary (kanban-boards.md › Cards follow their agents).
   */
  mergedIn: z
    .object({
      commit: z.string().regex(/^[0-9a-f]{7,64}$/),
      merges: z.number().int().min(1).max(100),
      conflicts: z.array(z.string().max(300)).max(50),
    })
    .optional(),
  /** What produced this verdict: oIDE version, checks list, reviewer CLI (`GateProducedBy`). Set once the gate read its checks list. */
  producedBy: GateProducedBy.optional(),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
});
export type AgentVerification = z.infer<typeof AgentVerification>;

/**
 * Why oIDE stopped the agent (kanban-boards.md › Board changes reach the agent): the person closed its
 * card (moved it to a done column that is not the merged one, e.g. Won't do) or deleted it, and chose
 * Stop. Shown on the Wall and in Focus while the agent is stopped; its worktree stays.
 */
export const AgentStoppedFor = z.object({
  reason: z.enum(['card-closed', 'card-deleted']),
  cardTitle: z.string().max(500),
  /** The column the card was moved to (card-closed). */
  column: z.string().max(200).optional(),
  at: z.number(),
});
export type AgentStoppedFor = z.infer<typeof AgentStoppedFor>;

/**
 * The agent's card changed since the builder last received it (at start, or the last Send the changes).
 * Set by main's CardChangeService. `canSend`: every changed part was written by the person in oIDE (an
 * agent's edit or a pull only shows the note, never sends anything). `parts`: what changed.
 */
export const AgentCardChange = z.object({
  boardId: Id,
  cardId: z.string().min(1).max(64),
  cardTitle: z.string().max(500),
  parts: z.array(z.enum(['title', 'body', 'criteria'])).max(3),
  canSend: z.boolean(),
});
export type AgentCardChange = z.infer<typeof AgentCardChange>;

/**
 * The budget per card of unattended work (ADR 0039, Budget per card): what an agent started by Autopilot
 * or a schedule (or by hand, when Settings turns that on) spent so far, and its limits. Set by main's
 * CardBudgetService at each turn end of the agent or its reviewers; persisted with the summary.
 *
 * - `tokens`: the builder's and its reviewers' tokens from `usage_samples` (input, output and cache
 *   writes; cache reads are not counted, see the ADR).
 * - `workingMs`: time the builder and its reviewers spent starting or running a turn.
 * - `maxTokens`, `maxMs`: the limits in force (Settings × `budgets`).
 * - `budgets`: budgets granted, 1 at the start; each Continue after a hit adds one.
 * - `carryTokens`, `carryMs`: how far past the limits the card was at its hits (a turn is never cut, so it
 *   can end well past them). Added to the limits, so each Continue gives a whole budget from the spend
 *   at the hit: limits = Settings × budgets + carry.
 * - `over`: the card went over and oIDE paused it after its turn: held until a person continues it,
 *   whatever its status (`budgetHeld`).
 */
export const AgentBudget = z.object({
  tokens: z.number().int().nonnegative(),
  workingMs: z.number().nonnegative(),
  maxTokens: z.number().int().positive(),
  maxMs: z.number().positive(),
  budgets: z.number().int().min(1).max(1000),
  carryTokens: z.number().int().nonnegative().optional(),
  carryMs: z.number().nonnegative().optional(),
  /** The hit stopped the gate on work submitted for review: it runs again once the person continues. */
  regate: z.boolean().optional(),
  over: z.object({ kind: z.enum(['tokens', 'time']), at: z.number() }).optional(),
});
export type AgentBudget = z.infer<typeof AgentBudget>;

/**
 * Held over its budget: only a person's Continue (Resume, or a message from the window) runs it again,
 * and that gives it one more budget. Whatever its status: a card can go over at a turn that ended in an
 * error. oIDE's own senders are refused while this holds.
 */
export function budgetHeld(a: Pick<AgentSummary, 'budget'>): boolean {
  return !!a.budget?.over;
}

/** Over its budget and waiting for the person on the Wall: held, and paused (or stopped by a restart since). */
export function isOverBudget(a: Pick<AgentSummary, 'status' | 'budget'>): boolean {
  return budgetHeld(a) && (a.status === 'paused' || a.status === 'stopped');
}

/** "2.1M", "640k", "900": a token count for the budget lines. */
export function budgetTokens(n: number): string {
  if (n >= 1_000_000) return `${(Math.round(n / 100_000) / 10).toString()}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** "3 h", "1.5 h", "40 min": working time for the budget lines. */
export function budgetHours(ms: number): string {
  if (ms < 3_600_000) return `${Math.max(0, Math.round(ms / 60_000))} min`;
  return `${(Math.round(ms / 360_000) / 10).toString()} h`;
}

/** The hand-over line: "Over its budget: 2.1M tokens / 3 h". */
export function overBudgetText(b: Pick<AgentBudget, 'tokens' | 'workingMs'>): string {
  return `Over its budget: ${budgetTokens(b.tokens)} tokens / ${budgetHours(b.workingMs)}`;
}

/** The limits in force: "2M tokens · 3 h". */
export function budgetLimitText(b: Pick<AgentBudget, 'maxTokens' | 'maxMs'>): string {
  return `${budgetTokens(b.maxTokens)} tokens · ${budgetHours(b.maxMs)}`;
}

/** Spend so far: "1.2M of 2M tokens · 40 min of 3 h". */
export function budgetSpendText(b: Pick<AgentBudget, 'tokens' | 'workingMs' | 'maxTokens' | 'maxMs'>): string {
  return `${budgetTokens(b.tokens)} of ${budgetTokens(b.maxTokens)} tokens · ${budgetHours(b.workingMs)} of ${budgetHours(b.maxMs)}`;
}

/** Compact per-agent state the Wall renders. Reduced from the event stream in main. */
/** `AgentSummary.autoBlocked`: what Claude Code's Auto mode blocked and the agent left undone. */
export const AutoBlocked = z.object({
  count: z.number().int().positive(),
  last: z.object({ toolUseId: z.string(), tool: z.string().max(200), summary: z.string().max(500), at: z.number() }),
});
export type AutoBlocked = z.infer<typeof AutoBlocked>;

/**
 * Its turn ended with an action Auto mode blocked still undone: it waits on the person (Needs you, the app icon
 * badge, the Artifacts rail mark) until they write or change the mode, which clears `autoBlocked`. A turn that
 * ended with a question already waits; this adds the turn that ended "ready for review" or asked nothing (`turn-ended`,
 * or `waiting-on-job`: a command left running does not do what was blocked).
 */
export function waitsAfterAutoBlock(a: Pick<AgentSummary, 'status' | 'autoBlocked'>): boolean {
  return a.autoBlocked !== undefined && (a.status === 'ready-for-review' || a.status === 'has-question' || a.status === 'turn-ended' || a.status === 'waiting-on-job');
}

/**
 * The agent waits for the person to answer or to unlock the Vault (wiki vault.md › Asking): `requestId` is the request they
 * answer. Missing while nothing can be asked yet, because the Vault was locked when the agent called.
 * `noAnswer`: its `vault_ask` call is over without an answer. The agent goes on or has ended its turn, so this says nothing
 * about its status, and oIDE messages it later. `notWoken`: there is an answer, and why oIDE could not tell it yet.
 * `modelKey`, `mcpTokens`: it is queued and cannot start before the unlock, because the key of its custom model, or the
 * token or a secret variable of an MCP server it gets, is in the Vault.
 */
export const VaultWait = z.object({ since: z.number(), locked: z.boolean(), requestId: Id.optional(), noAnswer: z.literal(true).optional(), notWoken: VaultNotWoken.optional(), modelKey: z.literal(true).optional(), mcpTokens: z.literal(true).optional() });
export type VaultWait = z.infer<typeof VaultWait>;

/** It cannot start before the Vault is unlocked: what it starts with is in there. */
export const startsAfterUnlock = (wait: VaultWait | undefined): boolean => wait?.modelKey === true || wait?.mcpTokens === true;

/**
 * An unlock or an answer moves this agent on: what "3 agents wait" counts everywhere, and what `VaultUnlocked.agents` adds up
 * to. Not one whose answer is there already, nor one that oIDE may not wake and that has no request to answer.
 */
export function waitsOnVault({ vaultWait, status, budget }: Pick<AgentSummary, 'vaultWait' | 'status' | 'budget'>): boolean {
  if (!vaultWait || vaultWait.notWoken) return false;
  return vaultWait.requestId !== undefined || !(status === 'stopped' || status === 'rate-limited' || budgetHeld({ budget }));
}

/** Statuses in which an agent does nothing until someone comes. */
const AT_REST: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['has-question', 'turn-ended', 'ready-for-review', 'done', 'stopped']);

/**
 * Its turn is over, and the Vault still owes it an unlock or an answer, or it cannot start before an unlock: it needs the
 * person (Needs you, the app icon badge).
 */
export const restsOnVault = (a: Pick<AgentSummary, 'vaultWait' | 'status' | 'budget'>): boolean => waitsOnVault(a) && (AT_REST.has(a.status) || startsAfterUnlock(a.vaultWait));

export const AgentSummary = z.object({
  id: Id,
  projectId: Id,
  title: z.string(),
  status: AgentStatus,
  mode: PermissionMode,
  model: z.string(),
  /** The agent CLI it runs on (from its spec). Unset = Claude Code. */
  provider: AgentProvider.optional(),
  sessionId: z.string().optional(),
  /**
   * `sessionId` is a renewed Claude Code session that has taken no message yet (`Supervisor.renewSession`): the CLI keeps
   * nothing of it, so it is started with `--session-id` again, never `--resume`. Cleared by its first turn's init.
   */
  freshSession: z.literal(true).optional(),
  /**
   * Its CLI has run with this session: `false` from the spawn, `true` from its first launch on. A Claude Code agent has its
   * `sessionId` from the spawn, so only this says whether it is resumed or started with its goal after a restart or an
   * unarchive. Unset on rows from before it: those count as started unless they are `queued`.
   */
  started: z.boolean().optional(),
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  baseRef: z.string().optional(),
  /** Where it works (from its spec), so the UI offers Bypass only where main accepts it. */
  workIn: WorkIn.optional(),
  /** The artifact an artifact agent edits (from its spec). */
  artifactId: Id.optional(),
  /** What the agent is for (from its spec), e.g. a video export session. Unset for ordinary and artifact agents. */
  purpose: AgentPurpose.optional(),
  /** A video export session (ADR 0052): the design, the options and the takes saved so far. Set only for that agent. */
  videoExport: VideoExportState.optional(),
  /** A board's planning agent (from its spec): it only adds cards to the board `artifactId`. */
  boardPlan: z.literal(true).optional(),
  /** A board's triage agent (from its spec, ADR 0057): it triages approved cards of the board `artifactId`. */
  boardTriage: z.literal(true).optional(),
  /** The agent that started this one through `mcp__oide__agents_start` (from its spec, ADR 0027). */
  startedBy: Id.optional(),
  /** Started by Autopilot for a board card (from its spec, ADR 0039). */
  autopilot: AutopilotMark.optional(),
  /** Started by a schedule: its id (from its spec, ADR 0039 Schedules). */
  schedule: Id.optional(),
  /** A reviewer: the builder agent whose work it reviews (from its spec, ADR 0034). */
  reviewOf: Id.optional(),
  /** What kind of agent oIDE runs for itself (from its spec): `orchestrator` (ADR 0059), never on the Wall. */
  kind: AgentKind.optional(),
  /** The lead's effort (from its spec), when one was picked; else the CLI's default applies. */
  effort: Effort.optional(),
  attemptGroup: Id.optional(),
  /** Last few activity lines ("Read src/x.ts", "Thinking…"). */
  activity: z.array(z.string()).default([]),
  contextUsed: z.number().nonnegative().default(0),
  contextWindow: z.number().positive().default(200_000),
  /**
   * Context of the session's first lead request: system prompt, CLAUDE.md, tool and MCP definitions
   * and the first prompt. Shown in the ring tooltip so a high starting value is explained.
   */
  contextBaseline: z.number().nonnegative().optional(),
  usage: TokenUsage.default({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }),
  diff: DiffStat.optional(),
  pendingPermission: PermissionRequest.optional(),
  /** What it waits for in the Vault. While its `vault_ask` call waits (no `noAnswer`), the status is `needs-permission`, also without a `pendingPermission`. */
  vaultWait: VaultWait.optional(),
  subagents: z.array(SubagentInfo).default([]),
  todos: z.array(TodoItem).default([]),
  review: ReviewSubmission.optional(),
  lastMessage: z.string().optional(),
  error: z.string().optional(),
  rateLimitResetAt: z.number().optional(),
  exitCode: z.number().nullable().optional(),
  /** Plan text from plan mode (ExitPlanMode input), shown in the Details tab. Added by agent-core. */
  planText: z.string().optional(),
  /**
   * The prompt that was still waiting for an answer when oIDE quit (it was denied then). Cleared when
   * the user sends the agent a message. Tile and Focus say "send a message to continue".
   */
  interruptedPermission: z.object({ toolName: z.string(), summary: z.string().optional(), at: z.number() }).optional(),
  /**
   * Claude Code's Auto mode blocked actions in a turn that ended without the agent doing them after all (a retry of
   * the same call that ran). `count`: such blocks since the person last wrote; `last`: the latest one, `summary` the
   * text a permission prompt would show. Cleared when the person sends a message or changes the mode. Never set for
   * Codex or Antigravity agents (no Auto mode classifier).
   */
  autoBlocked: AutoBlocked.optional(),
  /** How many background tasks (subagents and commands) the CLI lists as live (`system/background_tasks_changed`). Kept for older readers; see `backgroundCommands`. */
  backgroundTasks: z.number().int().nonnegative().default(0),
  /**
   * Of `backgroundTasks`, the ones that are the agent still working (async subagents, any type other than a shell
   * command, `local_bash`). A turn that ends while one of these is live stays running; a dev server or watcher left
   * running does not. Every task when the CLI's list could not be read. Absent on summaries stored before.
   */
  workingBackgroundTasks: z.number().int().nonnegative().optional(),
  /** Commands the agent left running in the background, and how they ended (oldest first). */
  backgroundCommands: z.array(BackgroundCommandInfo).default([]),
  /** Only while `waiting-on-job`: since when (its turn ended with a background command still running). */
  jobWaitSince: z.number().optional(),
  /**
   * Only while `running`: when this run began, the last time the status became `running` from any other. A permission
   * prompt ends a run, so its answer starts a new one. Absent on summaries stored before.
   */
  runningSince: z.number().optional(),
  /** Archived agents only (Archived view); never set on the Wall. */
  archived: AgentArchiveInfo.optional(),
  /** Stopped by an oIDE restart or crash while working (see AgentInterruption). */
  interrupted: AgentInterruption.optional(),
  /** Why Resume cannot work, e.g. the worktree was deleted. Resume is hidden while this is set. */
  resumeBlocked: z.string().optional(),
  /**
   * Unarchive made its worktree again from its kept branch (the folder had been cleaned up). Set until the project's
   * setup has run there (it runs before the next turn, also after a restart); Focus shows a line while it is set.
   */
  worktreeRecreated: z.object({ at: z.number(), branch: z.string() }).optional(),
  /** The branch's pull request, when there is one (tile "View PR #12", Focus, Review). */
  pr: AgentPrInfo.optional(),
  /** It pushed its work to another branch's pull request (one that was open before it): see AgentPushedTo. */
  pushedTo: AgentPushedTo.optional(),
  /** Resolving merge conflicts oIDE sent it (tile badge "Resolving merge conflicts"). */
  mergeConflict: AgentMergeConflict.optional(),
  /** Its branch is behind the branch it lands on and merging that in conflicts (tile "Conflicts with main"). */
  baseConflict: AgentBaseConflict.optional(),
  /** oIDE last merged the branch it lands on into this branch by keeping both sides of add/add conflicts (Review). */
  keptBoth: AgentKeptBoth.optional(),
  /**
   * Its submitted diff touches paths that always need a person (ADR 0035): never Verified, never opened
   * or merged on its own. Main sets it at each submit_for_review; read it through `needsPerson(summary)`.
   */
  needsPerson: NeedsPerson.optional(),
  /** Fixing its PR's conflicts or failing CI on its own (tile badge "Fixing CI" / "Fixing PR conflicts"). */
  prFix: AgentPrFix.optional(),
  /** Its PR conflicts, but PR auto-fix could not send the conflicts (Autopilot): Review says why. */
  prFixHeld: AgentPrFixHeld.optional(),
  /** The project's checks oIDE last ran on this agent's worktree (Review › Checks oIDE ran). */
  checksRun: ChecksRun.optional(),
  /** The latest independent review of this agent's work (Review › Request a review, ADR 0034). */
  reviewVerdict: ReviewVerdict.optional(),
  /** The verification gate on this agent's last submit (ADR 0036): checking, reviewing, fixing, verified or failed. */
  verification: AgentVerification.optional(),
  /** oIDE stopped it because the person closed or deleted its card (shown while it is stopped). */
  stoppedFor: AgentStoppedFor.optional(),
  /** Its card changed since it last received it: Focus and Review offer Send the changes. */
  cardChange: AgentCardChange.optional(),
  /** Its budget per card (Autopilot and schedule agents; by hand when Settings says so): spend, limits, over. */
  budget: AgentBudget.optional(),
  /** Cost the CLI reported (`total_cost_usd`), summed over the agent's processes. */
  costUsd: z.number().nonnegative().optional(),
  /** Latest plan usage window from the CLI's `rate_limit_event` (utilization is 0..1 when reported). */
  planUsage: z
    .object({
      status: z.string(),
      window: z.string().optional(),
      utilization: z.number().optional(),
      resetsAt: z.number().optional(),
    })
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

/**
 * A queued agent that has not started yet: it is waiting for a free slot (or was paused while it
 * waited) and never launched (no worktree made, no process). Its goal can still be edited
 * (`agents.setGoal`, Focus). A reviewer's goal is oIDE's own (ADR 0034), so it is never editable.
 * Main checks the same, and more.
 */
export function goalEditable(a: Pick<AgentSummary, 'status' | 'worktreePath' | 'reviewOf' | 'archived'>): boolean {
  return (a.status === 'queued' || a.status === 'paused') && !a.worktreePath && a.reviewOf === undefined && !a.archived;
}

export interface SummaryRepair {
  /** The summary, valid against the current contract, or undefined when it cannot be repaired. */
  summary?: AgentSummary;
  /** Top-level fields or list items that were dropped to make it valid ("diff", "activity[3]"). */
  dropped: string[];
  /** The contract issues of the original value (empty when it was valid). */
  issues: string[];
}

/**
 * Parse a stored or live summary that may not match the current contract (written by an older
 * build, or a reducer bug). Drops what is invalid where the contract allows it: optional and
 * defaulted fields, and single bad items of the activity, subagents, todos and backgroundCommands lists. Required
 * fields (id, projectId, title, status, mode, model, createdAt, updatedAt) cannot be dropped.
 * One bad agent must never hide the others (2026-11-25).
 */
export function repairAgentSummary(value: unknown): SummaryRepair {
  const first = AgentSummary.safeParse(value);
  if (first.success) return { summary: first.data, dropped: [], issues: [] };
  const issues = first.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(summary)'}: ${i.message}`);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { dropped: [], issues };
  const shape = AgentSummary.shape as Record<string, z.ZodType>;
  const draft: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  const dropped: string[] = [];
  let last = first.error;
  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    // Delete list items from the end so earlier indexes stay valid.
    const items = last.issues
      .filter((i) => i.path.length >= 2 && typeof i.path[1] === 'number' && Array.isArray(draft[i.path[0] as string]))
      .map((i) => ({ key: String(i.path[0]), index: i.path[1] as number }))
      .sort((a, b) => b.index - a.index);
    const seen = new Set<string>();
    for (const { key, index } of items) {
      if (seen.has(`${key}[${index}]`)) continue;
      seen.add(`${key}[${index}]`);
      draft[key] = (draft[key] as unknown[]).filter((_, i) => i !== index);
      dropped.push(`${key}[${index}]`);
      changed = true;
    }
    for (const i of last.issues) {
      const key = i.path[0];
      if (typeof key !== 'string' || !(key in draft) || seen.has(key)) continue;
      if (i.path.length >= 2 && typeof i.path[1] === 'number' && Array.isArray(draft[key])) continue;
      const field = shape[key];
      if (!field || !field.safeParse(undefined).success) continue;
      delete draft[key];
      seen.add(key);
      dropped.push(key);
      changed = true;
    }
    const next = AgentSummary.safeParse(draft);
    if (next.success) return { summary: next.data, dropped, issues };
    if (!changed) break;
    last = next.error;
  }
  return { dropped, issues };
}

/**
 * Merge conflicts oIDE hands back to the agent (Review › Merge › "Ask <agent> to resolve"). Built in
 * main only: `agents.send` refuses this kind, so the transcript's "Sent by oIDE" is always true.
 */
export const MergeConflictsMessage = z.object({
  kind: z.literal('merge-conflicts'),
  /** The main checkout's branch (e.g. `main`), or the commit on a detached HEAD. */
  target: z.string().min(1).max(255),
  targetSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** What the agent passes to `git merge` (the branch name, or the commit). */
  mergeRef: z.string().min(1).max(255),
  /** The target is a remote-tracking ref: fetch before merging. */
  fetchFirst: z.boolean().default(false),
  /** Conflicted paths; empty when they could not be predicted. */
  files: z.array(z.string()).max(1000).default([]),
  binary: z.array(z.string()).max(1000).default([]),
  submodules: z.array(z.string()).max(1000).default([]),
  /**
   * Set when the conflicts are the pull request's on GitHub (oIDE saw them on its own, not a merge
   * the user started): the wording says so, and oIDE pushes the branch to the PR after the agent submits.
   */
  pr: z.number().int().positive().optional(),
  /**
   * oIDE keeps the branch current with the branch it lands on (Settings › Agents › Keep branches current)
   * and merging that in conflicts: the wording says so. Not set when a person started the merge.
   */
  keepCurrent: z.boolean().optional(),
});
export type MergeConflictsMessage = z.infer<typeof MergeConflictsMessage>;

/**
 * CI failed on the agent's pull request (Settings › Agents › Fix pull requests). Built in main only,
 * like MergeConflictsMessage: `agents.send` refuses it.
 */
export const CiFailureMessage = z.object({
  kind: z.literal('ci-failure'),
  pr: z.number().int().positive(),
  url: z.string().url(),
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** Failed checks (names from the repository, treated as data). */
  failed: z.array(z.object({ name: z.string().min(1).max(200), url: z.string().url().max(2000).optional() })).max(20).default([]),
  /** How many checks failed in all (may be more than `failed` lists). */
  failedCount: z.number().int().nonnegative().max(10_000).default(0),
});
export type CiFailureMessage = z.infer<typeof CiFailureMessage>;

/**
 * The project's checks failed on the agent's work (the verification gate, ADR 0036). Built in main only,
 * like CiFailureMessage: `agents.send` refuses it. Names and output come from the repository: data only.
 */
export const CheckFailureMessage = z.object({
  kind: z.literal('check-failure'),
  /** 1-based: which send-back of the gate this is, and the bound. */
  round: z.number().int().positive().max(100),
  maxRounds: z.number().int().positive().max(100),
  failed: z
    .array(
      z.object({
        name: z.string().min(1).max(100),
        status: z.enum(['failed', 'timed-out']),
        exitCode: z.number().int().optional(),
        /** The end of the check's output (ANSI codes stripped), at most CHECK_FAILURE_OUTPUT_MAX characters. */
        output: z.string().max(8000).default(''),
      }),
    )
    .min(1)
    .max(20),
  /**
   * Checks that failed on the branch and on its base (main) too: not this branch's to fix, so they are
   * named here and not in `failed`.
   */
  mainFails: z.array(z.string().min(1).max(100)).max(20).optional(),
  /**
   * Every check the gate runs after the next submit (the accepted `.oide/checks.json` list as it is when the
   * message is sent): the agent reruns only what failed and leaves the full list to the gate.
   */
  gateChecks: z.array(z.object({ name: z.string().min(1).max(100), command: z.string().min(1).max(1000) })).max(20).optional(),
});
export type CheckFailureMessage = z.infer<typeof CheckFailureMessage>;
/** Characters of one check's output a check-failure message carries (its end). */
export const CHECK_FAILURE_OUTPUT_MAX = 8000;

/**
 * Comments the user left on the plan in the Details tab (select text, Comment), sent together. Each
 * quotes the passage it is about. While the agent waits for plan approval (ExitPlanMode), the
 * comments deny it and become the reason, so the agent keeps planning; otherwise they go as a message.
 */
export const PlanFeedbackMessage = z.object({
  kind: z.literal('plan-feedback'),
  comments: z
    .array(z.object({ quote: z.string().max(4000), body: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(100),
  note: z.string().trim().max(4000).optional(),
});
export type PlanFeedbackMessage = z.infer<typeof PlanFeedbackMessage>;

/** Bounds of an overlap notice (`oide-notice`): files it names, and the length of the text the agent reads. */
export const OVERLAP_NOTICE_LIMITS = { files: 10, text: 600 } as const;

/**
 * A short heads-up oIDE writes itself, delivered mid-turn only to a running agent (never wakes an idle one).
 * `overlap`: another live agent of the same project started changing files this agent changes too (Settings ›
 * Agents › Tell agents when they change the same files). `landed` (below): another agent's work landed on the
 * branch this one lands on and touches its files. Built in main only: `agents.send` refuses it.
 * Titles and paths come from agents and repositories: data only.
 */
export const OverlapNoticeMessage = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('overlap'),
  /** The other agent: its title and its card's title, when it has one. */
  peer: z.object({ title: z.string().min(1).max(500), cardTitle: z.string().min(1).max(500).optional() }),
  /** The new overlapping files (at most OVERLAP_NOTICE_LIMITS.files are named). */
  files: z.array(z.string().min(1).max(4096)).min(1).max(OVERLAP_NOTICE_LIMITS.files),
  /** How many new overlapping files in all (may be more than `files` names). */
  total: z.number().int().positive().max(1_000_000),
  /** The branch this agent's work lands on (e.g. `main`), to merge early once the other's work lands. */
  base: z.string().min(1).max(255).optional(),
});
export type OverlapNoticeMessage = z.infer<typeof OverlapNoticeMessage>;

/**
 * Bounds of a note one agent sends a peer (`message_agent`, ADR 0049 amendment 2026-12-09): its length,
 * how many one agent sends while oIDE runs, and the gap between two notes to the same peer.
 */
export const PEER_MESSAGE_LIMITS = { text: 600, perSender: 5, perTargetMs: 60_000 } as const;

/**
 * `message`: a short note another live branch agent of the same project sent with `message_agent`. oIDE
 * frames it as information from a peer, never as the user's instruction; the text is data. Delivered
 * mid-turn to a running agent, held for an idle one until its next message (never wakes it).
 */
export const PeerMessageNotice = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('message'),
  /** The sending agent: its id and title. */
  from: z.object({ agentId: Id, title: z.string().min(1).max(500) }),
  text: z.string().min(1).max(PEER_MESSAGE_LIMITS.text),
});
export type PeerMessageNotice = z.infer<typeof PeerMessageNotice>;

/** Bounds of a landed notice: files it names, and the length of the text the agent reads (more steps to say). */
export const LANDED_NOTICE_LIMITS = { files: 10, text: 900 } as const;

/**
 * `landed`: the branch this running agent lands on moved (a local merge, or a fetch that found `origin/<base>`
 * moved after a merged PR) and the move changed files the agent changes too. The agent is told to merge it
 * in at its next natural stopping point (wiki git-worktrees.md › Landed work reaches working agents).
 */
export const LandedNoticeMessage = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('landed'),
  /** What landed: the agent and its card's title when oIDE knows them, else only the commit it moved to. */
  landed: z.object({
    title: z.string().min(1).max(500).optional(),
    cardTitle: z.string().min(1).max(500).optional(),
    sha: z.string().regex(/^[0-9a-f]{7,64}$/),
  }),
  /** The overlapping files (at most LANDED_NOTICE_LIMITS.files are named). */
  files: z.array(z.string().min(1).max(4096)).min(1).max(LANDED_NOTICE_LIMITS.files),
  /** How many overlapping files in all. */
  total: z.number().int().positive().max(1_000_000),
  /** The ref to merge: `main`, or `origin/main` when the base is remote (`remote`: fetch first). */
  base: z.string().min(1).max(255),
  remote: z.boolean(),
  /** `git merge-tree` of the agent's committed work and the new base: true conflicts, false clean, absent unknown. */
  conflicts: z.boolean().optional(),
});
export type LandedNoticeMessage = z.infer<typeof LandedNoticeMessage>;

/**
 * `checks`: a person changed the project's checks list, so the gate no longer runs what this agent's prompt
 * says. The accepted list now (empty: the gate runs none), delivered mid-turn to a working builder, held for an
 * idle one until its next message (wiki verification.md › A changed list reaches waiting work). Names and
 * commands come from the repository: data.
 */
export const ChecksNoticeMessage = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('checks'),
  checks: z.array(z.object({ name: z.string().min(1).max(100), command: z.string().min(1).max(1000) })).max(20),
});
export type ChecksNoticeMessage = z.infer<typeof ChecksNoticeMessage>;

/**
 * What the orchestrator hears (ADR 0059, wiki orchestrator.md › What the orchestrator hears): an agent ended its turn
 * (`finished`, with how) or failed; the Vault is locked and agents wait for it (`vault-locked`, once until it is unlocked:
 * `agent` is the one that waits longest); Needs you (`needs-permission`, `question` from AskUserQuestion, `auto-blocked`:
 * Auto mode stopped it); the gate's verdicts (`verified`, `sent-back` to the builder, `gate-failed` over to a person,
 * `needs-person`); `merged`; `main-ci-failing` (a workflow on main turned red).
 */
export const HeardEventKind = z.enum(['finished', 'failed', 'needs-permission', 'question', 'auto-blocked', 'vault-locked', 'verified', 'sent-back', 'gate-failed', 'needs-person', 'merged', 'main-ci-failing']);
export type HeardEventKind = z.infer<typeof HeardEventKind>;

/** The Needs you kinds: they go to the orchestrator at once, never batched behind the others. */
export const HEARD_NEEDS_YOU: ReadonlySet<HeardEventKind> = new Set(['needs-permission', 'question', 'auto-blocked', 'vault-locked']);

/** Bounds of an event notice: events per notice (the newest are kept), the length of one event's detail, and the boards its Autopilot state names. */
export const HEARD_NOTICE_LIMITS = { events: 20, detail: 300, boards: 10, handover: 6_000 } as const;

export const HeardEvent = z.object({
  kind: HeardEventKind,
  /** When it happened (ms since epoch). */
  at: z.number(),
  /** The agent it is about (not for `main-ci-failing`): its id (for `agent_read`) and title. */
  agent: z.object({ agentId: Id, title: z.string().min(1).max(500) }).optional(),
  /** The project's name. */
  project: z.string().min(1).max(200).optional(),
  /** `finished` only: how the turn ended. */
  ended: z.enum(['ready-for-review', 'has-question', 'turn-ended', 'done']).optional(),
  /** A short detail: the permission or question asked, the error, the gate's reason, the red workflow. Data. */
  detail: z.string().max(HEARD_NOTICE_LIMITS.detail).optional(),
});
export type HeardEvent = z.infer<typeof HeardEvent>;

/** A board with Autopilot on, as an event notice names it. */
export const HeardAutopilotBoard = z.object({
  boardId: z.string().min(1).max(128),
  title: z.string().min(1).max(200).optional(),
  /** The project's name. */
  project: z.string().min(1).max(200).optional(),
  /** Why nothing starts on it, when known, with what `autopilotHoldText` puts in its words. */
  hold: z
    .object({
      reason: AutopilotHoldReason,
      mainFailing: z.string().max(100).optional(),
      usageCeiling: z.number().min(0).max(1).optional(),
      pool: z.number().int().min(2).max(64).optional(),
      /** With `signed_out`: the CLI that is signed out (never the account's label). */
      signedOut: AgentProvider.optional(),
      /** With `review_wip`: how many agents wait for the person, and the limit. */
      waiting: z.object({ count: z.number().int().nonnegative(), limit: z.number().int().positive() }).optional(),
    })
    .optional(),
});
export type HeardAutopilotBoard = z.infer<typeof HeardAutopilotBoard>;

/** How Autopilot stood when an event notice was sent (not when its events happened). */
export const HeardAutopilot = z.object({
  /** When it was read (ms since epoch). */
  at: z.number(),
  paused: z.boolean(),
  /** The boards with Autopilot on, also while paused; it is off for every other board. */
  boards: z.array(HeardAutopilotBoard).max(HEARD_NOTICE_LIMITS.boards),
  /** How many more boards have it on. */
  more: z.number().int().nonnegative(),
});
export type HeardAutopilot = z.infer<typeof HeardAutopilot>;

/**
 * `event`: what happened in oIDE that the orchestrator may want to tell the person, batched (main's
 * OrchestratorHeardService). Sent to the orchestrator only; it decides whether any of it is worth saying aloud.
 */
export const HeardEventsNotice = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('event'),
  events: z.array(HeardEvent).min(1).max(HEARD_NOTICE_LIMITS.events),
  /** Unset: it could not be read. */
  autopilot: HeardAutopilot.optional(),
  /** The handover note (`orchestratorHandover`), when this is the first message of a renewed session: it goes first. */
  handover: z.string().min(1).max(HEARD_NOTICE_LIMITS.handover).optional(),
});
export type HeardEventsNotice = z.infer<typeof HeardEventsNotice>;

/**
 * `drive` (to the orchestrator, wiki orchestrator.md › Drive or background): the person took the window over while it
 * drove (`paused`: the request goes on in the background), or handed it back with Show me again (`resumed`).
 */
export const DriveNotice = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('drive'),
  state: z.enum(['paused', 'resumed']),
});
export type DriveNotice = z.infer<typeof DriveNotice>;

/**
 * `waiting` (to the orchestrator, wiki orchestrator.md › A dispatcher, not a worker): its turn has run past
 * `ORCHESTRATOR_TURN_NUDGE_MS` while the person's next request waits for it to end. Sent once per turn, mid-turn.
 */
export const WaitingNotice = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('waiting'),
});
export type WaitingNotice = z.infer<typeof WaitingNotice>;

/** The person clicked Resume on an agent its plan limit had stopped: it goes on with its task. Never sent on its own (hard rule 6). */
export const ResumeNotice = z.object({
  kind: z.literal('oide-notice'),
  notice: z.literal('resume'),
});
export type ResumeNotice = z.infer<typeof ResumeNotice>;

const VaultEntryName = z.string().min(1).max(VAULT_ENTRY_LIMITS.name);
/**
 * What an agent hears of the Vault after its `vault_ask` call was over (wiki vault.md › No answer yet): `vault-allowed`,
 * `vault-denied` and `vault-gone` (the entry was removed, or without `name` the whole Vault) answer its request; `vault-unlocked` tells it to ask again.
 * `vault-no-answer` only goes in its transcript, since the call itself told it (`name` is missing when the Vault was locked).
 */
export const VaultAllowedNotice = z.object({ kind: z.literal('oide-notice'), notice: z.literal('vault-allowed'), name: VaultEntryName, how: z.enum(['once', 'session', 'always']), use: VaultUse });
export type VaultAllowedNotice = z.infer<typeof VaultAllowedNotice>;
export const VaultDeniedNotice = z.object({ kind: z.literal('oide-notice'), notice: z.literal('vault-denied'), name: VaultEntryName });
export const VaultGoneNotice = z.object({ kind: z.literal('oide-notice'), notice: z.literal('vault-gone'), name: VaultEntryName.optional() });
export const VaultUnlockedNotice = z.object({ kind: z.literal('oide-notice'), notice: z.literal('vault-unlocked') });
export const VaultNoAnswerNotice = z.object({ kind: z.literal('oide-notice'), notice: z.literal('vault-no-answer'), name: VaultEntryName.optional() });
export type VaultNotice = VaultAllowedNotice | z.infer<typeof VaultDeniedNotice> | z.infer<typeof VaultGoneNotice> | z.infer<typeof VaultUnlockedNotice>;

/**
 * Short notes oIDE delivers itself (Focus shows each as one small oIDE line): an overlap heads-up, a landed
 * notice, a changed checks list, a peer's note or (to the orchestrator) what happened, its drive paused or resumed, and
 * that the person's next request waits, that the person resumed it after a plan limit, or what became of its Vault request.
 * Built in main only: `agents.send` refuses them.
 */
export const OideNoticeMessage = z.discriminatedUnion('notice', [OverlapNoticeMessage, LandedNoticeMessage, ChecksNoticeMessage, PeerMessageNotice, HeardEventsNotice, DriveNotice, WaitingNotice, ResumeNotice, VaultAllowedNotice, VaultDeniedNotice, VaultGoneNotice, VaultUnlockedNotice, VaultNoAnswerNotice]);
export type OideNoticeMessage = z.infer<typeof OideNoticeMessage>;

/** At most this many artifacts ride on one `artifact` message (Focus and the artifact agent chat). */
export const MESSAGE_ARTIFACT_LIMIT = 10;

/**
 * A message that hands the agent artifacts: `artifactIds` (1 to MESSAGE_ARTIFACT_LIMIT, no duplicates,
 * in the order picked) with an optional note. The old single `artifactId` (stored transcripts and specs)
 * still parses and becomes `artifactIds: [artifactId]`; a message with neither field, or both, is refused.
 */
export const ArtifactMessage = z
  .object({
    kind: z.literal('artifact'),
    artifactIds: z
      .array(Id)
      .min(1, 'Attach at least one artifact')
      .max(MESSAGE_ARTIFACT_LIMIT, `At most ${MESSAGE_ARTIFACT_LIMIT} artifacts per message`)
      .refine((ids) => new Set(ids).size === ids.length, 'Each artifact once')
      .optional(),
    /** The old single artifact: read, never written. */
    artifactId: Id.optional(),
    note: z.string().optional(),
    attachments: MessageAttachments.optional(),
  })
  .refine((m) => (m.artifactIds === undefined) !== (m.artifactId === undefined), { message: 'Give artifactIds (or the old artifactId), not both', path: ['artifactIds'] })
  .transform(({ artifactId, artifactIds, ...rest }) => ({ ...rest, artifactIds: artifactIds ?? [artifactId!] }));
export type ArtifactMessage = z.infer<typeof ArtifactMessage>;

/** User → agent messages, delivered as stream-json user messages. */
export const UserMessage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().min(1), attachments: MessageAttachments.optional() }),
  z.object({ kind: z.literal('command'), command: z.string().regex(/^\//) }),
  z.object({
    kind: z.literal('review-feedback'),
    comments: z.array(z.object({ path: z.string(), line: z.number().int().optional(), side: z.enum(['old', 'new']).optional(), body: z.string() })),
    note: z.string().optional(),
    /** Acceptance criteria the reviewer found unmet, with its note: the first lines of the feedback. */
    criteria: z.array(z.object({ index: z.number().int().positive(), text: z.string(), note: z.string().optional() })).max(30).optional(),
    /** The reviewer found the built screens do not match the linked design: each difference it listed. */
    design: z.object({ findings: z.array(z.string().max(REVIEW_LIMITS.designFinding)).max(REVIEW_LIMITS.designFindings) }).optional(),
  }),
  ArtifactMessage,
  PlanFeedbackMessage,
  MergeConflictsMessage,
  CiFailureMessage,
  CheckFailureMessage,
  OideNoticeMessage,
]);
export type UserMessage = z.infer<typeof UserMessage>;
