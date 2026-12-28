import type {
  ArchiveReason,
  CommandName,
  EventName,
  PermissionMode,
  TelemetryEventName,
  TelemetryEventProps,
  ToolCategory,
} from '@oide/protocol';
import type { ErrorSource } from '../service.js';

/**
 * What every observer section shares: the sink, the options and the in-memory state (one object, so no
 * section reaches into another). Only enum-like facts are kept here: ids main already knows, modes,
 * PR states and timestamps; never titles, goals, paths, tool inputs or text.
 */

export interface TelemetrySink {
  track<K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>): boolean;
  error(
    e: unknown,
    opts: { source: ErrorSource; process: string; handled?: boolean; tags?: Record<string, string> },
  ): boolean;
}

export interface ObserverOptions {
  /** True when the marketplace index in use is the official one (Settings › Extensions › index URL empty). */
  officialIndex: () => boolean;
  now?: () => number;
  /** Quiet time that closes a run of searches into one `file_search_used` (default 4 s). */
  searchIdleMs?: number;
  /** Minimum gap between two `setting_changed` for the same key (default 10 s). */
  settingGapMs?: number;
}

export interface Run {
  startedAt: number;
  firstOutputAt?: number;
  tokens: number;
  subagents: Set<string>;
  turns?: number;
  errorCode?: string;
}

export interface SearchAgg {
  queries: number;
  results: number;
  regex?: boolean;
  engine?: 'git-grep' | 'scan' | 'mixed';
  timer: ReturnType<typeof setTimeout> | null;
}

export interface ObserverState {
  /** Agent runs since their start, for `agent_finished` (agent events). */
  readonly runs: Map<string, Run>;
  /** Permission requests waiting for an answer, by request id: the tool category and since when. */
  readonly pending: Map<string, { tool: ToolCategory; at: number }>;
  /** CLI event types oIDE did not recognise since the last flush. */
  readonly unknownCounts: Map<string, number>;
  /** Content searches in flight, by search id, and whether each is a regex. */
  readonly contentSearches: Map<string, boolean>;
  /** Runs of quick open / content search queries, closed after a quiet time. */
  readonly search: Record<'name' | 'content', SearchAgg>;
  /** When each setting key was last reported. */
  readonly lastSetting: Map<string, number>;
  /** When each agent error code was last reported as an error. */
  readonly errorCodeSeen: Map<string, number>;
  /** PR URLs of agents main knows (View PR is counted without its URL). */
  readonly prUrls: Set<string>;
  /** PR state per agent, so a merge is reported once. */
  readonly prState: Map<string, string>;
  /** What the verification gate last said per agent, for `agent_merged`. */
  readonly gates: Map<string, 'verified' | 'not_verified' | 'none'>;
  /** CI checks state per agent (pending/success/failure), so a finished run is reported once. */
  readonly prChecks: Map<string, string>;
  /** Archive reason per agent, so each archive is reported once. */
  readonly archived: Map<string, ArchiveReason>;
  /** Mode per agent from its summaries, and the one before it (the summary may change before setMode returns). */
  readonly modes: Map<string, { now: PermissionMode; before?: PermissionMode }>;
  /** The last Auto-mode block seen per agent (`autoBlocked.last.toolUseId`, '' for none), so each stop is reported once. */
  readonly autoBlocked: Map<string, string>;
  /** Merge predictions already reported (agent + both commits), so re-opening the dialog counts once. */
  readonly predicted: Set<string>;
  /** Agents resolving merge conflicts oIDE sent them, and since when. */
  readonly resolving: Map<string, number>;
  /** Last reported status state per built-in extension and project, so progress is not counted. */
  readonly extensionStatus: Map<string, string>;
  /** Since when the Vault is unlocked, as last seen: a passphrase given while it is open is not another unlock. */
  vaultUnlockedSince?: number;
}

export function emptySearch(): SearchAgg {
  return { queries: 0, results: 0, timer: null };
}

export function createObserverState(): ObserverState {
  return {
    runs: new Map(),
    pending: new Map(),
    unknownCounts: new Map(),
    contentSearches: new Map(),
    search: { name: emptySearch(), content: emptySearch() },
    lastSetting: new Map(),
    errorCodeSeen: new Map(),
    prUrls: new Set(),
    prState: new Map(),
    gates: new Map(),
    prChecks: new Map(),
    archived: new Map(),
    modes: new Map(),
    autoBlocked: new Map(),
    predicted: new Set(),
    resolving: new Map(),
    extensionStatus: new Map(),
  };
}

/** Drops the oldest entry once a map or set holds more than `max` (memory stays bounded). */
export function capOldest<K>(c: { size: number; keys(): Iterator<K>; delete(key: K): boolean }, max: number): void {
  if (c.size > max) c.delete(c.keys().next().value as K);
}

/** What a section handler gets: the sink's two calls, the clock, the options and the shared state. */
export interface ObserverContext {
  emit: TelemetrySink['track'];
  error: TelemetrySink['error'];
  now: () => number;
  options: ObserverOptions;
  state: ObserverState;
}

/** A successful IPC command as the router observed it. */
export interface CommandCall {
  name: CommandName;
  input: unknown;
  output: unknown;
  /** How long main took to answer, when the router measured it. */
  ms?: number;
}

/** A command main refused: codes, reasons and issue paths only, never the input. */
export interface CommandFailure {
  code: string;
  reason?: string;
  issues?: Array<{ path: string; code: string }>;
}

export type CommandHandler = (ctx: ObserverContext, call: CommandCall) => void;
export type FailureHandler = (ctx: ObserverContext, name: CommandName, failure: CommandFailure) => void;
export type EmittedHandler = (ctx: ObserverContext, payload: unknown, event: EventName) => void;

export type CommandHandlers = Partial<Record<CommandName, CommandHandler>>;
export type FailureHandlers = Partial<Record<CommandName, FailureHandler>>;
export type EmittedHandlers = Partial<Record<EventName, EmittedHandler>>;

/** One section of observers, named like the protocol catalogue's sections. */
export interface ObserverSection {
  name: string;
  /** Successful IPC commands, by command name (a name belongs to one section only). */
  commands?: CommandHandlers;
  /** Refused IPC commands, by command name (a name belongs to one section only). */
  failures?: FailureHandlers;
  /** Main → renderer events; several sections may watch the same event, in section order. */
  emitted?: EmittedHandlers;
}
