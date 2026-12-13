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
