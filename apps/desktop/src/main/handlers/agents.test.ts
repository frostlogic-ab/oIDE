import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { READ_IMAGE_MAX_BYTES, type AgentSummary } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { registerAgentHandlers } from './agents.js';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const invokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
/** A 2×3 PNG: signature then an IHDR chunk (the bytes the check reads). */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 2, 0, 0, 0, 0, 0, 0, 0])]);

/** agents.readImage through the real router and store; the supervisor knows two live agents. */
function setup() {
  const db = openStore(':memory:');
  const worktree = tempDir('oide-readimg-wt-');
  const other = tempDir('oide-readimg-other-');
  const outside = tempDir('oide-readimg-outside-');
  const project = db.projects.open(tempDir('oide-readimg-repo-'), { name: 'repo' });
  const spec = { projectId: project.id, title: 'Export a video', goal: 'Render it', strategy: { kind: 'single' as const, lead: { model: 'opus' } } };
  // agt-1 is live (on the Wall); agt-2 is only in the store, as an archived agent is.
  db.agents.insert({ id: 'agt-1', projectId: project.id, spec, status: 'running', worktreePath: worktree });
  db.agents.insert({ id: 'agt-2', projectId: project.id, spec, status: 'stopped', worktreePath: other });
  const live = new Map<string, AgentSummary>([['agt-1', { id: 'agt-1', worktreePath: worktree } as AgentSummary]]);
  const s = { agents: { supervisor: { get: (id: string) => live.get(id) } }, store: db } as unknown as Services;
  const ctx = { log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
  const router = new IpcRouter({});
  registerAgentHandlers(router, s, ctx);
  const call = (input: unknown) => router.dispatch({ command: 'agents.readImage', input }, invokeMeta);
  const read = (agentId: string, toolUseId: string, file_path: string, name = 'Read') => db.events.appendDraft(agentId, { type: 'tool-use', toolUseId, name, input: { file_path } });
  return { db, worktree, outside, call, read };
}

describe('agents.readImage', () => {
  it('returns the PNG an agent Read inside its own folder (absolute or relative path)', async () => {
    const { worktree, call, read } = setup();
    mkdirSync(join(worktree, 'assets', 'screens'), { recursive: true });
    writeFileSync(join(worktree, 'assets', 'screens', 'home.png'), PNG);
    read('agt-1', 'toolu_1', join(worktree, 'assets', 'screens', 'home.png'));
    read('agt-1', 'toolu_2', 'assets/screens/home.png');
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_1' })).toEqual({ ok: true, value: { mediaType: 'image/png', dataBase64: PNG.toString('base64'), width: 2, height: 3 } });
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_2' })).toMatchObject({ ok: true, value: { mediaType: 'image/png' } });
  });

  it('refuses a path outside the folder, also through a symlinked folder inside it', async () => {
    const { worktree, outside, call, read } = setup();
    writeFileSync(join(outside, 'secret.png'), PNG);
    read('agt-1', 'toolu_out', join(outside, 'secret.png'));
    read('agt-1', 'toolu_up', '../secret.png');
    // A junction needs no admin rights on Windows; elsewhere it is a directory symlink.
    symlinkSync(outside, join(worktree, 'link'), 'junction');
    read('agt-1', 'toolu_link', join(worktree, 'link', 'secret.png'));
    for (const toolUseId of ['toolu_out', 'toolu_up', 'toolu_link']) {
      expect(await call({ agentId: 'agt-1', toolUseId }), toolUseId).toMatchObject({ ok: false, error: { code: 'forbidden_path' } });
    }
  });

  it('refuses a file that is not an image by its bytes, and one over 10 MB', async () => {
    const { worktree, call, read } = setup();
    writeFileSync(join(worktree, 'fake.png'), 'export const x = 1;\n');
    read('agt-1', 'toolu_fake', join(worktree, 'fake.png'));
    const big = Buffer.alloc(READ_IMAGE_MAX_BYTES + 1);
    PNG.copy(big);
    writeFileSync(join(worktree, 'big.png'), big);
    read('agt-1', 'toolu_big', join(worktree, 'big.png'));
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_fake' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_big' })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringMatching(/10 MB/) } });
  });

  it("refuses an unknown tool-use id, another agent's call, a call that is no Read, and a file that is gone", async () => {
    const { worktree, call, read } = setup();
    writeFileSync(join(worktree, 'a.png'), PNG);
    read('agt-2', 'toolu_theirs', join(worktree, 'a.png'));
    read('agt-1', 'toolu_write', join(worktree, 'a.png'), 'Write');
    read('agt-1', 'toolu_gone', join(worktree, 'gone.png'));
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_theirs' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_write' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call({ agentId: 'agt-1', toolUseId: 'toolu_gone' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call({ agentId: 'agt-9', toolUseId: 'toolu_theirs' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    // agt-2's own call (store only, as archived) is checked against agt-2's folder, not agt-1's.
    expect(await call({ agentId: 'agt-2', toolUseId: 'toolu_theirs' })).toMatchObject({ ok: false, error: { code: 'forbidden_path' } });
  });
});
