import { describe, expect, it } from 'vitest';
import type { AgentSpecInput } from '@oide/protocol';
import { assertSpawnPurpose } from './agents.js';

/** `AgentSpec.purpose` (ADR 0052): only main's video export service starts a video export agent. */
const video: AgentSpecInput = {
  projectId: 'p1',
  title: 'Video of Login',
  goal: 'Make a 30-second video.',
  workIn: 'artifact-folder',
  artifactId: 'art-1',
  purpose: 'video-export',
  mode: 'acceptEdits',
  strategy: { kind: 'single', lead: { model: 'sonnet' } },
};
const code = (f: () => void) => {
  try {
    f();
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('assertSpawnPurpose (AgentsService.spawn)', () => {
  it('refuses purpose: video-export from Spawn, the Agent panel (an artifact agent) and an agent, with invalid_input', () => {
    expect(code(() => assertSpawnPurpose(video, {}))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose(video, { artifactAgent: true }))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose({ ...video, workIn: 'worktree-from-main', artifactId: undefined }, {}))).toBe('invalid_input');
  });

  it("accepts it from the video export service, as one Claude Code agent in its design's scratch folder", () => {
    expect(code(() => assertSpawnPurpose(video, { artifactAgent: true, videoExport: true }))).toBe('ok');
    for (const bad of [
      { purpose: undefined },
      { workIn: 'worktree-from-main' as const },
      { artifactId: undefined },
      { provider: 'codex' as const },
      { mode: 'bypassPermissions' as const },
      { attempts: 2 },
      { boardPlan: true as const },
      { reviewOf: 'agt-builder' },
      { startedBy: 'agt-parent' },
    ]) {
      expect(code(() => assertSpawnPurpose({ ...video, ...bad }, { artifactAgent: true, videoExport: true })), JSON.stringify(bad)).toBe('invalid_input');
    }
    expect(code(() => assertSpawnPurpose(video, { videoExport: true }))).toBe('invalid_input');
  });

  it('refuses kind: orchestrator (ADR 0056) from Spawn, the Agent panel and the video export service, with invalid_input', () => {
    const { purpose: _p, ...plain } = video;
    const orchestrator = { ...plain, workIn: 'worktree-from-main' as const, artifactId: undefined, kind: 'orchestrator' as const };
    expect(code(() => assertSpawnPurpose(orchestrator, {}))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose({ ...plain, kind: 'orchestrator' }, { artifactAgent: true }))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose({ ...video, kind: 'orchestrator' }, { artifactAgent: true, videoExport: true }))).toBe('invalid_input');
  });

  it('leaves every other agent alone', () => {
    const { purpose: _p, ...plain } = video;
    expect(code(() => assertSpawnPurpose(plain, { artifactAgent: true }))).toBe('ok');
    expect(code(() => assertSpawnPurpose({ ...plain, workIn: 'worktree-from-main', artifactId: undefined }, {}))).toBe('ok');
  });
});
