/**
 * Language-server problems (ADR 0019) handed to an agent: "Fix with an agent" on a Problems row,
 * the Problems header (every problem of the file) or the editor's quick fix opens Spawn with the
 * goal built here, which the user reviews or edits before the agent starts. Pure, no Monaco.
 */
import type { LspDiagnostic } from '@oide/protocol';

/** At most this many problems are written into one goal; the agent is told about the rest. */
export const GOAL_MAX_PROBLEMS = 50;
/** A problem's message is cut after this many characters (some servers print whole types). */
const MESSAGE_MAX = 1200;

const SEVERITY_LABEL: Record<number, string> = { 1: 'Error', 2: 'Warning', 3: 'Info', 4: 'Hint' };
export type ProblemSeverity = 'error' | 'warning' | 'info' | 'hint';
const SEVERITY_NAME: Record<number, ProblemSeverity> = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };

export const severityName = (d: LspDiagnostic): ProblemSeverity => SEVERITY_NAME[d.severity] ?? 'error';

/** Errors first, then warnings, infos and hints; by position within each. */
export function sortProblems(list: readonly LspDiagnostic[]): LspDiagnostic[] {
  return [...list].sort((a, b) => a.severity - b.severity || a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}

/** The most severe problem's severity (`error` for an empty list). */
export function worstSeverity(list: readonly LspDiagnostic[]): ProblemSeverity {
  return list.length ? SEVERITY_NAME[Math.min(...list.map((d) => d.severity))] ?? 'error' : 'error';
}

function where(d: LspDiagnostic): string {
  return `line ${d.range.start.line + 1}, column ${d.range.start.character + 1}`;
}

function origin(d: LspDiagnostic): string {
  const parts = [d.source, d.code].filter(Boolean);
  return parts.length ? ` (${parts.join(' ')})` : '';
}

/** The message as a Markdown quote, every line kept, cut when very long. */
function quote(message: string): string {
  const text = message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX)}…` : message;
  return text
    .trimEnd()
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
}

/**
 * Spawn's goal for fixing `list` (one problem or all of a file's) in `path`, relative to its
 * checkout. The agent is asked to fix the cause, not to silence the check.
 */
export function problemsGoal(path: string, list: readonly LspDiagnostic[]): string {
  const sorted = sortProblems(list);
  const shown = sorted.slice(0, GOAL_MAX_PROBLEMS);
  const one = sorted.length === 1;
  const head = one
    ? [`Fix this ${(SEVERITY_LABEL[shown[0]!.severity] ?? 'Error').toLowerCase()} in ${path} at ${where(shown[0]!)}, reported by the language server${origin(shown[0]!)}:`, '', quote(shown[0]!.message)]
    : [
        `Fix these ${sorted.length} problems the language server reports in ${path}:`,
        '',
        ...shown.flatMap((d) => [`- ${SEVERITY_LABEL[d.severity] ?? 'Error'} at ${where(d)}${origin(d)}:`, '', quote(d.message).replace(/^/gm, '  '), '']),
        ...(sorted.length > shown.length ? [`…and ${sorted.length - shown.length} more of lower or equal severity: fix those too.`, ''] : []),
      ];
  return [
    ...head,
    ...(one ? [''] : []),
    `1. Read ${path} around ${one ? 'it' : 'each one'} and find the cause. Fix the cause rather than silencing the check: no ignore comments, disabled rules or casts unless that truly is the right fix, and then say why.`,
    `2. Where the fix changes an API or behaviour that other code uses, update those callers too.`,
    "3. Run the project's typecheck, tests and lint, and fix what fails.",
    `4. In your summary, say what caused ${one ? 'the problem' : 'each problem'} and how you fixed it.`,
  ].join('\n');
}
