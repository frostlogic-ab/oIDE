import { needsPersonPathsText, type AgentSummary, type MergePrediction, type NeedsPerson } from '@oide/protocol';
import { Badge, Button, Dialog, Icon } from '@oide/ui';
import { formatDuration, plural } from '../../lib/format';
import { fileList, freshnessText } from '../../stores/mergePrediction';
import { useNow } from '../Wall/actions';
import { mergeGate, type MergeGateFacts } from './verification';

export interface MergeDialogState {
  step: 'confirm' | 'busy' | 'conflicts' | 'asking';
  /** Files the real merge stopped on (step `conflicts`). */
  conflicts: string[];
  /** Where "Ask to resolve" came from: the prediction, or a merge that stopped. */
  from?: 'prediction' | 'merge';
}

export interface MergeDialogProps {
  state: MergeDialogState | null;
  /** The agent's title, shortened, for the dialog's notes. */
  agentTitle: string;
  branch: string;
  target: string;
  prediction?: MergePrediction;
  predicting: boolean;
  /** The agent is already resolving conflicts oIDE sent it. */
  resolving: boolean;
  sensitiveFiles: Array<{ path: string; reason: string }>;
  /** The work touches paths that always need a person (ADR 0035), whatever the gate said. */
  needsPerson?: NeedsPerson;
  /** What the gate and the checks say about the work: anything but Verified warns, and Merge reads Merge anyway. */
  gate: MergeGateFacts;
  onClose(): void;
  onMerge(): void;
  onAsk(from: 'prediction' | 'merge'): void;
  onHandOff(files: string[]): void;
}

/**
 * "Merge into main?": predicts first (git merge-tree, no checkout touched). When the merge would
 * conflict, the primary action is "Ask agent to resolve" and "Merge anyway" is secondary; when
 * the real merge stops on conflicts (prediction missed them or could not run), the result offers
 * the same action. Work that is not Verified warns too, unless the merge would conflict (then nothing
 * lands anyway). Merging never happens on its own: the user clicks Merge again.
 */
export function MergeDialog({ state, agentTitle, branch, target, prediction, predicting, resolving, sensitiveFiles, needsPerson, gate, onClose, onMerge, onAsk, onHandOff }: MergeDialogProps) {
  const step = state?.step;
  const busy = step === 'busy' || step === 'asking';
  const isResult = step === 'conflicts' || (step === 'asking' && state?.from === 'merge');
  const predicted = prediction?.status === 'conflicts' ? prediction : undefined;
  const canAsk = prediction ? prediction.canAsk && prediction.status !== 'unavailable' : false;
  const resultFiles = state?.conflicts.length ? state.conflicts : (predicted?.files ?? []);
  // A fixed label: agent titles are free text and would push the footer out of the dialog.
  // The note above the buttons names the agent.
  const askLabel = step === 'asking' ? 'Sending…' : 'Ask agent to resolve';
  const sha = prediction?.target?.sha.slice(0, 7);
  const gateNote = isResult || predicted ? undefined : mergeGate(gate);

  let description: string;
  if (isResult) description = `Nothing changed in ${target}: oIDE aborted the merge.`;
  else if (!prediction && predicting) description = `Checking whether ${branch} merges cleanly into ${target}…`;
  else if (predicted) description = `Merging will conflict in ${plural(predicted.files.length, 'file')}: ${fileList(predicted.files)}.`;
  else if (prediction?.status === 'clean') description = `Puts this work into ${target} on this computer. It merges cleanly.`;
  else description = `Puts this work into ${target} on this computer. If it conflicts, the merge stops and ${target} stays as it was.`;

  const askNote = canAsk
    ? `oIDE sends ${agentTitle} the conflicts as a message, to resolve in its own worktree. Merge again once it submits for review.`
    : prediction?.askBlocked;

  return (
    <Dialog
      open={state !== null}
      onClose={() => !busy && onClose()}
      title={isResult ? 'The merge stopped on conflicts' : `Merge into ${target}?`}
      description={description}
      width={480}
      footer={
        isResult ? (
          <>
            <Button variant="secondary" size={32} disabled={busy} onClick={onClose}>
              Close
            </Button>
            {canAsk ? (
              <Button variant="primary" size={32} disabled={busy} title={`Send the conflicts to ${agentTitle}`} onClick={() => onAsk('merge')}>
                {askLabel}
              </Button>
            ) : (
              <Button variant="primary" size={32} disabled={busy} onClick={() => onHandOff(resultFiles)}>
                Hand them to a new agent
              </Button>
            )}
          </>
        ) : predicted ? (
          <>
            <Button variant="secondary" size={32} disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant={canAsk ? 'secondary' : 'primary'} size={32} disabled={busy} onClick={onMerge}>
              {step === 'busy' ? 'Merging…' : 'Merge anyway'}
            </Button>
            {canAsk && (
              <Button variant="primary" size={32} disabled={busy} title={`Send the conflicts to ${agentTitle}`} onClick={() => onAsk('prediction')}>
                {askLabel}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button variant="secondary" size={32} disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" size={32} disabled={busy} onClick={onMerge}>
              {step === 'busy' ? 'Merging…' : gateNote?.warn ? 'Merge anyway' : 'Merge'}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-2.5 wrap-anywhere">
        {gateNote && <GateNote {...gateNote} target={target} />}
        {!isResult && needsPerson && needsPerson.count > 0 && <NeedsPersonNote info={needsPerson} />}
        {!isResult && sensitiveFiles.length > 0 && <SensitiveWarning files={sensitiveFiles} />}
        {!isResult && <MainDirtyNote files={prediction?.mainDirty} />}
        {!isResult && prediction?.status === 'unknown' && <span className="text-[12px] text-ink-3 leading-normal">{prediction.reason ?? 'oIDE could not predict conflicts.'}</span>}
        {(isResult || predicted) && (
          <>
            <ConflictList files={isResult ? resultFiles : predicted!.files} prediction={prediction} />
            {resolving ? (
              <span className="text-[12.5px] text-warn leading-normal">{agentTitle} is already resolving merge conflicts. Wait until it submits for review again, then merge.</span>
            ) : (
              askNote && <span className="text-[12.5px] text-ink-2 leading-normal">{askNote}</span>
            )}
          </>
        )}
        {!isResult && !predicted && (
          <span className="text-[11.5px] text-ink-3 leading-normal">
            Runs <code className="font-mono">git merge --no-ff {branch}</code> in the main checkout{sha ? `, on ${target === sha ? sha : `${target} @ ${sha}`}` : ''}.
          </span>
        )}
      </div>
    </Dialog>
  );
}

/** The work is not Verified (amber), or there are no checks that could say (neutral). */
function GateNote({ warn, text, target }: { warn: boolean; text: string; target: string }) {
  if (!warn)
    return (
      <span role="note" aria-label="Checks" className="text-[12.5px] text-ink-3 leading-normal">
        {text}.
      </span>
    );
  return (
    <div role="note" aria-label="Not verified" className="flex gap-2 items-start p-2.5 rounded-md border border-warn-line bg-warn-bg text-[12.5px] leading-normal text-ink-2">
      <Icon name="warning" size={16} className="text-warn mt-px shrink-0" />
      <span>
        <span className="font-semibold text-warn">{text}.</span> You can still merge it, but it may break {target}.
      </span>
    </div>
  );
}

/** What a merge does with uncommitted changes in the main checkout. Nothing without any. */
export function MainDirtyNote({ files }: { files: readonly string[] | undefined }) {
  if (!files?.length) return null;
  return (
    <div role="note" aria-label="Uncommitted changes in the main checkout" className="flex gap-2 items-start p-2.5 rounded-md border border-warn-line bg-warn-bg text-[12.5px] leading-normal text-ink-2">
      <Icon name="warning" size={16} className="text-warn mt-px shrink-0" />
      <span>
        The main checkout has uncommitted changes in {plural(files.length, 'file')} ({fileList(files)}). The ones this merge touches are set aside (stashed) for the merge and put back after it.
      </span>
    </div>
  );
}

function ConflictList({ files, prediction }: { files: string[]; prediction?: MergePrediction }) {
  const binary = new Set(prediction?.binary ?? []);
  const submodules = new Set(prediction?.submodules ?? []);
  if (!files.length) return <span className="text-[12.5px] text-ink-3">git did not say which files conflict.</span>;
  return (
    <ul aria-label="Conflicted files" className="list-none m-0 p-0 flex flex-col gap-1 max-h-[180px] overflow-auto">
      {files.map((f) => (
        <li key={f} className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[12px] text-bad-bright truncate phone:whitespace-normal" title={f}>
            {f}
          </span>
          {binary.has(f) && <Badge tone="warn">binary</Badge>}
          {submodules.has(f) && <Badge tone="warn">submodule</Badge>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Above Review's merge buttons: "Resolving merge conflicts" while the agent works on conflicts oIDE
 * sent it, otherwise how its branch stands against the main checkout ("Behind main by 2 commits,
 * would conflict in 1 file").
 */
export function MergeStatus({ agent, prediction }: { agent: AgentSummary; prediction?: MergePrediction }) {
  const now = useNow();
  const mc = agent.mergeConflict;
  if (mc) {
    return (
      <div role="status" className="flex flex-col gap-1 text-[12px] leading-normal">
        <Badge tone="warn" icon="branch" className="self-start">
          Resolving merge conflicts
        </Badge>
        <span className="text-ink-3">
          Sent {plural(mc.files.length, 'conflicted file')} with {mc.target} {formatDuration(now - mc.sentAt)} ago. Merge again once it submits for review.
        </span>
      </div>
    );
  }
  const text = freshnessText(prediction);
  if (!text) return null;
  const conflicts = prediction?.status === 'conflicts';
  return (
    <span role="status" aria-label={`Merge status: ${text}`} className={`flex items-center gap-1.5 text-[12px] ${conflicts ? 'text-warn' : 'text-ink-3'}`}>
      <Icon name="branch" size={14} />
      {text}
    </span>
  );
}

/** SEC-12: the agent changed files that widen what agents, git or MCP servers may do. */
export function SensitiveWarning({ files, onJump }: { files: Array<{ path: string; reason: string }>; onJump?: (path: string) => void }) {
  return (
    <div role="alert" className="flex flex-col gap-1.5 p-3 rounded-lg border border-warn text-[12.5px] leading-normal">
      <span className="flex gap-2 items-center font-semibold text-warn">
        <Icon name="alert-circle" size={16} />
        Changes oIDE, Claude Code or git configuration
      </span>
      <span className="text-ink-2">Merging these can change what agents may do without asking. Read them before you merge.</span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1">
        {files.map((f) => (
          <li key={f.path} className="min-w-0">
            {onJump ? (
              <button type="button" onClick={() => onJump(f.path)} className="bg-transparent border-0 p-0 text-left font-mono text-[12px] text-ink cursor-pointer hover:underline touch:min-h-11" title={f.reason}>
                {f.path}
              </button>
            ) : (
              <span className="font-mono text-[12px] text-ink" title={f.reason}>
                {f.path}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * In the merge confirmation: the work touches paths that always need a person (ADR 0035). Shown with
 * every gate outcome (Gate failed included), so a merge by hand never lands them unseen.
 */
function NeedsPersonNote({ info }: { info: NeedsPerson }) {
  return (
    <div role="note" aria-label="Paths that always need a person" data-testid="merge-needs-person" className="flex gap-2 items-start p-2.5 rounded-md border border-warn-line bg-warn-bg text-[12.5px] leading-normal text-ink-2">
      <Icon name="eye" size={16} className="text-warn mt-px shrink-0" />
      <span>
        Needs a person: {info.count === 1 ? 'this work touches a path' : `this work touches ${info.count} paths`} that always need one: <span className="font-mono text-[12px] text-ink">{needsPersonPathsText(info)}</span>. Read {info.count === 1 ? 'it' : 'them'} before you merge.
      </span>
    </div>
  );
}
