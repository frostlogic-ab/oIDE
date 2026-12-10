import { readdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Hard rule 3 (CLAUDE.md): no code may touch Claude credentials. This test fails the build if a
 * known credential location appears anywhere in source under apps/, packages/, extensions/ or
 * tools/. Docs (docs/, *.md) may mention them; code may not, not even to "avoid" them: the agent
 * env is built from an allow-list, so no code needs these names.
 */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SCAN = ['apps', 'packages', 'extensions', 'tools', 'docker'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.git', '.turbo', '.vite', 'coverage', 'docs']);
const EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.html', '.css', '.sh', '.ps1', '.cmd', '.bat', '.py', '.yml', '.yaml', '.toml']);
const SELF = fileURLToPath(import.meta.url);
const MAX_BYTES = 4 * 1024 * 1024;
/**
 * Files read at once. The first read of a file that was just checked out can take 15 ms on Windows (likely
 * the virus scanner), and oIDE checks main in a fresh worktree every time: one by one, the 1,100 files took
 * 6-18 s there and hit the test timeout on a busy machine. Overlapped they take 0.4-4 s.
 */
const READS_AT_ONCE = 32;

// Built from parts so the patterns themselves never look like a real path in a grep.
const DOT = '\\.';
export const CREDENTIAL_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'CLI credentials file', re: new RegExp(DOT + 'credentials' + DOT + 'json', 'i') },
  { name: 'macOS keychain item for Claude Code', re: new RegExp('Claude Code' + '-credentials', 'i') },
  { name: 'OAuth block inside the credentials file', re: new RegExp('claude' + 'Ai' + 'Oauth', 'i') },
  { name: 'keychain lookup for Claude', re: new RegExp('find-generic-' + 'password[^\\n]*claude', 'i') },
  { name: 'path into the CLI config folder credentials', re: new RegExp('[\\\\/]' + DOT + 'claude[\\\\/][^\\n\'"`]*credential', 'i') },
  // Antigravity (ADR 0030): agy keeps its sign-in in the OS keyring, and the Gemini CLI it replaced in
  // files under ~/.gemini. oIDE touches neither.
  { name: 'Gemini / Antigravity OAuth credentials file', re: new RegExp('oauth' + '_creds' + DOT + 'json', 'i') },
  { name: 'path into the Gemini config folder credentials', re: new RegExp('[\\\\/]' + DOT + 'gemini[\\\\/][^\\n\'"`]*(credential|oauth|token|google_' + 'accounts)', 'i') },
  // Codex (ADR 0040): its sign-in is `auth.json` (and its locks) in the Codex home (~/.codex, or $CODEX_HOME), or the
  // OS keyring item "Codex Auth" when Codex is set to use the keyring. oIDE touches none of them.
  { name: 'Codex sign-in file', re: new RegExp('(?:^|[\\\\/\'"`\\s])auth' + DOT + 'json', 'i') },
  { name: 'path into the Codex home sign-in', re: new RegExp('[\\\\/]' + DOT + 'codex[\\\\/][^\\n\'"`]*(auth|credential|token)', 'i') },
  { name: 'keyring item for Codex', re: new RegExp('Codex' + ' Auth\\b') },
  // Figma (ADR 0047): an agent reads a frame with the Figma connector of the user's own CLI. oIDE never
  // holds a Figma token (the personal-access-token header or the usual env names) and never calls the API.
  { name: 'Figma token header', re: new RegExp('X-' + 'Figma-Token', 'i') },
  { name: 'Figma token env var', re: new RegExp('\\bFIGMA_(?:ACCESS_TOKEN|API_KEY|TOKEN|PAT)\\b') },
  { name: 'Figma REST API host', re: new RegExp('api' + DOT + 'figma' + DOT + 'com', 'i') },
];

function* walk(dir: string): Generator<string> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(join(dir, e.name));
    } else if (e.isFile() && EXTS.has(extname(e.name).toLowerCase())) {
      yield join(dir, e.name);
    }
  }
}

export function findCredentialReferences(text: string): string[] {
  return CREDENTIAL_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.name);
}

describe('no Claude credentials in source', () => {
  it('detects each known credential location (self-check)', () => {
    const samples = [
      ['~', '.claude', '.credentials' + '.json'].join('/'),
      'security find-generic-' + 'password -s "Claude Code' + '-credentials"',
      '{ "claude' + 'AiOauth": {} }',
      ['~', '.gemini', 'oauth' + '_creds.json'].join('/'),
      ['C:', 'Users', 'u', '.gemini', 'google_' + 'accounts.json'].join('\\'),
      ['~', '.codex', 'auth' + '.json'].join('/'),
      `join(codexHome, '${'auth' + '.json'}')`,
      ['C:', 'Users', 'u', '.codex', 'auth' + '.lock'].join('\\'),
      `keyring.get('${'Codex' + ' Auth'}')`,
      `headers: { '${'X-' + 'Figma-Token'}': t }`,
      `process.env.${'FIGMA_' + 'ACCESS_TOKEN'}`,
      `fetch('https://${'api' + '.figma.com'}/v1/files/x')`,
    ];
    for (const s of samples) expect(findCredentialReferences(s).length, s).toBeGreaterThan(0);
    expect(findCredentialReferences('const home = os.homedir(); // ~/.claude.json is the CLI config')).toEqual([]);
    // Codex's project layer and its own config file are not its sign-in.
    expect(findCredentialReferences("const files = ['.codex']; // .codex/config.toml, .codex/hooks.json")).toEqual([]);
    expect(findCredentialReferences('oauth.json and author.json are other files')).toEqual([]);
    // A frame's variables file and Figma's own site are not a token or the API.
    expect(findCredentialReferences("const FIGMA_TOKENS_MD = ''; open('https://www.figma.com/design/x')")).toEqual([]);
  });

  it('finds none under apps/, packages/, extensions/ and tools/', async () => {
    const files = SCAN.flatMap((top) => [...walk(join(ROOT, top))]).filter((file) => file !== SELF);
    const hits: string[] = [];
    let scanned = 0;
    let next = 0;
    const reader = async () => {
      while (next < files.length) {
        const file = files[next++]!;
        if ((await stat(file)).size > MAX_BYTES) continue;
        scanned++;
        const text = await readFile(file, 'utf8');
        for (const name of findCredentialReferences(text)) hits.push(`${relative(ROOT, file).split(sep).join('/')}: ${name}`);
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    hits.sort();
    expect(scanned).toBeGreaterThan(0);
    expect(hits, `Credential locations found in source (CLAUDE.md hard rule 3):\n${hits.join('\n')}`).toEqual([]);
  });
});
