import type { AskUserQuestionItem } from '@oide/protocol';

/** Told to the agent when the user skips its questions (a deny of the AskUserQuestion call). */
export const SKIPPED_QUESTIONS = 'The user skipped these questions without answering. Carry on with your best judgment, or ask in plain text.';

/** What the user picked for one question: option labels, and the text of "Other". */
export interface QuestionChoice {
  picked: string[];
  other: string;
}

export const EMPTY_CHOICE: QuestionChoice = { picked: [], other: '' };

/**
 * The answer the CLI expects for one question: the picked label (single choice), the picked labels
 * joined with ", " (multi-select), with the "Other" text as one more entry. Empty when nothing was chosen.
 */
export function questionAnswer(q: Pick<AskUserQuestionItem, 'options' | 'multiSelect'>, c: QuestionChoice): string {
  const labels = new Set(q.options.map((o) => o.label));
  const picked = c.picked.filter((l) => labels.has(l));
  const other = c.other.trim();
  const parts = q.multiSelect ? [...picked, ...(other ? [other] : [])] : other ? [other] : picked.slice(0, 1);
  return parts.join(', ');
}

/** The `answers` record for `updatedInput`, keyed by question text; undefined until every question has an answer. */
export function questionAnswers(questions: readonly AskUserQuestionItem[], choices: readonly (QuestionChoice | undefined)[]): Record<string, string> | undefined {
  const answers: Record<string, string> = {};
  for (const [i, q] of questions.entries()) {
    const a = questionAnswer(q, choices[i] ?? EMPTY_CHOICE);
    if (!a) return undefined;
    answers[q.question] = a;
  }
  return answers;
}

/** Pick or unpick an option: a single-choice question keeps one label and clears "Other". */
export function toggleOption(q: Pick<AskUserQuestionItem, 'multiSelect'>, c: QuestionChoice, label: string): QuestionChoice {
  if (!q.multiSelect) return { picked: [label], other: '' };
  return { ...c, picked: c.picked.includes(label) ? c.picked.filter((l) => l !== label) : [...c.picked, label] };
}

/** Typing in "Other": a single-choice question then drops its picked option. */
export function setOther(q: Pick<AskUserQuestionItem, 'multiSelect'>, c: QuestionChoice, other: string): QuestionChoice {
  return q.multiSelect ? { ...c, other } : { picked: other.trim() ? [] : c.picked, other };
}
