/**
 * Plan with an agent… (kanban-boards.md › Plan with an agent): the board header's dialog. The person
 * gives a goal and, optionally, files of the project or artifacts as context and screenshots (pasted or
 * dropped into the goal, or Add image), which go with the agent's first message; main starts the board's
 * artifact agent in planning mode (`artifacts.planBoard`) with a brief it builds itself. The agent reads
 * the project read-only and adds cards to the board's first column without a role; nothing reaches the
 * queue or starts until a person moves it there.
 *
 * The board's current conversation (its Agent panel) ends when planning starts and stays in the panel's
 * History. The dialog says so before Start: an idle one makes the button Start new conversation; one
 * still mid-turn (or a `busy` answer: it started a turn after the dialog opened) makes it Stop and plan
 * (`stop: true`, main stops it and waits for its turn to end).
 */
import { useRef, useState } from 'react';
import { BOARD_PLAN_LIMITS, boardPlanColumn, resolveRoles, type AgentSummary, type BoardPlanSource, type ArtifactMeta, type ContextChip, type KanbanBoard } from '@oide/protocol';
import { Button, Dialog, TextArea } from '@oide/ui';
import { AttachFileButton, AttachmentTray, useAttachments } from '../../../components/Attachments';
import { ipcErrorCode, ipcErrorMessage, modEnterLabel, oide } from '../../../lib/bridge';
import { useArtifactAgent } from '../AgentPanel';
import { isAgentWorking } from '../model';
import { ContextChips } from '../../Spawn/components/ContextChips';

export interface PlanDialogProps {
  meta: ArtifactMeta;
  board: KanbanBoard;
  /** Where it was opened: the board header (default) or the Agent panel's empty state (telemetry only). */
  source?: BoardPlanSource;
  onClose: () => void;
  /** The planning agent started (the board's Agent panel shows it); `ended`: the conversation it replaced (now in History). */
  onStarted: (agent: AgentSummary, ended?: AgentSummary) => void;
}

const PLAN_KINDS = ['artifact', 'file'] as const;

export function PlanDialog({ meta, board, source = 'header', onClose, onStarted }: PlanDialogProps) {
  const [goal, setGoal] = useState('');
  const [context, setContext] = useState<ContextChip[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const atts = useAttachments({ disabled: busy });
  // The board's chat still on a turn: planning stops it first (asked here), it stays in History.
  const live = useArtifactAgent(meta.id);
  const [mustStop, setMustStop] = useState(false);
  const working = (live ? isAgentWorking(live.status) : false) || mustStop;
  const column = boardPlanColumn(board);
  const queue = board.columns.find((c) => c.id === resolveRoles(board).queue);
  const canStart = !!column && !!meta.projectId && goal.trim() !== '' && !busy && !atts.busy;

  const start = async () => {
    if (!canStart) return;
    setBusy(true);
    setError(null);
    try {
      const agent = await oide.invoke('artifacts.planBoard', {
        id: meta.id,
        goal: goal.trim(),
        context: context.slice(0, BOARD_PLAN_LIMITS.context),
        source,
        ...(atts.attachments.length ? { attachments: atts.attachments } : {}),
        ...(working ? { stop: true } : {}),
      });
      onStarted(agent, live && live.id !== agent.id ? live : undefined);
    } catch (err) {
      // It started working between the dialog's render and Start: say so and offer Stop and plan.
      if (ipcErrorCode(err) === 'busy' && !working) setMustStop(true);
      else setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  const where = column ? <strong className="text-ink-2 font-semibold">{column.name}</strong> : 'the first column';
  return (
    <Dialog
      open
      onClose={onClose}
      title="Plan with an agent"
      width={560}
      position="top"
      initialFocus={goalRef}
      description={
        <>
          An agent reads the project and this board, then adds cards to {where}: why, what to build, acceptance criteria, priority, effort and what
          each one waits for. {queue ? <>Nothing reaches {queue.name} or starts until you move it there.</> : 'It never moves cards or starts agents.'}
        </>
      }
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant={working ? 'danger' : 'primary'} onClick={() => void start()} disabled={!canStart}>
            {busy ? 'Starting…' : atts.busy ? 'Attaching…' : working ? 'Stop and plan' : live ? 'Start new conversation' : 'Start planning'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 px-5 pt-4 pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <div className="flex flex-col gap-2" {...atts.dropProps}>
          <TextArea
            ref={goalRef}
            label="Goal"
            rows={4}
            value={goal}
            maxLength={BOARD_PLAN_LIMITS.goal}
            placeholder={atts.dragging ? 'Drop to attach' : "Add single sign-on with the company's identity provider"}
            hint={`What you want, in a few sentences. Paste a screenshot to show it. ${modEnterLabel()} starts.`}
            onChange={(e) => setGoal(e.target.value)}
            onPaste={atts.onPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void start();
              }
            }}
          />
          <AttachmentTray state={atts} />
        </div>
        {meta.projectId && (
          <ContextChips
            value={context}
            onChange={setContext}
            projectId={meta.projectId}
            kinds={PLAN_KINDS}
            tip={false}
            trailing={<AttachFileButton state={atts} variant="pill" label="Add image" disabled={busy} />}
          />
        )}
        {!meta.projectId && (
          <p role="alert" className="m-0 text-[12.5px] text-warn">
            This board belongs to no project, so there is no code to read. Create the board in a project to plan with an agent.
          </p>
        )}
        {!column && (
          <p role="alert" className="m-0 text-[12.5px] text-warn">
            Every column is the queue or done. Add a column for proposed cards first (Columns and properties).
          </p>
        )}
        {(working || live) && (
          <p role="status" className="m-0 text-[12.5px] text-ink-2">
            {live ? <strong className="font-semibold">{live.title}</strong> : "The board's current conversation"}
            {working
              ? ' is working now. Stop and plan ends its turn and starts a new conversation. The earlier one stays in History.'
              : " is this board's current conversation. Starting planning ends it and starts a new one. The earlier one stays in History."}
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 text-[12.5px] text-bad">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
