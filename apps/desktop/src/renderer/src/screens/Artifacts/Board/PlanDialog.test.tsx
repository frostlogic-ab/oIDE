// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactMeta, defaultBoard, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { PlanDialog } from './PlanDialog';

const now = Date.UTC(2026, 11, 7);
const meta = ArtifactMeta.parse({ id: 'art-b', slug: 'backlog', title: 'Backlog', kind: 'board', projectId: 'p1', location: 'repo', version: 1, entry: 'board.json', createdAt: now, updatedAt: now });

function renderOn(platform: string) {
  installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform } as unknown as OideBridge);
  render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={() => {}} />);
}

afterEach(cleanup);

describe('PlanDialog Goal hint', () => {
  it('names ⌘ Enter on macOS', () => {
    renderOn('darwin');
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. ⌘ Enter starts.')).toBeTruthy();
  });

  it.each(['win32', 'linux'])('names Ctrl+Enter on %s', (platform) => {
    renderOn(platform);
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. Ctrl+Enter starts.')).toBeTruthy();
  });
});
