import { useLayoutEffect, useState, type ReactNode } from 'react';
import type { ArtifactMeta } from '@oide/protocol';
import { Icon, SegmentedControl, StatusDot, agentStatusMeta, cn, isPhone } from '@oide/ui';
import { plural } from '../../lib/format';
import { artifactAgentWaits, useAgents } from '../../stores/agents';
import { usePhone } from '../../lib/phone';
import { AgentPanel, AgentPanelStrip, useArtifactAgent, type AgentPanelProps } from './AgentPanel';
import { useArtifactFeedback, usePins, type ArtifactPart } from './feedbackStore';
import { artifactAgentOf, unsentPins } from './model';

/**
 * What a phone shows of an open artifact, one at a time (screen-artifacts.md › An open artifact on a phone): the artifact, or its agent.
 * It opens on the artifact, unless a link asked for the agent (`setPanelOpen` before the screen opened) or a conversation
 * waits for an answer, which is then the one shown.
 */
export function useArtifactPart(artifactId: string): ArtifactPart {
  const part = useArtifactFeedback((s): ArtifactPart => (s.agentPart === artifactId ? 'agent' : 'artifact'));
  const [opening] = useState((): { part: ArtifactPart; waiting?: string } => {
    if (part === 'agent') return { part };
    const ui = useArtifactFeedback.getState();
    const waiting = artifactAgentOf(Object.values(useAgents.getState().byId), artifactId, ui.conversation[artifactId]).live.find(artifactAgentWaits);
    return waiting ? { part: 'agent', waiting: waiting.id } : { part };
  });
  useLayoutEffect(() => {
    const ui = useArtifactFeedback.getState();
    // Beside the artifact nothing opens by itself: a wide window keeps the conversation it had.
    if (opening.waiting && isPhone()) ui.selectConversation(artifactId, opening.waiting);
    ui.showPart(artifactId, opening.part);
    return () => useArtifactFeedback.getState().showPart(artifactId, 'artifact');
  }, [artifactId, opening]);
  return part;
}

/**
 * The agent's side of an open artifact: the Agent panel or, collapsed, its strip. On a phone the panel is a part of the
 * screen: always mounted, so an attached file or a half-written answer is still there after a look at the artifact.
 */
export function AgentSide({ part, ...props }: { part: ArtifactPart } & Omit<AgentPanelProps, 'onCollapse' | 'shown'>) {
  const phone = usePhone();
  const panelOpen = useArtifactFeedback((s) => s.panelOpen);
  const setOpen = (open: boolean) => useArtifactFeedback.getState().setPanelOpen(props.meta.id, open);
  if (!phone && !panelOpen) return <AgentPanelStrip meta={props.meta} onExpand={() => setOpen(true)} />;
  return <AgentPanel {...props} shown={part === 'agent'} onCollapse={() => setOpen(false)} />;
}

/**
 * The switch under the header on a phone: the artifact (by its kind) and Agent, with a mark while a conversation waits for the person.
 * `views`: the artifact's own views (Preview, Code, …), in the same row while the artifact shows. They scroll sideways in what room
 * the switch leaves, and the switch stays where it is when they go. `inHeader`: a turned phone has no height for a row more, so they
 * stand in the header's (its `switches`).
 */
export function ArtifactPartSwitch({ meta, label, part, views, inHeader }: { meta: ArtifactMeta; label: string; part: ArtifactPart; views?: ReactNode; inHeader?: boolean }) {
  const { live, selected } = useArtifactAgent(meta.id);
  const waiting = live.find(artifactAgentWaits);
  const agent = waiting ?? selected;
  const pins = unsentPins(usePins(meta.id)).length;
  return (
    <div className={cn('flex items-center gap-2', inHeader ? 'min-w-0' : 'shrink-0 px-2 py-1 border-b border-line bg-panel')} data-testid="artifact-switches">
      <SegmentedControl<ArtifactPart>
        label="Part of the artifact"
        className={cn('shrink-0', !views && !inHeader && 'flex! w-full *:flex-1')}
        value={part}
        onChange={(p) => useArtifactFeedback.getState().showPart(meta.id, p)}
        options={[
          { value: 'artifact', label },
          {
            value: 'agent',
            label: (
              <span className="inline-flex items-center gap-1.5">
                {agent && <StatusDot status={agent.status} size={7} />}
                Agent
                {agent && <span className="sr-only">, {agentStatusMeta(agent.status).label}</span>}
                {waiting && (
                  <>
                    <span aria-hidden="true" data-testid="agent-needs-you" className="h-4 px-1.5 rounded-full bg-warn text-ground text-[10px] leading-4 font-semibold">
                      !
                    </span>
                    <span className="sr-only">, needs you</span>
                  </>
                )}
                {pins > 0 && (
                  <span className="inline-flex items-center gap-1 text-ink-3">
                    <Icon name="comment" size={12} />
                    <span aria-hidden="true">{pins}</span>
                    <span className="sr-only">, {plural(pins, 'comment')} not sent</span>
                  </span>
                )}
              </span>
            ),
          },
        ]}
      />
      {views && part === 'artifact' && <div className="flex-1 min-w-0 flex">{views}</div>}
    </div>
  );
}
