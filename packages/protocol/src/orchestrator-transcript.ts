/**
 * The orchestrator panel's transcript (ADR 0059, wiki orchestrator.md › The top bar button), read from its agent's own
 * events: the person's lines (voice or typed), its replies, and each oIDE action it took as one short line
 * ("Created design *Landing page*", "Moved *Fix header* to Approved") with what it touched, opened as `ui_open` would.
 * A step that failed reads "Could not move *Fix header* to Approved", with why and where to fix it.
 *
 * Only oIDE's MCP tools make action lines, and only those that change or show something (reads such as `board_read`,
 * `oide_commands` or `artifacts.list` are left out). Lines oIDE wrote itself (its hello, the restart note, what changed
 * since its last message, the routine events kept for it, the handover note, notices) and the CLI's own line about
 * an interruption (`CLI_INTERRUPT_NOTE`) are not the person's and are left out too, and so is a reply that is only the quiet reply (`ORCHESTRATOR_QUIET_REPLY`).
 * The events can be those of several orchestrator agents, one after the other.
 *
 * Shared by the panel (renderer) and `thread_search` / `thread_read` (main, orchestrator-thread.ts), so both show the
 * same lines.
 */
import { lineSettingsChangeText, LINE_NODE_TITLES } from './autopilot-line.js';
import { CLI_INTERRUPT_NOTE, permissionExpiredText, type AgentEvent } from './events.js';
import { CARDS_APPROVE_TOOL, CardsApproveAnswer } from './orchestrator-approvals.js';
import { ORCHESTRATOR_THREAD_TOOLS } from './orchestrator-thread.js';
import { TOPIC_SET_TOOL } from './orchestrator-topics.js';
import { WISH_KEEP_TOOL } from './orchestrator-wishes.js';
import { settingsPlaceOf } from './orchestrator-drive.js';
import { isOrchestratorQuietReply, ORCHESTRATOR_HELLO, ORCHESTRATOR_RESTART_NOTE, ORCHESTRATOR_RESULT_TOOL, withoutOrchestratorChanges } from './orchestrator.js';
import { autopilotRequestOf, UiOpenInput, type UiOpenRequest } from './ui-open.js';

/** `key` is unique across agents; `at` is when (the line's first event), for the day separators. */
export type TranscriptLine =
  | { key: string; at: number; kind: 'person'; text: string }
  | { key: string; at: number; kind: 'reply'; text: string }
  /** A permission prompt of its own that expired unanswered; it stands in for the line of the call that asked. */
  | { key: string; at: number; kind: 'expired'; text: string }
  | {
      key: string;
      at: number;
      kind: 'action';
      /** "Created design", "Moved", "Opened". */
      verb: string;
      /** What it touched, shown in italics ("Landing page"). */
      name?: string;
      /** After the name ("to Approved"). */
      rest?: string;
      /** Where a click goes (routed like `ui_open`); none for a line with nothing to show. On a failed line: where to fix it (`failedOpen`). */
      open?: UiOpenRequest;
      /** A failed line's reason, from the error in its result: one line of plain text, at most `ACTION_REASON_MAX`. */
      reason?: string;
      state: 'pending' | 'done' | 'failed';
    };

type ActionLine = Extract<TranscriptLine, { kind: 'action' }>;
/** The verb of an action line: its first word is one `askedVerb` can turn into what was asked. */
type ActionVerb = keyof typeof ASKED_VERBS | `${keyof typeof ASKED_VERBS} ${string}`;
type Described = (Omit<ActionLine, 'key' | 'at' | 'state' | 'reason' | 'verb'> & { verb: ActionVerb }) | null;

/** Longest `reason` of a failed line. */
export const ACTION_REASON_MAX = 300;

/** oIDE's MCP tools that only read: no line. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  'oide_commands',
  'oide_guide',
  'project_status',
  // The plan is shown by the panel's stepper, not as a line.
  'plan_update',
  'plans_list',
  'artifacts_list',
  'artifacts_read',
  'board_read',
  'agents_list',
  'agent_read',
  'prompts_list',
  'peers',
  // Looking up earlier parts of this same thread.
  ORCHESTRATOR_THREAD_TOOLS.search,
  ORCHESTRATOR_THREAD_TOOLS.read,
  // The person never hears of topics.
  TOPIC_SET_TOOL,
  // A part of an answer that came cut.
  ORCHESTRATOR_RESULT_TOOL,
]);

/** A command whose last word reads only (`artifacts.list`, `agents.events`, `orchestrator.status`). */
const READ_COMMAND = /\.(list|get|status|read|search|events|find|preview|summary|info)[A-Z]?[A-Za-z]*$/;

const SCREEN_NAMES: Record<string, string> = {
  wall: 'the Agents screen',
  spawn: 'Spawn',
  'source-control': 'Source control',
  vault: 'the Vault',
  autopilot: 'Autopilot',
  files: 'Files',
  artifacts: 'Artifacts',
  marketplace: 'Marketplace',
  settings: 'Settings',
  usage: 'Usage',
};

/** The tool's oIDE name, or undefined for a tool that is not oIDE's (the CLI's own Read, Bash, …). */
function oideToolName(name: string): string | undefined {
  const m = /^mcp__oide__(.+)$/.exec(name) ?? /^mcp_oide_(.+)$/.exec(name);
  return m?.[1];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Every `{ id, title }` pair in a tool's input or result, so later lines can name what an id is. */
function collectTitles(v: unknown, into: Map<string, string>, depth = 0): void {
  if (depth > 6 || !v || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const x of v) collectTitles(x, into, depth + 1);
    return;
  }
  const o = v as Record<string, unknown>;
  const id = str(o.id) ?? str(o.cardId) ?? str(o.agentId);
  const title = str(o.title);
  if (id && title) into.set(id, title);
  for (const x of Object.values(o)) if (x && typeof x === 'object') collectTitles(x, into, depth + 1);
}

/** The person's words, without what oIDE put around them. */
function personText(e: Extract<AgentEvent, { type: 'user-text' }>): string | undefined {
  if (e.origin === 'oide' || e.notice || CLI_INTERRUPT_NOTE.test(e.text)) return undefined;
  let text = e.text;
  if (text.startsWith(ORCHESTRATOR_RESTART_NOTE)) text = text.slice(ORCHESTRATOR_RESTART_NOTE.length);
  // The restart note comes first, then the handover note, what changed and the routine events kept for this message.
  text = withoutOrchestratorChanges(text.trimStart()).trim();
  return text && text !== ORCHESTRATOR_HELLO ? text : undefined;
}

function uiOpenLine(input: unknown, titles: Map<string, string>): Described {
  const r = UiOpenInput.safeParse(input);
  if (!r.success) return { kind: 'action', verb: 'Opened something' };
  const t = r.data;
  switch (t.target) {
    case 'screen':
      return { kind: 'action', verb: 'Opened', name: SCREEN_NAMES[t.id] ?? t.id, open: { to: 'screen', screen: t.id } };
    case 'artifact':
      return { kind: 'action', verb: 'Opened', name: titles.get(t.id) ?? 'an artifact', open: { to: 'artifact', artifactId: t.id } };
    case 'card':
      return { kind: 'action', verb: 'Opened', name: titles.get(t.id) ?? 'a card', open: { to: 'artifact', artifactId: t.boardId, cardId: t.id } };
    case 'agent':
      return { kind: 'action', verb: 'Opened', name: titles.get(t.id) ?? 'an agent', open: { to: 'agent', agentId: t.id } };
    case 'settings':
      return {
        kind: 'action',
        verb: 'Opened',
        name: 'Settings',
        open: { to: 'settings', ...(t.section ? { section: t.section } : {}), ...(t.anchor ? { anchor: t.anchor } : {}), ...(t.projectId ? { projectId: t.projectId } : {}) },
      };
    case 'autopilot': {
      const open = autopilotRequestOf(t);
      if (t.runId) return { kind: 'action', verb: 'Opened', name: titles.get(t.runId) ?? 'a run', rest: 'on the Autopilot line', open };
      const stage = t.node ? LINE_NODE_TITLES[t.node] : t.edge ? 'Send back' : undefined;
      return stage ? { kind: 'action', verb: 'Opened', name: stage, rest: 'on the Autopilot line', open } : { kind: 'action', verb: 'Opened', name: 'the Autopilot line', open };
    }
    case 'readiness':
      return { kind: 'action', verb: 'Opened', name: 'Autopilot readiness', ...(titles.has(t.id) ? { rest: `of ${titles.get(t.id)}` } : {}), open: { to: 'artifact', artifactId: t.id, readiness: true } };
  }
}

function boardLine(input: unknown, result: unknown, titles: Map<string, string>): Described {
  const i = obj(input);
  const boardId = str(i?.id);
  const ops = Array.isArray(i?.ops) ? (i.ops as unknown[]).map(obj).filter((o): o is Record<string, unknown> => !!o) : [];
  const results = Array.isArray(obj(result)?.results) ? (obj(result)!.results as unknown[]).map(obj) : [];
  const board = boardId ? titles.get(boardId) : undefined;
  const openBoard: UiOpenRequest | undefined = boardId ? { to: 'artifact', artifactId: boardId } : undefined;
  if (ops.length === 1 && boardId) {
    const op = ops[0]!;
    const cardId = str(op.cardId) ?? str(results[0]?.cardId);
    const card = (cardId && titles.get(cardId)) ?? str(op.title);
    const openCard: UiOpenRequest | undefined = cardId ? { to: 'artifact', artifactId: boardId, cardId } : openBoard;
    const column = str(op.column);
    switch (op.op) {
      case 'add_card':
        return { kind: 'action', verb: 'Added', name: card ?? 'a card', ...(column ? { rest: `to ${column}` } : {}), ...(openCard ? { open: openCard } : {}) };
      case 'move_card':
        return { kind: 'action', verb: 'Moved', name: card ?? 'a card', ...(column ? { rest: `to ${column}` } : {}), ...(openCard ? { open: openCard } : {}) };
      case 'update_card':
        return { kind: 'action', verb: 'Changed', name: card ?? 'a card', ...(openCard ? { open: openCard } : {}) };
      case 'add_comment':
        return { kind: 'action', verb: 'Commented on', name: card ?? 'a card', ...(openCard ? { open: openCard } : {}) };
      case 'delete_card':
        return { kind: 'action', verb: 'Deleted', name: card ?? 'a card', ...(board ? { rest: `from ${board}` } : {}), ...(openBoard ? { open: openBoard } : {}) };
    }
  }
  const n = Math.max(1, ops.length);
  return { kind: 'action', verb: n === 1 ? 'Changed' : `Made ${n} changes to`, name: board ?? 'a board', ...(openBoard ? { open: openBoard } : {}) };
}

function invokeLine(input: unknown, result: unknown, titles: Map<string, string>): Described {
  const i = obj(input);
  const command = str(i?.command);
  if (!command || READ_COMMAND.test(command)) return null;
  const args = obj(i?.input);
  const id = str(args?.id);
  const agentId = str(args?.agentId);
  // The same line as board_update: "Moved *Fix header* to Approved".
  if (command === 'artifacts.boardApply') return boardLine(args, result, titles);
  if (command === 'artifacts.boardApprove' && id) {
    const cardId = str(args?.cardId);
    return { kind: 'action', verb: 'Approved', name: (cardId && titles.get(cardId)) ?? 'a card', open: { to: 'artifact', artifactId: id, ...(cardId ? { cardId } : {}) } };
  }
  if (command === 'artifacts.setPins' && id) return { kind: 'action', verb: 'Commented on', name: titles.get(id) ?? 'an artifact', open: { to: 'artifact', artifactId: id } };
  if (command === 'settings.update') {
    // A change on the Autopilot line names its stage: "Changed Review on the Autopilot line: reviewer on".
    const line = lineSettingsChangeText(args?.patch);
    if (line) {
      const { stage } = line;
      const open: UiOpenRequest = { to: 'autopilot', ...(stage.node ? { node: stage.node } : { edge: stage.edge! }), ...(stage.projectId ? { projectId: stage.projectId } : {}) };
      return { kind: 'action', verb: 'Changed', name: line.title, rest: `on the Autopilot line: ${line.what}`, open };
    }
    return { kind: 'action', verb: 'Changed', name: 'Settings', open: { to: 'settings' } };
  }
  if (command === 'notifications.pause') {
    const until = str(obj(result)?.untilText);
    return { kind: 'action', verb: 'Paused', name: 'Notifications', ...(until ? { rest: `until ${until}` } : {}) };
  }
  if (command === 'notifications.resume') return { kind: 'action', verb: 'Resumed', name: 'Notifications' };
  if (command === 'git.mergeLocal' && agentId) return { kind: 'action', verb: 'Merged', name: titles.get(agentId) ?? "an agent's work", open: { to: 'agent', agentId } };
  if (command === 'artifacts.create') {
    const id = str(obj(result)?.id);
    return { kind: 'action', verb: `Created ${str(args?.kind) ?? 'artifact'}`, name: str(args?.title) ?? str(obj(result)?.title) ?? 'an artifact', ...(id ? { open: { to: 'artifact', artifactId: id } } : {}) };
  }
  if (command === 'agents.spawn') {
    // The short answer lists them in `agents`; `full: true` (and older conversations) the bare list.
    const started = Array.isArray(result) ? result : obj(result)?.agents;
    const first = Array.isArray(started) ? obj(started[0]) : undefined;
    const id = str(first?.id);
    return { kind: 'action', verb: 'Started agent', name: str(first?.title) ?? str(args?.title) ?? 'an agent', ...(id ? { open: { to: 'agent', agentId: id } } : {}) };
  }
  return { kind: 'action', verb: 'Ran', name: command };
}

/**
 * `cards_approve`: "Approved *Fix login*" (opens the card) or "Approved *3 cards*" (opens the board), counting the cards
 * the answer says were approved. Before the answer, or when nothing was approved, it names the cards asked for.
 */
function cardsApproveLine(input: unknown, result: unknown, titles: Map<string, string>): Described {
  const i = obj(input);
  const boardId = str(i?.boardId);
  const answer = CardsApproveAnswer.safeParse(result);
  const already = answer.success && answer.data.outcome === 'already-approved';
  const approved = answer.success ? answer.data.cards.filter((c) => c.result === (already ? 'already-approved' : 'approved')).map((c) => c.cardId) : [];
  const asked = [...new Set((Array.isArray(i?.cardIds) ? i.cardIds : []).map(str).filter((id) => id !== undefined))];
  const ids = approved.length ? approved : asked;
  const only = ids.length === 1 ? ids[0] : undefined;
  return {
    kind: 'action',
    verb: already ? 'Already approved' : 'Approved',
    name: only ? (titles.get(only) ?? 'a card') : `${ids.length} cards`,
    ...(boardId ? { open: { to: 'artifact', artifactId: boardId, ...(only ? { cardId: only } : {}) } } : {}),
  };
}

/** A `cards_approve` that ended with nothing approved (cancelled, changed, not approvable) answers without an error. */
function approvedNothing(tool: string, result: unknown): boolean {
  if (tool !== CARDS_APPROVE_TOOL) return false;
  const answer = CardsApproveAnswer.safeParse(result);
  return !answer.success || (answer.data.outcome !== 'approved' && answer.data.outcome !== 'already-approved');
}

/** One oIDE tool call as a line, or null for a read. `result` is the parsed tool result (when there is one). */
function describeAction(tool: string, input: unknown, result: unknown, titles: Map<string, string>): Described {
  if (READ_TOOLS.has(tool)) return null;
  const i = obj(input);
  switch (tool) {
    case 'ui_open':
      return uiOpenLine(input, titles);
    case 'oide_invoke':
      return invokeLine(input, result, titles);
    case 'artifacts_create': {
      const id = str(obj(result)?.id);
      return { kind: 'action', verb: `Created ${str(i?.kind) ?? 'artifact'}`, name: str(i?.title) ?? 'an artifact', ...(id ? { open: { to: 'artifact', artifactId: id } } : {}) };
    }
    case 'artifacts_write': {
      const id = str(i?.id);
      return { kind: 'action', verb: 'Changed', name: (id && titles.get(id)) ?? 'an artifact', ...(id ? { open: { to: 'artifact', artifactId: id } } : {}) };
    }
    case 'board_update':
      return boardLine(input, result, titles);
    case WISH_KEEP_TOOL: {
      const kept = str(i?.text);
      // `remove` is mostly an id; the answer has the wish's text.
      return kept ? { kind: 'action', verb: 'Noted', name: kept } : { kind: 'action', verb: 'Forgot', name: str(obj(obj(result)?.removed)?.text) ?? 'a wish' };
    }
    case CARDS_APPROVE_TOOL:
      return cardsApproveLine(input, result, titles);
    case 'artifact_agent_start': {
      const artifactId = str(i?.artifactId);
      const agentId = str(obj(result)?.agentId);
      const open: UiOpenRequest | undefined = agentId ? { to: 'agent', agentId, ...(artifactId ? { artifactId } : {}) } : artifactId ? { to: 'artifact', artifactId } : undefined;
      return { kind: 'action', verb: 'Started a conversation on', name: (artifactId && titles.get(artifactId)) ?? 'an artifact', ...(open ? { open } : {}) };
    }
    case 'agent_send': {
      const agentId = str(i?.agentId);
      return { kind: 'action', verb: 'Wrote to', name: (agentId && titles.get(agentId)) ?? 'an agent', ...(agentId ? { open: { to: 'agent', agentId } } : {}) };
    }
    case 'work_follow': {
      const agentId = str(i?.agentId);
      const boardId = str(i?.boardId);
      const id = agentId ?? boardId;
      const open: UiOpenRequest | undefined = agentId ? { to: 'agent', agentId } : boardId ? { to: 'artifact', artifactId: boardId } : undefined;
      return { kind: 'action', verb: i?.on === false ? 'Stopped following' : 'Followed', name: (id && titles.get(id)) ?? (agentId ? 'an agent' : 'a board'), ...(open ? { open } : {}) };
    }
    default: {
      const agentId = str(obj(result)?.agentId) ?? str(i?.agentId);
      return { kind: 'action', verb: 'Used', name: tool.replace(/_/g, ' '), ...(agentId ? { open: { to: 'agent', agentId } } : {}) };
    }
  }
}

/** The first word of every action line's verb, and what was asked for. The type of `Described` keeps it complete. */
const ASKED_VERBS = {
  Added: 'Add',
  // Only of cards that already were approved: such a line never fails.
  Already: 'Already',
  Approved: 'Approve',
  Changed: 'Change',
  Commented: 'Comment',
  Created: 'Create',
  Deleted: 'Delete',
  Followed: 'Follow',
  Forgot: 'Forget',
  Made: 'Make',
  Merged: 'Merge',
  Moved: 'Move',
  Noted: 'Note',
  Opened: 'Open',
  Paused: 'Pause',
  Ran: 'Run',
  Resumed: 'Resume',
  Started: 'Start',
  Stopped: 'Stop',
  Used: 'Use',
  Wrote: 'Write',
} as const;

/** An action line's verb for a step that was asked but not done: "Opened" → "Open", "Created design" → "Create design". */
function askedVerb(verb: string): string {
  const [first = '', ...rest] = verb.split(' ');
  const asked = Object.hasOwn(ASKED_VERBS, first) ? ASKED_VERBS[first as keyof typeof ASKED_VERBS] : first;
  return [asked, ...rest].join(' ');
}

/** The verb as the line reads: "Changed", or "Could not change" when the step failed. */
export function actionVerbText(line: Pick<ActionLine, 'verb' | 'state'>): string {
  if (line.state !== 'failed') return line.verb;
  const asked = askedVerb(line.verb);
  return `Could not ${asked.charAt(0).toLowerCase()}${asked.slice(1)}`;
}

/** Tools whose `artifact` link is a board. */
const BOARD_TOOLS: ReadonlySet<string> = new Set(['board_update', 'work_follow', CARDS_APPROVE_TOOL]);
const BOARD_COMMANDS: ReadonlySet<string> = new Set(['artifacts.boardApply', 'artifacts.boardApprove']);

/**
 * Where a failed step can be fixed: the setting, project, board or agent it was about, or undefined when there is no such
 * place. A refused settings change opens the block of Settings that holds it (How work lands of that project), not the
 * Autopilot line. A `ui_open` that failed keeps only a board or agent the transcript has named: any other id may be one
 * oIDE does not know.
 */
function failedOpen(tool: string, input: unknown, open: UiOpenRequest | undefined, titles: ReadonlyMap<string, string>): UiOpenRequest | undefined {
  const i = obj(input);
  const command = tool === 'oide_invoke' ? str(i?.command) : undefined;
  if (command) {
    const place = settingsPlaceOf(command, i?.input);
    if (place) return place;
  }
  switch (open?.to) {
    case 'settings':
      return open;
    case 'agent':
      return tool !== 'ui_open' || titles.has(open.agentId) ? open : undefined;
    case 'artifact':
      if (tool === 'ui_open') return open.cardId && titles.has(open.cardId) ? open : undefined;
      return BOARD_TOOLS.has(tool) || (command && BOARD_COMMANDS.has(command)) ? open : undefined;
    default:
      return undefined;
  }
}

// Terminal colours, then every other control character and the marks that reorder text.
// eslint-disable-next-line no-control-regex
const NOT_PLAIN = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** An error's words as one line of plain text, cut at `ACTION_REASON_MAX`. */
function plainReason(text: string): string | undefined {
  // Far more than is shown: a whole log in an error is not read to its end.
  const line = text.slice(0, ACTION_REASON_MAX * 20).replace(NOT_PLAIN, ' ').replace(/<\/?tool_use_error>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length <= ACTION_REASON_MAX ? line : `${line.slice(0, ACTION_REASON_MAX - 1).trimEnd()}…`;
}

/** Why a step failed: the message in oIDE's own error answers, or the text itself when it is not JSON. */
function reasonOf(content: string, result: unknown): string | undefined {
  if (result === undefined) return plainReason(content);
  const r = obj(result);
  const text = str(result) ?? str(obj(r?.error)?.message) ?? str(r?.error) ?? str(r?.reason) ?? str(r?.message) ?? str(r?.say);
  return text && plainReason(text);
}

/** A transcript read so far: `readInto` goes on where it stopped, so new events cost only themselves. */
export interface Transcript {
  lines: TranscriptLine[];
  /** The seq of the event each line began with (an action: its tool call); a line is replaced in place, never removed. */
  seqs: number[];
  titles: Map<string, string>;
  calls: Map<string, { tool: string; input: unknown; at: number }>;
  /** Its permission prompts by request id: what each asked and for which call. */
  asked: Map<string, { summary: string; toolUseId?: string }>;
}

export function newTranscript(): Transcript {
  return { lines: [], seqs: [], titles: new Map(), calls: new Map(), asked: new Map() };
}

/** Orchestrator agents' events (oldest first) as the panel's lines. */
export function transcriptLines(events: readonly AgentEvent[]): TranscriptLine[] {
  const t = newTranscript();
  readInto(t, events);
  return t.lines;
}

/** `transcriptLines` with the seq of the event each line began with, which names it across reads (`thread_read`). */
export interface TranscriptEntry {
  line: TranscriptLine;
  seq: number;
}

export function transcriptEntries(events: readonly AgentEvent[]): TranscriptEntry[] {
  const t = newTranscript();
  readInto(t, events);
  return t.lines.map((line, i) => ({ line, seq: t.seqs[i]! }));
}

/** Read the events that follow (oldest first) into the transcript's lines. Subagent events are left out. */
export function readInto(t: Transcript, events: readonly AgentEvent[]): void {
  const { lines: out, titles, calls, asked } = t;
  for (const e of events) {
    if (e.parentToolUseId) continue;
    /** A key of this agent's own: seqs and ids repeat across agents. */
    const own = (id: string) => `${e.agentId}:${id}`;
    const add = (line: TranscriptLine) => {
      out.push(line);
      t.seqs.push(e.seq);
    };
    switch (e.type) {
      case 'user-text': {
        const text = personText(e);
        if (text) add({ key: own(`u${e.seq}`), at: e.ts, kind: 'person', text });
        break;
      }
      case 'assistant-text':
        if (e.text.trim() && !isOrchestratorQuietReply(e.text)) add({ key: own(`a${e.seq}`), at: e.ts, kind: 'reply', text: e.text.trim() });
        break;
      case 'tool-use': {
        const tool = oideToolName(e.name);
        if (!tool) break;
        collectTitles(e.input, titles);
        const line = describeAction(tool, e.input, undefined, titles);
        calls.set(own(e.toolUseId), { tool, input: e.input, at: line ? out.length : -1 });
        if (line) add({ ...line, key: own(`t${e.toolUseId}`), at: e.ts, state: 'pending' });
        break;
      }
      case 'tool-result': {
        const call = calls.get(own(e.toolUseId));
        if (!call) break;
        const result = parseJson(e.content);
        if (!e.isError) {
          collectTitles(result, titles);
          // artifacts_create answers its new id without the title it was given.
          const made = str(obj(result)?.id);
          const named = str(obj(call.input)?.title);
          if (call.tool === 'artifacts_create' && made && named) titles.set(made, named);
        }
        if (call.at < 0) break;
        const failed = e.isError || obj(result)?.ok === false || approvedNothing(call.tool, result);
        const line = describeAction(call.tool, call.input, result, titles);
        if (!line) {
          out.splice(call.at, 1, { ...(out[call.at] as ActionLine), state: failed ? 'failed' : 'done' });
          break;
        }
        const { open: touched, ...rest } = line;
        const open = failed ? failedOpen(call.tool, call.input, touched, titles) : touched;
        const reason = failed ? reasonOf(e.content, result) : undefined;
        out.splice(call.at, 1, { ...rest, ...(open ? { open } : {}), ...(reason ? { reason } : {}), key: own(`t${e.toolUseId}`), at: out[call.at]!.at, state: failed ? 'failed' : 'done' });
        break;
      }
      case 'permission-request':
        asked.set(own(e.request.requestId), e.request);
        break;
      case 'permission-resolved': {
        if (e.reason !== 'expired') break;
        const req = asked.get(own(e.requestId));
        const call = req?.toolUseId ? calls.get(own(req.toolUseId)) : undefined;
        const line = call && call.at >= 0 ? out[call.at] : undefined;
        // The call's own line names it better than the prompt does ("Open Landing page", not "Use ui_open (oide)").
        const what = line?.kind === 'action' && line.name ? [askedVerb(line.verb), line.name, line.rest].filter(Boolean).join(' ') : req?.summary;
        const expired: TranscriptLine = { key: own(`x${e.seq}`), at: line?.at ?? e.ts, kind: 'expired', text: permissionExpiredText(what) };
        if (call && line) {
          out.splice(call.at, 1, expired);
          // Its error result says the same thing again.
          call.at = -1;
        } else add(expired);
        break;
      }
      default:
        break;
    }
  }
}

/** A line as plain text, as the panel shows it ("Could not move Fix header to Approved"), without a failed line's reason. */
export function transcriptLineText(line: TranscriptLine): string {
  if (line.kind !== 'action') return line.text;
  return `${[actionVerbText(line), line.name, line.rest].filter(Boolean).join(' ')}${line.state === 'pending' ? '…' : ''}`;
}
