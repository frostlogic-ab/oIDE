import { useEffect, useRef, useState } from 'react';
import { askedQuestions, type PermissionRequest } from '@oide/protocol';
import { Button } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { useTouch } from '../../../lib/phone';
import { useKeymapScope, useShortcutLabel } from '../../../lib/useKeymap';
import { toast } from '../../../stores/ui';
import { isPlanApproval, permissionAnswer, permissionCopy, planOf, type PermissionChoice } from '../model/focus';
import { ASK_ACTIONS, ASK_FRAME, ASK_TITLE } from './askFrame';
import { Markdown } from './Markdown';
import { QuestionPrompt } from './QuestionPrompt';
import { useSidePanelsContext } from './SidePanels';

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
  /** Other agents ask exactly the same: how many in all, all of what is allowed, and the answer for each of them. */
  everyone?: { count: number; target: string; allow(): Promise<boolean> };
  /** The answer went through. Not after Allow / Deny by key from outside the prompt, which leave the focus where it is. */
  onAnswered?: () => void;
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
 * Allow once, Allow for all that ask this, Always in <project>, Deny (hints show the current bindings). The Allow key
 * answers this agent only.
 * A plan (ExitPlanMode) is not a tool to allow but a plan to approve: it shows the whole plan and
 * offers to start implementing (editing automatically or asking first) or to keep planning, and
 * Comment on plan (opens the Details tab, where comments on the plan are written and sent together).
 */
function ToolPermissionPrompt({ agentId, request, projectName, subagentName, onViewSubagent, onCommentPlan, shortcuts = true, always = true, everyone, onAnswered }: PermissionPromptProps) {
  const [busy, setBusy] = useState(false);
  const answered = useRef<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const { verb, detail, fields, body } = permissionCopy(request);
  const plan = isPlanApproval(request);
  const planText = plan ? planOf(request) : undefined;
  // Show the real binding (rebindable in Settings > Keys); no hint when the action is unbound, nor by touch.
  const allowLabel = useShortcutLabel('permission.allow');
  const denyLabel = useShortcutLabel('permission.deny');
  const hints = !useTouch() && shortcuts;
  const allowKey = hints ? allowLabel : '';
  const denyKey = hints ? denyLabel : '';

  useEffect(() => {
    answered.current = null;
    setBusy(false);
  }, [request.requestId]);

  /** One answer per request id, even if Y is pressed twice. `send` says whether this agent got its answer. */
  const answerOnce = (send: () => Promise<boolean>, moveFocus = true) => {
    if (answered.current === request.requestId) return;
    answered.current = request.requestId;
    setBusy(true);
    const again = () => {
      answered.current = null;
      setBusy(false);
    };
    send().then(
      (ok) => {
        if (!ok) again();
        else if (moveFocus) onAnswered?.();
      },
      (err: unknown) => {
        again();
        toast(ipcErrorMessage(err), 'error');
      },
    );
  };
  const answer = (choice: PermissionChoice, moveFocus?: boolean) => answerOnce(() => answerPermission(agentId, request, choice).then(() => true), moveFocus);
  const panels = useSidePanelsContext();
  const byKey = (choice: PermissionChoice) => {
    // What is allowed is what was shown: no answer by key while the agent list or the Inspector lies over the prompt.
    if (!panels?.covers()) answer(choice, ref.current?.contains(document.activeElement));
  };

  useKeymapScope(
    'focus-permission',
    {
      'permission.allow': () => byKey(plan ? 'implement-auto' : 'allow'),
      'permission.deny': () => byKey('deny'),
    },
    { enabled: shortcuts },
  );

  return (
    // What it asks above, the answers underneath: a long command is never squeezed beside the buttons.
    <div ref={ref} role="group" aria-label={plan ? 'Plan approval' : 'Permission request'} className={ASK_FRAME.warn}>
      <div className="flex flex-col gap-2 min-w-0">
        <span className={ASK_TITLE}>
          {subagentName ? (
            <>
              Subagent{' '}
              <button type="button" onClick={onViewSubagent} className="border-0 bg-transparent p-0 text-warn font-semibold text-[13px] underline touch:relative touch:after:absolute touch:after:-inset-3.5">
                {subagentName}
              </button>{' '}
              {verb}
            </>
          ) : (
            verb.charAt(0).toUpperCase() + verb.slice(1)
          )}
        </span>
        {plan ? (
          planText !== undefined && (
            // The whole plan, scrollable: what is approved is what was shown.
            <div tabIndex={0} aria-label="Plan" className="mt-1 max-h-64 phone:max-h-[calc(var(--app-height)*0.3)] overflow-auto rounded-md border border-warn-line bg-card px-3 py-2 text-[12.5px] text-ink">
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
              <pre tabIndex={0} aria-label="Goal" className="m-0 mt-1 max-h-40 phone:max-h-[calc(var(--app-height)*0.2)] overflow-auto whitespace-pre-wrap break-words rounded-md border border-warn-line bg-card px-2 py-1.5 font-mono text-[12px] text-ink">
                {body}
              </pre>
            )}
          </>
        ) : (
          // All of it, line breaks included: scroll, never cut, so what is allowed is what was shown.
          <code tabIndex={0} aria-label="What it asks for" className="block max-h-40 phone:max-h-[calc(var(--app-height)*0.2)] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[12px] text-warn">
            {everyone?.target ?? detail}
          </code>
        )}
      </div>
      {plan ? (
        <div className={ASK_ACTIONS}>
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
      <div className={ASK_ACTIONS}>
      <Button variant="warn" size={32} kbd={allowKey || undefined} disabled={busy} onClick={() => answer('allow')}>
        Allow once
      </Button>
      {everyone && (
        <Button variant="warn-outline" size={32} disabled={busy} onClick={() => answerOnce(everyone.allow)}>
          {everyone.count === 2 ? 'Allow for both that ask this' : `Allow for all ${everyone.count} that ask this`}
        </Button>
      )}
      {always && (
        <Button
          variant="warn-outline"
          size={32}
          disabled={busy || !request.suggestedRule}
          onClick={() => answer('always')}
          // On a phone Deny sits beside Allow once and this one under them; a long project name is cut, never the button.
          className="max-w-full phone:order-last"
          title={
            request.suggestedRule
              ? `Allows it now and from now on: saves the rule ${request.suggestedRule} to .oide/permissions.json`
              : 'No rule can be saved for this request: allow it once or deny it'
          }
        >
          <span className="min-w-0 truncate">Always in {projectName}</span>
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
