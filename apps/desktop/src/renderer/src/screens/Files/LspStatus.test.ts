import { afterEach, describe, expect, it } from 'vitest';
import type { LspStatus, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { statusText } from './LspStatus';

const running = { state: 'running', server: 'typescript-language-server' } as LspStatus;
const on = (platform: string) => installFallbackBridge({ invoke: async () => null, on: () => () => {}, platform } as unknown as OideBridge);

describe('statusText (running) names the symbols shortcut for the platform', () => {
  afterEach(() => on('win32'));

  it('⌘⇧O on macOS', () => {
    on('darwin');
    expect(statusText(running).title).toContain('symbols (⌘⇧O)');
  });

  it('Ctrl+Shift+O elsewhere', () => {
    on('win32');
    expect(statusText(running).title).toContain('symbols (Ctrl+Shift+O)');
  });
});
