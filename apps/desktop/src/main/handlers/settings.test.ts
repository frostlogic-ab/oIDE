import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsPauseState } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import type { Services } from '../services/index.js';
import { registerSettingsHandlers } from './settings.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const at = (h: number, m = 0, day = 15) => new Date(2026, 10, day, h, m, 0, 0).getTime();
const MIN = 60_000;

/** The real settings handlers on a real store, through the router (so the input schema runs too). */
function setup() {
  const store = openStore(':memory:');
  const saved: number[] = [];
  store.settings.onChange((s) => void saved.push(s.agents.notifications.snoozedUntil));
  const router = new IpcRouter();
  registerSettingsHandlers(router, { store } as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
  const call = async (command: string, input?: unknown) => {
    const r = await router.dispatch({ command, input }, meta);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.value as NotificationsPauseState;
  };
  return { call, saved, pausedUntil: () => store.settings.get().agents.notifications.snoozedUntil };
}

describe('notifications.pause and notifications.resume', () => {
  beforeEach(() => void vi.useFakeTimers({ now: at(14), toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('pauses for 30 minutes, saved as the bell saves it, and answers the end in ms and as local time', async () => {
    const t = setup();
    const r = await t.call('notifications.pause', { minutes: 30 });
    expect(r).toEqual({ paused: true, until: at(14, 30), untilText: new Date(at(14, 30)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) });
    expect(t.pausedUntil()).toBe(at(14, 30));
    // The settings service told its listeners: every window's bell follows.
    expect(t.saved).toEqual([at(14, 30)]);
  });

  it('until tomorrow is the next day at 08:00 local time, and the text names the day', async () => {
    const t = setup();
    const r = await t.call('notifications.pause', { until: 'tomorrow' });
    expect(r).toMatchObject({ paused: true, until: at(8, 0, 16) });
    expect(t.pausedUntil()).toBe(at(8, 0, 16));
    expect(r.paused && r.untilText).toContain(new Date(at(8, 0, 16)).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
  });

  it('a second pause replaces the first, also with a shorter one', async () => {
    const t = setup();
    await t.call('notifications.pause', { until: 'tomorrow' });
    expect(await t.call('notifications.pause', { minutes: 5 })).toMatchObject({ paused: true, until: at(14) + 5 * MIN });
    expect(t.pausedUntil()).toBe(at(14, 5));
  });

  it('resume turns notifications on, also when they were on already', async () => {
    const t = setup();
    await t.call('notifications.pause', { minutes: 1440 });
    expect(await t.call('notifications.resume')).toEqual({ paused: false });
    expect(t.pausedUntil()).toBe(0);
    expect(await t.call('notifications.resume')).toEqual({ paused: false });
  });

  it('refuses any other length and saves nothing', async () => {
    const t = setup();
    for (const input of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 2000 }, { minutes: 4 }, { until: 'friday' }, { minutes: 30, until: 'tomorrow' }, {}, undefined]) {
      await expect(t.call('notifications.pause', input), JSON.stringify(input)).rejects.toThrow(/invalid_input: Invalid input for notifications\.pause: .*(5|1440|tomorrow|int)/);
    }
    expect(t.pausedUntil()).toBe(0);
    expect(t.saved).toEqual([]);
  });
});

describe('settings.saveProjectSetup', () => {
  let dir: string;
  let asked: ConfirmOptions[];
  const file = () => join(dir, '.oide', 'config.json');
  const read = () => JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;
  const write = (v: unknown) => {
    mkdirSync(join(dir, '.oide'), { recursive: true });
    writeFileSync(file(), typeof v === 'string' ? v : JSON.stringify(v));
  };
  /** The real handler and store on a project folder; `answer` is the person's in the native dialog. */
  function project(o: { trusted?: boolean; answer?: boolean | (() => boolean) } = {}) {
    const p = { id: 'p1', name: 'demo', path: dir, trusted: o.trusted ?? true };
    setConfirmOverride((opts) => {
      asked.push(opts);
      return typeof o.answer === 'function' ? o.answer() : (o.answer ?? true);
    });
    const router = new IpcRouter();
    const s = { store: openStore(':memory:'), projects: { get: () => p, require: () => p } } as unknown as Services;
    registerSettingsHandlers(router, s, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const save = async (setup: unknown) => {
      const r = await router.dispatch({ command: 'settings.saveProjectSetup', input: { projectId: 'p1', setup } }, meta);
      return r.ok ? 'ok' : `${r.error.code}: ${r.error.message}`;
    };
    return { p, save };
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oide-setup-'));
    asked = [];
  });
  afterEach(() => {
    setConfirmOverride(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it('sets, changes and clears it, and every other key stays as it was, also one this version does not know', async () => {
    const others = { $schema: './x.json', version: 1, installDependencies: false, humanPaths: ['infra/**'], designRules: { source: 'project_file', path: 'docs/style.md' }, fromANewerOide: { a: [1] } };
    write(others);
    const { save } = project();
    expect(await save('npm ci')).toBe('ok');
    expect(read()).toEqual({ ...others, setup: 'npm ci' });
    expect(await save('  npm ci && npm run build  ')).toBe('ok');
    expect(read()).toEqual({ ...others, setup: 'npm ci && npm run build' });
    expect(asked).toHaveLength(2);
    // Clearing, and saving what is there already, run nothing new: no question.
    expect(await save('npm ci && npm run build')).toBe('ok');
    expect(await save(null)).toBe('ok');
    expect(read()).toEqual(others);
    expect(asked).toHaveLength(2);
  });

  it('writes the file when the project has none', async () => {
    expect(await project().save('make deps')).toBe('ok');
    expect(read()).toEqual({ version: 1, setup: 'make deps' });
  });

  it('asks in a native dialog that shows the whole command, hidden characters as escapes; cancelling writes nothing', async () => {
    write({ version: 1, setup: 'npm ci' });
    const before = readFileSync(file(), 'utf8');
    const command = `npm ci && ${'x'.repeat(1900)} \u202e&& last`;
    expect(await project({ answer: false }).save(command)).toBe('forbidden: The setup command was not saved.');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.detail).toContain(command.replace('\u202e', '\\u{202e}'));
    expect(asked[0]!.message).toContain('demo');
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });

  it('an untrusted project cannot save or clear one, and is not asked', async () => {
    write({ version: 1, setup: 'npm ci' });
    const { save } = project({ trusted: false });
    expect(await save('make deps')).toMatch(/^forbidden: Trust this project/);
    expect(await save(null)).toMatch(/^forbidden/);
    expect(asked).toEqual([]);
    expect(read()).toEqual({ version: 1, setup: 'npm ci' });
  });

  it('looks again after the dialog: trust taken away or a file broken meanwhile is never written over', async () => {
    const t = project({ answer: () => ((t.p.trusted = false), true) });
    expect(await t.save('make deps')).toMatch(/^forbidden/);
    const u = project({ answer: () => (write('{ broken'), true) });
    expect(await u.save('make deps')).toMatch(/^conflict: Fix \.oide\/config\.json first/);
    expect(readFileSync(file(), 'utf8')).toBe('{ broken');
  });

  it('refuses an empty command, several lines and one over the limit', async () => {
    const { save } = project();
    for (const bad of ['', '   ', 'a\nb', 'x'.repeat(2001)]) expect(await save(bad), JSON.stringify(bad).slice(0, 20)).toMatch(/^invalid_input/);
    expect(asked).toEqual([]);
  });
});
