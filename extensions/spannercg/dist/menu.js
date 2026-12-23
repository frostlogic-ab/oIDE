// The project's right-click menu once it is set up: sync, rebuild, cancel, status and remove. Which items show goes by the state that
// projects.js sets; it can change between opening the menu and clicking, so every handler looks for itself first.
import { CANCEL, REBUILD, REMOVE, SYNC } from './projects.js';

export const STATUS = 'spannercg.projectStatus';
export const WHERE = 'Its status is in Settings › Extensions › spannercg and beside the project in the Projects sidebar.';

/**
 * @typedef {import('@oide/extension-api').ConfirmOptions} ConfirmOptions
 * @typedef {import('./projects.js').Plan} Plan
 */

/** @param {string} name */
const short = (name) => (name.length > 80 ? `${name.slice(0, 79)}…` : name);

/** @param {import('@oide/extension-api').ProjectInfo} project @param {Plan} plan @returns {ConfirmOptions} */
export function rebuildQuestion(project, { target, kept }) {
  return {
    title: 'Rebuild spannercg index',
    message: `Rebuild the whole spannercg index of ${short(project.name)}?`,
    detail: [
      'spannercg reads every file of the project again. This can take minutes for a large project.',
      "Meanwhile agents may get no answers, or incomplete ones, from spannercg about this project. They can still read and search the files.",
      ...(target ? [`Its graph "${target.repoId}" in Spanner Omni on this computer (${target.endpoint}) is deleted first, if it is there, and then published anew.`] : []),
      ...(kept === 'shared' ? ['Only the index on this computer is rebuilt. oIDE publishes nothing to a shared database.'] : []),
      ...(kept === 'cloud' ? ['Its graph in Cloud Spanner is not rebuilt: your team keeps its answers, and the next sync sends what changed.'] : []),
      ...(kept === 'others' ? ['Only the index in the project is rebuilt: another project uses the same graph in the database.'] : []),
      ...(kept === 'theirs' ? ['Only the index in the project is rebuilt: oIDE did not publish the graph that spannercg.json names, and leaves it alone.'] : []),
      '',
      'To bring in changed files only, use Sync spannercg now.',
    ].join('\n'),
    confirmLabel: 'Rebuild',
  };
}

/** @param {import('@oide/extension-api').ProjectInfo} project @param {Plan} plan @returns {ConfirmOptions} */
export function removeQuestion(project, { target, kept, reads }) {
  return {
    title: 'Remove spannercg index',
    message: `Remove the spannercg index of ${short(project.name)}?`,
    detail: [
      'This deletes:',
      `- the folder .spannercg in ${project.path.slice(0, 600)}`,
      ...(target ? [`- its graph "${target.repoId}" in Spanner Omni on this computer (${target.endpoint}), if it is there`] : []),
      '',
      ...(kept === 'shared' ? ['Only files on this computer are deleted. A graph published to the shared database stays: oIDE does not delete it.'] : []),
      ...(kept === 'cloud' ? ['The graph that oIDE published to Cloud Spanner stays there for your team, but oIDE sends no more changes to it. You can delete it with spannercg drop-repo.'] : []),
      ...(kept === 'others' ? ['The graph in the database stays: another project uses it too.'] : []),
      ...(kept === 'theirs' ? ['The graph that spannercg.json names stays in the database: oIDE did not publish it. You can delete it with spannercg drop-repo.'] : []),
      'Your code, a spannercg.json in the project, and the indexes of other projects are not touched.',
      reads
        ? `Agents then read the graph "${short(reads)}" from the database instead. For an index on this computer again, choose Index on this computer in the project's status.`
        : "Agents then lose spannercg's answers about this project. oIDE does not index it again by itself; Set up spannercg does.",
    ].join('\n'),
    confirmLabel: 'Remove index',
    danger: true,
  };
}

/**
 * @param {import('@oide/extension-api').ExtensionContext} ctx
 * @param {ReturnType<typeof import('./projects.js').startProjects>} projects
 */
export function startMenu(ctx, projects) {
  /**
   * @param {string} id
   * @param {(at: Awaited<ReturnType<typeof projects.state>>) => unknown} fn gets how the project is right now
   */
  const command = (id, fn) =>
    ctx.commands.register(id, async (arg) => {
      const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
      if (typeof projectId !== 'string') throw new Error('Choose this on a project.');
      return fn(await projects.state(projectId));
    });

  /** Why the index cannot be worked on now. @param {Awaited<ReturnType<typeof projects.state>>} at @returns {string | undefined} */
  const refusal = ({ project, look, local }) =>
    look === 'untrusted' ? `Trust ${project.name} first. Nothing was started.` : !local ? `${project.name} has no spannercg index on this computer. Nothing was started.` : undefined;

  /**
   * Ask, and look again after the answer: the dialog can be open for long.
   * @param {Awaited<ReturnType<typeof projects.state>>} at @param {'rebuild' | 'remove'} kind
   */
  async function askAndStart(at, kind) {
    const { project } = at;
    const busy = `spannercg is already working on ${project.name}. Nothing was started.`;
    // A removal ends the running job; only another rebuild or removal is in its way.
    if (kind === 'rebuild' && at.menu === 'busy') return { message: busy };
    const no = refusal(at);
    if (no) return { message: no };
    const plan = await projects.plan(project);
    if ('problem' in plan) return { message: `Nothing was changed. ${plan.problem}`.slice(0, 300) };
    if (!(await ctx.ui.confirm(kind === 'rebuild' ? rebuildQuestion(project, plan) : removeQuestion(project, plan)))) return { message: 'Nothing was changed.' };
    const now = refusal(await projects.state(project.id));
    if (now) return { message: now };
    if (!(await projects.start(project.id, kind, plan))) return { message: busy };
    return { message: kind === 'rebuild' ? `Rebuilding the spannercg index of ${project.name}. ${WHERE}` : `Removing the spannercg index of ${project.name}.` };
  }

  ctx.subscriptions.push(
    command(SYNC, async (at) => {
      const { project, menu } = at;
      const no = refusal(at);
      if (no) return { message: no };
      if (menu === 'busy') return { message: `spannercg is already working on ${project.name}. Nothing was started.` };
      const missing = projects.noCli();
      if (missing) return { message: missing };
      void projects.sync(project.id).catch((err) => ctx.log.error('spannercg projects:', err));
      return { message: `Syncing the spannercg index of ${project.name}. ${WHERE}` };
    }),
    command(CANCEL, async ({ project }) => ({ message: (await projects.cancel(project.id)) ? `Cancelled the spannercg job of ${project.name}.` : `No spannercg job waits or runs for ${project.name}.` })),
    command(REBUILD, (at) => askAndStart(at, 'rebuild')),
    command(REMOVE, (at) => askAndStart(at, 'remove')),
    // The project's line there says the rest.
    command(STATUS, () => ({ openSettings: true })),
  );
}
