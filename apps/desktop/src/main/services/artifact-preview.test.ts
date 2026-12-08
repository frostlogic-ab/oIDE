import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ArtifactMeta } from '@oide/protocol';
import type { ArtifactStore } from '@oide/store';
import { ARTIFACT_CSP } from './core.js';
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
    const block = /<script type="application\/json" id="oide-src">([\s\S]*?)<\/script>/.exec(page)!;
    expect(block).not.toBeNull();
    expect(block[1]).not.toMatch(/[<\u2028]/);
    expect(JSON.parse(block[1]!)).toBe(SOURCE);
    // Exactly the four script tags main writes: the network reporter (first, in <head>), the data
    // block, the runtime and the picker.
    expect(page.match(/<script/g)).toHaveLength(4);
    expect(page.indexOf(`<script src="/${NET_PATH}"></script>`)).toBeLessThan(page.indexOf('</head>'));
    expect(page).toContain(`<script src="/${REACT_RUNTIME_PATH}"></script>`);
    expect(page).toContain(`<script src="/${PICKER_PATH}"></script>`);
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
    expect(withPicker('<html><body><p>x</p></BODY></html>')).toBe(`<html><body><p>x</p><script src="/${PICKER_PATH}"></script>
</BODY></html>`);
    expect(withPicker('<p>x</p>')).toBe(`<p>x</p>
<script src="/${PICKER_PATH}"></script>
`);
  });

  it('serves the picker for an artifact that exists, and adds it to every HTML page served', async () => {
    const js = await resolveArtifactRequest(store, `oide-artifact://h1/${PICKER_PATH}`, runtime);
    expect(js && 'body' in js && js.body).toBe(PICKER_SOURCE);
    expect(js?.mime).toMatch(/javascript/);
    expect(await resolveArtifactRequest(store, `oide-artifact://nope/${PICKER_PATH}`, runtime)).toBeNull();
    const page = await resolveArtifactRequest(store, 'oide-artifact://h1/index.html', runtime);
    expect(page && 'body' in page && page.body).toBe(`<script src="/${NET_PATH}"></script><p>x</p>
<script src="/${PICKER_PATH}"></script>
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

describe('design checks (oide-check)', () => {
  type Finding = { rule: string; selector: string; tag: string; text: string; ratio?: number; need?: number; w?: number; h?: number };
  type Result = { type: string; id: number; findings: Finding[]; truncated: boolean; viewport: { w: number } };

  // jsdom (a root dev dependency without a type package; main's tsconfig has no DOM lib): the
  // little of it this test touches.
  type Listener = (e: { data: unknown }) => void;
  interface FrameWindow {
    document: { body: { innerHTML: string } };
    HTMLElement: { prototype: { getBoundingClientRect: (this: { style: { width: string; height: string } }) => unknown } };
    MessageEvent: new (type: string, init: { data: unknown; source: unknown }) => unknown;
    dispatchEvent: (e: unknown) => boolean;
    eval: (src: string) => unknown;
  }
  interface TopWindow {
    document: { querySelector: (s: string) => { contentWindow: FrameWindow } | null };
    addEventListener: (type: string, fn: Listener) => void;
    removeEventListener: (type: string, fn: Listener) => void;
    close: () => void;
  }
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, opts: { runScripts: 'outside-only' }) => { window: TopWindow } };

  /**
   * A test page: a frame whose parent is a top page, the picker evaluated in it, and a layout (jsdom
   * has none) where an element's box is its inline width and height, else 200×30.
   */
  async function check(body: string): Promise<Result> {
    const top = new JSDOM('<!doctype html><body><iframe></iframe></body>', { runScripts: 'outside-only' }).window;
    const win = top.document.querySelector('iframe')!.contentWindow;
    win.document.body.innerHTML = body;
    win.HTMLElement.prototype.getBoundingClientRect = function () {
      const px = (v: string, d: number) => (v.endsWith('px') ? parseFloat(v) : d);
      const w = px(this.style.width, 200);
      const h = px(this.style.height, 30);
      return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h };
    };
    win.eval(PICKER_SOURCE);
    const answer = new Promise<Result>((resolve) => {
      const on: Listener = (e) => {
        // (jsdom leaves `source` empty on postMessage; the frame is the only sender here.)
        if ((e.data as { type?: string } | null)?.type !== 'oide-check-result') return;
        top.removeEventListener('message', on);
        resolve(e.data as Result);
      };
      top.addEventListener('message', on);
    });
    // Only messages from its parent count: one from elsewhere runs nothing.
    win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'oide-check', id: 99 }, source: win }));
    win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'oide-check', id: 7 }, source: top }));
    const res = await answer;
    top.close();
    return res;
  }

  const CLEAN =
    '<main style="background:#ffffff">' +
    '<h1 style="color:#111111">Pricing</h1>' +
    '<p style="color:#333333">Plans for every team. Read the <a href="#faq" style="color:#1a4fd6">FAQ</a> first.</p>' +
    '<img src="a.png" alt="A chart"><img src="b.png" alt="">' +
    '<button style="width:120px;height:40px;color:#ffffff;background:#1a4fd6">Buy</button>' +
    '<button aria-label="Close" style="width:32px;height:32px"><svg aria-hidden="true"></svg></button>' +
    '<label>Email <input type="email" style="width:200px;height:32px"></label>' +
    '<div style="background-image:url(x.png)"><span style="color:#eeeeee">On a photo</span></div>' +
    '</main>';

  it('finds each kind of problem once, on its element', async () => {
    const res = await check(
      CLEAN +
        '<p id="faint" style="color:#999999">Fine print</p>' +
        '<img id="logo" src="logo.png">' +
        '<button id="close" style="width:32px;height:32px"><svg></svg></button>' +
        '<div><a id="tiny" href="#top" style="display:inline-block;width:16px;height:16px;color:#000000">Up</a></div>' +
        '<div id="wide" style="width:2000px;height:10px"></div>',
    );
    expect(res).toMatchObject({ type: 'oide-check-result', id: 7, truncated: false, viewport: { w: 1024 } });
    const by = (rule: string) => res.findings.filter((f) => f.rule === rule);
    expect(by('contrast')).toEqual([expect.objectContaining({ selector: '#faint', tag: 'p', text: 'Fine print', ratio: 2.8, need: 4.5 })]);
    expect(by('alt')).toEqual([expect.objectContaining({ selector: '#logo', tag: 'img' })]);
    expect(by('name')).toEqual([expect.objectContaining({ selector: '#close', tag: 'button' })]);
    expect(by('tap-size')).toEqual([expect.objectContaining({ selector: '#tiny', tag: 'a', w: 16, h: 16 })]);
    expect(by('overflow')).toEqual([expect.objectContaining({ selector: '#wide', w: 2000, viewport: 1024, by: 976 })]);
    expect(res.findings).toHaveLength(5);
  });

  it('finds nothing on a clean page', async () => {
    expect((await check(CLEAN)).findings).toEqual([]);
  });

  it('caps the result at 100 findings', async () => {
    const res = await check('<img src="x.png">'.repeat(150));
    expect(res.findings).toHaveLength(100);
    expect(res.truncated).toBe(true);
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
