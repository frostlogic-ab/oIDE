import type { VaultLogAccess, VaultLogDecision, VaultLogEditPart, VaultLogEntryRef, VaultLogEvent, VaultLogProblem, VaultLogResult, VaultLogRow, VaultLogStarter, VaultLogTarget, VaultLogWork, VaultSecretIn, VaultSystemKind } from '@oide/protocol';
import type { BadgeTone } from '@oide/ui';
import { clockTime, dayHeading, whenText } from './time';

/** The rows of the Vault's audit log as a person reads them (wiki screen-vault.md › The log). */

type AccessEvent = Extract<VaultLogEvent, { kind: 'access' }>;
type Named = NonNullable<AccessEvent['agent']>;

interface Item {
  /** The same for as long as the log is open, also when a newer row joins it. */
  key: string;
  /** Of its newest row. */
  at: number;
  entry?: VaultLogEntryRef;
}

/** One ask of an agent, with everything that came of it. */
export interface LogAsk extends Item {
  kind: 'ask';
  agent?: Named;
  project?: Named;
  work?: VaultLogWork;
  startedBy?: VaultLogStarter;
  reason?: string;
  target?: VaultLogTarget;
  /** Missing: nobody has answered yet. */
  decision?: VaultLogDecision;
  /** Of the person's answer only when `byPerson`; else that access let it in then. */
  decidedAt?: number;
  /** The person answered this very ask, or access they gave before let it in. */
  byPerson: boolean;
  askedAt?: number;
  access?: VaultLogAccess;
  stillOpen?: true;
  result?: VaultLogResult;
}

/** Access that the person gave in advance or took back. */
export interface LogAccess extends Item {
  kind: 'access';
  agent?: Named;
  project?: Named;
  decision: VaultLogDecision;
  unattended?: boolean;
}

/** What the person or oIDE itself did. */
export interface LogOwn extends Item {
  kind: 'own';
  text: string;
  /** About what oIDE keeps in the Vault for itself: `entry` is none of the person's. */
  system?: true;
}

export type LogItem = LogAsk | LogAccess | LogOwn;

/** `rows` newest first. The rows of one ask become one item, at the place of the newest. */
export function toItems(rows: readonly VaultLogRow[]): LogItem[] {
  const items: LogItem[] = [];
  const asks = new Map<string, LogAsk>();
  for (const { seq, at, event: e } of rows) {
    const key = String(seq);
    if (e.kind !== 'access') items.push({ kind: 'own', key, at, text: ownText(e), ...('entry' in e ? { entry: e.entry } : {}), ...(e.kind === 'system' ? { system: true as const } : {}) });
    else if (e.ask === undefined && e.reason === undefined && e.decision && e.decidedBy === 'person') {
      const { agent, project, entry, decision, unattended } = e;
      items.push({ kind: 'access', key, at, agent, project, entry, decision, unattended });
    } else {
      const newer = e.ask === undefined ? undefined : asks.get(e.ask);
      if (newer) addOlder(newer, at, e);
      else {
        const { ask, agent, project, work, startedBy, entry, reason, target, decision, decidedBy, access, stillOpen, result } = e;
        const item: LogAsk = { kind: 'ask', key: ask ?? key, at, agent, project, work, startedBy, entry, reason, target, decision, byPerson: decidedBy === 'person', access, stillOpen, result };
        if (decision) item.decidedAt = at;
        else item.askedAt = at;
        items.push(item);
        if (ask !== undefined) asks.set(ask, item);
      }
    }
  }
  return items;
}

/** An older row of the same ask: the newer ones count, but only this one may say that the person decided, or when it was asked. */
function addOlder(item: LogAsk, at: number, e: AccessEvent): void {
  if (e.decision === undefined) item.askedAt = at;
  if (e.decidedBy && e.decision === item.decision) {
    item.decidedAt = at;
    item.byPerson ||= e.decidedBy === 'person';
  }
  item.reason ??= e.reason;
  item.entry = { ...e.entry, ...item.entry } as VaultLogEntryRef;
}

export interface LogDay {
  /** The same as long as the log is open, whichever rows the day gets. */
  key: string;
  day: string;
  items: LogItem[];
}

export function byDay(items: readonly LogItem[], now = Date.now()): LogDay[] {
  const days: LogDay[] = [];
  for (const item of items) {
    const day = dayHeading(item.at, now);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(item);
    else {
      const date = new Date(item.at).toDateString();
      // Twice when the computer's clock was set back.
      const before = days.filter((d) => d.key.startsWith(date)).length;
      days.push({ key: before ? `${date} ${before}` : date, day, items: [item] });
    }
  }
  return days;
}

// ------------------------------------------------------------------ words

export const DECISIONS: Record<VaultLogDecision, { word: string; tone: BadgeTone }> = {
  once: { word: 'Once', tone: 'ok' },
  session: { word: 'This session', tone: 'ok' },
  always: { word: 'Always', tone: 'ok' },
  denied: { word: 'Denied', tone: 'bad' },
  'no-answer': { word: 'No answer', tone: 'warn' },
  revoked: { word: 'Revoked', tone: 'neutral' },
};

const EDITS: Record<VaultLogEditPart, string> = {
  name: 'changed the name',
  note: 'changed the note',
  'hosts-added': 'added an address',
  'hosts-removed': 'removed an address',
  'commands-added': 'added a command',
  'commands-removed': 'removed a command',
};

export const inWords = (parts: readonly string[]): string => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? ''));

/** What oIDE keeps in the Vault for itself, in words. */
export const SYSTEM_KINDS: Record<VaultSystemKind, { one: string; many: string }> = {
  'model-keys': { one: 'Model key', many: 'the model keys' },
  'mcp-tokens': { one: 'MCP token', many: 'the tokens of your MCP servers' },
};

/** A row of the log has only the entry's id, which says what it is for. */
const systemWord = (id: string): string => (/^mcp:/.test(id) ? 'token' : 'key');

function ownText(e: Exclude<VaultLogEvent, AccessEvent>): string {
  switch (e.action) {
    case 'create':
      return 'You created the vault';
    case 'unlock':
      return 'You unlocked the vault';
    case 'lock':
      return 'You locked the vault';
    case 'recovery-code-used':
      return 'You opened the vault with the recovery code';
    case 'recovery-code-replaced':
      return 'You replaced the recovery code';
    case 'add':
      return 'You added the entry';
    case 'edit':
      return `You ${inWords(e.changed.map((c) => EDITS[c]))}`;
    case 'replace':
      return 'You replaced the value';
    case 'remove':
      return 'You removed the entry';
    case 'show':
      return 'You showed the value';
    case 'copy':
      return 'You copied the value';
    case 'restarted':
      return 'Locked, because oIDE restarted';
    case 'host-keys-saved':
      return `oIDE saved the host key of ${e.host}`;
    case 'moved':
      return `You moved ${SYSTEM_KINDS[e.what].many} into the vault`;
    case 'added':
      return `A ${systemWord(e.entry.id)} that oIDE uses was saved`;
    case 'replaced':
      return `A ${systemWord(e.entry.id)} that oIDE uses was replaced`;
    case 'removed':
      return `A ${systemWord(e.entry.id)} that oIDE uses was removed`;
    case 'used':
      return e.agent ? `oIDE started ${e.agent.name} with it` : 'You tested the connection with it';
  }
}

/** "Once" is always the person's answer to this one ask, also when the row that says so is not loaded yet. */
const byYou = (a: LogAsk): boolean => a.byPerson || a.decision === 'once';

/** Beside the decision in a closed row. */
export function whoText(a: LogAsk): string {
  if (!a.decision) return 'yet, still open';
  if (a.decision === 'no-answer') return !a.stillOpen ? 'and the request is closed' : a.entry ? 'after 10 minutes, still open' : 'after 10 minutes, the vault was locked';
  return byYou(a) || a.decision === 'denied' ? 'by you' : 'from the access you gave';
}

/** In an open row, with its date. */
export function decisionText(a: LogAsk, now = Date.now()): string {
  if (!a.decision) return 'No answer yet. You can still answer it.';
  if (a.decision === 'no-answer') {
    if (!a.stillOpen) return 'No answer. The agent, its project or the entry went away first.';
    return a.entry ? 'No answer after 10 minutes. The request stayed open.' : 'No answer after 10 minutes, because the vault was locked.';
  }
  const { word } = DECISIONS[a.decision];
  const project = a.access?.to.kind === 'project' ? a.access.to.name : undefined;
  if (byYou(a) || a.decision === 'denied') {
    // Without the person's own row, `decidedAt` is when it was used; the access says when they gave it.
    const at = a.byPerson ? a.decidedAt : a.access?.at;
    return `${word}${project === undefined ? '' : ` for all agents of ${project}`}, by you${at === undefined ? '' : ` ${whenText(at, now)}`}`;
  }
  return `Access you gave${a.access ? ` ${project ?? 'this agent'} ${whenText(a.access.at, now)}` : ''}, ${word}`;
}

const STOPPED: Record<NonNullable<VaultLogResult['stopped']>, string> = {
  revoked: 'Stopped: access revoked',
  removed: 'Stopped: entry removed',
  archived: 'Stopped: agent archived',
  locked: 'Stopped: vault locked',
  cancelled: 'Stopped by the agent',
  'timed-out': 'Stopped: took too long',
  quit: 'Stopped: oIDE quit',
  'not-sent': 'Not sent',
  connection: 'Failed: no connection',
  certificate: 'Failed: bad certificate',
};

/** `text` in a closed row, `more` in an open one. */
export function resultText({ ok, code, signed, stopped }: VaultLogResult, target: VaultLogTarget | undefined): { text: string; more: string } {
  if (signed) return { text: 'Signed', more: 'Signed by oIDE. The key was not shown.' };
  if (stopped) return { text: STOPPED[stopped], more: `${STOPPED[stopped]}.` };
  if (target && 'command' in target) {
    const exit = code === undefined ? '' : ` with exit code ${code}`;
    return ok ? { text: 'Finished', more: `Finished${exit}.` } : { text: code === undefined ? 'Failed' : `Failed: exit code ${code}`, more: `Failed${exit}.` };
  }
  if (code !== undefined) return ok ? { text: `Answered ${code}`, more: `Answered ${code}. oIDE added the credential to the request.` } : { text: `Failed: ${code}`, more: `Failed: the service answered ${code}.` };
  return ok ? { text: 'Done', more: 'Done.' } : { text: 'Failed', more: 'Failed.' };
}

/** The host or command in one line. */
export function targetText(target: VaultLogTarget): string {
  if ('command' in target) return target.command;
  return target.method ? `${target.method} ${target.host}${target.path ?? ''}` : target.host;
}

export function secretInText(s: VaultSecretIn): string {
  switch (s.way) {
    case 'stdin':
      return 'its input';
    case 'env':
      return `the variable ${s.variable}`;
    case 'login':
      return `the variables ${s.usernameVariable} and ${s.passwordVariable}`;
    case 'file':
      return s.variable ? `a temporary file, named in ${s.variable}` : 'a temporary file';
  }
}

export function starterText(s: VaultLogStarter): string {
  return s.kind === 'agent' ? `The agent ${s.name}` : { person: 'You', autopilot: 'Autopilot', schedule: 'A schedule' }[s.kind];
}

/** "between 11:05 and 13:20 today", "at 11:05 today", "between 23:10 on 21 Dec and 09:02 today", "after 11:05 today", or "" for the whole log. */
export function problemTimes({ from, to }: VaultLogProblem, now = Date.now()): string {
  const day = (ts: number) => dayHeading(ts, now);
  const full = (ts: number) => `${clockTime(ts)} ${/^(?:Today|Yesterday)$/.test(day(ts)) ? day(ts).toLowerCase() : `on ${day(ts)}`}`;
  if (from !== undefined && to !== undefined && full(from) === full(to)) return `at ${full(to)}`;
  if (from !== undefined && to !== undefined) return `between ${day(from) === day(to) ? clockTime(from) : full(from)} and ${full(to)}`;
  if (from !== undefined) return `after ${full(from)}`;
  return to !== undefined ? `before ${full(to)}` : '';
}
