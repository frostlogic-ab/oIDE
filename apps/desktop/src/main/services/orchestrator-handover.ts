import {
  activePlan,
  HANDOVER_LIMITS,
  orchestratorHandover,
  transcriptLines,
  type AgentEvent,
  type AgentStatus,
  type AgentSummary,
  type OrchestratorPlans,
  type OrchestratorWish,
  type TranscriptLine,
} from '@oide/protocol';

/**
 * The handover note a fresh orchestrator session starts from (ADR 0059, wiki orchestrator.md › The handover note): gathers
 * what `orchestratorHandover` writes it from. The thread's last lines come from the stored events of every orchestrator
 * agent, with the panel's own line builder, so notices, quiet replies and oIDE's own blocks are never in it.
 *
 * Ask for it while no turn runs and before the person's next words are sent: every request in it reads as handled.
 * Nothing sends it yet.
 */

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
  pageSize?: number;
}

export class OrchestratorHandoverService {
  constructor(private readonly d: OrchestratorHandoverDeps) {}

  /** The note, as things stand now. */
  note(): string {
    const plan = activePlan(this.d.plans());
    const open = plan?.steps.some((s) => s.state === 'todo' || s.state === 'doing');
    return orchestratorHandover({
      lines: this.lines(),
      ...(plan && open ? { plan } : {}),
      work: this.d
        .summaries()
        .filter((s) => this.d.handedOff.has(s.id) && !s.archived && !ENDED.has(s.status))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => ({ agentId: s.id, ...(s.artifactId ? { artifactId: s.artifactId } : {}), title: s.title, status: s.status })),
      wishes: this.d.wishes(),
    });
  }

  /** The thread's last lines, oldest first: back to enough of the person's messages, over earlier agents too. */
  private lines(): TranscriptLine[] {
    let lines: TranscriptLine[] = [];
    let pages = 0;
    for (const agentId of this.d.agents().reverse()) {
      let events: AgentEvent[] = [];
      let own: TranscriptLine[] = [];
      for (let more = true; more && pages < PAGES && !enough([...own, ...lines]); pages++) {
        const limit = this.d.pageSize ?? HANDOVER_PAGE;
        const page = this.d.events(agentId, { ...(events[0] ? { beforeSeq: events[0].seq } : {}), limit });
        more = page.length === limit;
        // Read again as a whole: the names an action shows, and its outcome, can be on another page.
        events = [...page, ...events];
        own = transcriptLines(events);
      }
      lines = [...own, ...lines];
      if (pages >= PAGES || enough(lines)) break;
    }
    return lines;
  }
}

function enough(lines: readonly TranscriptLine[]): boolean {
  return lines.filter((l) => l.kind === 'person').length > HANDOVER_LIMITS.messages && lines.some((l) => l.kind === 'reply');
}
