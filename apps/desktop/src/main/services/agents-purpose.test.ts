import { describe, expect, it } from 'vitest';
import type { AgentSpecInput } from '@oide/protocol';
import { assertSpawnPurpose, assertSpawnTriage } from './agents.js';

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

  it('refuses kind: orchestrator (ADR 0059) from Spawn, the Agent panel and the video export service, with invalid_input', () => {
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

/** `AgentSpec.boardTriage` (ADR 0057): only main's board triage starts a triage agent. */
describe('assertSpawnTriage (AgentsService.spawn)', () => {
  const triage: AgentSpecInput = {
    projectId: 'p1',
    title: 'Triage: Backlog',
    goal: 'Triage the approved cards.',
    workIn: 'artifact-folder',
    artifactId: 'board-1',
    boardTriage: true,
    mode: 'default',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  };

  it('refuses boardTriage from Spawn, the Agent panel, an agent and an extension, with forbidden', () => {
    // Spawn and an extension reach spawn with no opts; the Agent panel as an artifact agent; an agent with byAgent.
    expect(code(() => assertSpawnTriage(triage, {}))).toBe('forbidden');
    expect(code(() => assertSpawnTriage(triage, { artifactAgent: true }))).toBe('forbidden');
    expect(code(() => assertSpawnPurpose(triage, { artifactAgent: true }))).toBe('forbidden');
    expect(code(() => assertSpawnPurpose({ ...triage, workIn: 'worktree-from-main', artifactId: undefined }, {}))).toBe('forbidden');
  });

  it("accepts it from main's board triage, as one Claude Code agent in the board's artifact folder, never in Bypass", () => {
    expect(code(() => assertSpawnTriage(triage, { artifactAgent: true, boardTriage: true }))).toBe('ok');
    for (const bad of [
      { boardTriage: undefined },
      { workIn: 'worktree-from-main' as const },
      { artifactId: undefined },
      { provider: 'codex' as const },
      { provider: 'antigravity' as const },
      { mode: 'bypassPermissions' as const },
      { attempts: 2 },
      { boardPlan: true as const },
      { reviewOf: 'agt-builder' },
      { startedBy: 'agt-parent' },
      { schedule: 'sch-1' },
    ]) {
      expect(code(() => assertSpawnTriage({ ...triage, ...bad }, { artifactAgent: true, boardTriage: true })), JSON.stringify(bad)).toBe('invalid_input');
    }
    expect(code(() => assertSpawnTriage(triage, { boardTriage: true }))).toBe('invalid_input');
  });

  it('leaves every other agent alone', () => {
    const { boardTriage: _t, ...plain } = triage;
    expect(code(() => assertSpawnTriage(plain, { artifactAgent: true }))).toBe('ok');
  });
});

/** `purpose: 'research'` (ADR 0056): only main's research paths start a research agent. */
describe('assertSpawnPurpose research (AgentsService.spawn)', () => {
  const research: AgentSpecInput = { ...video, title: 'Research: SSO', goal: 'Research SSO.', artifactId: 'rec-1', purpose: 'research' };

  it('refuses it from Spawn, the Agent panel, an agent and the video export service, with invalid_input', () => {
    expect(code(() => assertSpawnPurpose(research, {}))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose(research, { artifactAgent: true }))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose({ ...research, workIn: 'worktree-from-main', artifactId: undefined }, {}))).toBe('invalid_input');
    expect(code(() => assertSpawnPurpose(research, { artifactAgent: true, videoExport: true }))).toBe('invalid_input');
  });

  it("accepts it from main's research paths, as one Claude Code agent in its record's scratch folder", () => {
    expect(code(() => assertSpawnPurpose(research, { artifactAgent: true, research: true }))).toBe('ok');
    expect(code(() => assertSpawnPurpose({ ...research, mode: 'auto' }, { artifactAgent: true, research: true }))).toBe('ok');
    for (const bad of [
      { purpose: undefined },
      { purpose: 'video-export' as const },
      { workIn: 'worktree-from-main' as const },
      { artifactId: undefined },
      { provider: 'codex' as const },
      { mode: 'bypassPermissions' as const },
      { attempts: 2 },
      { boardPlan: true as const },
      { reviewOf: 'agt-builder' },
      { startedBy: 'agt-parent' },
      { autopilot: { boardId: 'b1', cardId: 'c1' } },
      { schedule: { scheduleId: 's1', runId: 'r1' } },
    ]) {
      expect(code(() => assertSpawnPurpose({ ...research, ...bad } as AgentSpecInput, { artifactAgent: true, research: true })), JSON.stringify(bad)).toBe('invalid_input');
    }
    expect(code(() => assertSpawnPurpose(research, { research: true }))).toBe('invalid_input');
  });
});
