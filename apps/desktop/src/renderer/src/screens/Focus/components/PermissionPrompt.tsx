import { useEffect, useRef, useState } from 'react';
import { askedQuestions, type PermissionRequest } from '@oide/protocol';
import { Button } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { useKeymapScope, useShortcutLabel } from '../../../lib/useKeymap';
import { toast } from '../../../stores/ui';
import { isPlanApproval, permissionAnswer, permissionCopy, planOf, type PermissionChoice } from '../model/focus';
import { Markdown } from './Markdown';
import { QuestionPrompt } from './QuestionPrompt';

export type { PermissionChoice };

/** Answer one pending request. The exact `requestId` is quoted; main refuses any other id. */
export async function answerPermission(agentId: string, request: Pick<PermissionRequest, 'requestId' | 'toolName'>, choice: PermissionChoice): Promise<void> {
  await oide.invoke('agents.answerPermission', { agentId, answer: permissionAnswer(request, choice) });
}

export interface PermissionPromptProps {
  agentId: string;
  request: PermissionRequest;
  projectName: string;
  /** Name of the subagent that asked, when the prompt belongs to one. */
  subagentName?: string;
  onViewSubagent?: () => void;
  /** Plan approval (ExitPlanMode): open the Details tab to comment on the plan instead of allowing it. */
  onCommentPlan?: () => void;
  /** False: no Allow / Deny keys (nor their hints). The orchestrator's panel sits beside the Wall, whose focused tile they answer. */
  shortcuts?: boolean;
  /** False: no "Always in <project>" (the orchestrator belongs to no project). */
  always?: boolean;
}

/**
 * Pinned above the composer. An AskUserQuestion is answered in a question form (Allow alone would
 * return no answers); every other tool gets Allow once, Always in <project>, Deny.
 */
export function PermissionPrompt(props: PermissionPromptProps) {
  const questions = askedQuestions(props.request);
  return questions ? <QuestionPrompt {...props} questions={questions} /> : <ToolPermissionPrompt {...props} />;
}

/**
 * Allow once, Always in <project>, Deny (hints show the current bindings).
 * A plan (ExitPlanMode) is not a tool to allow but a plan to approve: it shows the whole plan and
 * offers to start implementing (editing automatically or asking first) or to keep planning, and
 * Comment on plan (opens the Details tab, where comments on the plan are written and sent together).
 */
function ToolPermissionPrompt({ agentId, request, projectName, subagentName, onViewSubagent, onCommentPlan, shortcuts = true, always = true }: PermissionPromptProps) {
  const [busy, setBusy] = useState(false);
  const answered = useRef<string | null>(null);
  const { verb, detail, fields, body } = permissionCopy(request);
  const plan = isPlanApproval(request);
  const planText = plan ? planOf(request) : undefined;
  // Show the real binding (rebindable in Settings > Keys); no hint when the action is unbound.
  const allowLabel = useShortcutLabel('permission.allow');
  const denyLabel = useShortcutLabel('permission.deny');
  const allowKey = shortcuts ? allowLabel : '';
  const denyKey = shortcuts ? denyLabel : '';

  useEffect(() => {
    answered.current = null;
    setBusy(false);
  }, [request.requestId]);

  const answer = (choice: PermissionChoice) => {
    // One answer per request id, even if Y is pressed twice.
    if (answered.current === request.requestId) return;
    answered.current = request.requestId;
    setBusy(true);
    answerPermission(agentId, request, choice).catch((err: unknown) => {
      answered.current = null;
      setBusy(false);
      toast(ipcErrorMessage(err), 'error');
    });
  };

  useKeymapScope(
    'focus-permission',
    {
      'permission.allow': () => answer(plan ? 'implement-auto' : 'allow'),
      'permission.deny': () => answer('deny'),
    },
    { enabled: shortcuts },
  );

  return (
    // Text left, buttons right; when the session is narrower than 700px (the 1100px window) the
    // text sits above one row of buttons instead of the buttons wrapping one by one.
    <div
      role="group"
      aria-label={plan ? 'Plan approval' : 'Permission request'}
      className={
        plan
          ? // The plan above, the choices underneath (a plan is long: never squeezed beside the buttons).
            'flex flex-col items-stretch gap-2.5 px-3.5 py-3 border border-warn-line bg-warn-bg rounded-xl'
          : 'flex items-center gap-3 px-3.5 py-3 border border-warn-line bg-warn-bg rounded-xl @max-[700px]:flex-col @max-[700px]:items-stretch @max-[700px]:gap-2.5'
      }
    >
      <div className="flex flex-col gap-1 flex-1 min-w-0">
        <span className="text-[12px] text-warn font-semibold">
          {subagentName ? (
            <>
              Subagent{' '}
              <button type="button" onClick={onViewSubagent} className="border-0 bg-transparent p-0 text-warn font-semibold text-[12px] underline">
                {subagentName}
              </button>{' '}
              {verb}
            </>
          ) : (
            <>This agent {verb}</>
          )}
        </span>
        {plan ? (
          planText !== undefined && (
            // The whole plan, scrollable: what is approved is what was shown.
            <div tabIndex={0} aria-label="Plan" className="mt-1 max-h-64 overflow-auto rounded-md border border-warn-line bg-card px-3 py-2 text-[12.5px] text-ink">
              <Markdown text={planText} />
            </div>
          )
        ) : fields ? (
          <>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12.5px]">
              {fields.map((f) => (
                <div key={f.label} className="contents">
                  <dt className="text-ink-3">{f.label}</dt>
                  <dd className="m-0 text-ink break-words min-w-0">{f.value}</dd>
                </div>
              ))}
            </dl>
            {body !== undefined && (
              // The whole text (an agent's goal can be long): scroll, never cut, so what is allowed is what was shown.
              <pre tabIndex={0} aria-label="Goal" className="m-0 mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-warn-line bg-card px-2 py-1.5 font-mono text-[12px] text-ink">
                {body}
              </pre>
            )}
          </>
        ) : (
          <span className="font-mono text-[12.5px] text-ink break-all">{detail}</span>
        )}
      </div>
      {plan ? (
        <div className="flex items-center gap-3 @max-[700px]:gap-2 shrink-0 flex-wrap">
          <Button
            variant="warn"
            size={32}
            kbd={allowKey || undefined}
            disabled={busy}
            onClick={() => answer('implement-auto')}
            title="Approves the plan; the agent starts and edits files without asking"
          >
            Start, edit automatically
          </Button>
          <Button variant="warn-outline" size={32} disabled={busy} onClick={() => answer('implement-manual')} title="Approves the plan; the agent starts and asks before every edit">
            Start, ask before edits
          </Button>
          <Button variant="warn-outline" size={32} kbd={denyKey || undefined} disabled={busy} onClick={() => answer('deny')} title="The agent stays in plan mode; tell it what to change below">
            Keep planning
          </Button>
          {onCommentPlan && !request.subagentId && (
            <Button variant="warn-outline" size={32} icon="comment" disabled={busy} onClick={onCommentPlan} title="Opens the Details tab: select text in the plan to comment on it, then send all comments together">
              Comment on plan
            </Button>
          )}
        </div>
      ) : (
      // Wraps in a narrow place (an artifact's Agent panel): a long project name pushed Deny out of sight.
      <div className="flex items-center gap-3 @max-[700px]:gap-2 shrink-0 flex-wrap">
      <Button variant="warn" size={32} kbd={allowKey || undefined} disabled={busy} onClick={() => answer('allow')}>
        Allow once
      </Button>
      {always && (
        <Button
          variant="warn-outline"
          size={32}
          disabled={busy || !request.suggestedRule}
          onClick={() => answer('always')}
          title={
            request.suggestedRule
              ? `Allows it now and from now on: saves the rule ${request.suggestedRule} to .oide/permissions.json`
              : 'No rule can be saved for this request: allow it once or deny it'
          }
        >
          Always in {projectName}
        </Button>
      )}
      <Button variant="warn-outline" size={32} kbd={denyKey || undefined} disabled={busy} onClick={() => answer('deny')}>
        Deny
      </Button>
      </div>
      )}
    </div>
  );
}
