// Host code for the spannercg extension: installs the CLI after asking (install.js), runs a local Spanner Omni for the
// person who wants one (omni.js) or connects to the team's Cloud Spanner (cloud.js), indexes the projects and keeps the indexes up to date (projects.js, sync.js), and a project's
// right-click menu: "Set up spannercg", which starts whichever of these is missing, and what menu.js offers after that.
import { startPublish } from './cloud.js';
import { startInstaller } from './install.js';
import { startMenu, WHERE } from './menu.js';
import { startOmni } from './omni.js';
import { SET_UP, startProjects } from './projects.js';

/**
 * The `spannercg.setupProject` handler. Takes `{ projectId }` from the project menu and answers at once; what happens
 * next shows as the project's status. The folder comes from oIDE's project list, so it is always the main checkout.
 * @param {Pick<ReturnType<typeof startProjects>, 'state' | 'request'>} projects
 * @param {() => boolean} startMissing starts the install of the CLI, or the database; false: both are there
 * @returns {import('@oide/extension-api').CommandHandler}
 */
export function setupProjectHandler(projects, startMissing) {
  return async (arg) => {
    const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
    if (typeof projectId !== 'string') throw new Error('Choose Set up spannercg on a project.');
    const { project, look, local, reads } = await projects.state(projectId);
    if (look === 'untrusted') return { message: `Trust ${project.name} to index it. Nothing was started.` };
    if (look === 'queued') return { message: `${project.name} is already being indexed. ${WHERE}` };
    if (look === 'indexed') {
      // The index alone is not enough: without the CLI agents cannot use it.
      if (startMissing()) return { message: `${project.name} is already indexed. Setting up what else spannercg needs. ${WHERE}` };
      // spannercg.json names a graph, but the database does not give it: an index on this computer does not need it.
      if (!local && !reads) {
        void projects.request(projectId);
        return { message: `Setting up spannercg in ${project.name}. ${WHERE}` };
      }
      return { message: `${project.name} is already indexed; nothing was changed. New agents in this project get spannercg's tools.` };
    }
    void projects.request(projectId);
    startMissing();
    return { message: `Setting up spannercg in ${project.name}. ${WHERE}` };
  };
}

/** @param {import('@oide/extension-api').ExtensionContext} ctx */
export function activate(ctx) {
  const projects = startProjects(ctx, (db) => omni.isConnected(db), (names) => omni.setMissing(names));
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
    if (database && database.kind !== 'none') return false;
    void omni.use();
    return true;
  };
  const installer = startInstaller(ctx, {
    onReady: (ready) => {
      cli = ready;
      void projects.cli(ready.program);
      // The database waits for the CLI: it is connected with it.
      void omni.cliReady(ready).then(() => {
        if (databaseNext) startDatabase();
        databaseNext = false;
      });
    },
    onNone: () => {
      cli = undefined;
      databaseNext = false;
      void projects.cli(undefined);
      void projects.ready(undefined);
    },
  });

  const startMissing = () => {
    if (cli) return startDatabase();
    databaseNext = true;
    void installer.install();
    return true;
  };
  ctx.subscriptions.push(ctx.commands.register(SET_UP, setupProjectHandler(projects, startMissing)));
  startMenu(ctx, projects);
  startPublish(ctx, projects);
}

export function deactivate() {}
