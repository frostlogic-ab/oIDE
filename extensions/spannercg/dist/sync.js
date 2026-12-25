// When a project's index has to be brought up to date (projects.js does it): after its files changed and went quiet, once
// after a start, and again after a failure, with longer and longer waits.

/** Quiet for this long, */
export const QUIET_MS = 30_000;
/** but no later than this after the first change. */
export const MAX_WAIT_MS = 5 * 60_000;
/** After the first, the second, and every later failure in a row. */
export const RETRY_MS = Object.freeze([60_000, 5 * 60_000, 30 * 60_000]);

/** The local index alone, as `Entry.into`. */
export const LOCAL_ONLY = 'local';

/**
 * @typedef {object} Entry
 * @property {number} [since] The first change that the index lacks.
 * @property {ReturnType<typeof setTimeout>} [timer]
 * @property {boolean} due A sync should run as soon as it can.
 * @property {boolean} asked The person asked for it.
 * @property {boolean} [held] The person cancelled it: not before the next change, or before they ask.
 * @property {boolean} [waits] The next sync waits for its time, although there was none since the start.
 * @property {string} [into] What the index reached since the start: LOCAL_ONLY, or the address of the database too.
 * @property {string} [at] When that was.
 * @property {number} fails Failures in a row.
 * @property {number} unreached Runs in a row that brought the local index up to date, but did not reach the database.
 * @property {string} [refused] Why the database did not take the last run, when it was there; the local index is right.
 * @property {{ since: number, why: string, at: number }} [error] Why the index is out of date, until a sync works. `at`: the last try.
 */

/**
 * Whether a change can matter to the index. spannercg writes `.spannercg/` on each sync, which must not start the next one.
 * @param {string[] | null} paths null: too many to list
 */
export function matters(paths) {
  return paths === null || paths.some((p) => !/(^|\/)\.spannercg(\/|$)/.test(p) && p !== 'spannercg.json');
}

/** @param {() => void} onDue something became due */
export function createSchedule(onDue) {
  /** By project id. @type {Map<string, Entry>} */
  const entries = new Map();

  /** @param {Entry} e @param {number} ms */
  function arm(e, ms) {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      e.timer = undefined;
      e.due = true;
      onDue();
    }, Math.max(0, ms));
  }

  /** Again by itself, later each time. @param {Entry} e @param {number} before how often it went wrong before */
  const retry = (e, before) => arm(e, RETRY_MS[Math.min(before, RETRY_MS.length - 1)] ?? 0);

  /** @param {Entry} e */
  function disarm(e) {
    clearTimeout(e.timer);
    e.timer = undefined;
    e.due = false;
  }

  return {
    /** What is known of a project. The first time, a sync is planned: code may have changed while nobody looked. @param {string} id */
    of(id) {
      let e = entries.get(id);
      if (!e) {
        e = { due: false, asked: false, fails: 0, unreached: 0 };
        entries.set(id, e);
        arm(e, QUIET_MS);
      }
      return e;
    },
    /** Files changed. @param {string} id */
    changed(id) {
      const e = this.of(id);
      const now = Date.now();
      // What was cancelled does not hurry the next one.
      if (e.held) Object.assign(e, { held: false, waits: true, since: undefined });
      e.since ??= now;
      // After a failure only the longer waits count.
      if (!e.due && !e.fails) arm(e, Math.min(QUIET_MS, e.since + MAX_WAIT_MS - now));
    },
    /** The person asks for a sync now. @param {string} id */
    ask(id) {
      const e = this.of(id);
      disarm(e);
      Object.assign(e, { due: true, asked: true, held: false, fails: 0, unreached: 0 });
    },
    /** The person cancelled a sync, one that waits or the running one: no retry either, but the next change plans one. @param {string} id */
    hold(id) {
      const e = this.of(id);
      disarm(e);
      Object.assign(e, { held: true, asked: false, fails: 0, unreached: 0 });
    },
    /** Do not wait any longer to try again. @param {string} id */
    hurry(id) {
      const e = entries.get(id);
      if (!e || !(e.fails || e.unreached)) return;
      disarm(e);
      Object.assign(e, { due: true, fails: 0, unreached: 0 });
    },
    /** There is no index to sync: a later change plans one again, in case there is an index by then. @param {string} id */
    idle(id) {
      const e = this.of(id);
      if (e.due) Object.assign(e, { due: false, asked: false, since: undefined });
    },
    /** Automatic sync is off: forget what was planned, and know that the index was not looked after. @param {string} id */
    skip(id) {
      const e = this.of(id);
      disarm(e);
      Object.assign(e, { fails: 0, unreached: 0, since: undefined, into: undefined });
    },
    /**
     * A run starts. A change from now on needs another one.
     * @param {string} id
     */
    begin(id) {
      const e = this.of(id);
      const { since, asked } = e;
      disarm(e);
      Object.assign(e, { since: undefined, asked: false, waits: false });
      // While runs fail, `changed` plans nothing, so a change during the one that works is planned here.
      const planned = () => {
        if (e.since !== undefined && !e.timer && !e.due) arm(e, QUIET_MS);
        return e.timer !== undefined || e.due;
      };
      return {
        /** @param {string} into */
        done(into) {
          Object.assign(e, { into, at: new Date().toISOString(), fails: 0, unreached: 0, refused: undefined, error: undefined });
          planned();
        },
        /** @param {string} why @param {number} last when the index was last known to be right */
        failed(why, last) {
          // The next try takes in what became due meanwhile, and has to wait like any other.
          e.due = false;
          e.since = since ?? e.since;
          e.error = { since: e.error?.since ?? since ?? last, why, at: Date.now() };
          retry(e, e.fails++);
        },
        /** The local index is right, but the database could not be reached, or did not take it. @param {string} [refused] why it did not */
        unreached(refused) {
          Object.assign(e, { into: LOCAL_ONLY, at: new Date().toISOString(), fails: 0, refused, error: undefined });
          // A change meanwhile has its own, shorter wait.
          if (!planned()) retry(e, e.unreached);
          e.unreached++;
        },
        /** Something else did not finish, which a sync makes up for: soon, but not at once. */
        later() {
          e.since = since ?? e.since;
          e.waits = true;
          if (!e.due) arm(e, QUIET_MS);
        },
        /** Cut short: as if it had not run. */
        undo() {
          e.since = since ?? e.since;
          if (e.held) return;
          e.asked ||= asked;
          e.due = true;
        },
      };
    },
    /** @param {string} id */
    drop(id) {
      const e = entries.get(id);
      if (e) disarm(e);
      entries.delete(id);
    },
    dispose() {
      for (const e of entries.values()) disarm(e);
      entries.clear();
    },
  };
}
