// Host code for the spannercg extension: installs the CLI after asking (install.js), runs a local Spanner Omni for the
// person who wants one (omni.js), indexes the projects (projects.js), and "Set up spannercg" on a project's right-click
// menu, which starts whichever of these is missing.
import { startInstaller } from './install.js';
import { startOmni } from './omni.js';
import { startProjects } from './projects.js';

const WHERE = 'Its status is in Settings › Extensions › spannercg and beside the project in the Projects sidebar.';

/**
 * The `spannercg.setupProject` handler. Takes `{ projectId }` from the project menu and answers at once; what happens
 * next shows as the project's status. The folder comes from oIDE's project list, so it is always the main checkout.
 * @param {Pick<ReturnType<typeof startProjects>, 'state' | 'request'>} projects
 * @param {() => void} startMissing starts the install of the CLI, or the database
 * @returns {import('@oide/extension-api').CommandHandler}
 */
export function setupProjectHandler(projects, startMissing) {
  return async (arg) => {
    const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
    if (typeof projectId !== 'string') throw new Error('Choose Set up spannercg on a project.');
    const { project, look } = await projects.state(projectId);
    if (look === 'untrusted') return { message: `Trust ${project.name} to index it. Nothing was started.` };
    if (look === 'queued') return { message: `${project.name} is already being indexed. ${WHERE}` };
    if (look === 'indexed') return { message: `${project.name} is already indexed; nothing was changed. New agents in this project get spannercg's tools.` };
    void projects.request(projectId);
    startMissing();
    return { message: `Setting up spannercg in ${project.name}. ${WHERE}` };
  };
}

/** @param {import('@oide/extension-api').ExtensionContext} ctx */
export function activate(ctx) {
  const projects = startProjects(ctx);
  /** @type {import('./install.js').ReadyCli | undefined} */
  let cli;
  /** @type {import('./omni.js').Database | undefined} */
  let database;
  /** Set up spannercg was chosen while there was no CLI, which the database needs. */
  let databaseNext = false;

  const omni = startOmni(ctx, (db) => {
    database = db;
    void projects.ready(cli && db ? { program: cli.program, database: db } : undefined).catch((err) => ctx.log.error('spannercg projects:', err));
  });
  const startDatabase = () => {
    // It asks about the licence first; after a no, projects still get an index of their own.
    if (!database || database === 'none') void omni.use();
  };
  const installer = startInstaller(ctx, (ready) => {
    cli = ready;
    // The database waits for the CLI: it is connected with it.
    void omni.cliReady(ready).then(() => {
      if (databaseNext) startDatabase();
      databaseNext = false;
    });
  });

  const startMissing = () => {
    if (cli) return startDatabase();
    databaseNext = true;
    void installer.install();
  };
  ctx.subscriptions.push(ctx.commands.register('spannercg.setupProject', setupProjectHandler(projects, startMissing)));
}

export function deactivate() {}
