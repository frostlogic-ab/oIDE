import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `@parcel/watcher` can block the thread that calls it forever, so only the file watcher process loads it (ADR 0071): main
 * kills that process and starts another. Loaded anywhere else, it could stop oIDE and every agent with it.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONE_PLACE = 'apps/desktop/src/main/watcher/watch-worker.ts';
/** Stands in front of the library in the same process, for tests of the worker. */
const FIXTURE = 'apps/desktop/src/main/watcher/fixtures/fake-parcel-watcher.mjs';

/** Its name as a whole string (`import`, `import()`, `require`), or that of its build for one platform. */
const LIBRARY = /(['"`])@parcel\/watcher(?:[-/][^'"`]*)?\1/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', 'dist', 'out', '.turbo'].includes(e.name)) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name) ? [path] : [];
  });
}

/** Comments may name it. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const loads = (text: string): boolean => LIBRARY.test(code(text));

describe('@parcel/watcher', () => {
  const files = ['apps', 'packages', 'extensions', 'tools'].flatMap((d) => sources(join(ROOT, d))).map((path) => ({ file: relative(ROOT, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

  it('is loaded by the file watcher process and nowhere else', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((f) => loads(f.text)).map((f) => f.file).sort()).toEqual([FIXTURE, ONE_PLACE]);
  });

  it('would be found in another file', () => {
    for (const text of ["import { subscribe } from '@parcel/watcher';", 'const w = await import("@parcel/watcher");', "require('@parcel/watcher')", "import '@parcel/watcher-linux-x64-glibc';"]) expect(loads(text)).toBe(true);
    for (const text of ["// import '@parcel/watcher'", "/** `import('@parcel/watcher')` */", "import w from '@parcel/watcher2';"]) expect(loads(text)).toBe(false);
  });
});
