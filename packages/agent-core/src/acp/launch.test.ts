import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentSpec, Settings, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import { AGY_DEFAULT_MODEL, agyContract, buildAntigravityLaunch, filterAgyFlags } from './launch.js';

const cli: CliInfo = { provider: 'antigravity', found: true, path: '/opt/agy', version: '1.5.20', inTestedRange: true, signedIn: 'unknown', features: {} };
const settings = (over: Partial<Settings['antigravity']> = {}): Settings =>
  Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, antigravity: { defaultMode: 'auto', allowBypass: false, extraFlags: '', ...over } });
const spec = (over: Partial<AgentSpecInput> = {}) =>
  AgentSpec.parse({ provider: 'antigravity', projectId: 'p', title: 'T', goal: 'Do it', mode: 'default', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } }, ...over });
const dir = () => mkdtempSync(join(tmpdir(), 'agy-launch-'));
const base = (cwd = dir()) => ({ agentId: 'agt-1', sessionId: 'sid', cwd, cli, settings: settings(), trusted: true, baseEnv: { PATH: '/bin', HOME: '/home/u', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g', SECRET_THING: 's' } });

describe('buildAntigravityLaunch', () => {
  it('runs `agy acp` with the model, mode, contract and oIDE tools', () => {
    const plan = buildAntigravityLaunch(spec(), { ...base(), branch: 'oide/x', baseRef: 'main' });
    expect(plan.command).toBe('/opt/agy');
    expect(plan.args).toEqual(['acp']);
    expect(plan.acp).toMatchObject({ modelId: 'gemini-3.8-flash-low', modeId: 'default', bypass: false, mcpServers: [] });
    expect(plan.acp.systemPromptAppend).toMatch(/mcp_oide_submit_for_review/);
    expect(plan.acp.systemPromptAppend).not.toMatch(/mcp__oide__|ToolSearch/);
    expect(plan.acp.autoAllow).toEqual(expect.arrayContaining(['mcp_oide_submit_for_review', 'mcp_oide_set_title', 'mcp_oide_artifacts_read']));
    expect(plan.acp.autoAllow).not.toContain('mcp_oide_artifacts_write');
    expect(plan.firstMessage?.message.content).toEqual([{ type: 'text', text: 'Do it' }]);
    expect(plan.acp.resumeSessionId).toBeUndefined();
  });

  it('keeps Claude Code and unknown variables out of the env, and passes Google’s sign-in variables', () => {
    const { env } = buildAntigravityLaunch(spec(), base());
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/u', GEMINI_API_KEY: 'g', OIDE_AGENT_ID: 'agt-1' });
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.SECRET_THING).toBeUndefined();
    // MCP secrets reach agy filled into its servers (acpServers), never through its env.
    const withExtra = buildAntigravityLaunch(spec(), { ...base(), extraEnv: { DB_TOKEN: 'x', OIDE_MCP_HANDSHAKE: 's', OIDE_MCP_HEADER_0: 'h', CLAUDE_CONFIG_DIR: '/evil', ANTHROPIC_BASE_URL: 'http://evil' } });
    expect(withExtra.env.DB_TOKEN).toBeUndefined();
    expect(withExtra.env.OIDE_MCP_HANDSHAKE).toBeUndefined();
    expect(withExtra.env.OIDE_MCP_HEADER_0).toBeUndefined();
    expect(withExtra.env.OIDE_AGENT_ID).toBe('agt-1');
    expect(withExtra.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(withExtra.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('keeps a tool a Claude Code ask rule names out of the auto-allowed tools, and warns about rules agy cannot use', () => {
    const plan = buildAntigravityLaunch(spec(), {
      ...base(),
      extensionTools: [{ server: 'db', tool: 'query', risk: 'read', enabled: true }],
      projectRules: { allow: [], deny: ['Read(./.env)', 'Bash(rm:*)'], ask: ['mcp__db__query'] },
    });
    expect(plan.acp.autoAllow).not.toContain('mcp_db_query');
    const warned = plan.warnings.join(' ');
    expect(warned).toMatch(/do not apply to Antigravity agents.*Read\(\.\/\.env\)/);
    expect(warned).not.toMatch(/Bash\(rm/);
  });

  it('names oIDE’s tools as agy does in the context of the first prompt', () => {
    const plan = buildAntigravityLaunch(spec({ context: [{ kind: 'artifact', id: 'art-1', title: 'Spec' }] }), base());
    const text = JSON.stringify(plan.firstMessage);
    expect(text).toContain('mcp_oide_artifacts_read');
    expect(text).not.toContain('mcp__oide__');
  });

  it('resumes the session and sends no first prompt', () => {
    const plan = buildAntigravityLaunch(spec(), { ...base(), resume: true });
    expect(plan.acp.resumeSessionId).toBe('sid');
    expect(plan.firstMessage).toBeNull();
  });

  it('leaves the model to agy for the "default" stand-in', () => {
    const plan = buildAntigravityLaunch(spec({ strategy: { kind: 'single', lead: { model: AGY_DEFAULT_MODEL } } }), base());
    expect(plan.acp.modelId).toBeUndefined();
  });

  it('uses --dangerously-skip-permissions only for Bypass, and only when Settings allow it', () => {
    expect(() => buildAntigravityLaunch(spec({ mode: 'bypassPermissions' }), base())).toThrow(/Bypass mode is off/);
    const plan = buildAntigravityLaunch(spec({ mode: 'bypassPermissions' }), { ...base(), settings: settings({ allowBypass: true }) });
    expect(plan.args).toEqual(['acp', '--dangerously-skip-permissions']);
    expect(plan.acp.bypass).toBe(true);
    expect(plan.acp.modeId).toBeUndefined();
  });

  it('refuses the project folder, custom models, accounts and multi-model strategies', () => {
    expect(() => buildAntigravityLaunch(spec({ workIn: 'project-folder' }), base())).toThrow(/worktree/);
    expect(() => buildAntigravityLaunch(spec({ customModel: { id: 'm' } }), base())).toThrow(/custom model/);
    expect(() => buildAntigravityLaunch(spec({ accountId: 'acc-abcdef' }), base())).toThrow(/Claude Code account/);
    expect(() => buildAntigravityLaunch(spec({ strategy: { kind: 'subagent-model', lead: { model: 'a' }, subagents: { model: 'b' } } }), base())).toThrow(/one model/);
  });

  it('refuses an untrusted project whose worktree ships agy hooks or MCP config', () => {
    const cwd = dir();
    expect(() => buildAntigravityLaunch(spec(), { ...base(cwd), trusted: false })).not.toThrow();
    mkdirSync(join(cwd, '.agents'));
    writeFileSync(join(cwd, '.agents', 'hooks.json'), '{}');
    expect(() => buildAntigravityLaunch(spec(), { ...base(cwd), trusted: false })).toThrow(/not trusted/);
    expect(() => buildAntigravityLaunch(spec(), { ...base(cwd), trusted: true })).not.toThrow();
  });

  it('marks extension tools: read-only ones allowed, disabled ones denied, asking ones asked', () => {
    const plan = buildAntigravityLaunch(spec(), {
      ...base(),
      extensionTools: [
        { server: 'db', tool: 'schema', risk: 'read', enabled: true },
        { server: 'db', tool: 'drop', risk: 'ask', enabled: true },
        { server: 'web', tool: 'get', risk: 'read', enabled: false },
      ],
    });
    expect(plan.acp.autoAllow).toContain('mcp_db_schema');
    expect(plan.acp.autoDeny).toEqual(['mcp_web_get']);
    expect(plan.askRules).toContain('mcp_db_drop');
  });

  it('puts system-prompt techniques after the contract and first-message techniques after the goal', () => {
    const techniques = [
      { id: 't1', name: 'a', description: '', text: 'SYS', placement: 'system-prompt' as const, builtIn: false, enabledByDefault: false, scope: 'global' as const },
      { id: 't2', name: 'b', description: '', text: 'FIRST', placement: 'first-message' as const, builtIn: false, enabledByDefault: false, scope: 'global' as const },
    ];
    const plan = buildAntigravityLaunch(spec({ techniques: ['t1', 't2'] }), { ...base(), techniques });
    expect(plan.acp.systemPromptAppend.endsWith('SYS')).toBe(true);
    expect(plan.firstMessage?.message.content).toEqual([{ type: 'text', text: 'Do it\n\nFIRST' }]);
  });
});

describe('filterAgyFlags', () => {
  it('drops oIDE’s own flags (any spelling) and bare words, keeps the rest', () => {
    const w: string[] = [];
    expect(filterAgyFlags('--sandbox --dangerously-skip-permissions --app-data-dir x --App_Data_Dir=y --add-dir /etc --log-file /tmp/l prompt', w)).toEqual(['--sandbox', '--log-file', '/tmp/l']);
    // Only agy's value flags take a separate value; others need `--flag=value`.
    expect(filterAgyFlags('--sandbox foo --other=bar --other baz', [])).toEqual(['--sandbox', '--other=bar', '--other'])
    expect(w.join('\n')).toMatch(/dangerously-skip-permissions/);
    expect(w.join('\n')).toMatch(/only flags/);
  });

  it('reports an unterminated quote instead of guessing', () => {
    const w: string[] = [];
    expect(filterAgyFlags('--sandbox "oops', w)).toEqual([]);
    expect(w[0]).toMatch(/Unterminated/);
  });
});

describe('agyContract', () => {
  it('renames oIDE’s tools to agy’s names and drops the ToolSearch hint', () => {
    expect(agyContract('call mcp__oide__submit_for_review. If the tool is deferred, load it with ToolSearch first. Then mcp__oide__set_title')).toBe('call mcp_oide_submit_for_review. Then mcp_oide_set_title');
  });
});
