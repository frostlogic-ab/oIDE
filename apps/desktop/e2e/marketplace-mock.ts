import type { Page } from '@playwright/test';
import { Commands, type CommandName } from '@oide/protocol';
import { libraryHandlers } from '../src/renderer/src/lib/mock/library';

/** The commands of the Marketplace the mock answers. The rest, projects included, stays the real server's. */
const MARKETPLACE = /^(custom\.|extensions\.(index|installed|enabledFor|install|uninstall|setEnabled|setToolEnabled|updates|update|addFromFolder|addFromGit)$)/;

/**
 * Answers the Marketplace of `page` from the mock library of `dev:web`: the sample index (one extension with an update that asks
 * again, one that is not verified), a custom server, servers found in other apps, and probes. A test has no registry and
 * no MCP server to reach. Reload the page after it.
 */
export async function mockMarketplace(page: Page): Promise<void> {
  const noSettings = () => {
    throw new Error('The Marketplace mock has no settings.');
  };
  const handlers = libraryHandlers({ emit: () => undefined, getSettings: noSettings, setSettings: noSettings }) as Record<string, (input: unknown) => unknown>;
  await page.route('**/_oide/invoke', async (route) => {
    const { command, input } = route.request().postDataJSON() as { command: string; input?: unknown };
    if (!MARKETPLACE.test(command)) return route.fallback();
    try {
      const value = await handlers[command]!(Commands[command as CommandName].input.parse(input ?? undefined));
      await route.fulfill({ json: { ok: true, value } });
    } catch (err) {
      const [, code, message] = /^\[(\w+)\] (.*)/.exec((err as Error).message) ?? [undefined, 'internal', (err as Error).message];
      await route.fulfill({ json: { ok: false, error: { code, message } } });
    }
  });
}
