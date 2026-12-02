import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AgentSpec, Settings, type AgentSpecInput, type CliInfo } from '@oide/protocol';
import { detectCodex, parseCodexLoginStatus, parseCodexModels } from '../cli.js';
import { buildCodexLaunch, codexMcpConfig, codexServerNameOk, filterCodexFlags } from './launch.js';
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
  it('runs `codex app-server` with the contract, oIDE’s MCP server and the mode as thread settings', () => {
    const plan = buildCodexLaunch(spec(), { ...ctx(), acpServers: [{ type: 'http', name: 'oide', url: 'http://127.0.0.1:1/mcp/agt-1', headers: [{ name: 'X-Oide-Secret', value: 'sek' }] }] });
    expect(plan.args.at(-1)).toBe('app-server');
    expect(plan.codex.mode).toEqual({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    expect(plan.codex.developerInstructions).toMatch(/oIDE contract/);
    expect(plan.codex.developerInstructions).toContain('mcp__oide__submit_for_review');
    expect(plan.codex.developerInstructions).not.toMatch(/ToolSearch/);
    expect(plan.codex.model).toBeUndefined();
    expect(plan.codex.autoAllow).toContain('mcp__oide__submit_for_review');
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

  it('refuses the project folder, custom models, accounts, strategies, reviewers and Bypass unless allowed', () => {
    expect(() => buildCodexLaunch(spec({ workIn: 'project-folder' }), ctx())).toThrow(/worktree/);
    expect(() => buildCodexLaunch(spec({ customModel: { id: 'm' } }), ctx())).toThrow(/custom model/);
    expect(() => buildCodexLaunch({ ...spec(), accountId: 'acc-2' } as AgentSpec, ctx())).toThrow(/Codex sign-in/);
    expect(() => buildCodexLaunch(spec({ reviewOf: 'agt-0' }), ctx())).toThrow(/cannot review/);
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
