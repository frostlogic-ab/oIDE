/**
 * The card above Focus's message field: what the agent waits for, with the answer on it. One ask at a time: a permission,
 * plan or question first, then what it wants from the Vault, then an error, then finished work. Nothing while the agent
 * works on its own. A Vault request can outlive the agent's turn, so an error or finished work then shows under it.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { budgetHeld, type AgentSummary, type MergePrediction } from '@oide/protocol';
import { Button } from '@oide/ui';
import { oide } from '../../../lib/bridge';
import { placeOf } from '../../../lib/line';
import { mergeFromLine, useLineMerges } from '../../../lib/mergeAgent';
import { trackFocusAskAnswered } from '../../../lib/telemetry';
import { useAgentsInScope } from '../../../stores/agents';
import { freshnessText, targetName, useMergePredictions } from '../../../stores/mergePrediction';
import { useScope } from '../../../stores/scope';
import { waitsForVault } from '../../../stores/vaultRequests';
import { toast } from '../../../stores/ui';
import { LandingNote } from '../../Review/SummaryPanel';
import { allowAll, resumeAgent } from '../../Wall/actions';
import { PrActions, ReviewDiffLink } from '../../Wall/components/ReviewActions';
import { answeredToast, askingTheSame, requestText, type MergeGroup } from '../../Wall/line/asks';
import { MergeReadyDialog } from '../../Wall/line/MergeReadyDialog';
import { useReadyWork } from '../../Wall/line/useReadyWork';
import { tileBodyKind } from '../../Wall/logic';
import { ASK_ACTIONS, ASK_FRAME, ASK_TEXT, ASK_TITLE } from './askFrame';
import { PermissionPrompt, type PermissionPromptProps } from './PermissionPrompt';
import { SuggestedActions } from './SuggestedActions';
import { VaultCard } from './VaultCard';

export interface AskCardProps extends Pick<PermissionPromptProps, 'projectName' | 'subagentName' | 'onViewSubagent' | 'onCommentPlan'> {
  agent: AgentSummary;
  /** A subagent's transcript is open: only what must be answered shows, the lead's own state does not. */
  inSubagent?: boolean;
  /** An answer went through and its button is gone: the keyboard focus needs a new place. */
  onAnswered(): void;
}

export function AskCard({ agent, inSubagent, onAnswered, ...prompt }: AskCardProps) {
  if (agent.pendingPermission) return <Permission agent={agent} onAnswered={onAnswered} {...prompt} />;
  const state = inSubagent ? null : <OwnState agent={agent} onAnswered={onAnswered} />;
  if (!waitsForVault(agent)) return state;
  return (
    <div className="flex flex-col gap-2.5">
      <VaultCard agent={agent} onAnswered={onAnswered} />
      {state}
    </div>
  );
}

function OwnState({ agent, onAnswered }: Pick<AskCardProps, 'agent' | 'onAnswered'>) {
  if (agent.status === 'error') return <Stopped agent={agent} onAnswered={onAnswered} />;
  if (tileBodyKind(agent) === 'review') return <Ready agent={agent} onAnswered={onAnswered} />;
  // A video export's takes, or an artifact agent's Open and Commit.
  return <SuggestedActions agent={agent} />;
}

function Permission({ agent, ...prompt }: Omit<AskCardProps, 'inSubagent'>) {
  // Only agents of the scope, as the line does: never one that is not in the list beside this card.
  const inScope = useAgentsInScope(useScope((s) => s.scope));
  const same = useMemo(() => askingTheSame(agent, inScope), [agent, inScope]);
  const request = agent.pendingPermission!;
  const everyone =
    same.length > 1
      ? {
          count: same.length,
          target: requestText(request).target,
          allow: async () => {
            trackFocusAskAnswered('allow-all', same.length);
            const result = await allowAll(same);
            const { message, level } = answeredToast(request, 'allow', result);
            toast(message, level);
            return result.answered.includes(agent.id);
          },
        }
      : undefined;
  return <PermissionPrompt agentId={agent.id} request={request} everyone={everyone} {...prompt} />;
}

function Stopped({ agent, onAnswered }: Pick<AskCardProps, 'agent' | 'onAnswered'>) {
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const reason = agent.error?.trim() || (agent.exitCode != null ? `Its CLI exited with code ${agent.exitCode}.` : undefined);
  const resume = async () => {
    if (busy) return;
    setBusy(true);
    trackFocusAskAnswered('resume', 1);
    const ok = await resumeAgent(agent.id);
    setBusy(false);
    if (ok) onAnswered();
  };
  return (
    <section aria-labelledby={titleId} className={ASK_FRAME.bad}>
      <h2 id={titleId} className={ASK_TITLE}>
        Stopped with an error
      </h2>
      {reason ? (
        <pre tabIndex={0} aria-label="Error" className="m-0 max-h-40 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[12px] leading-[1.45] text-bad">
          {reason}
        </pre>
      ) : (
        <p className={ASK_TEXT}>The CLI gave no reason.</p>
      )}
      {agent.resumeBlocked ? (
        <p className={ASK_TEXT}>It cannot be resumed. {agent.resumeBlocked}</p>
      ) : budgetHeld(agent) ? (
        // The budget note has Continue, which resumes it and says what that costs.
        <p className={ASK_TEXT}>Its work is kept. It is also over its budget: Continue above starts it again.</p>
      ) : (
        <>
          <p className={ASK_TEXT}>Its work is kept. Resume starts the session again where it left off.</p>
          <div className={ASK_ACTIONS}>
            <Button size={32} icon="play" aria-disabled={busy || undefined} onClick={() => void resume()}>
              {busy ? 'Resuming…' : 'Resume'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function Ready({ agent, onAnswered }: Pick<AskCardProps, 'agent' | 'onAnswered'>) {
  const titleId = useId();
  const { merge, checking } = useReadyWork(useMemo(() => [agent], [agent]));
  const group = merge[0];
  const prediction = useFreshPrediction(agent);
  const merging = useLineMerges((s) => !!s.running[agent.projectId]);
  // As it was when Merge was clicked.
  const [confirm, setConfirm] = useState<MergeGroup | null>(null);

  const place = placeOf(agent);
  const title = group ? 'Ready to merge' : place.mark === 'ready' ? 'Ready for review' : place.text;
  const conflicts = prediction?.status === 'conflicts';
  const facts = [gateFacts(agent), !conflicts && conflictFree(prediction), checking && 'Checking whether it can merge…'].filter(Boolean).join(' ');

  return (
    <section aria-labelledby={titleId} className={place.step === 'ready' ? ASK_FRAME.review : ASK_FRAME.plain}>
      <h2 id={titleId} className={ASK_TITLE}>
        {title}
      </h2>
      {facts && <p className={ASK_TEXT}>{facts}</p>}
      {conflicts && <p className={`${ASK_TEXT} text-warn!`}>{freshnessText(prediction)}.</p>}
      {agent.branch && !agent.pushedTo && <LandingNote agent={agent} base={targetName(prediction, 'main')} />}
      <div role="group" aria-label="Suggested actions" className={ASK_ACTIONS}>
        {group && (
          <Button variant="review" size={32} aria-disabled={merging || undefined} onClick={() => !merging && setConfirm(group)}>
            {merging ? 'Merging…' : 'Merge'}
          </Button>
        )}
        <ReviewDiffLink agent={agent} size={32} variant={group ? 'review-outline' : 'review'} />
        {!group && <PrActions agent={agent} showView={false} size={32} />}
      </div>
      {confirm && (
        <MergeReadyDialog
          group={confirm}
          onClose={() => setConfirm(null)}
          onMerge={() => {
            setConfirm(null);
            trackFocusAskAnswered('merge', 1);
            void mergeFromLine(confirm, confirm.agents).then(onAnswered);
          }}
        />
      )}
    </section>
  );
}

/** What the verification gate ran on this work and what passed; nothing it did not run. */
function gateFacts({ verification: v }: AgentSummary): string | undefined {
  if (v?.state !== 'verified' && v?.state !== 'needs-person') return undefined;
  const checks = v.checks === 'passed';
  const review = v.reviewer === 'pass';
  if (checks) return review ? 'Checks and review passed.' : 'Checks passed.';
  return [v.checks === 'skipped' && 'No checks ran.', review && 'Review passed.'].filter(Boolean).join(' ');
}

/** A branch without commits has nothing that could conflict, so that says nothing about the work. */
function conflictFree(p: MergePrediction | undefined): string | undefined {
  return p?.status === 'clean' && p.target && p.ahead > 0 ? `No conflicts with ${targetName(p, 'main')}.` : undefined;
}

/**
 * The merge prediction main gave since this card appeared and since the last change in the project; undefined until then.
 * The one in the store can be older: another screen asked for it.
 */
function useFreshPrediction({ id, projectId, branch, pushedTo }: AgentSummary): MergePrediction | undefined {
  const [prediction, setPrediction] = useState<MergePrediction>();
  // Work that went to another branch's pull request does not land from its own branch.
  const enabled = !!branch && !pushedTo;
  useEffect(() => {
    if (!enabled) return;
    let latest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      const asked = ++latest;
      void useMergePredictions.getState().load(id).then((p) => asked === latest && setPrediction(p));
    };
    ask();
    const off = oide.on('git.changed', (e) => {
      if (e.projectId !== projectId) return;
      latest++;
      setPrediction(undefined);
      clearTimeout(timer);
      // `git.changed` comes in bursts.
      timer = setTimeout(ask, 400);
    });
    return () => {
      latest = -1;
      setPrediction(undefined);
      clearTimeout(timer);
      off();
    };
  }, [id, projectId, enabled]);
  return prediction;
}
