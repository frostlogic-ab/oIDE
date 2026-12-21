import { z } from 'zod';
import { QUESTION_LIMITS } from './agent.js';
import { Id } from './id.js';
import { ORCHESTRATOR_CANCEL_WORDS } from './orchestrator.js';

/**
 * Voice approvals (ADR 0059 decision 8, wiki orchestrator.md › Voice approvals): the orchestrator answers the
 * person's Needs you prompts and runs risky commands, and every risky step goes through a countdown the person can
 * cancel (the Freefall pattern). A misheard "yes" is never final: Allow and Always wait `confirmSeconds`, a pill with
 * Cancel and Now shows them, and a cancel word heard on the transcript stops them without a model turn. Deny and
 * reads never wait.
 */

/** The orchestrator's MCP tools for prompts (offered to `kind: 'orchestrator'` only). */
export const ORCHESTRATOR_PROMPT_TOOLS = {
  /** Every pending permission prompt and question of the other agents. Read-only: no countdown. */
  list: 'prompts_list',
  /** Answer one: `deny` at once; `allow` and `always` after the countdown. */
  answer: 'prompt_answer',
} as const;

/** How the orchestrator answers a prompt. `always` also saves the prompt's suggested rule for its project. */
export const PromptDecision = z.enum(['allow', 'deny', 'always']);
export type PromptDecision = z.infer<typeof PromptDecision>;

/** `prompt_answer`: the exact pending request id, the decision and, for a question, the answers by question text. */
export const PromptAnswerInput = z
  .object({
    requestId: Id,
    decision: PromptDecision,
    /** An AskUserQuestion: question text → the chosen label(s) or the person's own words. */
    answers: z.record(z.string().max(2000), z.string().max(QUESTION_LIMITS.answer)).optional(),
  })
  .strict();
export type PromptAnswerInput = z.infer<typeof PromptAnswerInput>;

/** What a pending prompt asks: a tool call to allow, questions to answer, a plan to approve, or an agent to start. */
export const PromptKind = z.enum(['permission', 'question', 'plan', 'agent-start']);
export type PromptKind = z.infer<typeof PromptKind>;

/** One pending prompt as `prompts_list` hands it to the orchestrator. */
export interface ListedPrompt {
  requestId: string;
  agentId: string;
  /** The agent's title, as the Wall shows it. */
  agent: string;
  kind: PromptKind;
  /** Short human summary ("Run npm test"). */
  summary: string;
  toolName: string;
  /** The rule `always` would save ("Bash(npm test)"); absent when Always is not offered. */
  suggestedRule?: string;
  /** An AskUserQuestion: its questions and their option labels. */
  questions?: Array<{ question: string; options: string[]; multiSelect?: boolean }>;
  /** Milliseconds since it was asked. */
  waitingMs: number;
}

/**
 * How `prompt_answer` ended. `allowed` / `always`: the countdown ran out or the person pressed Now. `denied`: a `deny`
 * (no countdown). `cancelled`: the person cancelled the countdown (Cancel, Esc or a cancel word), and the prompt was
 * denied. `denied-no-ui`: no window and no voice session could show the countdown, so the prompt was denied. `gone`:
 * the prompt was answered elsewhere or its agent stopped before the answer.
 */
export const PromptAnswerOutcome = z.enum(['allowed', 'always', 'denied', 'cancelled', 'denied-no-ui', 'gone']);
export type PromptAnswerOutcome = z.infer<typeof PromptAnswerOutcome>;

/** The message the agent gets when the person cancelled the orchestrator's Allow. */
export const CANCELLED_APPROVAL_MESSAGE = 'The person cancelled this approval. Do not retry this tool call; wait for their instructions.';
/** The message the agent gets when no window or voice session could show the countdown. */
export const NO_UI_APPROVAL_MESSAGE = 'No one could confirm this approval (no oIDE window or voice session was open), so oIDE denied it.';

/** What the orchestrator should say about each outcome, in one short sentence. */
export const PROMPT_OUTCOME_LINES: Record<PromptAnswerOutcome, string> = {
  allowed: 'Done: allowed.',
  always: 'Done: allowed, and the rule is saved for the project.',
  denied: 'Done: denied.',
  cancelled: 'Cancelled: the person stopped it, and the prompt was denied. Do not try again; ask what they want.',
  'denied-no-ui': 'Denied: no oIDE window or voice session was open to show the countdown. Say so.',
  gone: 'Nothing to do: the prompt was already answered or its agent stopped.',
};

/** The pill's line for a permission answer: "Allow Run npm test for Fix the login". */
export function promptConfirmLabel(decision: Exclude<PromptDecision, 'deny'>, summary: string, agent: string): string {
  const what = summary.trim().replace(/\s+/g, ' ') || 'this tool call';
  return clip(`${decision === 'always' ? 'Always allow' : 'Allow'} ${what} for ${agent.trim() || 'an agent'}`, CONFIRM_LABEL_MAX);
}

/** Longest pill line (the `confirm` event's `label`). */
export const CONFIRM_LABEL_MAX = 300;

/**
 * True when a transcript holds a cancel word ("cancel", "stop", "wait", "no") as a word of its own, in any case
 * and with any punctuation: "No!", "wait a second", "stop, stop". Matched in oIDE, never by a model. "Know",
 * "nobody" and "cancellation" do not match.
 */
export function hasCancelWord(transcript: string): boolean {
  const words = transcript.toLowerCase().split(/[^\p{L}\p{N}']+/u);
  return words.some((w) => (ORCHESTRATOR_CANCEL_WORDS as readonly string[]).includes(w));
}

/** True when a transcript says nothing but cancel words ("No.", "stop, stop", "wait!"): it is used up by the cancel. */
export function isOrchestratorCancelOnly(transcript: string): boolean {
  const words = transcript.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  return words.length > 0 && words.every((w) => (ORCHESTRATOR_CANCEL_WORDS as readonly string[]).includes(w));
}

/** `orchestrator.confirmAnswer`: the pill's Cancel (or Esc) or Now, for the exact countdown id. */
export const OrchestratorConfirmAction = z.enum(['cancel', 'now']);
export type OrchestratorConfirmAction = z.infer<typeof OrchestratorConfirmAction>;
export const OrchestratorConfirmAnswerInput = z.object({ id: z.string().min(1).max(64), action: OrchestratorConfirmAction }).strict();
export type OrchestratorConfirmAnswerInput = z.infer<typeof OrchestratorConfirmAnswerInput>;

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}
