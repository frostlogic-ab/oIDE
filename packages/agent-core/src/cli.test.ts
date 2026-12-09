import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FAKE_CLAUDE, FAKE_CLAUDE_CMD, fixture, tempDir } from '../test/helpers.js';
import { cmdShimTarget, compareVersions, detectCli, figmaConnectorFrom, findOnPath, firstExecutable, inTestedRange, isFigmaServer, knownCliPaths, parseHelpFeatures, parseMcpList, resolveSpawn } from './cli.js';

describe('CLI detection', () => {
  it('parses the real 2.1.325 help into features', () => {
    const f = parseHelpFeatures(fixture('help-2.1.325.txt'));
    expect(f).toMatchObject({
      effort: true,
      'forward-subagent-text': true,
      'include-partial-messages': true,
      'permission-prompt-tool': true,
      agents: true,
      'session-id': true,
      'mode:auto': true,
      'mode:manual': true,
      'mode:default': true,
      'mode:dontAsk': true,
      'mode:bypassPermissions': true,
      'effort:xhigh': true,
      'allow-dangerously-skip-permissions': true,
    });
    expect(parseHelpFeatures('Usage: claude\n  --model <model>')).toMatchObject({ effort: false, 'mode:auto': false });
  });

  it('versions and tested range', () => {
    expect(compareVersions('2.1.325', '2.1.40')).toBe(1);
    expect(compareVersions('2.1.0', '2.1.0')).toBe(0);
    expect(inTestedRange('2.1.325')).toBe(true);
    expect(inTestedRange('1.0.99')).toBe(false);
  });

  it('detects fake-claude (.mjs through node)', async () => {
    const info = await detectCli(FAKE_CLAUDE);
    expect(info).toMatchObject({ found: true, version: '2.1.325', inTestedRange: true, signedIn: 'unknown' });
    expect(info.features['permission-prompt-tool']).toBe(true);
  });

  it('reports not found for a missing binary', async () => {
    expect((await detectCli(join(tempDir(), 'nope.exe'))).found).toBe(false);
  });

  it('knows where the installers put claude (native installer first)', () => {
    expect(knownCliPaths({ HOME: '/Users/jane' }, 'darwin')).toEqual([
      '/Users/jane/.local/bin/claude',
      '/Users/jane/.claude/local/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ]);
    expect(knownCliPaths({ HOME: 'relative' }, 'linux')).toEqual(['/opt/homebrew/bin/claude', '/usr/local/bin/claude']);
    expect(knownCliPaths({ USERPROFILE: 'C:\\Users\\jane' }, 'win32')).toEqual(['C:\\Users\\jane\\.local\\bin\\claude.exe']);
  });

  it.runIf(process.platform !== 'win32')('falls back to the install folders when claude is not on PATH (an app opened from the Dock)', async () => {
    const home = tempDir();
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    const notExecutable = join(home, 'claude-not-executable');
    writeFileSync(notExecutable, '');
    const claude = join(bin, 'claude');
    writeFileSync(claude, '#!/bin/sh\ncase "$1" in --version) echo "2.1.325 (Claude Code)";; --help) echo "Usage: claude [options]";; esac\n');
    chmodSync(claude, 0o755);
    expect(firstExecutable([join(home, 'missing'), notExecutable, claude])).toBe(claude);

    const info = await detectCli(undefined, { env: { PATH: '/usr/bin:/bin', HOME: home }, knownPaths: knownCliPaths({ HOME: home }) });
    expect(info).toMatchObject({ found: true, path: claude, version: '2.1.325' });
    expect((await detectCli(undefined, { env: { PATH: '/usr/bin:/bin' }, knownPaths: [join(home, 'missing')] })).found).toBe(false);
  });

  // win32 PATH entries must be drive-letter or UNC paths, so this needs a Windows temp folder.
  it.runIf(process.platform === 'win32')('finds a binary on PATH honouring PATHEXT', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'claude.cmd'), '@echo off\r\n');
    expect(findOnPath('claude', { PATH: dir, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toBe(join(dir, 'claude.cmd'));
    writeFileSync(join(dir, 'claude.exe'), '');
    expect(findOnPath('claude', { PATH: dir, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toBe(join(dir, 'claude.exe'));
  });

  it.runIf(process.platform !== 'win32')('finds a binary on PATH without extensions on macOS and Linux', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'claude.cmd'), '');
    expect(findOnPath('claude', { PATH: `relative:${dir}` }, process.platform)).toBeUndefined();
    writeFileSync(join(dir, 'claude'), '');
    expect(findOnPath('claude', { PATH: `relative:${dir}` }, process.platform)).toBe(join(dir, 'claude'));
  });

  it.runIf(process.platform === 'win32')('detects and spawns through a .cmd shim with safely quoted args', async () => {
    const info = await detectCli(FAKE_CLAUDE_CMD);
    expect(info.found).toBe(true);
    const dir = tempDir();
    const rec = join(dir, 'rec.jsonl');
    const tricky = ['a "quoted" & | % ^ <x> (y) !z', 'C:\\path with space\\', '%PATH%', 'semi;colon,comma', ''];
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--append-system-prompt', tricky[0]!, '--add-dir', tricky[1]!, '--model', tricky[2]!, '--name', tricky[3]!, '--fallback-model', tricky[4]!];
    const t = resolveSpawn(FAKE_CLAUDE_CMD, args, 'win32');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(t.file, t.args, { env: { ...process.env, FAKE_CLAUDE_RECORD: rec }, windowsVerbatimArguments: true, stdio: ['pipe', 'ignore', 'pipe'] });
      child.stdin.end();
      child.on('error', reject);
      child.on('close', () => resolve());
    });
    const first = JSON.parse(readFileSync(rec, 'utf8').split('\n')[0]!) as { argv: string[] };
    expect(first.argv).toEqual(args);
  });
});

describe('resolveSpawn with .cmd shims and multi-line arguments', () => {
  it('runs the shim target with Node so a newline cannot cut the cmd.exe command line', () => {
    const t = resolveSpawn(FAKE_CLAUDE_CMD, ['--append-system-prompt', 'line one\nline two', '--fake-scenario', 'review'], 'win32');
    expect(t.windowsVerbatimArguments).toBeUndefined();
    expect(t.args[0]).toBe(FAKE_CLAUDE);
    expect(t.args.slice(1)).toEqual(['--append-system-prompt', 'line one\nline two', '--fake-scenario', 'review']);
    expect(cmdShimTarget(FAKE_CLAUDE_CMD)).toBe(FAKE_CLAUDE);
  });
  it('keeps cmd.exe quoting for single-line arguments', () => {
    const t = resolveSpawn(FAKE_CLAUDE_CMD, ['--version'], 'win32');
    expect(t.windowsVerbatimArguments).toBe(true);
  });
});

describe('claude mcp list (the Figma connector check, ADR 0047)', () => {
  // A real 2.1.333 `claude mcp list`, trimmed: personal servers left out, a local server's path replaced.
  const listed = parseMcpList(fixture('mcp-list-2.1.333.txt'));

  it('parses each server line: name (colons and spaces kept), target without its transport, and health', () => {
    expect(listed).toHaveLength(8);
    expect(listed[0]).toEqual({ name: 'claude.ai Claude Docs', target: 'https://api.anthropic.com/v1/pages/mcp', health: 'connected' });
    expect(listed.find((s) => s.name === 'plugin:product-management:figma')).toEqual({ name: 'plugin:product-management:figma', target: 'https://mcp.figma.com/mcp', health: 'needs-auth' });
    expect(listed.find((s) => s.name === 'plugin:operations:gmail')).toEqual({ name: 'plugin:operations:gmail', target: '', health: 'not-configured' });
    expect(listed.find((s) => s.name === 'local-tools')).toEqual({ name: 'local-tools', target: 'C:/tools/run-mcp.cmd', health: 'failed' });
  });

  it('finds a Figma server by its name, Figma’s remote host or the desktop app’s local port, never a look-alike', () => {
    expect(isFigmaServer({ name: 'design', target: 'https://mcp.figma.com/mcp' })).toBe(true);
    expect(isFigmaServer({ name: 'local', target: 'http://127.0.0.1:3845/mcp' })).toBe(true);
    expect(isFigmaServer({ name: 'claude.ai Figma', target: '' })).toBe(true);
    expect(isFigmaServer({ name: 'evil', target: 'https://figma.com.evil.io/mcp' })).toBe(false);
    expect(isFigmaServer({ name: 'notion', target: 'https://mcp.notion.com/mcp' })).toBe(false);
  });

  it('reports the best Figma server: connected over waiting for sign-in over failing, else missing', () => {
    expect(figmaConnectorFrom(listed)).toEqual({ state: 'needs-auth', server: 'plugin:product-management:figma' });
    expect(figmaConnectorFrom([...listed, { name: 'claude.ai Figma', target: 'https://mcp.figma.com/mcp', health: 'connected' }])).toEqual({ state: 'connected', server: 'claude.ai Figma' });
    expect(figmaConnectorFrom(listed.filter((s) => !/figma/.test(s.name)))).toEqual({ state: 'missing' });
    expect(figmaConnectorFrom(parseMcpList('No MCP servers configured. Use `claude mcp add` to add a server.\n'))).toEqual({ state: 'missing' });
  });
});
