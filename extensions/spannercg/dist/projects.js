// Indexes projects by itself (ADR 0065): one queue for every spannercg job in a project, and what state each project is in.
// Everything runs in the project's main checkout, never in an agent's worktree, and nothing in an untrusted project.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRunner } from './run.js';
import { committedRepoId, errorText, existingSetup, findOnPath, hasLocalIndex } from './spannercg.js';

/** Retry, Index now and Index again buttons all run this. */
export const INDEX = 'spannercg.indexProject';
export const CANCEL = 'spannercg.cancelIndex';
/** On the project's right-click menu (host.js). */
export const SET_UP = 'spannercg.setupProject';

export const INDEX_ARGS = Object.freeze(['index']);
/** Publishes without touching `.spannercg/`, which agents may have open (Windows then refuses a rebuild). */
export const PUBLISH_ARGS = Object.freeze(['index', '--no-local-state']);

/** A large repo takes long, and the person can cancel. */
const INDEX_TIMEOUT_MS = 4 * 60 * 60_000;
/** spannercg takes a run that was cut short for a live one until its last sign of life is 90 seconds old. */
const LAST_RUN_WAITS = 4;
const LAST_RUN_WAIT_MS = 30_000;

/**
 * @typedef {import('@oide/extension-api').ExtensionContext} ExtensionContext
 * @typedef {import('@oide/extension-api').ProjectInfo} ProjectInfo
 * @typedef {import('@oide/extension-api').StatusUpdate} StatusUpdate
 * @typedef {import('./omni.js').Database} Database
 * @typedef {import('./omni.js').LocalDatabase} LocalDatabase
 * @typedef {{ program: string, database: Database }} Setup The CLI that works, and what there is to index into.
 * @typedef {{ at?: string, repoId?: string, cancelled?: boolean, wroteJson?: boolean }} Entry What oIDE did in a project. Without
 *   `at` its index was started and never finished. `repoId`: what it was published as, once that is confirmed. `cancelled`: not again by itself.
 * @typedef {{ kind: 'untrusted' } | { kind: 'cancelled' } | { kind: 'missing' } | { kind: 'unpublished' } | { kind: 'elsewhere', repoId: string }
 *   | { kind: 'indexed', byUs: boolean }} Look `missing`: no index, or one that was cut short. `unpublished`: oIDE made it before
 *   there was a database. `elsewhere`: it belongs to a database that is not the connected one.
 */

/** One job at a time, and never two for the same project. */
export function createQueue() {
  /** @typedef {{ projectId: string, job: (signal: AbortSignal) => Promise<void>, stop: AbortController }} Item */
  /** The first one runs. @type {Item[]} */
  const items = [];

  async function work() {
    for (let item = items[0]; item; item = items[0]) {
      // A job deals with its own failures.
      if (!item.stop.signal.aborted) await item.job(item.stop.signal).catch(() => undefined);
      items.shift();
    }
  }

  return {
    /** @param {string} projectId */
    has: (projectId) => items.some((i) => i.projectId === projectId),
    /** @param {string} projectId */
    isRunning: (projectId) => items[0]?.projectId === projectId,
    /** @param {string} projectId @param {Item['job']} job @returns {boolean} false: this project has a job already */
    add(projectId, job) {
      if (items.some((i) => i.projectId === projectId)) return false;
      items.push({ projectId, job, stop: new AbortController() });
      if (items.length === 1) void work();
      return true;
    },
    /** Take a waiting job out, or stop the running one: that stays in the queue until it has ended. @param {string} projectId */
    cancel(projectId) {
      const i = items.findIndex((x) => x.projectId === projectId);
      items[i]?.stop.abort();
      if (i > 0) items.splice(i, 1);
    },
    cancelAll() {
      for (const i of items.splice(1)) i.stop.abort();
      items[0]?.stop.abort();
    },
  };
}

/**
 * The id a project is published as. spannercg names the project's database after its first 27 characters, so the part
 * that makes it unique has to be within them.
 * @param {ProjectInfo} project
 */
export function repoIdFor(project) {
  const name = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/, '');
  return `${name || 'project'}-${createHash('sha256').update(project.id).digest('hex').slice(0, 10)}`;
}

/** @param {string} iso */
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The environment that ties a run to this database (ADR 0065, section 2). Without it spannercg uses whatever this computer is
 * connected to at that moment, which the person may just have changed to Cloud Spanner.
 * @param {Database} db
 * @returns {Record<string, string>}
 */
export function targetEnv(db) {
  if (db.kind !== 'local') return {};
  return { SPANNERCG_SPANNER_BACKEND: 'omni', SPANNERCG_SPANNER_ENDPOINT: db.endpoint, ...(db.registryDatabase ? { SPANNERCG_REGISTRY_DATABASE: db.registryDatabase } : {}) };
}

/**
 * @param {ExtensionContext} ctx
 * @param {{ isConnected?: (db: LocalDatabase) => Promise<boolean>, env?: Record<string, string | undefined>, lastRunWaitMs?: number }} [opts]
 *   `isConnected`: asked right before a project is published. After a no, `ready` is called with what there is now. The
 *   others are for tests.
 */
export function createProjects(ctx, opts = {}) {
  const env = opts.env ?? process.env;
  const file = path.join(ctx.extension.storagePath, 'projects.json');
  const runner = createRunner(ctx.extension.storagePath, env);
  const queue = createQueue();
  let disposed = false;
  /** Undefined while the CLI or the database is not ready: nothing new starts then. @type {Setup | undefined} */
  let setup;
  /** No CLI that starts, as far as is known. */
  let noCli = false;
  /** The ids that the connected database has; undefined: not known. @type {Set<string> | undefined} */
  let published;
  /** @type {ProjectInfo[] | undefined} */
  let projects;
  /** Projects whose last job failed: not again before Retry, or before the setup is ready anew. @type {Set<string>} */
  const failed = new Set();
  /** Projects the person asked to index, until it is done. @type {Set<string>} */
  const wanted = new Set();

  // ---- what is remembered

  /** By folder: a project that is removed and added again has another id. @type {Promise<Record<string, Entry>> | undefined} */
  let entries;
  /** @type {Promise<unknown>} */
  let saving = Promise.resolve();

  const remembered = () =>
    (entries ??= readFile(file, 'utf8')
      .then((text) => {
        const all = JSON.parse(text);
        return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
      })
      .catch(() => ({})));

  /** @param {ProjectInfo} project @param {Entry | undefined} entry */
  async function remember(project, entry) {
    const all = await remembered();
    if (entry) all[project.path] = entry;
    else delete all[project.path];
    const text = `${JSON.stringify(all, null, 2)}\n`;
    const save = saving.then(async () => {
      // Through a second file: a half written one would take unfinished indexes for finished ones.
      await writeFile(`${file}.new`, text);
      await rename(`${file}.new`, file);
    });
    saving = save.catch(() => undefined);
    await save;
  }

  // ---- what is shown

  /** @param {ProjectInfo} project @param {Omit<StatusUpdate, 'projectId'> | undefined} status */
  async function show(project, status) {
    if (disposed || !projects?.some((p) => p.id === project.id)) return;
    try {
      if (!status) await ctx.status.clear(project.id);
      else await ctx.status.set({ ...status, projectId: project.id, ...(status.detail ? { detail: status.detail.slice(0, 2000) } : {}) });
    } catch (err) {
      // Turned off or removed just now.
      ctx.log.debug('no status for a project:', err);
    }
  }

  /** @param {string} title */
  const index = (title) => ({ command: INDEX, title });
  const CANCEL_ACTION = { command: CANCEL, title: 'Cancel' };

  /** @param {ProjectInfo} project @param {Look} look @returns {Promise<Omit<StatusUpdate, 'projectId'> | undefined>} */
  async function statusOf(project, look) {
    const shared = setup?.database.kind === 'shared';
    switch (look.kind) {
      case 'untrusted':
        return { state: 'attention', text: 'Trust this project to index it', detail: 'oIDE runs nothing in a project you do not trust.' };
      case 'cancelled':
        return { state: 'attention', text: 'Indexing was cancelled', detail: "Agents may lack spannercg's answers about this project until it is indexed.", actions: [index('Index now')] };
      case 'missing':
        if (setup && shared && !wanted.has(project.id)) {
          return {
            state: 'attention',
            text: 'Not indexed: spannercg is connected to a shared database',
            detail: 'oIDE publishes nothing there by itself. You can index this project on this computer only; its agents then use that index.',
            actions: [index('Index on this computer')],
          };
        }
        return !setup && wanted.has(project.id)
          ? { state: 'attention', text: "Waiting for spannercg's setup", detail: 'It is not finished: see the status of spannercg itself in Settings › Extensions. This project is indexed right after it.', actions: [CANCEL_ACTION] }
          : undefined;
      case 'elsewhere':
        return {
          state: 'attention',
          text: 'The index belongs to a database that is not connected',
          detail: `${setup?.database.kind === 'none' ? `No database is connected, and the index is in one as "${look.repoId}".` : `The connected database has no "${look.repoId}".`} ${setup?.database.kind === 'local' ? 'Index again puts this project in it.' : 'Index again makes an index on this computer only; nothing is published.'}`,
          actions: [index('Index again')],
        };
      case 'unpublished':
      case 'indexed': {
        const entry = (await remembered())[project.path];
        const json = entry?.wroteJson === true && (await isUntracked(project.path, 'spannercg.json'));
        if (entry?.wroteJson && !json) {
          const { wroteJson: _, ...rest } = entry;
          await remember(project, rest);
        }
        if (noCli) {
          return {
            state: 'attention',
            text: 'Indexed, but there is no spannercg that starts',
            detail: 'Agents need it to use the index. Set up spannercg installs it after asking.',
            actions: [{ command: SET_UP, title: 'Set up spannercg' }],
          };
        }
        const lines = [
          entry?.at ? '' : 'oIDE did not make this index and leaves it as it is.',
          look.kind === 'unpublished' ? 'It is not in the database: publishing it was cancelled.' : entry?.repoId && published?.has(entry.repoId) ? `In the database as "${entry.repoId}".` : '',
          json ? 'spannercg wrote a new spannercg.json in the main checkout. oIDE does not commit it: that is up to you.' : '',
        ];
        const at = entry?.at ?? statSync(path.join(project.path, '.spannercg', 'spannercg.db'), { throwIfNoEntry: false })?.mtime.toISOString();
        return {
          state: 'ok',
          text: `Indexed${at ? ` ${when(at)}` : ''}${json ? '; spannercg.json is new' : ''}`,
          detail: lines.filter(Boolean).join('\n') || "New agents in this project get spannercg's answers.",
          ...(look.kind === 'unpublished' ? { actions: [index('Index again')] } : {}),
        };
      }
    }
  }

  /** Whether git shows a file as new. Not without git, where there is nothing to commit. @param {string} dir @param {string} name */
  async function isUntracked(dir, name) {
    const git = findOnPath('git', env);
    const r = git ? await runner.run(git, ['ls-files', '--others', '--exclude-standard', '--', name], { cwd: dir }) : undefined;
    return r?.ok === true && r.stdout.trim() !== '';
  }

  /** @param {string} dir */
  const readJson = (dir) => readFile(path.join(dir, 'spannercg.json'), 'utf8').catch(() => undefined);

  // ---- what there is

  /** @param {ProjectInfo} project @returns {Promise<Look>} */
  async function look(project) {
    if (!project.trusted) return { kind: 'untrusted' };
    const entry = (await remembered())[project.path];
    if (entry && !entry.at) return { kind: entry.cancelled ? 'cancelled' : 'missing' };
    const bound = await committedRepoId(project.path);
    const local = hasLocalIndex(project.path);
    if (!local && !bound) return { kind: 'missing' };
    const byUs = entry !== undefined;
    // Made for this computer only, which is all there is to have without a database of its own.
    if (byUs && local && setup?.database.kind !== 'local') return { kind: 'indexed', byUs };
    const repoId = bound ?? entry?.repoId;
    if (repoId && (published ? !published.has(repoId) : !local && setup?.database.kind === 'none')) return { kind: 'elsewhere', repoId };
    return byUs && !entry.repoId && !bound && setup?.database.kind === 'local' ? { kind: 'unpublished' } : { kind: 'indexed', byUs };
  }

  /** The ids in a database; undefined: they could not be read. @param {Setup} from @returns {Promise<Set<string> | undefined>} */
  async function readPublished(from) {
    if (from.database.kind === 'none') return undefined;
    const r = await runner.run(from.program, ['repos', '--json'], { env: targetEnv(from.database) });
    try {
      return r.ok ? new Set(JSON.parse(r.stdout).map((/** @type {{ repoId: string }} */ x) => x.repoId)) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The projects the extension is on for. */
  async function current() {
    if (projects) return projects;
    const list = await ctx.projects.list();
    // A change that came meanwhile is newer.
    return (projects ??= list);
  }

  /** Queue what has to be indexed, and show how each project is. */
  async function check() {
    for (const project of await current()) {
      if (disposed) return;
      if (queue.has(project.id) || failed.has(project.id)) continue;
      const found = await look(project);
      // It may be gone, or not trusted any more, by now.
      if (!projects?.includes(project) || queue.has(project.id)) continue;
      const asked = wanted.has(project.id);
      const entry = (await remembered())[project.path];
      const byItself = setup && setup.database.kind !== 'shared' && (found.kind === 'missing' || (found.kind === 'unpublished' && !entry?.cancelled));
      if (setup && found.kind !== 'untrusted' && (byItself || (asked && found.kind !== 'indexed'))) {
        // Shown before it is queued, so that it does not come after what the job shows.
        await show(project, { state: 'working', text: 'Waiting to be indexed', detail: 'oIDE indexes one project at a time.', actions: [CANCEL_ACTION] });
        if (setup && projects?.includes(project)) queue.add(project.id, (signal) => indexJob(project, signal));
      } else {
        if (found.kind === 'indexed') wanted.delete(project.id);
        await show(project, await statusOf(project, found));
      }
    }
  }

  /** @type {Promise<void> | undefined} */
  let checking;
  let again = false;

  /** Look at every project (again); one look at a time. @returns {Promise<void>} */
  function refresh() {
    again = true;
    checking ??= (async () => {
      while (again && !disposed) {
        again = false;
        await check().catch((err) => ctx.log.error('spannercg projects:', err));
      }
      checking = undefined;
    })();
    return checking;
  }

  // ---- the job

  /** Keep `.spannercg/` out of git's sight without a change to the project's own files. @param {string} dir */
  async function hideFromGit(dir) {
    const git = findOnPath('git', env);
    const r = git ? await runner.run(git, ['rev-parse', '--git-path', 'info/exclude'], { cwd: dir }) : undefined;
    if (!r?.ok || !r.stdout.trim()) return;
    const exclude = path.resolve(dir, r.stdout.trim());
    const text = await readFile(exclude, 'utf8').catch(() => '');
    if (/^\/?(\*\*\/)?\.spannercg\/?\s*$/m.test(text)) return;
    await mkdir(path.dirname(exclude), { recursive: true });
    await appendFile(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}.spannercg/\n`);
  }

  /** @param {number} ms @param {AbortSignal} signal */
  const sleep = (ms, signal) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve(undefined);
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done);
      if (signal.aborted) done();
    });

  /**
   * `spannercg index`, to its end. Throws with spannercg's own words.
   * @param {ProjectInfo} project
   * @param {Setup} use
   * @param {{ args: readonly string[], repoId: string | undefined, own: boolean }} how `own`: oIDE chose the id, so what is published under it is oIDE's
   * @param {AbortSignal} signal
   */
  async function runIndex(project, use, { args, repoId, own }, signal) {
    // An empty id keeps it on this computer, also with a repoId in spannercg.json: nothing is published by accident.
    const more = { ...(repoId ? targetEnv(use.database) : {}), SPANNERCG_REGISTRY_REPO_ID: repoId ?? '' };
    let waits = LAST_RUN_WAITS;
    for (let dropped = false; ; ) {
      const r = await runner.run(use.program, args, { cwd: project.path, timeout: INDEX_TIMEOUT_MS, signal, env: more });
      if (r.ok || signal.aborted) return;
      const said = `${r.stderr}\n${r.stdout}`;
      if (repoId && waits-- > 0 && /Another indexing run is active/i.test(said)) {
        await show(project, { state: 'working', text: 'Indexing…', detail: 'Waiting for spannercg to give up on an earlier run that was cut short. This takes up to two minutes.', actions: [CANCEL_ACTION] });
        await sleep(opts.lastRunWaitMs ?? LAST_RUN_WAIT_MS, signal);
        if (signal.aborted) return;
      } else if (repoId && own && !dropped && /already has remote codebase knowledge/i.test(said)) {
        // Published, but oIDE did not see it end. spannercg rebuilds only after this.
        dropped = true;
        const d = await runner.run(use.program, ['drop-repo', repoId, '--yes'], { cwd: project.path, timeout: 10 * 60_000, signal, env: targetEnv(use.database) });
        if (signal.aborted) return;
        if (!d.ok) throw new Error(errorText(d.stderr, d.stdout, d.message));
      } else throw new Error(errorText(r.stderr, r.stdout, r.message));
    }
  }

  /** @param {ProjectInfo} project @param {AbortSignal} signal */
  async function indexJob(project, signal) {
    const use = setup;
    if (!use) return;
    const before = (await remembered())[project.path];
    const hadLocal = hasLocalIndex(project.path);
    const jsonBefore = await readJson(project.path);
    const bound = await committedRepoId(project.path);
    const repoId = use.database.kind === 'local' ? (bound ?? repoIdFor(project)) : undefined;
    // A finished local index is good in any database, so only the publishing is left.
    const publishOnly = repoId !== undefined && hadLocal && (!before || before.at !== undefined);
    /** The local index is whole; what can still go wrong is the publishing. */
    let finished = false;
    try {
      if (use.database.kind === 'local' && opts.isConnected && !(await opts.isConnected(use.database))) {
        // Not again with what is no longer true: `ready` tells what is.
        if (setup === use) setup = undefined;
        return;
      }
      if (!statSync(project.path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The project's folder is not there: ${project.path}`);
      await show(project, { state: 'working', text: 'Indexing…', detail: 'This can take a few minutes for a large project. Agents can work meanwhile.', actions: [CANCEL_ACTION] });
      // First, so that an index cut short by the end of oIDE is not taken for a finished one.
      if (signal.aborted) return;
      if (!publishOnly) await remember(project, {});
      await hideFromGit(project.path).catch((err) => ctx.log.debug('.spannercg/ is not in .git/info/exclude:', err));
      await runIndex(project, use, { args: publishOnly ? PUBLISH_ARGS : INDEX_ARGS, repoId, own: !bound }, signal);
      // Exit code 0 means little (ADR 0065, section 5).
      if (!signal.aborted) {
        if (!hasLocalIndex(project.path)) throw new Error('spannercg finished, but left no index in the project.');
        const json = await readJson(project.path);
        const wroteJson = (jsonBefore === undefined && json !== undefined) || before?.wroteJson;
        /** @type {Entry} */
        const entry = { at: publishOnly && before?.at ? before.at : new Date().toISOString(), ...(wroteJson ? { wroteJson } : {}) };
        finished = true;
        // Without the id until it is confirmed. An index that oIDE did not make becomes its own only then.
        if (!publishOnly || before) await remember(project, entry);
        if (repoId) {
          const now = await readPublished(use);
          if (!now) throw new Error('spannercg finished, but whether the project is in the database could not be confirmed.');
          if (setup === use) published = now;
          if (!now.has(repoId)) throw new Error('spannercg finished, but the project is not in the database.');
          if (!signal.aborted) await remember(project, { ...entry, repoId });
        }
      }
      if (signal.aborted) {
        if (disposed) return;
        // Not left for agents to read; one that was there before is spannercg's to repair.
        if (!hadLocal && !finished) await rm(path.join(project.path, '.spannercg'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        return;
      }
      wanted.delete(project.id);
    } catch (err) {
      if (disposed || signal.aborted) return;
      const why = /** @type {Error} */ (err).message;
      failed.add(project.id);
      ctx.log.warn(`indexing a project failed: ${why}`);
      await show(project, { state: 'error', text: 'Indexing failed', detail: why, actions: [index('Retry')] });
    } finally {
      // Once this job has left the queue.
      if (!disposed) setImmediate(() => void refresh());
    }
  }

  /** @param {ProjectInfo[]} now */
  function changed(now) {
    const before = projects ?? [];
    projects = now;
    for (const p of before) {
      const still = now.find((n) => n.id === p.id);
      if (still?.trusted && still.path === p.path) continue;
      queue.cancel(p.id);
      failed.delete(p.id);
      wanted.delete(p.id);
    }
    return refresh();
  }

  /** @param {string} projectId */
  const find = async (projectId) => (await current()).find((p) => p.id === projectId);

  return {
    changed,
    refresh,
    /** Whether there is a CLI that starts. @param {boolean} yes */
    cli(yes) {
      noCli = !yes;
      return refresh();
    },
    /** The CLI and the database are ready, or (undefined) not any more. The running job goes on. @param {Setup | undefined} next */
    async ready(next) {
      setup = next;
      if (!next) {
        for (const p of projects ?? []) if (!queue.isRunning(p.id)) queue.cancel(p.id);
        return refresh();
      }
      failed.clear();
      const now = await readPublished(next);
      if (setup !== next) return;
      published = now;
      return refresh();
    },
    /** @param {string} projectId */
    async state(projectId) {
      const project = await find(projectId);
      if (!project) throw new Error('spannercg is not on for this project.');
      return { project, look: queue.has(projectId) ? /** @type {const} */ ('queued') : (await look(project)).kind };
    },
    /** The person asks for it: Set up spannercg, Retry, Index now, Index again. @param {string} projectId */
    async request(projectId) {
      const project = await find(projectId);
      if (!project || queue.has(projectId)) return;
      const entry = (await remembered())[project.path];
      if (entry?.cancelled) {
        const { cancelled: _, ...rest } = entry;
        await remember(project, rest);
      }
      failed.delete(projectId);
      wanted.add(projectId);
      return refresh();
    },
    /** @param {string} projectId */
    async cancel(projectId) {
      const project = await find(projectId);
      if (!project) return;
      const running = queue.isRunning(projectId);
      const asked = wanted.delete(projectId);
      if (!queue.has(projectId) && !asked) return;
      queue.cancel(projectId);
      const entry = (await remembered())[project.path];
      // Not again by itself, also after a restart. An index that oIDE did not make is not oIDE's to call unfinished.
      if (entry || !(await existingSetup(project.path))) await remember(project, { ...entry, cancelled: true });
      if (!running) return refresh();
    },
    /** The extension stops: end the running job. What it did not finish is done again next time. */
    dispose() {
      disposed = true;
      queue.cancelAll();
      runner.dispose();
    },
  };
}

/** Register the buttons and follow the projects. Nothing is indexed until the setup is `ready`. @param {ExtensionContext} ctx @param {(db: LocalDatabase) => Promise<boolean>} isConnected */
export function startProjects(ctx, isConnected) {
  const projects = createProjects(ctx, { isConnected });
  /** @param {(projectId: string) => Promise<void>} fn @returns {import('@oide/extension-api').CommandHandler} */
  const onProject = (fn) => (arg) => {
    const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
    // A button answers at once; what happens next shows as the project's status.
    if (typeof projectId === 'string') void fn(projectId).catch((err) => ctx.log.error('spannercg projects:', err));
  };
  ctx.subscriptions.push(
    projects,
    ctx.commands.register(INDEX, onProject(projects.request)),
    ctx.commands.register(CANCEL, onProject(projects.cancel)),
    ctx.projects.onChange((list) => void projects.changed(list)),
  );
  void projects.refresh();
  return projects;
}
