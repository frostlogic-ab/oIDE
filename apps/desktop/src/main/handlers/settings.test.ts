import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsPauseState } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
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
