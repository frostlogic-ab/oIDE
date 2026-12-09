import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PreviewPickerMessage } from '@oide/protocol';
import type { ArtifactMeta } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { ARTIFACT_CSP } from './core.js';
import { locateSource, SOURCE_MAP_MAX_BYTES } from './design-source-map.js';
import { artifactIdOfUrl, DRAFT_PREFIX, NET_PATH, NET_SOURCE, PICKER_PATH, PICKER_SOURCE, PreviewDraftError, PreviewDrafts, previewUrlOf, reactPreviewPage, resolveArtifactRequest, REACT_RUNTIME_PATH, versionPreviewUrlOf, withNetReporter, withPicker } from './artifact-preview.js';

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
  readFile: async (id: string, path: string) => {
    if (id === 'h1' && path === 'variants/bold.jsx') return { encoding: 'utf8', data: 'export default () => <p>Bold</p>;' };
    throw new Error(`Unknown artifact file ${path}`);
  },
  files: async (id: string) =>
    id === 'r1'
      ? [
          { path: 'App.jsx', size: 10, text: true },
          { path: 'logo.svg', size: 11, text: true },
          { path: 'photo.png', size: 99, text: false },
        ]
      : [{ path: 'index.html', size: 8, text: true }],
} as unknown as ArtifactStore;

describe('React variation preview page (artifacts.md › Variations)', () => {
  it('generates the page for variants/<name>.jsx at variants/<name>.jsx.html, and nothing for other paths', async () => {
    const page = await resolveArtifactRequest(store, 'oide-artifact://h1/variants/bold.jsx.html', runtime);
    expect(page && 'body' in page && page.body).toBe(reactPreviewPage('export default () => <p>Bold</p>;'));
    expect(await resolveArtifactRequest(store, 'oide-artifact://h1/variants/gone.jsx.html', runtime)).toBeNull();
    // Only directly under variants/.
    expect(await resolveArtifactRequest(store, 'oide-artifact://h1/variants/a/b.jsx.html', runtime)).toBeNull();
  });
});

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

describe('design checks (oide-check)', () => {
  type Finding = { rule: string; selector: string; tag: string; text: string; ratio?: number; need?: number; w?: number; h?: number };
  type Result = { type: string; id: number; findings: Finding[]; truncated: boolean; viewport: { w: number } };

  // The slice of a jsdom top page and its frame this test touches (see PageWindow below).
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
  /**
   * A test page: a frame whose parent is a top page, the picker evaluated in it, and a layout (jsdom
   * has none) where an element's box is its inline width and height, else 200×30.
   */
  async function check(body: string): Promise<Result> {
    const top = new JSDOM('<!doctype html><body><iframe></iframe></body>', { runScripts: 'outside-only' }).window as unknown as TopWindow;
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

/**
 * The picker running in a DOM page: the page's `window.parent` is a stand-in host that records what
 * is posted to it; messages "from the host" are message events whose source is that stand-in. Boxes
 * come from `data-rect` (jsdom lays nothing out).
 */
interface PageEvent {
  defaultPrevented: boolean;
}
interface PageElement {
  getAttribute(name: string): string | null;
  dispatchEvent(e: PageEvent): boolean;
  addEventListener(type: string, fn: () => void): void;
  appendChild(el: PageElement): PageElement;
  textContent: string | null;
  id: string;
}
/** The slice of a jsdom window these tests use (main's tsconfig has no DOM lib, and jsdom no types). */
interface PageWindow {
  eval(src: string): void;
  dispatchEvent(e: PageEvent): boolean;
  document: { querySelector(s: string): PageElement | null; querySelectorAll(s: string): ArrayLike<PageElement>; createElement(tag: string): PageElement; body: PageElement };
  HTMLElement: { prototype: { getBoundingClientRect: (this: PageElement) => object; scrollIntoView?: () => void } };
  Event: new (type: string) => PageEvent;
  MouseEvent: new (type: string, init: object) => PageEvent;
  KeyboardEvent: new (type: string, init: object) => PageEvent;
}
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, opts: object) => { window: PageWindow } };

function pickerPage(body: string) {
  const dom = new JSDOM(`<!doctype html><html><head><style>h2 { font-size: 24px; color: #7AA2F7; }</style></head><body>${body}</body></html>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  const posted: unknown[] = [];
  const host = { postMessage: vi.fn((m: unknown) => void posted.push(m)) };
  Object.defineProperty(win, 'parent', { value: host });
  win.HTMLElement.prototype.getBoundingClientRect = function (this: PageElement) {
    const [x, y, w, h] = (this.getAttribute('data-rect') ?? '0,0,0,0').split(',').map(Number) as [number, number, number, number];
    return { x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) };
  };
  win.eval(PICKER_SOURCE);
  const doc = win.document;
  const send = (data: unknown) => {
    const ev = new win.Event('message');
    Object.defineProperties(ev, { data: { value: data }, source: { value: host } });
    win.dispatchEvent(ev);
  };
  const el = (sel: string) => doc.querySelector(sel)!;
  const click = (sel: string) => el(sel).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  const move = (sel: string, altKey = false) => el(sel).dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true, altKey }));
  const key = (k: string, opts: { shiftKey?: boolean; altKey?: boolean } = {}, type: 'keydown' | 'keyup' = 'keydown') => {
    const ev = new win.KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...opts });
    doc.body.dispatchEvent(ev);
    return ev;
  };
  const of = (type: string) => posted.filter((m) => (m as { type: string }).type === type);
  const last = (type: string) => of(type).at(-1) as Record<string, unknown> | undefined;
  return { win, doc, posted, send, click, move, key, of, last };
}

const PAGE = `
  <main class="hero wide" data-rect="0,0,800,400" style="display:flex;flex-direction:column;gap:12px;padding:8px 16px;background-image:linear-gradient(red, blue)">
    <h2 class="title" data-rect="16,8,320,48" style="margin:4px 0 6px;border:2px solid rgb(1, 2, 3);border-radius:10px;font-weight:600;line-height:32px;letter-spacing:0.5px;text-align:center;opacity:0.9;box-shadow:0 1px 2px rgba(0, 0, 0, 0.2)">Pricing that scales</h2>
    <p data-rect="16,80,320,20" style="background-image:url(https://evil.example/x.png)">Plans for every team</p>
    <a href="#" data-rect="400,8,100,20">Buy</a>
  </main>`;

describe('picker: scroll kept across a reload of the preview', () => {
  it('reports where the page is scrolled, and scrolls back when asked', () => {
    vi.useFakeTimers();
    try {
      const p = pickerPage(PAGE);
      const scrollTo = vi.fn((o: { left: number; top: number }) => Object.assign(p.win, { scrollX: o.left, scrollY: o.top }));
      Object.assign(p.win, { scrollTo, scrollX: 0, scrollY: 640 });
      p.win.dispatchEvent(new p.win.Event('scroll'));
      p.win.dispatchEvent(new p.win.Event('scroll'));
      vi.advanceTimersByTime(200);
      // At most one report per 150 ms, and it parses as the screen expects.
      expect(p.of('oide-scroll')).toEqual([{ type: 'oide-scroll', x: 0, y: 640 }]);
      expect(PreviewPickerMessage.safeParse(p.last('oide-scroll')).success).toBe(true);
      p.send({ type: 'oide-scroll-to', x: 0, y: 320 });
      expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 320, behavior: 'instant' });
      // Junk is ignored.
      p.send({ type: 'oide-scroll-to', x: 'a', y: 1 });
      expect(scrollTo).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('picker: Select tool and measure', () => {
  it('posts nothing for clicks, keys or Alt-hovers while no tool is on', () => {
    const p = pickerPage(PAGE);
    expect(p.of('oide-picker-ready')).toHaveLength(1);
    p.click('h2');
    p.move('p', true);
    p.key('Enter', { shiftKey: true });
    p.key('Escape');
    p.key('v');
    expect(p.posted.map((m) => (m as { type: string }).type)).toEqual(['oide-picker-ready']);
  });

  it('select mode posts oide-selected with the box, the box model and the computed values, and it parses', () => {
    const p = pickerPage(PAGE);
    p.send({ type: 'oide-select-mode', on: true });
    p.click('h2');
    const m = p.last('oide-selected')!;
    expect(m).toMatchObject({
      selector: 'body > main.hero.wide > h2.title',
      tag: 'h2',
      text: 'Pricing that scales',
      rect: { x: 16, y: 8, w: 320, h: 48 },
      box: { margin: { top: 4, right: 0, bottom: 6, left: 0 }, border: { top: 2, right: 2, bottom: 2, left: 2 }, padding: { top: 0, right: 0, bottom: 0, left: 0 } },
      path: [{ tag: 'body', label: '' }, { tag: 'main', label: '.hero' }],
      nav: { parent: true, child: false, prev: false, next: true },
    });
    expect(m.style).toMatchObject({
      display: 'block',
      fontSize: '24px',
      fontWeight: '600',
      lineHeight: '32px',
      letterSpacing: '0.5px',
      textAlign: 'center',
      color: 'rgb(122, 162, 247)',
      borderRadius: '10px',
      borderStyle: 'solid',
      borderColor: 'rgb(1, 2, 3)',
      opacity: '0.9',
      boxShadow: 'rgba(0, 0, 0, 0.2) 0px 1px 2px',
    });
    expect(PreviewPickerMessage.safeParse(m).success).toBe(true);
    // The size label under the selection.
    expect(Array.from(p.doc.querySelectorAll('[data-oide-picker]')).some((d) => d.textContent === '320 \u00d7 48')).toBe(true);

    // The parent: flex props and gap; a gradient is reported, an image URL never is.
    p.key('Enter', { shiftKey: true });
    const parent = p.last('oide-selected')!;
    expect(parent).toMatchObject({ tag: 'main', box: { padding: { top: 8, right: 16, bottom: 8, left: 16 } }, nav: { child: true } });
    expect(parent.style).toMatchObject({ display: 'flex', flexDirection: 'column', rowGap: '12px', columnGap: '12px', backgroundImage: 'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))' });
    p.click('p');
    expect((p.last('oide-selected')!.style as Record<string, unknown>).backgroundImage).toBeUndefined();
  });

  it('steps through the tree with Enter, Shift+Enter, Tab and Shift+Tab, in the frame and from the parent', () => {
    const p = pickerPage(PAGE);
    p.send({ type: 'oide-select-mode', on: true });
    p.click('main');
    const tag = () => p.last('oide-selected')!.tag;
    p.key('Enter');
    expect(tag()).toBe('h2');
    p.key('Tab');
    expect(tag()).toBe('p');
    p.key('Tab', { shiftKey: true });
    expect(tag()).toBe('h2');
    p.send({ type: 'oide-select-nav', to: 'next' });
    expect(tag()).toBe('p');
    p.send({ type: 'oide-select-nav', to: 'parent' });
    expect(tag()).toBe('main');
    p.send({ type: 'oide-select-nav', to: 'child' });
    p.send({ type: 'oide-select-nav', to: 'up', levels: 2 });
    expect(tag()).toBe('body');
    // Nowhere to go: Tab is left to the browser (focus leaves the frame).
    p.click('a');
    expect(p.key('Tab').defaultPrevented).toBe(false);
    expect(p.key('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
  });

  it('with a selection, Alt-hover posts the distances (gaps apart, insets inside) and Alt up ends the measure', () => {
    const p = pickerPage(PAGE);
    p.send({ type: 'oide-select-mode', on: true });
    p.click('h2');
    p.move('a', true);
    expect(p.last('oide-measure')).toEqual({ type: 'oide-measure', tag: 'a', distances: { right: 64 } });
    p.move('p', true);
    expect(p.last('oide-measure')).toEqual({ type: 'oide-measure', tag: 'p', distances: { bottom: 24 } });
    // Red lines and their values are drawn in the page.
    expect(Array.from(p.doc.querySelectorAll('[data-oide-picker]')).some((d) => d.textContent === '24')).toBe(true);
    p.move('main', true);
    expect(p.last('oide-measure')).toEqual({ type: 'oide-measure', tag: 'main', distances: { top: 8, right: 464, bottom: 344, left: 16 } });
    p.key('Alt', {}, 'keyup');
    expect(p.of('oide-measure-end')).toHaveLength(1);
    // A plain hover does not measure.
    const before = p.of('oide-measure').length;
    p.move('a');
    expect(p.of('oide-measure')).toHaveLength(before);
    // Pressing Alt over the last hovered element measures to it.
    p.key('Alt', { altKey: true });
    expect(p.last('oide-measure')).toMatchObject({ tag: 'a' });
  });

  it('Esc cancels, V / C ask for a tool, and Comment and Select turn each other off', () => {
    const p = pickerPage(PAGE);
    p.send({ type: 'oide-select-mode', on: true });
    p.key('c');
    expect(p.last('oide-tool')).toEqual({ type: 'oide-tool', tool: 'comment' });
    p.key('Escape');
    expect(p.of('oide-pick-cancel')).toHaveLength(1);
    p.send({ type: 'oide-pick-mode', on: true });
    p.click('h2');
    expect(p.of('oide-selected')).toHaveLength(0);
    expect(p.last('oide-picked')).toMatchObject({ tag: 'h2' });
    p.send({ type: 'oide-select-mode', on: true });
    p.click('p');
    expect(p.of('oide-picked')).toHaveLength(1);
    expect(p.last('oide-selected')).toMatchObject({ tag: 'p' });
    // Off: the selection goes and nothing is posted any more.
    p.send({ type: 'oide-select-mode', on: false });
    const n = p.posted.length;
    p.click('h2');
    p.move('a', true);
    expect(p.posted).toHaveLength(n);
    // Only the parent window is listened to.
    const ev = new p.win.Event('message');
    Object.defineProperties(ev, { data: { value: { type: 'oide-select-mode', on: true } }, source: { value: p.win } });
    p.win.dispatchEvent(ev);
    p.click('h2');
    expect(p.posted).toHaveLength(n);
  });

  it('oide-set-vars sets and removes custom properties on the root only, and refuses anything else', () => {
    const p = pickerPage(PAGE);
    const root = (p.doc as unknown as { documentElement: { style: { getPropertyValue(name: string): string } } }).documentElement.style;
    p.send({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#FF0000' }, { name: 'color', value: 'red' }, { name: '--x', value: 'red; background: url(x)' }, { name: '--y', value: 'x'.repeat(201) }, null] });
    expect(root.getPropertyValue('--accent')).toBe('#FF0000');
    expect(root.getPropertyValue('color')).toBe('');
    expect(root.getPropertyValue('--x')).toBe('');
    expect(root.getPropertyValue('--y')).toBe('');
    p.send({ type: 'oide-set-vars', vars: [{ name: '--accent', value: null }] });
    expect(root.getPropertyValue('--accent')).toBe('');
    // Nothing is posted back.
    expect(p.posted.map((m) => (m as { type: string }).type)).toEqual(['oide-picker-ready']);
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

describe('past versions, read-only (ADR 0048)', () => {
  const db = openStore(':memory:');
  let t = 1_000;
  const real = new ArtifactStore({ db: db.database, appDataDir: join(root, 'versions-data'), projectPath: (id) => db.projects.pathOf(id), now: () => (t += 1_000) });
  const body = (hit: Awaited<ReturnType<typeof resolveArtifactRequest>>) => (hit && 'body' in hit ? hit.body : undefined);
  const utf8 = (path: string, data: string) => ({ path, encoding: 'utf8' as const, data });
  /** A multi-file design at v3 (v1: the page; v2: + its CSS and image, a red rule; v3: a blue rule) and a React one at v3. */
  const setup = async () => {
    const site = await real.create({ title: 'Site', kind: 'design', content: '<link rel="stylesheet" href="css/site.css"><img src="shots/a.png"><p>v1</p>' });
    await real.writeFiles(site.id, { files: [utf8('css/site.css', 'p{color:red}'), { path: 'shots/a.png', encoding: 'base64', data: Buffer.from('png').toString('base64') }] });
    await real.writeFiles(site.id, { files: [utf8('css/site.css', 'p{color:blue}')] });
    const app = await real.create({ title: 'App', kind: 'design', content: 'export default () => <p>one</p>;\n' });
    await real.save(app.id, 'export default () => <p>two</p>;\n');
    await real.save(app.id, 'export default () => <p>three</p>;\n');
    return { site: real.metaOf(site.id), app: real.metaOf(app.id) };
  };
  const ready = setup();
  const url = (id: string, rest: string) => `oide-artifact://${id}/__oide/v/${rest}`;

  it("builds the versioned URL of a version's entry; a React entry opens on the generated page", async () => {
    const { site, app } = await ready;
    expect(site.version).toBe(3);
    expect(app.entry).toMatch(/\.jsx$/);
    expect(versionPreviewUrlOf(site, 2, 'index.html')).toBe(`oide-artifact://${site.id}/__oide/v/2/index.html`);
    expect(versionPreviewUrlOf(site, 2, 'project/Main page.html')).toBe(`oide-artifact://${site.id}/__oide/v/2/project/Main%20page.html`);
    expect(versionPreviewUrlOf(app, 2, app.entry)).toBe(`oide-artifact://${app.id}/__oide/v/2/index.html`);
    expect((await real.versionSnapshot(site.id, 1)).entry).toBe('index.html');
  });

  it('serves the files of v2 under the versioned URL, its HTML with the frame scripts', async () => {
    const { site } = await ready;
    const page = await resolveArtifactRequest(real, url(site.id, '2/index.html'), runtime);
    expect(body(page)).toContain('<p>v1</p>');
    expect(body(page)).toContain(`<script src="/${NET_PATH}"></script>`);
    // Read-only: no source map (ADR 0046).
    expect(body(page)).toContain(`<script src="/${PICKER_PATH}" data-oide-map="off"></script>`);
    expect(body(page)).not.toContain('data-oide-src');
    const css =await resolveArtifactRequest(real, url(site.id, '2/css/site.css'), runtime);
    expect(css).toMatchObject({ mime: expect.stringMatching(/text\/css/) });
    expect(css && 'file' in css && css.file).toMatch(/[\\/]\.versions[\\/]2[\\/]css[\\/]site\.css$/);
    expect(await resolveArtifactRequest(real, url(site.id, '2/shots/a.png'), runtime)).toMatchObject({ mime: 'image/png' });
    // v1 had no CSS yet; v3's is another file.
    expect(await resolveArtifactRequest(real, url(site.id, '1/css/site.css'), runtime)).toBeNull();
    const v3 = await resolveArtifactRequest(real, url(site.id, '3/css/site.css'), runtime);
    expect(v3 && 'file' in v3 && v3.file).toMatch(/[\\/]\.versions[\\/]3[\\/]/);
  });

  it("answers a React design's v2 index.html with the generated page of that version's source", async () => {
    const { app } = await ready;
    const page = body(await resolveArtifactRequest(real, url(app.id, '2/index.html'), runtime));
    expect(page).toContain('id="oide-src"');
    expect(page).toContain('two');
    expect(page).not.toContain('three');
    expect(page).toContain(`<script src="/${REACT_RUNTIME_PATH}"></script>`);
    // Read-only: its runtime maps nothing (ADR 0046).
    expect(page).toMatch(/id="oide-src" data-file="[^"]+\.jsx" data-map="off"/);
  });

  it('refuses .., backslash, NUL, artifact.json, .versions, 8.3 names, unknown versions and other spellings', async () => {
    const { site } = await ready;
    for (const p of [
      '2/a%2F..%2F..%2F..%2Fartifact.json',
      '2/..%2Findex.html',
      '2/css%5Csite.css',
      '%5C%5Chost%5Cshare%5Cx',
      '2/index.html%00',
      '2/artifact.json',
      '2/ARTIFACT.JSON',
      '2/.versions/1/index.html',
      '2/css/.versions/x',
      '2/.VERSIONS./1/index.html',
      '2/VERSIO~1/1/index.html',
      '2/css/SITE~1.CSS',
      '2/.staging/x',
      '2/__oide/picker.js',
      '0/index.html',
      '01/index.html',
      '4/index.html',
      '99/index.html',
      '-1/index.html',
      '2',
      '2/',
    ]) {
      expect(await resolveArtifactRequest(real, url(site.id, p), runtime), p).toBeNull();
    }
    expect(await resolveArtifactRequest(real, `oide-artifact://${site.id}/__OIDE/v/2/index.html`, runtime)).toBeNull();
    expect(await resolveArtifactRequest(real, `oide-artifact://${site.id}/__oide/V/2/index.html`, runtime)).toBeNull();
    expect(await resolveArtifactRequest(real, url('nope', '2/index.html'), runtime)).toBeNull();
    await expect(real.versionSnapshot(site.id, 0)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(real.versionSnapshot(site.id, 4)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('refuses a link inside the snapshot, even one that stays inside it', async () => {
    const { site } = await ready;
    const snap = (await real.versionSnapshot(site.id, 2)).dir;
    // A junction (Windows, no privilege needed) or a directory link elsewhere.
    symlinkSync(join(snap, 'css'), join(snap, 'linked'), 'junction');
    expect(await resolveArtifactRequest(real, url(site.id, '2/css/site.css'), runtime)).not.toBeNull();
    expect(await resolveArtifactRequest(real, url(site.id, '2/linked/site.css'), runtime)).toBeNull();
    // A link out of the artifact to another one's folder.
    symlinkSync(real.dirOf((await ready).app.id), join(snap, 'out'), 'junction');
    expect(await resolveArtifactRequest(real, url(site.id, `2/out/.versions/1/${(await ready).app.entry}`), runtime)).toBeNull();
    expect(await resolveArtifactRequest(real, url(site.id, '2/out/artifact.json'), runtime)).toBeNull();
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

describe('picker: synced scroll (Compare › Visual)', () => {
  type ScrollToArgs = [ScrollToOptions] | [number, number];
  interface ScrollToOptions {
    left?: number;
    top?: number;
    behavior?: string;
  }
  /**
   * jsdom does not scroll: scrollTo and a user scroll set scrollX / scrollY on the window, clamped to
   * `page.maxY` (how far the page can scroll; a React design grows after load). With `smooth` (the
   * page's `scroll-behavior: smooth`), scrollTo without `behavior: 'instant'` animates as a browser
   * does: it returns at once and the offset moves in steps on later frames.
   */
  function scrollable(p: ReturnType<typeof pickerPage>, smooth = false) {
    const w = p.win as unknown as { scrollX: number; scrollY: number; scrollTo: (...a: ScrollToArgs) => void };
    const page = { maxY: 100_000 };
    let at = { x: 0, y: 0 };
    Object.defineProperty(w, 'scrollX', { get: () => at.x });
    Object.defineProperty(w, 'scrollY', { get: () => at.y });
    const scroll = (x: number, y: number) => {
      at = { x, y: Math.min(y, page.maxY) };
      p.win.dispatchEvent(new p.win.Event('scroll'));
    };
    const scrollTo = vi.fn((...a: ScrollToArgs) => {
      const [x, y, behavior] = typeof a[0] === 'object' ? [a[0].left ?? at.x, a[0].top ?? at.y, a[0].behavior] : [a[0], a[1] as number, undefined];
      if (!smooth || behavior === 'instant') return scroll(x, y);
      const from = at.y;
      [1, 2, 3, 4].forEach((step) => setTimeout(() => scroll(x, from + ((y - from) * step) / 4), step * 50));
    });
    w.scrollTo = scrollTo;
    return { scroll, scrollTo, page, y: () => at.y };
  }
  const to = (x: number, y: number) => ({ left: x, top: y, behavior: 'instant' });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('reports every 150 ms by default, and every animation frame once the parent turns sync on', async () => {
    const p = pickerPage(PAGE);
    const s = scrollable(p);
    s.scroll(0, 120);
    await wait(40);
    expect(p.of('oide-scroll')).toEqual([]);
    await wait(200);
    expect(p.of('oide-scroll')).toEqual([{ type: 'oide-scroll', x: 0, y: 120 }]);
    p.send({ type: 'oide-scroll-sync', on: true });
    s.scroll(0, 300);
    await wait(60);
    expect(p.last('oide-scroll')).toEqual({ type: 'oide-scroll', x: 0, y: 300 });
    expect(PreviewPickerMessage.safeParse(p.last('oide-scroll')).success).toBe(true);
  });

  it('scrolls instantly to the offset the parent sends without posting it back; junk is ignored', async () => {
    const p = pickerPage(PAGE);
    const s = scrollable(p);
    p.send({ type: 'oide-scroll-sync', on: true });
    p.send({ type: 'oide-scroll-to', x: 0, y: 500 });
    expect(s.scrollTo).toHaveBeenLastCalledWith(to(0, 500));
    await wait(200);
    expect(p.of('oide-scroll')).toEqual([]);
    p.send({ type: 'oide-scroll-to', x: 'a', y: -20 });
    expect(s.scrollTo).toHaveBeenCalledTimes(1);
    // The person scrolls on from there: that is posted.
    s.scroll(0, 640);
    await wait(60);
    expect(p.last('oide-scroll')).toEqual({ type: 'oide-scroll', x: 0, y: 640 });
  });

  it('scrolls instantly on a page with scroll-behavior: smooth, so no in-between offset is posted back', async () => {
    const p = pickerPage(PAGE);
    const s = scrollable(p, true);
    p.send({ type: 'oide-scroll-sync', on: true });
    p.send({ type: 'oide-scroll-to', x: 0, y: 600 });
    await wait(300);
    expect(s.y()).toBe(600);
    expect(p.of('oide-scroll')).toEqual([]);
  });

  it('keeps trying while the page grows, until the person scrolls or a newer offset comes', async () => {
    const p = pickerPage(PAGE);
    const s = scrollable(p);
    s.page.maxY = 300;
    p.send({ type: 'oide-scroll-to', x: 0, y: 900 });
    expect(s.y()).toBe(300);
    s.page.maxY = 2000;
    await wait(150);
    expect(s.y()).toBe(900);
    // Still too short: the person scrolls meanwhile, and is not pulled back.
    s.page.maxY = 300;
    p.send({ type: 'oide-scroll-to', x: 0, y: 1500 });
    s.scroll(0, 100);
    s.page.maxY = 2000;
    await wait(250);
    expect(s.y()).toBe(100);
    // A newer offset replaces an older one still being tried.
    s.page.maxY = 300;
    p.send({ type: 'oide-scroll-to', x: 0, y: 1500 });
    p.send({ type: 'oide-scroll-to', x: 0, y: 50 });
    s.page.maxY = 2000;
    await wait(250);
    expect(s.y()).toBe(50);
    expect(p.of('oide-scroll')).toEqual([{ type: 'oide-scroll', x: 0, y: 100 }]);
  });

  it('falls back to scrollTo(x, y) where the options form throws (old engines)', () => {
    const p = pickerPage(PAGE);
    const s = scrollable(p);
    s.scrollTo.mockImplementationOnce(() => {
      throw new TypeError('no options');
    });
    p.send({ type: 'oide-scroll-to', x: 0, y: 220 });
    expect(s.scrollTo).toHaveBeenLastCalledWith(0, 220);
    expect(s.y()).toBe(220);
  });
});

describe('preview drafts (live preview of unsaved edits)', () => {
  const draftUrl = (id: string, path: string) => `oide-artifact://${id}/${DRAFT_PREFIX}${path}`;
  const body = (hit: Awaited<ReturnType<typeof resolveArtifactRequest>>) => (hit && 'body' in hit ? hit.body : undefined);

  it("serves a React design's draft entry instead of the file, only at the draft URL", async () => {
    const drafts = new PreviewDrafts();
    await drafts.set(store, 'r1', 'App.jsx', 'export default () => <p style={{ color: "red" }}>Draft</p>;');
    const page = body(await resolveArtifactRequest(store, draftUrl('r1', 'index.html'), runtime, drafts));
    expect(page).toContain('Draft');
    expect(page).not.toContain('Hi</p>');
    // Same page shape as the saved one: the network reporter, the source block, the runtime, the picker.
    expect(page?.match(/<script/g)).toHaveLength(4);
    // Unsaved text: its runtime maps nothing (ADR 0046).
    expect(page).toContain('data-file="App.jsx" data-map="off"');
    // The saved URL (thumbnails, comment panes, review captures) still shows the saved version.
    expect(body(await resolveArtifactRequest(store, 'oide-artifact://r1/index.html', runtime, drafts))).toContain(JSON.stringify(SOURCE).slice(1, 20));
    expect(body(await resolveArtifactRequest(store, 'oide-artifact://r1/index.html', runtime, drafts))).not.toContain('Draft');
  });

  it('serves an HTML draft with the frame scripts, and every other file from disk', async () => {
    const drafts = new PreviewDrafts();
    await drafts.set(store, 'h1', 'index.html', '<body><h1>Draft</h1></body>');
    const page = await resolveArtifactRequest(store, draftUrl('h1', 'index.html'), runtime, drafts);
    expect(page?.mime).toMatch(/text\/html/);
    expect(body(page)).toContain('<h1>Draft</h1>');
    // Unsaved text: no source map (ADR 0046), its places are not the stored file's.
    expect(body(page)).toContain(`<script src="/${PICKER_PATH}" data-oide-map="off"></script>`);
    expect(body(page)).not.toContain('data-oide-src');
    expect(body(page)).toContain(`<script src="/${NET_PATH}"></script>`);
    // No draft for logo.svg: the file on disk, through the same folder checks.
    const logo = await resolveArtifactRequest(store, draftUrl('r1', 'logo.svg'), runtime, drafts);
    expect(logo).toMatchObject({ file: expect.stringContaining('logo.svg'), mime: 'image/svg+xml' });
    // Without drafts at all, the draft URL is the saved version (with its source map, ADR 0046).
    expect(body(await resolveArtifactRequest(store, draftUrl('h1', 'index.html'), runtime))).toContain('<p data-oide-src="index.html:0">x</p>');
  });

  it('refuses unsafe paths under the draft prefix, and only that exact prefix opens it', async () => {
    const drafts = new PreviewDrafts();
    for (const p of ['../artifact.json', 'artifact.json', '.versions/1/index.html', '__oide/react-runtime.js', '%5C%5Chost%5Cshare', 'a/../../x']) {
      expect(await resolveArtifactRequest(store, `oide-artifact://h1/${DRAFT_PREFIX}${p}`, runtime, drafts), p).toBeNull();
    }
    expect(await resolveArtifactRequest(store, 'oide-artifact://h1/__OIDE/draft/index.html', runtime, drafts)).toBeNull();
    expect(await resolveArtifactRequest(store, `oide-artifact://nope/${DRAFT_PREFIX}index.html`, runtime, drafts)).toBeNull();
  });

  it('refuses a draft for an unknown, binary or unsafe path, or an unknown artifact', async () => {
    const drafts = new PreviewDrafts();
    await expect(drafts.set(store, 'r1', 'missing.css', 'x')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(drafts.set(store, 'r1', 'photo.png', 'x')).rejects.toMatchObject({ code: 'invalid_input' });
    for (const p of ['../App.jsx', 'artifact.json', '__oide/draft/App.jsx', 'a\\b.css', '/App.jsx']) {
      await expect(drafts.set(store, 'r1', p, 'x'), p).rejects.toBeInstanceOf(PreviewDraftError);
    }
    await expect(drafts.set(store, 'nope', 'App.jsx', 'x')).rejects.toMatchObject({ code: 'not_found' });
    expect(drafts.has('r1')).toBe(false);
  });

  it('is gone after clear, and a draft cleared while it was being checked never lands', async () => {
    const drafts = new PreviewDrafts();
    await drafts.set(store, 'h1', 'index.html', '<h1>Draft</h1>');
    drafts.clear('h1', 'index.html');
    expect(drafts.has('h1')).toBe(false);
    // The saved page again (with its source map, ADR 0046).
    expect(body(await resolveArtifactRequest(store, draftUrl('h1', 'index.html'), runtime, drafts))).toContain('<p data-oide-src="index.html:0">x</p>');
    // null clears too (artifacts.previewDraft with content null).
    await drafts.set(store, 'h1', 'index.html', '<h1>Draft</h1>');
    await drafts.set(store, 'h1', 'index.html', null);
    expect(drafts.get('h1', 'index.html', 1)).toBeUndefined();
    // Save or discard races a draft still in flight: the clear wins.
    const pending = drafts.set(store, 'h1', 'index.html', '<h1>Late</h1>');
    drafts.clear('h1');
    await pending;
    expect(drafts.has('h1')).toBe(false);
  });

  it('answers only for the version it was set for', async () => {
    const drafts = new PreviewDrafts();
    await drafts.set(store, 'r1', 'App.jsx', 'draft');
    expect(drafts.get('r1', 'App.jsx', 1)).toBe('draft');
    expect(drafts.get('r1', 'App.jsx', 2)).toBeUndefined();
    drafts.clearAll();
    expect(drafts.has('r1')).toBe(false);
  });

  it('builds the draft preview URL under the prefix', () => {
    expect(previewUrlOf(metas.r1!, { draft: true })).toBe(`oide-artifact://r1/${DRAFT_PREFIX}index.html`);
    expect(previewUrlOf(metas.h1!)).toBe('oide-artifact://h1/index.html');
  });
});

describe('picker: comment markers link both ways, lost pins reported', () => {
  it('reports the pins it could not place only once the page settled, and a click on a marker posts its number', () => {
    vi.useFakeTimers();
    try {
      const p = pickerPage(PAGE);
      p.send({ type: 'oide-pins', pins: [{ n: 1, selector: 'main > h2' }, { n: 2, selector: '#gone' }, { n: 1.5, selector: 'p' }, { n: 3, selector: 7 }] });
      // Still loading (a React design may not have rendered yet): nothing is called lost.
      expect(p.of('oide-pins-placed')).toEqual([]);
      p.win.dispatchEvent(new p.win.Event('load'));
      vi.advanceTimersByTime(300);
      const placed = p.last('oide-pins-placed');
      expect(placed).toMatchObject({ type: 'oide-pins-placed', missing: [2] });
      expect(PreviewPickerMessage.safeParse(placed).success).toBe(true);
      // Drawn again after it settled (new pins): reported at once.
      p.send({ type: 'oide-pins', pins: [{ n: 1, selector: 'main > h2' }] });
      expect(p.last('oide-pins-placed')).toMatchObject({ missing: [] });

      // The marker's number takes the click (and keeps it from the page); no tool needs to be on.
      const badge = Array.from(p.doc.querySelectorAll('[data-oide-picker]')).find((el) => el.textContent === '1')!;
      expect(badge).toBeTruthy();
      const pageClick = vi.fn();
      p.doc.body.addEventListener('click', pageClick);
      badge.dispatchEvent(new p.win.MouseEvent('click', { bubbles: true, cancelable: true }));
      const clicked = p.last('oide-pin-clicked');
      expect(clicked).toMatchObject({ type: 'oide-pin-clicked', n: 1 });
      expect(PreviewPickerMessage.safeParse(clicked).success).toBe(true);
      expect(pageClick).not.toHaveBeenCalled();
      expect(p.of('oide-picked')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('outlines an element asked for before the page settled once it is there', () => {
    vi.useFakeTimers();
    try {
      const p = pickerPage(PAGE);
      const scrolled = vi.fn();
      p.win.HTMLElement.prototype.scrollIntoView = scrolled;
      p.send({ type: 'oide-highlight', selector: '#later' });
      expect(scrolled).not.toHaveBeenCalled();
      const later = p.doc.createElement('section');
      later.id = 'later';
      p.doc.body.appendChild(later);
      p.win.dispatchEvent(new p.win.Event('load'));
      vi.advanceTimersByTime(300);
      expect(scrolled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
