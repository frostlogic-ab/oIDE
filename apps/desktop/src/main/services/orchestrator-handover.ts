import {
  activePlan,
  HANDOVER_LIMITS,
  orchestratorHandover,
  transcriptLines,
  type AgentEvent,
  type AgentStatus,
  type AgentSummary,
  type OrchestratorPlans,
  type OrchestratorTopic,
  type OrchestratorWish,
  type TopicPart,
  type TranscriptLine,
} from '@oide/protocol';
import type { KvRepo } from '@oide/store';
import { z } from 'zod';
import type { ToldChanges } from './orchestrator-live-state.js';

/**
 * The handover note a fresh orchestrator session starts from (ADR 0059, wiki orchestrator.md › The handover note): gathers
 * what `orchestratorHandover` writes it from. The thread's last lines come from the stored events of every orchestrator
 * agent, with the panel's own line builder, so notices, quiet replies and oIDE's own blocks are never in it. Once the
 * person has a topic (OrchestratorTopicsService) they are that topic's lines, and the thread's last reply.
 *
 * Ask for it while no turn runs and before the person's next words are sent: every request in it reads as handled.
 *
 * It also keeps which session still has to get the note (`renewed`, `pending`), in `ui_state`: oIDE can be closed
 * between the renewal and the next message.
 */

export const ORCHESTRATOR_HANDOVER_KEY = 'orchestrator-handover';
const Due = z.object({ agentId: z.string().nullable() });

/** Events read at once, and how many such reads one note takes at most (the store is synchronous). */
export const HANDOVER_PAGE = 500;
const PAGES = 8;
/** Work in one of these is over, or needs the person to start it again. */
const ENDED: ReadonlySet<AgentStatus> = new Set(['stopped', 'error', 'done']);

export interface OrchestratorHandoverDeps {
  /** The ids of every orchestrator agent of this computer, archived ones too, oldest first. */
  agents(): string[];
  /** `store.events.list`: a page of one agent's events, oldest first. */
  events(agentId: string, opts: { beforeSeq?: number; limit: number }): AgentEvent[];
  plans(): OrchestratorPlans;
  /** The work the orchestrator handed off or follows (`OrchestratorHandedOff`), and every agent oIDE has. */
  handedOff: { has(agentId: string): boolean };
  summaries(): readonly AgentSummary[];
  wishes(): readonly OrchestratorWish[];
  /** The person's topics, last used first; `current` is the first of them, with its parts of the thread. Unset: none. */
  topics?(): { current?: OrchestratorTopic; others: readonly OrchestratorTopic[] };
  /** Unset: which session still needs the note is kept in memory only. */
  kv?: Pick<KvRepo, 'get' | 'set'>;
  log?(message: string, detail?: unknown): void;
  pageSize?: number;
}

export class OrchestratorHandoverService {
  /** The agent whose new session has not got the note yet; undefined until `ui_state` was read. */
  private due: string | null | undefined;

  constructor(private readonly d: OrchestratorHandoverDeps) {}

  /** This agent goes on in a new session: its next message carries the note. */
  renewed(agentId: string): void {
    this.setDue(agentId);
  }

  /** The note for this agent's next message, and what to call once it was sent; undefined when it needs none. Never throws. */
  pending(agentId: string): ToldChanges | undefined {
    try {
      if (this.due === undefined) this.due = this.d.kv?.get(ORCHESTRATOR_HANDOVER_KEY, Due)?.agentId ?? null;
      if (this.due !== agentId) return undefined;
      return { block: this.note(), sent: () => this.setDue(null) };
    } catch (err) {
      // The person's words go out all the same; the note comes with the message after them.
      this.d.log?.('writing the handover note failed', (err as Error).message);
      return undefined;
    }
  }

  /** The note, as things stand now. */
  note(): string {
    const plan = activePlan(this.d.plans());
    const open = plan?.steps.some((s) => s.state === 'todo' || s.state === 'doing');
    const { current, others = [] } = this.d.topics?.() ?? {};
    return orchestratorHandover({
      lines: current ? this.topicLines(current.parts) : this.lines(this.thread(), enough),
      ...(current ? { topic: current } : {}),
      topics: others,
      ...(plan && open ? { plan } : {}),
      work: this.d
        .summaries()
        .filter((s) => this.d.handedOff.has(s.id) && !s.archived && !ENDED.has(s.status))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => ({ agentId: s.id, ...(s.artifactId ? { artifactId: s.artifactId } : {}), title: s.title, status: s.status })),
      wishes: this.d.wishes(),
    });
  }

  /** Never throws: after a send, an error here must not read as a send that failed. */
  private setDue(agentId: string | null): void {
    this.due = agentId;
    try {
      this.d.kv?.set(ORCHESTRATOR_HANDOVER_KEY, { agentId });
    } catch (err) {
      this.d.log?.('keeping that the handover note is due failed', (err as Error).message);
    }
  }

  /** The whole thread: every orchestrator agent, oldest first. */
  private thread(): TopicPart[] {
    return this.d.agents().map((agentId) => ({ agentId, from: 0 }));
  }

  /** The topic's last lines, and the thread's last reply in its place: the person may answer that one next. */
  private topicLines(parts: readonly TopicPart[]): TranscriptLine[] {
    const lines = this.lines(parts, enough);
    const reply = this.lines(this.thread(), hasReply).findLast((l) => l.kind === 'reply');
    if (!reply || lines.some((l) => l.key === reply.key)) return lines;
    const at = lines.findIndex((l) => l.at > reply.at);
    return at < 0 ? [...lines, reply] : lines.toSpliced(at, 0, reply);
  }

  /** The last lines of these parts (oldest first), oldest first: back until `stop` has what it needs, over earlier agents too. */
  private lines(parts: readonly TopicPart[], stop: (lines: readonly TranscriptLine[]) => boolean): TranscriptLine[] {
    let lines: TranscriptLine[] = [];
    let pages = 0;
    for (const { agentId, from, to } of parts.toReversed()) {
      let events: AgentEvent[] = [];
      let own: TranscriptLine[] = [];
      for (let more = true; more && pages < PAGES && !stop([...own, ...lines]); pages++) {
        const limit = this.d.pageSize ?? HANDOVER_PAGE;
        const before = events[0]?.seq ?? (to === undefined ? undefined : to + 1);
        const page = this.d.events(agentId, { ...(before === undefined ? {} : { beforeSeq: before }), limit });
        more = page.length === limit && page[0]!.seq > from;
        // Read again as a whole: the names an action shows, and its outcome, can be on another page.
        events = [...page.filter((e) => e.seq >= from), ...events];
        own = transcriptLines(events);
      }
      lines = [...own, ...lines];
      if (pages >= PAGES || stop(lines)) break;
    }
    return lines;
  }
}

function hasReply(lines: readonly TranscriptLine[]): boolean {
  return lines.some((l) => l.kind === 'reply');
}

function enough(lines: readonly TranscriptLine[]): boolean {
  return lines.filter((l) => l.kind === 'person').length > HANDOVER_LIMITS.messages && hasReply(lines);
}
