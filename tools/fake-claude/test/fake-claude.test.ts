import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BIN = fileURLToPath(new URL('../bin/fake-claude.mjs', import.meta.url));
const BASE = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json'];

function run(args: string[], stdin: string[], env: Record<string, string> = {}, cwd = mkdtempSync(join(tmpdir(), 'fake-'))): Promise<{ lines: Array<Record<string, unknown>>; code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    for (const l of stdin) child.stdin.write(`${l}\n`);
    child.stdin.end();
    child.on('close', (code) => resolve({ code, stdout: out, lines: out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)) }));
  });
}
const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });

describe('fake-claude', () => {
  it('answers --version and --help like the real CLI', async () => {
    expect((await run(['--version'], [])).stdout).toBe('2.1.325 (Claude Code)\n');
    expect((await run(['--help'], [])).stdout).toMatch(/--permission-prompt-tool/);
  });

  it('replays a basic turn and /compact, echoing --session-id', async () => {
    const { lines, code } = await run([...BASE, '--session-id', 'sid-1', '--include-partial-messages'], [user('hi'), user('/compact')]);
    expect(code).toBe(0);
    expect(lines[0]).toMatchObject({ type: 'system', subtype: 'init', session_id: 'sid-1' });
    expect(lines.some((l) => l.type === 'stream_event')).toBe(true);
    expect(lines.filter((l) => l.type === 'result')).toHaveLength(2);
    expect(lines.some((l) => l.type === 'system' && l.subtype === 'compact_boundary')).toBe(true);
  });

  it('uses --fake-scenario per turn and replays real fixtures', async () => {
    const { lines } = await run([...BASE, '--fake-scenario', 'replay:real-resume.jsonl,rate-limit'], [user('one'), user('two')]);
    const results = lines.filter((l) => l.type === 'result');
    expect(results[0]).toMatchObject({ is_error: false });
    expect(results[1]).toMatchObject({ is_error: true, api_error_status: 429 });
    expect(lines.some((l) => l.type === 'rate_limit_event' && (l.rate_limit_info as { status: string }).status === 'rejected')).toBe(true);
  });

  it('rejects invalid permission modes and exits with the crash code', async () => {
    expect((await run([...BASE, '--permission-mode', 'bogus'], [])).code).toBe(1);
    expect((await run([...BASE, '--fake-scenario', 'crash', '--fake-exit-code', '5'], [user('x')])).code).toBe(5);
  });

  it('answers interrupt and set_permission_mode control requests', async () => {
    const { lines } = await run([...BASE, '--fake-scenario', 'basic'], [JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'set_permission_mode', mode: 'plan' } }), JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'set_permission_mode', mode: 'nope' } })]);
    expect(lines[0]).toMatchObject({ type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: { mode: 'plan' } } });
    expect(lines.find((l) => (l.response as { request_id?: string } | undefined)?.request_id === 'r2')).toMatchObject({ response: { subtype: 'error' } });
  });

  it('accepts image content blocks like the real CLI and refuses malformed ones with a 400', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    const img = (media_type: string, data = png) => ({ type: 'image', source: { type: 'base64', media_type, data } });
    const msg = (content: unknown[]) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
    const { lines } = await run([...BASE, '--fake-scenario', 'basic'], [msg([img('image/png'), { type: 'text', text: 'what is this?' }]), msg([img('image/svg+xml'), { type: 'text', text: 'and this?' }])]);
    const results = lines.filter((l) => l.type === 'result');
    expect(results[0]).toMatchObject({ is_error: false, result: 'Hello from fake-claude. You said: what is this? [1 image: image/png, 70 bytes]' });
    expect(results[1]).toMatchObject({ is_error: true, api_error_status: 400 });
  });

  describe('a growing context (--fake-context)', () => {
    type Usage = Record<'input_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens', number>;
    const calls = (lines: Array<Record<string, unknown>>) => lines.filter((l) => l.type === 'assistant').map((l) => (l.message as { usage: Usage }).usage);
    const context = (u: Usage) => u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;

    it('grows with the messages, tool inputs, answers and replies of the session, and starts over after /compact', async () => {
      const script = join(mkdtempSync(join(tmpdir(), 'fake-')), 'script.json');
      writeFileSync(script, JSON.stringify({ turns: [{ ends: 'Read it.', calls: [{ tool: 'Read', input: { file_path: 'a' }, answer: 4_000 }], say: 'y'.repeat(400) }] }));
      const args = [...BASE, '--fake-scenario', 'script', '--fake-script', script, '--permission-mode', 'bypassPermissions', '--fake-context', '30000'];
      const first = `${'x'.repeat(792)}Read it.`;
      const { lines } = await run(args, [user(first), user('x'.repeat(40)), user('/compact'), user('x'.repeat(80))]);
      const used = calls(lines);
      // Four characters are one token: the message; its input {"file_path":"a"} (17) and the answer; the reply and the next message; then only the last one.
      expect(used.map(context)).toEqual([30_200, 31_204, 31_314, 30_020]);
      // Only what is new is written to the cache.
      expect(used.map((u) => u.cache_read_input_tokens)).toEqual([0, 30_200, 31_204, 0]);
      expect(lines.filter((l) => l.type === 'result').map((l) => l.result)).toEqual(['y'.repeat(400), 'Done.', '', 'Done.']);
      // Another process is another session; and characters per token can be given.
      const again = await run([...args.slice(0, -1), '30000:2'], [user('x'.repeat(40))]);
      expect(calls(again.lines).map(context)).toEqual([30_020]);
    });

    it('is off unless asked for: the same fixed numbers whatever came in', async () => {
      const numbers = async (text: string) => calls((await run([...BASE, '--fake-scenario', 'basic'], [user(text), user(text)])).lines).map(context);
      expect(await numbers('x'.repeat(40_000))).toEqual(await numbers('hi'));
      expect(await numbers('hi')).toEqual([13_403, 13_403, 14_403, 14_403]);
    });
  });

  it('a [fake-scenario:<name>] marker in the message picks that turn’s scenario', async () => {
    const { lines } = await run([...BASE, '--fake-scenario', 'basic'], [user('[fake-scenario:rate-limit] go'), user('plain')]);
    const results = lines.filter((l) => l.type === 'result');
    expect(results[0]).toMatchObject({ is_error: true, api_error_status: 429 });
    expect(results[1]).toMatchObject({ is_error: false });
  });

  it('the verification gate’s send-backs pick fix-checks and fix-review, which write their fix in cwd', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'fake-'));
    const checks = '[Sent by oIDE] Checks failed on your work: please fix them in your worktree.\n\n… did not pass (round 2 of 3). …';
    const review = 'Review feedback on your changes. Address each comment below.\n\nOverall note: [Sent by oIDE] An independent reviewer found problems in your work (round 1 of 3). …';
    const { lines, code } = await run([...BASE, '--fake-scenario', 'basic', '--permission-mode', 'bypassPermissions'], [user(checks), user(review), user('Review feedback on your changes. Address each comment below.')], {}, cwd);
    expect(code).toBe(0);
    expect(readFileSync(join(cwd, 'fixed.txt'), 'utf8')).toBe('fixed in round 2\n');
    expect(existsSync(join(cwd, 'review-fixed.txt'))).toBe(true);
    const tools = lines.filter((l) => l.type === 'assistant').flatMap((l) => (l.message as { content: Array<{ type: string; name?: string }> }).content).filter((b) => b.type === 'tool_use').map((b) => b.name);
    expect(tools.filter((n) => n === 'mcp__oide__submit_for_review')).toHaveLength(2);
    // Review feedback a person sent (no oIDE note) keeps the scenario list.
    expect(lines.filter((l) => l.type === 'result').at(-1)).toMatchObject({ result: expect.stringMatching(/^Hello from fake-claude/) });
  });

  describe('video export agent (ADR 0052)', () => {
    /** A stdio MCP server named `oide` that answers every tool call and appends its arguments to `log`. */
    function oideStub(dir: string, log: string): string {
      const file = join(dir, 'oide-stub.mjs');
      writeFileSync(
        file,
        [
          "import { appendFileSync } from 'node:fs';",
          "import { createInterface } from 'node:readline';",
          "const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');",
          "createInterface({ input: process.stdin }).on('line', (l) => {",
          '  const m = JSON.parse(l);',
          '  if (m.id === undefined) return;',
          "  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'oide', version: '0' } } });",
          "  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'video_export_finish', inputSchema: { type: 'object' } }] } });",
          `  appendFileSync(${JSON.stringify(log)}, JSON.stringify(m.params) + '\\n');`,
          "  send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Saved take' }] } });",
          '});',
        ].join('\n'),
      );
      return JSON.stringify({ mcpServers: { oide: { type: 'stdio', command: process.execPath, args: [file] } } });
    }
    const contract = 'You are running inside oIDE as the video export agent "Video of Landing" (oIDE agent id a1). The design has the oIDE artifact id "art-1". oIDE copied its files to design/.';
    const brief = (voice: boolean) =>
      [
        'Make a 15-second product video of the design "Landing" (oIDE artifact `art-1`).',
        '- Length: 15 seconds.',
        '- Aspect: 9:16, rendered at 1080×1920 pixels, 30 fps, H.264 MP4.',
        ...(voice ? ['2. Run `npm install kokoro-js` in this folder, then `node tools/speak.mjs --voice af_heart --speed 1.1 --in video/voiceover.json --out video/project/public/voice`.'] : []),
      ].join('\n');
    const calls = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { name: string; arguments: Record<string, unknown> }) : []);

    it('first turn writes the deliverables and finishes "First cut"; a reply shortens the intro and finishes again', async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'fake-video-'));
      mkdirSync(join(cwd, 'tools'));
      writeFileSync(join(cwd, 'tools', 'speak.mjs'), '// helper\n');
      const log = join(cwd, 'calls.jsonl');
      const { code, lines } = await run([...BASE, '--permission-mode', 'acceptEdits', '--allowedTools', 'mcp__oide__video_export_finish', '--append-system-prompt', contract, '--mcp-config', oideStub(cwd, log)], [user(`${brief(true)}
[fake-scenario:video-export]`), user('Make the intro shorter')], {}, cwd);
      expect(code).toBe(0);
      const mp4 = readFileSync(join(cwd, 'video/out/video.mp4'));
      expect(mp4.subarray(4, 8).toString('latin1')).toBe('ftyp');
      expect(readFileSync(join(cwd, 'video/project/public/voice/intro.wav')).subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(readFileSync(join(cwd, 'video/storyboard.md'), 'utf8')).toContain('af_heart at speed 1.1');
      expect(readFileSync(join(cwd, 'video/README.md'), 'utf8')).toMatch(/colours/);
      const content = readFileSync(join(cwd, 'video/project/src/content.ts'), 'utf8');
      expect(content).toContain('revision: 2,');
      expect(content).toContain("id: 'intro', seconds: 3,");
      expect(content).toContain('width: 1080, height: 1920');
      // scenes.json follows content.ts: the same three ids, the intro a second shorter after the reply.
      const scenes = JSON.parse(readFileSync(join(cwd, 'video/scenes.json'), 'utf8')) as Array<{ id: string; startSec: number; endSec: number; narration?: string }>;
      expect(scenes.map((s) => [s.id, s.startSec, s.endSec])).toEqual([
        ['intro', 0, 3],
        ['features', 3, 11],
        ['closing', 11, 14],
      ]);
      expect(scenes[0]?.narration).toBe('Meet Landing.');
      expect(calls(log).map((c) => c.arguments)).toEqual([
        { id: 'art-1', ok: true, note: 'First cut' },
        { id: 'art-1', ok: true, note: 'Shorter intro' },
      ]);
      expect(lines.filter((l) => l.type === 'result')[0]).toMatchObject({ result: expect.stringContaining('voice af_heart at speed 1.1') });
    });

    it('without its voice helper it finishes with ok: false; the failure fixture names the network', async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'fake-video-'));
      const log = join(cwd, 'calls.jsonl');
      await run([...BASE, '--permission-mode', 'acceptEdits', '--allowedTools', 'mcp__oide__video_export_finish', '--append-system-prompt', contract, '--mcp-config', oideStub(cwd, log)], [user(`${brief(true)}
[fake-scenario:video-export]`)], {}, cwd);
      expect(calls(log).map((c) => c.arguments)).toEqual([{ id: 'art-1', ok: false, reason: 'tools/speak.mjs is not in my folder, so I cannot make the voice-over.' }]);
      expect(existsSync(join(cwd, 'video'))).toBe(false);

      const cwd2 = mkdtempSync(join(tmpdir(), 'fake-video-'));
      const log2 = join(cwd2, 'calls.jsonl');
      await run([...BASE, '--allowedTools', 'mcp__oide__video_export_finish', '--append-system-prompt', contract, '--mcp-config', oideStub(cwd2, log2)], [user(`${brief(true)}\n[fake-scenario:video-export-fail]`), user('Try again')], {}, cwd2);
      expect(calls(log2).map((c) => c.arguments)).toEqual([
        { id: 'art-1', ok: false, reason: "Couldn't download the voice model: no network." },
        { id: 'art-1', ok: false, reason: "Couldn't download the voice model: no network." },
      ]);
    });
  });

  describe('research agent (ADR 0056)', () => {
    /**
     * A stdio MCP server named `oide`: artifacts_read answers the record's skeleton, artifacts_write a new version,
     * permission_prompt answers an AskUserQuestion with the first option of each question. Calls go to `log`.
     */
    function oideStub(dir: string, log: string): string {
      const file = join(dir, 'oide-stub.mjs');
      writeFileSync(
        file,
        [
          "import { appendFileSync } from 'node:fs';",
          "import { createInterface } from 'node:readline';",
          "const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');",
          'let version = 1;',
          "const text = (id, t) => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: t }] } });",
          "createInterface({ input: process.stdin }).on('line', (l) => {",
          '  const m = JSON.parse(l);',
          '  if (m.id === undefined) return;',
          "  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'oide', version: '0' } } });",
          "  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: ['artifacts_read', 'artifacts_write', 'permission_prompt'].map((name) => ({ name, inputSchema: { type: 'object' } })) } });",
          `  appendFileSync(${JSON.stringify(log)}, JSON.stringify(m.params) + '\\n');`,
          '  const { name, arguments: a } = m.params;',
          "  if (name === 'artifacts_read') return text(m.id, JSON.stringify({ meta: { id: a.id, title: 'Research: Should we add SSO?', kind: 'doc', version }, content: '# Research: Should we add SSO?\\n' }));",
          "  if (name === 'artifacts_write') return text(m.id, JSON.stringify({ ok: true, version: ++version }));",
          '  if (name === \'permission_prompt\') {',
          '    const answers = Object.fromEntries(a.input.questions.map((q) => [q.question, q.options[0].label]));',
          "    return text(m.id, JSON.stringify({ behavior: 'allow', updatedInput: { ...a.input, answers } }));",
          '  }',
          "  text(m.id, 'unknown tool');",
          '});',
        ].join('\n'),
      );
      return JSON.stringify({ mcpServers: { oide: { type: 'stdio', command: process.execPath, args: [file] } } });
    }
    const contract = 'You are running inside oIDE as the research agent "Research: SSO" (oIDE agent id a1) of one oIDE research record. Your research record has the oIDE artifact id "rec-1".';
    const brief = (tag: string) => `Research this question for the person.\n\n## The question\n\nShould we add SSO? [fake-scenario:${tag}]\n\n## How to research\n\n1. Read the record.`;
    const calls = (log: string) => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { name: string; arguments: Record<string, unknown> });
    const args = (cwd: string, log: string, mode = 'auto') => [...BASE, '--permission-mode', mode, '--permission-prompt-tool', 'mcp__oide__permission_prompt', '--allowedTools', 'mcp__oide__artifacts_read', 'mcp__oide__artifacts_write', '--append-system-prompt', contract, '--mcp-config', oideStub(cwd, log)];

    it('research: reads the record, writes doc.md and sources.md in one write, closes; a follow-up adds a line under Next steps', async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'fake-research-'));
      const log = join(cwd, 'calls.jsonl');
      const { code, lines } = await run(args(cwd, log), [user(brief('research')), user('Also look at SCIM provisioning')], {}, cwd);
      expect(code).toBe(0);
      const c = calls(log);
      expect(c.map((x) => x.name)).toEqual(['artifacts_read', 'artifacts_write', 'artifacts_write']);
      expect(c[0]!.arguments).toEqual({ id: 'rec-1' });
      const files = c[1]!.arguments.files as Array<{ path: string; content: string }>;
      expect(files.map((f) => f.path)).toEqual(['doc.md', 'sources.md']);
      const doc = files[0]!.content;
      for (const h of ['## Question', '## Summary', '## Findings', '## Open questions', '## Next steps']) expect(doc).toContain(h);
      expect(doc).toContain('Should we add SSO?');
      expect(doc).not.toContain('fake-scenario');
      expect(doc).toMatch(/## Findings\n\n- .*\[S1\]/);
      expect(files[1]!.content).toMatch(/^\[S1\] /m);
      // The follow-up: an edit, not a rewrite, under Next steps.
      expect(c[2]!.arguments).toMatchObject({ id: 'rec-1', edits: [{ path: 'doc.md', oldString: '- Plan cards for the first step on a board.', newString: '- Plan cards for the first step on a board.\n- Follow-up: Also look at SCIM provisioning' }] });
      expect(c[2]!.arguments.files).toBeUndefined();
      const results = lines.filter((l) => l.type === 'result');
      expect(results[0]).toMatchObject({ is_error: false, result: expect.stringMatching(/^Done: the record has the summary/) });
      expect(results[1]).toMatchObject({ is_error: false, result: 'Added a next step to the record (v3).' });
    });

    it('research-question: asks AskUserQuestion through the prompt tool, then writes with the answer (also in Plan mode)', async () => {
      for (const mode of ['default', 'plan']) {
        const cwd = mkdtempSync(join(tmpdir(), 'fake-research-'));
        const log = join(cwd, 'calls.jsonl');
        const { code, lines } = await run(args(cwd, log, mode), [user(brief('research-question'))], {}, cwd);
        expect(code, mode).toBe(0);
        const c = calls(log);
        expect(c.map((x) => x.name), mode).toEqual(['artifacts_read', 'permission_prompt', 'artifacts_write']);
        expect(c[1]!.arguments).toMatchObject({ tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which part of the product should the research cover?' }] } });
        const toolResults = lines.filter((l) => l.type === 'user').flatMap((l) => (l.message as { content: Array<{ type: string; content?: unknown }> }).content).filter((b) => b.type === 'tool_result');
        expect(toolResults[1]).toMatchObject({ content: 'User has answered your questions: "Which part of the product should the research cover?"="The desktop app". You can now continue with the user\'s answers in mind.' });
        const doc = (c[2]!.arguments.files as Array<{ content: string }>)[0]!.content;
        expect(doc).toContain('within The desktop app');
        expect(lines.filter((l) => l.type === 'result').at(-1)).toMatchObject({ is_error: false });
      }
    });
  });

  it('starts a stdio MCP server from --mcp-config and calls its tool by the CLI name (mcp-tool)', async () => {
    const server = fileURLToPath(new URL('../../../test/gates/fixtures/ext-textkit/server.mjs', import.meta.url));
    const config = JSON.stringify({ mcpServers: { textkit: { type: 'stdio', command: process.execPath, args: [server] } } });
    const { lines, code } = await run([...BASE, '--fake-scenario', 'mcp-tool', '--mcp-config', config, '--permission-mode', 'bypassPermissions'], [user('[fake-tool:mcp__textkit__text_reverse] [fake-args:{"text":"abc"}]')]);
    expect(code).toBe(0);
    const results = lines.filter((l) => l.type === 'user' && Array.isArray((l.message as { content?: unknown }).content));
    const toolResults = results.flatMap((l) => (l.message as { content: Array<{ type: string; content?: unknown; is_error?: boolean }> }).content).filter((b) => b.type === 'tool_result');
    expect(toolResults.at(-1)).toMatchObject({ content: expect.stringMatching(/^textkit pid \d+: cba$/) });
    expect(toolResults.at(-1)?.is_error).toBeUndefined();
    expect(lines.find((l) => l.type === 'result')).toMatchObject({ is_error: false, result: expect.stringContaining('cba') });
  });
});
