import { describe, expect, it } from 'vitest';
import { deviceName, isIos } from './push';

const nav = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

describe('the name of a device', () => {
  it.each([
    ['Safari on iPhone', nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1', 5)],
    ['Safari on iPad', nav(MAC, 5)],
    ['Safari on Mac', nav(MAC)],
    ['Chrome on Android', nav('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 5)],
    ['Edge on Windows', nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0')],
    ['Firefox on Linux', nav('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')],
  ])('%s', (name, n) => expect(deviceName(n)).toBe(name));

  it('an iPad that says it is a Mac is told by its touch screen', () => {
    expect([isIos(nav(MAC, 5)), isIos(nav(MAC))]).toEqual([true, false]);
  });
});
