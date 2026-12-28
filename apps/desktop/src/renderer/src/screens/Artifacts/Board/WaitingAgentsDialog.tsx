/**
 * "Show them" beside the Autopilot line at the review limit (autopilot.md › UI): the agents main counted as waiting for the
 * person (`AutopilotBoardStatus.waitingForYou`), on every board and project, and what each waits for. A row opens the agent
 * where that is dealt with. It reads the status main pushes, so an agent that no longer waits leaves the open list.
 */
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { AutopilotPersonWait } from '@oide/protocol';
import { Dialog } from '@oide/ui';
import { returnToBoard } from '../../../lib/projectSettings';
import { trackWaitingList } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useAutopilot } from '../../../stores/autopilot';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';

const PERSON_WAIT_TEXT: Record<AutopilotPersonWait, string> = {
  review: 'Waits for your review',
  needs_person: 'Changes files that always need your review',
  question: 'Waits for your answer',
  permission: 'Waits for a permission',
  error: 'Stopped on an error',
  turn_ended: 'Ended its turn without submitting or asking',
  budget: 'Over its budget per card, waits for you to continue it',
  job: 'Has waited over an hour on a command it left running',
  gate_failed: 'Its verification gate failed',
  checks_missing: "The project's checks did not run on its work",
  checks_list: "Waits for you to accept the project's checks",
};

/** Finished work is dealt with in Review; everything else in the conversation. */
const IN_REVIEW: ReadonlySet<AutopilotPersonWait> = new Set(['review', 'needs_person']);

export function WaitingAgentsDialog({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const status = useAutopilot((s) => s.boards[boardId]);
  const paused = useAutopilot((s) => s.paused);
  const byId = useAgents((s) => s.byId);
  const projects = useProjects((s) => s.list);
  const first = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const waiting = !paused && status?.holding === 'review_wip' ? status.waitingForYou : undefined;
  const agents = waiting?.agents ?? [];
  const more = (waiting?.count ?? 0) - agents.length;

  // The focused row left the list: keep the focus in the dialog, or Esc and Tab stop working.
  useEffect(() => {
    if (document.activeElement === document.body) (first.current ?? body.current)?.focus();
  }, [agents.length]);

  const open = (id: string, wait: AutopilotPersonWait) => {
    trackWaitingList({ action: 'open_agent', wait });
    onClose();
    returnToBoard(boardId);
    navigate(IN_REVIEW.has(wait) ? 'review' : 'focus', { agentId: id });
  };

  // In the body: the board header is a size container, which a fixed child would be placed in.
  return createPortal(
    <Dialog
      open
      onClose={onClose}
      title="Agents that wait for you"
      description={waiting ? `Autopilot starts nothing while ${waiting.limit} or more of its agents wait for you, on any board or project.` : undefined}
      width={560}
      showClose
      initialFocus={first}
    >
      <div ref={body} tabIndex={-1} className="flex flex-col gap-2 outline-none" data-testid="waiting-agents">
        {!waiting && (
          <p role="status" className="m-0 text-[12.5px] text-ink-2">
            The review limit no longer holds Autopilot on this board.
          </p>
        )}
        {agents.length > 0 && (
          <ul aria-label="Agents that wait for you" className="m-0 p-0 list-none flex flex-col gap-1">
            {agents.map(({ id, wait }, i) => {
              const agent = byId[id];
              const project = agent && (projects.find((p) => p.id === agent.projectId)?.name ?? 'A closed project');
              return (
                <li key={id}>
                  <button
                    ref={i === 0 ? first : undefined}
                    type="button"
                    onClick={() => open(id, wait)}
                    title={IN_REVIEW.has(wait) ? 'Open in Review' : 'Open in Focus'}
                    className="w-full flex flex-col items-start gap-0.5 px-3 py-2 touch:min-h-11 rounded-md border border-line-2 bg-panel text-left cursor-pointer hover:bg-selected focus-visible:bg-selected"
                  >
                    <span className="w-full text-[13px] text-ink wrap-anywhere">{agent?.title ?? 'An agent that is not loaded'}</span>
                    <span className="w-full text-[12px] text-ink-3 wrap-anywhere">
                      {project && `${project} · `}
                      <span className="text-warn">{PERSON_WAIT_TEXT[wait]}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {more > 0 && <p className="m-0 text-[12.5px] text-ink-3">and {more} more</p>}
      </div>
    </Dialog>,
    document.body,
  );
}
