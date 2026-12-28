/**
 * Plan with an agent… (kanban-boards.md › Plan with an agent): the board header's dialog. The person
 * gives a goal and, optionally, files of the project or artifacts as context and screenshots (pasted or
 * dropped into the goal, or Add image), which go with the agent's first message; main starts the board's
 * artifact agent in planning mode (`artifacts.planBoard`) with a brief it builds itself. The agent reads
 * the project read-only and adds cards to the board's first column without a role; nothing reaches the
 * queue or starts until a person moves it there.
 *
 * A design's Plan the build… (screen-artifacts.md › Plan the build) opens it with the goal and the design
 * as a context chip filled in (both editable) and, when the project has several boards, a board select
 * (`boardField`).
 *
 * Changes since (designSince.ts): for each design in the context, a select under the Context row with the
 * version the planner lists the design's changes from, guessed from the design's last plan or this
 * board's cards linking it, and what changed since then. `designGoal` keeps the goal in step with the
 * first design's choice until the person edits it.
 *
 * The planning agent starts alongside the board's live conversations (ADR 0017, amendment 2026-12-07):
 * they keep going, and the dialog says so and where to switch. At `MAX_LIVE_ARTIFACT_CONVERSATIONS` it
 * says which one to end first, before Start (which is off).
 *
 * Model: the model and effort the planner runs on (Claude Code only: planning runs on Claude Code),
 * preselected to the project's (or the default) lead slot, as the Agent panel's new-conversation pickers.
 * `model` goes to main only when the person picked something else: left alone, main keeps the project's
 * own model strategy (which may lead with one model and give subagents another).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  artifactConversationCapMessage,
  BOARD_PLAN_LIMITS,
  boardPlanColumn,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  resolveRoles,
  type AgentSummary,
  type BoardPlanSource,
  type ArtifactMeta,
  type ContextChip,
  type KanbanBoard,
  type ModelSlot,
} from '@oide/protocol';
import { Button, Dialog, TextArea } from '@oide/ui';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments } from '../../../components/Attachments';
import { ModelPickers } from '../../../components/ModelPickers';
import { invokeOr, ipcErrorMessage, modEnterLabel, oide } from '../../../lib/bridge';
import { useTouch } from '../../../lib/phone';
import { useKeyboardOpen } from '../../../lib/viewport';
import { useSettings } from '../../../stores/settings';
import { defaultLeadSlot, useArtifactAgent } from '../AgentPanel';
import { conversationTabs, conversationToEnd } from '../model';
import { ContextChips } from '../../Spawn/components/ContextChips';
import { DesignSinceField, useSinceDesigns } from './DesignSinceField';
import { defaultDesignSince, sinceChoice } from './designSince';

export interface PlanDialogProps {
  meta: ArtifactMeta;
  board: KanbanBoard;
  /** Where it was opened: the board header (default), the Agent panel's empty state or a design (telemetry only). */
  source?: BoardPlanSource;
  /** The goal and context the dialog opens with (a design's Plan the build…); the person can change both. */
  initialGoal?: string;
  initialContext?: readonly ContextChip[];
  /** Above the goal: which board the cards go to (a design's Plan the build…). */
  boardField?: ReactNode;
  /**
   * The board just picked in `boardField` is still being read, so `meta` and `board` are the previous
   * one's: Start (and Changes since, guessed from the board) waits; the goal and context stay editable.
   */
  boardLoading?: boolean;
  /**
   * The goal for the first design in the context and its Changes since (`since` null: the whole
   * design), shown while the person has not edited the goal (a design's Plan the build…).
   */
  designGoal?: (design: { title: string; version: number; since: number | null }) => string;
  /**
   * Under the board: a design's "Already on N cards" choice. `followGoal` drops the person's edits to the
   * goal so it follows `designGoal` again (the choice changes the goal). `covered.mode` goes to main with
   * the plan (the brief lists the design's cards; telemetry) while the design is still in the context:
   * main lists cards only for the designs there.
   */
  notice?: (followGoal: () => void) => ReactNode;
  covered?: { mode: 'missing' | 'all'; design: { id: string; title: string } };
  onClose: () => void;
  /** The planning agent started (the board's Agent panel selects it); `alongside`: the live conversations that keep going. */
  onStarted: (agent: AgentSummary, alongside: readonly AgentSummary[]) => void;
}

const PLAN_KINDS = ['artifact', 'file'] as const;
const MODEL_TIP = 'The model and effort the planning agent runs on.';

const sameSlot = (a: ModelSlot, b: ModelSlot) => a.model === b.model && (a.effort ?? null) === (b.effort ?? null);

/** The project's focus preset (its .oide/config.json under trust), as Spawn and the Agent panel use it; undefined until read. */
function useProjectPresetId(projectId: string | undefined): string | undefined {
  const [presetId, setPresetId] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!projectId) return;
    let on = true;
    void invokeOr('settings.forProject', { projectId }, null).then(
      (d) => on && d && setPresetId(d.presetId),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [projectId]);
  return presetId;
}

export function PlanDialog({ meta, board, source = 'header', initialGoal = '', initialContext = [], boardField, boardLoading = false, designGoal, notice, covered, onClose, onStarted }: PlanDialogProps) {
  const touch = useTouch();
  const keyboard = useKeyboardOpen();
  const [typed, setTyped] = useState<string | null>(null);
  const [context, setContext] = useState<ContextChip[]>(() => [...initialContext]);
  // Changes since: the person's pick per design (missing: the default, which follows the board).
  const [picked, setPicked] = useState<Record<string, number | null>>({});
  const sinceDesigns = useSinceDesigns(context);
  const designs = sinceDesigns.designs.map((d) => {
    const def = defaultDesignSince(d, board);
    return { design: d, def, since: d.id in picked ? picked[d.id]! : def.version };
  });
  const first = designs[0];
  const goal = typed ?? (designGoal && first ? designGoal({ title: first.design.title, version: first.design.version, since: first.since }) : initialGoal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const atts = useAttachments({ disabled: busy });
  // Model: the project's lead slot until the person picks another; only a different pick is sent.
  const settings = useSettings((s) => s.settings);
  const presetId = useProjectPresetId(meta.projectId);
  const defaultSlot = defaultLeadSlot(settings, presetId);
  const [slot, setSlot] = useState<ModelSlot | null>(null);
  const model = slot ?? defaultSlot;
  const modelChanged = slot !== null && !sameSlot(slot, defaultSlot);
  const modelHintId = useId();
  // The board's live conversations keep going next to the planning one, up to the cap.
  const { live } = useArtifactAgent(meta.id);
  const full = live.length >= MAX_LIVE_ARTIFACT_CONVERSATIONS;
  const column = boardPlanColumn(board);
  const queue = board.columns.find((c) => c.id === resolveRoles(board).queue);
  const coveredInContext = !!covered && context.some((c) => c.kind === 'artifact' && c.id === covered.design.id);
  // "Plan only what's not covered" without the design in the context: the brief would not list its cards.
  const coveredLost = covered?.mode === 'missing' && !coveredInContext;
  const canStart = !boardLoading && !!column && !!meta.projectId && !full && goal.trim() !== '' && !busy && !atts.busy && !sinceDesigns.loading && !coveredLost;

  const start = async () => {
    if (!canStart) return;
    setBusy(true);
    setError(null);
    try {
      const agent = await oide.invoke('artifacts.planBoard', {
        id: meta.id,
        goal: goal.trim(),
        // ContextChips holds at most BOARD_PLAN_LIMITS.context chips, so every chip shown is sent.
        context,
        source,
        ...(covered && coveredInContext ? { covered: covered.mode } : {}),
        ...(atts.attachments.length ? { attachments: atts.attachments } : {}),
        ...(designs.some((d) => d.since !== null) ? { designSince: designs.flatMap((d) => (d.since === null ? [] : [{ id: d.design.id, version: d.since }])) } : {}),
        ...(first ? { designSinceChoice: sinceChoice(first.def, first.since) } : {}),
        ...(modelChanged ? { model } : {}),
      });
      onStarted(
        agent,
        live.filter((a) => a.id !== agent.id),
      );
    } catch (err) {
      // `busy`: another conversation started between the dialog's render and Start (main names the cap).
      setError(ipcErrorMessage(err));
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
      // By touch the focus would open the keyboard over the rest of the form.
      initialFocus={touch ? undefined : goalRef}
      // With the keyboard open the goal needs its room.
      description={
        keyboard ? undefined : (
        <>
          An agent reads the project and this board, then adds cards to {where}: why, what to build, acceptance criteria, priority, effort and what
          each one waits for. {queue ? <>Nothing reaches {queue.name} or starts until you move it there.</> : 'It never moves cards or starts agents.'}
        </>
        )
      }
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void start()} disabled={!canStart}>
            {busy ? 'Starting…' : atts.busy ? 'Attaching…' : 'Start planning'}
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
        {boardField}
        {notice?.(() => setTyped(null))}
        <div className="flex flex-col gap-2" {...atts.dropProps}>
          <TextArea
            ref={goalRef}
            label="Goal"
            rows={4}
            value={goal}
            maxLength={BOARD_PLAN_LIMITS.goal}
            placeholder={atts.dragging ? 'Drop to attach' : "Add single sign-on with the company's identity provider"}
            hint={touch ? 'What you want, in a few sentences.' : `What you want, in a few sentences. Paste a screenshot to show it. ${modEnterLabel()} starts.`}
            onChange={(e) => setTyped(e.target.value)}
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
            max={BOARD_PLAN_LIMITS.context}
            exclude={[meta.id]}
            tip={false}
            trailing={
              <>
                <AttachFileButton state={atts} variant="pill" label="Add image" disabled={busy} />
                <SketchButton state={atts} surface="plan" variant="pill" disabled={busy} />
              </>
            }
          />
        )}
        <div role="group" aria-label="Planning model" className="flex gap-1.5 flex-wrap items-center">
          <span className="text-[12px] text-ink-3">Model:</span>
          <ModelPickers provider="claude" slot={model} onChange={setSlot} disabled={busy} hintId={modelHintId} hint={MODEL_TIP} />
          <span id={modelHintId} className="sr-only">
            {MODEL_TIP}
          </span>
        </div>
        {designs.map((d) => (
          <DesignSinceField
            key={d.design.id}
            design={d.design}
            def={d.def}
            value={d.since}
            named={designs.length > 1}
            disabled={busy || boardLoading}
            onChange={(v) => setPicked((p) => ({ ...p, [d.design.id]: v }))}
          />
        ))}
        {coveredLost && (
          <p role="alert" className="m-0 text-[12.5px] text-warn">
            {covered.design.title} is no longer in the context, so the planner would not get the cards it is already on. Add it back, or choose Plan the whole design
            again.
          </p>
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
        {full ? (
          <p role="alert" className="m-0 text-[12.5px] text-warn">
            {artifactConversationCapMessage(conversationToEnd(live)?.title)}
          </p>
        ) : (
          live.length > 0 && (
            <p role="status" className="m-0 text-[12.5px] text-ink-2">
              <KeepsGoing live={live} /> Switch between conversations at the top of the Agent panel.
            </p>
          )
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

/** "**A** keeps going." / "**A** and **B** keep going." (oldest first, as the switcher's tabs). */
function KeepsGoing({ live }: { live: readonly AgentSummary[] }) {
  const tabs = conversationTabs(live);
  return (
    <>
      {tabs.map((a, i) => (
        <span key={a.id}>
          {i > 0 && (i === tabs.length - 1 ? ' and ' : ', ')}
          <strong className="text-ink-2 font-semibold">{a.title}</strong>
        </span>
      ))}
      {tabs.length === 1 ? ' keeps going.' : ' keep going.'}
    </>
  );
}
