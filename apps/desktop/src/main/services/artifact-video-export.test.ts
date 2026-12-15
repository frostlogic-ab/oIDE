import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSpecInput, AgentSummary, ArtifactMeta } from '@oide/protocol';
import { ArtifactVideoExportService } from './artifact-video-export.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oide-video-export-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const meta = { id: 'art-1', slug: 'docs', title: 'Docs site', kind: 'design', projectId: 'p1', location: 'app-data', version: 2, entry: 'index.html', createdAt: 0, updatedAt: 0 } as ArtifactMeta;

/** A video export of a one-page design whose project defaults give `accountId` (or none). */
function service(accountId?: string) {
  const spawn = vi.fn(async (spec: AgentSpecInput) => [{ id: 'video1', projectId: spec.projectId, title: spec.title, status: 'queued' } as AgentSummary]);
  const svc = new ArtifactVideoExportService({
    metaOf: () => meta,
    files: async () => [{ path: 'index.html', size: 12, text: true }],
    readFile: async () => ({ encoding: 'utf8', data: '<h1>Docs</h1>' }),
    previewUrl: () => 'oide-artifact://art-1/index.html',
    hasProject: (id) => id === 'p1',
    trusted: () => true,
    pickFolder: async () => join(root, 'videos'),
    agents: {
      spawn,
      get: () => undefined,
      list: () => [],
      setState: () => undefined,
      onArchived: () => () => undefined,
      defaults: async () => ({ mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...(accountId ? { accountId } : {}) }),
    },
    stagingRoot: join(root, 'staging'),
    speakHelper: join(root, 'speak.mjs'),
  });
  return { svc, spawn };
}

const OPTIONS = { goal: 'A rundown', durationSec: 30, aspect: '16:9', voice: null } as const;

describe('ArtifactVideoExportService.start: the account', () => {
  it('starts the video agent on the "Default for new agents" account the defaults give', async () => {
    const { svc, spawn } = service('acc-work01');
    await expect(svc.start('art-1', OPTIONS)).resolves.toEqual({ status: 'started', agentId: 'video1' });
    expect(spawn.mock.calls[0]![0]).toMatchObject({ projectId: 'p1', purpose: 'video-export', accountId: 'acc-work01' });
  });

  it('starts on the default account (no accountId) when the defaults give none', async () => {
    const { svc, spawn } = service();
    await svc.start('art-1', OPTIONS);
    expect(spawn.mock.calls[0]![0]).not.toHaveProperty('accountId');
  });
});
