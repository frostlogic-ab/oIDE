import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ArtifactMeta } from '@oide/protocol';
import type { ArtifactStore } from '@oide/store';
import { ARTIFACT_CSP } from './core.js';
import { locateSource, SOURCE_MAP_MAX_BYTES } from './design-source-map.js';
import { artifactIdOfUrl, NET_PATH, NET_SOURCE, PICKER_PATH, PICKER_SOURCE, previewUrlOf, reactPreviewPage, resolveArtifactRequest, REACT_RUNTIME_PATH, withNetReporter, withPicker } from './artifact-preview.js';

const root = mkdtempSync(join(tmpdir(), 'oide-preview-'));
const reactDir = join(root, 'react');
const htmlDir = join(root, 'html');
mkdirSync(reactDir, { recursive: true });
mkdirSync(join(htmlDir, '__oide'), { recursive: true });
const SOURCE = 'export default () => <p>Hi</p>;\n// </script><script>alert(1)</script> \u2028';
writeFileSync(join(reactDir, 'App.jsx'), SOURCE);
writeFileSync(join(reactDir, 'logo.svg'), '<svg></svg>');
writeFileSync(join(htmlDir, 'index.html'), '<p>x</p>');
writeFileSync(join(htmlDir, '__oide', 'react-runtime.js'), 'planted()');
const runtime = join(root, 'react-runtime.js');
writeFileSync(runtime, '/* runtime */');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const meta = (id: string, entry: string): ArtifactMeta => ({ id, slug: id, title: id, kind: 'design', location: 'app-data', version: 1, entry, createdAt: 1, updatedAt: 1 });
const metas: Record<string, ArtifactMeta> = { r1: meta('r1', 'App.jsx'), h1: meta('h1', 'index.html') };
const dirs: Record<string, string> = { r1: reactDir, h1: htmlDir };
const store = {
  metaOf: (id: string) => {
    const m = metas[id];
    if (!m) throw new Error(`Unknown artifact ${id}`);
    return m;
  },
  dirOf: (id: string) => {
    const d = dirs[id];
    if (!d) throw new Error(`Unknown artifact ${id}`);
    return d;
  },
  read: async (id: string) => ({ meta: metas[id]!, content: SOURCE }),
} as unknown as ArtifactStore;

describe('React design preview page', () => {
  it('embeds the source as JSON that no source text can break out of', () => {
    const page = reactPreviewPage(SOURCE);
    const block = /<script type="application\/json" id="oide-src"[^>]*>([\s\S]*?)<\/script>/.exec(page)!;
    expect(block).not.toBeNull();
    expect(block[1]).not.toMatch(/[<\u2028]/);
    expect(JSON.parse(block[1]!)).toBe(SOURCE);
    // Exactly the four script tags main writes: the network reporter (first, in <head>), the data
    // block, the runtime and the picker.
    expect(page.match(/<script/g)).toHaveLength(4);
    expect(page.indexOf(`<script src="/${NET_PATH}"></script>`)).toBeLessThan(page.indexOf('</head>'));
    expect(page).toContain(`<script src="/${REACT_RUNTIME_PATH}"></script>`);
    expect(page).toContain(`<script src="/${PICKER_PATH}" data-oide-map="on"></script>`);
  });

  it('tells the runtime the entry file and whether to map the source (ADR 0046)', () => {
    expect(reactPreviewPage(SOURCE, { file: 'src/"Board".tsx' })).toContain('id="oide-src" data-file="src/&#34;Board&#34;.tsx" data-map="on">');
    const off = reactPreviewPage(SOURCE, { file: 'App.jsx', sourceMap: false });
    expect(off).toContain('id="oide-src" data-file="App.jsx" data-map="off">');
    expect(off).toContain(`<script src="/${PICKER_PATH}" data-oide-map="off"></script>`);
  });
});

describe('network reporter (ADR 0032)', () => {
  const TAG = `<script src="/${NET_PATH}"></script>`;
  it('goes first: after <head>, else after the doctype (no quirks mode), else at the start', () => {
    expect(withNetReporter('<!doctype html><html><HEAD lang="x"><link href="https://a.example/x.css"></head></html>')).toBe(
      `<!doctype html><html><HEAD lang="x">${TAG}<link href="https://a.example/x.css"></head></html>`,
    );
    expect(withNetReporter('<header>x</header>')).toBe(`${TAG}<header>x</header>`);
    expect(withNetReporter('  <!-- hi -->\n<!DOCTYPE html>\n<p>x</p>')).toBe(`  <!-- hi -->\n<!DOCTYPE html>${TAG}\n<p>x</p>`);
    expect(withNetReporter('<p>x</p>')).toBe(`${TAG}<p>x</p>`);
    expect(withNetReporter('<!-- a --><!-- b --><!doctype html><p>x</p>')).toBe(`<!-- a --><!-- b --><!doctype html>${TAG}<p>x</p>`);
    expect(withNetReporter('<!-- open <!doctype html>')).toBe(`${TAG}<!-- open <!doctype html>`);
    expect(withNetReporter('<p>x</p><!doctype html>')).toBe(`${TAG}<p>x</p><!doctype html>`);
  });

  it('stays fast on many comments before a missing doctype (no regex backtracking)', () => {
    const html = `<!--${'--><!--'.repeat(50_000)}`;
    const t = performance.now();
    expect(withNetReporter(html).startsWith(TAG)).toBe(true);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('is served for an artifact that exists, and only reports grantable https hosts to the parent', async () => {
    const js = await resolveArtifactRequest(store, `oide-artifact://h1/${NET_PATH}`, runtime);
    expect(js && 'body' in js && js.body).toBe(NET_SOURCE);
    expect(await resolveArtifactRequest(store, `oide-artifact://nope/${NET_PATH}`, runtime)).toBeNull();
    expect(NET_SOURCE).toContain("u.protocol !== 'https:' || u.port");
    expect(NET_SOURCE).not.toMatch(/frame-src|worker-src/);
    expect(NET_SOURCE).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon/);
  });

  it('reads the artifact id of a preview URL', () => {
    expect(artifactIdOfUrl('oide-artifact://abc/index.html')).toBe('abc');
    expect(artifactIdOfUrl('https://abc/index.html')).toBeUndefined();
    expect(artifactIdOfUrl('not a url')).toBeUndefined();
  });
});

describe('point-and-comment picker', () => {
  it('adds the picker before the last </body>, or at the end of a page without one', () => {
    expect(withPicker('<html><body><p>x</p></BODY></html>')).toBe(`<html><body><p>x</p><script src="/${PICKER_PATH}" data-oide-map="off"></script>
</BODY></html>`);
    expect(withPicker('<p>x</p>', 'on')).toBe(`<p>x</p>
<script src="/${PICKER_PATH}" data-oide-map="on"></script>
`);
  });

  it('serves the picker for an artifact that exists, and adds it to every HTML page served', async () => {
    const js = await resolveArtifactRequest(store, `oide-artifact://h1/${PICKER_PATH}`, runtime);
    expect(js && 'body' in js && js.body).toBe(PICKER_SOURCE);
    expect(js?.mime).toMatch(/javascript/);
    expect(await resolveArtifactRequest(store, `oide-artifact://nope/${PICKER_PATH}`, runtime)).toBeNull();
    const page = await resolveArtifactRequest(store, 'oide-artifact://h1/index.html', runtime);
    expect(page && 'body' in page && page.body).toBe(`<script src="/${NET_PATH}"></script><p data-oide-src="index.html:0">x</p>
<script src="/${PICKER_PATH}" data-oide-map="on"></script>
`);
    // Not a page: served as the file, untouched.
    expect(await resolveArtifactRequest(store, 'oide-artifact://r1/logo.svg', runtime)).toMatchObject({ file: expect.stringContaining('logo.svg') });
  });

  it('only listens to its parent and only posts to it, with no network calls', () => {
    expect(PICKER_SOURCE).toContain('e.source !== host');
    expect(PICKER_SOURCE).toContain("host.postMessage(m, '*')");
    expect(PICKER_SOURCE).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|import\(|eval\(/);
    // Valid JavaScript.
    expect(() => new Function(PICKER_SOURCE)).not.toThrow();
  });
});

describe('source map on served pages (ADR 0046)', () => {
  const mapDir = join(root, 'mapped');
  mkdirSync(join(mapDir, 'pages'), { recursive: true });
  const PAGE = '<!doctype html>\r\n<html><head><title>Ünïcode</title></head>\r\n<body>\r\n  <main class="a"><h1>Hi</h1><p>One <b>two</b></p></main>\r\n</body></html>\r\n';
  writeFileSync(join(mapDir, 'index.html'), PAGE);
  writeFileSync(join(mapDir, 'pages', 'big.html'), `<p>${'x'.repeat(SOURCE_MAP_MAX_BYTES)}</p>`);
  const mapped = {
    metaOf: (id: string) => (id === 'm1' ? meta('m1', 'index.html') : (() => { throw new Error('Unknown artifact'); })()),
    dirOf: (id: string) => (id === 'm1' ? mapDir : (() => { throw new Error('Unknown artifact'); })()),
    read: async () => ({ meta: meta('m1', 'index.html'), content: PAGE }),
  } as unknown as ArtifactStore;
  const body = async (url: string, s: ArtifactStore = mapped) => {
    const hit = await resolveArtifactRequest(s, url, runtime);
    return hit && 'body' in hit ? hit.body : '';
  };

  it('marks every element of a served page with offsets that locateSource resolves back to that tag; the stored file stays byte-identical', async () => {
    const before = readFileSync(join(mapDir, 'index.html'));
    const served = await body('oide-artifact://m1/index.html');
    const srcs = [...served.matchAll(/<([a-z0-9]+) data-oide-src="([^"]+)"/g)].map((m) => ({ tag: m[1]!, src: m[2]! }));
    expect(srcs.map((s) => s.tag)).toEqual(['html', 'head', 'title', 'body', 'main', 'h1', 'p', 'b']);
    for (const { tag, src } of srcs) {
      expect(src).toMatch(/^index\.html:\d+$/);
      const at = locateSource(PAGE, src);
      expect(at?.tag).toBe(tag);
      expect(PAGE.slice(at!.start, at!.end)).toMatch(new RegExp(`^<${tag}[ >]`));
    }
    expect(served).toContain(`<script src="/${PICKER_PATH}" data-oide-map="on"></script>`);
    expect(readFileSync(join(mapDir, 'index.html')).equals(before)).toBe(true);
  });

  it('serves a page over the size bound without the map, and the picker says why', async () => {
    const served = await body('oide-artifact://m1/pages/big.html');
    expect(served).not.toContain('data-oide-src');
    expect(served).toContain(`<script src="/${PICKER_PATH}" data-oide-map="too-large"></script>`);
  });

  it('serves thumbnails and captures (?oide-map=off) without the attributes', async () => {
    const url = previewUrlOf(meta('m1', 'index.html'), { sourceMap: false });
    expect(url).toBe('oide-artifact://m1/index.html?oide-map=off');
    const served = await body(url);
    expect(served).not.toContain('data-oide-src');
    expect(served).toContain(`<script src="/${PICKER_PATH}" data-oide-map="off"></script>`);
    // The React page tells its runtime to add none either.
    const react = await body(previewUrlOf(meta('r1', 'App.jsx'), { sourceMap: false }), store);
    expect(react).toContain('data-file="App.jsx" data-map="off"');
    expect(await body(previewUrlOf(meta('r1', 'App.jsx')), store)).toContain('data-file="App.jsx" data-map="on"');
  });
});

describe('picker: source of the picked element (ADR 0046)', () => {
  it('reports src and instances, keeps them out of the selector, and says whether the page is mapped', () => {
    expect(PICKER_SOURCE).toContain("m.src = s.src; m.instances = s.instances;");
    expect(PICKER_SOURCE).toContain("post({ type: 'oide-picker-ready', page: page(), map: map });");
    // Selectors (comment pins, CSS) are built from ids, tags and classes only.
    const selectorOf = PICKER_SOURCE.slice(PICKER_SOURCE.indexOf('function selectorOf'), PICKER_SOURCE.indexOf('function srcOf'));
    expect(selectorOf).not.toMatch(/getAttribute\('data-|\[data-/);
  });
});

describe('resolveArtifactRequest', () => {
  it("answers a React design's index.html with the generated page", async () => {
    const hit = await resolveArtifactRequest(store, 'oide-artifact://r1/index.html', runtime);
    expect(hit && 'body' in hit && hit.body).toContain('id="oide-src"');
    expect(hit?.mime).toMatch(/text\/html/);
  });

  it('serves the runtime only at its exact path, only for an artifact that exists', async () => {
    const hit = await resolveArtifactRequest(store, `oide-artifact://r1/${REACT_RUNTIME_PATH}`, runtime);
    expect(hit && 'file' in hit && hit.file).toBe(runtime);
    expect(hit?.mime).toMatch(/javascript/);
    expect(await resolveArtifactRequest(store, `oide-artifact://nope/${REACT_RUNTIME_PATH}`, runtime)).toBeNull();
    expect(await resolveArtifactRequest(store, `oide-artifact://r1/${REACT_RUNTIME_PATH}`, undefined)).toBeNull();
  });

  it('refuses every other __oide path, whatever the case, even if the folder has one', async () => {
    for (const p of ['__oide/other.js', '__OIDE/react-runtime.js', '__oide%2F..%2Findex.html', '__oide%2Freact-runtime.js%00', '__oide./react-runtime.js', '__oide/react-runtime.js/x']) {
      expect(await resolveArtifactRequest(store, `oide-artifact://h1/${p}`, runtime), p).toBeNull();
    }
  });

  it('falls back to the folder checks for other files', async () => {
    expect(await resolveArtifactRequest(store, 'oide-artifact://h1/index.html', runtime)).toMatchObject({ mime: expect.stringMatching(/text\/html/) });
    expect(await resolveArtifactRequest(store, 'oide-artifact://r1/logo.svg', runtime)).toMatchObject({ mime: 'image/svg+xml' });
    expect(await resolveArtifactRequest(store, 'oide-artifact://r1/../html/index.html', runtime)).toBeNull();
    expect(await resolveArtifactRequest(store, 'oide-artifact://r1/artifact.json', runtime)).toBeNull();
    expect(await resolveArtifactRequest(store, 'https://r1/index.html', runtime)).toBeNull();
  });
});

describe('multi-file previews (ADR 0014)', () => {
  const siteDir = join(root, 'site');
  mkdirSync(join(siteDir, 'project', 'shots'), { recursive: true });
  mkdirSync(join(siteDir, '.versions', '1'), { recursive: true });
  writeFileSync(join(siteDir, 'project', 'Main page.html'), '<link rel="stylesheet" href="site.css"><img src="shots/a.png">');
  writeFileSync(join(siteDir, 'project', 'site.css'), 'a{}');
  writeFileSync(join(siteDir, 'project', 'shots', 'a.png'), 'png');
  writeFileSync(join(siteDir, '.versions', '1', 'old.html'), 'old');
  const pendingDir = join(root, 'pending');
  mkdirSync(pendingDir, { recursive: true });
  writeFileSync(join(pendingDir, 'index.html'), 'leftover');
  const tsxDir = join(root, 'tsx');
  mkdirSync(join(tsxDir, 'src'), { recursive: true });
  writeFileSync(join(tsxDir, 'src', 'Board.tsx'), SOURCE);
  const m: Record<string, ArtifactMeta> = {
    s1: { ...meta('s1', 'project/Main page.html'), fileCount: 3 },
    p0: { ...meta('p0', 'index.html'), version: 0, fileCount: 0 },
    t1: meta('t1', 'src/Board.tsx'),
  };
  const d: Record<string, string> = { s1: siteDir, p0: pendingDir, t1: tsxDir };
  const multi = {
    metaOf: (id: string) => m[id] ?? (() => { throw new Error('Unknown artifact'); })(),
    dirOf: (id: string) => d[id] ?? (() => { throw new Error('Unknown artifact'); })(),
    read: async (id: string) => ({ meta: m[id]!, content: SOURCE }),
  } as unknown as ArtifactStore;

  it('previewUrlOf encodes each segment of the entry; a React entry opens on the generated page', () => {
    expect(previewUrlOf(m.s1!)).toBe('oide-artifact://s1/project/Main%20page.html');
    expect(previewUrlOf(meta('r1', 'App.jsx'))).toBe('oide-artifact://r1/index.html');
    expect(previewUrlOf(m.t1!)).toBe('oide-artifact://t1/index.html');
  });

  it('serves any file of the current version, so relative links work', async () => {
    expect(await resolveArtifactRequest(multi, 'oide-artifact://s1/project/Main%20page.html', runtime)).toMatchObject({ mime: expect.stringMatching(/text\/html/) });
    expect(await resolveArtifactRequest(multi, 'oide-artifact://s1/project/site.css', runtime)).toMatchObject({ mime: expect.stringMatching(/text\/css/) });
    expect(await resolveArtifactRequest(multi, 'oide-artifact://s1/project/shots/a.png', runtime)).toMatchObject({ mime: 'image/png' });
  });

  it('never serves .versions, artifact.json, .staging or a version-0 artifact', async () => {
    for (const p of ['.versions/1/old.html', '.VERSIONS/1/old.html', 'VERSIO~1/1/old.html', 'artifact.json', '.staging/x', 'project/../.versions/1/old.html']) {
      expect(await resolveArtifactRequest(multi, `oide-artifact://s1/${p}`, runtime), p).toBeNull();
    }
    expect(await resolveArtifactRequest(multi, 'oide-artifact://p0/index.html', runtime)).toBeNull();
  });

  it('a .tsx entry gets the generated React page at index.html', async () => {
    const hit = await resolveArtifactRequest(multi, 'oide-artifact://t1/index.html', runtime);
    expect(hit && 'body' in hit && hit.body).toContain('id="oide-src"');
  });
});

describe('ARTIFACT_CSP (ADR 0015)', () => {
  const directives = new Map(
    ARTIFACT_CSP.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values] as const;
    }),
  );
  it("lets a design's own runtime evaluate code (claude.ai .dc.html exports use new Function)", () => {
    expect(directives.get('script-src')).toEqual(expect.arrayContaining(["'unsafe-inline'", "'unsafe-eval'", "'self'"]));
    expect(directives.get('script-src')).not.toContain('oide-artifact:');
  });
  it('sandboxes the page itself, as the iframe does (a top-level snapshot window gets an opaque origin)', () => {
    expect(directives.get('sandbox')).toEqual(['allow-scripts']);
  });
  it('still blocks every network path', () => {
    for (const d of ['default-src', 'connect-src', 'frame-src', 'worker-src', 'form-action', 'base-uri']) {
      expect(directives.get(d)).toEqual(["'none'"]);
    }
  });
});
