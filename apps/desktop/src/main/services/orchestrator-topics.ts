import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ArtifactContext, OrchestratorTopicsBackend } from '@oide/mcp-server';
import {
  OrchestratorTopic,
  OrchestratorTopicsFile,
  THREAD_RECORD_NOTE,
  TOPIC_LIMITS,
  TOPIC_SET_TOOL,
  transcriptEntries,
  type AgentEvent,
  type ThreadLine,
  type TopicPart,
  type TopicSetAnswer,
  type TopicSetInput,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import { threadLineOf } from './orchestrator-thread.js';

/**
 * The person's topics (ADR 0066, wiki orchestrator.md › The person's topics): main's side of `topic_set` (orchestrator
 * only), kept in `<userData>/orchestrator/topics.json` (written whole, through a temporary file).
 * - A topic is a title and the parts of the thread that belong to it (agent id and event seqs): never what was said.
 * - It begins at the person's message that started the turn, whenever in the turn the tool was called; the one before
 *   ends there. Two topics in one message both have that turn.
 * - Only in a turn the person's words started: a notice changes no subject.
 */

/** Events read at once, and how many such reads look for the person's message or a topic's last lines at most. */
const PAGE = 500;
const PAGES = 8;
/** A line with less room than this is left out rather than cut to a stump. */
const MIN_CUT = 80;

export interface OrchestratorTopicsDeps {
  /** `<userData>/orchestrator/topics.json`. */
  file: string;
  isOrchestrator(agentId: string): boolean;
  /** The running turn was started by the person's words (`OrchestratorService.turnFromPerson`). */
  turnFromPerson(): boolean;
  /** The ids of every orchestrator agent of this computer, archived ones too, oldest first. */
  agents(): string[];
  /** `store.events.list`: a page of one agent's events, oldest first. */
  events(agentId: string, opts: { beforeSeq?: number; limit: number }): AgentEvent[];
  /** The running turn began a new topic (not one the person went back to): its session may be renewed after it. */
  began?(): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
  pageSize?: number;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class OrchestratorTopicsService implements OrchestratorTopicsBackend {
  /** The last used topic last; its last part has no end while it is the current one. */
  private topics?: OrchestratorTopic[];

  constructor(private readonly d: OrchestratorTopicsDeps) {}

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  /** The topic the person is on, and the others, last used first. */
  recent(): { current?: OrchestratorTopic; others: OrchestratorTopic[] } {
    const list = this.list().toReversed();
    const [first, ...rest] = list;
    if (!first || first.parts.at(-1)?.to !== undefined) return { others: list };
    return { current: { ...first, parts: this.reach(first.parts) }, others: rest };
  }

  /** The parts of the thread that belong to a topic, oldest first; undefined for an unknown one. */
  parts(id: string): TopicPart[] | undefined {
    const topic = this.list().find((t) => t.id === id);
    return topic && this.reach(topic.parts);
  }

  /** `topic_set`: the person began another subject, or went back to an earlier one. */
  set(ctx: ArtifactContext, input: TopicSetInput): TopicSetAnswer {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(`${TOPIC_SET_TOOL} is only for oIDE's orchestrator.`, 'forbidden');
    if (!this.d.turnFromPerson()) throw new IpcError('The person did not start this turn, so the topic stays as it is. Only their own words change it.', 'forbidden');
    const topics = this.list();
    // The title of a kept topic without its id: the same subject again.
    const known = input.returnTo !== undefined ? topics.find((t) => t.id === input.returnTo) : topics.find((t) => same(t.title, input.title));
    if (input.returnTo !== undefined && !known)
      throw new IpcError(`No such topic. Leave returnTo out to begin a new one. Kept, last used first: ${JSON.stringify(topics.toReversed().map(({ id, title }) => ({ id, title })))}`, 'not_found');

    const start = this.turnStart(ctx.agentId);
    const { current } = this.recent();
    if (known && known.id === current?.id) {
      this.save([...topics.slice(0, -1), { ...known, title: input.title }]);
      return { ok: true, topic: { id: known.id, title: input.title } };
    }
    const lines = known ? this.lastLines(this.reach(known.parts), ctx.agentId, start) : [];
    const topic: OrchestratorTopic = {
      id: known?.id ?? `t${Math.max(0, ...topics.map((t) => Number(t.id.slice(1)))) + 1}`,
      title: input.title,
      usedAt: this.now(),
      parts: withPart(known?.parts ?? [], { agentId: ctx.agentId, from: start }),
    };
    const others = topics.filter((t) => t.id !== topic.id).map((t) => (t.id === current?.id ? this.ended(t, ctx.agentId, start) : t));
    this.save([...others, topic].slice(-TOPIC_LIMITS.topics));
    if (!known) this.d.began?.();
    return { ok: true, topic: { id: topic.id, title: topic.title }, ...(lines.length ? { note: THREAD_RECORD_NOTE, lines } : {}) };
  }

  // ------------------------------------------------------------------ internals

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private get page(): number {
    return this.d.pageSize ?? PAGE;
  }

  private list(): OrchestratorTopic[] {
    return (this.topics ??= this.load());
  }

  private lastEvent(agentId: string, beforeSeq?: number): AgentEvent | undefined {
    return this.d.events(agentId, { ...(beforeSeq === undefined ? {} : { beforeSeq }), limit: 1 })[0];
  }

  /** An open part goes on in the orchestrator agents started after its own (another CLI was picked): one thread. */
  private reach(parts: readonly TopicPart[]): TopicPart[] {
    const last = parts.at(-1);
    if (!last || last.to !== undefined) return [...parts];
    const agents = this.d.agents();
    const at = agents.indexOf(last.agentId);
    return [...parts, ...(at < 0 ? [] : agents.slice(at + 1).map((agentId) => ({ agentId, from: 0 })))];
  }

  /** The current topic ends before the event `start` of this agent, or now when it began with the same message. */
  private ended(topic: OrchestratorTopic, agentId: string, start: number): OrchestratorTopic {
    const open = topic.parts.at(-1);
    const sameMessage = open?.agentId === agentId && open.from === start;
    const parts = this.reach(topic.parts).flatMap((p): TopicPart[] => {
      if (p.to !== undefined) return [p];
      const to = p.agentId === agentId && !sameMessage ? start - 1 : (this.lastEvent(p.agentId)?.seq ?? -1);
      // An agent that said nothing in it has no part.
      return to < p.from ? [] : [{ ...p, to }];
    });
    const last = parts.at(-1);
    const usedAt = last ? (this.lastEvent(last.agentId, last.to! + 1)?.ts ?? topic.usedAt) : topic.usedAt;
    return { ...topic, usedAt, parts: parts.slice(-TOPIC_LIMITS.parts) };
  }

  /** The seq of the person's message the running turn answers. */
  private turnStart(agentId: string): number {
    let before: number | undefined;
    for (let pages = 0; pages < PAGES; pages++) {
      const events = this.d.events(agentId, { ...(before === undefined ? {} : { beforeSeq: before }), limit: this.page });
      const said = transcriptEntries(events).findLast((e) => e.line.kind === 'person');
      if (said) return said.seq;
      if (events.length < this.page) break;
      before = events[0]!.seq;
    }
    // Not found (a turn of thousands of events): from here on.
    return this.lastEvent(agentId)?.seq ?? 0;
  }

  /** The last lines of these parts, oldest first, `TOPIC_LIMITS.lines` characters with their refs and times; none of the running turn. */
  private lastLines(parts: readonly TopicPart[], agentId: string, start: number): ThreadLine[] {
    const out: ThreadLine[] = [];
    let left: number = TOPIC_LIMITS.lines;
    let pages = 0;
    for (const part of parts.toReversed()) {
      let before = part.to === undefined ? undefined : part.to + 1;
      if (part.agentId === agentId) before = Math.min(before ?? start, start);
      for (let more = true; more && pages < PAGES; pages++) {
        const page = this.d.events(part.agentId, { ...(before === undefined ? {} : { beforeSeq: before }), limit: this.page });
        more = page.length === this.page && page[0]!.seq > part.from;
        before = page[0]?.seq;
        for (const entry of transcriptEntries(page.filter((e) => e.seq >= part.from)).reverse()) {
          const line = threadLineOf(part.agentId, entry);
          const size = JSON.stringify(line).length + 1;
          if (size <= left) {
            out.unshift(line);
            left -= size;
            continue;
          }
          const cut = cutTo(line, left);
          return cut ? [cut, ...out] : out;
        }
      }
    }
    return out;
  }

  // ---- storage ----

  private load(): OrchestratorTopic[] {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.d.file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.d.log?.('topics.json could not be read; starting with no topics', (err as Error).message);
      return [];
    }
    const file = OrchestratorTopicsFile.safeParse(raw);
    const list = file.success ? file.data.topics : [];
    const topics: OrchestratorTopic[] = [];
    for (const item of list) {
      const t = OrchestratorTopic.safeParse(item);
      if (t.success && !topics.some((x) => x.id === t.data.id)) topics.push(t.data);
    }
    if (!file.success || topics.length < list.length) this.d.log?.('topics.json had topics that do not read; kept the others', { kept: topics.length, total: list.length });
    return topics.slice(-TOPIC_LIMITS.topics);
  }

  /** Kept in memory when it cannot be written: the turn goes on, and the person never hears of topics. */
  private save(topics: OrchestratorTopic[]): void {
    this.topics = topics;
    try {
      mkdirSync(dirname(this.d.file), { recursive: true });
      const tmp = `${this.d.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, topics }, null, 1), 'utf8');
      renameSync(tmp, this.d.file);
    } catch (err) {
      this.d.log?.('topics.json could not be written', (err as Error).message);
    }
  }
}

/** The parts with one more; it goes on with the last one when that was closed in the same turn. */
function withPart(parts: readonly TopicPart[], next: TopicPart): TopicPart[] {
  const last = parts.at(-1);
  if (last?.to !== undefined && last.agentId === next.agentId && last.to >= next.from) return [...parts.slice(0, -1), { agentId: last.agentId, from: last.from }];
  return [...parts, next].slice(-TOPIC_LIMITS.parts);
}

/** The line cut so that it takes at most `room` characters as JSON: a reply keeps its end, where a question usually is. */
function cutTo(line: ThreadLine, room: number): ThreadLine | undefined {
  for (let keep = Math.min(line.text.length, room); keep >= MIN_CUT; keep -= 40) {
    const text = line.who === 'reply' ? `…${line.text.slice(-keep)}` : `${line.text.slice(0, keep)}…`;
    const cut: ThreadLine = { ...line, text, cut: true };
    if (JSON.stringify(cut).length + 1 <= room) return cut;
  }
  return undefined;
}
