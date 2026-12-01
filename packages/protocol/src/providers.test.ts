import { describe, expect, it } from 'vitest';
import { AgentSpec, AgentSummary, providerOf } from './agent.js';
import { CliInfo, Settings } from './settings.js';
import { Commands } from './ipc.js';
import { modelFamilyOf, settingKeysOf, toolCategoryOf, TELEMETRY_PATHS } from './telemetry.js';

/** Agent CLI providers (ADR 0030): new fields default so that data saved before them still parses. */

describe('agent providers in the protocol', () => {
  it('reads specs and summaries saved before providers as Claude Code', () => {
    const spec = AgentSpec.parse({ projectId: 'p', title: 't', goal: 'g', strategy: { kind: 'single', lead: { model: 'opus' } } });
    expect(spec.provider).toBeUndefined();
    expect(providerOf(spec)).toBe('claude');
    expect(providerOf(AgentSpec.parse({ ...spec, provider: 'antigravity' }))).toBe('antigravity');
    expect(AgentSpec.safeParse({ ...spec, provider: 'codex' }).success).toBe(false);
    expect(providerOf(undefined)).toBe('claude');
    const summary = AgentSummary.safeParse({ id: 'a', projectId: 'p', title: 't', status: 'queued', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 1 });
    expect(summary.success).toBe(true);
  });

  it('defaults the Antigravity settings and the Spawn CLI for settings saved before them', () => {
    const s = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} });
    expect(s.antigravity).toEqual({ defaultMode: 'auto', allowBypass: false, extraFlags: '' });
    expect(s.spawn.defaultProvider).toBe('claude');
    expect(Settings.safeParse({ ...s, antigravity: { ...s.antigravity, defaultModel: '' } }).success).toBe(false);
  });

  it('describes agy in CliInfo with its models', () => {
    const info = CliInfo.parse({ provider: 'antigravity', found: true, models: [{ id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' }] });
    expect(info.models).toHaveLength(1);
    expect(CliInfo.parse({ found: false }).provider).toBeUndefined();
  });

  it('validates the provider IPC commands', () => {
    expect(Commands['providers.detect'].input.safeParse({ provider: 'antigravity' }).success).toBe(true);
    expect(Commands['providers.detect'].input.safeParse({ provider: 'gemini' }).success).toBe(false);
    expect(Commands['providers.openSignIn'].input.safeParse({ provider: 'antigravity', cols: 80, rows: 24 }).success).toBe(true);
    expect(Commands['dialog.pickCli'].input.safeParse(undefined).success).toBe(true);
    expect(Commands['dialog.pickCli'].input.safeParse({ provider: 'antigravity' }).success).toBe(true);
  });

  it('counts Antigravity in telemetry without free text', () => {
    expect(modelFamilyOf('gemini-3.8-flash-low')).toBe('gemini');
    expect(toolCategoryOf('run_command')).toBe('Bash');
    expect(toolCategoryOf('mcp_oide_submit_for_review')).toBe('mcp');
    expect(toolCategoryOf('invoke_subagent')).toBe('Task');
    expect(settingKeysOf({ antigravity: { cliPath: '/x', defaultModel: 'm' }, spawn: { defaultProvider: 'antigravity' } })).toEqual(['antigravity.cliPath', 'antigravity.defaultModel', 'spawn.defaultProvider']);
    expect(TELEMETRY_PATHS).toContain('/settings/antigravity');
  });
});
