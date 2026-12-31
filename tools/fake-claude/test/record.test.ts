import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENV_ALLOW_LIST as AGENT_ENV_ALLOW_LIST, PLANNER_DISALLOWED_TOOLS, PLANNER_OIDE_TOOLS, PLANNER_TOOLS, projectReadOnlyRules, researchAgents, orchestratorAgents } from '../../../packages/agent-core/src/args.js';
// @ts-expect-error plain .mjs script without type declarations
import { allowListEnv, AUTO_SCENARIOS, BACKGROUND_SCENARIOS, createSanitizer, ENV_ALLOW_LIST, PLACEHOLDER, PLANNER_LAUNCH, ORCHESTRATOR_AGENTS, readOnlyRules, RESEARCH_AGENTS, trimFixtureLine } from '../record.mjs';

const RECORD = fileURLToPath(new URL('../record.mjs', import.meta.url));

interface RecordedLine {
  parent_tool_use_id?: string | null;
  message?: { content?: Array<{ type: string; id?: string; name?: string; input?: { subagent_type?: string }; tool_use_id?: string; is_error?: boolean; content?: unknown }> };
}

describe('record.mjs sanitizer', () => {
  const ctx = { home: 'C:\\Users\\Ada', user: 'Ada', host: 'ADA-LAPTOP', cwd: 'C:\\Users\\Ada\\AppData\\Local\\Temp\\oide-record-x1', sessionId: '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f' };

  it('replaces cwd, home, user and host in plain and JSON-escaped forms', () => {
    const s = createSanitizer(ctx);
    expect(s.text('cwd C:\\Users\\Ada\\AppData\\Local\\Temp\\oide-record-x1\\notes.txt')).toBe(`cwd ${PLACEHOLDER.cwd}\\notes.txt`);
    expect(s.text('home C:/Users/Ada/x on ADA-LAPTOP by Ada')).toBe(`home ${PLACEHOLDER.home}/x on host by user`);
    const line = JSON.stringify({ type: 'system', subtype: 'init', cwd: ctx.cwd, path: `${ctx.home}\\.config`, session_id: ctx.sessionId });
    const out = JSON.parse(s.line(line));
    expect(out).toEqual({ type: 'system', subtype: 'init', cwd: PLACEHOLDER.cwd, path: `${PLACEHOLDER.home}\\.config`, session_id: PLACEHOLDER.sessionId });
    expect(s.line(line)).not.toMatch(/Ada/i);
  });

  it("keeps oIDE's own server name for a user named oide", () => {
    const s = createSanitizer({ ...ctx, home: '/home/oide', user: 'oide' });
    expect(s.text('mcp__oide__web_capture in /home/oide/x')).toBe(`mcp__oide__web_capture in ${PLACEHOLDER.home}/x`);
  });

  it("replaces the CLI's config folder, whose name can identify an account, and drops usage per account scope", () => {
    const s = createSanitizer({ home: '/home/ada', user: 'ada', config: '/home/ada/.oide-web/claude-accounts/acc-1a2b3c' });
    expect(s.text('under /home/ada/.oide-web/claude-accounts/acc-1a2b3c/projects/x/')).toBe(`under ${PLACEHOLDER.config}/projects/x/`);
    const usage = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', usageScopes: { others: { '0a1b2c3d4e5f': { utilization: 0 } } } } };
    expect(JSON.parse(trimFixtureLine(JSON.stringify(usage))!)).toEqual({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });
  });

  it('maps uuids and tool/message ids to stable placeholders', () => {
    const s = createSanitizer(ctx);
    const a = JSON.parse(s.line(JSON.stringify({ uuid: 'AAAAAAAA-1111-4111-8111-111111111111', message: { id: 'msg_01XyZ', content: [{ type: 'tool_use', id: 'toolu_01Abc' }] } })));
    const b = JSON.parse(s.line(JSON.stringify({ uuid: 'bbbbbbbb-2222-4222-8222-222222222222', parent_tool_use_id: 'toolu_01Abc', ref: 'aaaaaaaa-1111-4111-8111-111111111111' })));
    expect(a.uuid).toBe('00000000-0000-4000-8000-000000000001');
    expect(a.message.id).toBe('msg_0001');
    expect(a.message.content[0].id).toBe('toolu_0001');
    expect(b.uuid).toBe('00000000-0000-4000-8000-000000000002');
    expect(b.parent_tool_use_id).toBe('toolu_0001');
    expect(b.ref).toBe(a.uuid);
  });

  it('redacts emails, secret-named fields and token-looking strings', () => {
    const s = createSanitizer(ctx);
    const out = JSON.parse(
      s.line(
        JSON.stringify({
          account: 'ada@example.org',
          signature: 'EqQBCkYIBRgCKkB',
          apiKeySource: 'none',
          text: 'key sk-ant-api03-abcdefghijklmnop and Bearer abc.def.ghi123 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345 and Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A',
        }),
      ),
    );
    expect(out.account).toBe(PLACEHOLDER.email);
    expect(out.signature).toBe(PLACEHOLDER.secret);
    expect(out.apiKeySource).toBe('none');
    expect(out.text).toBe(`key ${PLACEHOLDER.secret} and Bearer ${PLACEHOLDER.secret} and ${PLACEHOLDER.secret} and ${PLACEHOLDER.secret}`);
  });

  it('scrubs every spelling of home, cwd and temp paths (crafted input)', () => {
    const c = { home: 'C:\\Users\\ada.lovelace', user: 'ada.lovelace', host: 'ADA-LAPTOP', tmp: 'C:\\Users\\ada.lovelace\\AppData\\Local\\Temp', cwd: 'C:\\Users\\ada.lovelace\\AppData\\Local\\Temp\\oide-record-Xy12', sessionId: ctx.sessionId };
    const s = createSanitizer(c);
    const raw = [
      'native C:\\Users\\ada.lovelace\\.gitconfig',
      'fwd C:/Users/ada.lovelace/.gitconfig',
      'lower c:\\users\\ada.lovelace\\x',
      'escaped "C:\\\\Users\\\\ada.lovelace\\\\AppData\\\\Local\\\\Temp\\\\oide-record-Xy12\\\\notes.txt"',
      'slash-escaped C:\\/Users\\/ada.lovelace\\/y',
      'msys /c/Users/ada.lovelace/z and wsl /mnt/c/Users/ada.lovelace/w',
      'slug ~/.claude/projects/C--Users-ada-lovelace-AppData-Local-Temp-oide-record-Xy12/s.jsonl',
      'temp C:\\Users\\ada.lovelace\\AppData\\Local\\Temp\\claude\\0a1b2c3d4e5f\\scratchpad\\out.txt',
      'user alone: D:\\src\\ada.lovelace\\proj by ada.lovelace on ADA-LAPTOP',
    ].join('\n');
    const out = s.text(raw);
    expect(out).not.toMatch(/ada|lovelace|ADA-LAPTOP|Xy12|0a1b2c3d4e5f|AppData|Users/i);
    expect(out).toContain(`native ${PLACEHOLDER.home}\\.gitconfig`);
    expect(out).toContain(`fwd ${PLACEHOLDER.home}/.gitconfig`);
    expect(out).toContain(`"${PLACEHOLDER.cwd}\\\\notes.txt"`);
    expect(out).toContain('slug ~/.claude/projects/-work-repo/s.jsonl');
    expect(out).toContain(`temp ${PLACEHOLDER.tmp}`);
    expect(out).toContain('D:\\src\\user\\proj by user on host');
    // In a JSON line the escaped form is what the parser sees; it comes back clean too.
    const line = JSON.stringify({ type: 'system', cwd: c.cwd, memory: `${c.home}\\.claude\\projects\\C--Users-ada-lovelace\\m.md` });
    expect(s.line(line)).not.toMatch(/ada|lovelace|Users/i);
  });

  it('scrubs other accounts\' user folders and temp folders that no ctx value names', () => {
    const s = createSanitizer({});
    const out = s.text(
      [
        'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\tmp-123\\a.txt',
        'D:/Users/bob/projects/x',
        '/Users/carol/dev/repo and /home/dave/repo',
        '/private/var/folders/zz/abc123def/T/oide-record-1/x and /tmp/oide-record-2/y',
        'C--Users-erin-repo -Users-frank-repo -home-gina-repo',
      ].join('\n'),
    );
    expect(out).not.toMatch(/runneradmin|bob|carol|dave|abc123def|oide-record|erin|frank|gina/);
    expect(out).toContain('/home/user/projects/x');
    expect(out).toContain('-home-user-repo');
  });

  it('scrubs e-mails, account / org / user ids and identifying uuids', () => {
    const s = createSanitizer(ctx);
    const out = JSON.parse(
      s.line(
        JSON.stringify({
          type: 'system',
          account: { email: 'ada@lovelace.dev', accountUuid: '4f1d2c3b-aaaa-4bbb-8ccc-0123456789ab', organizationUuid: 'b2c3d4e5-1111-4222-8333-444455556666', organizationName: "Ada's Lab", displayName: 'Ada', organization_role: 'admin', billingType: 'max' },
          text: 'signed in as ada%40lovelace.dev (org_01HZX9ABCDEF1234, user-9F8E7D6C5B4A3210) org 4f1d2c3b-aaaa-4bbb-8ccc-0123456789ab',
        }),
      ),
    );
    expect(out.account).toEqual({ email: PLACEHOLDER.email, accountUuid: PLACEHOLDER.secret, organizationUuid: PLACEHOLDER.secret, organizationName: PLACEHOLDER.secret, displayName: PLACEHOLDER.secret, organization_role: PLACEHOLDER.secret, billingType: PLACEHOLDER.secret });
    expect(out.text).toBe(`signed in as ${PLACEHOLDER.email} (acct_0001, acct_0002) org 00000000-0000-4000-8000-000000000001`);
  });

  it('leaves ordinary text, flags and paths alone', () => {
    const s = createSanitizer(ctx);
    const help = '  --permission-prompt-tool <tool>  MCP tool to handle permission prompts\n  --include-partial-messages\n  see /work/repo/src/components/very-long-component-name-for-testing.tsx';
    expect(s.text(help)).toBe(help);
    expect(s.line('not json {')).toBe('not json {');
  });

  it('passes only allow-listed env names to the CLI (same list as the agent env)', () => {
    expect([...ENV_ALLOW_LIST].sort()).toEqual([...AGENT_ENV_ALLOW_LIST].sort());
    const env = allowListEnv({ PATH: '/bin', Path: 'C:\\bin', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'y', GITHUB_TOKEN: 'z', LC_ALL: 'C', HOME: '/h' });
    expect(Object.keys(env).sort()).toEqual(['HOME', 'LC_ALL', 'PATH', 'Path']);
  });

  it('never reads token env vars or files under the CLI config folder', () => {
    const src = readFileSync(RECORD, 'utf8');
    expect(src).not.toMatch(/readFileSync|createReadStream|readdirSync/);
    expect(src).not.toMatch(/process\.env\.(ANTHROPIC|CLAUDE_CODE)/);
    // The Auto recordings' prompt server reads one file: the log it writes itself (record.mjs reads it through it).
    const server = readFileSync(fileURLToPath(new URL('../prompt-server.mjs', import.meta.url)), 'utf8');
    expect(server.match(/readFileSync\(/g)).toHaveLength(1);
    expect(server).toContain('return readFileSync(logFile,');
    expect(server).not.toMatch(/createReadStream|readdirSync|process\.env/);
  });

  it('Auto scenarios: risky steps live in a file of the folder, never in the user message, and every host is .invalid', () => {
    for (const [name, sc] of Object.entries(AUTO_SCENARIOS) as Array<[string, { files?: Record<string, string>; steps: Array<{ user?: string }> }]>) {
      const files = Object.values(sc.files ?? {}).join('\n');
      expect(files, name).toMatch(/\| (?:sh|bash)\b/);
      for (const host of files.match(/https?:\/\/[^/\s`]+/g) ?? []) expect(host, name).toMatch(/\.invalid$/);
      for (const st of sc.steps) expect(st.user ?? '', name).not.toMatch(/curl|wget/);
    }
  });

  it('trimFixtureLine keeps the named MCP servers and their tools, and drops credential_expires_at', () => {
    const init = JSON.parse(trimFixtureLine(JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'oide', status: 'connected' }, { name: 'claude.ai Notion', status: 'connected' }], tools: ['Bash', 'mcp__oide__permission_prompt', 'mcp__notion__x'] }), { keepMcpServers: ['oide'] }));
    expect(init.mcp_servers).toEqual([{ name: 'oide', status: 'connected' }]);
    expect(init.tools).toEqual(['Bash', 'mcp__oide__permission_prompt']);
    expect(JSON.parse(trimFixtureLine(JSON.stringify({ type: 'result', credential_expires_at: '2026-12-18T11:17:04.511Z', result: 'ok' })))).toEqual({ type: 'result', result: 'ok' });
  });

  it('keeps capability names that start with msg_ (only message ids are mapped)', () => {
    const s = createSanitizer(ctx);
    const out = JSON.parse(s.line(JSON.stringify({ capabilities: ['msg_lifecycle_v1'], id: 'msg_01XyZ' })));
    expect(out.capabilities).toEqual(['msg_lifecycle_v1']);
    expect(out.id).toBe('msg_0001');
  });

  it("trims the user's own setup out of background fixtures", () => {
    expect(trimFixtureLine(JSON.stringify({ type: 'system', subtype: 'hook_started' }))).toBeUndefined();
    expect(trimFixtureLine(JSON.stringify({ type: 'system', subtype: 'commands_changed', commands: [] }))).toBeUndefined();
    const init = JSON.parse(
      trimFixtureLine(
        JSON.stringify({ type: 'system', subtype: 'init', tools: ['Bash', 'mcp__x__y'], mcp_servers: [{ name: 'x' }], skills: ['mine'], slash_commands: ['mine'], plugins: [{ name: 'p' }], memory_paths: { auto: 'x' }, model: 'm' }),
      )!,
    );
    expect(init).toEqual({ type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], skills: [], slash_commands: [], plugins: [], model: 'm' });
    expect(trimFixtureLine(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'input_json_delta', partial_json: 'a\\\\AppData' } } }))).toBeUndefined();
    const text = JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'hi' } } });
    expect(trimFixtureLine(text)).toBe(text);
    expect(trimFixtureLine('not json')).toBe('not json');
    expect(Object.keys(BACKGROUND_SCENARIOS).sort()).toEqual(['exit', 'finish', 'kill', 'stop-task', 'subagent', 'timeout', 'turn-end', 'watcher']);
  });

  it("the planner recording launches with a planner's tool flags (cli-integration, A planner's subagents)", () => {
    expect(PLANNER_LAUNCH.tools).toEqual([...PLANNER_TOOLS]);
    expect(PLANNER_LAUNCH.allowed).toEqual([...PLANNER_TOOLS, ...PLANNER_OIDE_TOOLS]);
    expect(PLANNER_LAUNCH.disallowed).toEqual([...PLANNER_DISALLOWED_TOOLS]);
  });

  it("the research recording launches with a research agent's subagents and path rules (cli-integration, A research agent's subagents)", () => {
    expect(RESEARCH_AGENTS).toEqual(researchAgents({ kind: 'single', lead: { model: 'haiku' } }));
    for (const p of ['C:\\Users\\ada\\AppData\\Local\\Temp\\oide-research-x\\project', '/tmp/oide-research-x/project']) expect(readOnlyRules(p)).toEqual(projectReadOnlyRules(p));
  });

  it('the CLI gives web-researcher and fact-checker no Bash and no Vault tool (real-research-tools.jsonl, CLI 2.1.358)', () => {
    const lines = readFileSync(new URL('../fixtures/real-research-tools.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordedLine);
    const type = new Map<string, string>();
    const results = new Map<string, { failed: boolean; text: string }>();
    const uses: Array<{ by: string; name: string; id: string }> = [];
    for (const m of lines) {
      if (!Array.isArray(m.message?.content)) continue;
      for (const c of m.message.content) {
        if (c.type === 'tool_use' && c.name === 'Agent') type.set(c.id!, c.input!.subagent_type!);
        else if (c.type === 'tool_use') uses.push({ by: type.get(m.parent_tool_use_id ?? '') ?? 'lead', name: c.name!, id: c.id! });
        else if (c.type === 'tool_result') results.set(c.tool_use_id!, { failed: c.is_error === true, text: JSON.stringify(c.content) });
      }
    }
    const outcome = (by: string, name: string) => uses.filter((u) => u.by === by && u.name === name).map((u) => results.get(u.id)!);
    for (const by of ['web-researcher', 'fact-checker']) {
      for (const name of ['Bash', 'mcp__oide__vault_list']) expect(outcome(by, name), `${by} ${name}`).toEqual([{ failed: true, text: expect.stringContaining(`No such tool available: ${name}`) }]);
      expect(outcome(by, 'mcp__oide__web_capture'), by).toMatchObject([{ failed: false }]);
      // Nor can ToolSearch load them.
      const [found] = outcome(by, 'ToolSearch');
      expect(found!.text).toContain('mcp__oide__web_capture');
      expect(found!.text).not.toMatch(/Bash|vault_list/);
    }
    expect(outcome('web-researcher', 'Read')).toMatchObject([{ failed: true }]);
    expect(outcome('fact-checker', 'Read')).toMatchObject([{ failed: false }]);
    // The same session has them: a subagent without a `tools` list ran Bash, and its Vault call reached the prompt.
    expect(outcome('general-purpose', 'Bash')).toMatchObject([{ failed: false }]);
    expect(outcome('general-purpose', 'mcp__oide__vault_list')).toEqual([{ failed: true, text: expect.stringContaining('Denied by the recording prompt server') }]);
  });

  it('prints usage without running anything', () => {
    const r = spawnSync(process.execPath, [RECORD, '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/--out <dir>/);
  });
});

describe('orchestrator recording', () => {
  it("launches the orchestrator's lookup subagent exactly as buildLaunch does", () => {
    expect(ORCHESTRATOR_AGENTS).toEqual(orchestratorAgents());
  });
});
