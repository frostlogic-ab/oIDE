/**
 * What waits for an answer on the line, grouped so that one click answers every agent that asks the same (the cards of
 * `AnswerStrip.tsx`). A permission answer is a security decision: a group holds only requests that are truly the same,
 * and each is still answered on its own (`allowAll` and `denyAll` in ../actions.ts). Pure.
 */
import { ASK_USER_QUESTION_TOOL, plainText, type AgentSummary, type PermissionRequest } from '@oide/protocol';
import { formatResetTime } from '../../../lib/format';
import { lineMarkOf, lineOrder, lineStepOf, sortStep } from '../../../lib/line';
import { wholeInput } from '../../../lib/wholeInput';
import { isNeedsYou, waitsForChecksAccept, workNeedsYou } from '../../../stores/agents';
import { sinceTime } from '../../Vault/time';
import { allowedFromTile, permissionView } from '../logic';

/** The strip shows this many cards, and says how many more there are. */
export const MAX_CARDS = 5;

/** One agent's request, as it was on screen. */
export interface AskedRequest {
  agentId: string;
  request: PermissionRequest;
}

export type AskGroup =
  /** `agents[i]` made `asked[i]`. */
  | { kind: 'permission'; key: string; agents: AgentSummary[]; asked: AskedRequest[] }
  /** Answered in Focus: questions, and what must be read there in full (a plan, starting an agent). */
  | { kind: 'question'; key: string; agents: AgentSummary[] }
  | { kind: 'stopped'; key: string; agents: AgentSummary[] }
  | LimitGroup
  /** Finished work of one project that can merge from here into `target`, oldest first. */
  | MergeGroup
  /** Finished work that cannot: `why[i]` says why `agents[i]` does not. */
  | { kind: 'review'; key: string; agents: AgentSummary[]; why: string[] }
  /** The locked Vault: every agent that waits for it, in any project. One unlock is for all of them. */
  | { kind: 'vault'; key: string; agents: AgentSummary[] }
  | VaultRequestGroup;

/** Agents without access to the same entry of the Vault, the longest wait first. Answered in Focus: the reason must be read first. */
export interface VaultRequestGroup {
  kind: 'vault-request';
  key: string;
  agents: AgentSummary[];
  /** Missing until main has told the names. */
  entry?: string;
}

/** What the strip knows of the Vault. Undefined: there is none. */
export type VaultAsked = { locked: true; agents: readonly AgentSummary[] } | { locked: false; asking: ReadonlyArray<{ agent: AgentSummary; entry?: { id: string; name: string } | undefined }> };

/** Agents the plan limit holds: all whose limit has reset (`canResume`), or those that wait for the same reset. */
export interface LimitGroup {
  kind: 'limit';
  key: string;
  agents: AgentSummary[];
  canResume: boolean;
  /** When it resets; undefined when the CLI did not say. */
  resetAt?: number;
}

export interface MergeGroup {
  kind: 'merge';
  key: string;
  agents: AgentSummary[];
  projectId: string;
  target: string;
}

/** Input fields in which the agent only describes the call, each in its own words. They change nothing about what runs. */
const NOTES: Readonly<Record<string, string>> = { Bash: 'description', PowerShell: 'description', run_command: 'toolSummary' };

/** The same text for the same value, whatever the order of its keys. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  const fields = Object.entries(value).filter(([, v]) => v !== undefined);
  return `{${fields.sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join()}}`;
}

const slashes = (path: string): string => path.replaceAll('\\', '/');

/** Two requests have the same key only when allowing one means the same as allowing the other. */
export function requestKey(agent: Pick<AgentSummary, 'projectId' | 'worktreePath'>, { toolName, input }: Pick<PermissionRequest, 'toolName' | 'input'>): string {
  let same = input;
  const note = NOTES[toolName];
  if (note && input && typeof input === 'object') {
    const fields: Record<string, unknown> = { ...input, [note]: undefined };
    // Codex names the folder a command runs in; the others always run it in the agent's own.
    if (typeof fields.cwd === 'string' && slashes(fields.cwd) === slashes(agent.worktreePath ?? '')) fields.cwd = undefined;
    same = fields;
  }
  return [agent.projectId, toolName, canonical(same)].join('\n');
}

/** The agents of `agents` whose request is the same as `agent`'s, itself included; none when it must be read in full first. */
export function askingTheSame(agent: AgentSummary, agents: readonly AgentSummary[]): AskedRequest[] {
  const key = (a: AgentSummary): string | undefined => {
    const request = a.pendingPermission;
    return request && lineMarkOf(a)?.mark === 'permission' && allowedFromTile(request) ? requestKey(a, request) : undefined;
  };
  const own = key(agent);
  return own === undefined ? [] : sortStep('working', agents).flatMap((a) => (key(a) === own ? [{ agentId: a.id, request: a.pendingPermission! }] : []));
}

/** Finished work that only Review can take, and why it cannot merge from the line (`BLOCKED` in lib/mergeAgent.ts). */
export interface ReviewWork {
  agent: AgentSummary;
  why: string;
}

/** Finished work that waits for the person, split by whether it can merge from the line (`useReadyWork`). */
export interface ReadyWork {
  merge: readonly MergeGroup[];
  review: readonly ReviewWork[];
}

/** Whether Resume on a card may resume this agent: it stopped with an error, or its plan limit is known to have reset (hard rule 6). */
export function canResume(a: AgentSummary, now: number): boolean {
  if (a.resumeBlocked) return false;
  return a.status === 'error' || (a.status === 'rate-limited' && a.rateLimitResetAt !== undefined && a.rateLimitResetAt <= now);
}

/** One card for all that can go on, then one per reset time, the soonest first, and last those without a known time. */
function limitGroups(agents: readonly AgentSummary[], now: number): LimitGroup[] {
  const groups = new Map<string, LimitGroup>();
  for (const agent of agents) {
    const resetAt = agent.rateLimitResetAt;
    const over = canResume(agent, now);
    // By the minute, as the card shows it.
    const key = `limit:${over ? 'over' : resetAt === undefined ? 'unknown' : Math.floor(resetAt / 60_000)}`;
    const group = groups.get(key) ?? { kind: 'limit', key, agents: [], canResume: over, ...(over ? {} : { resetAt }) };
    group.agents.push(agent);
    groups.set(key, group);
  }
  const at = (g: LimitGroup): number => (g.canResume ? 0 : (g.resetAt ?? Infinity));
  return [...groups.values()].sort((x, y) => (at(x) < at(y) ? -1 : 1));
}

/** A locked Vault nobody waits for: it is said, but there is nothing to clear. */
export const isQuiet = (group: AskGroup): boolean => group.kind === 'vault' && !group.agents.length;

/** A card that only says how long to wait: it clears nothing, so it never takes the place of one that does. */
const onlyWaits = (group: AskGroup): number => ((group.kind === 'limit' && !group.canResume) || isQuiet(group) ? 1 : 0);

function vaultGroups(vault: VaultAsked | undefined): AskGroup[] {
  if (!vault) return [];
  if (vault.locked) return [{ kind: 'vault', key: 'vault', agents: [...vault.agents] }];
  const groups = new Map<string, VaultRequestGroup>();
  for (const { agent, entry } of vault.asking) {
    const key = `vault-request:${entry?.id ?? ''}`;
    const group = groups.get(key) ?? { kind: 'vault-request', key, agents: [], ...(entry && { entry: entry.name }) };
    group.agents.push(agent);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * The cards for these agents and this finished work, the largest first. Of the same size: the Vault, merges,
 * then requests, questions, errors, plan limits that have reset, and what only opens Review. Last, whatever their size,
 * plan limits that have not.
 */
export function askGroups(agents: readonly AgentSummary[], ready: ReadyWork = { merge: [], review: [] }, now: number = Date.now(), vault?: VaultAsked): AskGroup[] {
  const requests = new Map<string, Extract<AskGroup, { kind: 'permission' }>>();
  const questions: AgentSummary[] = [];
  const stopped: AgentSummary[] = [];
  const limited: AgentSummary[] = [];
  for (const agent of sortStep('working', agents)) {
    const mark = lineMarkOf(agent)?.mark;
    const request = agent.pendingPermission;
    if (mark === 'question') questions.push(agent);
    else if (mark === 'stopped' && agent.status === 'error' && !agent.resumeBlocked) stopped.push(agent);
    else if (mark === 'limit' && !agent.resumeBlocked) limited.push(agent);
    else if (mark === 'permission' && request && !allowedFromTile(request)) questions.push(agent);
    else if (mark === 'permission' && request) {
      const key = requestKey(agent, request);
      const group = requests.get(key) ?? { kind: 'permission', key, agents: [], asked: [] };
      group.agents.push(agent);
      group.asked.push({ agentId: agent.id, request });
      requests.set(key, group);
    }
  }
  const groups: AskGroup[] = [...vaultGroups(vault), ...ready.merge, ...requests.values()];
  if (questions.length) groups.push({ kind: 'question', key: 'question', agents: questions });
  if (stopped.length) groups.push({ kind: 'stopped', key: 'stopped', agents: stopped });
  groups.push(...limitGroups(limited, now));
  if (ready.review.length) groups.push({ kind: 'review', key: 'review', agents: ready.review.map((r) => r.agent), why: ready.review.map((r) => r.why) });
  return groups.sort((x, y) => onlyWaits(x) - onlyWaits(y) || y.agents.length - x.agents.length);
}

/**
 * The agents that wait for the person in any way, also those no card can answer (a failed gate, for one), in the order of
 * their rows. Not the work oIDE lands on its own (`landsItself`).
 */
export function waitingAgents(agents: readonly AgentSummary[], landsItself: (a: AgentSummary) => boolean = () => false): AgentSummary[] {
  return lineOrder(agents).filter((a) => isNeedsYou(a) || (lineStepOf(a) === 'ready' && !landsItself(a)));
}

type Wait = (n: number) => string;
const wait =
  (one: string, more: string): Wait =>
  (n) =>
    `${n} ${n === 1 ? one : more}`;
const WAIT = {
  permission: wait('wants permission', 'want permission'),
  question: wait('has a question', 'have a question'),
  budget: wait('is over its budget', 'are over their budget'),
  stopped: wait('stopped with an error and cannot be resumed', 'stopped with an error and cannot be resumed'),
  limit: wait('hit the plan limit and cannot be resumed', 'hit the plan limit and cannot be resumed'),
  checks: wait('failed its checks', 'failed their checks'),
  gate: wait('could not be verified', 'could not be verified'),
  accept: wait('waits for you to accept the checks', 'wait for you to accept the checks'),
  unchecked: wait('was not checked', 'were not checked'),
  review: wait('waits for your review', 'wait for your review'),
  vault: wait('waits for the vault', 'wait for the vault'),
};

/** What an agent that no card can answer waits for. Errors and plan limits have a card unless they cannot be resumed. */
function waitOf(a: AgentSummary): Wait {
  // Only the Vault: `isNeedsYou` counts it, whatever its mark.
  if (isNeedsYou(a) && !workNeedsYou(a)) return WAIT.vault;
  switch (lineMarkOf(a)?.mark) {
    case 'vault':
      return WAIT.vault;
    case 'permission':
      return WAIT.permission;
    case 'question':
      return WAIT.question;
    case 'stopped':
      return a.status === 'error' ? WAIT.stopped : WAIT.budget;
    case 'limit':
      return WAIT.limit;
    case 'failed':
      // The gate also fails without a failed check: the reviewer gave no verdict, for one.
      return a.verification?.checks === 'failed' ? WAIT.checks : WAIT.gate;
    case 'unchecked':
      return waitsForChecksAccept(a) || a.verification?.missing === 'not-accepted' ? WAIT.accept : WAIT.unchecked;
    default:
      return WAIT.review;
  }
}

/** "2 failed their checks, 1 was not checked": what these agents wait for, in the order of the first of each. */
export function waitText(agents: readonly AgentSummary[]): string {
  const counts = new Map<Wait, number>();
  for (const a of agents) counts.set(waitOf(a), (counts.get(waitOf(a)) ?? 0) + 1);
  return [...counts].map(([say, n]) => say(n)).join(', ');
}

/** Words, or an agent whose title is a link to it. */
export type NextPart = string | AgentSummary;

export interface AskText {
  /** Before the command: "3 want", "1 wants to edit", "2 have a question". */
  title: string;
  /** All of what is allowed, never cut: the command, the file, the address, or the tool's whole input. */
  target?: string;
  /** The entry of the Vault it is about, after the title. */
  entry?: string;
  /** What went wrong, on a card for agents that stopped with the same error. */
  error?: string;
  /** What the answer does, and to whom; for Review a line per reason. The last part is always words. */
  next: NextPart[];
  button: string;
  /** Only on a request that can be answered from here: the button that refuses it, and in a few words what both buttons answer. */
  deny?: string;
  about?: string;
}

/** "Coupon field and Order summary panel"; of more than three, the first two and how many more. */
export function names(agents: readonly { title: string }[]): string {
  return listed(agents).map((part) => (typeof part === 'string' ? part : part.title)).join('');
}

/** Of more than `most`, the first two. */
function listed<T extends { title: string }>(agents: readonly T[], most = 3): Array<T | string> {
  const shown = agents.slice(0, agents.length > most ? 2 : most);
  const rest = agents.length - shown.length;
  const parts = shown.flatMap((a, i) => (i === 0 ? [a] : [!rest && i === shown.length - 1 ? ' and ' : ', ', a]));
  return rest ? [...parts, ` and ${rest} more`] : parts;
}

const carryOn = (agents: readonly AgentSummary[]): NextPart[] => [...listed(agents), agents.length === 1 ? ' carries on.' : ' carry on.'];

const ERROR_MAX = 200;
/** Far more than is shown: a whole log in an error is not read to its end. */
const ERROR_READ = 4000;
// eslint-disable-next-line no-control-regex -- terminal colours, which a CLI's stderr can have
const COLOURS = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** The first line that says something of the error the agent stopped with, as plain text. */
export function errorLine({ error }: Pick<AgentSummary, 'error'>, max = ERROR_MAX): string | undefined {
  const line = error?.slice(0, ERROR_READ).replace(COLOURS, '').split(/[\r\n\u2028\u2029]/).map((l) => plainText(l, ERROR_READ)).find(Boolean);
  return line && plainText(line, max);
}

/** The first line that says something of the error all of them stopped with, as plain text and cut; undefined when they differ or one has none. */
function sharedError(agents: readonly AgentSummary[]): string | undefined {
  // Compared before the cut: two long errors can differ only at their end.
  const lines = agents.map((a) => errorLine(a, ERROR_READ));
  const [first] = lines;
  return first && lines.every((l) => l === first) ? plainText(first, ERROR_MAX) : undefined;
}

/** "to edit" and the file; no words for a command, which says it all. `target` is all of what is allowed. */
export function requestText(request: PermissionRequest): { does: string; target: string } {
  const { verb, target } = permissionView(request, []);
  const does = verb.replace(/^wants /, '').replace(/:$/, '');
  if (does === 'to run') return { does: '', target };
  // For any other tool the view has only a short summary, and that is not enough to allow it.
  if (does.startsWith('to use ')) return { does, target: wholeInput(request.input) };
  return { does, target };
}

export function askText(group: AskGroup): AskText {
  const n = group.agents.length;
  switch (group.kind) {
    case 'permission': {
      const { does, target } = requestText(group.asked[0]!.request);
      const title = `${n} ${n === 1 ? 'wants' : 'want'}${does && ` ${does}`}`;
      const forAll = n === 1 ? '' : n === 2 ? ' for both' : ` for all ${n}`;
      return { title, target, next: carryOn(group.agents), button: `Allow${forAll}`, deny: `Deny${forAll}`, about: shortRequest(group.asked[0]!.request) };
    }
    case 'question': {
      const allQuestions = group.agents.every((a) => a.status !== 'needs-permission' || a.pendingPermission?.toolName === ASK_USER_QUESTION_TOOL);
      const title = allQuestions ? `${n} ${n === 1 ? 'has' : 'have'} a question` : `${n} ${n === 1 ? 'waits' : 'wait'} for your answer`;
      return { title, next: [`${names(group.agents)}.`], button: 'Answer' };
    }
    case 'stopped': {
      const error = sharedError(group.agents);
      return { title: `${n} stopped with an error`, ...(error && { error }), next: carryOn(group.agents), button: 'Resume' };
    }
    case 'limit': {
      if (group.canResume) return { title: `${n} waited for the plan limit`, next: ['It has reset. ', ...carryOn(group.agents)], button: 'Resume' };
      const when = group.resetAt === undefined ? 'When it resets is not known.' : `Resets ${formatResetTime(group.resetAt)}.`;
      return { title: `${n} ${n === 1 ? 'waits' : 'wait'} for the plan limit`, next: [`${when} `, ...listed(group.agents), '.'], button: 'Open' };
    }
    case 'vault': {
      if (!n) return { title: 'Vault locked', next: ['No agent waits for it yet.'], button: 'Unlock…' };
      return { title: `Vault locked, ${n} ${n === 1 ? 'agent waits' : 'agents wait'}`, next: [...listed(group.agents, 2), ` ${n === 1 ? 'waits' : 'wait'} until you unlock it.`], button: 'Unlock…' };
    }
    case 'vault-request': {
      const since = `Waiting since ${sinceTime(group.agents[0]!.vaultWait!.since)}.`;
      if (group.entry === undefined) return { title: `${n} ${n === 1 ? 'waits' : 'wait'} for your answer`, next: [...listed(group.agents), ` ${n === 1 ? 'asks' : 'ask'} for an entry of the vault. ${since}`], button: 'Answer' };
      return { title: `${n} ${n === 1 ? 'wants' : 'want'}`, entry: group.entry, next: [...listed(group.agents), ` ${n === 1 ? 'has' : 'have'} no access to it. ${since}`], button: 'Answer' };
    }
    case 'merge':
      return { title: `${n} ${n === 1 ? 'branch is' : 'branches are'} ready`, next: [`Lands ${n} in ${group.target}.`], button: mergeLabel(n) };
    case 'review':
      return { title: `${n} ${n === 1 ? 'is' : 'are'} ready for review`, next: [reviewLines(group.agents.map((a, i) => ({ title: a.title, why: group.why[i]! })))], button: 'Review' };
  }
}

/** "Fix login: the reason", a line per reason; agents that share one share its line: "Coupon field and Keys (2): the reason". */
const reviewLines = (work: ReadonlyArray<{ title: string; why: string }>): string =>
  byReason(work)
    .map(([why, agents]) => `${names(agents)}${agents.length > 1 ? ` (${agents.length})` : ''}: ${why}.`)
    .join('\n');

export const mergeLabel = (n: number): string => (n === 1 ? 'Merge' : `Merge all ${n}`);

/** What `allowAll` or `denyAll` did. */
export interface AnswerResult {
  /** Agents that got their answer. */
  answered: string[];
  /** The others, with the reason. `failed`: the answer did not go through; else there was nothing left to answer. */
  missed: Array<{ title: string; why: string; failed: boolean }>;
}

const CUT = 80;
const cut = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > CUT ? `${line.slice(0, CUT - 1)}…` : line;
};

/** Those with the same reason together, in the order of the first of each. */
function byReason<T extends { why: string }>(items: readonly T[]): Array<[why: string, items: T[]]> {
  const reasons = new Map<string, T[]>();
  for (const item of items) reasons.set(item.why, [...(reasons.get(item.why) ?? []), item]);
  return [...reasons];
}

/** ". Coupon field and Shortcut: the reason. Report: another": agents with the same reason share a sentence. */
export function reasonsText(missed: ReadonlyArray<{ title: string; why: string }>): string {
  return byReason(missed).map(([reason, agents]) => `. ${names(agents)}: ${reason.replace(/\.$/, '')}`).join('');
}

/** "pnpm install", "Editing src/a.ts", or the tool's name: on one line, and cut when it is long. */
function shortRequest(request: PermissionRequest): string {
  const { does, target } = requestText(request);
  return !does ? cut(target) : does === 'to edit' ? `Editing ${cut(target)}` : does === 'to fetch' ? `Fetching ${cut(target)}` : does === 'to run on a server' ? `Running on ${cut(target)}` : does.replace(/^to use /, '');
}

/** The toast after Allow or Deny: how many got it, and why the others did not. */
export function answeredToast(request: PermissionRequest, answer: 'allow' | 'deny', { answered, missed }: AnswerResult): { message: string; level: 'success' | 'warning' | 'error' } {
  const n = answered.length;
  const done = `${shortRequest(request)} ${answer === 'allow' ? 'allowed' : 'denied'} for ${n || 'no'} ${n > 1 ? 'agents' : 'agent'}`;
  return { message: done + reasonsText(missed), level: missed.some((m) => m.failed) ? 'error' : n ? 'success' : 'warning' };
}
