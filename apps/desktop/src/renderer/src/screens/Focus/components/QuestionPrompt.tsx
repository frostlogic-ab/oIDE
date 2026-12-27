import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { QUESTION_LIMITS, type AskUserQuestionItem, type PermissionRequest } from '@oide/protocol';
import { Button } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { toast } from '../../../stores/ui';
import { ASK_FRAME, ASK_TITLE } from './askFrame';
import { EMPTY_CHOICE, SKIPPED_QUESTIONS, questionAnswers, setOther, toggleOption, type QuestionChoice } from '../model/questions';

export interface QuestionPromptProps {
  agentId: string;
  request: PermissionRequest;
  questions: AskUserQuestionItem[];
  subagentName?: string;
  onViewSubagent?: () => void;
  /** The answer went through. */
  onAnswered?: () => void;
}

/**
 * The agent's AskUserQuestion, answered in place: one group of options per question plus "Other".
 * Send answers returns them to the CLI as `updatedInput.answers`; Skip denies the call.
 */
export function QuestionPrompt({ agentId, request, questions, subagentName, onViewSubagent, onAnswered }: QuestionPromptProps) {
  const [choices, setChoices] = useState<QuestionChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const answered = useRef<string | null>(null);

  useEffect(() => {
    answered.current = null;
    setBusy(false);
    setChoices([]);
  }, [request.requestId]);

  const answers = questionAnswers(questions, choices);
  const update = (i: number, fn: (c: QuestionChoice) => QuestionChoice) =>
    setChoices((cs) => {
      const next = [...cs];
      next[i] = fn(cs[i] ?? EMPTY_CHOICE);
      return next;
    });

  const send = (answer: { behavior: 'allow'; updatedInput: { answers: Record<string, string> } } | { behavior: 'deny'; message: string }) => {
    // One answer per request id, even on a double click.
    if (answered.current === request.requestId) return;
    answered.current = request.requestId;
    setBusy(true);
    oide
      .invoke('agents.answerPermission', {
        agentId,
        answer: answer.behavior === 'allow' ? { requestId: request.requestId, behavior: 'allow', always: false, updatedInput: answer.updatedInput } : { requestId: request.requestId, ...answer },
      })
      .then(() => onAnswered?.())
      .catch((err: unknown) => {
        answered.current = null;
        setBusy(false);
        toast(ipcErrorMessage(err), 'error');
      });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (answers) send({ behavior: 'allow', updatedInput: { answers } });
  };

  return (
    <form
      aria-label={questions.length > 1 ? 'Questions from the agent' : 'Question from the agent'}
      onSubmit={submit}
      className={`${ASK_FRAME.warn} gap-3! max-h-[calc(var(--app-height)*0.6)] phone:max-h-[calc(var(--app-height)*0.55)] overflow-auto phone:pb-0 phone:scroll-pb-18`}
    >
      <span className={ASK_TITLE}>
        {subagentName ? (
          <>
            Subagent{' '}
            <button type="button" onClick={onViewSubagent} className="border-0 bg-transparent p-0 text-warn font-semibold text-[13px] underline touch:relative touch:after:absolute touch:after:-inset-3.5">
              {subagentName}
            </button>{' '}
            {questions.length > 1 ? 'has questions for you' : 'has a question for you'}
          </>
        ) : questions.length > 1 ? (
          'This agent has questions for you'
        ) : (
          'This agent has a question for you'
        )}
      </span>
      {questions.map((q, i) => (
        <QuestionField key={`${request.requestId}-${i}`} question={q} choice={choices[i] ?? EMPTY_CHOICE} disabled={busy} onChange={(fn) => update(i, fn)} />
      ))}
      {/* On a phone the questions scroll under the answers' buttons. */}
      <div className="flex items-center justify-end gap-3 phone:sticky phone:bottom-0 phone:py-2.5 phone:-mt-2.5 phone:bg-warn-bg">
        <Button variant="warn-outline" size={32} disabled={busy} onClick={() => send({ behavior: 'deny', message: SKIPPED_QUESTIONS })}>
          Skip
        </Button>
        <Button
          type="submit"
          variant="warn"
          size={32}
          disabled={busy || !answers}
          title={answers ? undefined : questions.length > 1 ? 'Answer every question first' : 'Pick an answer first'}
        >
          {questions.length > 1 ? 'Send answers' : 'Send answer'}
        </Button>
      </div>
    </form>
  );
}

function QuestionField({ question: q, choice, disabled, onChange }: { question: AskUserQuestionItem; choice: QuestionChoice; disabled: boolean; onChange: (fn: (c: QuestionChoice) => QuestionChoice) => void }) {
  const name = useId();
  const otherId = useId();
  const type = q.multiSelect ? 'checkbox' : 'radio';
  const otherPicked = choice.other.trim() !== '';
  return (
    <fieldset className="m-0 p-0 border-0 flex flex-col gap-1.5 min-w-0" disabled={disabled}>
      <legend className="flex flex-wrap items-baseline gap-2 mb-1.5 p-0">
        {q.header && <span className="px-1.5 py-px rounded-sm border border-warn-line text-[11px] text-warn">{q.header}</span>}
        <span className="text-[13px] text-ink font-semibold break-words">{q.question}</span>
        {q.multiSelect && <span className="text-[11.5px] text-ink-3">Pick any</span>}
      </legend>
      {q.options.map((o) => (
        <label key={o.label} className="flex items-start gap-2 touch:gap-3 touch:items-center touch:min-h-11 text-[12.5px] cursor-pointer min-w-0">
          <input
            type={type}
            name={name}
            value={o.label}
            checked={choice.picked.includes(o.label)}
            onChange={() => onChange((c) => toggleOption(q, c, o.label))}
            className="accent-warn mt-[3px] touch:mt-0 touch:w-5 touch:h-5 shrink-0"
          />
          <span className="flex flex-col gap-0.5 min-w-0">
            <span className="text-ink break-words">{o.label}</span>
            {o.description && <span className="text-[12px] text-ink-3 break-words">{o.description}</span>}
          </span>
        </label>
      ))}
      <div className="flex items-center gap-2 text-[12.5px] min-w-0">
        <label htmlFor={otherId} className={`shrink-0 ${otherPicked ? 'text-ink' : 'text-ink-2'}`}>
          Other
        </label>
        <input
          id={otherId}
          type="text"
          value={choice.other}
          onChange={(e) => {
            const v = e.target.value;
            onChange((c) => setOther(q, c, v));
          }}
          placeholder="Type your own answer"
          autoComplete="off"
          maxLength={QUESTION_LIMITS.answer}
          className="flex-1 min-w-0 h-7 touch:h-11 px-2.5 rounded-sm border border-warn-line bg-chrome text-ink text-[12.5px] outline-none focus:border-warn placeholder:text-ink-3"
        />
      </div>
    </fieldset>
  );
}
