import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Only `security/model-keys.ts` knows where the key of a custom model is, and only `security/mcp-tokens.ts` where the tokens
 * and variables of an MCP server are (wiki vault.md › System entries). Any other file that reads one would miss it once they
 * are in the Vault, or go around the Vault's lock and its log.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONE_PLACE = 'apps/desktop/src/main/security/model-keys.ts';
const MCP_PLACE = 'apps/desktop/src/main/security/mcp-tokens.ts';
/** Makes `mcp:<id>/…` out of the names of `packages/extension-host`, for `McpTokens` only. */
const MCP_ADAPTER = 'apps/desktop/src/main/services/extensions.ts';
/** Groups the commands of a server in the slash menu. */
const SLASH_MENU = 'apps/desktop/src/renderer/src/lib/slash.ts';
/** The storage itself, which does not know what a row is for, and the move, which reads back what it was given. */
const STORAGE = ['packages/store/src/secrets.ts', 'packages/store/src/migrations.ts', 'packages/store/src/vault/vault-store.ts'];
const MOVE = 'apps/desktop/src/main/services/vault/move.ts';

const RULES: Array<{ what: string; re: RegExp; allowed: string[] }> = [
  { what: 'the name of a model key in a store', re: /['"`]model:/, allowed: [ONE_PLACE] },
  { what: 'the name of an MCP token in a store', re: /['"`]mcp:|\bsecretKeys\.mcp/, allowed: [MCP_PLACE, MCP_ADAPTER, 'packages/store/src/secrets.ts', SLASH_MENU] },
  { what: 'a system entry of the Vault', re: /\b(?:readSystem|useSystem|putSystem|vault_system)\b/, allowed: [ONE_PLACE, MCP_PLACE, MOVE, ...STORAGE, 'packages/store/src/vault/crypto.ts'] },
  { what: 'the table of the secrets store', re: /\b(?:FROM|INTO|UPDATE)\s+secrets\b/i, allowed: STORAGE },
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', 'dist', 'out', '.turbo', 'test', 'e2e'].includes(e.name)) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(?:ts|tsx|mts|js|mjs|cjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

/** Comments may name them. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const breaks = (file: string, text: string): string[] => RULES.filter((r) => r.re.test(code(text)) && !r.allowed.includes(file)).map((r) => `${file}: ${r.what}`);

describe('a model key or an MCP token', () => {
  const files = ['apps', 'packages', 'extensions', 'tools'].flatMap((d) => sources(join(ROOT, d))).map((path) => ({ file: relative(ROOT, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

  it('is read by its own file in security/ and no other', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.flatMap(({ file, text }) => breaks(file, text))).toEqual([]);
  });

  it('would be found in another file', () => {
    const at = 'apps/desktop/src/main/services/other.ts';
    for (const text of ['secrets.get(`model:${id}`)', "secrets.get('model:' + id)", "vault.readSystem('x')", "db.prepare('SELECT ciphertext FROM secrets')"]) expect(breaks(at, text)).toHaveLength(1);
    const own = files.find((f) => f.file === ONE_PLACE)!;
    expect(breaks(at, own.text)).toHaveLength(2);
    expect(breaks(at, 'secrets.get(`mcp:${id}/header`)')).toHaveLength(1);
    expect(breaks(at, files.find((f) => f.file === MCP_PLACE)!.text)).toHaveLength(2);
  });
});
