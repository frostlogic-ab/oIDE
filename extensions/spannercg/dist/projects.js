// Indexes projects by itself and keeps the indexes up to date (ADR 0065): one queue for every spannercg job in a project,
// and what state each project is in.
// Everything runs in the project's main checkout, never in an agent's worktree, and nothing in an untrusted project.
// Into Cloud Spanner goes only a project that the person said yes to, for that instance (cloud.js, `destination` below).
import { statSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cloudAddress, cloudEnv, cloudName, createConsents, explain, idFrom, isOffline, needsSignIn, PUBLISH, sharedIds, SIGN_IN } from './cloud.js';
import { createRunner } from './run.js';
import { createSchedule, LOCAL_ONLY, matters } from './sync.js';
import { committedRepoId, errorText, existingSetup, findOnPath, hasLocalIndex, indexSize, stopDaemon } from './spannercg.js';

/** Retry, Index now and Index again buttons all run this. */
export const INDEX = 'spannercg.indexProject';
export const CANCEL = 'spannercg.cancelIndex';
/** Retry after a sync that failed. */
export const SYNC = 'spannercg.syncProject';
/** On the project's right-click menu: this one is host.js's; the others, with CANCEL and SYNC, are menu.js's. */
export const SET_UP = 'spannercg.setupProject';
export const REBUILD = 'spannercg.rebuildProject';
export const REMOVE = 'spannercg.removeProject';

export const INDEX_ARGS = Object.freeze(['index']);
/** Publishes without touching `.spannercg/`, which agents may have open (Windows then refuses a rebuild). */
export const PUBLISH_ARGS = Object.freeze(['index', '--no-local-state']);
/** Only the changed files, into the local index and, with a repo id, into the database. */
export const SYNC_ARGS = Object.freeze(['sync']);
/** Without `--force` it asks, and does nothing. */
export const UNINIT_ARGS = Object.freeze(['uninit', '--force']);
/** The setting (package.json) that turns syncs by itself off. */
export const AUTO_SYNC = 'spannercg.autoSync';

/** A large repo takes long, and the person can cancel. */
const INDEX_TIMEOUT_MS = 4 * 60 * 60_000;
/** It holds up the other projects. */
const SYNC_TIMEOUT_MS = 60 * 60_000;
/** spannercg takes a run that was cut short for a live one until its last sign of life is 90 seconds old. */
const LAST_RUN_WAITS = 4;
const LAST_RUN_WAIT_MS = 30_000;
const FAILED = Object.freeze({ rebuild: 'Rebuilding the index failed', remove: 'The index could not be removed' });
const NO_CLI = 'There is no spannercg that starts. Settings › Extensions › spannercg says what to do.';
/** What oIDE passes to `drop-repo`. */
const REPO_ID = /^[A-Za-z0-9][\w./-]{0,199}$/;
const ACTIVE = /Another indexing run is active/i;
/** A value that a retry does not make smaller, such as spannercg 0.1.19's `push_dirty_deleted`: `sync` only ever adds to it, `index` starts it anew. */
const TOO_LARGE = /exceeds the maximum size limit/i;
const ALREADY = /already has remote codebase knowledge/i;

/**
 * @typedef {import('@oide/extension-api').ExtensionContext} ExtensionContext
 * @typedef {import('@oide/extension-api').ProjectInfo} ProjectInfo
 * @typedef {import('@oide/extension-api').StatusUpdate} StatusUpdate
 * @typedef {import('./omni.js').Database} Database
 * @typedef {import('./omni.js').LocalDatabase} LocalDatabase
 * @typedef {import('./omni.js').SharedDatabase} SharedDatabase
 * @typedef {import('./cloud.js').CloudTarget} CloudTarget
 * @typedef {import('./cloud.js').Consent} Consent
 * @typedef {{ db: LocalDatabase | SharedDatabase, address: string, repoId: string | undefined, cloud?: { target: CloudTarget, consent: Consent } }} Destination Where
 *   a project may be published now. `repoId`: what it is, or is to be, published as; undefined: nothing was yet, on this computer.
 * @typedef {{ program: string, database: Database }} Setup The CLI that works, and what there is to index into.
 * @typedef {{ at?: string, repoId?: string, cancelled?: boolean, wroteJson?: boolean, syncedAt?: string, partial?: boolean, removed?: boolean }} Entry What
 *   oIDE did in a project. Without `at` its index was started and never finished. `repoId`: what it was published as on this computer, once that is
 *   confirmed; for Cloud Spanner cloud.js keeps that (`Consent`).
 *   `cancelled`: not again by itself. `syncedAt`: the last sync after `at`. `partial`: a rebuild did not finish, and no sync has made up for it.
 *   `removed`: the person removed the index, so it is not made again by itself.
 * @typedef {'none' | 'busy' | 'ready' | 'failed' | 'shared'} MenuState What the project's right-click menu goes by (package.json).
 * @typedef {'index' | 'sync' | 'rebuild' | 'remove'} JobKind
 * @typedef {{ target?: { repoId: string, endpoint: string }, kept?: 'shared' | 'cloud' | 'others' | 'theirs', reads?: string }} Plan What a rebuild or a removal may touch besides the
 *   project's own folder: the project's graph in a database on this computer. The person said yes to exactly this. `kept`: why a graph stays:
 *   it is in a shared database (`cloud`: oIDE published it there), other projects use it too, or oIDE did not publish it. `reads`: the graph that agents get when the project has no index of its own.
 * @typedef {{ kind: 'untrusted' } | { kind: 'cancelled' } | { kind: 'removed' } | { kind: 'missing', begun: boolean } | { kind: 'unpublished' } | { kind: 'elsewhere', repoId: string }
 *   | { kind: 'indexed', byUs: boolean, reads?: string }} Look `missing`: no index, or one that was cut short (`begun`). `unpublished`: oIDE made it before
 *   there was a database, or before the person let it publish to this one. `elsewhere`: it belongs to a database that is not the connected one, or
 *   someone deleted it there. `reads`: without an index of its own it gets this graph, which the connected database has.
 */

/** One job at a time, and never two for the same project. */
export function createQueue() {
  /** @typedef {{ projectId: string, kind: JobKind, job: (signal: AbortSignal) => Promise<void>, stop: AbortController }} Item */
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
    /** @param {string} projectId */
    kindOf: (projectId) => items.find((i) => i.projectId === projectId)?.kind,
    /**
     * @param {string} projectId @param {Item['job']} job @param {{ kind?: JobKind, first?: boolean }} [o] `first`: before the others that wait
     * @returns {boolean} false: this project has a job already
     */
    add(projectId, job, { kind = 'index', first = false } = {}) {
      if (items.some((i) => i.projectId === projectId)) return false;
      items.splice(first ? 1 : items.length, 0, { projectId, kind, job, stop: new AbortController() });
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
export const repoIdFor = (project) => idFrom(project.name, project.id);

/** @param {string | number} at */
const when = (at) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** @param {number} n @param {string} what */
const count = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;

/**
 * The environment that ties a run to this database (ADR 0065, section 2). Without it spannercg uses whatever this computer is
 * connected to at that moment, which the person may just have changed to Cloud Spanner.
 * @param {Database} db
 * @returns {Record<string, string | undefined>}
 */
export function targetEnv(db) {
  if (db.kind === 'shared' && db.cloud) return cloudEnv(db.cloud);
  if (db.kind !== 'local') return {};
  return { SPANNERCG_SPANNER_BACKEND: 'omni', SPANNERCG_SPANNER_ENDPOINT: db.endpoint, ...(db.registryDatabase ? { SPANNERCG_REGISTRY_DATABASE: db.registryDatabase } : {}) };
}

/**
 * @param {ExtensionContext} ctx
 * @param {{ isConnected?: (db: LocalDatabase | SharedDatabase) => Promise<boolean>, onMissing?: (names: string[]) => void, env?: Record<string, string | undefined>, lastRunWaitMs?: number }} [opts]
 *   `isConnected`: asked right before a project is published. After a no, `ready` is called with what there is now. `onMissing`: the names
 *   of the projects that the connected database does not have. The others are for tests.
 */
export function createProjects(ctx, opts = {}) {
  const env = opts.env ?? process.env;
  const file = path.join(ctx.extension.storagePath, 'projects.json');
  const runner = createRunner(ctx.extension.storagePath, env);
  const queue = createQueue();
  const consents = createConsents(ctx.extension.storagePath);
  let disposed = false;
  /** Undefined while the CLI or the database is not ready: nothing new starts then. @type {Setup | undefined} */
  let setup;
  /** No CLI that starts, as far as is known. */
  let noCli = false;
  /** The CLI that starts, also while the database is not ready. @type {string | undefined} */
  let program;
  /** The ids that the connected database has; undefined: not known. @type {Set<string> | undefined} */
  let published;
  /** Why `published` could not be read the last time, in spannercg's words. */
  let lastRead = '';
  /** @type {ProjectInfo[] | undefined} */
  let projects;
  /** Projects whose last job failed: not again before Retry, or before the setup is ready anew. @type {Set<string>} */
  const failed = new Set();
  /**
   * The last rebuild or removal that failed. `over`: the index was brought up to date since, so it is only the last error.
   * @type {Map<string, { kind: 'rebuild' | 'remove', why: string, at: number, over: boolean }>}
   */
  const troubles = new Map();
  /** Projects the person asked to index, until it is done. @type {Set<string>} */
  const wanted = new Set();
  /** Rebuilds and removals the person said yes to, until they are queued. @type {Map<string, { kind: 'rebuild' | 'remove', plan: Plan }>} */
  const asked = new Map();
  const schedule = createSchedule(() => void refresh());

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

  // ---- where it may go

  /**
   * Where a project may be published now: a database on this computer, or the Cloud Spanner that the person said yes to for this
   * project. Undefined: nowhere. A repo's own `repoId` in spannercg.json is someone else's graph there: oIDE only reads that.
   * @param {ProjectInfo} project
   * @returns {Promise<Destination | undefined>}
   */
  async function destination(project) {
    const db = setup?.database;
    if (db?.kind === 'local') return { db, address: db.endpoint, repoId: (await committedRepoId(project.path)) ?? (await remembered())[project.path]?.repoId };
    if (db?.kind !== 'shared' || !db.cloud || !project.trusted) return undefined;
    const consent = await consents.of(project.id, db.cloud);
    if (!consent || consent.withdrawn || (await committedRepoId(project.path))) return undefined;
    return { db, address: cloudAddress(db.cloud), repoId: consent.repoId, cloud: { target: db.cloud, consent } };
  }

  /** By folder. @type {Map<string, Promise<ReturnType<typeof sharedIds>>>} */
  const ids = new Map();

  /** The ids that this project's repo has on a shared instance, from its git remote. @param {ProjectInfo} project */
  function sharedIdsOf(project) {
    let found = ids.get(project.path);
    if (!found) {
      found = (async () => {
        const git = findOnPath('git', env);
        if (!git) return undefined;
        const origin = await runner.run(git, ['config', '--get', 'remote.origin.url'], { cwd: project.path });
        const prefix = origin.ok ? await runner.run(git, ['rev-parse', '--show-prefix'], { cwd: project.path }) : origin;
        return prefix.ok ? sharedIds(origin.stdout, prefix.stdout.trim()) : undefined;
      })();
      ids.set(project.path, found);
    }
    return found;
  }

  /** The graph of a project on the connected Cloud Spanner that has no `repoId` of its own: a teammate published it. @param {ProjectInfo} project @returns {Promise<string | undefined>} */
  async function publishedByOthers(project) {
    if (setup?.database.kind !== 'shared' || !published?.size) return undefined;
    const known = await sharedIdsOf(project);
    return [known?.ours, known?.upstream, repoIdFor(project)].find((id) => id !== undefined && published?.has(id));
  }

  /** Whether the person can let oIDE publish this project to the connected Cloud Spanner. @param {ProjectInfo} project */
  async function canPublish(project) {
    const db = setup?.database;
    if (db?.kind !== 'shared' || !db.cloud || !project.trusted || (await committedRepoId(project.path)) || (await destination(project))) return false;
    // After a removal its graph is still there, and still oIDE's to update.
    return (await consents.of(project.id, db.cloud))?.begun === true || !(await publishedByOthers(project));
  }

  /**
   * Whether the graph that a project was to be published as is a teammate's, going by a list that was read just now. Then this
   * project only reads it: the yes goes, and so does an index that oIDE did not finish on the way.
   * @param {ProjectInfo} project @param {CloudTarget} target @param {Set<string>} now
   * @param {boolean} [nothingSent] oIDE's last run ended before it could have made the graph
   */
  async function isTheirs(project, target, now, nothingSent = false) {
    const consent = await consents.of(project.id, target);
    if (!consent) return false;
    const there = now.has(consent.repoId);
    if (there && consent.begun && !nothingSent) return false;
    if (!there) {
      // Nothing arrived, or someone deleted it: a graph that appears under this id later is not oIDE's.
      if (consent.begun) await consents.set(project.id, target, { ...consent, begun: false });
      return false;
    }
    await consents.set(project.id, target, undefined);
    wanted.delete(project.id);
    failed.delete(project.id);
    const entry = (await remembered())[project.path];
    if (entry && !entry.at && !entry.removed) {
      try {
        await rm(path.join(project.path, '.spannercg'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        await remember(project, undefined);
      } catch (err) {
        ctx.log.warn('an unfinished index could not be removed:', /** @type {Error} */ (err).message);
      }
    }
    return true;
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

  /** What the project's menu goes by. @param {ProjectInfo} project @param {Look} found @returns {MenuState} */
  function menuState(project, found) {
    const { kind } = found;
    if (queue.has(project.id) || asked.has(project.id)) return 'busy';
    if (kind === 'untrusted' || kind === 'removed') return 'none';
    if (kind === 'cancelled') return 'failed';
    // An older index stays usable whatever went wrong since.
    if (kind !== 'missing' && hasLocalIndex(project.path)) return 'ready';
    if (failed.has(project.id)) return 'failed';
    // It waits for the setup.
    if (wanted.has(project.id)) return 'busy';
    if (kind === 'indexed' && found.reads) return 'shared';
    // Also a repoId in spannercg.json that nothing here can read.
    return kind === 'missing' && found.begun ? 'failed' : 'none';
  }

  /** @param {ProjectInfo} project @param {MenuState} state */
  async function setMenu(project, state) {
    if (disposed || !projects?.some((p) => p.id === project.id)) return;
    try {
      await ctx.menus.setProjectState(project.id, state);
    } catch (err) {
      ctx.log.debug('no menu state for a project:', err);
    }
  }

  /** Whether a rebuild or removal that failed is newer than what went wrong with a sync. @param {{ at: number, over: boolean } | undefined} trouble @param {{ at: number } | undefined} error */
  const isHeadline = (trouble, error) => trouble !== undefined && !trouble.over && !(error && error.at > trouble.at);

  /** The index in numbers, the database in use, and what else went wrong. @param {ProjectInfo} project @param {Entry | undefined} entry @param {string | undefined} syncedAt */
  async function facts(project, entry, syncedAt) {
    const local = hasLocalIndex(project.path);
    const size = local ? await indexSize(project.path) : undefined;
    const committed = await committedRepoId(project.path);
    const repoId = committed ?? entry?.repoId;
    const db = setup?.database;
    const trouble = troubles.get(project.id);
    const { error } = schedule.of(project.id);
    const to = await destination(project);
    const at = db?.kind === 'local' ? `Spanner Omni on this computer (${db.endpoint})` : '';
    return [
      syncedAt ? `Last sync: ${when(syncedAt)}.` : '',
      size ? `${count(size.files, 'file')}, ${count(size.symbols, 'symbol')}.` : '',
      !db
        ? ''
        : db.kind === 'none'
          ? 'Database: none; the index is on this computer only.'
          : db.kind === 'shared'
            ? `Database: ${db.cloud ? cloudName(db.cloud) : 'a shared one'}${
                to ? `. oIDE publishes this project there as "${to.repoId}".` : `${committed ? `, where this project is "${committed}"` : ''}. oIDE publishes nothing to it.`
              }`
            : repoId && published?.has(repoId)
              ? `Database: ${at}.`
              : `Database: ${at}; this project is not known to be in it.`,
      trouble && isHeadline(trouble, error) && error ? `Out of date since ${when(error.since)}. ${error.why}` : '',
      trouble && !isHeadline(trouble, error) ? `Last error, ${when(trouble.at)}: ${FAILED[trouble.kind]}. ${trouble.why}` : '',
    ].filter(Boolean);
  }

  /** @param {string} title */
  const index = (title) => ({ command: INDEX, title });
  const CANCEL_ACTION = { command: CANCEL, title: 'Cancel' };
  const PUBLISH_ACTION = { command: PUBLISH, title: 'Publish to Cloud Spanner' };
  /** What an error also needs. @param {string} why */
  const signInFor = (why) => (setup?.database.kind === 'shared' && needsSignIn(why) ? [{ command: SIGN_IN, title: 'Sign in to Google Cloud' }] : []);

  /** When the index was last known to be right. @param {ProjectInfo} project @param {Entry | undefined} entry */
  const indexedAt = (project, entry) => entry?.syncedAt ?? entry?.at ?? statSync(path.join(project.path, '.spannercg', 'spannercg.db'), { throwIfNoEntry: false })?.mtime.toISOString();

  /** @param {ProjectInfo} project @param {Look} look @param {boolean} auto @returns {Promise<Omit<StatusUpdate, 'projectId'> | undefined>} */
  async function statusOf(project, look, auto) {
    const shared = setup?.database.kind === 'shared';
    const sync = project.trusted ? schedule.of(project.id) : undefined;
    const known = (await remembered())[project.path];
    const syncedAt = known?.at ? known.syncedAt : sync?.at;
    const trouble = troubles.get(project.id);
    const to = await destination(project);
    // The newest error is the headline; `facts` names the other one.
    if (sync?.error && !isHeadline(trouble, sync.error) && !noCli && look.kind !== 'missing' && look.kind !== 'removed') {
      return {
        state: 'error',
        text: `Out of date since ${when(sync.error.since)}`,
        detail: [`${sync.error.why}\n${to?.cloud ? 'Cloud Spanner still has the older graph.' : 'Agents still get the older index.'}${!auto ? '' : sync.held ? ' You cancelled the last try; oIDE syncs again after the next change.' : ' oIDE tries again after 1 minute, then 5, then every 30.'}`, ...(await facts(project, known, syncedAt))].join('\n'),
        actions: [...signInFor(sync.error.why), { command: SYNC, title: 'Retry' }],
      };
    }
    if (trouble && isHeadline(trouble, sync?.error) && !noCli && hasLocalIndex(project.path) && look.kind !== 'untrusted') {
      const inUse = /EPERM|EBUSY|in use/i.test(trouble.why) ? '\nAn agent of this project has the index open. End those agents, then try again.' : '';
      return {
        state: 'error',
        text: FAILED[trouble.kind],
        detail: [`${trouble.why}${inUse}`, ...(await facts(project, known, syncedAt))].join('\n'),
        actions: [trouble.kind === 'rebuild' ? { command: REBUILD, title: 'Rebuild again…' } : { command: REMOVE, title: 'Remove again…' }],
      };
    }
    switch (look.kind) {
      case 'untrusted':
        return { state: 'attention', text: 'Trust this project to index it', detail: 'oIDE runs nothing in a project you do not trust.' };
      case 'cancelled':
        return { state: 'attention', text: 'Indexing was cancelled', detail: "Agents may lack spannercg's answers about this project until it is indexed.", actions: [index('Index now')] };
      case 'removed':
        return { state: 'ok', text: 'Not indexed: its index was removed', detail: 'oIDE does not index this project again by itself.', actions: [index('Index now')] };
      case 'missing':
        if (setup && shared && !wanted.has(project.id)) {
          const publish = await canPublish(project);
          return {
            state: 'attention',
            text: publish ? 'Not indexed, and not published to Cloud Spanner' : 'Not indexed: spannercg is connected to a shared database',
            detail: `oIDE publishes nothing there by itself. You can index this project on this computer only; its agents then use that index.${publish ? ' Publish does that too, and shares it with your team after asking you.' : ''}`,
            actions: [index('Index on this computer'), ...(publish ? [PUBLISH_ACTION] : [])],
          };
        }
        return !setup && wanted.has(project.id)
          ? { state: 'attention', text: "Waiting for spannercg's setup", detail: 'It is not finished: see the status of spannercg itself in Settings › Extensions. This project is indexed right after it.', actions: [CANCEL_ACTION] }
          : undefined;
      case 'elsewhere':
        return {
          state: 'attention',
          text: 'The index belongs to a database that is not connected',
          detail: `${setup?.database.kind === 'none' ? `No database is connected, and the index is in one as "${look.repoId}".` : `The connected database has no "${look.repoId}".`} ${
            to?.cloud ? 'Someone deleted it there. Index again publishes this project to it again.' : setup?.database.kind === 'local' ? 'Index again puts this project in it.' : 'Index again makes an index on this computer only; nothing is published.'
          }`,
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
        const local = hasLocalIndex(project.path);
        if (look.kind === 'indexed' && look.reads && setup?.database.kind === 'shared') {
          const bound = await committedRepoId(project.path);
          const again = await canPublish(project);
          return {
            state: 'ok',
            text: `Shared: agents read it from ${setup.database.cloud ? 'Cloud Spanner' : 'the shared database'}`,
            detail: [
              `It is published there as "${look.reads}"${again ? ', by oIDE on this computer before' : ''}. oIDE does not index or sync it.`,
              bound ? '' : 'It has no spannercg.json with that repoId, so agents have to pass the name as repo; they find it with spannercg_list_repos.',
              ...(await facts(project, entry, syncedAt)),
            ].filter(Boolean).join('\n'),
            actions: [index('Index on this computer'), ...(again ? [PUBLISH_ACTION] : [])],
          };
        }
        const inDatabase = to && to.repoId && published?.has(to.repoId) ? to.repoId : undefined;
        // Agents of this project read the local index, which is right: a note, not an error.
        const refused = local && sync?.into === LOCAL_ONLY ? sync.refused : undefined;
        const tooLarge = refused !== undefined && TOO_LARGE.test(refused);
        const lines = [
          refused
            ? `Agents in this project have the newest index. Only the copy in the database on this computer, for questions from other projects, is older: ${refused}\n${tooLarge ? 'Rebuild the index to update that copy too.' : 'oIDE tries again by itself.'}`
            : '',
          entry?.at ? '' : `oIDE did not make this index${auto && local ? ', but keeps it up to date.' : ' and leaves it as it is.'}`,
          look.kind === 'unpublished' ? 'It is not in the database: publishing it was cancelled.' : (to?.cloud || entry?.repoId) && inDatabase ? `In the database as "${inDatabase}".` : '',
          ...(await facts(project, entry, syncedAt)),
          json ? 'spannercg wrote a new spannercg.json in the main checkout. oIDE does not commit it: that is up to you.' : '',
        ];
        // The database has an older index than the project's folder, and is not there to get the new one.
        if (auto && sync?.into === LOCAL_ONLY && ((sync.unreached && !sync.refused) || (!setup && (entry?.repoId ?? (await committedRepoId(project.path)))))) {
          return {
            state: 'attention',
            text: `Up to date on this computer; ${to?.cloud ? 'Cloud Spanner cannot be reached' : 'the database is not running'}`,
            detail: `Agents in this project get the index of ${when(sync.at ?? Date.now())}. The database gets it too once it ${to?.cloud ? 'can be reached' : 'runs'}.${setup ? '' : ' The status of spannercg itself says why it does not.'}`,
          };
        }
        if (entry?.partial) {
          return {
            state: 'attention',
            text: 'The last rebuild did not finish',
            detail: ['The index may lack files until the next sync.', ...lines.filter(Boolean)].join('\n'),
            actions: [{ command: SYNC, title: 'Sync now' }],
          };
        }
        const at = indexedAt(project, entry);
        if (local && !auto) lines.push('Automatic sync is off (spannercg.autoSync), so changes since then are missing.');
        // Since a start: before the first sync nobody knows whether the code changed meanwhile.
        const upToDate = auto && sync?.into && (entry ? entry.syncedAt : sync.at);
        return {
          state: 'ok',
          text: `${upToDate ? `Up to date, last sync ${when(upToDate)}` : at ? `Indexed ${when(at)}` : 'Indexed'}${json ? '; spannercg.json is new' : ''}`,
          detail: lines.filter(Boolean).join('\n') || "New agents in this project get spannercg's answers.",
          ...(refused ? { actions: [tooLarge ? { command: REBUILD, title: 'Rebuild index…' } : { command: SYNC, title: 'Retry' }] } : look.kind === 'unpublished' ? { actions: [index('Index again')] } : !local && setup ? { actions: [index('Index on this computer')] } : (await canPublish(project)) ? { actions: [PUBLISH_ACTION] } : {}),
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
    let entry = (await remembered())[project.path];
    const bound = await committedRepoId(project.path);
    const local = hasLocalIndex(project.path);
    const to = await destination(project);
    const reads = local || !setup ? undefined : bound ? (published?.has(bound) ? bound : undefined) : to ? undefined : await publishedByOthers(project);
    if (entry?.removed) {
      if (local) {
        // The person made a new one in a terminal.
        await remember(project, undefined);
        entry = undefined;
      } else if (!reads) return { kind: 'removed' };
    } else if (entry && !entry.at) return entry.cancelled ? { kind: 'cancelled' } : { kind: 'missing', begun: true };
    const byUs = entry !== undefined;
    if (!local && !bound) return reads ? { kind: 'indexed', byUs, reads } : { kind: 'missing', begun: false };
    if (to?.cloud && to.repoId && published && !published.has(to.repoId)) return to.cloud.consent.done ? { kind: 'elsewhere', repoId: to.repoId } : { kind: 'unpublished' };
    // Made for this computer only, which is all there is to have without a database of its own.
    if (byUs && local && setup?.database.kind !== 'local') return { kind: 'indexed', byUs };
    const repoId = bound ?? entry?.repoId;
    if (repoId && (published ? !published.has(repoId) : !local && setup?.database.kind === 'none')) return { kind: 'elsewhere', repoId };
    return byUs && !entry.repoId && !bound && setup?.database.kind === 'local' ? { kind: 'unpublished' } : { kind: 'indexed', byUs, ...(reads ? { reads } : {}) };
  }

  /** The ids in a database; undefined: they could not be read. @param {Setup} from @returns {Promise<Set<string> | undefined>} */
  async function readPublished(from) {
    if (from.database.kind === 'none') return undefined;
    const r = await runner.run(from.program, ['repos', '--json'], { env: targetEnv(from.database) });
    lastRead = r.ok ? '' : errorText(r.stderr, r.stdout, r.message);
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

  /**
   * Where a sync should publish to; undefined: the local index alone.
   * @param {ProjectInfo} project @param {Look} look
   */
  async function syncedTo(project, look) {
    const to = look.kind === 'indexed' ? await destination(project) : undefined;
    return to?.repoId ? { ...to, repoId: to.repoId } : undefined;
  }

  /** Tell which projects the connected database does not have. */
  async function tellMissing() {
    if (!opts.onMissing || (setup && setup.database.kind !== 'none' && !published)) return;
    const names = [];
    for (const project of setup && setup.database.kind !== 'none' ? await current() : []) {
      if (!project.trusted || (await remembered())[project.path]?.removed) continue;
      const id = (await committedRepoId(project.path)) ?? (await destination(project))?.repoId ?? (await publishedByOthers(project));
      if (!id || !published?.has(id)) names.push(project.name);
    }
    opts.onMissing(names);
  }

  /** @param {ProjectInfo} project @param {Look} look @param {boolean} auto */
  async function needsSync(project, look, auto) {
    // Without an index of its own a project only reads what someone else publishes.
    if (!project.trusted) return false;
    const entry = (await remembered())[project.path];
    if (!hasLocalIndex(project.path) || (entry && !entry.at)) {
      schedule.idle(project.id);
      return false;
    }
    const sync = schedule.of(project.id);
    if (sync.held) return false;
    if (!auto && !sync.asked) {
      schedule.skip(project.id);
      return false;
    }
    if (sync.due) return setup !== undefined || program !== undefined;
    if (!setup || sync.fails || sync.unreached) return false;
    // Once after a start, and once the database is back.
    if (!sync.into) return !sync.waits;
    const to = await syncedTo(project, look);
    return to !== undefined && sync.into !== to.address;
  }

  /** Nothing is left of what the person asks for with Set up or Index. @param {ProjectInfo} project @param {Look} found */
  const isDone = (project, found) => found.kind === 'indexed' && hasLocalIndex(project.path);

  /** Queue what has to be indexed or synced, and show how each project is. */
  async function check() {
    // Off only when the person said so.
    const auto = (await ctx.settings.get(AUTO_SYNC).catch(() => undefined)) !== false;
    for (const project of await current()) {
      if (disposed) return;
      if (queue.has(project.id)) {
        await setMenu(project, 'busy');
        continue;
      }
      const next = asked.get(project.id);
      if (next) {
        await setMenu(project, 'busy');
        await show(project, { state: 'working', text: next.kind === 'rebuild' ? 'Waiting to be rebuilt' : 'Waiting to be removed', detail: 'oIDE runs spannercg for one project at a time.', actions: [CANCEL_ACTION] });
        // It may be cancelled, or the project gone, by now.
        if (projects?.includes(project) && asked.get(project.id) === next) {
          asked.delete(project.id);
          queue.add(project.id, (signal) => (next.kind === 'rebuild' ? rebuildJob : removeJob)(project, next.plan, signal), { kind: next.kind, first: true });
        }
        continue;
      }
      const found = await look(project);
      // It may be gone, or not trusted any more, by now.
      if (!projects?.includes(project) || queue.has(project.id)) continue;
      const broken = failed.has(project.id);
      const entry = (await remembered())[project.path];
      const byItself = setup && (setup.database.kind !== 'shared' || (await destination(project))) && (found.kind === 'missing' || (found.kind === 'unpublished' && !entry?.cancelled));
      if (!broken && setup && found.kind !== 'untrusted' && (byItself || (wanted.has(project.id) && !isDone(project, found)))) {
        await setMenu(project, 'busy');
        // Shown before it is queued, so that it does not come after what the job shows.
        await show(project, { state: 'working', text: 'Waiting to be indexed', detail: 'oIDE indexes one project at a time.', actions: [CANCEL_ACTION] });
        if (setup && projects?.includes(project) && !asked.has(project.id)) queue.add(project.id, (signal) => indexJob(project, signal));
        continue;
      }
      if (isDone(project, found)) wanted.delete(project.id);
      const sync = await needsSync(project, found, auto);
      await setMenu(project, sync ? 'busy' : menuState(project, found));
      if (!broken) await show(project, await statusOf(project, found, auto));
      if (sync && projects?.includes(project) && !asked.has(project.id)) queue.add(project.id, (signal) => syncJob(project, signal), { kind: 'sync', first: schedule.of(project.id).asked });
    }
    await tellMissing();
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
   * Take a project's graph out of a database on this computer. Throws with spannercg's own words.
   * @param {ProjectInfo} project @param {Setup} use @param {string} repoId @param {string} text what the status says meanwhile @param {AbortSignal} signal
   */
  async function dropGraph(project, use, repoId, text, signal) {
    for (let waits = LAST_RUN_WAITS; ; ) {
      const r = await runner.run(use.program, ['drop-repo', repoId, '--yes'], { cwd: project.path, timeout: 10 * 60_000, signal, env: targetEnv(use.database) });
      if (r.ok || signal.aborted) return;
      if (waits-- <= 0 || !ACTIVE.test(`${r.stderr}\n${r.stdout}`)) throw new Error(errorText(r.stderr, r.stdout, r.message));
      await lastRunToEnd(project, text, signal);
      if (signal.aborted) return;
    }
  }

  /** @param {ProjectInfo} project @param {string} text @param {AbortSignal} signal */
  async function lastRunToEnd(project, text, signal) {
    await show(project, { state: 'working', text, detail: 'Waiting for spannercg to give up on an earlier run that was cut short. This takes up to two minutes.', actions: [CANCEL_ACTION] });
    await sleep(opts.lastRunWaitMs ?? LAST_RUN_WAIT_MS, signal);
  }

  /**
   * `spannercg index`, to its end. Throws with spannercg's own words. 'there': the graph was in Cloud Spanner already, where oIDE deletes
   * nothing; a sync brings it up to date.
   * @param {ProjectInfo} project
   * @param {Setup} use
   * @param {{ args: readonly string[], repoId: string | undefined, own: boolean, text?: string }} how `own`: oIDE chose the id, so what is published under it is oIDE's
   * @param {AbortSignal} signal
   * @returns {Promise<'there' | undefined>}
   */
  async function runIndex(project, use, { args, repoId, own, text = 'Indexing…' }, signal) {
    // An empty id keeps it on this computer, also with a repoId in spannercg.json: nothing is published by accident.
    const more = { ...(repoId ? targetEnv(use.database) : {}), SPANNERCG_REGISTRY_REPO_ID: repoId ?? '' };
    let waits = LAST_RUN_WAITS;
    for (let dropped = false; ; ) {
      const r = await runner.run(use.program, args, { cwd: project.path, timeout: INDEX_TIMEOUT_MS, signal, env: more });
      if (r.ok || signal.aborted) return undefined;
      const said = `${r.stderr}\n${r.stdout}`;
      if (repoId && waits-- > 0 && ACTIVE.test(said)) {
        await lastRunToEnd(project, text, signal);
        if (signal.aborted) return undefined;
      } else if (repoId && use.database.kind === 'shared' && ALREADY.test(said)) {
        return 'there';
      } else if (repoId && own && !dropped && ALREADY.test(said)) {
        // Published, but oIDE did not see it end. spannercg rebuilds only after this.
        dropped = true;
        await dropGraph(project, use, repoId, text, signal);
        if (signal.aborted) return undefined;
      } else throw new Error(errorText(r.stderr, r.stdout, r.message));
    }
  }

  /** Whether a project arrived in the database; throws when it did not. @param {Setup} use @param {string} repoId */
  async function confirmPublished(use, repoId) {
    const now = await readPublished(use);
    if (!now) throw new Error('spannercg finished, but whether the project is in the database could not be confirmed.');
    if (setup === use) published = now;
    if (!now.has(repoId)) throw new Error('spannercg finished, but the project is not in the database.');
  }

  /** @param {ProjectInfo} project @param {AbortSignal} signal */
  async function indexJob(project, signal) {
    const use = setup;
    if (!use) return;
    const before = (await remembered())[project.path];
    const hadLocal = hasLocalIndex(project.path);
    const jsonBefore = await readJson(project.path);
    const bound = await committedRepoId(project.path);
    // A graph that is there already under the repo's own id is not oIDE's to replace: then an index on this computer only.
    const taken = bound !== undefined && !hadLocal && published?.has(bound) === true && before?.repoId !== bound;
    const to = await destination(project);
    const repoId = to?.cloud ? to.repoId : to && !taken ? (bound ?? repoIdFor(project)) : undefined;
    // A finished local index is good in any database, so only the publishing is left.
    const publishOnly = repoId !== undefined && hadLocal && (!before || before.at !== undefined);
    /** The local index is whole; what can still go wrong is the publishing. */
    let finished = false;
    /** The graph was in Cloud Spanner before this run, and it is oIDE's. */
    let wasThere = false;
    const synced = schedule.of(project.id).into;
    /** @type {ReturnType<typeof schedule.begin> | undefined} */
    let sync;
    try {
      // The database can have changed since `use` was read, and `to` with it.
      if (setup !== use) return;
      if (to && opts.isConnected && !(await opts.isConnected(to.db))) {
        // Not again with what is no longer true: `ready` tells what is.
        if (setup === use) setup = undefined;
        return;
      }
      if (to?.cloud && repoId) {
        const now = await readPublished(use);
        if (!now) throw new Error(lastRead || 'Cloud Spanner could not be read.');
        if (setup === use) published = now;
        if (await isTheirs(project, to.cloud.target, now)) return;
        wasThere = now.has(repoId);
      }
      if (!statSync(project.path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The project's folder is not there: ${project.path}`);
      await show(project, { state: 'working', text: to?.cloud ? 'Indexing and publishing…' : 'Indexing…', detail: 'This can take a few minutes for a large project. Agents can work meanwhile.', actions: [CANCEL_ACTION] });
      // First, so that an index cut short by the end of oIDE is not taken for a finished one.
      if (signal.aborted) return;
      if (!publishOnly) {
        await remember(project, {});
        // It takes in every change until now.
        sync = schedule.begin(project.id);
      }
      await hideFromGit(project.path).catch((err) => ctx.log.debug('.spannercg/ is not in .git/info/exclude:', err));
      if (to?.cloud && !signal.aborted) await consents.set(project.id, to.cloud.target, { ...to.cloud.consent, begun: true });
      const there = await runIndex(project, use, { args: publishOnly ? PUBLISH_ARGS : INDEX_ARGS, repoId, own: !bound }, signal);
      if (there && !wasThere && to?.cloud && repoId) {
        // It appeared since the look just before: a teammate was faster.
        published = new Set([...(published ?? []), repoId]);
        await isTheirs(project, to.cloud.target, published, true);
        return;
      }
      // spannercg refused before it made anything, so the index on this computer is still to come. A sync then sends what changed.
      if (there && !publishOnly && !signal.aborted) await runIndex(project, use, { args: INDEX_ARGS, repoId: undefined, own: false }, signal);
      // Exit code 0 means little (ADR 0065, section 5).
      if (!signal.aborted) {
        if (!hasLocalIndex(project.path)) throw new Error('spannercg finished, but left no index in the project.');
        const json = await readJson(project.path);
        const wroteJson = (jsonBefore === undefined && json !== undefined) || before?.wroteJson;
        /** @type {Entry} */
        const entry = { ...(publishOnly && before?.at ? { at: before.at, ...(before.syncedAt ? { syncedAt: before.syncedAt } : {}) } : { at: new Date().toISOString() }), ...(wroteJson ? { wroteJson } : {}), ...(use.database.kind !== 'local' && before?.repoId ? { repoId: before.repoId } : {}) };
        finished = true;
        sync?.done(LOCAL_ONLY);
        // Without the id until it is confirmed; with another database, still what the one on this computer has. An index that oIDE did not make becomes its own only then.
        if (!publishOnly || before) await remember(project, entry);
        if (to && repoId) {
          await confirmPublished(use, repoId);
          if (signal.aborted) return;
          if (to.cloud) await consents.set(project.id, to.cloud.target, { ...to.cloud.consent, begun: true, done: new Date().toISOString() });
          else await remember(project, { ...entry, repoId });
          // Publishing alone leaves the local index as it was, so what that still lacks is synced.
          if ((sync || synced) && !there) schedule.of(project.id).into = to.address;
        }
      }
      if (signal.aborted) {
        if (disposed) return;
        if (to?.cloud && !finished) await afterCutShort(project, use, to.cloud.target);
        // Not left for agents to read; one that was there before is spannercg's to repair.
        if (!hadLocal && !finished) await rm(path.join(project.path, '.spannercg'), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        return;
      }
      wanted.delete(project.id);
      troubles.delete(project.id);
    } catch (err) {
      if (disposed || signal.aborted) return;
      const why = /** @type {Error} */ (err).message;
      ctx.log.warn(`indexing a project failed: ${why}`);
      const p = to?.cloud && explain(why, to.cloud.target, 'publish');
      if (to?.cloud && (await afterCutShort(project, use, to.cloud.target, !wasThere && p !== undefined && ['permission', 'api', 'instance', 'registry'].includes(p.kind)))) return;
      failed.add(project.id);
      await show(project, { state: 'error', text: p ? p.text : to?.cloud ? 'Publishing to Cloud Spanner failed' : 'Indexing failed', detail: p ? `${p.detail}\n${why}` : why, actions: [...signInFor(why), index('Retry')] });
    } finally {
      // Once this job has left the queue.
      if (!disposed) setImmediate(() => void refresh());
    }
  }

  /**
   * A publish ended early: see whether anything of it arrived. An unread list changes nothing; the next one that is read does.
   * @param {ProjectInfo} project @param {Setup} use @param {CloudTarget} target @param {boolean} [nothingSent]
   * @returns {Promise<boolean>} a teammate published it meanwhile, so this project reads it
   */
  async function afterCutShort(project, use, target, nothingSent = false) {
    const now = await readPublished(use);
    if (!now) {
      if (nothingSent) await consents.set(project.id, target, { .../** @type {Consent} */ (await consents.of(project.id, target)), begun: false });
      return false;
    }
    if (setup === use) published = now;
    return isTheirs(project, target, now, nothingSent);
  }

  /** The CLI, with a database if there is one that runs. @returns {Setup | undefined} */
  const usable = () => setup ?? (program ? { program, database: { kind: 'none' } } : undefined);

  // ---- rebuild and remove, which the person said yes to

  /**
   * What a rebuild or a removal of this project would touch now.
   * @param {ProjectInfo} project
   * @returns {Promise<Plan | { problem: string }>} `problem`: why it cannot be done now
   */
  async function planOf(project) {
    const use = usable();
    if (!use) return { problem: noCli ? NO_CLI : 'oIDE is still looking for spannercg. Try again in a moment.' };
    const all = await remembered();
    const known = (await committedRepoId(project.path)) ?? all[project.path]?.repoId;
    // Its graph would be left behind, or the shared one be meant: which, nobody can tell now.
    if (!setup && known) return { problem: "spannercg's database is not ready, and this project may be in it. Start it first: see Settings › Extensions › spannercg." };
    const bound = await committedRepoId(project.path);
    const has = bound && setup ? (published ?? (await readPublished(setup))) : undefined;
    const reads = bound && has?.has(bound) ? { reads: bound } : {};
    if (use.database.kind === 'shared') {
      const to = await destination(project);
      return to?.repoId && to.cloud?.consent.begun ? { kept: 'cloud', ...(published?.has(to.repoId) ? { reads: to.repoId } : {}) } : { kept: 'shared', ...reads };
    }
    if (use.database.kind !== 'local') return {};
    if (known) {
      // The id can come from the repo's own spannercg.json, which may name any graph: only what oIDE published for this project is its to delete.
      if (known !== all[project.path]?.repoId && known !== repoIdFor(project)) return { kept: 'theirs', ...reads };
      if (!REPO_ID.test(known)) return { problem: 'spannercg.json has a repoId with characters that oIDE does not pass on.' };
      const others = [...new Set([...Object.keys(all), ...(await current()).map((p) => p.path)])].filter((p) => p !== project.path);
      for (const other of others) if (((await committedRepoId(other)) ?? all[other]?.repoId) === known) return { kept: 'others', ...reads };
    }
    return { target: { repoId: known ?? repoIdFor(project), endpoint: use.database.endpoint } };
  }

  /** The CLI and database for a job, if they are still what the person said yes to; throws otherwise. @param {ProjectInfo} project @param {Plan} plan */
  async function asPlanned(project, plan) {
    const use = setup;
    if (use?.database.kind === 'local' && opts.isConnected && !(await opts.isConnected(use.database)) && setup === use) setup = undefined;
    const now = await planOf(project);
    if ('problem' in now) throw new Error(now.problem);
    const same = now.kept === plan.kept && now.target?.repoId === plan.target?.repoId && now.target?.endpoint === plan.target?.endpoint;
    const ready = usable();
    if (!same || !ready) throw new Error("spannercg's database changed after you were asked. Nothing was changed; choose it again.");
    return ready;
  }

  /** Drop the project's graph, if the database has it. @param {ProjectInfo} project @param {Setup} use @param {Plan} plan @param {string} text @param {AbortSignal} signal */
  async function dropPlanned(project, use, { target }, text, signal) {
    if (!target) return;
    const now = await readPublished(use);
    if (!now) throw new Error("spannercg's database could not be read. Nothing was changed.");
    // Dropping an id that it does not have would make an empty database (ADR 0065, section 5).
    if (signal.aborted || !now.has(target.repoId)) return;
    await dropGraph(project, use, target.repoId, text, signal);
    if (signal.aborted) return;
    now.delete(target.repoId);
    if (setup === use) published = now;
    const entry = (await remembered())[project.path];
    if (!entry) return;
    // Until it is published again; not by itself, should this job not get that far.
    const { repoId: _, ...rest } = entry;
    await remember(project, { ...rest, cancelled: true });
  }

  /** @param {ProjectInfo} project @param {'rebuild' | 'remove'} kind @param {unknown} err */
  function askedFailed(project, kind, err) {
    const why = /** @type {Error} */ (err).message;
    ctx.log.warn(`${kind} of a project's index failed: ${why}`);
    // `statusOf` shows it at the look that follows, with what is true then.
    troubles.set(project.id, { kind, why, at: Date.now(), over: false });
  }

  /**
   * Makes the whole index again and publishes it again. The project keeps its older index when it fails.
   * @param {ProjectInfo} project @param {Plan} plan @param {AbortSignal} signal
   */
  async function rebuildJob(project, plan, signal) {
    const text = 'Rebuilding the index…';
    /** @type {ReturnType<typeof schedule.begin> | undefined} */
    let sync;
    try {
      const use = await asPlanned(project, plan);
      await show(project, { state: 'working', text, detail: 'This can take a few minutes for a large project. Agents may get no answers, or incomplete ones, from spannercg meanwhile.', actions: [CANCEL_ACTION] });
      if (signal.aborted) return;
      await dropPlanned(project, use, plan, text, signal);
      if (signal.aborted) return;
      await stopDaemon(project.path, env);
      const { cancelled: _, ...before } = (await remembered())[project.path] ?? {};
      const at = new Date().toISOString();
      await remember(project, { ...before, at: before.at ?? at, ...(plan.target ? { cancelled: true } : {}), partial: true });
      sync = schedule.begin(project.id);
      const repoId = plan.target?.repoId;
      await runIndex(project, use, { args: INDEX_ARGS, repoId, own: false, text }, signal);
      if (signal.aborted) return;
      if (!hasLocalIndex(project.path)) throw new Error('spannercg finished, but left no index in the project.');
      sync.done(LOCAL_ONLY);
      sync = undefined;
      /** @type {Entry} */
      const entry = { at: new Date().toISOString(), ...(before.wroteJson ? { wroteJson: true } : {}), ...(!plan.target && before.repoId ? { repoId: before.repoId } : {}) };
      await remember(project, entry);
      if (plan.target && repoId) {
        await confirmPublished(use, repoId);
        await remember(project, { ...entry, repoId });
        schedule.of(project.id).into = plan.target.endpoint;
      }
    } catch (err) {
      if (!disposed && !signal.aborted) askedFailed(project, 'rebuild', err);
    } finally {
      // What it did not finish, the next sync makes up for; not at once, or the person would not see the error.
      sync?.later();
      if (!disposed) setImmediate(() => void refresh());
    }
  }

  /**
   * Takes the project's index away, and nothing else: its graph in a database on this computer, and its `.spannercg/`.
   * @param {ProjectInfo} project @param {Plan} plan @param {AbortSignal} signal
   */
  async function removeJob(project, plan, signal) {
    const text = 'Removing the index…';
    try {
      const use = await asPlanned(project, plan);
      await show(project, { state: 'working', text, detail: '', actions: [CANCEL_ACTION] });
      if (signal.aborted) return;
      await dropPlanned(project, use, plan, text, signal);
      if (signal.aborted) return;
      if (hasLocalIndex(project.path)) {
        await stopDaemon(project.path, env);
        // An empty id keeps it to this computer, see runIndex.
        const r = await runner.run(use.program, UNINIT_ARGS, { cwd: project.path, timeout: 5 * 60_000, signal, env: { SPANNERCG_REGISTRY_REPO_ID: '' } });
        if (signal.aborted) return;
        if (!r.ok) throw new Error(errorText(r.stderr, r.stdout, r.message));
        if (hasLocalIndex(project.path)) throw new Error('spannercg finished, but .spannercg is still in the project.');
      }
      await remember(project, { removed: true });
      await consents.withdraw(project.id);
      schedule.drop(project.id);
    } catch (err) {
      if (!disposed && !signal.aborted) askedFailed(project, 'remove', err);
    } finally {
      if (!disposed) setImmediate(() => void refresh());
    }
  }

  /**
   * `spannercg sync`: brings the local index up to date and, where the project is published, a database on this computer. The old index
   * stays when it fails.
   * @param {ProjectInfo} project @param {AbortSignal} signal
   */
  async function syncJob(project, signal) {
    // The local index needs no database.
    const use = usable();
    if (!use) return;
    const { asked, error } = schedule.of(project.id);
    const run = schedule.begin(project.id);
    try {
      const to = setup === use ? await syncedTo(project, await look(project)) : undefined;
      let known = false;
      if (to && opts.isConnected && !(await opts.isConnected(to.db))) {
        if (setup === use) setup = undefined;
        return run.undo();
      }
      if (signal.aborted) return run.undo();
      // Tries by itself after a failure stay quiet, or each one would show its error as a new one.
      if ((asked || !error) && !failed.has(project.id)) await show(project, { state: 'working', text: 'Syncing…', detail: 'Bringing the index up to date with the changed files. Agents can work meanwhile.' });
      let unread = false;
      /** Why Cloud Spanner did not get it, when waiting does not help. */
      let problem = '';
      if (to) {
        // Read anew for Cloud Spanner: `sync` stops with an error when it cannot be reached, and may not get to the local index then.
        const now = (setup === use && !to.cloud ? published : undefined) ?? (await readPublished(use));
        if (setup === use && (now || !to.cloud)) published = now;
        // Deleted there and published by a teammate since: then only the local index is synced.
        if (now && to.cloud && (await isTheirs(project, to.cloud.target, now))) return run.undo();
        unread = !now;
        // Only what the database has already: a sync by itself never publishes a new project.
        known = now?.has(to.repoId) === true;
        if (unread && to.cloud && !isOffline(lastRead)) problem = lastRead;
      }
      // An empty id keeps it on this computer, see runIndex.
      const r = await runner.run(use.program, SYNC_ARGS, { cwd: project.path, timeout: SYNC_TIMEOUT_MS, signal, env: { ...(to && known ? targetEnv(to.db) : {}), SPANNERCG_REGISTRY_REPO_ID: to && known ? to.repoId : '' } });
      if (signal.aborted) return run.undo();
      if (!r.ok) throw new Error(errorText(r.stderr, r.stdout, r.message));
      const said = `${r.stdout}\n${r.stderr}`;
      // Exit code 0 also when the database did not get it (ADR 0065, section 5).
      const refused = known && /^.*Could not update the remote.*$/m.exec(said)?.[0];
      if (refused && !(to?.cloud ? isOffline(refused) : /ECONNREFUSED|Could not connect|unreachable/i.test(refused))) problem = errorText(refused, '', '');
      if (problem && to?.cloud) {
        const p = explain(problem, to.cloud.target, 'publish');
        throw new Error(p ? `${p.text}. ${p.detail}\n${problem}` : problem);
      }
      // The run itself worked, so the index that agents read is right (`statusOf`).
      if (problem) ctx.log.warn(`the local database did not take a sync: ${problem}`);
      if (known && !refused && !/Remote codebase knowledge(:| is already)/.test(said)) throw new Error('spannercg finished, but did not say that the database is up to date.');
      if (refused || unread) run.unreached(problem || undefined);
      else run.done(to && known ? to.address : LOCAL_ONLY);
      const trouble = troubles.get(project.id);
      if (trouble) trouble.over = true;
      const { at } = schedule.of(project.id);
      const entry = (await remembered())[project.path];
      if (entry?.at && at) {
        const { partial: _, ...rest } = entry;
        await remember(project, { ...rest, syncedAt: at });
      }
    } catch (err) {
      if (disposed || signal.aborted) return;
      const why = /** @type {Error} */ (err).message;
      ctx.log.warn(`syncing a project failed: ${why}`);
      const last = indexedAt(project, (await remembered())[project.path]);
      run.failed(why, last ? Date.parse(last) : Date.now());
    } finally {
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
      schedule.drop(p.id);
      failed.delete(p.id);
      wanted.delete(p.id);
      asked.delete(p.id);
      troubles.delete(p.id);
      ids.delete(p.path);
    }
    return refresh();
  }

  /** @param {string} projectId @returns {Promise<{ project: ProjectInfo, target: CloudTarget, repoId: string } | { problem: string }>} */
  async function publishable(projectId) {
    const project = await find(projectId);
    if (!project?.trusted) return { problem: 'Trust the project first.' };
    const db = setup?.database;
    if (db?.kind !== 'shared' || !db.cloud) return { problem: 'spannercg is not connected to Cloud Spanner.' };
    if (!published) return { problem: 'Cloud Spanner could not be read: see the status of spannercg itself.' };
    if (opts.isConnected && !(await opts.isConnected(db))) return { problem: 'spannercg was connected to something else. Try again in a moment.' };
    if (!(await canPublish(project))) return { problem: (await destination(project)) ? 'It is published from this computer already.' : 'Your team published it already, or its spannercg.json names a graph. oIDE only reads that.' };
    const before = await consents.of(projectId, db.cloud);
    return { project, target: db.cloud, repoId: before?.repoId ?? (await sharedIdsOf(project))?.ours ?? repoIdFor(project) };
  }

  /** @param {string} projectId */
  const find = async (projectId) => (await current()).find((p) => p.id === projectId);

  return {
    changed,
    refresh,
    /** Why nothing can run now; undefined: it can, or will once oIDE has found the CLI. */
    noCli: () => (noCli ? NO_CLI : undefined),
    /** The CLI that starts; undefined: there is none. @param {string | undefined} found */
    cli(found) {
      noCli = !found;
      program = found;
      return refresh();
    },
    /** Files changed in a project's main checkout. @param {import('@oide/extension-api').ProjectFilesChange} change */
    filesChanged({ projectId, paths }) {
      if (!disposed && matters(paths) && projects?.some((p) => p.id === projectId && p.trusted)) schedule.changed(projectId);
    },
    /** The person asks to bring the index up to date: Sync now, Retry. @param {string} projectId */
    async sync(projectId) {
      const project = await find(projectId);
      if (!project?.trusted || queue.has(projectId)) return;
      failed.delete(projectId);
      schedule.ask(projectId);
      return refresh();
    },
    /** What Rebuild and Remove would touch, to ask the person about. @param {ProjectInfo} project */
    plan: planOf,
    /**
     * The person said yes to a rebuild or a removal, and to what it touches. A removal ends the project's running job first.
     * @param {string} projectId @param {'rebuild' | 'remove'} kind @param {Plan} plan
     * @returns {Promise<boolean>} false: there is something else to do first
     */
    async start(projectId, kind, plan) {
      const project = await find(projectId);
      if (!project?.trusted || asked.has(projectId) || (kind === 'rebuild' && queue.has(projectId))) return false;
      failed.delete(projectId);
      wanted.delete(projectId);
      troubles.delete(projectId);
      asked.set(projectId, { kind, plan });
      // The job that ends looks at the projects again.
      queue.cancel(projectId);
      void refresh();
      return true;
    },
    /** The CLI and the database are ready, or (undefined) not any more. The running job goes on. @param {Setup | undefined} next */
    async ready(next) {
      setup = next;
      if (!next) {
        // A rebuild or a removal finds out for itself whether it can go on.
        for (const p of projects ?? []) if (!queue.isRunning(p.id) && ['index', 'sync'].includes(queue.kindOf(p.id) ?? '')) queue.cancel(p.id);
        return refresh();
      }
      failed.clear();
      for (const p of projects ?? []) schedule.hurry(p.id);
      // Another database may have other projects, and a remote may have changed.
      published = undefined;
      ids.clear();
      const now = await readPublished(next);
      if (setup !== next) return;
      const { database } = next;
      if (now && database.kind === 'shared' && database.cloud) for (const p of await current()) if (p.trusted && !queue.has(p.id)) await isTheirs(p, database.cloud, now);
      if (setup !== next) return;
      published = now;
      return refresh();
    },
    /** @param {string} projectId */
    async state(projectId) {
      const project = await find(projectId);
      if (!project) throw new Error('spannercg is not on for this project.');
      const found = await look(project);
      const { kind } = found;
      // A project that is indexed is in the queue for something else.
      return { project, reads: kind === 'indexed' && found.reads !== undefined, look: kind !== 'indexed' && queue.has(projectId) ? /** @type {const} */ ('queued') : kind, menu: menuState(project, found), local: hasLocalIndex(project.path) };
    },
    /**
     * What Publish would do, to ask the person about.
     * @param {string} projectId
     * @returns {Promise<{ project: ProjectInfo, target: CloudTarget, repoId: string } | { problem: string }>}
     */
    publishable,
    /**
     * The person said yes to publishing this project there. Undefined: it is under way.
     * @param {string} projectId @param {{ target: CloudTarget, repoId: string }} plan
     * @returns {Promise<string | undefined>} why not
     */
    async publish(projectId, plan) {
      const now = await publishable(projectId);
      if ('problem' in now) return now.problem;
      if (cloudAddress(now.target) !== cloudAddress(plan.target) || now.repoId !== plan.repoId) return "spannercg's database changed after you were asked. Choose it again.";
      const before = await consents.of(projectId, now.target);
      await consents.set(projectId, now.target, { repoId: now.repoId, at: new Date().toISOString(), ...(before?.begun ? { begun: true } : {}) });
      void this.request(projectId).catch((err) => ctx.log.error('spannercg projects:', err));
      return undefined;
    },
    /** The person asks for it: Set up spannercg, Retry, Index now, Index again. @param {string} projectId */
    async request(projectId) {
      const project = await find(projectId);
      if (!project) return;
      const entry = (await remembered())[project.path];
      if (entry?.removed) await remember(project, undefined);
      else if (entry?.cancelled) {
        const { cancelled: _, ...rest } = entry;
        await remember(project, rest);
      }
      failed.delete(projectId);
      wanted.add(projectId);
      // Also after a sync that runs right now.
      return refresh();
    },
    /** @param {string} projectId @returns {Promise<boolean>} whether there was something to cancel */
    async cancel(projectId) {
      const project = await find(projectId);
      if (!project) return false;
      const running = queue.isRunning(projectId);
      const kind = queue.kindOf(projectId) ?? asked.get(projectId)?.kind;
      const waited = wanted.delete(projectId);
      asked.delete(projectId);
      if (!kind && !waited) return false;
      if (kind === 'sync') schedule.hold(projectId);
      queue.cancel(projectId);
      if (kind === 'index' || waited) {
        // Publishing that never finished needs a new yes.
        const to = await destination(project);
        if (to?.cloud && !to.cloud.consent.done) await consents.set(projectId, to.cloud.target, { ...to.cloud.consent, withdrawn: true });
        const entry = (await remembered())[project.path];
        // Not again by itself, also after a restart. An index that oIDE did not make is not oIDE's to call unfinished.
        if (entry || !(await existingSetup(project.path))) await remember(project, { ...entry, cancelled: true });
      }
      if (!running) await refresh();
      return true;
    },
    /** The extension stops: end the running job. What it did not finish is done again next time. */
    dispose() {
      disposed = true;
      schedule.dispose();
      queue.cancelAll();
      runner.dispose();
    },
  };
}

/** Register the Index buttons and follow the projects and their files. Nothing is indexed until the setup is `ready`. @param {ExtensionContext} ctx @param {(db: LocalDatabase | SharedDatabase) => Promise<boolean>} isConnected @param {(names: string[]) => void} onMissing */
export function startProjects(ctx, isConnected, onMissing) {
  const projects = createProjects(ctx, { isConnected, onMissing });
  ctx.subscriptions.push(
    projects,
    // A button answers at once; what happens next shows as the project's status.
    ctx.commands.register(INDEX, (arg) => {
      const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
      if (typeof projectId === 'string') void projects.request(projectId).catch((err) => ctx.log.error('spannercg projects:', err));
    }),
    ctx.projects.onChange((list) => void projects.changed(list)),
    ctx.projects.onFilesChanged(projects.filesChanged),
  );
  void projects.refresh();
  return projects;
}
