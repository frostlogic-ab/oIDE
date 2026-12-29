import { PROJECT_CHECK_LIMITS, type ProjectCheck } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { confirmNative, confirmOwed, safeDialogText } from '../security/confirm.js';
import { checksHash } from '../services/checks.js';
import type { Services } from '../services/index.js';

const OK = { ok: true as const };

/**
 * The commands as a confirmation shows them: one per line, escaped, long ones shortened. Every command that may run is
 * shown: a check's own, its rerun of failing test files and its related tests only (`relatedFiles`), each on its own line.
 */
export function commandList(checks: readonly ProjectCheck[]): string {
  return checks
    .map((c) =>
      [
        `• ${safeDialogText(c.name, { max: 60 })}: ${safeDialogText(c.command, { max: PROJECT_CHECK_LIMITS.maxCommandAsked })} (${c.timeoutSec} s)`,
        ...(c.rerunFiles ? [`   Rerun of failing test files: ${safeDialogText(c.rerunFiles.command, { max: PROJECT_CHECK_LIMITS.maxCommandAsked })} (report ${safeDialogText(c.rerunFiles.report, { max: 120 })})`] : []),
        ...(c.relatedFiles ? [`   Related tests only: ${safeDialogText(c.relatedFiles.command, { max: PROJECT_CHECK_LIMITS.maxCommandAsked })}`] : []),
      ].join('\n'),
    )
    .join('\n');
}

/**
 * A person accepts check commands in a native dialog in main, never only through the renderer:
 * they run unattended, with the user's rights, whenever an agent submits (ADR 0033). A no throws `declined`, a code
 * of its own, so the window can tell it from a refusal.
 */
async function confirmChecks(ctx: MainContext, projectName: string, checks: readonly ProjectCheck[]): Promise<void> {
  const ok = await confirmNative(ctx, {
    title: 'Run these checks on agents’ work?',
    message: `oIDE will run these commands in the worktrees of ${safeDialogText(projectName, { max: 80 })}'s agents, on its own, with your rights.`,
    detail: `${commandList(checks)}\n\nOnly accept commands you would run yourself.`,
    confirmLabel: 'Accept checks',
    danger: true,
  });
  if (!ok) throw new IpcError('The checks were not accepted.', 'declined');
}

/** The list a person accepted (or saved) is in force: the gate, the landing queue and every open window go on with it. */
function checksInForce(s: Services, ctx: MainContext, projectId: string): void {
  // Work that ended "checks did not run" because they were not accepted is checked now.
  s.verification.checksAccepted(projectId);
  // Verified work held because they were not accepted lands now, not at the queue's next look.
  s.localLanding.poke();
  // Any window that shows them as not accepted reads them again: another one, or the orchestrator, may have asked.
  ctx.emit('checks.listChanged', { projectId });
}

/**
 * Ask the person to accept `list` as it was just read, and accept exactly that one: `checks.accept`, and
 * `settings.update` right after it turned Merge into main on. Throws `declined` when they decline and `conflict` when
 * the list changed while the question was open; nothing is accepted then.
 */
export async function askToAcceptChecks(s: Services, ctx: MainContext, project: { id: string; name: string }, list: { checks: readonly ProjectCheck[]; hash: string }): Promise<void> {
  await confirmChecks(ctx, project.name, list.checks);
  await s.checks.accept(project.id, list.hash);
  checksInForce(s, ctx, project.id);
}

/** `checks.accept` opens its dialog for this call: the list is the one that was shown, and there is something to accept. */
export async function acceptAsks(s: Services, { projectId, hash }: { projectId: string; hash: string }): Promise<boolean> {
  s.projects.require(projectId);
  const cur = await s.checks.forProject(projectId);
  return cur.trusted && cur.hash === hash && cur.checks.length > 0;
}

/** Unchanged from what is accepted (or emptied): nothing new will run, so `checks.save` asks nothing. */
const saveRunsNew = (s: Services, projectId: string, checks: readonly ProjectCheck[]) => checks.length > 0 && checksHash(checks) !== s.checks.acceptedHash(projectId);

/** `checks.save` opens its dialog for this call. */
export function saveAsks(s: Services, { projectId, checks }: { projectId: string; checks: readonly ProjectCheck[] }): boolean {
  return s.projects.require(projectId).trusted && saveRunsNew(s, projectId, checks);
}

/** checks.* (measured checks, wiki verification.md). */
export function registerChecksHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const c = s.checks;
  router.register('checks.forProject', ({ projectId }) => c.forProject(projectId));
  router.register('checks.accept', async ({ projectId, hash }) => {
    const p = s.projects.require(projectId);
    const cur = await c.forProject(projectId);
    if (!cur.trusted) throw new IpcError('Checks run only in trusted projects. Trust the project first.', 'forbidden');
    if (cur.hash !== hash) throw new IpcError("The project's checks changed again. Look at them once more before you accept.", 'conflict');
    if (!cur.checks.length) return OK;
    await askToAcceptChecks(s, ctx, { id: projectId, name: p.name }, cur);
    return OK;
  });
  router.register('checks.save', async ({ projectId, checks }) => {
    const p = s.projects.require(projectId);
    if (!p.trusted) throw new IpcError('Checks run only in trusted projects. Trust the project first.', 'forbidden');
    if (saveRunsNew(s, projectId, checks) || confirmOwed()) await confirmChecks(ctx, p.name, checks);
    const r = await c.save(projectId, checks);
    checksInForce(s, ctx, projectId);
    return r;
  });
  router.register('checks.run', async ({ agentId }) => {
    await c.run(agentId, 'manual');
    return OK;
  });
  router.register('checks.cancel', ({ agentId }) => {
    s.agents.require(agentId);
    // A person's cancel: the verification gate hands the work over instead of running the checks again.
    c.cancel(agentId, 'person');
    return OK;
  });
  router.register('checks.output', ({ agentId, checkId }) => c.output(agentId, checkId));
  router.register('checks.setupOutput', ({ agentId }) => c.setupOutput(agentId));
  // A line alarm's banner: the gate itself runs again (`checks.run` is only shown, it gives no verdict).
  router.register('verification.rerunLine', ({ lineId }) => s.verification.rerunLine(lineId));
  router.register('checks.changed', async ({ agentId }) => ({ changed: await c.changed(agentId) }));
}
