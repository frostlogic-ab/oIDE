/**
 * A research record's own marks in the Artifacts screen (screen-artifacts.md › Research records, ADR 0056): a record is
 * stored as a doc, so these set it apart from the docs.
 *
 * - `ResearchBadge`: the grid card's "Research" badge, in place of the kind on its second line so the title keeps its
 *   width (an inline stroke icon, accent text on the card: over 4.5:1).
 * - `ResearchQuestion`: the details pane's question (cut at 300 characters, the whole in its `title`) and, when the
 *   artifact the research was started on still exists, "Started from <title>" as a link that opens it.
 * - `ResearchStrip`: the open view's strip under the header, from the record's live conversations: "Researching…"
 *   while one is on a turn, "The research agent has a question for you" with Answer while one waits; nothing else.
 *   Answer goes to the question (`goToQuestion`): the Agent panel shows that conversation, focus where the answer goes.
 *   It sits under the header's first row, so it never changes that row's height.
 */
import { Badge, Button } from '@oide/ui';
import type { ResearchInfo } from '@oide/protocol';
import { useArtifactFeedback } from '../feedbackStore';
import { researchQuestionShown, researchStripState } from '../model';
import { ArtifactHeaderStrip } from '../ArtifactHeader';
import { useArtifactAgent } from '../AgentPanel';

export function ResearchBadge() {
  return (
    <Badge tone="accent" icon="research" className="shrink-0 align-middle">
      Research
    </Badge>
  );
}

export function ResearchQuestion({ research, from, onOpenFrom }: { research: ResearchInfo; from?: { id: string; title: string } | undefined; onOpenFrom: (id: string) => void }) {
  return (
    <section aria-labelledby="art-research-question" className="flex flex-col gap-1.5">
      <h3 id="art-research-question" className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
        Question
      </h3>
      <p className="m-0 text-[12.5px] text-ink-2 leading-[1.5] whitespace-pre-line break-words" title={research.question}>
        {researchQuestionShown(research.question)}
      </p>
      {from && (
        <p className="m-0 text-[12px] text-ink-3">
          Started from{' '}
          <button type="button" onClick={() => onOpenFrom(from.id)} className="p-0 border-0 bg-transparent text-link text-[12px] cursor-pointer hover:underline focus-visible:underline">
            {from.title}
          </button>
        </p>
      )}
    </section>
  );
}

export function ResearchStrip({ artifactId }: { artifactId: string }) {
  const { live } = useArtifactAgent(artifactId);
  const s = researchStripState(live);
  if (!s) return null;
  if (s.state === 'working') {
    return (
      <ArtifactHeaderStrip label="Research">
        <span role="status" className="flex items-center gap-2 min-w-0 text-ink-2">
          <span aria-hidden="true" className="shrink-0 w-2 h-2 rounded-full bg-ok animate-pulse" />
          <span className="truncate">Researching… the record updates as the agent writes</span>
        </span>
      </ArtifactHeaderStrip>
    );
  }
  const answer = () => useArtifactFeedback.getState().goToQuestion(artifactId, s.agent.id);
  return (
    <ArtifactHeaderStrip label="Research">
      <span role="status" className="flex-1 min-w-0 truncate text-warn">
        The research agent has a question for you
      </span>
      <Button size={28} onClick={answer} className="shrink-0">
        Answer
      </Button>
    </ArtifactHeaderStrip>
  );
}
