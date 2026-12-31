import type { AgentArtifactFileInput, ArtifactFile, ArtifactFileContent, ArtifactKind, ArtifactMeta, ArtifactUse, BoardCardMove, BoardOp, BoardOpResult, CheckResult, FileDiff, KanbanBoard, PermissionRequest, PermissionResolvedReason, ProposeCardInput, ProposedBy, ReviewEvidence, ReviewVerdictInput, TriageCardInput, UiOpenInput, UiOpenResult, VideoExportFinish, ListedPrompt, ResearchDocType, ResearchHandoffTo, PromptAnswerInput, PromptAnswerOutcome, CardsApproveAnswer, CardsApproveInput, CommandListing, IpcResult, OideCommandsInput, OideInvokeInput, OrchestratorPresentation, SayInput, BoardTriageScope, OideGuideInput, ProjectStatusAnswer, ProjectStatusInput, PlanUpdateInput, ThreadReadAnswer, ThreadReadInput, ThreadSearchAnswer, ThreadSearchInput, TopicSetAnswer, TopicSetInput, WishKeepAnswer, WishKeepInput, VaultEntryKind, VaultEntrySummary, VaultSecretIn, VaultUseStopped, VaultFetchFailed, VaultUse } from '@oide/protocol';
import type { VaultFetchInput } from './vault.js';
import type { VaultSshInput } from './vault-ssh.js';
import type { WebReadBackend } from './web-read.js';

/**
 * Types shared with @oide/agent-core. They are declared here structurally (no dependency on
 * agent-core) so OideMcpServer satisfies agent-core's `PermissionBroker` interface as-is.
 */

export type TitleResult = { ok: true; title: string } | { ok: false; message: string };

export interface AgentToolHandlers {
  onPermissionRequest(request: PermissionRequest): void;
  /** `reason`: `quit` when the prompt was denied because oIDE is shutting down, `expired` when the CLI dropped the call that asked. */
  onPermissionResolved(requestId: string, behavior: 'allow' | 'deny', reason?: PermissionResolvedReason): void;
  onReview(review: { summary: string; checks: CheckResult[]; pr?: { title: string; body: string }; evidence?: ReviewEvidence[] }): void;
  /**
   * `set_title`: the agent names its task. Returns the title oIDE kept, or why it was refused (the
   * user gave the title, or it was empty after cleaning). Optional: without it the tool is refused.
   */
  onTitle?(title: string): TitleResult;
}

export type McpServerEntry =
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string>; /** The CLI's limit for one tool call, in ms. */ timeout?: number }
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; /** Claude Code loads the tools from the start instead of deferring them. */ alwaysLoad?: true };

/**
 * An MCP server as an Agent Client Protocol client hands it to the agent in `session/new` (ADR 0030):
 * env and headers are name/value lists, and values are given as they are (no `${VAR}` expansion).
 */
export type AcpMcpServer =
  | { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

export interface ArtifactContext {
  agentId: string;
  projectId?: string;
}

/** What an agent hands over when it finishes retrieving a linked artifact (ADR 0014). */
export interface RetrievalResult {
  ok: boolean;
  /** Why it failed, in one sentence the user can act on (`ok: false`). */
  reason?: string;
  entry?: string;
  title?: string;
  kind?: ArtifactKind;
}

/**
 * Implemented in main over packages/store's artifacts store (visibility, `fromFile` resolution against
 * the calling agent's own folder, the retrieval service). Every call is logged as an ArtifactUse.
 */
/**
 * Where an agent's new artifact is filed (ADR 0053, amendment 2026-12-14): a path of folder names from the top
 * (made where missing; `[]` is the root), or the folder another artifact sits in (the agent's parent artifact).
 */
export type AgentArtifactFolder = { path: string[] } | { sameAs: string };

/** An artifact as `artifacts_list` gets it: `folder`, the names of its folder from the top (none: the root). Never in `artifact.json`. */
export type ListedArtifact = ArtifactMeta & { folder?: string[] };

export interface ArtifactsBackend {
  list(ctx: ArtifactContext, filter: { kind?: ArtifactKind; query?: string }): Promise<ListedArtifact[]>;
  read(ctx: ArtifactContext, id: string): Promise<{ meta: ArtifactMeta; content: string }>;
  /**
   * `baseVersion`: the version the agent last saw (read, or wrote itself). The backend refuses with
   * `ArtifactWriteConflict`, writing nothing, when a later version was written by anyone but this agent;
   * it checks under the artifact's lock, so the check and the write cannot race another save.
   */
  write(ctx: ArtifactContext, id: string, content: string, note?: string, opts?: { baseVersion?: number }): Promise<ArtifactMeta>;
  /**
   * `folder` files the new artifact (ADR 0053, amendment 2026-12-14): the folders are made and checked before
   * the artifact is, so a refused path creates nothing. The folder never goes into `artifact.json`. The result's
   * `folder` is where it landed (none: the root).
   */
  create(
    ctx: ArtifactContext,
    input: { title: string; kind: ArtifactKind; content?: string; location?: 'repo' | 'app-data'; files?: AgentArtifactFileInput[]; entry?: string; folder?: AgentArtifactFolder },
  ): Promise<ListedArtifact>;
  /**
   * The artifact this agent works on, whose folder its new artifacts go to when it names none: an artifact
   * agent's own artifact, or the board of the card it was started for. Undefined: the root.
   */
  parentArtifactOf?(ctx: ArtifactContext): string | undefined;
  /** Files of the current version (multi-file artifacts). */
  files?(ctx: ArtifactContext, id: string): Promise<ArtifactFile[]>;
  /** One file of the current version: UTF-8 text or base64. */
  readFile?(ctx: ArtifactContext, id: string, path: string): Promise<ArtifactFileContent>;
  /** Write and delete files as one new version; `content` replaces the entry file. `baseVersion` as in `write`. */
  writeFiles?(
    ctx: ArtifactContext,
    id: string,
    change: { content?: string; files?: AgentArtifactFileInput[]; deletes?: string[]; entry?: string; note?: string; baseVersion?: number },
  ): Promise<ArtifactMeta>;
  /** A board artifact, parsed (ADR 0022). Refused when the agent may not see it. */
  readBoard?(ctx: ArtifactContext, id: string): Promise<{ meta: ArtifactMeta; board: KanbanBoard }>;
  /**
   * Apply board operations as one new version (all or nothing). Refused when the agent may not write it.
   * `call.toolUseId`: the tool_use id the CLI sent with the call (`_meta["claudecode/toolUseId"]`), so main
   * can tell a subagent's call from its lead's (a planner's subagents may not change the board).
   * `board` (after the batch) and `moves` tell the server which cards entered the queue; agents never see them.
   */
  updateBoard?(ctx: ArtifactContext, id: string, ops: BoardOp[], call?: { toolUseId?: string }): Promise<{ meta: ArtifactMeta; board: KanbanBoard; results: BoardOpResult[]; moves: BoardCardMove[] }>;
  /**
   * The board card a `propose_card` from this agent hangs off (kanban-boards.md › Found on the way): the
   * card the agent was started for (`builder`), or for a reviewer the card of the builder it reviews
   * (`reviewer`; ADR 0034, amendment 2026-12-02: a board write, never a repo write). Undefined: the agent
   * is not linked to a card it may see, and the tool is not offered.
   */
  proposalCardOf?(ctx: ArtifactContext): { boardId: string; cardId: string; by: ProposedBy } | undefined;
  /**
   * File a problem found on the way: one card in the board's plan column (never the queue), linked to the
   * agent's card, or one comment on an open card whose title is close. Main decides the board, card and
   * column; the agent gives only the text.
   */
  proposeCard?(ctx: ArtifactContext, input: ProposeCardInput): Promise<ProposeCardResult>;
  /**
   * Autopilot triage (ADR 0057): whether this agent is a board's triage agent (`AgentSpec.boardTriage`). Only
   * then is `triage_card` offered (and accepted).
   */
  isTriageAgent?(agentId: string): boolean;
  /**
   * What a triage agent's current round goes over (main's record, ADR 0057 amendment 2026-12-21): a `proposed`
   * round's verdicts are comments, so `triage_card` is neither offered nor accepted for it.
   */
  triageScopeOf?(agentId: string): BoardTriageScope | undefined;
  /**
   * `triage_card`: record the triage agent's verdict on a card. Main checks the card is in the agent's round
   * (its own record, never the agent's word) and still approved, then records it; a `needs_person` verdict
   * also adds an oIDE comment with the note on the card. Refused with a reason the agent can act on.
   */
  triageCard?(ctx: ArtifactContext, input: TriageCardInput): Promise<TriageCardResult>;
  /** True when this agent was started by oIDE to retrieve an artifact (it then sees the retrieval tools). */
  isRetrievalAgent?(agentId: string): boolean;
  /** Stage files of a running retrieval. Refused unless `ctx.agentId` is that retrieval's agent. */
  retrievalAddFiles?(ctx: ArtifactContext, id: string, files: AgentArtifactFileInput[]): Promise<{ files: number; bytes: number }>;
  /** Finish a running retrieval: commit the staged files as one new version, or record why it failed. */
  retrievalFinish?(ctx: ArtifactContext, id: string, result: RetrievalResult): Promise<{ status: 'ready' | 'failed'; version: number; entry?: string; error?: string }>;
}

/** What `triage_card` recorded: the verdict on the card (its title as it is now) of the agent's board. */
export interface TriageCardResult {
  boardId: string;
  cardId: string;
  title: string;
  verdict: TriageCardInput['verdict'];
}

/**
 * What `propose_card` did: a new card (in `column`), a comment on the proposed card `cardId` with a close
 * title, or nothing because a card with a close title is already in the queue or in work (`existing`).
 */
export interface ProposeCardResult {
  outcome: 'card' | 'comment' | 'existing';
  boardId: string;
  cardId: string;
  /** The new card's title, or the title of the card that got the comment. */
  title: string;
  /** The column the new card (or the existing card) is in, by name. */
  column?: string;
}

/** What an agent gives `agents_start` (ADR 0027); main decides everything else. */
export interface StartAgentRequest {
  goal: string;
  title?: string;
  /** A permission mode no more permissive than the caller's own; never bypassPermissions. */
  mode?: 'default' | 'acceptEdits' | 'plan' | 'auto';
  /** A Claude model alias or id for the lead; else the project's default preset. */
  model?: string;
  /** `main` (default): a worktree from the project's default branch; `mine`: from the caller's branch. */
  base?: 'main' | 'mine';
  /** Link the new agent to this card of a board the caller may see. */
  card?: { boardId: string; cardId: string };
}

/** What main resolved and the user saw in the prompt. */
export interface StartApproval {
  title: string;
  mode: 'default' | 'acceptEdits' | 'plan' | 'auto';
  /** The orchestrator's start: the project main chose, as it has none itself. */
  projectId?: string;
}

/** One agent the caller started, as `agents_list` shows it. */
export interface StartedAgentInfo {
  id: string;
  title: string;
  /** Only for the orchestrator, which sees the agents of every project. */
  projectId?: string;
  status: string;
  mode: string;
  branch?: string;
  /** Last assistant text, cut short. */
  lastMessage?: string;
  /** Its submit_for_review summary, when it submitted. */
  review?: string;
  pendingPermission?: string;
  /** Only while `waiting-on-job`: the commands it waits on. */
  runningCommands?: OrchestratorRunningCommand[];
}

/** What the orchestrator may ask `agents_list` for: idle agents too (`all`), or every agent of one project. */
export interface AgentsListRequest {
  all?: boolean;
  projectId?: string;
}

/** What `agents_list` answers. `idle` and `short` only for the orchestrator, when idle agents were left out. */
export interface AgentsListing {
  agents: StartedAgentInfo[];
  /** Idle agents that are only counted. */
  idle?: number;
  /** What was left out, and how to read it. */
  short?: string;
}

/**
 * Implemented in main (`services/agent-starter.ts`): agents starting agents (ADR 0027). Main checks
 * the setting, the one-level rule, the caller's project, the live limit, the mode cap and the card.
 */
export interface AgentsBackend {
  /** True when the tools are offered to this agent (the setting is on, it was not started by an agent). */
  canStart(agentId: string): boolean;
  /**
   * Every rule, without starting anything; throws with a reason for the agent. The server calls it
   * before it asks the user, and shows the resolved title and mode in the prompt. A passed check
   * holds a slot of the live limit until `start(…, approved)` or `release`.
   */
  check(ctx: ArtifactContext, request: StartAgentRequest): Promise<StartApproval>;
  /** No start after a check: the user declined (`denied`), or the prompt went away (`abandoned`). */
  release(ctx: ArtifactContext, request: StartAgentRequest, outcome: 'denied' | 'abandoned'): void;
  /**
   * Start it (after the user allowed `approved`, the check's result); checks every rule again and
   * never starts a looser mode than the one approved.
   */
  start(ctx: ArtifactContext, request: StartAgentRequest, approved?: StartApproval): Promise<StartedAgentInfo & { linkedCard?: boolean }>;
  /**
   * The agents this agent started (live ones, newest first). For the orchestrator every live agent: those that need the
   * person first, then the working ones, with idle ones counted unless `request` asks for them. Others' `request` is ignored.
   */
  list(ctx: ArtifactContext, request?: AgentsListRequest): AgentsListing;
}

/**
 * Implemented in main (`services/reviewer.ts`): reviewer agents (ADR 0034). Main checks every call
 * against the reviewer's `reviewOf`: only a live reviewer oIDE started gets the diff or gives a verdict.
 */
export interface ReviewsBackend {
  /** True for a reviewer agent while its review runs: it then sees only the reviewer tools. */
  isReviewer(agentId: string): boolean;
  /** The builder's diff as Review shows it (path, status and patch per file). */
  diff(ctx: ArtifactContext): Promise<Array<Pick<FileDiff, 'path' | 'status' | 'patch' | 'binary'> & { oldPath?: string; sensitive?: string }>>;
  /** Record the verdict (once). Main normalizes it again and turns findings into review comments. */
  submitVerdict(ctx: ArtifactContext, input: ReviewVerdictInput): Promise<{ result: 'pass' | 'fail'; findings: number; comments: number; inSummary: number }>;
}

/** What an agent gives `capture_page` (ADR 0041), after the server checked the URL is a loopback page. */
export interface CaptureInput {
  url: string;
  width?: number;
  height?: number;
  fullPage?: boolean;
  caption?: string;
}

/** One capture: its evidence id and the PNG, which the tool hands back to the agent as image content. */
export interface CaptureResult {
  id: string;
  png: Buffer;
  width: number;
  height: number;
  caption: string;
}

/**
 * Implemented in main (`services/page-capture.ts`): screenshots of the agent's local dev server
 * (ADR 0041). Desktop only: in web mode there is no backend and `capture_page` is not listed.
 */
export interface CaptureBackend {
  /**
   * Render the page in a hidden, sandboxed window and store the PNG under the agent's folder. Main
   * checks the URL again, the per-turn limit and the size; throws with a reason the agent can act on.
   * None on a web server: `capture_page` and `evidence` are then not offered, whatever else this backend can do.
   */
  capture?(ctx: ArtifactContext, input: CaptureInput, signal?: AbortSignal): Promise<CaptureResult>;
  /**
   * The evidence of a review, checked: every id must be a capture of this agent (else it throws and
   * names the unknown ids). An empty caption takes the one given at capture time.
   */
  checkEvidence(ctx: ArtifactContext, evidence: ReadonlyArray<{ id: string; caption?: string }>): Promise<ReviewEvidence[]>;
  /** The server refused a capture before main saw it (not a loopback URL): telemetry only. */
  refused?(ctx: ArtifactContext): void;
  /**
   * `artifact_capture` (ADR 0041, amendment 2026-12-08): true when this agent is the artifact agent of a
   * design (main knows from the agent's spec). Without it, or false, the tool is not offered.
   */
  ownsDesign?(ctx: ArtifactContext): boolean;
  /**
   * Render a page of the agent's own design and store the PNG like a `capture_page` capture. Main finds
   * the artifact from `ctx.agentId` alone and builds the URL; the agent gives only a file path. Throws
   * with a reason the agent can act on (not its design's page, the per-turn limit, a failed render).
   */
  captureArtifact?(ctx: ArtifactContext, input: ArtifactCaptureInput, signal?: AbortSignal): Promise<CaptureResult>;
  /** The server refused an `artifact_capture` before main saw it (not a safe page path): telemetry only. */
  refusedArtifact?(ctx: ArtifactContext): void;
  /**
   * `web_capture` (ADR 0062): true when this agent is a research agent (ADR 0056) and main can open public
   * pages (the desktop, or a web server with a sandboxed Chromium). Without it, or false, the tool is not offered and a call is refused.
   */
  research?(ctx: ArtifactContext): boolean;
  /**
   * Open a public https page in the research window and store the PNG like a `capture_page` capture. Main
   * checks the URL again (`publicPageUrl`), that the agent is a research agent and the per-turn limit;
   * throws with a reason the agent can act on.
   */
  captureWeb?(ctx: ArtifactContext, input: WebCaptureInput, signal?: AbortSignal): Promise<WebCaptureResult>;
  /**
   * Who made this `web_capture` call, from its tool_use id (`ToolUseOrigins.originOf`). Only a subagent's call goes
   * through: the lead has the Vault and a shell, so it gets no raw page. Without it every call counts as `unknown`.
   */
  webCaller?(ctx: ArtifactContext, toolUseId: string | undefined): Promise<'lead' | 'subagent' | 'unknown'>;
  /** The server refused a `web_capture` before main saw it (not a subagent's call, not a public https URL): telemetry only. */
  refusedWeb?(ctx: ArtifactContext): void;
}

/** What a research agent gives `web_capture`, after the server checked the URL is a public https page. */
export interface WebCaptureInput {
  url: string;
  width?: number;
  height?: number;
  fullPage?: boolean;
}

/** One `web_capture`: the image and what the page showed, cut to WEB_CAPTURE_LIMITS by main. */
export interface WebCaptureResult extends CaptureResult {
  page: {
    url: string;
    title: string;
    text: string;
    textCut: number;
    links: Array<{ text: string; href: string }>;
    linksCut: number;
  };
}

/** What an agent gives `artifact_capture`: a page of its own design (no URL, no artifact id). */
export interface ArtifactCaptureInput {
  /** A file path of the design's current version; the entry when left out. */
  page?: string;
  width?: number;
  height?: number;
  fullPage?: boolean;
}

/**
 * What `video_export_finish` saved: take `take` (from 1) in its folder `path`, with `scenes` (how many, from a valid
 * `video/scenes.json`) or `scenesProblem` (why it has none); or the failure was recorded.
 */
export type VideoExportFinishResult = { saved: true; take: number; path: string; scenes?: number; scenesProblem?: string } | { saved: false };

/**
 * Implemented in main (the video export service, ADR 0052): a video export agent hands back each render as a
 * numbered take. Main checks the caller is the session it started for that design, and copies the take out.
 */
export interface VideoExportBackend {
  /**
   * The design a video export agent makes a video of: set only for an agent the video export service started,
   * while it is on the Wall (not archived). Such an agent reads the design and never writes it.
   */
  artifactOf(agentId: string): string | undefined;
  /**
   * Save the take (`ok`: `video/out/video.mp4` is rendered) as the next numbered take, or record why it failed.
   * Throws with a reason the agent can act on (no video file, too large, too many takes). Without it the tool
   * is not offered.
   */
  finish?(ctx: ArtifactContext, id: string, result: VideoExportFinish): Promise<VideoExportFinishResult>;
}

/** What a research agent gives `research_handoff` (ADR 0056, research.md › Hand-over by the agent). */
export interface ResearchHandoffRequest {
  to: ResearchHandoffTo;
  /** What to make from the record, self-contained (the agent that does it sees nothing of the research chat). */
  brief: string;
  /** A design's or doc's title; else main makes one from the record's. */
  title?: string;
  /** Cards only: the board; else the record's `research.from` board, else the project's most recently changed one. */
  boardId?: string;
  /** A doc only: which doc; `spec` when left out. */
  docType?: ResearchDocType;
}

/** What main resolved and the person saw in the prompt: the board's title, or the new design's or doc's. */
export interface ResearchHandoffApproval {
  title: string;
  /** Cards: the board the planning agent will plan on. */
  boardId?: string;
}

/** A hand-over that started: the board, design or doc, its agent, and where the work continues. */
export interface ResearchHandoffResult {
  to: ResearchHandoffTo;
  artifactId: string;
  agentId: string;
  title: string;
  next: string;
}

/**
 * Implemented in main (`ResearchService`): the flow of `agents_start` (ADR 0027). `check` resolves and checks
 * everything without creating or starting anything, and throws with the reason for the agent; then oIDE asks the
 * person; then `start` (after Allow) or `release` (Deny, or the prompt went away).
 */
export interface ResearchHandoffBackend {
  check(ctx: ArtifactContext, request: ResearchHandoffRequest): Promise<ResearchHandoffApproval>;
  release(ctx: ArtifactContext, request: ResearchHandoffRequest, outcome: 'denied' | 'abandoned'): void;
  start(ctx: ArtifactContext, request: ResearchHandoffRequest, approved: ResearchHandoffApproval): Promise<ResearchHandoffResult>;
}

/** Implemented in main (research mode, ADR 0056): which agents are research agents. */
export interface ResearchBackend {
  /** True for an agent started as the research agent of a research record (`AgentSpec.purpose: 'research'`). */
  isResearch(agentId: string): boolean;
  /** `research_handoff`: offered to research agents only when given. */
  handoff?: ResearchHandoffBackend;
}

/**
 * Implemented in main (`services/ui-open.ts`): the orchestrator (ADR 0059) moves the window for the person. Only
 * the orchestrator agent is offered `ui_open`; main checks the ids and finds the window.
 */
export interface OrchestratorBackend {
  /** True for the orchestrator agent (`AgentSpec.kind: 'orchestrator'`), and only then is `ui_open` offered. */
  isOrchestrator(agentId: string): boolean;
  /** Open what `input` names in the window the user used last; refused with a reason when an id is unknown or no window is open. */
  uiOpen(ctx: ArtifactContext, input: UiOpenInput): UiOpenResult | Promise<UiOpenResult>;
  /** `set_presentation`: drive or background for the rest of the person's request. Without it the tool is not offered. */
  setPresentation?(ctx: ArtifactContext, mode: OrchestratorPresentation): void | Promise<void>;
  /**
   * `prompts_list` (voice approvals): every pending permission prompt and question of the other agents. Without it
   * (and `answerPrompt`) the prompt tools are not offered.
   */
  listPrompts?(ctx: ArtifactContext): ListedPrompt[];
  /**
   * `prompt_answer`: `deny` at once; `allow` and `always` only after the countdown the person can cancel (main's
   * `PromptApprovals`). Throws with a reason the orchestrator can act on (unknown id, missing answers).
   */
  answerPrompt?(ctx: ArtifactContext, input: PromptAnswerInput, signal?: AbortSignal): Promise<{ outcome: PromptAnswerOutcome }>;
  /**
   * `cards_approve` (ADR 0037 amendment 2026-12-22): approve board cards for the person, as they read at
   * `input.version`, after one countdown (main's `OrchestratorCardApprovals`). Throws with a reason the orchestrator
   * can act on (a turn the person did not start, no queue column). Without it the tool is not offered.
   */
  approveCards?(ctx: ArtifactContext, input: CardsApproveInput, signal?: AbortSignal): Promise<CardsApproveAnswer>;
  /**
   * `say` (voice out, ADR 0061): queue a short spoken line behind the ones before it. Answers whether it will be
   * spoken, and why not (no voice picked, a cloud voice, the voice model not downloaded, notifications paused). Without it `say` is not offered.
   */
  say?(ctx: ArtifactContext, input: SayInput): Promise<{ spoken: boolean; reason?: string }>;
}

/** One other live branch agent of the caller's project, as `peers` shows it (ADR 0049). */
export interface PeerInfo {
  agentId: string;
  title: string;
  /** The title of its linked board card, when it has one. */
  cardTitle?: string;
  /** Its status on the Wall (running, ready-for-review, …). */
  status: string;
  /**
   * Its changed files against its base, uncommitted edits included: the ones the caller changes too
   * first (`overlap`), then the rest, at most PEERS_LIMITS.files.
   */
  files: Array<{ path: string; overlap: boolean }>;
  /** How many files it changes in all (more than `files.length` when the list was cut). */
  total: number;
  /** How many of all its files the caller changes too. */
  overlapping: number;
}

/**
 * Implemented in main (`services/peers.ts`): agents see what the other agents of their project are
 * changing (ADR 0049). Read-only and cheap: changed file paths only, never diff contents, never
 * another project. The notes live in the server, in memory, per agent.
 */
export interface PeersBackend {
  /** True when the tool is offered to this agent: an ordinary agent in its own worktree. */
  available(ctx: ArtifactContext): boolean;
  /** The other live branch agents of the caller's project. `noted`: the caller gave a note (telemetry). */
  list(ctx: ArtifactContext, opts: { noted: boolean }): Promise<PeerInfo[]>;
}

/** What `message_agent` answers: delivered now, held for an idle peer, or refused with one sentence. */
export type AgentMessageResult = { ok: true; delivered: 'now' | 'held'; to: { agentId: string; title: string } } | { ok: false; message: string };

/**
 * Implemented in main (`services/agent-message.ts`, next to the peer service): one agent sends a short note
 * to a live branch agent of its own project (ADR 0049 amendment 2026-12-09). Main checks the target, the
 * length and the caps, and refuses with one sentence; the note is data for the target, never an answer to a
 * permission, a mode change or text in the person's input box.
 */
export interface AgentMessagesBackend {
  /** True when the tool is offered to this agent: a branch agent of a trusted project. */
  available(ctx: ArtifactContext): boolean;
  send(ctx: ArtifactContext, input: { agentId: string; text: string }): AgentMessageResult | Promise<AgentMessageResult>;
}

/** What `artifact_agent_start` gives main: the artifact, the person's first message, and the Agent panel's choices. */
export interface OrchestratorArtifactStart {
  artifactId: string;
  text: string;
  mode?: 'default' | 'acceptEdits' | 'plan' | 'auto';
  /** A model alias or id for the conversation's lead; else the project's default, as the Agent panel. */
  model?: string;
}

/** One message of an agent's conversation, as `agent_read` hands it back: from the person, the agent, or oIDE. */
export interface OrchestratorReadMessage {
  from: 'person' | 'agent' | 'oide';
  text: string;
}

/**
 * A background command a `waiting-on-job` agent waits on (`agent_read`, `agents_list`; at most
 * ORCHESTRATOR_AGENT_LIMITS.commands). The label is the agent's own text, cut by main: data, not instructions.
 */
export interface OrchestratorRunningCommand {
  label: string;
  /** ISO 8601. */
  startedAt: string;
}

/** An agent as `agent_read` shows it to the orchestrator. Main gives the newest `last` messages, oldest first. */
export interface OrchestratorAgentView {
  agentId: string;
  title: string;
  /** Its status on the Wall (running, has-question, turn-ended, waiting-on-job: still busy with a background command, asks nothing, needs-permission, ready-for-review, …). */
  status: string;
  /** What it is: the agent of an artifact (its id), a branch agent, or something else oIDE runs. */
  kind: 'artifact' | 'branch' | 'other';
  artifactId?: string;
  /** The permission prompt it waits on, in one line: the person answers it, never the orchestrator. */
  pendingPermission?: string;
  /** Its submit_for_review summary, when it submitted. */
  review?: string;
  /** Only while `waiting-on-job`: the commands it waits on. */
  runningCommands?: OrchestratorRunningCommand[];
  messages: OrchestratorReadMessage[];
}

/** What `agent_send` did: delivered mid-turn, woke an idle agent, or queued it behind Max running. */
export interface OrchestratorSendResult {
  agentId: string;
  title: string;
  /** `now`: it was working and reads it in this turn; `woken`: it starts a turn on it; `queued`: it waits for a slot or a launch. */
  delivered: 'now' | 'woken' | 'queued';
}

/** One agent or board the orchestrator follows for the person (`work_follow`). The title is data. */
export type OrchestratorFollowed = { agentId: string; title: string } | { boardId: string; title: string };

/** What `work_follow` answers: everything followed now, and what the person should know about it (a setting, a followed board). */
export interface OrchestratorFollowResult {
  following: OrchestratorFollowed[];
  note?: string;
}

/**
 * Implemented in main (`services/orchestrator-agents.ts`): the orchestrator (ADR 0059) starts artifact agents and
 * writes to any live agent as the person. Only an orchestrator agent is offered the tools; main checks it again on
 * every call and throws with a sentence the orchestrator can say.
 */
export interface OrchestratorAgentsBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then are the tools offered and run. */
  isOrchestrator(agentId: string): boolean;
  /** Open a conversation on the artifact as the person would from its Agent panel (the same cap and account rules). */
  startArtifactAgent(ctx: ArtifactContext, input: OrchestratorArtifactStart): Promise<{ agentId: string; title: string; status: string }>;
  /** Send `text` to a live agent as the person's own message (never an `oide-notice`): an idle agent wakes. */
  send(ctx: ArtifactContext, input: { agentId: string; text: string }): OrchestratorSendResult | Promise<OrchestratorSendResult>;
  /** The agent's status and its last `last` messages; the server caps the text it hands back. */
  read(ctx: ArtifactContext, input: { agentId: string; last: number }): OrchestratorAgentView | Promise<OrchestratorAgentView>;
  /** Tell the orchestrator every event of one agent, or of every agent on one board, or stop. Exactly one of the ids. */
  follow(ctx: ArtifactContext, input: { agentId?: string; boardId?: string; on: boolean }): OrchestratorFollowResult | Promise<OrchestratorFollowResult>;
}

/**
 * Implemented in main (`services/orchestrator-commands.ts`): parity with the person (ADR 0059). `oide_commands` lists
 * the IPC `Commands` registry; `oide_invoke` runs one command through the same router the window uses, after the
 * countdown for a command in `CONFIRM_COMMANDS`. Only the orchestrator is offered the tools; main checks it again.
 */
export interface OrchestratorCommandsBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then are the tools offered and run. */
  isOrchestrator(agentId: string): boolean;
  /** The areas and their command names, or the matching commands with description and input schema. */
  list(ctx: ArtifactContext, input: OideCommandsInput): CommandListing | Promise<CommandListing>;
  /** The router's own answer (`{ ok, value }` or `{ ok: false, error }`); refusals and a cancelled countdown are `ok: false`. */
  invoke(ctx: ArtifactContext, input: OideInvokeInput, signal?: AbortSignal): Promise<IpcResult<unknown>>;
}

/**
 * Implemented in main (`services/orchestrator-guide.ts`): the orchestrator's knowledge (ADR 0059). `oide_guide` reads the
 * bundled feature map and user guide; `project_status` reads one project's live state through the window's own
 * commands. Only the orchestrator is offered the tools; main checks it again.
 */
export interface OrchestratorGuideBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then are the tools offered and run. */
  isOrchestrator(agentId: string): boolean;
  /** The feature index, one feature file, or the sections matching a search. */
  guide(ctx: ArtifactContext, input: OideGuideInput): unknown;
  /** The projects open in oIDE and one project's live state. */
  projectStatus(ctx: ArtifactContext, input: ProjectStatusInput): Promise<ProjectStatusAnswer>;
}

/**
 * Implemented in main (`services/orchestrator-plans.ts`): the orchestrator's plans (ADR 0059). `plan_update` keeps the
 * plan it proposed (the panel's stepper); `plans_list` reads them back, open steps checked against `project_status`.
 */
export interface OrchestratorPlansBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then are the tools offered and run. */
  isOrchestrator(agentId: string): boolean;
  /** A new plan, a re-plan or a step's progress; main's answer. */
  update(ctx: ArtifactContext, input: PlanUpdateInput): Promise<unknown>;
  /** The kept plans, newest first (resume). */
  listForOrchestrator(ctx: ArtifactContext): Promise<unknown>;
}

/**
 * Implemented in main (`services/orchestrator-thread.ts`): earlier parts of the orchestrator's thread, over every
 * orchestrator agent of this computer. Read-only.
 */
export interface OrchestratorThreadBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then are the tools offered and run. */
  isOrchestrator(agentId: string): boolean;
  search(ctx: ArtifactContext, input: ThreadSearchInput): Promise<ThreadSearchAnswer>;
  read(ctx: ArtifactContext, input: ThreadReadInput): Promise<ThreadReadAnswer>;
}

/**
 * Implemented in main (`services/orchestrator-wishes.ts`): what the person asked the orchestrator to hold from now on.
 * Main refuses it in a turn the person did not start.
 */
export interface OrchestratorWishesBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then is the tool offered and run. */
  isOrchestrator(agentId: string): boolean;
  keep(ctx: ArtifactContext, input: WishKeepInput): WishKeepAnswer | Promise<WishKeepAnswer>;
}

/**
 * Implemented in main (`services/orchestrator-topics.ts`): which topic the person is on, and which parts of the thread
 * belong to each. Main refuses it in a turn the person did not start.
 */
export interface OrchestratorTopicsBackend {
  /** True for a live agent with `AgentSpec.kind: 'orchestrator'`: only then is the tool offered and run. */
  isOrchestrator(agentId: string): boolean;
  set(ctx: ArtifactContext, input: TopicSetInput): TopicSetAnswer | Promise<TopicSetAnswer>;
}

/** What `vault_list` shows of an entry (ADR 0068): never a value. */
export type VaultListedEntry = Pick<VaultEntrySummary, 'id' | 'name' | 'note' | 'kind' | 'hosts' | 'commands'>;
export type VaultListing = { locked: true } | { locked: false; entries: VaultListedEntry[] };

/**
 * How a `vault_ask` ended. `gone`: the entry was removed meanwhile. `dropped`: the CLI gave the call up; its request stays
 * open. `no-answer`: nobody answered within `VAULT_ANSWER_WAIT_MS`, and the request stays open too; without `name` the Vault
 * is still locked.
 */
export type VaultAskOutcome =
  | { outcome: 'allowed'; how: 'once' | 'session' | 'always'; name: string; kind: VaultEntryKind; use: VaultUse; /** An SSH server that is not in the person's `known_hosts`: `ssh` may not know it either. */ newHost?: { fingerprints: string[] } }
  | { outcome: 'denied' | 'gone'; name: string }
  | { outcome: 'no-answer'; name?: string }
  | { outcome: 'dropped' };

/**
 * How a `vault_fetch` ended. Everything the service sent has the credential removed. `bytes` is missing when the body is
 * larger than what is read. `code`: of a connection that failed, such as ECONNREFUSED.
 */
export type VaultFetchOutcome =
  | { outcome: 'answered'; status: number; headers: Array<[string, string]>; cookiesLeftOut: boolean; body: { text: string } | { type: string; bytes?: number; why: 'not-text' | 'too-large' } }
  | { outcome: 'stopped'; why: VaultUseStopped | VaultFetchFailed; code?: string }
  | Exclude<VaultAskOutcome, { outcome: 'allowed' }>;

/** `toolUseId`: the CLI's id of the call, as for `updateBoard`: main refuses the calls of a planning agent's subagents. */
export interface VaultCall {
  toolUseId?: string;
}

/**
 * Implemented in main (`services/vault/ask.ts`, `fetch.ts`): agents see the Vault's entries and ask the person to use one
 * (ADR 0068). Who asks is `ctx.agentId`, from the endpoint that was called; main knows the rest about that agent.
 */
export interface VaultBackend {
  /** True when the tools are offered to this agent: there is a Vault, and the agent may use it (`mayUseVault`). */
  available(ctx: ArtifactContext): boolean;
  list(ctx: ArtifactContext, call?: VaultCall): VaultListing | Promise<VaultListing>;
  /** Waits for the person, in every permission mode, for `VAULT_ANSWER_WAIT_MS` at most. `signal`: the CLI dropped the call. */
  ask(ctx: ArtifactContext, input: { entry: string; use: VaultUse; reason: string }, signal?: AbortSignal, call?: VaultCall): Promise<VaultAskOutcome>;
  /** Sends one web request with the credential added, after the person allowed it. Throws, with the reason, for one it never sends. */
  fetch(ctx: ArtifactContext, input: VaultFetchInput, signal?: AbortSignal, call?: VaultCall): Promise<VaultFetchOutcome>;
}

/** One stream of a command's output, without the secret. `cut`: only its end is here. */
export interface VaultRunOutput {
  text: string;
  cut: boolean;
}

/** `code` is missing when a signal ended the command. The other outcomes are those of asking: it did not run. */
export type VaultRunOutcome =
  | { outcome: 'ran'; command: string; code?: number; stopped?: VaultUseStopped; stdout: VaultRunOutput; stderr: VaultRunOutput }
  | Exclude<VaultAskOutcome, { outcome: 'allowed' }>;

/** Implemented in main (`services/vault/run.ts`): runs one command with a secret, once the person allows it. Offered to whom `VaultBackend` is. */
export interface VaultRunBackend {
  run(ctx: ArtifactContext, input: { entry: string; program: string; args: string[]; secretIn: VaultSecretIn; reason: string }, signal?: AbortSignal, call?: VaultCall): Promise<VaultRunOutcome>;
}

/** `signed`: oIDE signed the login. Without it the command can only have run on a server that asks for none. */
export type VaultSshOutcome = (Extract<VaultRunOutcome, { outcome: 'ran' }> & { signed: boolean }) | Exclude<VaultRunOutcome, { outcome: 'ran' }>;

/** Implemented in main (`services/vault/ssh-run.ts`): one command on a server, for an agent without a shell. */
export interface VaultSshBackend {
  /** True for a board's planning agent that is offered the Vault. */
  available(ctx: ArtifactContext): boolean;
  /** Throws, before anyone is asked, for a user or host that is none. */
  run(ctx: ArtifactContext, input: VaultSshInput, signal?: AbortSignal, call?: VaultCall): Promise<VaultSshOutcome>;
}

export interface OideMcpServerOptions {
  /** `<app-data>`; mcp.json files go to `<app-data>/agents/<id>/mcp.json`. */
  appDataDir: string;
  artifacts?: ArtifactsBackend;
  agents?: AgentsBackend;
  /** Reviewer agents (ADR 0034): `review_diff` and `submit_verdict`, listed only for them. */
  reviews?: ReviewsBackend;
  /** Screenshots of the agent's dev server (ADR 0041): `capture_page`, and `evidence` on submit_for_review. Desktop only, but for `web_capture` (ADR 0062). */
  capture?: CaptureBackend;
  /** The web pages a research agent's subagents read word for word (ADR 0072): `web_read`. Desktop and web mode. */
  webRead?: WebReadBackend;
  /** What the other agents of the caller's project are changing (ADR 0049): `peers`. */
  peers?: PeersBackend;
  /** A short note to a peer of the same project (ADR 0049 amendment 2026-12-09): `message_agent`. */
  messages?: AgentMessagesBackend;
  /** The Vault (ADR 0068): `vault_list`, `vault_ask` and `vault_fetch`. */
  vault?: VaultBackend;
  /** Commands with a secret (ADR 0068): `vault_run`. */
  vaultRun?: VaultRunBackend;
  /** Commands on a server for planning agents (ADR 0068): `vault_ssh`. */
  vaultSsh?: VaultSshBackend;
  /** Video export sessions (ADR 0052): `video_export_finish`, and the read-only rules of such an agent. */
  videoExport?: VideoExportBackend;
  /** Research agents (ADR 0056): their short tool list, and the refusal of everything else oIDE offers. */
  research?: ResearchBackend;
  /** The orchestrator's agent tools (ADR 0059): `artifact_agent_start`, `agent_send`, `agent_read`, `work_follow`; orchestrator only. */
  orchestratorAgents?: OrchestratorAgentsBackend;
  /** Parity with the person (ADR 0059): `oide_commands` and `oide_invoke`; orchestrator only. */
  orchestratorCommands?: OrchestratorCommandsBackend;
  /** The orchestrator's knowledge (ADR 0059): `oide_guide` and `project_status`; orchestrator only. */
  orchestratorGuide?: OrchestratorGuideBackend;
  /** The orchestrator's plans (ADR 0059): `plan_update` and `plans_list`; orchestrator only. */
  orchestratorPlans?: OrchestratorPlansBackend;
  /** Earlier parts of the orchestrator's thread (ADR 0059): `thread_search` and `thread_read`; orchestrator only. */
  orchestratorThread?: OrchestratorThreadBackend;
  /** The person's standing wishes (ADR 0059): `wish_keep`; orchestrator only. */
  orchestratorWishes?: OrchestratorWishesBackend;
  /** The person's topics (ADR 0066): `topic_set`; orchestrator only. */
  orchestratorTopics?: OrchestratorTopicsBackend;
  /** The orchestrator (ADR 0059): `ui_open`, offered only to the orchestrator agent. */
  orchestrator?: OrchestratorBackend;
  /** Longest tool answer to the orchestrator, in characters (tests: `Infinity` cuts nothing). Default `ORCHESTRATOR_RESULT_MAX`. */
  orchestratorResultMax?: number;
  onArtifactUse?: (use: ArtifactUse) => void;
  /** Optional: deny a prompt nobody answered after this long. Default: wait for the user. */
  permissionTimeoutMs?: number;
  /** Port to bind on 127.0.0.1. Default 0 (random). */
  port?: number;
  log?: (message: string, detail?: unknown) => void;
  /**
   * Absolute path of a Node binary for the stdio launcher (SEC-11). Without one, secret-bearing
   * custom stdio servers fall back to env placeholders in the agent's own env.
   */
  nodeBinary?: string;
  /** Most permission prompts one agent may have open at once; more are denied at once (SEC-16). Default 5. */
  maxPendingPerAgent?: number;
}

export interface RegisterOptions {
  projectId?: string;
  /**
   * Values for the `${VAR}` placeholders of the extra servers (custom server secrets). Servers that
   * use them are started through the launcher when a Node binary is known, so the values never
   * enter the agent's env; any value no launched server consumed is returned in `env`.
   */
  secretEnv?: Record<string, string>;
}

export interface RegisteredAgent {
  agentId: string;
  url: string;
  /**
   * Per-agent secret, sent by the CLI as the `X-Oide-Secret` header. mcp.json holds only a
   * `${OIDE_MCP_HANDSHAKE}` placeholder; the value travels in this agent's env (SEC-16). Not a Claude credential.
   */
  secret: string;
  mcpConfigPath: string;
  /**
   * Env the agent's `claude` process must carry: its own secret (expanded by the CLI into the
   * mcp.json header placeholder), header values of other http servers, leftover secret values.
   */
  env: Record<string, string>;
  /**
   * The same servers for an ACP agent (Antigravity), sent over the agent's stdin in `session/new`:
   * placeholders are filled in from `env`, so no secret is written to disk or put in the agent's env.
   */
  acpServers: AcpMcpServer[];
}
