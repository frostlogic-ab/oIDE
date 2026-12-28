import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentSpec, Settings, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import { AGY_DEFAULT_MODEL, AGY_REVIEWER_ALLOW, AGY_REVIEWER_DENY, agyContract, buildAntigravityLaunch, filterAgyFlags } from './launch.js';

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
    // oIDE asks the person itself: agy's own prompt would be a second one.
    expect(plan.acp.autoAllow).toEqual(expect.arrayContaining(['mcp_oide_vault_list', 'mcp_oide_vault_ask', 'mcp_oide_vault_fetch', 'mcp_oide_vault_run']));
    expect(plan.firstMessage?.message.content).toEqual([{ type: 'text', text: 'Do it' }]);
    expect(plan.acp.resumeSessionId).toBeUndefined();
  });

  it('asks for a pull request draft unless prDraft is false (Merge into main)', () => {
    const cwd = dir();
    const asked = buildAntigravityLaunch(spec(), { ...base(cwd), branch: 'oide/x', baseRef: 'main' }).acp.systemPromptAppend;
    const merged = buildAntigravityLaunch(spec(), { ...base(cwd), branch: 'oide/x', baseRef: 'main', prDraft: false }).acp.systemPromptAppend;
    expect(asked).toContain('In submit_for_review also pass `pr`');
    expect(merged).not.toContain('pull request');
    expect(merged).toMatch(/mcp_oide_submit_for_review/);
  });

  it('asks for Conventional Commits when the project uses them', () => {
    const at = (patch = {}) => buildAntigravityLaunch(spec(), { ...base(dir()), branch: 'oide/x', baseRef: 'main', prDraft: false, ...patch }).acp.systemPromptAppend;
    expect(at({ conventionalCommits: true })).toContain('This project uses Conventional Commits.');
    expect(at()).not.toContain('Conventional Commits');
  });

  it('points git and ssh at its own SSH agent for keys in the Vault, but a reviewer never', () => {
    const sshAgent = { socket: '/run/oide/a.sock', gitSshCommand: 'ssh -o ControlMaster=no' };
    expect(buildAntigravityLaunch(spec(), { ...base(), sshAgent }).env).toMatchObject({ SSH_AUTH_SOCK: sshAgent.socket, GIT_SSH_COMMAND: sshAgent.gitSshCommand });
    for (const env of [buildAntigravityLaunch(spec(), base()).env, buildAntigravityLaunch(spec({ reviewOf: 'agt-b' }), { ...base(), sshAgent }).env]) {
      expect(env).not.toHaveProperty('SSH_AUTH_SOCK');
      expect(env).not.toHaveProperty('GIT_SSH_COMMAND');
    }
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

  it('puts what built-in extensions say about their servers before the contract and the techniques, never for a reviewer', () => {
    const cwd = dir();
    const techniques = [{ id: 't1', name: 'a', description: '', text: 'SYS-TECHNIQUE', placement: 'system-prompt' as const, builtIn: false, enabledByDefault: false, scope: 'global' as const }];
    const ctx = { ...base(cwd), techniques, extensionInstructions: [{ server: 'index', text: 'THE INDEX SHOWS THE MAIN CHECKOUT' }] };
    const builder = spec({ techniques: ['t1'] });
    const plain = buildAntigravityLaunch(builder, { ...base(cwd), techniques }).acp.systemPromptAppend;
    expect(plain).toMatch(/^You are running inside oIDE[^]*SYS-TECHNIQUE$/);
    expect(buildAntigravityLaunch(builder, ctx).acp.systemPromptAppend).toBe(`THE INDEX SHOWS THE MAIN CHECKOUT\n\n${plain}`);
    expect(buildAntigravityLaunch(spec({ reviewOf: 'agt-b', mode: 'default' }), ctx).acp.systemPromptAppend).not.toContain('THE INDEX');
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

describe('buildAntigravityLaunch for a reviewer (cross-vendor review, ADR 0034)', () => {
  const reviewer = (over: Partial<AgentSpecInput> = {}) => spec({ reviewOf: 'agt-builder', title: 'Review: Fix login', techniques: ['t1'], ...over });
  const techniques = [{ id: 't1', name: 'a', description: '', text: 'SYS-TECHNIQUE', placement: 'system-prompt' as const, builtIn: false, enabledByDefault: false, scope: 'global' as const }];

  it('sends the reviewer contract with agy tool names, and no technique', () => {
    const plan = buildAntigravityLaunch(reviewer(), { ...base(), branch: 'oide/review-fix-login', techniques });
    const text = plan.acp.systemPromptAppend;
    expect(text).toMatch(/reviewer agent "Review: Fix login"/);
    expect(text).toContain('agt-builder');
    expect(text).toContain('mcp_oide_review_diff');
    expect(text).toContain('mcp_oide_submit_verdict');
    expect(text).toContain('read_file');
    expect(text).not.toMatch(/mcp__oide__|ToolSearch|Read, Grep and Glob/);
    expect(text).not.toContain('SYS-TECHNIQUE');
    expect(text).not.toContain('submit_for_review with');
  });

  it('allows only oIDE reviewer tools and read_file, and denies agy write, edit and shell tools', () => {
    const plan = buildAntigravityLaunch(reviewer(), {
      ...base(),
      extensionTools: [{ server: 'db', tool: 'schema', risk: 'read', enabled: true }],
      projectRules: { allow: ['run_command(npm test)'], deny: ['run_command(rm:*)'], ask: [] },
    });
    expect(plan.acp.autoAllow).toEqual(['mcp_oide_review_diff', 'mcp_oide_submit_verdict', 'mcp_oide_propose_card', 'read_file']);
    expect(plan.acp.autoAllow).toEqual([...AGY_REVIEWER_ALLOW]);
    expect(plan.acp.autoDeny).toEqual(['write_file', 'edit_file', 'run_command']);
    expect(plan.acp.autoDeny).toEqual([...AGY_REVIEWER_DENY]);
    // No extension tool, no oIDE tool beyond its two; the user's deny rules still apply on top.
    expect(plan.acp.autoAllow).not.toContain('mcp_db_schema');
    expect(plan.acp.autoAllow).not.toContain('mcp_oide_submit_for_review');
    expect(plan.acp.denyRules).toEqual(['run_command(rm:*)']);
  });

  it('runs in Plan, with Default as the only fallback, and never in Bypass, Auto or Edit automatically', () => {
    const plan = buildAntigravityLaunch(reviewer(), base());
    expect(plan.acp).toMatchObject({ modeId: 'plan', modeFallbacks: ['default'], bypass: false });
    expect(plan.args).toEqual(['acp']);
    // agy reports Plan, which the supervisor keeps in the spec: a relaunch in Plan is the same reviewer.
    expect(buildAntigravityLaunch(reviewer({ mode: 'plan' }), base()).acp.modeId).toBe('plan');
    const allowBypass = { ...base(), settings: settings({ allowBypass: true }) };
    for (const mode of ['bypassPermissions', 'auto', 'acceptEdits'] as const) expect(() => buildAntigravityLaunch(reviewer({ mode }), allowBypass)).toThrow(/manual permission mode only/);
  });

  it('refuses a branch that ships agy hooks or MCP config, even in a trusted project', () => {
    const cwd = dir();
    mkdirSync(join(cwd, '.agents'));
    writeFileSync(join(cwd, '.agents', 'mcp_config.json'), '{}');
    expect(() => buildAntigravityLaunch(reviewer(), { ...base(cwd), trusted: true })).toThrow(/branch under review contains/);
    expect(() => buildAntigravityLaunch(spec(), { ...base(cwd), trusted: true })).not.toThrow();
  });
});

describe('the orchestrator’s everyday oIDE tools', () => {
  const EVERYDAY = ['ui_open', 'set_presentation', 'agent_read', 'agent_send', 'artifact_agent_start', 'work_follow', 'artifacts_create', 'thread_search', 'thread_read', 'result_read', 'wish_keep', 'topic_set'].map((t) => `mcp_oide_${t}`);
  const orch = () => spec({ kind: 'orchestrator', workIn: 'artifact-folder' });

  it('are answered without a prompt for the orchestrator only; board_update and artifacts_write still ask', () => {
    const { autoAllow } = buildAntigravityLaunch(orch(), base()).acp;
    expect(autoAllow).toEqual(expect.arrayContaining(EVERYDAY));
    expect(autoAllow).not.toContain('mcp_oide_board_update');
    expect(autoAllow).not.toContain('mcp_oide_artifacts_write');
    const ordinary = buildAntigravityLaunch(spec(), base()).acp.autoAllow;
    for (const t of EVERYDAY) expect(ordinary).not.toContain(t);
  });

  it('cards_approve is answered without a prompt, like prompt_answer: oIDE asks the person through its countdown', () => {
    expect(buildAntigravityLaunch(orch(), base()).acp.autoAllow).toEqual(expect.arrayContaining(['mcp_oide_prompt_answer', 'mcp_oide_cards_approve']));
  });

  it('a deny rule reaches the driver, which checks it first, and an ask rule keeps the tool asking', () => {
    const plan = buildAntigravityLaunch(orch(), { ...base(), projectRules: { allow: [], ask: ['mcp__oide__agent_send'], deny: ['mcp__oide__ui_open'] } });
    expect(plan.acp.denyRules).toContain('mcp__oide__ui_open');
    expect(plan.acp.autoAllow).not.toContain('mcp_oide_agent_send');
    expect(plan.acp.autoAllow).toContain('mcp_oide_agent_read');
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
