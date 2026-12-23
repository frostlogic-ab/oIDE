import type { ArtifactContext, OrchestratorThreadBackend } from '@oide/mcp-server';
import {
  countBucket,
  parseThreadRef,
  THREAD_LIMITS,
  THREAD_RECORD_NOTE,
  threadRef,
  threadTime,
  transcriptEntries,
  transcriptLineText,
  type AgentEvent,
  type TelemetryEventProps,
  type ThreadLine,
  type ThreadReadAnswer,
  type ThreadReadInput,
  type ThreadSearchAnswer,
  type ThreadSearchInput,
  type TopicPart,
  type TranscriptEntry,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';

/**
 * Earlier parts of the orchestrator's thread (ADR 0059, wiki orchestrator.md › Looking up the thread): main's side of
 * `thread_search` and `thread_read` (orchestrator only, read-only).
 * - Read from the stored events of every orchestrator agent, archived ones too, newest first, in pages, with a pause
 *   between pages (the store is synchronous) and at most `THREAD_LIMITS.events` events per search.
 * - A line is what the panel shows (`transcriptEntries`): never a notice, a quiet reply, oIDE's own blocks, a raw tool
 *   result or thinking.
 * - The request being answered now is left out: every answer says that what it holds was already handled.
 */

/** Events read at once. */
export const THREAD_PAGE = 500;
/** Pages one `thread_read` reads at most, and how far back the running turn's request is looked for. */
const READ_PAGES = 12;
/** A neighbour line of `thread_read` with less room than this is left out rather than cut to a stump. */
const MIN_CUT = 80;

export interface OrchestratorThreadDeps {
  isOrchestrator(agentId: string): boolean;
  /** The ids of every orchestrator agent of this computer, archived ones too, oldest first. */
  agents(): string[];
  /** `store.events.list`: a page of one agent's events, oldest first. */
  events(agentId: string, opts: { beforeSeq?: number; afterSeq?: number; limit: number }): AgentEvent[];
  /** True while the running turn answers the person's words. */
  turnFromPerson(): boolean;
  /** The parts of the thread that belong to a topic, oldest first; undefined for an unknown one (`OrchestratorTopicsService`). */
  topicParts?(id: string): TopicPart[] | undefined;
  track?(props: TelemetryEventProps<'orchestrator_thread'>): void;
  /** Events one search reads at most (tests pass fewer). */
  maxEvents?: number;
  pageSize?: number;
}

/** The work one call may still do. */
interface Budget {
  left: number;
  /** It ran out with events still unread. */
  stopped: boolean;
}

const NOT_ORCHESTRATOR = "These tools are only for oIDE's orchestrator.";

export class OrchestratorThreadService implements OrchestratorThreadBackend {
  constructor(private readonly d: OrchestratorThreadDeps) {}

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  async search(ctx: ArtifactContext, input: ThreadSearchInput): Promise<ThreadSearchAnswer> {
    this.check(ctx);
    const words = input.words.toLowerCase().split(/\s+/u).filter(Boolean);
    const last = input.last ?? THREAD_LIMITS.last.default;
    const from = input.from === undefined ? undefined : threadTime(input.from, 'from');
    const to = input.to === undefined ? undefined : threadTime(input.to, 'to');
    // One orchestrator lives at a time, so the newest agent's lines are the newest lines.
    const parts: TopicPart[] | undefined = input.topic === undefined ? this.d.agents().map((agentId) => ({ agentId, from: 0 })) : this.d.topicParts?.(input.topic);
    if (!parts) throw new IpcError(`No topic ${input.topic} is kept. Search without topic.`, 'not_found');
    const budget: Budget = { left: this.d.maxEvents ?? THREAD_LIMITS.events, stopped: false };
    const running = await this.runningTurn(ctx.agentId);
    const lines: ThreadLine[] = [];
    let backTo: number | undefined;

    search: for (const part of parts.toReversed()) {
      const { agentId } = part;
      const end = part.to === undefined ? undefined : part.to + 1;
      const newest = this.d.events(agentId, { ...(end === undefined ? {} : { beforeSeq: end }), limit: 1 })[0];
      if (!newest || newest.seq < part.from || (from !== undefined && newest.ts < from)) continue;
      let before = to !== undefined && newest.ts > to ? this.firstAfter(agentId, to, newest.seq) : end;
      if (agentId === ctx.agentId && running !== undefined) before = Math.min(before ?? running, running);
      for await (const page of this.pagesBack(agentId, before, budget)) {
        for (const e of page.entries) {
          if (e.seq < part.from || (from !== undefined && e.line.at < from) || (to !== undefined && e.line.at > to)) continue;
          const text = transcriptLineText(e.line);
          const lower = text.toLowerCase();
          if (!words.every((w) => lower.includes(w))) continue;
          lines.push(threadLineOf(agentId, e, excerpt(text, Math.min(...words.map((w) => lower.indexOf(w))))));
          if (lines.length >= last) break search;
        }
        backTo = page.from;
        if (page.fromSeq <= part.from || (from !== undefined && page.from < from)) {
          // Everything asked for in this part was read, whatever is left before it.
          budget.stopped = false;
          break;
        }
      }
      if (budget.stopped) break;
    }

    // Enough lines found is no early stop, also when the bound was reached while reading ahead.
    const stopped = budget.stopped && lines.length < last;
    this.d.track?.({ tool: 'search', lines: countBucket(lines.length), stopped_early: stopped });
    return {
      note: THREAD_RECORD_NOTE,
      lines,
      ...(stopped
        ? {
            stoppedEarly: {
              ...(backTo !== undefined ? { searchedBackTo: localTime(backTo) } : {}),
              say: 'The search stopped at its limit before the start of the thread: older lines may match too. Search again with `to` set to searchedBackTo to go on.',
            },
          }
        : {}),
    };
  }

  async read(ctx: ArtifactContext, input: ThreadReadInput): Promise<ThreadReadAnswer> {
    this.check(ctx);
    const ref = parseThreadRef(input.ref);
    const known = ref !== undefined && this.d.agents().includes(ref.agentId);
    const running = known && ref.agentId === ctx.agentId ? await this.runningTurn(ctx.agentId) : undefined;
    const found = known && (running === undefined || ref.seq < running) ? await this.around(ref.agentId, ref.seq, input.around ?? THREAD_LIMITS.around.default, running) : undefined;
    this.d.track?.({ tool: 'read', lines: countBucket(found?.lines.length ?? 0), stopped_early: false });
    if (!found) throw new IpcError('No earlier line has that ref. Use a ref that thread_search answered.', 'not_found');
    return { note: THREAD_RECORD_NOTE, ...found };
  }

  // ------------------------------------------------------------------ internals

  private check(ctx: ArtifactContext): void {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(NOT_ORCHESTRATOR, 'forbidden');
  }

  private get page(): number {
    return this.d.pageSize ?? THREAD_PAGE;
  }

  /**
   * An agent's lines page by page, newest first, before event `before`. Each page is read together with the pages next to
   * it: names come from what an action's agent read earlier, its outcome from the result that followed.
   */
  private async *pagesBack(agentId: string, before: number | undefined, budget: Budget): AsyncGenerator<{ entries: TranscriptEntry[]; from: number; fromSeq: number }> {
    let newer: AgentEvent[] = [];
    let page = this.readBack(agentId, before, budget);
    while (page.length) {
      const first = page[0]!;
      const lastSeq = page[page.length - 1]!.seq;
      const older = this.readBack(agentId, first.seq, budget);
      const entries = transcriptEntries([...older, ...page, ...newer]).filter((e) => e.seq >= first.seq && e.seq <= lastSeq);
      yield { entries: entries.reverse(), from: first.ts, fromSeq: first.seq };
      newer = page;
      page = older;
      await breathe();
    }
  }

  private readBack(agentId: string, before: number | undefined, budget: Budget): AgentEvent[] {
    const at = before === undefined ? {} : { beforeSeq: before };
    if (budget.left <= 0) {
      if (this.d.events(agentId, { ...at, limit: 1 }).length) budget.stopped = true;
      return [];
    }
    const events = this.d.events(agentId, { ...at, limit: Math.min(this.page, budget.left) });
    budget.left -= events.length;
    return events;
  }

  /**
   * The seq of the person's line the running turn answers, or undefined in any other turn (a notice's): that line and
   * what followed is what the orchestrator is doing now, not the past.
   */
  private async runningTurn(agentId: string): Promise<number | undefined> {
    if (!this.d.turnFromPerson()) return undefined;
    for await (const page of this.pagesBack(agentId, undefined, { left: this.page * READ_PAGES, stopped: false })) {
      const line = page.entries.find((e) => e.line.kind === 'person');
      if (line) return line.seq;
    }
    return undefined;
  }

  /** The seq of an agent's first event after `ts`, by halving (events are in time order); `newest` is one after it. */
  private firstAfter(agentId: string, ts: number, newest: number): number {
    let low = -1;
    let high = newest;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      const e = this.d.events(agentId, { afterSeq: mid - 1, limit: 1 })[0];
      if (!e || e.ts > ts) high = mid;
      else low = Math.max(mid, e.seq);
    }
    return high;
  }

  /** The `count` lines around the one that began with event `seq` (it included), from events before `end`. */
  private async around(agentId: string, seq: number, count: number, end: number | undefined): Promise<Omit<ThreadReadAnswer, 'note'> | undefined> {
    const after = (afterSeq: number) => this.d.events(agentId, { afterSeq, limit: this.page }).filter((e) => end === undefined || e.seq < end);
    let events = this.d.events(agentId, { beforeSeq: seq + 1, limit: this.page });
    if (events[events.length - 1]?.seq !== seq) return undefined;
    let atStart = false;
    let atEnd = false;
    let entries: TranscriptEntry[];
    let at: number;
    for (let pages = 1; ; ) {
      entries = transcriptEntries(events);
      at = entries.findIndex((e) => e.seq === seq);
      const needBefore = !atStart && at < count;
      // One line more than asked, so `earlier` and `later` are right. The first page after it is always read: it holds the outcome of an action.
      const needAfter = !atEnd && (pages === 1 || entries.length - 1 - at < count);
      if ((!needBefore && !needAfter) || pages >= READ_PAGES) break;
      if (needAfter) {
        const more = after(events[events.length - 1]!.seq);
        atEnd = more.length < this.page;
        events = [...events, ...more];
        pages++;
      }
      if (needBefore) {
        const more = this.d.events(agentId, { beforeSeq: events[0]!.seq, limit: this.page });
        atStart = more.length < this.page;
        events = [...more, ...events];
        pages++;
      }
      await breathe();
    }
    const target = entries[at];
    // An event that is no line (a notice, a read).
    if (!target) return undefined;

    // The line in the middle; near an end of the conversation the other side fills up.
    const start = Math.max(0, Math.min(at - Math.floor((count - 1) / 2), entries.length - count));
    const stop = Math.min(entries.length, start + count);
    // Its own text first, then its neighbours, nearest first, while the characters last.
    let left: number = THREAD_LIMITS.read;
    const line = (e: TranscriptEntry): ThreadLine => {
      const text = transcriptLineText(e.line);
      const shown = text.length > left ? `${text.slice(0, left - 1)}…` : text;
      left -= shown.length;
      return threadLineOf(agentId, e, { text: shown, cut: shown !== text });
    };
    const lines = [line(target)];
    let low = at;
    let high = at;
    const fits = (e: TranscriptEntry) => left >= MIN_CUT || transcriptLineText(e.line).length <= left;
    for (let open = true; open; ) {
      open = false;
      if (low - 1 >= start && fits(entries[low - 1]!)) {
        lines.unshift(line(entries[--low]!));
        open = true;
      }
      if (high + 1 < stop && fits(entries[high + 1]!)) {
        lines.push(line(entries[++high]!));
        open = true;
      }
    }
    return { lines, earlier: low > 0 || !atStart, later: high < entries.length - 1 || !atEnd };
  }
}

/** A line as the tools answer it; `shown` when only a part of its text is given. */
export function threadLineOf(agentId: string, e: TranscriptEntry, shown: { text: string; cut: boolean } = { text: transcriptLineText(e.line), cut: false }): ThreadLine {
  return { ref: threadRef(agentId, e.seq), at: localTime(e.line.at), who: e.line.kind, text: shown.text, ...(shown.cut ? { cut: true } : {}) };
}

/** At most `THREAD_LIMITS.excerpt` characters of a line, around its first match. */
function excerpt(text: string, match: number): { text: string; cut: boolean } {
  const max = THREAD_LIMITS.excerpt;
  if (text.length <= max) return { text, cut: false };
  // Room for "…" at both ends; the match (at most `THREAD_LIMITS.words` long) stays inside.
  const room = max - 2;
  const start = Math.min(Math.max(0, match - 80), text.length - room);
  return { text: `${start > 0 ? '…' : ''}${text.slice(start, start + room)}${start + room < text.length ? '…' : ''}`, cut: true };
}

/** A time on this computer's clock with its offset, so "Tuesday afternoon" reads right and `to` takes it back. */
function localTime(ts: number): string {
  const offset = -new Date(ts).getTimezoneOffset();
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const zone = `${offset < 0 ? '-' : '+'}${two(Math.abs(offset) / 60)}:${two(Math.abs(offset) % 60)}`;
  return new Date(ts + offset * 60_000).toISOString().replace('Z', zone);
}

/** Lets main do other work between two pages. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
