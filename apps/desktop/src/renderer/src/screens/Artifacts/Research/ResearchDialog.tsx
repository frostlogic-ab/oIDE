/**
 * Research with an agent… (research.md, screen-artifacts.md › Research with an agent): the person asks a
 * question, says what they already know and where to look (artifacts, files of the project, links and
 * screenshots), and main creates a research record and starts its research agent (`artifacts.startResearch`).
 * The agent reads the project read-only, searches and reads the web and works with subagents; it writes
 * only its record, never cards. Built like Plan with an agent… (Board/PlanDialog.tsx): the same parts,
 * focus handling and keys.
 *
 * Opened from the Artifacts screen's header (in its current folder), a board's header and its Agent
 * panel's intro (the board as `from`), and the Command bar. Each sends its `source` (telemetry only).
 *
 * Model: preselected to the project's lead slot; only a different pick goes to main as `model`, so left
 * alone main keeps the project's own model strategy. A refusal keeps everything typed and shows main's message.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { PERMISSION_MODE_LABELS, RESEARCH_LIMITS, type AgentSummary, type ArtifactMeta, type ContextChip, type ModelSlot, type PermissionMode, type ResearchDepth } from '@oide/protocol';
import { Button, Dialog, Select, TextArea } from '@oide/ui';
import { AttachFileButton, AttachmentTray, useAttachments } from '../../../components/Attachments';
import { ModelPickers } from '../../../components/ModelPickers';
import { invokeOr, ipcErrorMessage, modEnterLabel, oide } from '../../../lib/bridge';
import { useTouch } from '../../../lib/phone';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { toast } from '../../../stores/ui';
import { ContextChips } from '../../Spawn/components/ContextChips';
import { defaultLeadSlot } from '../AgentPanel';
import { LocationField } from '../Dialogs';
import { openArtifactAgent } from '../openArtifactAgent';
import { useResearchDialog, type ResearchRequest } from './researchStore';

export interface ResearchDialogProps extends ResearchRequest {
  onClose: () => void;
  /**
   * Show the new record (default: `openArtifactAgent` on its research conversation). The Artifacts screen
   * reloads its list first, since it opens only an artifact its list has.
   */
  onStarted?: (meta: ArtifactMeta, agent: AgentSummary) => void | Promise<void>;
}

const RESEARCH_KINDS = ['artifact', 'file', 'url'] as const;
const MODEL_TIP = 'The model and effort the research agent runs on.';
const QUESTION_HINT = 'Say what you want to find out and what you already know. The agent asks when something important is missing.';
/** Modes in which the research agent asks before each web search and page it reads. */
const ASKING_MODES: readonly PermissionMode[] = ['default', 'plan'];

const DEPTHS: ReadonlyArray<{ value: ResearchDepth; label: string; desc: string }> = [
  { value: 'thorough', label: 'Thorough', desc: 'Several threads in parallel, key claims checked against their sources' },
  { value: 'quick', label: 'Quick', desc: 'One or two threads, no checking pass' },
];

const sameSlot = (a: ModelSlot, b: ModelSlot) => a.model === b.model && (a.effort ?? null) === (b.effort ?? null);

/** The project's focus preset and Claude Code default mode (settings.forProject); undefined until read. */
function useProjectDefaults(projectId: string | undefined): { presetId: string; mode: PermissionMode } | undefined {
  const [d, setD] = useState<{ projectId: string; presetId: string; mode: PermissionMode } | undefined>(undefined);
  useEffect(() => {
    if (!projectId) return;
    let on = true;
    void invokeOr('settings.forProject', { projectId }, null).then(
      (r) => on && r && setD({ projectId, presetId: r.presetId, mode: r.defaultMode }),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [projectId]);
  return d && d.projectId === projectId ? d : undefined;
}

/** Shows a started research: its record, with the Agent panel on the research conversation. */
export function showResearch(meta: ArtifactMeta, agent: AgentSummary): void {
  openArtifactAgent(meta.id, agent.id);
}

export function ResearchDialog({ source, projectId: givenProject, folderId, from, onClose, onStarted = showResearch }: ResearchDialogProps) {
  const touch = useTouch();
  const projects = useProjects((s) => s.list);
  const [picked, setPicked] = useState('');
  const projectId = givenProject ?? (picked || undefined);
  const project = projects.find((p) => p.id === projectId);
  const [question, setQuestion] = useState('');
  const [context, setContext] = useState<ContextChip[]>([]);
  const [depth, setDepth] = useState<ResearchDepth>('thorough');
  const [location, setLocation] = useState<'repo' | 'app-data'>('app-data');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const atts = useAttachments({ disabled: busy, imagesOnly: true });
  // Model: the project's lead slot until the person picks another; only a different pick is sent.
  const settings = useSettings((s) => s.settings);
  const defaults = useProjectDefaults(projectId);
  const defaultSlot = defaultLeadSlot(settings, defaults?.presetId);
  const [slot, setSlot] = useState<ModelSlot | null>(null);
  const model = slot ?? defaultSlot;
  const modelChanged = slot !== null && !sameSlot(slot, defaultSlot);
  const modelHintId = useId();
  const depthName = useId();
  const canStart = !!projectId && question.trim() !== '' && !busy && !atts.busy;

  const start = async () => {
    if (!canStart || !projectId) return;
    setBusy(true);
    setError(null);
    try {
      const { meta, agent } = await oide.invoke('artifacts.startResearch', {
        projectId,
        question: question.trim(),
        location,
        depth,
        source,
        // ContextChips holds at most RESEARCH_LIMITS.context chips, so every chip shown is sent.
        context,
        ...(folderId ? { folderId } : {}),
        ...(from ? { from: from.id } : {}),
        ...(atts.attachments.length ? { attachments: atts.attachments } : {}),
        ...(modelChanged ? { model } : {}),
      });
      useAgents.getState().applySummary(agent);
      onClose();
      await onStarted(meta, agent);
      toast(`${meta.title} is open. Its agent is researching the question; it keeps what it finds in this record.`, 'success');
    } catch (err) {
      // Main's refusal, in the dialog: the question, context and images stay.
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  const projectLabel = project ? <strong className="text-ink-2 font-semibold">{project.name}</strong> : 'the project';
  const asks = defaults && ASKING_MODES.includes(defaults.mode) ? PERMISSION_MODE_LABELS[defaults.mode] : undefined;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Research with an agent"
      width={560}
      position="top"
      initialFocus={touch ? undefined : questionRef}
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void start()} disabled={!canStart}>
            {busy ? 'Starting…' : atts.busy ? 'Attaching…' : 'Start research'}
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
        {from && (
          <p className="m-0 text-[12.5px] text-ink-3">
            Started on <strong className="text-ink-2 font-semibold">{from.title}</strong>: the agent reads it for context.
          </p>
        )}
        <div className="flex flex-col gap-2" {...atts.dropProps}>
          <TextArea
            ref={questionRef}
            label="Question"
            rows={5}
            value={question}
            maxLength={RESEARCH_LIMITS.question}
            placeholder={atts.dragging ? 'Drop to attach' : 'Should we add single sign-on? Our customers ask for Okta; we use email sign-in today.'}
            hint={touch ? QUESTION_HINT : `${QUESTION_HINT} ${modEnterLabel()} starts.`}
            onChange={(e) => setQuestion(e.target.value)}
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
        {givenProject === undefined && (
          <Select
            label="Project"
            options={[...(picked ? [] : [{ value: '', label: projects.length ? 'Choose a project' : 'No projects yet', disabled: true }]), ...projects.map((p) => ({ value: p.id, label: p.name }))]}
            value={picked}
            onChange={(e) => {
              setPicked(e.target.value);
              setContext([]);
            }}
          />
        )}
        {projectId && (
          <ContextChips
            value={context}
            onChange={setContext}
            projectId={projectId}
            kinds={RESEARCH_KINDS}
            max={RESEARCH_LIMITS.context}
            exclude={from ? [from.id] : []}
            tip={false}
            trailing={<AttachFileButton state={atts} variant="pill" label="Add image" disabled={busy} />}
          />
        )}
        <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
          <legend className="text-[12px] font-semibold text-ink-2 mb-2">Depth</legend>
          {DEPTHS.map((d) => (
            <label key={d.value} className="flex items-start gap-2 text-[13px] cursor-pointer touch:min-h-11">
              <input type="radio" name={depthName} value={d.value} checked={depth === d.value} disabled={busy} onChange={() => setDepth(d.value)} className="accent-accent mt-[3px]" />
              <span className="flex flex-col gap-0.5">
                <span>{d.label}</span>
                <span className="text-[12px] text-ink-3">{d.desc}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div role="group" aria-label="Research model" className="flex gap-1.5 flex-wrap items-center">
          <span className="text-[12px] text-ink-3">Model:</span>
          <ModelPickers provider="claude" slot={model} onChange={setSlot} disabled={busy} hintId={modelHintId} hint={MODEL_TIP} />
          <span id={modelHintId} className="sr-only">
            {MODEL_TIP}
          </span>
        </div>
        <LocationField value={projectId ? location : 'app-data'} onChange={setLocation} hasProject={!!projectId} legend="Keep it in" />
        <p className="m-0 text-[12.5px] text-ink-2" data-testid="research-reach">
          It reads {projectLabel} read-only, searches and reads the web, and works with subagents. It writes a research record, not cards: when it is ready, ask it what
          cards to create, or for a design or a doc.{asks ? ` In ${asks} it asks before each search and page.` : ''}
        </p>
        {error && (
          <p role="alert" className="m-0 text-[12.5px] text-bad">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

/**
 * The dialog the Command bar opens (researchStore.ts), on every screen but Artifacts, which hosts it
 * itself. Mounted once in App.tsx.
 */
export function ResearchDialogHost() {
  const request = useResearchDialog((s) => s.request);
  const onArtifacts = useRouter((s) => s.route.screen === 'artifacts');
  if (!request || onArtifacts) return null;
  return <ResearchDialog {...request} onClose={() => useResearchDialog.getState().close()} />;
}
