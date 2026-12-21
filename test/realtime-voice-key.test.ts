import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The cloud realtime voice key (ADR 0059 Decision 10, wiki realtime-voice.md): the person's own OpenAI Realtime or
 * Gemini Live key, stored with `safeStorage` under `voice:<provider>`. Only the realtime voice service reads it, so
 * it can only go to its provider: Settings writes and removes it and the orchestrator's status asks whether one is
 * stored (`has`), never what it is. This test fails the build if any other source file reads it, or reaches its name
 * in a way that could lead to a read (a variable, `secretKeys` passed around, the `voice:` namespace spelled out).
 */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SCAN = ['apps', 'packages', 'extensions', 'tools'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.git', '.turbo', '.vite', 'coverage', 'docs']);
const EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']);
/** The one reader. */
const READER = ['apps', 'desktop', 'src', 'main', 'voice', 'realtime', 'realtime-voice.ts'].join('/');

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
    } else if (e.isFile() && EXTS.has(extname(e.name)) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name)) yield join(dir, e.name);
  }
}

/**
 * Code with comments removed (so a doc comment that names `voice:<provider>` does not count), keeping line breaks.
 * Crude but enough here: a `//` inside a string only hides text from the scan, never adds a finding.
 */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** Where the key's name may appear, and how. */
const DEFINITION = ['packages', 'store', 'src', 'secrets.ts'].join('/');
/** Write, remove or ask whether one is stored, with the key name built right in the call. */
const WRITE_OR_HAS = /\.(?:has|set|delete)\(\s*secretKeys\.realtimeVoice\(/g;
/** The one read: `.get(` with the key name built right in the call. */
const READ = /\.get\(\s*secretKeys\.realtimeVoice\(/g;

export interface KeyUse {
  /** Every `secretKeys.realtimeVoice` (however it is used). */
  refs: number;
  writesOrHas: number;
  reads: number;
  /** `voice:` as a string literal, `secretKeys` passed around or destructured, or listing the `voice:` namespace. */
  other: number;
}

export function keyUses(text: string): KeyUse {
  const c = code(text);
  const count = (re: RegExp) => (c.match(re) ?? []).length;
  return {
    refs: count(/\bsecretKeys\s*\.\s*realtimeVoice\b/g) + count(/\bsecretKeys\s*\[\s*['"`]realtimeVoice['"`]\s*\]/g),
    writesOrHas: count(WRITE_OR_HAS),
    reads: count(READ),
    other:
      count(/['"`]voice:/g) +
      // An alias or a destructure (`const { realtimeVoice } = secretKeys`).
      count(/=\s*secretKeys\s*[;,)\n]/g) +
      count(/\(\s*secretKeys\s*[,)]/g),
  };
}

describe('the realtime voice key', () => {
  it('tells every way of reaching the key apart (self-check)', () => {
    expect(keyUses("const k = secrets.get(secretKeys.realtimeVoice('openai-realtime'));")).toMatchObject({ refs: 1, reads: 1 });
    expect(keyUses("secrets.has(secretKeys.realtimeVoice('gemini-live'))")).toMatchObject({ refs: 1, writesOrHas: 1, reads: 0 });
    expect(keyUses('secrets.get(\n  secretKeys.realtimeVoice(p),\n)')).toMatchObject({ refs: 1, reads: 1 });
    // Through a variable: a reference that is neither the read nor a write/has.
    expect(keyUses('const id = secretKeys.realtimeVoice(p);\nsecrets.get(id);')).toMatchObject({ refs: 1, reads: 0, writesOrHas: 0 });
    expect(keyUses('store.get(`voice:${p}`)').other).toBe(1);
    expect(keyUses("for (const k of secrets.keys('voice:')) x(k)").other).toBe(1);
    expect(keyUses('const { realtimeVoice } = secretKeys;').other).toBe(1);
    expect(keyUses('const k = secretKeys;').other).toBe(1);
    expect(keyUses('use(secretKeys)').other).toBe(1);
    // A comment that names the namespace is not code.
    expect(keyUses('/** stored as `voice:<provider>` */\n// voice:openai').other).toBe(0);
  });

  it('is read by the realtime voice service only; elsewhere it is only written, removed or checked for, in the call itself', () => {
    const problems: string[] = [];
    const readers: string[] = [];
    for (const top of SCAN) {
      for (const file of walk(join(ROOT, top))) {
        const rel = relative(ROOT, file).split(sep).join('/');
        if (rel === DEFINITION) continue;
        const u = keyUses(readFileSync(file, 'utf8'));
        if (u.reads) readers.push(rel);
        if (u.other) problems.push(`${rel}: names the voice: namespace or passes secretKeys around`);
        if (u.refs !== u.reads + u.writesOrHas) problems.push(`${rel}: uses secretKeys.realtimeVoice outside a has/set/delete call (or the one read)`);
      }
    }
    expect(problems).toEqual([]);
    expect(readers).toEqual([READER]);
  });
});
