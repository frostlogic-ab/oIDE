import { Commands, isOrchestratorQuietReply, ORCHESTRATOR_HELLO, ORCHESTRATOR_RESTART_NOTE, ORCHESTRATOR_TOOLS, withoutOrchestratorChanges, type AgentEvent, type TokenUsage } from '@oide/protocol';

/**
 * What fills an agent's context (wiki orchestrator.md › What fills its context): a pure report over its stored events.
 * It holds numbers, tool names and command names only, never message text, titles or tool input.
 *
 * A "call" is one model request of the lead thread. The CLI reports a call's usage right after the call's first
 * content block, and it covers what the call read, not what it wrote. So what came in between two calls is: the first
 * call's blocks, the tool results, and the messages sent to the agent before the second call.
 */

export type TurnStarter = 'person' | 'notice' | 'other';

export interface GrowthShare {
  /** How many texts of this source came in (for a tool or command: its calls). */
  count: number;
  /** Estimated tokens it added. */
  tokens: number;
}

export interface ContextStep {
  /** The call that first read it (1 = the first call). */
  call: number;
  tokens: number;
  /** What came in, largest share first: `person`, `notices`, `replies`, …, `tool:<name>` or `command:<name>`. */
  sources: Array<{ source: string; tokens: number }>;
}

export interface CacheRewrite {
  call: number;
  /** Tokens written to the cache by that one call. */
  written: number;
  /** Time since the call before it. */
  idleMs: number;
}

export interface ContextReport {
  /** Time of the first and last event; 0 without events. */
  from: number;
  to: number;
  calls: number;
  /** Tokens the first, the last and the largest call read. */
  context: { start: number; end: number; peak: number };
  /** Totals over every call. `input` is what was neither read from nor written to the cache. */
  tokens: { cacheRead: number; cacheWritten: number; input: number; output: number };
  /** Messages sent to the agent. */
  messages: Record<TurnStarter, number>;
  /** Turns, by what started them. `other`: oIDE's hello, or the CLI's own (a background task's report). */
  turns: Record<TurnStarter, number>;
  /** Turns a notice started whose last reply was only `NOTHING_TO_SAY`. */
  quietNoticeTurns: number;
  growth: {
    /** Always true: the total per step is measured, its split over the sources is not. */
    estimate: true;
    note: string;
    /** Every step that grew the context, added up (measured). */
    total: number;
    person: GrowthShare;
    notices: GrowthShare;
    replies: GrowthShare;
    thinking: GrowthShare;
    /** oIDE's own lines outside notices: its hello, the restart note, what changed since the last message. */
    other: GrowthShare;
    /** Growth with nothing stored to put it on. */
    unknown: number;
    /** Per tool: its input and its result. */
    tools: Record<string, GrowthShare>;
    /** `oide_invoke` again, split per command (already counted in `tools`). */
    commands: Record<string, GrowthShare>;
  };
  /** The ten steps that added the most, largest first. */
  largestSteps: ContextStep[];
  compactions: number;
  /** Times oIDE gave the agent a new session (`session-renewed`): its context started again. */
  renewals: number;
  /** Calls that wrote most of the context to the cache again, because the cache had gone cold. */
  cacheRewrites: CacheRewrite[];
}

export const GROWTH_NOTE = 'Growth per source is an estimate: the tokens added between two calls are measured, then shared over what came in between by text length.';

const LARGEST_STEPS = 10;

/** One text that came into the context between two calls. */
interface Incoming {
  source: 'person' | 'notices' | 'replies' | 'thinking' | 'other' | 'tool';
  chars: number;
  tool?: string;
  command?: string;
}

/** The person's own words in a message: without oIDE's restart note and changes block, and never its hello. */
function personWords(text: string): string {
  let rest = text;
  if (rest.startsWith(ORCHESTRATOR_RESTART_NOTE)) rest = rest.slice(ORCHESTRATOR_RESTART_NOTE.length).trimStart();
  rest = withoutOrchestratorChanges(rest);
  return rest.trim() === ORCHESTRATOR_HELLO ? '' : rest;
}

const contextOf = (u: TokenUsage): number => u.input + u.cacheRead + u.cacheCreation;

/** The command an `oide_invoke` runs, only when it is one of oIDE's own (anything else could be other input). */
function commandOf(tool: string, input: unknown): string | undefined {
  if (tool !== ORCHESTRATOR_TOOLS.invoke && !tool.endsWith(`_${ORCHESTRATOR_TOOLS.invoke}`)) return undefined;
  const command = (input as { command?: unknown } | null | undefined)?.command;
  return typeof command === 'string' && Object.hasOwn(Commands, command) ? command : 'unknown';
}

const lengthOf = (input: unknown): number => (typeof input === 'string' ? input : (JSON.stringify(input) ?? '')).length;

export function contextReport(events: readonly AgentEvent[]): ContextReport {
  const lead = events.filter((e) => !e.parentToolUseId);
  const share = (): GrowthShare => ({ count: 0, tokens: 0 });
  const r: ContextReport = {
    from: lead[0]?.ts ?? 0,
    to: lead[lead.length - 1]?.ts ?? 0,
    calls: 0,
    context: { start: 0, end: 0, peak: 0 },
    tokens: { cacheRead: 0, cacheWritten: 0, input: 0, output: 0 },
    messages: { person: 0, notice: 0, other: 0 },
    turns: { person: 0, notice: 0, other: 0 },
    quietNoticeTurns: 0,
    growth: { estimate: true, note: GROWTH_NOTE, total: 0, person: share(), notices: share(), replies: share(), thinking: share(), other: share(), unknown: 0, tools: {}, commands: {} },
    largestSteps: [],
    compactions: 0,
    renewals: 0,
    cacheRewrites: [],
  };
  const g = r.growth;
  // Maps, not the report's own records: a tool may have any name, `constructor` too.
  const tools = new Map<string, GrowthShare>();
  const commands = new Map<string, GrowthShare>();
  const named = (map: Map<string, GrowthShare>, name: string): GrowthShare => {
    const s = map.get(name) ?? share();
    map.set(name, s);
    return s;
  };

  // A CLI that only reports totals per turn (ACP) says how full its context is in `context-usage` instead.
  const perCall = lead.some((e) => e.type === 'usage' && !e.totalsOnly && contextOf(e.usage) > 0);
  const seen = new Set<string>();
  const toolOf = new Map<string, { tool: string; command?: string }>();

  let incoming: Incoming[] = [];
  /** Blocks since the last thing that was not the model's: when a usage follows, they are that call's own. */
  let blocks: Incoming[] = [];
  let blocksId: string | undefined;
  let previous: { context: number; ts: number } | undefined;
  /** The context starts again at the next call: after a compaction, or in a new session. */
  let restarted = false;

  /** Messages no call has read yet: they say who started the next turn, also when they came during the last one. */
  let unread = new Set<TurnStarter>();
  let turn: { starter: TurnStarter; lastReply: string } | undefined;
  /** The reply blocks of a turn whose first usage has not come yet. */
  let earlyReply = '';

  const count = (i: Incoming): Incoming => {
    (i.source === 'tool' ? named(tools, i.tool!) : g[i.source]).count++;
    if (i.command) named(commands, i.command).count++;
    return i;
  };
  const settleBlocks = () => {
    incoming.push(...blocks);
    blocks = [];
    blocksId = undefined;
  };
  const block = (b: Incoming, messageId: string | undefined) => {
    if (messageId && blocksId && messageId !== blocksId) settleBlocks();
    blocksId = messageId ?? blocksId;
    blocks.push(count(b));
  };
  const beginTurn = () => {
    turn = { starter: unread.has('person') ? 'person' : unread.has('notice') ? 'notice' : 'other', lastReply: earlyReply };
    earlyReply = '';
  };
  const endTurn = () => {
    earlyReply = '';
    if (!turn) return;
    r.turns[turn.starter]++;
    if (turn.starter === 'notice' && isOrchestratorQuietReply(turn.lastReply)) r.quietNoticeTurns++;
    turn = undefined;
  };

  /** The context as one call (or one reading) found it. */
  const reading = (context: number, ts: number, usage?: TokenUsage) => {
    r.calls++;
    if (!turn) beginTurn();
    unread = new Set();
    if (!previous) r.context.start = context;
    r.context.end = context;
    r.context.peak = Math.max(r.context.peak, context);
    if (previous && !restarted) {
      if (usage && usage.cacheRead < previous.context / 2 && usage.cacheCreation > context / 2) {
        r.cacheRewrites.push({ call: r.calls, written: usage.cacheCreation, idleMs: Math.max(0, ts - previous.ts) });
      }
      if (context > previous.context) grow(context - previous.context);
    }
    // What the first call or the call after a compaction or a renewal read is part of its start, not growth.
    incoming = [];
    // This call's own first blocks: the next call reads them.
    settleBlocks();
    previous = { context, ts };
    restarted = false;
  };

  const grow = (tokens: number) => {
    g.total += tokens;
    const chars = incoming.reduce((n, i) => n + i.chars, 0);
    const step = new Map<string, number>();
    if (!chars) g.unknown += tokens;
    for (const i of chars ? incoming : []) {
      const part = (tokens * i.chars) / chars;
      const into = i.source === 'tool' ? named(tools, i.tool!) : g[i.source];
      into.tokens += part;
      if (i.command) named(commands, i.command).tokens += part;
      const label = i.command ? `command:${i.command}` : i.source === 'tool' ? `tool:${i.tool}` : i.source;
      step.set(label, (step.get(label) ?? 0) + part);
    }
    const sources = [...step].map(([source, t]) => ({ source, tokens: t })).sort((a, b) => b.tokens - a.tokens);
    r.largestSteps.push({ call: r.calls, tokens, sources });
  };

  for (const e of lead) {
    switch (e.type) {
      case 'user-text': {
        settleBlocks();
        const notice = e.origin === 'oide' || e.notice !== undefined;
        const words = notice ? '' : personWords(e.text);
        const from: TurnStarter = notice ? 'notice' : words ? 'person' : 'other';
        r.messages[from]++;
        unread.add(from);
        if (notice) incoming.push(count({ source: 'notices', chars: e.text.length }));
        else {
          if (words) incoming.push(count({ source: 'person', chars: words.length }));
          if (e.text.length > words.length) incoming.push(count({ source: 'other', chars: e.text.length - words.length }));
        }
        break;
      }
      case 'assistant-text':
        block({ source: 'replies', chars: e.text.length }, e.messageId);
        if (e.text.trim()) {
          if (turn) turn.lastReply = e.text;
          else earlyReply = e.text;
        }
        break;
      case 'thinking':
        block({ source: 'thinking', chars: e.text.length }, e.messageId);
        break;
      case 'tool-use': {
        const command = commandOf(e.name, e.input);
        toolOf.set(e.toolUseId, { tool: e.name, ...(command ? { command } : {}) });
        block({ source: 'tool', tool: e.name, ...(command ? { command } : {}), chars: lengthOf(e.input) }, undefined);
        break;
      }
      case 'tool-result':
        settleBlocks();
        incoming.push({ source: 'tool', ...(toolOf.get(e.toolUseId) ?? { tool: 'unknown' }), chars: e.content.length });
        break;
      case 'usage': {
        if (e.messageId) {
          if (seen.has(e.messageId)) break;
          seen.add(e.messageId);
        }
        r.tokens.cacheRead += e.usage.cacheRead;
        r.tokens.cacheWritten += e.usage.cacheCreation;
        r.tokens.input += e.usage.input;
        r.tokens.output += e.usage.output;
        const context = contextOf(e.usage);
        if (!e.totalsOnly && context > 0) reading(context, e.ts, e.usage);
        break;
      }
      case 'context-usage':
        if (!perCall && e.used > 0) reading(e.used, e.ts);
        break;
      case 'compact':
        if (e.phase === 'done') {
          r.compactions++;
          restarted = true;
        }
        break;
      case 'session-renewed':
        r.renewals++;
        restarted = true;
        break;
      case 'result':
        settleBlocks();
        if (e.localCommand) break;
        // A turn that ended before any call (an API error) still had a starter.
        if (!turn) {
          beginTurn();
          unread = new Set();
        }
        endTurn();
        break;
      case 'exit':
        settleBlocks();
        // Interrupted: the CLI ended with no result.
        endTurn();
        break;
      default:
        break;
    }
  }
  // Still running when the events were read.
  endTurn();

  const round = (s: GrowthShare) => (s.tokens = Math.round(s.tokens));
  for (const s of [g.person, g.notices, g.replies, g.thinking, g.other, ...tools.values(), ...commands.values()]) round(s);
  const sorted = (map: Map<string, GrowthShare>) => Object.fromEntries([...map].sort(([, a], [, b]) => b.tokens - a.tokens || b.count - a.count));
  g.tools = sorted(tools);
  g.commands = sorted(commands);
  r.largestSteps = r.largestSteps
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, LARGEST_STEPS)
    .map((s) => ({ ...s, sources: s.sources.map((x) => ({ ...x, tokens: Math.round(x.tokens) })) }));
  return r;
}
