import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The cloud realtime voice key (ADR 0059 Decision 10, wiki realtime-voice.md): the person's own OpenAI Realtime or
 * Gemini Live key, stored with `safeStorage` under `voice:<provider>`. Only the realtime voice service reads it, so
 * it can only go to its provider: Settings writes and removes it and the orchestrator's status asks whether one is
 * stored (`has`), never what it is. This test fails the build if any other source file reads it.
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

/** A read of the realtime voice key: `.get(` whose argument names it (the helper, or the `voice:` namespace itself). */
const READ = /\.get\(\s*(?:secretKeys\.realtimeVoice\(|['"`]voice:)/;
/** Any other way to its value: listing the namespace and reading what comes back. */
const LIST = /\.keys\(\s*['"`]voice:/;

export function realtimeKeyReads(text: string): number {
  return text.split('\n').filter((l) => READ.test(l) || LIST.test(l)).length;
}

describe('the realtime voice key', () => {
  it('detects a read (self-check)', () => {
    expect(realtimeKeyReads("const k = secrets.get(secretKeys.realtimeVoice('openai-realtime'));")).toBe(1);
    expect(realtimeKeyReads('store.get(`voice:${p}`)')).toBe(1);
    expect(realtimeKeyReads("for (const k of secrets.keys('voice:')) x(k)")).toBe(1);
    expect(realtimeKeyReads("secrets.has(secretKeys.realtimeVoice('gemini-live'))")).toBe(0);
  });

  it('is read by the realtime voice service only', () => {
    const readers: string[] = [];
    for (const top of SCAN) {
      for (const file of walk(join(ROOT, top))) {
        if (realtimeKeyReads(readFileSync(file, 'utf8')) > 0) readers.push(relative(ROOT, file).split(sep).join('/'));
      }
    }
    expect(readers).toEqual([READER]);
  });
});
