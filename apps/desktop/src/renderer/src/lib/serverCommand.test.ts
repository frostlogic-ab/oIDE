import { describe, expect, it } from 'vitest';
import { serverCommand } from './serverCommand';

const TOOL = 'mcp__oide__vault_ssh';
const input = { entry: 'k', host: 'web.example.com', user: 'deploy', command: 'uptime', reason: 'To look' };

describe('serverCommand', () => {
  it('has the user, the host, the port and every line of the command', () => {
    expect(serverCommand(TOOL, { ...input, command: 'uptime #\nsudo rm -rf /srv/data' })).toBe('deploy@web.example.com:22\nuptime #\nsudo rm -rf /srv/data');
    expect(serverCommand('mcp_oide_vault_ssh', { ...input, port: 2222 })).toBe('deploy@web.example.com:2222\nuptime');
    expect(serverCommand(TOOL, { ...input, host: 'web.example.com:2222' })).toBe('deploy@web.example.com:2222\nuptime');
    const long = `${'x'.repeat(16_000)}; sudo systemctl stop nginx`;
    expect(serverCommand(TOOL, { ...input, command: long })).toBe(`deploy@web.example.com:22\n${long}`);
  });

  it('writes out what nobody sees', () => {
    expect(serverCommand(TOOL, { ...input, command: 'a\rb\u202Ec' })).toBe('deploy@web.example.com:22\na[U+000D]b[U+202E]c');
  });

  it('is for this tool alone, with a call that can run', () => {
    expect(serverCommand('Bash', input)).toBeUndefined();
    expect(serverCommand('mcp__other__vault_ssh', input)).toBeUndefined();
    expect(serverCommand(TOOL, { ...input, command: 1 })).toBeUndefined();
    expect(serverCommand(TOOL, null)).toBeUndefined();
  });
});
