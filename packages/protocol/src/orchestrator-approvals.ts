import { z } from 'zod';
import { QUESTION_LIMITS } from './agent.js';
import { applyBoardOps, cardContentHash, resolveRoles, type BoardOp, type KanbanBoard } from './board.js';
import { BUILTIN_HUMAN_PATHS, isPackageJson, matchHumanPath, type HumanPathRule } from './human-paths.js';
import { Id } from './id.js';
import { ORCHESTRATOR_CANCEL_WORDS, OrchestratorPresentation } from './orchestrator.js';
import { CONFIRM_NAME_MAX, plainText, settingsChangeLine } from './settings-change-text.js';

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

/**
 * Longest `command` in `prompts_list`: one command that writes a whole file must not make the answer too long for the
 * CLI, which would hide every other prompt with it. The pill has no such limit.
 */
export const LISTED_COMMAND_MAX = 20_000;

/** One pending prompt as `prompts_list` hands it to the orchestrator. */
export interface ListedPrompt {
  requestId: string;
  agentId: string;
  /** The agent's title, as the Wall shows it. */
  agent: string;
  kind: PromptKind;
  /** Short human summary ("Run npm test"): one line, cut at 120 characters. */
  summary: string;
  /** A shell command (`wholeCommand`): all of what would run, with its line breaks, up to `LISTED_COMMAND_MAX` characters. */
  command?: string;
  /** How many characters of `command` were left out at its end; absent when it is whole. */
  commandNotShown?: number;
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
export const NO_UI_APPROVAL_MESSAGE = 'No one could confirm this approval (no oIDE window was open, and no voice session could say it), so oIDE denied it.';

/** What the orchestrator should say about each outcome, in one short sentence. */
export const PROMPT_OUTCOME_LINES: Record<PromptAnswerOutcome, string> = {
  allowed: 'Done: allowed.',
  always: 'Done: allowed, and the rule is saved for the project.',
  denied: 'Done: denied.',
  cancelled: 'Cancelled: the person stopped it, and the prompt was denied. Do not try again; ask what they want.',
  'denied-no-ui': 'Denied: no oIDE window was open to show the countdown, and no voice session could say it. Say so.',
  gone: 'Nothing to do: the prompt was already answered or its agent stopped.',
};

/** The pill's line for a permission answer: "Allow Run npm test for Fix the login". */
export function promptConfirmLabel(decision: Exclude<PromptDecision, 'deny'>, summary: string, agent: string): string {
  const what = summary.trim().replace(/\s+/g, ' ') || 'this tool call';
  return clip(`${decision === 'always' ? 'Always allow' : 'Allow'} ${what} for ${agent.trim() || 'an agent'}`, CONFIRM_LABEL_MAX);
}

/** The orchestrator's MCP tool that approves board cards for the person (ADR 0037 amendment 2026-12-22). */
export const CARDS_APPROVE_TOOL = 'cards_approve';
/** Most cards one `cards_approve` call takes: one countdown names them all. */
export const CARDS_APPROVE_MAX = 20;

/**
 * `cards_approve`: the cards the person asked to approve, and the board `version` `board_read` returned when the
 * orchestrator read them. oIDE approves only what still reads as it did then. `asIs`: also approve a card triage sent
 * back to the person (`needs_person`), as it is (ADR 0057). `mode`: drive or background for this call, as on
 * `oide_invoke`.
 */
export const CardsApproveInput = z
  .object({
    boardId: Id,
    cardIds: z.array(z.string().min(1).max(64)).min(1).max(CARDS_APPROVE_MAX),
    version: z.number().int().positive(),
    asIs: z.boolean().optional(),
    mode: OrchestratorPresentation.optional(),
  })
  .strict();
export type CardsApproveInput = z.infer<typeof CardsApproveInput>;

/**
 * How a `cards_approve` call ended. `approved`: at least one card was approved. `already-approved`: every card that
 * could be approved already was. `not-approved`: no card could be (its column, or triage sent it back). `changed`: a
 * card no longer reads as it did at `version`, so nothing was approved. `cancelled`, `denied-no-ui` and `aborted`: how
 * the countdown ended; nothing was approved.
 */
export const CardsApproveOutcome = z.enum(['approved', 'already-approved', 'not-approved', 'changed', 'cancelled', 'denied-no-ui', 'aborted']);
export type CardsApproveOutcome = z.infer<typeof CardsApproveOutcome>;

/** What telemetry counts: the outcome, or a call refused outright (`not-asked`: a turn the person did not start). */
export const CardsApproveTracked = z.enum([...CardsApproveOutcome.options, 'not-asked', 'refused']);
export type CardsApproveTracked = z.infer<typeof CardsApproveTracked>;

/** One card of the answer. */
export const CardApproval = z.object({
  cardId: z.string(),
  title: z.string().optional(),
  result: z.enum(['approved', 'already-approved', 'not-approved']),
  /** Why it was not approved. */
  reason: z.string().optional(),
  /** Approved, but it waits for these cards (their titles) before Autopilot may start it. */
  blockedBy: z.array(z.string()).optional(),
});
export type CardApproval = z.infer<typeof CardApproval>;

/** What `cards_approve` answers: each card, whether Autopilot starts them, and a line the orchestrator can say. */
export const CardsApproveAnswer = z.object({
  outcome: CardsApproveOutcome,
  cards: z.array(CardApproval),
  /** The cards to read again with `board_read` before another try. */
  readAgain: z.array(z.string()).optional(),
  /** Autopilot on this board, when a card holds an approval. `unknown`: its state could not be read. */
  autopilot: z.enum(['on', 'off', 'paused', 'unknown']).optional(),
  say: z.string(),
});
export type CardsApproveAnswer = z.infer<typeof CardsApproveAnswer>;

/**
 * The pill's line for `cards_approve`: `Approve "Fix login" for work`, `Approve 2 cards for work: "A", "B"`. When it is
 * too long, the long titles are cut, never the list: the person sees every card named. `sentBack`: how many of them
 * triage sent back to the person and this approves as they are; the line says so.
 */
export function cardsConfirmLabel(titles: readonly string[], sentBack = 0): string {
  const clean = titles.map((t) => t.trim().replace(/\s+/g, ' '));
  const line = (max: number) => {
    const quoted = clean.map((t) => `"${clip(t, max)}"`);
    if (quoted.length === 1) return `Approve ${quoted[0]} for work${sentBack ? ' as it is (triage sent it back)' : ''}`;
    return `Approve ${quoted.length} cards for work${sentBack ? ` (${sentBack} sent back by triage)` : ''}: ${quoted.join(', ')}`;
  };
  let max = CONFIRM_LABEL_MAX;
  while (max > 1 && line(max).length > CONFIRM_LABEL_MAX) max--;
  return clip(line(max), CONFIRM_LABEL_MAX);
}

/**
 * What the voice says for `cards_approve`, while the pill shows `cardsConfirmLabel`: one card by its whole title
 * (`Approve "Fix login" for work`), several by their count (`Approve 20 cards for work`), since a list of cut titles
 * sounds like codes. It says when triage sent cards back, as the pill does.
 */
export function cardsConfirmSpoken(titles: readonly string[], sentBack = 0): string {
  if (titles.length === 1) return `Approve "${titles[0]!.trim().replace(/\s+/g, ' ')}" for work${sentBack ? ' as it is, triage sent it back' : ''}`;
  return `Approve ${titles.length} cards for work${sentBack ? `, ${sentBack} sent back by triage` : ''}`;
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

/** What a command is about, when oIDE can look up its title: an agent, an artifact (a board is one) or a project. */
export type ConfirmTarget = 'agent' | 'artifact' | 'project';
/** The current title of a target (main looks it up when the countdown starts); undefined for an unknown id. */
export type ConfirmNameOf = (target: ConfirmTarget, id: string) => string | undefined;

/** One risky IPC command: the pill's line, and (when only some input is risky) which input. */
export interface ConfirmRule {
  /** What goes ahead, in a few words ("Delete an artifact"): the line when nothing better is known. */
  label: string;
  /** Which target the call is about, the input key that holds its id, and the line with its title. */
  about?: { target: ConfirmTarget; key: string; line: (name: string, input: Record<string, unknown>) => string };
  /** Only this input needs the countdown; absent: every call. */
  when?: (input: Record<string, unknown>) => boolean;
  /** The pill's line for this input when it says more than `label` (the file a write changes). */
  describe?: (input: Record<string, unknown>, nameOf: ConfirmNameOf) => string | undefined;
}

type AboutLine = NonNullable<ConfirmRule['about']>['line'];
const agent = (line: AboutLine): Pick<ConfirmRule, 'about'> => ({ about: { target: 'agent', key: 'agentId', line } });
const artifact = (line: AboutLine, key = 'id'): Pick<ConfirmRule, 'about'> => ({ about: { target: 'artifact', key, line } });
const project = (line: AboutLine): Pick<ConfirmRule, 'about'> => ({ about: { target: 'project', key: 'projectId', line } });

/** A title the person or an agent wrote, safe and short enough for the pill's line; undefined when nothing is left. */
function titleFor(nameOf: ConfirmNameOf | undefined, target: ConfirmTarget, id: unknown): string | undefined {
  if (typeof id !== 'string' || !id) return undefined;
  return plainText(nameOf?.(target, id) ?? '', CONFIRM_NAME_MAX) || undefined;
}

const BUILTIN_RULES: readonly HumanPathRule[] = BUILTIN_HUMAN_PATHS.map((pattern) => ({ pattern, source: 'built-in' }));

/** A path that always needs a person (ADR 0035: `.oide/**`, `.claude/**`, workflows, lockfiles, `package.json`, …). */
export function isProtectedPath(path: string): boolean {
  return isPackageJson(path) || matchHumanPath(path, BUILTIN_RULES) !== undefined;
}

/** The pill's line for a write to `path` in a project: protected paths say so. */
function fileLine(path: unknown): string {
  const p = typeof path === 'string' && path.trim() ? path.trim() : '';
  if (!p) return 'Write a file in a project';
  return isProtectedPath(p) ? `Change a protected file: ${p}` : `Write ${p}`;
}

const BOARD_DELETES = new Set(['delete_card', 'delete_column', 'delete_property', 'delete_option', 'delete_comment']);
const boardOps = (i: Record<string, unknown>): Array<Record<string, unknown>> => (Array.isArray(i.ops) ? i.ops.filter((o): o is Record<string, unknown> => !!o && typeof o === 'object') : []);

/**
 * The IPC commands the orchestrator runs only after a countdown (voice approvals, ADR 0059 decision 8): whatever
 * deletes, archives, removes a worktree, approves, merges, lands or pushes work, starts an agent in Bypass or
 * allows a permission, and everything else the window asks the person to confirm first. A new command with such an
 * effect must be listed here, or the orchestrator runs it without a countdown (`oide_invoke` checks this list with
 * `confirmationFor`). A test checks every name is a registered command, and main's confirmation-coverage test
 * (`apps/desktop/src/main/ipc/confirm-coverage.test.ts`) fails when a command whose handler opens a native
 * confirmation is missing here.
 */
export const CONFIRM_COMMANDS: Readonly<Record<string, ConfirmRule>> = {
  // Deleting artifacts, folders and cards (and other board deletes).
  'artifacts.delete': { label: 'Delete an artifact', ...artifact((n) => `Delete ${n}`) },
  'artifacts.folderDelete': { label: 'Delete a folder of artifacts' },
  'artifacts.move': { label: 'Move an artifact between the repository and Personal', ...artifact((n, i) => `Move ${n} to ${i.location === 'repo' ? 'the repository' : 'Personal'}`) },
  // A batch that approves a card (moves or adds it into the queue) is checked on the board itself: `boardApplyApproval`.
  'artifacts.boardApply': {
    label: 'Delete from a board',
    ...artifact((n) => `Delete from the board ${n}`),
    when: (i) => boardOps(i).some((o) => BOARD_DELETES.has(String(o.op)) || (o.op === 'update_property' && 'type' in o)),
  },
  'artifacts.writeFiles': { label: 'Delete files of an artifact', ...artifact((n) => `Delete files of ${n}`), when: (i) => Array.isArray(i.deletes) && i.deletes.length > 0 },
  // Agents: archive, remove a worktree, delete, stop what the window asks about, compact, start in Bypass.
  'agents.archive': { label: 'Archive an agent', ...agent((n) => `Archive ${n}`) },
  'agents.remove': { label: 'Remove an agent and its worktree', ...agent((n, i) => `Remove ${n}${i.deleteWorktree === true ? ' and its worktree' : ''}`) },
  'agents.deletePermanently': { label: 'Delete an archived agent for good', ...agent((n) => `Delete ${n} for good`) },
  'agents.stopForCard': { label: 'Stop the agents working on a card', ...agent((n) => `Stop ${n}`) },
  'agents.stopBackgroundCommand': { label: "Stop an agent's background command", ...agent((n) => `Stop a background command of ${n}`) },
  'agents.compact': { label: "Compact an agent's session", ...agent((n) => `Compact the session of ${n}`) },
  'agents.spawn': {
    label: 'Start an agent in Bypass mode',
    when: (i) => i.mode === 'bypassPermissions',
    describe: (i) => {
      const title = typeof i.title === 'string' ? plainText(i.title, CONFIRM_NAME_MAX) : '';
      return title ? `Start ${title} in Bypass mode` : undefined;
    },
  },
  'agents.setMode': { label: 'Switch an agent to Bypass mode', ...agent((n) => `Switch ${n} to Bypass mode`), when: (i) => i.mode === 'bypassPermissions' },
  'agents.answerPermission': {
    label: "Allow an agent's permission prompt",
    ...agent((n) => `Allow the permission prompt of ${n}`),
    when: (i) => !!i.answer && typeof i.answer === 'object' && (i.answer as Record<string, unknown>).behavior === 'allow',
  },
  // Approving, merging, landing and pushing work.
  'artifacts.boardApprove': { label: 'Approve a card for work', ...artifact((n) => onBoard('Approve a card for work', n)) },
  'git.mergeLocal': { label: 'Merge work', ...agent((n) => `Merge ${n} into main`) },
  'git.openPr': { label: 'Push and open a pull request', ...agent((n) => `Push ${n} and open a pull request`) },
  'git.push': { label: 'Push a branch', ...project((n) => `Push the current branch of ${n}`) },
  'git.pullDiverged': { label: 'Pull and push main', ...project((n) => `Pull and push main in ${n}`), when: (i) => i.push === true },
  'git.pushToPr': { label: 'Push to a pull request', ...agent((n) => `Push ${n} to its pull request`) },
  'landing.retry': { label: 'Try a refused push to main again', ...project((n) => `Try the refused push to main again in ${n}`) },
  'landing.revert': { label: 'Revert landed work' },
  'checks.accept': { label: "Accept a project's checks", ...project((n) => `Accept the checks of ${n}`) },
  'checks.save': { label: "Change a project's checks", ...project((n) => `Change the checks of ${n}`) },
  // Worktrees, files and changes.
  'git.discard': { label: 'Revert changes on a branch', ...project((n) => `Revert uncommitted changes in ${n}`) },
  'git.pruneOrphans': { label: 'Remove orphaned worktrees', ...project((n) => `Remove orphaned worktrees of ${n}`) },
  'git.leftoverRemove': { label: 'Delete leftover branches or folders', ...project((n) => `Delete leftover branches or folders of ${n}`) },
  'files.delete': { label: 'Delete a file' },
  'files.discardChanges': { label: 'Discard changes to a file' },
  'files.replace': { label: 'Replace text across files' },
  // Every write to a project file (the orchestrator never edits a project unseen): a protected path (`.oide/**`, its
  // permission rules, `.claude/**`, workflows, `package.json`, lockfiles) says so on the pill.
  'files.write': { label: 'Write a file in a project', describe: (i) => fileLine(i.path) },
  'files.create': { label: 'Create a file in a project', describe: (i) => (i.kind === 'dir' ? `Create the folder ${String(i.path ?? '')}` : fileLine(i.path)) },
  'files.rename': { label: 'Rename a file in a project', describe: (i) => (isProtectedPath(String(i.from ?? '')) || isProtectedPath(String(i.to ?? '')) ? `Change a protected file: ${String(i.from ?? '')} → ${String(i.to ?? '')}` : `Rename ${String(i.from ?? '')} to ${String(i.to ?? '')}`) },
  'files.copy': { label: 'Copy or move a file in a project', describe: (i) => `${i.move === true ? 'Move' : 'Copy'} ${String(i.from ?? '')}${typeof i.toDir === 'string' && isProtectedPath(`${i.toDir}/x`) ? ' into a protected folder' : ''}` },
  'files.writeImage': { label: 'Write an image in a project', describe: (i) => (i.overwrite === true ? `Replace the image ${String(i.path ?? '')}` : fileLine(i.path)) },
  'push.remove': { label: 'Stop notifications to a device' },
  'push.setVaultAlerts': { label: 'Turn Vault alerts to a device on or off' },
  // Running code: a script, the checks, a language server's installer, an extension's command or deploy action.
  'terminal.runScript': { label: 'Run a script in a terminal' },
  'checks.run': { label: "Run a project's checks", ...agent((n) => `Run the checks on ${n}`) },
  'verification.rerunLine': { label: "Run held agents' checks again" },
  'lsp.install': { label: 'Install a language server' },
  'extensions.runCommand': { label: 'Run an extension command' },
  'extensions.runDeployTarget': { label: "Run an extension's deploy action", ...agent((n) => `Run an extension's deploy action on ${n}`) },
  'extensions.runProjectCommand': { label: 'Run an extension command on a project', ...project((n) => `Run an extension command on ${n}`) },
  'extensions.runStatusAction': { label: "Run an action of an extension's status", ...project((n) => `Run an action of an extension's status on ${n}`) },
  // Projects, accounts, settings, schedules, extensions, updates, terminals.
  'projects.remove': { label: 'Remove a project from oIDE', ...project((n) => `Remove ${n} from oIDE`) },
  // Trust turns on the repository's `.oide/setup`, its permission allow rules and its project MCP servers.
  'projects.trust': { label: 'Trust a project: its setup, allow rules and MCP servers will run', ...project((n) => `Trust ${n}: its setup, allow rules and MCP servers will run`), when: (i) => i.trusted === true },
  'projects.delete': { label: 'Delete a project', ...project((n) => `Delete the project ${n}`) },
  'accounts.remove': { label: 'Remove an account' },
  'settings.update': { label: 'Change settings', describe: (i, nameOf) => settingsChangeLine(i.patch, CONFIRM_LABEL_MAX, (id) => titleFor(nameOf, 'project', id)) },
  'settings.saveProjectPermissions': { label: "Change a project's permission rules", ...project((n) => `Change the permission rules of ${n}`) },
  // The other writes to a project's `.oide/` files (paths that always need a person, ADR 0035).
  'settings.saveProjectConfig': { label: "Change a project's paths that always need a person", ...project((n) => `Change the paths that always need a person in ${n}`) },
  'settings.saveProjectSetup': { label: "Change a project's worktree setup command", ...project((n, i) => `${i.setup === null ? 'Remove' : 'Change'} the worktree setup command of ${n}`) },
  'settings.saveProjectDesignRules': { label: "Change a project's design rules", ...project((n) => `Change the design rules of ${n}`) },
  'settings.saveTechnique': { label: "Change a project's technique", ...project((n) => `Change a technique of ${n}`), when: (i) => typeof i.projectId === 'string' && i.projectId.length > 0 },
  'settings.saveCustomModel': { label: 'Save a custom model' },
  'settings.deleteCustomModel': { label: 'Remove a custom model' },
  'settings.deleteTechnique': { label: 'Delete a technique', ...project((n) => `Delete a technique of ${n}`) },
  'autopilot.setEnabled': { label: 'Switch Autopilot on for a board', ...artifact((n) => `Switch Autopilot on for ${n}`, 'boardId'), when: (i) => i.enabled === true },
  // The person's path only (no MCP tool reaches it): through the orchestrator, only after the person's countdown.
  'autopilot.triageAgain': { label: "Run a board's triage again", ...artifact((n) => `Run the triage of ${n} again`, 'boardId') },
  'artifacts.triageProposed': { label: "Triage a board's proposed cards", ...artifact((n) => `Triage the proposed cards of ${n}`) },
  'schedules.save': { label: 'Switch a schedule on', when: (i) => i.enabled === true },
  'schedules.setEnabled': { label: 'Switch a schedule on', when: (i) => i.enabled === true },
  'schedules.delete': { label: 'Delete a schedule' },
  'custom.probeCommand': { label: 'Run a command to probe a custom server' },
  'custom.save': { label: 'Save a custom server' },
  'custom.importSelected': { label: 'Import custom servers' },
  'custom.remove': { label: 'Remove a custom server' },
  'extensions.install': { label: 'Install an extension' },
  'extensions.addFromGit': { label: 'Download an extension from git' },
  'extensions.setEnabled': { label: 'Turn on an extension', ...project((n) => `Turn on an extension for ${n}`), when: (i) => i.enabled === true },
  'extensions.update': { label: 'Update an extension' },
  'extensions.uninstall': { label: 'Uninstall an extension' },
  // A text setting can name the program an extension's MCP server runs for every new agent (`${setting:<key>}`),
  // like the CLI path; the protocol cannot tell which keys do, so every text value waits for the person.
  'extensions.setSetting': {
    label: "Change an extension's setting",
    when: (i) => i.value === null || typeof i.value === 'string',
    describe: (i) => (i.value === null ? `Clear the extension setting ${String(i.key ?? '')}` : `Set the extension setting ${String(i.key ?? '')}`),
  },
  'updates.install': { label: 'Restart oIDE to update' },
  'shell.openLink': { label: 'Open a link in the browser' },
  'terminal.write': { label: 'Type into a terminal' },
  'terminal.kill': { label: 'Stop a terminal' },
};

/** A board step's line with the board's title: "Approve a card for work on the board Backlog". */
function onBoard(line: string, name: string): string {
  return `${line} on the board ${name}`;
}

/** The same for a batch `boardApplyApproval` found to approve work, with the board's title when it is known. */
export function boardApprovalLine(line: string, boardId: string, nameOf?: ConfirmNameOf): string {
  const name = titleFor(nameOf, 'artifact', boardId);
  return name ? onBoard(line, name) : line;
}

/** The pill's line for an orchestrator's `artifacts.boardApply` batch that approves work (`boardApplyApproval`). */
export const BOARD_APPLY_APPROVES = 'Approve a card for work';
/** The same, for a batch that changes what an approved card asks for. */
export const BOARD_APPLY_CHANGES_APPROVED = 'Change a card approved for work';

/**
 * `artifacts.boardApply` is the person's path (ADR 0037): a card it moves or adds into the queue column is approved,
 * and an approved card it edits in the queue keeps its approval with the new content, so Autopilot may start it.
 * Through `oide_invoke` that is the orchestrator approving work, which goes through the countdown like
 * `artifacts.boardApprove`. Main reads the board (and which cards hold a person's approval, `approved`) and asks this
 * before it runs the batch: it applies `ops` to a copy as the store does and returns the pill's line when the batch
 * would approve a card (one it adds into the queue, or one it moves there whose `seen` hash still matches) or change
 * an approved card that stays in the queue; undefined otherwise, and for a batch that cannot apply (the router
 * refuses it the same way).
 */
export function boardApplyApproval(board: KanbanBoard, input: { ops: readonly BoardOp[]; seen?: Readonly<Record<string, string>> }, approved: ReadonlySet<string>): string | undefined {
  let after: ReturnType<typeof applyBoardOps>;
  try {
    after = applyBoardOps(board, input.ops, { author: 'user' });
  } catch {
    return undefined;
  }
  const queue = resolveRoles(after.board).queue;
  if (!queue) return undefined;
  const seen = input.seen ?? {};
  const inQueue = (id: string) => after.board.cards.find((c) => c.id === id)?.column === queue;
  const enters = after.moves.some((m) => {
    if (m.to !== queue || !inQueue(m.cardId)) return false;
    const was = board.cards.find((c) => c.id === m.cardId);
    return was ? seen[m.cardId] === cardContentHash(was) : m.from === null;
  });
  if (enters) return BOARD_APPLY_APPROVES;
  const changed = [...approved].some((id) => {
    const was = board.cards.find((c) => c.id === id);
    const now = after.board.cards.find((c) => c.id === id);
    return !!was && !!now && inQueue(id) && !after.moves.some((m) => m.cardId === id && m.from === queue) && cardContentHash(was) !== cardContentHash(now);
  });
  return changed ? BOARD_APPLY_CHANGES_APPROVED : undefined;
}

/**
 * The pill's line when `command` with `input` needs a countdown; undefined when it runs at once. `nameOf` gives the
 * title of the agent, artifact or project it is about; without it, or for an unknown id, the line is the rule's label.
 */
export function confirmationFor(command: string, input: unknown, nameOf: ConfirmNameOf = () => undefined): string | undefined {
  const rule = Object.hasOwn(CONFIRM_COMMANDS, command) ? CONFIRM_COMMANDS[command] : undefined;
  if (!rule) return undefined;
  const i = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (rule.when && !rule.when(i)) return undefined;
  const title = rule.about && titleFor(nameOf, rule.about.target, i[rule.about.key]);
  return plainText((title && rule.about?.line(title, i)) || rule.describe?.(i, nameOf) || rule.label, CONFIRM_LABEL_MAX);
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}
