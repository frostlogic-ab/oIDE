import { describe, expect, it } from 'vitest';
import { AgentSpec, AgentSummary, isRpcProvider, providerOf } from './agent.js';
import { CliInfo, Settings } from './settings.js';
import { Commands } from './ipc.js';
import { modelFamilyOf, settingKeysOf, toolCategoryOf, TELEMETRY_PATHS } from './telemetry/index.js';

/** Agent CLI providers (ADR 0030): new fields default so that data saved before them still parses. */

describe('agent providers in the protocol', () => {
  it('reads specs and summaries saved before providers as Claude Code', () => {
    const spec = AgentSpec.parse({ projectId: 'p', title: 't', goal: 'g', strategy: { kind: 'single', lead: { model: 'opus' } } });
    expect(spec.provider).toBeUndefined();
    expect(providerOf(spec)).toBe('claude');
    expect(providerOf(AgentSpec.parse({ ...spec, provider: 'antigravity' }))).toBe('antigravity');
    expect(providerOf(AgentSpec.parse({ ...spec, provider: 'codex' }))).toBe('codex');
    expect(AgentSpec.safeParse({ ...spec, provider: 'cursor' }).success).toBe(false);
    expect(isRpcProvider('claude')).toBe(false);
    expect(isRpcProvider('antigravity') && isRpcProvider('codex')).toBe(true);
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

  it('defaults the Codex settings for settings saved before them (Edit automatically, Allow Bypass off)', () => {
    const s = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} });
    expect(s.codex).toEqual({ defaultMode: 'acceptEdits', allowBypass: false, extraFlags: '' });
    expect(Settings.parse({ ...s, spawn: { defaultProvider: 'codex' } }).spawn.defaultProvider).toBe('codex');
  });

  it('describes codex in CliInfo with its sign-in and plan usage windows', () => {
    const info = CliInfo.parse({ provider: 'codex', found: true, signedIn: 'yes', usage: [{ usedPercent: 12.5, windowMinutes: 43200, resetsAt: 1 }] });
    expect(info.usage).toHaveLength(1);
    expect(CliInfo.safeParse({ provider: 'codex', found: true, usage: Array.from({ length: 5 }, () => ({ usedPercent: 1 })) }).success).toBe(false);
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
    expect(Commands['providers.detect'].input.safeParse({ provider: 'codex', refresh: true }).success).toBe(true);
    expect(Commands['providers.openSignIn'].input.safeParse({ provider: 'codex' }).success).toBe(true);
  });

  it('counts Antigravity in telemetry without free text', () => {
    expect(modelFamilyOf('gemini-3.8-flash-low')).toBe('gemini');
    expect(toolCategoryOf('run_command')).toBe('Bash');
    expect(toolCategoryOf('mcp_oide_submit_for_review')).toBe('mcp');
    expect(toolCategoryOf('invoke_subagent')).toBe('Task');
    expect(settingKeysOf({ antigravity: { cliPath: '/x', defaultModel: 'm' }, spawn: { defaultProvider: 'antigravity' } })).toEqual(['antigravity.cliPath', 'antigravity.defaultModel', 'spawn.defaultProvider']);
    expect(TELEMETRY_PATHS).toContain('/settings/antigravity');
  });

  it('counts Codex in telemetry without free text', () => {
    // Codex's slugs (recorded on codex 0.172.0) and Codex's tools as oIDE names them (Claude Code's names).
    expect(modelFamilyOf('gpt-6-luna')).toBe('gpt');
    expect(modelFamilyOf('gpt-5.6-terra')).toBe('gpt');
    expect(modelFamilyOf('my-gpt-model')).toBe('other');
    expect(toolCategoryOf('mcp__oide__submit_for_review')).toBe('mcp');
    expect(settingKeysOf({ codex: { cliPath: '/x', allowBypass: true, defaultModel: 'gpt-6-luna' } })).toEqual(['codex.cliPath', 'codex.allowBypass', 'codex.defaultModel']);
    expect(TELEMETRY_PATHS).toContain('/settings/codex');
  });
});
