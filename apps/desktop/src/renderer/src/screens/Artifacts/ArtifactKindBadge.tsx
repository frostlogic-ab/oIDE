/**
 * The Artifacts grid card's type badge (screen-artifacts.md › Artifacts grid): an icon, a label and a colour per type,
 * at the start of the card's second line so the title keeps its width. The type is `kindTabOf`'s, so a research record
 * (stored as a doc) reads "Research". No type uses a status tone (`ok`, `warn`, `bad`, `review`): the same card can
 * show "Unsaved" or a live agent.
 */
import { Badge, type BadgeTone, type IconName } from '@oide/ui';
import type { ArtifactMeta } from '@oide/protocol';
import { KIND_LABEL, kindTabOf } from './model';

const KIND_BADGE: Record<ReturnType<typeof kindTabOf>, { icon: IconName; label: string; tone: BadgeTone }> = {
  design: { icon: 'frame', label: KIND_LABEL.design, tone: 'pink' },
  doc: { icon: 'file', label: KIND_LABEL.doc, tone: 'neutral' },
  research: { icon: 'research', label: 'Research', tone: 'accent' },
  whiteboard: { icon: 'whiteboard', label: KIND_LABEL.whiteboard, tone: 'violet' },
  board: { icon: 'board', label: KIND_LABEL.board, tone: 'brown' },
};

export function ArtifactKindBadge({ meta }: { meta: Pick<ArtifactMeta, 'kind' | 'research'> }) {
  const { icon, label, tone } = KIND_BADGE[kindTabOf(meta)];
  return (
    <Badge tone={tone} icon={icon} className="shrink-0 align-middle">
      {label}
    </Badge>
  );
}
