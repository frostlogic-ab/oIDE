import { describe, expect, it, vi } from 'vitest';
import { chooseMicrophone, fallbackMicrophone, fallbackNotice, isMissingMicrophone, openChosenMicrophone, type ListedMicrophone } from './chooseMicrophone';

const mic = (deviceId: string, label = '', groupId = ''): ListedMicrophone => ({ deviceId, label, groupId });
const HEADSET = mic('h1', 'Headset');
const USB = mic('u1', 'USB microphone');
const DEFAULT = mic('default', 'Default - Headset');
const CHOICE = { id: 'u1', label: 'USB microphone' };

describe('chooseMicrophone', () => {
  it('nothing picked: the system default', () => {
    expect(chooseMicrophone({}, [DEFAULT, USB])).toEqual({ kind: 'default' });
  });

  it('the saved id first, even when its name is shared; a name not stored yet is saved', () => {
    expect(chooseMicrophone(CHOICE, [DEFAULT, USB, { ...USB, deviceId: 'u2' }])).toEqual({ kind: 'chosen', deviceId: 'u1' });
    expect(chooseMicrophone({ id: 'u1' }, [DEFAULT, USB])).toEqual({ kind: 'chosen', deviceId: 'u1', save: CHOICE });
    // Its name is hidden: nothing to save.
    expect(chooseMicrophone({ id: 'u1' }, [mic('u1')])).toEqual({ kind: 'chosen', deviceId: 'u1' });
  });

  it('then the one device with the saved name, under its new id', () => {
    expect(chooseMicrophone(CHOICE, [DEFAULT, HEADSET, { ...USB, deviceId: 'u2' }])).toEqual({ kind: 'chosen', deviceId: 'u2', save: { id: 'u2', label: 'USB microphone' } });
  });

  it('two devices with the saved name: no guess', () => {
    expect(chooseMicrophone(CHOICE, [DEFAULT, HEADSET, mic('u2', USB.label), mic('u3', USB.label)])).toEqual({ kind: 'fallback', reason: 'ambiguous', label: 'Headset' });
  });

  it('the system aliases never count as the chosen one', () => {
    expect(chooseMicrophone({ id: 'x', label: 'Default - Headset' }, [DEFAULT, HEADSET])).toEqual({ kind: 'fallback', reason: 'missing', label: 'Headset' });
  });

  it('missing: the system default by its own name, else another connected device', () => {
    expect(chooseMicrophone(CHOICE, [DEFAULT, mic('l1', 'Line in'), HEADSET])).toEqual({ kind: 'fallback', reason: 'missing', label: 'Headset' });
    expect(chooseMicrophone(CHOICE, [HEADSET, mic('l1', 'Line in')])).toEqual({ kind: 'fallback', reason: 'missing', deviceId: 'h1', label: 'Headset' });
    // An alias with a name of its own: by group, else that name.
    expect(fallbackMicrophone([mic('default', 'Standard', 'g'), mic('h1', 'Headset', 'g')], 'missing')).toEqual({ reason: 'missing', label: 'Headset' });
    expect(fallbackMicrophone([mic('default', 'Standard')], 'missing')).toEqual({ reason: 'missing', label: 'Standard' });
  });

  it('hidden ids or names, or an empty list, are not a missing microphone', () => {
    expect(chooseMicrophone(CHOICE, [])).toEqual({ kind: 'unknown' });
    expect(chooseMicrophone(CHOICE, [mic('')])).toEqual({ kind: 'unknown' });
    expect(chooseMicrophone(CHOICE, [mic('default'), mic('a'), mic('b')])).toEqual({ kind: 'unknown' });
  });
});

describe('fallbackNotice', () => {
  it('names both', () => {
    expect(fallbackNotice(CHOICE, { reason: 'missing', label: 'Headset' })).toBe("USB microphone isn't connected. Listening with Headset instead.");
    expect(fallbackNotice({ id: 'x' }, { reason: 'missing' })).toBe("Your chosen microphone isn't connected. Listening with the system default microphone instead.");
  });
});

describe('isMissingMicrophone', () => {
  it('reads the name when the message is empty', () => {
    expect(isMissingMicrophone({ name: 'OverconstrainedError', message: '' })).toBe(true);
    expect(isMissingMicrophone({ name: 'NotFoundError', message: 'Requested device not found' })).toBe(true);
    expect(isMissingMicrophone({ name: 'NotReadableError', message: 'Could not start audio source' })).toBe(false);
    expect(isMissingMicrophone(null)).toBe(false);
  });
});

describe('openChosenMicrophone', () => {
  const missing = () => Object.assign(new Error(''), { name: 'OverconstrainedError' });
  function fake(lists: ListedMicrophone[][], fail: Record<string, Error> = {}) {
    const live: string[] = [];
    const open = vi.fn(async ({ deviceId = '' }: { deviceId?: string }) => {
      if (fail[deviceId]) throw fail[deviceId];
      live.push(deviceId);
      return { id: deviceId, close: () => void live.splice(live.indexOf(deviceId), 1) };
    });
    const list = async () => (lists.length > 1 ? lists.shift()! : lists[0]!);
    return { open, list, live, asked: () => open.mock.calls.map(([o]) => o.deviceId ?? '') };
  }

  it('names hidden: opens the default, lists again and switches to the chosen one', async () => {
    const d = fake([[mic('')], [DEFAULT, HEADSET, { ...USB, deviceId: 'u2' }]]);
    expect(await openChosenMicrophone(CHOICE, d)).toMatchObject({ mic: { id: 'u2' }, save: { id: 'u2' } });
    expect(d.asked()).toEqual(['', 'u2']);
    expect(d.live).toEqual(['u2']);
  });

  it('names hidden and the chosen one is missing: keeps the default that is open', async () => {
    const d = fake([[mic('')], [DEFAULT, HEADSET]]);
    expect(await openChosenMicrophone(CHOICE, d)).toMatchObject({ mic: { id: '' }, fallback: { reason: 'missing', label: 'Headset' } });
    expect(d.asked()).toEqual(['']);
    expect(d.live).toEqual(['']);
  });

  it('still hidden: asks for the saved id, and keeps the default when it is not there', async () => {
    const d = fake([[mic('')]], { u1: missing() });
    expect(await openChosenMicrophone(CHOICE, d)).toMatchObject({ mic: { id: '' }, fallback: { reason: 'missing' } });
    expect(d.asked()).toEqual(['', 'u1']);
    expect(d.live).toEqual(['']);
  });

  it('listed but gone when it opens: the fallback once, never the device that failed', async () => {
    const d = fake([[USB, HEADSET]], { u1: missing() });
    expect(await openChosenMicrophone(CHOICE, d)).toMatchObject({ mic: { id: 'h1' }, fallback: { reason: 'missing', label: 'Headset' } });
    const both = fake([[USB, HEADSET]], { u1: missing(), h1: missing() });
    await expect(openChosenMicrophone(CHOICE, both)).rejects.toMatchObject({ name: 'OverconstrainedError' });
    expect(both.asked()).toEqual(['u1', 'h1']);
  });

  it('another failure (in use by another app) is not hidden by a fallback, and leaves nothing open', async () => {
    const busy = Object.assign(new Error('Could not start audio source'), { name: 'NotReadableError' });
    const d = fake([[mic('')], [DEFAULT, USB]], { u1: busy });
    await expect(openChosenMicrophone(CHOICE, d)).rejects.toBe(busy);
    expect(d.live).toEqual([]);
  });
});
