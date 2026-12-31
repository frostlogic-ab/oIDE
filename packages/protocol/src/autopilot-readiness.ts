/**
 * Autopilot readiness (wiki autopilot.md › Setup): the stations of the line for one board, in order, each
 * with its state and the one action that fixes it. Pure: the panel, the header's "Ready: 7 of 9" and main's
 * `project_status` for the orchestrator (wiki orchestrator.md › Project status) all read `readinessStations`. It
 * only reads what the person set (trust, local settings, accepted checks) and what main reports; it switches
 * nothing on by itself. It lives here, not in the renderer, so main runs the very same function.
 *
 * Optional stations (the reviewer, landing, merge) that are off read "off: you … by hand" and count as
 * ready: off is a choice, not a fault.
 */
import type { AccountUsage } from './accounts.js';
import { accountKeys, accountLabel, DEFAULT_ACCOUNT, tightestWindow, type AccountKey } from './accounts.js';
import { AGENT_PROVIDER_LABELS, type AgentProvider } from './agent.js';
import { reviewingCli } from './autopilot-line.js';
import { poolMemberKey, poolMembers, spawnDefaultMember, type AutopilotPick, type PoolCliFound, type PoolMember } from './autopilot-pool.js';
import { acceptanceCriteria, resolveRoles, type KanbanBoard } from './board.js';
import { BUILTIN_HUMAN_PATHS } from './human-paths.js';
import type { CommandOutput } from './ipc.js';
import { MAIN_CI_REASON_TEXT } from './main-ci.js';
import { readyWorktreesText, type ReadyWorktrees } from './ready-worktrees.js';
import { FAST_CHECK_MS, fixMainOn, landingModeOf, reviewerCandidates, type CliInfo, type ProjectCheck, type Settings } from './settings.js';

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "45 s", "6 min", "1 h 5 min": how long an agent's setup or a check typically takes. */
export function setupDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/**
 * A check that typically takes over `FAST_CHECK_MS` and has no `rerunFiles`: a flaky test in it reruns the whole
 * check. The hint Settings › Projects › Checks and the readiness panel show; undefined for a quick check, one with
 * `rerunFiles`, or one whose typical duration is not known yet.
 */
export function slowCheckHint(check: Pick<ProjectCheck, 'rerunFiles'>, typicalMs: number | undefined): string | undefined {
  if (check.rerunFiles || typicalMs === undefined || typicalMs <= FAST_CHECK_MS) return undefined;
  return `A flaky test reruns this whole check (about ${setupDuration(typicalMs)})`;
}

/**
 * What the pool needs beyond the settings. `codex` / `antigravity`: `undefined` while detection has not
 * answered, `null` when there is no answer (counts as not found). `claude`: the same, but no answer is not known:
 * Claude Code is always a candidate, so it is never called missing on a failed read.
 */
export interface PoolInfo {
  usage: readonly AccountUsage[];
  claude: CliInfo | null | undefined;
  codex: CliInfo | null | undefined;
  antigravity: CliInfo | null | undefined;
  /** The CLIs a detection runs for now: a sign-in that is not known reads as being checked. */
  checking?: Partial<Record<AgentProvider, boolean>>;
  now: number;
}

/** Whether a sign-in can start an agent: its CLI was found and it is signed in, or what is in the way. */
export type PoolMemberState = 'usable' | 'signed_out' | 'cli_missing' | 'checking' | 'unknown';

/** One sign-in a person can put in the pool. */
export interface PoolCandidate {
  member: PoolMember;
  /** `poolMemberKey`. */
  key: string;
  /** The account's label (Claude Code) or the CLI's name. */
  label: string;
  /** "Claude Code", "Codex", "Antigravity". */
  cli: string;
  signedIn: 'yes' | 'no' | 'unknown';
  state: PoolMemberState;
  /** The tightest plan window's share, 0..1, when known. */
  usage?: number;
}

export const PICK_LABELS: Record<AutopilotPick, string> = { spawn_default: "Spawn's default", round_robin: 'Round robin', least_usage: 'Least usage' };

export function poolFound(info: Pick<PoolInfo, 'codex' | 'antigravity'>): PoolCliFound {
  return { codex: info.codex?.found === true, antigravity: info.antigravity?.found === true };
}

/** Codex's tightest live window (its `usedPercent` is 0..100). */
function codexUsage(info: CliInfo, now: number): number | undefined {
  const live = (info.usage ?? []).filter((w) => w.resetsAt === undefined || w.resetsAt > now);
  return live.length ? Math.max(...live.map((w) => w.usedPercent)) / 100 : undefined;
}

/** A sign-in's state from its CLI's detection and what is known of the sign-in. */
function memberState(cli: CliInfo | null | undefined, signedIn: PoolCandidate['signedIn'], checking: boolean | undefined): PoolMemberState {
  if (cli?.found === false) return 'cli_missing';
  if (signedIn === 'no') return 'signed_out';
  if (cli === undefined) return 'checking';
  if (cli && signedIn === 'yes') return 'usable';
  return checking ? 'checking' : 'unknown';
}

/** Every sign-in the pool can hold, in pool order: the Claude Code accounts (default first), then Codex and Antigravity when found. */
export function poolCandidates(settings: Pick<Settings, 'accounts'>, info: PoolInfo): PoolCandidate[] {
  const out: PoolCandidate[] = accountKeys(settings.accounts).map((account) => {
    const u = info.usage.find((x) => x.accountId === account);
    const member: PoolMember = { provider: 'claude', account };
    const usage = u ? tightestWindow(u.windows, info.now)?.utilization : undefined;
    const signedIn = u?.signedIn ?? 'unknown';
    return { member, key: poolMemberKey(member), label: accountLabel(settings.accounts, account) ?? account, cli: AGENT_PROVIDER_LABELS.claude, signedIn, state: memberState(info.claude, signedIn, info.checking?.claude), ...(usage !== undefined ? { usage } : {}) };
  });
  if (info.codex?.found) {
    const usage = codexUsage(info.codex, info.now);
    out.push({ member: { provider: 'codex' }, key: 'codex', label: AGENT_PROVIDER_LABELS.codex, cli: AGENT_PROVIDER_LABELS.codex, signedIn: info.codex.signedIn, state: memberState(info.codex, info.codex.signedIn, info.checking?.codex), ...(usage !== undefined ? { usage } : {}) });
  }
  if (info.antigravity?.found) {
    out.push({ member: { provider: 'antigravity' }, key: 'antigravity', label: AGENT_PROVIDER_LABELS.antigravity, cli: AGENT_PROVIDER_LABELS.antigravity, signedIn: info.antigravity.signedIn, state: memberState(info.antigravity, info.antigravity.signedIn, info.checking?.antigravity) });
  }
  return out;
}

/** "Work (Claude Code)", "Codex". */
export function candidateName(c: Pick<PoolCandidate, 'label' | 'cli' | 'member'>): string {
  return c.member.provider === 'claude' ? `${c.label} (${c.cli})` : c.label;
}

/** "A", "A and B", "A, B and C". */
export function listing(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Members named as one phrase, the Claude Code accounts grouped: "Work, Personal (Claude Code) and Codex". */
export function describeMembers(cs: readonly PoolCandidate[]): string {
  const claude = cs.filter((c) => c.member.provider === 'claude');
  const items = [...(claude.length ? [`${claude.map((c) => c.label).join(', ')} (${AGENT_PROVIDER_LABELS.claude})`] : []), ...cs.filter((c) => c.member.provider !== 'claude').map((c) => c.label)];
  return listing(items);
}

/** "42%". */
export function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** Every station, in the order the panel lists them (the orchestrator's feature files name them by these ids). */
export const READINESS_STATION_IDS = ['project', 'board', 'cards', 'checks', 'gate', 'human-paths', 'landing', 'merge', 'main-ci', 'accounts', 'limits'] as const;
export type StationId = (typeof READINESS_STATION_IDS)[number];
/**
 * `ready`: set; `off`: an optional station the person left off (counts as ready); `missing`: needs the
 * person; `waiting`: depends on an earlier station that is missing; `loading`: main has not answered yet;
 * `unknown`: nothing says yet whether it is ready (a sign-in no agent has used), which is no fault.
 */
export type StationState = 'ready' | 'off' | 'missing' | 'waiting' | 'loading' | 'unknown';

/** What a station's action does. Every one opens the place a person changes it; `accept-checks` asks main, which confirms natively. */
export type ReadinessAction =
  | { kind: 'trust' }
  | { kind: 'roles' }
  | { kind: 'card'; cardId: string }
  | { kind: 'checks' }
  | { kind: 'setup' }
  | { kind: 'accept-checks'; hash: string }
  | { kind: 'gate' }
  | { kind: 'human-paths' }
  /** Settings › Projects › How work lands: its choice is drawn in every landing mode, for a trusted project. */
  | { kind: 'landing' }
  /** The auto-merge switch under How work lands: only while Pull request is chosen (Settings draws it there). */
  | { kind: 'merge' }
  /** Opens the pool picker inline on the Accounts station (the one exception to "opens the place"). */
  | { kind: 'accounts' }
  /** Opens the CLI's own sign-in in a terminal (hard rule 2); `account` for Claude Code only. */
  | { kind: 'sign-in'; provider: AgentProvider; account?: AccountKey; label: string }
  /** Opens the CLI's settings: how to install it, and its path. */
  | { kind: 'cli'; provider: AgentProvider }
  | { kind: 'limits' };

export interface Station {
  id: StationId;
  name: string;
  state: StationState;
  /** One line: what is set, or what is missing. */
  text: string;
  /** A second, quieter line (the reviewer under the gate). */
  detail?: string;
  /** A hint under it (warm worktrees under a slow setup; a slow check without a rerun of failing test files). */
  hint?: string;
  action?: StationAction;
  /** A second action beside it (Accounts: Choose… next to Sign in). */
  also?: StationAction;
}

export interface StationAction {
  label: string;
  do: ReadinessAction;
}

export type ChecksInfo = CommandOutput<'checks.forProject'>;
export type HumanPathsInfo = CommandOutput<'settings.humanPaths'>;
export type PrAvailable = CommandOutput<'git.prAvailable'>;
export type AutoMergeGuard = CommandOutput<'git.autoMergeGuard'>;
export type MainCiInfo = CommandOutput<'git.mainCi'>;

/**
 * For each source: `undefined` while loading, `null` when it could not be read (or does not apply).
 * `project`: `undefined` while the project list loads, `null` when the board's project is not open.
 */
export interface ReadinessInput {
  board: KanbanBoard;
  project: { trusted: boolean } | null | undefined;
  settings: Settings | null;
  projectId: string | undefined;
  checks: ChecksInfo | null | undefined;
  humanPaths: HumanPathsInfo | null | undefined;
  pr: PrAvailable | null | undefined;
  guard: AutoMergeGuard | null | undefined;
  /** Main stays green: the project's main CI as main last saw it (`git.mainCi`). */
  mainCi: MainCiInfo | null | undefined;
  /** Accounts and the Gate's reviewer: the Claude Code accounts' usage and which CLIs were found (`undefined` while detecting). */
  pool?: PoolInfo | undefined;
  /** Warm worktrees: how many wait for the next agents, and whether one is being prepared. */
  readyWorktrees?: ReadyWorktrees | null;
}

const loading = (id: StationId, name: string): Station => ({ id, name, state: 'loading', text: 'Reading…' });

/** The Merge station's actions, each named after what the person finds there (Settings › Projects). */
const CHOOSE_LANDING: StationAction = { label: 'Choose how work lands…', do: { kind: 'landing' } };
const OPEN_AUTO_MERGE: StationAction = { label: 'Open Ask the forge to merge', do: { kind: 'merge' } };

/**
 * "Reviewer: Codex (Antigravity is not found)": the CLI that will review work built on `builder`, chosen as main's
 * `ReviewerService.reviewerCli` does (the first candidate that was found, else the builder's own, which is not checked)
 * and with the skipped ones in the verdict's words. Until detection has answered for each CLI it has to look at, the
 * one the settings ask for.
 */
function reviewerLine(v: Settings['agents']['verification'], builder: AgentProvider, pool: PoolInfo | undefined): string {
  const line = (provider: AgentProvider, skipped: readonly AgentProvider[] = []) =>
    `Reviewer: ${AGENT_PROVIDER_LABELS[provider]}${skipped.length ? ` (${skipped.map((p) => `${AGENT_PROVIDER_LABELS[p]} is not found`).join('; ')})` : ''}`;
  const skipped: AgentProvider[] = [];
  for (const provider of reviewerCandidates(v.reviewerCli, builder, v.reviewerOrder)) {
    if (provider === builder) break;
    const cli = pool?.[provider];
    if (cli === undefined) return line(reviewingCli(v.reviewerCli, builder, v.reviewerOrder));
    // No answer (`null`) counts as not found, except for Claude Code (`PoolInfo`).
    if (cli ? cli.found : provider === 'claude') return line(provider, skipped);
    skipped.push(provider);
  }
  return line(builder, skipped);
}

export function readinessStations(input: ReadinessInput): Station[] {
  const { board, project, settings, checks, humanPaths, pr, guard, mainCi, projectId } = input;
  const trusted = project?.trusted === true;
  const out: Station[] = [];

  // Project
  if (!projectId) out.push({ id: 'project', name: 'Project', state: 'missing', text: 'This board belongs to no project: Autopilot needs one to work in.' });
  else if (project === undefined) out.push(loading('project', 'Project'));
  else if (project === null) out.push({ id: 'project', name: 'Project', state: 'missing', text: "The board's project is not open in oIDE." });
  else if (!trusted) out.push({ id: 'project', name: 'Project', state: 'missing', text: 'Not trusted: Autopilot, checks and landing work only in trusted projects.', action: { label: 'Trust this project…', do: { kind: 'trust' } } });
  else {
    const warm = readyWorktreesText(input.readyWorktrees);
    out.push({ id: 'project', name: 'Project', state: 'ready', text: 'Trusted', ...(warm ? { detail: warm } : {}) });
  }
  const projectReady = out[0]!.state === 'ready';
  const afterProject = (id: StationId, name: string): Station => ({ id, name, state: 'waiting', text: 'After Project: trust the project first.' });

  // Board
  const roles = resolveRoles(board);
  const queue = roles.queue ? board.columns.find((c) => c.id === roles.queue) : undefined;
  const done = board.columns.filter((c) => roles.done.includes(c.id));
  if (!queue || done.length === 0) {
    const what = !queue && done.length === 0 ? 'No Queue and no Done column' : !queue ? 'No Queue column: Autopilot starts cards from it' : 'No Done column: shipped cards have nowhere to go';
    out.push({ id: 'board', name: 'Board', state: 'missing', text: what, action: { label: 'Set roles…', do: { kind: 'roles' } } });
  } else {
    out.push({ id: 'board', name: 'Board', state: 'ready', text: `Queue: ${queue.name} · Done: ${done.map((c) => c.name).join(', ')}` });
  }

  // Cards
  if (!queue) out.push({ id: 'cards', name: 'Cards', state: 'waiting', text: 'After Board: set a Queue column first.' });
  else {
    const queued = board.cards.filter((c) => c.column === queue.id);
    const without = queued.filter((c) => acceptanceCriteria(c.body ?? '').length === 0);
    if (queued.length === 0) out.push({ id: 'cards', name: 'Cards', state: 'ready', text: `No cards in ${queue.name} yet` });
    else if (without.length === 0) out.push({ id: 'cards', name: 'Cards', state: 'ready', text: `${queued.length === 1 ? 'The card' : `All ${queued.length} cards`} in ${queue.name} ${queued.length === 1 ? 'has' : 'have'} acceptance criteria` });
    else
      out.push({
        id: 'cards',
        name: 'Cards',
        state: 'missing',
        text: `${without.length} of ${plural(queued.length, 'card')} in ${queue.name} ${without.length === 1 ? 'has' : 'have'} no acceptance criteria`,
        detail: 'No criteria: the reviewer can only guess. Plan with an agent writes cards with them.',
        action: { label: 'Open the first one', do: { kind: 'card', cardId: without[0]!.id } },
      });
  }

  // Checks
  if (!projectReady) out.push(afterProject('checks', 'Checks'));
  else if (checks === undefined) out.push(loading('checks', 'Checks'));
  else if (checks === null) out.push({ id: 'checks', name: 'Checks', state: 'missing', text: "Couldn't read this project's checks.", action: { label: 'Declare checks…', do: { kind: 'checks' } } });
  else if (checks.checks.length === 0)
    out.push({ id: 'checks', name: 'Checks', state: 'missing', text: checks.errors.length ? `.oide/checks.json can't be read: ${checks.errors[0]}` : 'No checks declared: nothing tests the work before you see it.', action: { label: 'Declare checks…', do: { kind: 'checks' } } });
  else if (!checks.accepted)
    out.push({ id: 'checks', name: 'Checks', state: 'missing', text: `${plural(checks.checks.length, 'check')} declared, not accepted on this computer`, action: { label: 'Accept', do: { kind: 'accept-checks', hash: checks.hash } } });
  else out.push(acceptedChecksStation(checks));

  // Gate
  const v = settings?.agents.verification;
  if (!settings || !v) out.push(loading('gate', 'Gate'));
  else {
    const builder = settings.spawn.defaultProvider;
    const detail = v.reviewer ? reviewerLine(v, builder, input.pool) : 'Reviewer off: you review the work yourself';
    out.push(
      v.checks
        ? { id: 'gate', name: 'Gate', state: 'ready', text: 'Checks run when an agent submits', detail, action: { label: 'Open Verify work before review', do: { kind: 'gate' } } }
        : { id: 'gate', name: 'Gate', state: 'missing', text: "Checks don't run when an agent submits: its work reaches you unchecked.", detail, action: { label: 'Open Verify work before review', do: { kind: 'gate' } } },
    );
  }

  // Human paths
  if (!settings) out.push(loading('human-paths', 'Human paths'));
  else if (humanPaths === undefined) out.push(loading('human-paths', 'Human paths'));
  else {
    const builtIn = humanPaths?.builtIn.length ?? BUILTIN_HUMAN_PATHS.length;
    const global = humanPaths?.global.length ?? settings.permissions.humanPaths.length;
    const inProject = humanPaths?.projectTrusted ? (humanPaths.project?.length ?? 0) : undefined;
    const parts = [`${builtIn} built in`, `${global} for every project`, ...(inProject !== undefined ? [`${inProject} in this project`] : [])];
    out.push({ id: 'human-paths', name: 'Human paths', state: 'ready', text: parts.join(' · '), action: { label: 'Edit…', do: { kind: 'human-paths' } } });
  }

  // Landing: the project's How work lands (Settings › Projects), one choice per project. Settings draws it (and the
  // auto-merge switch) only for a trusted project: until then an off station has no action, Project's comes first.
  const mode = settings && projectId ? landingModeOf(settings, projectId) : 'manual';
  const choose = { label: 'Choose…', do: { kind: 'landing' } } as const;
  if (!settings) out.push(loading('landing', 'Landing'));
  else if (mode === 'manual') out.push({ id: 'landing', name: 'Landing', state: 'off', text: 'Manual: you open pull requests or merge by hand', ...(projectReady ? { action: choose } : {}) });
  else if (!projectReady) out.push(afterProject('landing', 'Landing'));
  else if (!v?.checks && !v?.reviewer) out.push({ id: 'landing', name: 'Landing', state: 'missing', text: 'Idle: the gate is off, so no work reaches Verified.', action: { label: 'Open Verify work before review', do: { kind: 'gate' } } });
  else if (mode === 'merge_main') {
    const push = projectId ? settings.agents.landing.localMerge[projectId]?.push === true : false;
    if (checks === undefined) out.push(loading('landing', 'Landing'));
    else if (!checks?.checks.length) out.push({ id: 'landing', name: 'Landing', state: 'missing', text: 'Merge into main: declare checks first: oIDE merges only after they pass.', action: { label: 'Declare checks…', do: { kind: 'checks' } } });
    else if (!checks.accepted)
      out.push({ id: 'landing', name: 'Landing', state: 'missing', text: "Merge into main: nothing lands until you accept this project's checks on this computer.", action: { label: 'Review and accept', do: { kind: 'accept-checks', hash: checks.hash } } });
    else out.push({ id: 'landing', name: 'Landing', state: 'ready', text: `Merge into main: merges Verified work once the checks pass on main merged in${push ? ', then pushes' : ', without pushing'}`, action: choose });
  } else if (pr === undefined) out.push(loading('landing', 'Landing'));
  else if (pr === null || !pr.available) out.push({ id: 'landing', name: 'Landing', state: 'missing', text: `Idle: ${pr?.reason ?? 'the GitHub CLI (gh) or a git remote is missing.'}`, action: choose });
  else out.push({ id: 'landing', name: 'Landing', state: 'ready', text: 'Pull request: opens the pull request once the work is Verified', action: choose });

  // Merge
  const merge = projectId ? settings?.agents.landing.autoMerge[projectId] : undefined;
  if (!settings) out.push(loading('merge', 'Merge'));
  else if (mode === 'merge_main') out.push({ id: 'merge', name: 'Merge', state: 'ready', text: 'Merge into main: oIDE merges itself, no pull request to merge' });
  else if (!merge?.on) {
    const off = { id: 'merge', name: 'Merge', state: 'off', text: 'Off: you merge by hand' } as const;
    if (!projectReady) out.push(off);
    // Manual: Settings does not draw the auto-merge switch, so the way to it is How work lands.
    else if (mode === 'manual') out.push({ ...off, detail: 'Auto-merge needs pull requests: choose Pull request in How work lands first.', action: CHOOSE_LANDING });
    else out.push({ ...off, action: OPEN_AUTO_MERGE });
  }
  else if (!projectReady) out.push(afterProject('merge', 'Merge'));
  else if (mode !== 'pull_request') out.push({ id: 'merge', name: 'Merge', state: 'missing', text: 'Idle: oIDE asks to merge only pull requests it opened. Choose Pull request in How work lands first.', action: CHOOSE_LANDING });
  else if (guard === undefined) out.push(loading('merge', 'Merge'));
  else out.push(mergeStation(guard, merge.withoutRequiredChecks));

  // Main CI
  if (!projectReady) out.push(afterProject('main-ci', 'Main CI'));
  else out.push(mainCiStation(board, mainCi, merge?.on === true && mode !== 'merge_main' && merge.holdWhileMainRed !== false));

  // Accounts: which CLIs and Claude Code accounts Autopilot starts on (the account pool).
  out.push(settings && input.pool ? accountsStation(settings, input.pool) : loading('accounts', 'Accounts'));

  // Limits
  const l = settings?.agents.autopilot;
  if (!l) out.push(loading('limits', 'Limits'));
  else
    out.push({
      id: 'limits',
      name: 'Limits',
      state: 'ready',
      // Triage approved cards (ADR 0057): on, each approved card waits for the triage agent's verdict first.
      text: `Holds at ${Math.round(l.usageCeiling * 100)}% plan usage · ${l.startsPerDay} starts a day · ${l.reviewWip} agents waiting for you · triage ${l.triage === false ? 'off' : 'on'}`,
      // Fix main on its own (Settings › Agents › Autopilot, per project).
      ...(projectId ? { detail: fixMainOn(settings!, projectId) ? 'Fix main on its own: on. When main fails a check, oIDE adds a fixer card and starts it despite the hold.' : 'Fix main on its own: off. When main fails a check, Autopilot holds until you fix it.' } : {}),
      action: { label: 'Edit…', do: { kind: 'limits' } },
    });

  return out;
}

/** A chosen CLI that was not found: no candidate for the picker, but the station names it. */
function lostCli(provider: Exclude<AgentProvider, 'claude'>): PoolCandidate {
  const name = AGENT_PROVIDER_LABELS[provider];
  return { member: { provider }, key: provider, label: name, cli: name, signedIn: 'unknown', state: 'cli_missing' };
}

/** Each CLI once: "Claude Code and Codex". */
function clisOf(cs: readonly PoolCandidate[]): string[] {
  return [...new Set(cs.map((c) => c.cli))];
}

/** Why some sign-ins can't start an agent (or may not), one phrase per state: "Signed out: Work (Claude Code)". */
function stateNotes(cs: readonly PoolCandidate[]): string[] {
  const of = (state: PoolMemberState) => cs.filter((c) => c.state === state);
  const [out, missing, checking, unknown] = [of('signed_out'), of('cli_missing'), of('checking'), of('unknown')];
  return [
    ...(out.length ? [`Signed out: ${describeMembers(out)}`] : []),
    ...(missing.length ? [`CLI not found: ${listing(clisOf(missing))}`] : []),
    ...(checking.length ? [`Checking the sign-in: ${describeMembers(checking)}`] : []),
    ...(unknown.length ? [`Sign-in not known until the first agent starts: ${describeMembers(unknown)}`] : []),
  ];
}

/** The action that makes one of these usable: Sign in to the first one signed out, else Install the first missing CLI. */
function fixAction(cs: readonly PoolCandidate[]): StationAction | undefined {
  const out = cs.filter((c) => c.state === 'signed_out');
  const first = out[0];
  if (first) {
    const { provider, account } = first.member;
    return { label: out.length === 1 ? 'Sign in' : `Sign in to ${first.label}`, do: { kind: 'sign-in', provider, ...(account ? { account } : {}), label: first.label } };
  }
  const missing = cs.filter((c) => c.state === 'cli_missing');
  if (!missing[0]) return undefined;
  return { label: clisOf(missing).length === 1 ? 'Install…' : `Install ${missing[0].cli}…`, do: { kind: 'cli', provider: missing[0].member.provider } };
}

/**
 * The station while none of the sign-ins Autopilot may use is known to be usable: `loading` while one is being
 * checked, `unknown` while a sign-in waits for its first agent (it does not hold Autopilot), else `missing`.
 */
function notUsable(cs: readonly PoolCandidate[]): Pick<Station, 'state' | 'text' | 'detail'> {
  const checking = cs.filter((c) => c.state === 'checking');
  const unknown = cs.filter((c) => c.state === 'unknown');
  const open = checking.length ? checking : unknown;
  if (open.length) {
    const rest = stateNotes(cs.filter((c) => !open.includes(c))).join('. ');
    return {
      state: checking.length ? 'loading' : 'unknown',
      text: checking.length ? `Checking the sign-in of ${describeMembers(open)}…` : `The sign-in of ${describeMembers(open)} is not known until the first agent starts.`,
      ...(rest ? { detail: rest } : {}),
    };
  }
  const only = cs.length === 1 ? cs[0] : undefined;
  const clis = clisOf(cs);
  const noneFound = cs.every((c) => c.state === 'cli_missing');
  if (noneFound && clis.length === 1) return { state: 'missing', text: `The ${clis[0]} CLI is not found, so Autopilot can't start an agent.` };
  if (only) return { state: 'missing', text: `${candidateName(only)} is signed out, so Autopilot can't start an agent.` };
  return { state: 'missing', text: `None of the sign-ins Autopilot may use can start an agent. ${stateNotes(cs).join('. ')}.` };
}

/**
 * Accounts: which agent CLIs and Claude Code accounts Autopilot starts on, how it picks (the account pool,
 * `agents.autopilot.pool` / `pick`), and whether they can start an agent. Ready with at least one usable sign-in, the
 * others named; missing when none is, with Sign in or Install; a sign-in not known yet is neither (`notUsable`).
 * With more than one sign-in Choose… opens the picker inline. A saved pool also reads missing when it fell back to
 * Spawn's default (its accounts were removed, its CLIs are no longer found).
 */
export function accountsStation(settings: Settings, info: PoolInfo): Station {
  const base = { id: 'accounts', name: 'Accounts' } as const;
  if (info.codex === undefined || info.antigravity === undefined) return { ...loading('accounts', 'Accounts'), text: 'Checking the agent CLIs…' };
  const found = poolFound(info);
  const candidates = poolCandidates(settings, info);
  const byKey = new Map(candidates.map((c) => [c.key, c] as const));
  const choose: StationAction = { label: 'Choose…', do: { kind: 'accounts' } };
  /** The fix first, Choose… beside it when there is something to choose. */
  const actions = (fix: StationAction | undefined, canChoose: boolean): Pick<Station, 'action' | 'also'> =>
    fix ? { action: fix, ...(canChoose ? { also: choose } : {}) } : canChoose ? { action: choose } : {};
  const { pool, pick } = settings.agents.autopilot;
  // The member Autopilot would start on: main passes over a Codex that says it is signed out (core.ts `codexFound`).
  const starts = byKey.get(poolMemberKey(spawnDefaultMember(settings, { ...found, codex: found.codex && info.codex?.signedIn !== 'no' })));

  if (pick !== 'spawn_default' && pool?.length) {
    const members = poolMembers(settings, found);
    const kept = new Set(members.map(poolMemberKey));
    const known = new Set<string>(accountKeys(settings.accounts));
    const removed = pool.filter((m) => m.provider === 'claude' && !known.has(m.account ?? DEFAULT_ACCOUNT)).length;
    const lost = pool.flatMap((m) => (m.provider !== 'claude' && !found[m.provider] ? [lostCli(m.provider)] : []));
    const fellBack = !pool.some((m) => kept.has(poolMemberKey(m)));
    if (fellBack) {
      const why = [
        ...(removed ? [`${removed === 1 ? 'the account you chose was' : `the ${removed} accounts you chose were`} removed in Settings › Claude Code › Accounts`] : []),
        ...(lost.length ? [`${listing(clisOf(lost))} ${lost.length === 1 ? 'is' : 'are'} no longer found`] : []),
      ];
      return {
        ...base,
        state: 'missing',
        text: `${PICK_LABELS[pick]} has no member left: ${listing(why)}.`,
        detail: `Autopilot falls back to Spawn's default${starts ? `: ${candidateName(starts)}` : ''}. Choose again, or use Spawn's default.`,
        ...actions(fixAction(lost), true),
      };
    }
    const shown = members.map((m) => byKey.get(poolMemberKey(m))).filter((c): c is PoolCandidate => !!c);
    const all = [...shown, ...lost];
    const gone = removed ? [`${plural(removed, 'chosen account')} removed, skipped`] : [];
    if (!all.some((c) => c.state === 'usable')) {
      const st = notUsable(all);
      const detail = [...(st.detail ? [st.detail] : []), ...gone].join('. ');
      return { ...base, ...st, ...(detail ? { detail } : {}), ...actions(fixAction(all), true) };
    }
    const usage = shown.filter((c) => c.usage !== undefined).map((c) => `${c.label} ${pct(c.usage!)}`);
    const detail = [...(usage.length ? [`Usage: ${usage.join(' · ')}`] : []), ...stateNotes(all), ...gone].join('. ');
    return { ...base, state: 'ready', text: `${PICK_LABELS[pick]} over ${describeMembers(shown)}`, ...(detail ? { detail } : {}), action: choose };
  }

  // Spawn's default: the member Autopilot would start on, after Spawn's own CLI when that one is passed over for it.
  const wanted = settings.spawn.defaultProvider;
  const passedOver = wanted !== 'claude' && starts?.member.provider !== wanted ? (byKey.get(wanted) ?? lostCli(wanted)) : undefined;
  const counted = [...(passedOver ? [passedOver] : []), ...(starts ? [starts] : [])];
  const several = candidates.length > 1;
  if (starts?.state !== 'usable') return { ...base, ...notUsable(counted), ...actions(fixAction(counted), several) };
  return {
    ...base,
    state: 'ready',
    text: several ? `Spawn's default: ${candidateName(starts)}. ${candidates.length} sign-ins available` : `${starts.cli} · ${starts.label}: the only sign-in`,
    ...(passedOver ? { detail: stateNotes([passedOver]).join('. ') } : {}),
    ...actions(undefined, several),
  };
}

/** Longer `.oide/setup` lines are cut here (the panel is narrow); the whole line is in `.oide/config.json`. */
const SETUP_SHOWN = 120;

/** A typical setup this long suggests warm worktrees (when they are off). */
const SLOW_SETUP_MS = 60_000;

/**
 * How long an agent's setup typically takes here (`checks.forProject` › `setupTypical`, the median of the project's last
 * 5): "Setup takes about 6 min per agent", and, at a minute or more with warm worktrees off (`warm: false`, or an older
 * main that does not say), the hint to turn them on.
 */
function setupTime(checks: ChecksInfo): { line: string; hint?: string } | undefined {
  const t = checks.setupTypical;
  if (!t) return undefined;
  const line = `Setup takes about ${setupDuration(t.ms)} per agent.`;
  return t.warm || t.ms < SLOW_SETUP_MS ? { line } : { line, hint: 'Warm worktrees are off: keeping finished worktrees ready (Settings › Projects) lets the next agent skip most of that wait.' };
}

/**
 * The accepted checks that typically take over a minute and have no `rerunFiles` (`checks.forProject` › `typicalMs`):
 * "Tests: A flaky test reruns this whole check (about 6 min)." (Settings › Projects › Checks sets it.)
 */
function rerunHint(checks: ChecksInfo): string | undefined {
  const lines = checks.checks.flatMap((c) => {
    const h = slowCheckHint(c, checks.typicalMs?.[c.id]);
    return h ? [`${c.name}: ${h}.`] : [];
  });
  return lines.length ? lines.join(' ') : undefined;
}

/**
 * Checks declared and accepted: how a fresh worktree gets its dependencies (`checks.forProject` › `setup`) is
 * the line, with how long it typically takes, the accepted checks the second. Without a setup or a lockfile the checks run where nothing is
 * installed, and a failure on main says nothing about main (it holds Autopilot all the same): missing.
 * An answer without `setup` (an older main) reads as before.
 */
function acceptedChecksStation(checks: ChecksInfo): Station {
  const base = { id: 'checks', name: 'Checks' } as const;
  const accepted = `${plural(checks.checks.length, 'check')} accepted: ${checks.checks.map((c) => c.name).join(', ')}`;
  const setup = checks.setup;
  const rerun = rerunHint(checks);
  if (!setup) return { ...base, state: 'ready', text: accepted, ...(rerun ? { hint: rerun } : {}) };
  const time = setupTime(checks);
  const hint = [rerun, time?.hint].filter(Boolean).join(' ');
  const timed = (text: string): Station => ({ ...base, state: 'ready', text: time ? `${text}. ${time.line}` : text, detail: accepted, ...(hint ? { hint } : {}) });
  if (setup.kind === 'declared') {
    const cmd = setup.command.length > SETUP_SHOWN ? `${setup.command.slice(0, SETUP_SHOWN - 1)}…` : setup.command;
    return timed(`Setup: \`${cmd}\``);
  }
  if (setup.kind === 'lockfile') return timed(`Worktrees install with \`${setup.command}\` (from ${setup.lockfile})`);
  return {
    ...base,
    state: 'missing',
    text: 'No setup: checks run in worktrees without dependencies, so they may fail on main for no reason.',
    detail:
      setup.reason === 'opted-out'
        ? 'This project turned the lockfile install off ("installDependencies": false in .oide/config.json). Set a setup command instead.'
        : 'Set a setup command, for example npm install, or commit a lockfile (pnpm, npm, Yarn or Bun).',
    action: { label: 'Set a setup command…', do: { kind: 'setup' } },
  };
}

/**
 * Main stays green: whether oIDE watches the CI of the project's default branch (a failing run becomes a
 * card), and whether it is green. Red is missing: it holds the auto-merge (when the hold is on) until fixed.
 */
function mainCiStation(board: KanbanBoard, ci: MainCiInfo | null | undefined, holdOn: boolean): Station {
  const base = { id: 'main-ci', name: 'Main CI' } as const;
  if (ci === undefined) return loading('main-ci', 'Main CI');
  if (ci === null) return { ...base, state: 'missing', text: "Couldn't read main's CI." };
  // Off, not missing: no remote, or the person turned the background fetch off (nothing looks, nothing is held).
  if (ci.reason === 'no-remote' || ci.reason === 'fetch-off') return { ...base, state: 'off', text: `Off: ${MAIN_CI_REASON_TEXT[ci.reason]}` };
  if (ci.reason) return { ...base, state: 'missing', text: `Not watched: ${MAIN_CI_REASON_TEXT[ci.reason]}` };
  const branch = ci.branch ?? 'main';
  const holdText = holdOn ? 'Auto-merge waits while it is red.' : undefined;
  if (ci.state === 'red') {
    const red = ci.workflows.filter((w) => w.state === 'red');
    const card = red.map((w) => w.card).find((c) => c && board.cards.some((x) => x.id === c.cardId));
    return {
      ...base,
      state: 'missing',
      text: `${branch} is failing: ${red.map((w) => w.name).join(', ')}.`,
      detail: ci.holding ? 'oIDE asks GitHub to merge nothing until it is green again.' : 'Auto-merge is not held (Settings › Projects).',
      ...(card ? { action: { label: 'Open the card', do: { kind: 'card', cardId: card.cardId } } } : {}),
    };
  }
  if (ci.error && ci.state === 'unknown') return { ...base, state: 'missing', text: `gh could not read the runs on ${branch}: ${ci.error}` };
  if (ci.state === 'green') return { ...base, state: 'ready', text: `${branch} is green: a failing run becomes a card`, ...(holdText ? { detail: holdText } : {}) };
  return { ...base, state: 'ready', text: `Watching ${branch}: a failing run becomes a card`, ...(holdText ? { detail: holdText } : {}) };
}

function mergeStation(guard: AutoMergeGuard | null, withoutRequiredChecks: boolean): Station {
  const base = { id: 'merge', name: 'Merge' } as const;
  if (!guard) return { ...base, state: 'missing', text: "Couldn't read the base branch rules.", action: OPEN_AUTO_MERGE };
  if (guard.reason) return { ...base, state: 'missing', text: `Idle: ${guard.reason}`, action: OPEN_AUTO_MERGE };
  if (guard.bases.length === 0) return { ...base, state: 'missing', text: 'The base branch rules are not read yet.', action: OPEN_AUTO_MERGE };
  const open = guard.bases.filter((b) => b.state !== 'protected');
  if (open.length === 0) return { ...base, state: 'ready', text: `Auto-merge on · ${guard.bases.map((b) => b.base).join(', ')} protected` };
  const names = open.map((b) => b.base).join(', ');
  if (open.some((b) => b.state === 'unknown')) return { ...base, state: 'missing', text: `Couldn't read the rules of ${names}.`, action: OPEN_AUTO_MERGE };
  if (withoutRequiredChecks) return { ...base, state: 'ready', text: `Auto-merge on · ${names} has no required checks: GitHub merges at once (you allowed it)` };
  return { ...base, state: 'missing', text: `${names} has no required checks, so oIDE does not ask GitHub to merge.`, action: OPEN_AUTO_MERGE };
}

/** The stations that need the person, in the panel's order: what opens the panel when Autopilot is switched on. */
export function missingStations(stations: readonly Station[]): Station[] {
  return stations.filter((s) => s.state === 'missing');
}

/** How many stations are ready (an optional one that is off counts), of how many. */
export function readyCount(stations: readonly Station[]): { ready: number; total: number } {
  return { ready: stations.filter((s) => s.state === 'ready' || s.state === 'off').length, total: stations.length };
}
