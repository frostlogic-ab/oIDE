import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentSpec, Settings, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import { detectCodex, parseCodexLoginStatus, parseCodexModels } from '../cli.js';
import { buildCodexLaunch, CODEX_REVIEWER_ALLOW, CODEX_REVIEWER_DISABLED_FEATURES, codexMcpConfig, codexServerNameOk, filterCodexFlags } from './launch.js';
// The recorder's reviewer launch must be oIDE's: its contract and flags are checked against the code below.
// @ts-expect-error: a plain .mjs script without types
import { REVIEW_CONTRACT, REVIEW_DISABLE } from '../../../../tools/codex-fixtures/record.mjs';
import { codexIgnoredRules, codexRuleMatches } from './rules.js';
import { readFileSync } from 'node:fs';

const REPLAY = fileURLToPath(new URL('../../../../tools/codex-fixtures/bin/codex-replay.mjs', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../../tools/codex-fixtures/fixtures/', import.meta.url));
const cli: CliInfo = { provider: 'codex', found: true, path: '/usr/local/bin/codex', version: '0.172.0', inTestedRange: true, signedIn: 'yes', features: {} };
const settings = (codex: Record<string, unknown> = {}, permissions: Record<string, unknown> = {}) =>
  Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions, ui: {}, codex: { defaultMode: 'auto', allowBypass: false, extraFlags: '', ...codex } });
const spec = (over: Partial<AgentSpecInput> = {}) => AgentSpec.parse({ provider: 'codex', projectId: 'p', title: 'T', goal: 'Do it', mode: 'default', strategy: { kind: 'single', lead: { model: 'default' } }, ...over });
const ctx = (over: Record<string, unknown> = {}) => ({ agentId: 'agt-1', sessionId: 'new', cwd: mkdtempSync(join(tmpdir(), 'codex-launch-')), cli, settings: settings(), trusted: true, baseEnv: { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/codex-home', SECRET: 's' }, ...over });

describe('buildCodexLaunch', () => {
  it('asks for a pull request draft unless prDraft is false (Merge into main)', () => {
    const asked = buildCodexLaunch(spec(), { ...ctx({ branch: 'oide/x', baseRef: 'main' }), acpServers: [] }).codex.developerInstructions;
    const merged = buildCodexLaunch(spec(), { ...ctx({ branch: 'oide/x', baseRef: 'main', prDraft: false }), acpServers: [] }).codex.developerInstructions;
    expect(asked).toContain('In submit_for_review also pass `pr`');
    expect(merged).not.toContain('pull request');
    expect(merged).toContain('mcp__oide__submit_for_review');
  });

  it('asks for Conventional Commits when the project uses them', () => {
    const at = (patch = {}) => buildCodexLaunch(spec(), { ...ctx({ branch: 'oide/x', baseRef: 'main', prDraft: false, ...patch }), acpServers: [] }).codex.developerInstructions;
    expect(at({ conventionalCommits: true })).toContain('This project uses Conventional Commits.');
    expect(at()).not.toContain('Conventional Commits');
  });

  it('runs `codex app-server` with the contract, oIDE’s MCP server and the mode as thread settings', () => {
    const plan = buildCodexLaunch(spec(), { ...ctx(), acpServers: [{ type: 'http', name: 'oide', url: 'http://127.0.0.1:1/mcp/agt-1', headers: [{ name: 'X-Oide-Secret', value: 'sek' }] }] });
    expect(plan.args.at(-1)).toBe('app-server');
    expect(plan.codex.mode).toEqual({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    expect(plan.codex.developerInstructions).toMatch(/oIDE contract/);
    expect(plan.codex.developerInstructions).toContain('mcp__oide__submit_for_review');
    expect(plan.codex.developerInstructions).not.toMatch(/ToolSearch/);
    expect(plan.codex.model).toBeUndefined();
    expect(plan.codex.autoAllow).toContain('mcp__oide__submit_for_review');
    // oIDE asks the person itself: Codex's own prompt would be a second one.
    expect(plan.codex.autoAllow).toEqual(expect.arrayContaining(['mcp__oide__vault_list', 'mcp__oide__vault_ask', 'mcp__oide__vault_fetch', 'mcp__oide__vault_run']));
    expect(codexMcpConfig(plan.codex.mcpServers)).toEqual({ 'mcp_servers.oide.url': 'http://127.0.0.1:1/mcp/agt-1', 'mcp_servers.oide.http_headers': { 'X-Oide-Secret': 'sek' } });
    expect(plan.firstMessage).not.toBeNull();
  });

  it('builds the env from the allow-list: Codex’s home passes, Anthropic’s and other variables do not', () => {
    const plan = buildCodexLaunch(spec(), ctx());
    expect(plan.env.CODEX_HOME).toBe('/codex-home');
    expect(plan.env.OIDE_AGENT_ID).toBe('agt-1');
    expect(plan.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(plan.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(plan.env.SECRET).toBeUndefined();
  });

  it('points git and ssh at its own SSH agent for keys in the Vault, but a reviewer never', () => {
    const sshAgent = { socket: '/run/oide/a.sock', gitSshCommand: 'ssh -o ControlMaster=no' };
    expect(buildCodexLaunch(spec(), ctx({ sshAgent })).env).toMatchObject({ SSH_AUTH_SOCK: sshAgent.socket, GIT_SSH_COMMAND: sshAgent.gitSshCommand });
    for (const env of [buildCodexLaunch(spec(), ctx()).env, buildCodexLaunch(spec({ reviewOf: 'agt-b' }), ctx({ sshAgent })).env]) {
      expect(env).not.toHaveProperty('SSH_AUTH_SOCK');
      expect(env).not.toHaveProperty('GIT_SSH_COMMAND');
    }
  });

  it('refuses the project folder, custom models, accounts, strategies and Bypass unless allowed', () => {
    expect(() => buildCodexLaunch(spec({ workIn: 'project-folder' }), ctx())).toThrow(/worktree/);
    expect(() => buildCodexLaunch(spec({ customModel: { id: 'm' } }), ctx())).toThrow(/custom model/);
    expect(() => buildCodexLaunch({ ...spec(), accountId: 'acc-2' } as AgentSpec, ctx())).toThrow(/Codex sign-in/);
    expect(() => buildCodexLaunch(spec({ mode: 'bypassPermissions' }), ctx())).toThrow(/Allow Bypass/);
    const bypass = buildCodexLaunch(spec({ mode: 'bypassPermissions' }), ctx({ settings: settings({ allowBypass: true }) }));
    expect(bypass.codex.mode).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
  });

  it('refuses an untrusted project that ships a .codex folder (its config, hooks and rules)', () => {
    const c = ctx({ trusted: false });
    mkdirSync(join(c.cwd as string, '.codex'));
    writeFileSync(join(c.cwd as string, '.codex', 'config.toml'), '');
    expect(() => buildCodexLaunch(spec(), c)).toThrow(/not trusted.*\.codex/);
    expect(() => buildCodexLaunch(spec(), { ...c, trusted: true })).not.toThrow();
  });

  it('resumes the thread by its id and sends no goal', () => {
    const plan = buildCodexLaunch(spec(), ctx({ resume: true, sessionId: '01a233e2-5680-7ed3-a230-148764dc2740' }));
    expect(plan.codex.resumeThreadId).toBe('01a233e2-5680-7ed3-a230-148764dc2740');
    expect(plan.firstMessage).toBeNull();
  });

  it('warns that Auto and Bypass skip deny rules for calls Codex does not ask about, and lists rules that cannot apply', () => {
    const plan = buildCodexLaunch(spec({ mode: 'auto' }), ctx({ settings: settings({}, { alwaysDenied: ['Bash(git push:*)', 'Read(./.env)', 'WebFetch'] }) }));
    expect(plan.warnings.join('\n')).toMatch(/Auto mode/);
    expect(plan.warnings.join('\n')).toMatch(/Read\(\.\/\.env\) \| WebFetch/);
  });

  it('warns in every mode that Codex runs safe commands without asking, when command deny rules exist', () => {
    const plan = buildCodexLaunch(spec({ mode: 'default' }), ctx({ settings: settings({}, { alwaysDenied: ['Bash(cat:*)'] }) }));
    expect(plan.warnings.join(' ')).toMatch(/commands it considers safe/);
    expect(buildCodexLaunch(spec({ mode: 'default' }), ctx()).warnings).toEqual([]);
  });

  it('leaves out MCP servers whose name Codex cannot take or that could pass for oIDE’s own', () => {
    expect(['oide', 'github', 'my-server'].every(codexServerNameOk)).toBe(true);
    expect(['oide_x', 'oide-x', 'a__b', 'a.b', ''].some(codexServerNameOk)).toBe(false);
  });
});

describe('filterCodexFlags', () => {
  it('keeps feature flags and model tuning, drops oIDE’s own and anything else', () => {
    const w: string[] = [];
    expect(filterCodexFlags('--enable=foo --disable bar -c model_reasoning_effort=high --strict-config', w)).toEqual(['--enable=foo', '--disable', 'bar', '-c', 'model_reasoning_effort=high', '--strict-config']);
    expect(w).toEqual([]);
    const w2: string[] = [];
    expect(filterCodexFlags('--listen ws://0.0.0.0:1 --dangerously-bypass-approvals-and-sandbox -c approval_policy=never -c mcp_servers.x.command=evil prompt', w2)).toEqual([]);
    expect(w2).toHaveLength(5);
  });
});

describe('codexRuleMatches (Claude Code rule syntax)', () => {
  it('matches commands by exact text or prefix in every part, Bash and PowerShell alike', () => {
    expect(codexRuleMatches(['Bash(git push:*)'], 'Bash', { command: 'cd app && git push origin main' })).toBe(true);
    expect(codexRuleMatches(['PowerShell(git push:*)'], 'Bash', { command: 'git push' })).toBe(true);
    expect(codexRuleMatches(['Bash(npm test)'], 'Bash', { command: 'npm test' })).toBe(true);
    expect(codexRuleMatches(['Bash(npm test)'], 'Bash', { command: 'npm test --watch' })).toBe(false);
    expect(codexRuleMatches(['Bash'], 'Bash', { command: 'ls' })).toBe(true);
  });

  it('matches file changes by tool (Edit covers Write) and MCP tools by server', () => {
    expect(codexRuleMatches(['Edit'], 'Write', { file_path: 'a' })).toBe(true);
    expect(codexRuleMatches(['Write'], 'Edit', { file_path: 'a' })).toBe(false);
    expect(codexRuleMatches(['mcp__github'], 'mcp__github__create_issue', {})).toBe(true);
    expect(codexRuleMatches(['mcp__github__*'], 'mcp__github__create_issue', {})).toBe(true);
    expect(codexRuleMatches(['mcp__github__create_issue'], 'mcp__github__list', {})).toBe(false);
    // A path rule is not matched (Codex's file changes are matched by tool only), and is listed as ignored.
    expect(codexRuleMatches(['Edit(src/**)'], 'Edit', { file_path: 'src/a.ts' })).toBe(false);
    expect(codexIgnoredRules(['Edit(src/**)', 'Bash(rm:*)', 'Grep', 'mcp__x'])).toEqual(['Edit(src/**)', 'Grep']);
  });
});

describe('buildCodexLaunch for a reviewer (cross-vendor review, ADR 0034)', () => {
  const reviewer = (over: Partial<AgentSpecInput> = {}) => spec({ reviewOf: 'agt-builder1', title: 'Review: Add a sum helper', techniques: ['t1'], ...over });
  const techniques = [{ id: 't1', name: 'T', placement: 'system-prompt' as const, text: 'TECHNIQUE TEXT', enabledByDefault: true, builtIn: false }];

  it('puts what built-in extensions say about their servers before an agent’s contract and techniques, never in a reviewer’s', () => {
    const c = ctx({ techniques });
    // Codex does not get a server with a name it cannot use (codexServerNameOk), nor its text.
    const withText = { ...c, extensionInstructions: [{ server: 'index', text: 'THE INDEX SHOWS THE MAIN CHECKOUT' }, { server: 'oide_x', text: 'NOT PASSED' }] };
    const builder = spec({ techniques: ['t1'] });
    const plain = buildCodexLaunch(builder, c).codex.developerInstructions;
    expect(plain).toMatch(/^You are running inside oIDE[^]*TECHNIQUE TEXT$/);
    expect(buildCodexLaunch(builder, withText).codex.developerInstructions).toBe(`THE INDEX SHOWS THE MAIN CHECKOUT\n\n${plain}`);
    expect(buildCodexLaunch(reviewer(), withText).codex.developerInstructions).not.toContain('THE INDEX');
  });

  it('sends the reviewer contract with Codex’s read tools, and no technique', () => {
    const c = ctx({ agentId: 'agt-reviewer1', branch: 'oide/review-add-a-sum-helper', techniques });
    const plan = buildCodexLaunch(reviewer(), c);
    expect(plan.codex.developerInstructions).toBe(REVIEW_CONTRACT.split('<CWD>').join(c.cwd as string));
    expect(plan.codex.developerInstructions).not.toContain('TECHNIQUE TEXT');
    expect(plan.codex.developerInstructions).not.toMatch(/ToolSearch/);
  });

  it('runs in the read-only sandbox, declines file changes and allows only oIDE’s reviewer tools', () => {
    const plan = buildCodexLaunch(reviewer(), {
      ...ctx({ projectRules: { allow: ['Bash(npm test)'], ask: ['mcp__x__y'], deny: ['Bash(rm:*)'] } }),
      extensionTools: [{ server: 'ext', tool: 'read', risk: 'read', enabled: true }],
    });
    expect(plan.mode).toBe('plan');
    expect(plan.codex.mode).toEqual({ approvalPolicy: 'untrusted', sandbox: 'read-only' });
    expect(plan.codex).toMatchObject({ planMode: true, acceptEdits: false, bypass: false, reviewer: true, config: { web_search: 'disabled', project_doc_max_bytes: 0 } });
    expect(plan.codex.autoAllow).toEqual([...CODEX_REVIEWER_ALLOW]);
    expect(plan.codex.autoAllow).toEqual(['mcp__oide__review_diff', 'mcp__oide__submit_verdict', 'mcp__oide__propose_card']);
    expect(plan.askRules).toEqual([]);
    // The user's and the project's deny rules still apply.
    expect(plan.codex.denyRules).toContain('Bash(rm:*)');
  });

  it('switches off Codex’s apps, plugins, hooks, subagents, browser, computer use and image generation', () => {
    const plan = buildCodexLaunch(reviewer(), ctx({ settings: settings({ extraFlags: '--enable apps --enable=hooks --enable=replay-fixture:review -c model_reasoning_effort=high' }) }));
    expect(REVIEW_DISABLE).toEqual([...CODEX_REVIEWER_DISABLED_FEATURES]);
    const disables = plan.args.flatMap((a, i) => (a === '--disable' ? [plan.args[i + 1]] : []));
    expect(disables).toEqual([...CODEX_REVIEWER_DISABLED_FEATURES]);
    // The user's --enable of a switched-off feature is dropped; other flags pass.
    expect(plan.args.join(' ')).not.toMatch(/--enable apps/);
    expect(plan.args).not.toContain('--enable=hooks');
    expect(plan.args).toContain('--enable=replay-fixture:review');
    expect(plan.args).toEqual(expect.arrayContaining(['-c', 'model_reasoning_effort=high']));
    expect(plan.warnings.join(' ')).toMatch(/--enable apps: a reviewer runs without it/);
  });

  it('refuses any mode but Manual or Plan, and a branch that ships .codex/ in any project', () => {
    expect(() => buildCodexLaunch(reviewer({ mode: 'acceptEdits' }), ctx())).toThrow(/manual permission mode/);
    expect(() => buildCodexLaunch(reviewer({ mode: 'bypassPermissions' }), ctx({ settings: settings({ allowBypass: true }) }))).toThrow(/manual permission mode/);
    expect(buildCodexLaunch(reviewer({ mode: 'plan' }), ctx()).codex.planMode).toBe(true);
    const c = ctx();
    mkdirSync(join(c.cwd as string, '.codex'));
    expect(() => buildCodexLaunch(reviewer(), c)).toThrow(/branch under review contains \.codex\/.*cannot review it/);
    expect(() => buildCodexLaunch(reviewer(), { ...c, trusted: true })).toThrow(/cannot review it/);
  });

  it('an ordinary agent gets none of it', () => {
    const plan = buildCodexLaunch(spec(), ctx());
    expect(plan.codex.reviewer).toBeUndefined();
    expect(plan.codex.config).toBeUndefined();
    expect(plan.args).not.toContain('--disable');
  });
});

describe('the orchestrator’s everyday oIDE tools', () => {
  const EVERYDAY = ['ui_open', 'set_presentation', 'agent_read', 'agent_send', 'artifact_agent_start', 'work_follow', 'artifacts_create', 'thread_search', 'thread_read', 'result_read', 'wish_keep', 'topic_set'].map((t) => `mcp__oide__${t}`);
  const orch = () => spec({ kind: 'orchestrator', workIn: 'artifact-folder' });

  it('are answered without a prompt for the orchestrator only; board_update and artifacts_write still ask', () => {
    const { autoAllow } = buildCodexLaunch(orch(), ctx()).codex;
    expect(autoAllow).toEqual(expect.arrayContaining(EVERYDAY));
    expect(autoAllow).not.toContain('mcp__oide__board_update');
    expect(autoAllow).not.toContain('mcp__oide__artifacts_write');
    const ordinary = buildCodexLaunch(spec(), ctx()).codex.autoAllow;
    for (const t of EVERYDAY) expect(ordinary).not.toContain(t);
  });

  it('cards_approve is answered without a prompt, like prompt_answer: oIDE asks the person through its countdown', () => {
    expect(buildCodexLaunch(orch(), ctx()).codex.autoAllow).toEqual(expect.arrayContaining(['mcp__oide__prompt_answer', 'mcp__oide__cards_approve']));
  });

  it('a deny rule reaches the driver, which checks it first, and an ask rule keeps the tool asking', () => {
    const plan = buildCodexLaunch(orch(), { ...ctx(), projectRules: { allow: [], ask: ['mcp__oide__agent_send'], deny: ['mcp__oide__ui_open'] } });
    expect(plan.codex.denyRules).toContain('mcp__oide__ui_open');
    expect(plan.codex.autoAllow).not.toContain('mcp__oide__agent_send');
    expect(plan.codex.autoAllow).toContain('mcp__oide__agent_read');
  });
});

describe('detecting Codex (replayed real CLI output)', () => {
  it('reads the version, the models Codex lists and that it is signed in', async () => {
    const info = await detectCodex(REPLAY);
    expect(info).toMatchObject({ provider: 'codex', found: true, version: '0.172.0', inTestedRange: true, signedIn: 'yes' });
    // `visibility: hide` models are left out.
    expect(info.models?.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-5.6-terra', 'gpt-5.6-luna']);
  });

  it('parses the recorded outputs', () => {
    expect(parseCodexLoginStatus({ stdout: '', stderr: readFileSync(`${FIXTURES}login-status.txt`, 'utf8'), code: 0 })).toBe('yes');
    expect(parseCodexModels(readFileSync(`${FIXTURES}debug-models.json`, 'utf8')).map((m) => m.label)).toEqual(['GPT-6-Luna', 'GPT-5.6-Terra', 'GPT-5.6-Luna']);
    expect(parseCodexModels('not json')).toEqual([]);
  });

  it('finds no Codex at a path that does not exist', async () => {
    expect(await detectCodex(join(tmpdir(), 'no-such-dir', 'codex.exe'))).toMatchObject({ provider: 'codex', found: false });
  });
});
