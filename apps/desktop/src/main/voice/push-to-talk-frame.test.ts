import { describe, expect, it } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS } from '@oide/protocol';
import { PushToTalkFrame, type FrameKeyInput } from './push-to-talk-frame.js';

/** Push-to-talk while a design preview or an extension panel (a child frame) has the keyboard focus. */

const ON = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true };
const OFF = { ...ON, enabled: false };

function input(type: 'keyDown' | 'keyUp', key: string, o: Partial<FrameKeyInput> = {}): FrameKeyInput {
  const code = key === ' ' ? 'Space' : key === 'Control' ? 'ControlLeft' : key.length === 1 ? `Key${key.toUpperCase()}` : key;
  return { type, key, code, isAutoRepeat: false, control: false, alt: false, shift: false, meta: false, ...o };
}
const down = (key: string, o?: Partial<FrameKeyInput>) => input('keyDown', key, o);
const up = (key: string, o?: Partial<FrameKeyInput>) => input('keyUp', key, o);
const CTRL = { control: true };

const PASS = { prevent: false };
const PRESS = { prevent: false, send: 'press' };

describe('PushToTalkFrame: focus in an iframe', () => {
  it('the shortcut sends one press, its auto-repeat nothing, and letting go a release', () => {
    const k = new PushToTalkFrame(false);
    expect(k.onInput(down('Control', CTRL), ON, true)).toEqual(PASS);
    // Not prevented: Chromium would then drop the key-up, and the hold would never end (see the module).
    expect(k.onInput(down(' ', CTRL), ON, true)).toEqual(PRESS);
    expect(k.onInput(down(' ', { ...CTRL, isAutoRepeat: true }), ON, true)).toEqual(PASS);
    // The key-up is kept from the iframe: Space would click its focused button.
    expect(k.onInput(up(' ', CTRL), ON, true)).toEqual({ prevent: true, send: 'release' });
    expect(k.onInput(up('Control'), ON, true)).toEqual(PASS);
  });

  it('letting a modifier go first releases once; the key-up that follows is still kept from the iframe', () => {
    const k = new PushToTalkFrame(false);
    k.onInput(down(' ', CTRL), ON, true);
    expect(k.onInput(up('Control'), ON, true)).toEqual({ prevent: false, send: 'release' });
    expect(k.onInput(up(' '), ON, true)).toEqual({ prevent: true });
    // The next Space is the iframe's own.
    expect(k.onInput(down(' '), ON, true)).toEqual(PASS);
    expect(k.onInput(up(' '), ON, true)).toEqual(PASS);
  });

  it('releases wherever the focus is by then, and also when the orchestrator was turned off meanwhile', () => {
    const k = new PushToTalkFrame(false);
    k.onInput(down(' ', CTRL), ON, true);
    expect(k.onInput(up(' ', CTRL), OFF, false)).toEqual({ prevent: false, send: 'release' });
  });

  it('the window losing focus while the key is held releases, once', () => {
    const k = new PushToTalkFrame(false);
    expect(k.onBlur()).toBeUndefined();
    k.onInput(down(' ', CTRL), ON, true);
    expect(k.onBlur()).toBe('release');
    expect(k.onBlur()).toBeUndefined();
    // Back with the key still down: its auto-repeat opens nothing.
    expect(k.onInput(down(' ', { ...CTRL, isAutoRepeat: true }), ON, true)).toEqual(PASS);
    expect(k.onInput(up(' ', CTRL), ON, true)).toEqual({ prevent: true });
  });

  it('Escape tells the window to cancel and still reaches the iframe', () => {
    const k = new PushToTalkFrame(false);
    expect(k.onInput(down('Escape'), ON, true)).toEqual({ prevent: false, send: 'cancel' });
    expect(k.onInput(down('Escape', { isAutoRepeat: true }), ON, true)).toEqual(PASS);
    expect(k.onInput(up('Escape'), ON, true)).toEqual(PASS);
  });

  it('no other key is sent or blocked', () => {
    const k = new PushToTalkFrame(false);
    for (const i of [down(' '), up(' '), down('k', CTRL), up('k', CTRL), down(' ', { control: true, shift: true }), down('a'), up('a'), down('Tab'), down('Enter'), up('Control')]) {
      expect(k.onInput(i, ON, true)).toEqual(PASS);
    }
  });

  it('with the orchestrator off nothing is sent or blocked', () => {
    const k = new PushToTalkFrame(false);
    for (const i of [down(' ', CTRL), up(' ', CTRL), down('Escape'), up('Control')]) expect(k.onInput(i, OFF, true)).toEqual(PASS);
    expect(k.onBlur()).toBeUndefined();
  });

  it('follows the shortcut in Settings; Mod is Cmd on macOS, which sends no key-up for the key under it', () => {
    const o = { ...ON, pushToTalk: 'Mod+Shift+K' };
    const mac = new PushToTalkFrame(true);
    expect(mac.onInput(down('K', { control: true, shift: true }), o, true)).toEqual(PASS);
    expect(mac.onInput(down('K', { meta: true, shift: true }), o, true)).toEqual(PRESS);
    expect(mac.onInput(up('Meta', { shift: true }), o, true)).toEqual({ prevent: false, send: 'release' });
    // A plain k typed later is not blocked.
    expect(mac.onInput(down('k'), o, true)).toEqual(PASS);
    expect(mac.onInput(up('k'), o, true)).toEqual(PASS);
  });
});

describe('PushToTalkFrame: focus in the page', () => {
  it('leaves every key to the window, so one press opens one session', () => {
    const k = new PushToTalkFrame(false);
    for (const i of [down('Control', CTRL), down(' ', CTRL), down(' ', { ...CTRL, isAutoRepeat: true }), up(' ', CTRL), up('Control'), down('Escape')]) {
      expect(k.onInput(i, ON, false)).toEqual(PASS);
    }
    expect(k.onBlur()).toBeUndefined();
  });

  it('a hold that began in the page is not a press when the focus moves into an iframe', () => {
    const k = new PushToTalkFrame(false);
    k.onInput(down(' ', CTRL), ON, false);
    expect(k.onInput(down(' ', { ...CTRL, isAutoRepeat: true }), ON, true)).toEqual(PASS);
    expect(k.onInput(up(' ', CTRL), ON, true)).toEqual({ prevent: true });
  });
});
