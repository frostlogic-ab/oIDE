import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { landingModeOf, type NotificationsPauseState } from '@oide/protocol';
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

describe('How work lands through settings.update', () => {
  afterEach(() => setConfirmOverride(null));

  /** Two trusted projects ('p1' declares checks, 'p2' none); `seen` holds every native dialog, answered `answer`. */
  function landing(answer = true) {
    const store = openStore(':memory:');
    const seen: ConfirmOptions[] = [];
    setConfirmOverride((o) => (seen.push(o), answer));
    const services = {
      store,
      projects: { get: (id: string) => (['p1', 'p2'].includes(id) ? { id, name: id, trusted: true } : undefined) },
      checks: { forProject: (id: string) => Promise.resolve({ checks: id === 'p1' ? [{ id: 'test' }] : [] }) },
    };
    const router = new IpcRouter();
    registerSettingsHandlers(router, services as unknown as Services, { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext);
    const update = async (patch: unknown) => {
      const r = await router.dispatch({ command: 'settings.update', input: { patch } }, meta);
      return r.ok ? undefined : r.error;
    };
    return { update, seen, mode: (id: string) => landingModeOf(store.settings.get(), id), landing: () => store.settings.get().agents.landing };
  }

  it.each([
    ['openPr', { openPr: 'verified' }, 'pull_request'],
    ['localMerge.on', { localMerge: { p1: { on: true } } }, 'merge_main'],
  ])('refuses the old switch %s and names the key and value that work', async (_name, old, value) => {
    const t = landing();
    const refused = await t.update({ agents: { landing: old } });
    expect(refused?.code).toBe('invalid_input');
    expect(refused?.message).toContain(`Set agents.landing.mode.<projectId> to "${value}" instead`);
    expect(refused?.message).toContain('Settings › Projects › How work lands');
    expect(t.seen).toEqual([]);
    expect(t.landing()).toMatchObject({ openPr: 'never', mode: {}, localMerge: {} });

    // What the refusal names is accepted as it stands.
    const [, key, named] = /Set (\S+) to "(\w+)"/.exec(refused!.message)!;
    const patch = key!.replace('<projectId>', 'p1').split('.').reduceRight<unknown>((inner, k) => ({ [k]: inner }), named);
    expect(await t.update(patch)).toBeUndefined();
    expect(t.mode('p1')).toBe(value);
  });

  it('Merge into main asks in the native dialog, and Cancel changes nothing', async () => {
    const patch = { agents: { landing: { mode: { p1: 'merge_main' } } } };
    const no = landing(false);
    expect(await no.update(patch)).toMatchObject({ code: 'forbidden' });
    expect(no.seen.map((o) => o.title)).toEqual(['Merge Verified work into main in p1?']);
    expect(no.mode('p1')).toBe('manual');

    const yes = landing();
    expect(await yes.update(patch)).toBeUndefined();
    expect(yes.seen).toHaveLength(1);
    expect(yes.mode('p1')).toBe('merge_main');
  });

  it('needs declared checks for merge_main only, and a known, trusted project for both modes', async () => {
    const t = landing();
    expect(await t.update({ agents: { landing: { mode: { p2: 'merge_main' } } } })).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/Declare checks first/) });
    expect(await t.update({ agents: { landing: { mode: { p2: 'pull_request' } } } })).toBeUndefined();
    for (const mode of ['pull_request', 'merge_main']) expect(await t.update({ agents: { landing: { mode: { nope: mode } } } })).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/trusted project/) });
    expect(t.seen).toEqual([]);
  });
});
