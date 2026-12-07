// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { Composer } from './Composer';

function renderOn(platform: string) {
  installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform } as unknown as OideBridge);
  render(<Composer agentId="a1" projectId="p1" placeholder="Steer this agent" commands={[]} onCompact={() => {}} />);
}

afterEach(cleanup);

describe('Composer Send button title', () => {
  it('names ⌘ Enter on macOS', () => {
    renderOn('darwin');
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe('Send (Enter or ⌘ Enter)');
  });

  it.each(['win32', 'linux'])('names Ctrl+Enter on %s', (platform) => {
    renderOn(platform);
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe('Send (Enter or Ctrl+Enter)');
  });
});
