import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEV_PROFILE_NAME, profileDir } from './profile.js';

const appData = join('/home', 'me', '.config');

describe('profileDir', () => {
  it('keeps the default profile for installed builds', () => {
    expect(profileDir({ packaged: true, appData })).toBeUndefined();
  });

  it('gives unpackaged runs their own profile, so pnpm dev never hands off to the installed oIDE', () => {
    expect(profileDir({ packaged: false, appData })).toBe(join(appData, DEV_PROFILE_NAME));
    expect(DEV_PROFILE_NAME).not.toBe('oIDE');
  });

  it('lets OIDE_USER_DATA override both', () => {
    expect(profileDir({ packaged: true, appData, override: '/tmp/p' })).toBe('/tmp/p');
    expect(profileDir({ packaged: false, appData, override: '/tmp/p' })).toBe('/tmp/p');
  });

  it('ignores an empty OIDE_USER_DATA', () => {
    expect(profileDir({ packaged: false, appData, override: '' })).toBe(join(appData, DEV_PROFILE_NAME));
  });
});
