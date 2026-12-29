import { afterEach, describe, expect, it } from 'vitest';
import { Events, type Settings, type SetupState, type SetupStep, type SetupUpdateInput } from '@oide/protocol';
import { defaultSettings, openDatabase, UiStateRepo, type Database } from '@oide/store';
import type { BrowserTab } from '../context.js';
import { registerSetupHandlers } from '../handlers/setup.js';
import { IpcRouter } from '../ipc/router.js';
import { profileUsedBefore, SETUP_KEY, SetupService } from './setup.js';
import { LAST_VERSION_KEY, WhatsNewService } from './whats-new.js';

const databases: Database[] = [];
afterEach(() => {
  for (const d of databases.splice(0)) d.close();
});

/** One profile on the real `ui_state` table. `start` is oIDE starting on it: the services in core.ts's order. */
function profile(used: { projects?: number; privacy?: Partial<Settings['privacy']>; lastVersion?: string; file?: boolean } = {}) {
  const db = openDatabase(':memory:');
  databases.push(db);
  const kv = new UiStateRepo(db).kv;
  if (used.lastVersion) kv.set(LAST_VERSION_KEY, used.lastVersion);
  const told: SetupState[] = [];
  const start = (platform: { openSetup?: SetupStep } = {}) => {
    /** Per window: closes it. */
    const close = new Map<number, () => void>();
    const usedBefore = () => profileUsedBefore({ projects: used.projects ?? 0, privacy: { ...defaultSettings().privacy, ...used.privacy } });
    const setup = new SetupService({ kv, usedBefore, changed: (s) => void told.push(Events['setup.changed'].parse(s)), log: { warn: () => {} } });
    const whatsNew = new WhatsNewService({ currentVersion: '1.0.0', changelog: '## 1.0.0 (2026-12-29)\n\n* new\n', kv, usedBefore });
    const router = new IpcRouter({ validateOutput: true, log: { debug: () => {}, warn: () => {}, error: () => {} } });
    registerSetupHandlers(
      router,
      { setup, openFiles: { waiting: async () => used.file ?? false }, platform },
      { windowOf: (id) => ({ id: undefined, emit: () => {}, onGone: (fn) => (close.set(id, fn), () => void close.delete(id)) }) as BrowserTab },
    );
    const run = async (command: string, input?: unknown, senderId = 1) => {
      const r = await router.dispatch({ command, input }, { senderId, frameUrl: 'file:///app/index.html' });
      if (!r.ok) throw new Error(`[${r.error.code}] ${r.error.message}`);
      return r.value;
    };
    return { run, whatsNew, get: async () => (await run('setup.get')) as SetupState, update: async (input: SetupUpdateInput) => (await run('setup.update', input)) as SetupState, claim: (senderId?: number, input = {}) => run('setup.claimOpen', input, senderId), close: (senderId: number) => close.get(senderId)?.() };
  };
  return { db, kv, used, told, start };
}

type App = ReturnType<ReturnType<typeof profile>['start']>;

describe('origin', () => {
  it('a new profile is fresh, shows setup in the status bar, and still never sees What\'s new', async () => {
    const app = profile().start();
    expect(await app.get()).toEqual({ answers: {}, visited: [], origin: 'fresh', opened: false, left: false, tabShown: true });
    expect(app.whatsNew.get()).toBeNull();
  });

  it.each([
    ['whats-new.last-version', { lastVersion: '0.9.0' }],
    ['a project', { projects: 1 }],
    ['an answered privacy question', { privacy: { consentAnswered: true } }],
    ['a privacy question that was closed', { privacy: { consentPromptsShown: 1 } }],
  ])('a profile with %s is existing, with nothing in the status bar', async (_what, used) => {
    expect(await profile(used).start().get()).toMatchObject({ origin: 'existing', tabShown: false });
  });

  it('stays the same on the next start, whatever happened since', async () => {
    const fresh = profile();
    fresh.start();
    fresh.used.projects = 2;
    expect(await fresh.start().get()).toMatchObject({ origin: 'fresh', tabShown: true });

    const existing = profile({ projects: 1 });
    existing.start();
    existing.used.projects = 0;
    existing.kv.delete(LAST_VERSION_KEY);
    expect((await existing.start().get()).origin).toBe('existing');
  });
});

describe('setup.claimOpen', () => {
  it('gives one of two windows that ask at once the claim, and none after a restart', async () => {
    const p = profile();
    const app = p.start();
    expect((await Promise.all([app.claim(1), app.claim(2)])).sort()).toEqual([false, true]);
    expect(p.told).toEqual([expect.objectContaining({ opened: true, left: false })]);
    expect(await app.claim(3)).toBe(false);
    expect(await app.get()).toMatchObject({ left: false });
    expect(await p.start().claim()).toBe(false);
  });

  it('is always false for an existing profile', async () => {
    const p = profile({ lastVersion: '0.9.0' });
    expect(await p.start().claim()).toBe(false);
    expect(await p.start().claim()).toBe(false);
    expect(p.told).toEqual([]);
  });

  it('waits for the first window that asks, but not once somebody works with the profile', async () => {
    const p = profile();
    p.start();
    expect(await p.start().claim()).toBe(true);

    const used = profile();
    used.start();
    used.used.projects = 1;
    expect(await used.start().claim()).toBe(false);
  });
});

describe('setup left without the person leaving it', () => {
  it.each([
    ['its page is loaded again', async (app: App) => expect(await app.claim(1)).toBe(false)],
    ['its window closes', async (app: App) => app.close(1)],
  ])('counts as left when %s, and not for another window', async (_what, gone) => {
    const app = profile().start();
    expect(await app.claim(1)).toBe(true);
    await app.claim(2);
    app.close(2);
    expect(await app.get()).toMatchObject({ opened: true, left: false });
    await gone(app);
    expect(await app.get()).toMatchObject({ opened: true, left: true, tabShown: true });
  });

  it.each([
    ['a file waits to be opened', { file: true }, {}],
    ['a notification opened the page', {}, { taken: true }],
  ])('%s: it opens nowhere, and waits in the status bar', async (_what, used, input) => {
    const app = profile(used).start();
    expect(await app.claim(1, input)).toBe(false);
    expect(await app.get()).toMatchObject({ opened: true, left: true, tabShown: true });
    expect(await app.claim(2)).toBe(false);
  });

  it('a profile marked as left (the e2e) never opens it, nor on the next start', async () => {
    const p = profile();
    const app = p.start();
    await app.update({ left: true });
    expect(await app.claim()).toBe(false);
    expect(await p.start().claim()).toBe(false);
  });

  it('leaves the claim alone when the e2e opens a step itself', async () => {
    const p = profile();
    expect(await p.start({ openSetup: 'voice' }).claim()).toBe(false);
    expect(await p.start().claim()).toBe(true);
  });
});

describe('what is kept', () => {
  it('drops a bad value and keeps the rest', async () => {
    const p = profile();
    p.kv.set(SETUP_KEY, {
      answers: { subs: ['codex', 'gemini', 'claude', 7], multi: 'yes', work: 'auto', land: 'teleport', care: 'plan', later: 1 },
      voice: 'sing',
      visited: ['agents', 'moon', 'how', 'how'],
      origin: 'fresh',
      opened: true,
      left: 'no',
      tabShown: false,
    });
    expect(await p.start().get()).toEqual({ answers: { subs: ['claude', 'codex'], work: 'auto', care: 'plan' }, visited: ['how', 'agents'], origin: 'fresh', opened: true, left: true, tabShown: false });
  });

  it.each([['a list', '[]'], ['bad answers', '{"answers":3,"visited":3}'], ['no JSON', '{']])('starts with %s in the database, and does not take the profile for a new one', async (_what, data) => {
    const p = profile({ lastVersion: '0.9.0' });
    p.kv.set(SETUP_KEY, {});
    p.db.db.prepare("UPDATE ui_state SET data = ? WHERE key = ?").run(data, SETUP_KEY);
    expect(await p.start().get()).toEqual({ answers: {}, visited: [], origin: 'existing', opened: false, left: false, tabShown: false });
  });

  it('opened but not left becomes left at the next start', async () => {
    const p = profile();
    const app = p.start();
    await app.claim();
    expect((await app.get()).left).toBe(false);
    expect(await p.start().get()).toMatchObject({ opened: true, left: true });
  });
});

describe('setup.update', () => {
  it('changes only what is given, tells every window once, and keeps it', async () => {
    const p = profile();
    const app = p.start();
    await app.update({ answers: { subs: ['codex'], work: 'many' }, voice: 'type', visited: ['voice'] });
    await app.update({ answers: { work: 'one', multi: false }, visited: ['how', 'voice'], left: true, tabShown: false });
    const want = { answers: { subs: ['codex'], work: 'one', multi: false }, voice: 'type', visited: ['how', 'voice'], origin: 'fresh', opened: false, left: true, tabShown: false };
    expect(p.told).toHaveLength(2);
    expect(p.told[1]).toEqual(want);
    // The same again is no change.
    await app.update({ answers: { work: 'one' }, visited: ['how'] });
    expect(p.told).toHaveLength(2);
    expect(await p.start().get()).toEqual(want);
    expect((await app.update({ voice: null })).voice).toBeUndefined();
  });

  it('refuses the origin, that setup opened, and answers it does not know', async () => {
    const app = profile().start();
    for (const input of [{ origin: 'existing' }, { opened: true }, { answers: { work: 'never' } }, { answers: { origin: 'fresh' } }, { visited: ['finish'] }]) {
      await expect(app.run('setup.update', input), JSON.stringify(input)).rejects.toThrow('[invalid_input]');
    }
    expect(await app.get()).toMatchObject({ answers: {}, origin: 'fresh', opened: false });
  });
});
