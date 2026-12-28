/**
 * Merging an agent's branch into the main checkout from the window: Review merges one (`screens/Review/SummaryPanel.tsx`),
 * the line merges the ready ones of a project one after another (`screens/Wall/line/AnswerStrip.tsx`). Both go through
 * `mergeAgent`, so what a merge does, its auto-stash note and the offer to push are the same in both.
 */
import { create } from 'zustand';
import { needsPerson, landingModeOf, type AgentSummary, type CommandOutput, type LandingMode, type LocalLandingProjectStatus, type MergePrediction } from '@oide/protocol';
import { runSync } from '../screens/SourceControl/actions';
import { useGit } from '../screens/SourceControl/gitStore';
import { reasonsText } from '../screens/Wall/line/asks';
import { worksInProjectFolder } from '../screens/Wall/logic';
import { workNeedsYou, useAgents } from '../stores/agents';
import { fileList } from '../stores/mergePrediction';
import { useSettings } from '../stores/settings';
import { toast, type ToastLevel } from '../stores/ui';
import { ipcErrorMessage, oide } from './bridge';
import { ciFails, lineStepOf } from './line';

type AutoStash = NonNullable<CommandOutput<'git.mergeLocal'>['autoStash']>;

export type MergeOutcome =
  | { status: 'merged'; autoStash?: AutoStash }
  /** The merge stopped and was aborted: nothing changed. */
  | { status: 'conflicts'; files: string[] }
  | { status: 'failed'; why: string };

/**
 * Merge the agent's branch into the main checkout. Never throws, and says nothing itself. `unread`: nobody read the work,
 * so main merges it only when it is still exactly what was Verified (`unreadCommit` in main/services/git.ts).
 */
export async function mergeAgent(agentId: string, { unread }: { unread?: true } = {}): Promise<MergeOutcome> {
  try {
    const { ok, conflicts, autoStash } = await oide.invoke('git.mergeLocal', { agentId, ...(unread ? { unread } : {}) });
    return ok ? { status: 'merged', ...(autoStash ? { autoStash } : {}) } : { status: 'conflicts', files: conflicts };
  } catch (err) {
    return { status: 'failed', why: ipcErrorMessage(err) };
  }
}

/** A merge only lands in the local checkout: Push, when that checkout is on `target` and has an upstream. */
function pushOffer(projectId: string, target: string): { label: string; run: () => void } | undefined {
  const main = useGit.getState().byProject[projectId]?.sync;
  return main?.upstream && main.branch === target ? { label: `Push ${target}`, run: () => void runSync(projectId, 'Push') } : undefined;
}

/** The toast after merges: `message`, what happened to uncommitted files that were in the way, and Push. */
export function mergedToast(at: { projectId: string; target: string }, message: string, stashes: readonly AutoStash[], level: ToastLevel = 'success'): void {
  const push = pushOffer(at.projectId, at.target);
  const notes = [...new Set(stashes.map((s) => s.note))].map((note) => ` ${note}`).join('');
  toast(`${message}.${notes}`, level === 'success' && stashes.some((s) => !s.restored) ? 'warning' : level, push ? { action: push } : {});
}

/* ------------------------------------------------------------ from the line */

/** What `canMergeFromLine` needs besides the agent's summary. */
export interface LineMergeFacts {
  /** How work lands in its project. */
  landing: LandingMode;
  /** Source control saw an open pull request of its branch (the summary's own is read as well). */
  openPr?: boolean;
  prediction?: MergePrediction;
  /** Whether it changes files that configure agents, git or MCP (`FileDiff.sensitive`); undefined when that is not known. */
  configFiles?: boolean;
}

/** Every reason `lineMergeBlock` can give. */
export const LINE_MERGE_BLOCKS = [
  'not-verified',
  'guarded-files',
  'needs-person',
  'project-folder',
  'pushed-elsewhere',
  'open-pr',
  'lands-another-way',
  'no-prediction',
  'no-target',
  'conflicts',
  'nothing-committed',
  'config-files',
  'files-unread',
] as const;
export type LineMergeBlock = (typeof LINE_MERGE_BLOCKS)[number];

/**
 * Why work cannot merge from the line, as the review card, the row's tooltip and the toast say it. Each comes after the
 * title of one agent or of several ("A and B: not verified by oIDE"), so it reads the same for both.
 */
export const BLOCKED: Readonly<Record<LineMergeBlock, string>> = {
  'not-verified': 'not verified by oIDE',
  'guarded-files': 'changes in files that always need a person',
  'needs-person': 'waiting for a person',
  'project-folder': 'made in the project folder, with no branch to merge',
  'pushed-elsewhere': 'already pushed to another branch',
  'open-pr': 'already in an open pull request',
  'lands-another-way': 'the project lands work by pull request or merge queue',
  'no-prediction': 'oIDE could not check for conflicts',
  'no-target': 'the project folder is on no branch to merge into',
  conflicts: 'would cause merge conflicts',
  'nothing-committed': 'no commits to merge',
  'config-files': 'changes in files that configure agents, git or MCP',
  'files-unread': 'oIDE could not check which files changed',
};

/** The part of `lineMergeBlock` that needs no git: what the summary and the settings say. */
export function summaryBlock(agent: AgentSummary, { landing, openPr }: LineMergeFacts): LineMergeBlock | undefined {
  if (needsPerson(agent)) return 'guarded-files';
  if (agent.verification?.state === 'needs-person' || workNeedsYou(agent)) return 'needs-person';
  if (lineStepOf(agent) !== 'ready' || agent.verification?.state !== 'verified') return 'not-verified';
  if (worksInProjectFolder(agent) || !agent.branch) return 'project-folder';
  if (agent.pushedTo) return 'pushed-elsewhere';
  if (openPr || agent.pr?.state === 'open' || agent.pr?.state === 'draft') return 'open-pr';
  // Its pull requests or its merge queue land the work: a merge here would race them.
  if (landing !== 'manual') return 'lands-another-way';
  // Its row says so: the line never offers to merge it, also before git has predicted the merge.
  if (agent.mergeConflict || agent.baseConflict) return 'conflicts';
  return undefined;
}

/** What `landsItself` needs besides the agent's summary. */
export interface OwnLandingFacts {
  landing: LandingMode;
  trusted: boolean;
  /** Its project's merge queue as main last told it; undefined while main has not. */
  queue?: LocalLandingProjectStatus | undefined;
  /** False: no pull request can be opened (no `gh`, or no remote). */
  prAvailable?: boolean | undefined;
  /** `prOverdueAt` has passed. */
  prOverdue: boolean;
  /** Its worktree has work its pull request lacks, as far as source control knows. */
  unpushed?: boolean | undefined;
}

/** Longer than it takes to push a branch and open its pull request. */
export const PR_OPENS_WITHIN_MS = 2 * 60_000;

/** Main opens (or pushes to) the pull request once, right when the work is Verified: after this it did not, and will not. */
export const prOverdueAt = (agent: AgentSummary): number => (agent.verification?.finishedAt ?? 0) + PR_OPENS_WITHIN_MS;

/**
 * Whether oIDE lands this finished work without the person: it is Verified, and its project's merge queue or pull
 * requests take it. No when the queue holds or passed it over (then it is not in the queue), it conflicts, or its pull
 * request is missing or stuck: that waits for the person.
 */
export function landsItself(agent: AgentSummary, { landing, trusted, queue, ...pr }: OwnLandingFacts): boolean {
  if (landing === 'manual' || !trusted) return false;
  const block = summaryBlock(agent, { landing });
  if (block !== 'lands-another-way' && block !== 'open-pr') return false;
  if (agent.mergeConflict || agent.baseConflict || agent.prFixHeld) return false;
  if (landing === 'pull_request') return landsByPr(agent, pr);
  if (!queue) return true;
  return !queue.holding && (queue.current?.agentId === agent.id || queue.batch?.includes(agent.id) === true || queue.queued.includes(agent.id));
}

/** Its pull request is about to be opened, or is open and nothing on the forge or in the worktree holds it up. */
function landsByPr(agent: AgentSummary, { prAvailable, prOverdue, unpushed }: Pick<OwnLandingFacts, 'prAvailable' | 'prOverdue' | 'unpushed'>): boolean {
  const { pr, prFix } = agent;
  if (prAvailable === false) return false;
  if (!pr) return !prOverdue;
  // One a person closed is not opened again, and only a person makes a draft ready.
  if (pr.state !== 'open') return false;
  // Fixed by the agent; oIDE pushes it.
  if (prFix) return true;
  return !ciFails(agent) && pr.mergeable !== 'conflicting' && !(unpushed && prOverdue);
}

export function lineMergeBlock(agent: AgentSummary, facts: LineMergeFacts): LineMergeBlock | undefined {
  const blocked = summaryBlock(agent, facts);
  if (blocked) return blocked;
  const { prediction, configFiles } = facts;
  if (prediction?.status === 'conflicts') return 'conflicts';
  if (prediction?.status !== 'clean') return 'no-prediction';
  if (!prediction.target?.branch) return 'no-target';
  // The prediction sees commits only: it says nothing about work that is not committed yet.
  if (prediction.ahead === 0) return 'nothing-committed';
  // Review shows the files.
  if (configFiles === undefined) return 'files-unread';
  return configFiles ? 'config-files' : undefined;
}

/** Whether one click on the line may merge this work, unread. Everything else goes through Review. */
export function canMergeFromLine(agent: AgentSummary, facts: LineMergeFacts): boolean {
  return !lineMergeBlock(agent, facts);
}

/** What the stores know now; undefined until the settings are there. */
export function storedFacts(agent: AgentSummary): LineMergeFacts | undefined {
  const { settings } = useSettings.getState();
  if (!settings) return undefined;
  const pr = useGit.getState().byProject[agent.projectId]?.worktrees.find((w) => w.agentId === agent.id)?.pr;
  return { landing: landingModeOf(settings, agent.projectId), openPr: pr?.state === 'open' || pr?.state === 'draft' };
}

/** Whether the agent changes files that configure agents, git or MCP, as Review shows it. Main checks the commit it merges again. */
export async function changesConfigFiles(agentId: string): Promise<boolean> {
  return (await oide.invoke('git.diff', { agentId })).some((f) => f.sensitive);
}

/** Merges of a project from the line that are under way, so a second click (or a Wall opened again) starts no second round. */
export const useLineMerges = create<{ running: Readonly<Record<string, true>> }>()(() => ({ running: {} }));

interface Left {
  title: string;
  why: string;
  failed: boolean;
}

/** Everything asked again right before the merge: the merge before it moved main, and the agent may have moved on. */
async function blockedNow(agentId: string, target: string): Promise<{ why: string; failed: boolean } | undefined> {
  const summary = () => useAgents.getState().byId[agentId];
  const check = (git: Pick<LineMergeFacts, 'prediction' | 'configFiles'>, block: typeof lineMergeBlock): string | undefined => {
    const agent = summary();
    const facts = agent && storedFacts(agent);
    if (!facts) return 'It is not there any more';
    const blocked = block(agent, { ...facts, ...git });
    return blocked === 'conflicts' && git.prediction?.files.length ? `would conflict in ${fileList(git.prediction.files)}` : blocked && BLOCKED[blocked];
  };
  const early = check({}, summaryBlock);
  if (early) return { why: early, failed: false };
  try {
    const [prediction, configFiles] = await Promise.all([oide.invoke('git.predictMerge', { agentId, refresh: true, withMainStatus: false }), changesConfigFiles(agentId)]);
    const why = check({ prediction, configFiles }, lineMergeBlock);
    if (why) return { why, failed: false };
    const branch = prediction.target?.branch;
    return branch === target ? undefined : { why: `The project folder is on ${branch} now`, failed: false };
  } catch (err) {
    return { why: ipcErrorMessage(err), failed: true };
  }
}

/**
 * Merge these agents of one project into `target`, one after another in the given order. One that cannot merge is
 * skipped and stays where it is; one toast at the end says how many merged and why the others did not. There is no
 * Undo: `landing.revert` only knows merges the merge queue made.
 */
export async function mergeFromLine(at: { projectId: string; target: string }, agents: ReadonlyArray<Pick<AgentSummary, 'id' | 'title'>>): Promise<void> {
  const { projectId, target } = at;
  if (useLineMerges.getState().running[projectId]) return;
  useLineMerges.setState((s) => ({ running: { ...s.running, [projectId]: true } }));
  let merged = 0;
  const left: Left[] = [];
  const stashes: AutoStash[] = [];
  try {
    for (const { id, title } of agents) {
      const blocked = await blockedNow(id, target);
      if (blocked) {
        left.push({ title, ...blocked });
        continue;
      }
      const outcome = await mergeAgent(id, { unread: true });
      if (outcome.status === 'merged') {
        merged++;
        if (outcome.autoStash) stashes.push(outcome.autoStash);
      } else if (outcome.status === 'conflicts') left.push({ title, why: outcome.files.length ? `It conflicts in ${fileList(outcome.files)}` : 'It conflicts', failed: false });
      else left.push({ title, why: outcome.why, failed: true });
    }
    // The Wall does not keep the sync state: whether there is an upstream to push to.
    if (merged) await oide.invoke('git.sync', { projectId }).then((sync) => useGit.getState().patch(projectId, { sync }), () => {});
  } finally {
    useLineMerges.setState(({ running: { [projectId]: _, ...running } }) => ({ running }));
  }
  const done = `${merged || 'No'} ${merged > 1 ? 'branches' : 'branch'} merged into ${target}`;
  const level = left.some((l) => l.failed) ? 'error' : left.length ? 'warning' : 'success';
  if (merged) mergedToast(at, done + reasonsText(left), stashes, level);
  else toast(`${done}${reasonsText(left)}.`, level);
}
