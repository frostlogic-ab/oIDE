import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArtifactWriteConflict } from '@oide/mcp-server';
import { ArtifactStore, openStore } from '@oide/store';
import { mcpArtifacts } from './core.js';

function setup() {
  const s = openStore(':memory:');
  const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
  const backend = mcpArtifacts(store, () => true, { agentTitle: (id) => (id === 'agent-2' ? 'Tidy the copy' : undefined) });
  return { store, backend };
}

describe('mcpArtifacts: agent whole writes from the version they saw', () => {
  it('passes the seen version to the store and names who wrote since', async () => {
    const { store, backend } = setup();
    const a = await store.create({ title: 'Pricing', kind: 'doc', content: '# v1\n' });
    const ctx = { agentId: 'agent-1' };
    await store.save(a.id, '# person\n', { author: 'user' });
    const byUser = await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 1 }).catch((e: unknown) => e);
    expect(byUser).toBeInstanceOf(ArtifactWriteConflict);
    expect((byUser as Error).message).toBe('Pricing changed since you read it (v2, by the user). Read it again with artifacts_read, then write. Nothing was written.');
    expect((await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 2 })).version).toBe(3);
    await store.write(a.id, '# other agent\n', 'agent-2');
    const byAgent = await backend.writeFiles!(ctx, a.id, { content: '# agent again\n', baseVersion: 3 }).catch((e: unknown) => e);
    expect((byAgent as Error).message).toMatch(/^Pricing changed since you read it \(v4, by agent "Tidy the copy"\)/);
    expect((await store.read(a.id)).content).toBe('# other agent\n');
  });
});
