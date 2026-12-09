import { describe, expect, it, vi } from 'vitest';
import type { ListedMcpServer } from '@oide/agent-core';
import { FIGMA_CHECK_TTL_MS, FigmaConnectorChecker } from './figma-connector.js';

const figma: ListedMcpServer = { name: 'claude.ai Figma', target: 'https://mcp.figma.com/mcp', health: 'connected' };

function checker(answers: Array<ListedMcpServer[] | null>, cliPath: string | undefined = '/usr/local/bin/claude') {
  let now = 1_000;
  const list = vi.fn(async (_path: string, _opts: { cwd?: string }) => answers.shift() ?? null);
  const c = new FigmaConnectorChecker({ cliPath: async () => cliPath, list, now: () => now });
  return { c, list, advance: (ms: number) => (now += ms) };
}

describe('FigmaConnectorChecker', () => {
  it("asks the CLI in the given folder and keeps a found connector for two minutes; Check again asks again", async () => {
    const { c, list, advance } = checker([[figma], []]);
    expect(await c.check('/code/oide')).toEqual({ state: 'connected', server: 'claude.ai Figma' });
    expect(list).toHaveBeenCalledWith('/usr/local/bin/claude', { cwd: '/code/oide' });
    advance(FIGMA_CHECK_TTL_MS - 1);
    expect(await c.check('/code/oide')).toEqual({ state: 'connected', server: 'claude.ai Figma' });
    expect(list).toHaveBeenCalledTimes(1);
    expect(await c.check('/code/oide', true)).toEqual({ state: 'missing' });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shares one run between checks of the same folder', async () => {
    const { c, list } = checker([[figma]]);
    const [a, b] = await Promise.all([c.check('/code/oide'), c.check('/code/oide')]);
    expect(a).toEqual(b);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('is unknown (never blocking) without a CLI or an answer, and asks again next time', async () => {
    expect(await checker([], undefined).c.check('/home/me')).toEqual({ state: 'unknown' });
    const { c, list } = checker([null, [figma]]);
    expect(await c.check('/home/me')).toEqual({ state: 'unknown' });
    expect(await c.check('/home/me')).toEqual({ state: 'connected', server: 'claude.ai Figma' });
    expect(list).toHaveBeenCalledTimes(2);
  });
});
