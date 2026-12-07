import { HTML_DESIGN_ENTRY, type ArtifactMeta } from '@oide/protocol';
import { isReactEntry, safeEntry, type ArtifactStore } from '@oide/store';
import { readFile } from 'node:fs/promises';
import { ARTIFACT_SCHEME, resolveArtifactUrl } from './core.js';
import { withSourceMap, type SourceMapState } from './design-source-map.js';

/**
 * React designs (ADR 0013). A claude.ai design is usually a React component (`App.jsx`), which a
 * browser cannot run as is. The preview iframe loads `oide-artifact://<id>/index.html`; for a React
 * design main answers with a generated page that holds the source as JSON and loads the bundled
 * offline runtime (apps/desktop/src/artifact-runtime) from `/__oide/react-runtime.js`. The runtime
 * compiles the JSX in the sandboxed frame and renders it. The artifact CSP stays as it is: no network
 * beyond the web hosts the user allowed (ADR 0032).
 */

/** The paths under `__oide/`; anything else there is refused. */
export const REACT_RUNTIME_PATH = '__oide/react-runtime.js';
/** The point-and-comment picker, loaded by every HTML page main serves (see PICKER_SOURCE). */
export const PICKER_PATH = '__oide/picker.js';
/** The picker tag; `data-oide-map` tells it whether the page carries the source map (ADR 0046). */
const pickerTag = (map: SourceMapState) => `<script src="/${PICKER_PATH}" data-oide-map="${map}"></script>`;
/**
 * `?oide-map=off` on a preview URL serves the page without the source map (ADR 0046): grid
 * thumbnails and captures, which are pictures, not something to edit.
 */
export const SOURCE_MAP_PARAM = 'oide-map';
/** The network reporter, loaded first by every HTML page main serves (see NET_SOURCE). */
export const NET_PATH = '__oide/net.js';
const NET_TAG = `<script src="/${NET_PATH}"></script>`;

/**
 * Network reporter (ADR 0032). Previews load nothing from the web unless the user allowed the host, so
 * a design that pulls a font or an image from a CDN is silently broken. This script, the first one in
 * every page main serves, listens for CSP violations and posts `{ type: 'oide-blocked-host', host }`
 * to the parent (once per https host on the default port, only for the directives a grant opens:
 * scripts, styles, images, fonts, media, fetch) so the Artifacts screen can ask "Allow
 * this site?". It reads only the violation event, makes no requests and posts only to the parent,
 * which validates every message (PreviewNetMessage in @oide/protocol) and lets the user decide.
 */
export const NET_SOURCE = String.raw`(function () {
  'use strict';
  if (window.__oideNet) return;
  window.__oideNet = true;
  var host = window.parent;
  if (!host || host === window) return;
  var seen = {};
  var count = 0;
  // Only what a grant opens: frames, workers, forms and <base> stay off whatever the user allows.
  var grantable = /^(script-src|script-src-elem|style-src|style-src-elem|img-src|font-src|media-src|connect-src)$/;
  document.addEventListener('securitypolicyviolation', function (e) {
    if (!grantable.test(String(e.effectiveDirective || e.violatedDirective || ''))) return;
    var u;
    try { u = new URL(String(e.blockedURI || '')); } catch (err) { return; }
    if (u.protocol !== 'https:' || u.port || !u.hostname) return;
    var h = u.hostname.toLowerCase();
    if (seen[h] || count >= 50) return;
    seen[h] = true;
    count++;
    try { host.postMessage({ type: 'oide-blocked-host', host: h }, '*'); } catch (err) { /* parent gone */ }
  }, true);
})();
`;

/**
 * Point and comment (Artifacts › open view › Comment). Inert until the Artifacts screen (the frame's
 * parent, and only it) posts `{ type: 'oide-pick-mode', on: true }`: then it outlines the element under
 * the pointer, swallows the click and posts `oide-picked` (a CSS selector, tag, the start of its text,
 * the page, its box) to the parent; Esc posts `oide-pick-cancel`. `{ type: 'oide-pins', pins }` draws
 * numbered markers on the elements already commented. It reads only the page's own DOM, makes no
 * requests (the artifact CSP blocks them anyway) and posts only to the parent, which treats every
 * message as untrusted (PreviewPickerMessage in @oide/protocol).
 */
export const PICKER_SOURCE = String.raw`(function () {
  'use strict';
  if (window.__oidePicker) return;
  window.__oidePicker = true;
  var host = window.parent;
  if (!host || host === window) return;
  var on = false;
  var hover = null;
  var pins = [];
  var marks = [];
  // Whether this page carries the source map (ADR 0046): 'on', 'off' (a thumbnail or capture) or
  // 'too-large' (served without it). Read once, from this script's own tag.
  var me = document.currentScript;
  var map = String((me && me.getAttribute('data-oide-map')) || 'off');
  if (map !== 'on' && map !== 'too-large') map = 'off';
  function post(m) { try { host.postMessage(m, '*'); } catch (e) { /* parent gone */ } }
  function page() { try { return decodeURIComponent(location.pathname.replace(/^\/+/, '')).slice(0, 500); } catch (e) { return ''; } }
  function esc(v) { return window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, '\\$&'); }
  function ours(el) { return !!(el && el.closest && el.closest('[data-oide-picker]')); }
  function selectorOf(el) {
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement && parts.length < 6) {
      if (el.id) {
        var byId = '#' + esc(el.id);
        try { if (document.querySelectorAll(byId).length === 1) { parts.unshift(byId); break; } } catch (e) { /* odd id */ }
      }
      var tag = el.tagName.toLowerCase();
      var part = tag;
      var cls = String(el.getAttribute('class') || '').trim().split(/\s+/).filter(function (c) { return c && c.length < 40; }).slice(0, 2);
      if (cls.length) part += '.' + cls.map(esc).join('.');
      var p = el.parentElement;
      if (p) {
        var same = 0;
        var at = 0;
        for (var i = 0; i < p.children.length; i++) {
          if (p.children[i].tagName === el.tagName) { same++; if (p.children[i] === el) at = same; }
        }
        if (same > 1) part += ':nth-of-type(' + at + ')';
      }
      parts.unshift(part);
      if (tag === 'body') break;
      el = p;
    }
    return parts.join(' > ').slice(0, 500);
  }
  // Where the element comes from in the design's files, and how many elements share that source
  // (a React element made in a loop). Never part of a selector: pins and CSS stay source-free.
  function srcOf(el) {
    var v = el.getAttribute('data-oide-src');
    if (!v || v.length > 600) return null;
    var n = 0;
    var all = document.querySelectorAll('[data-oide-src]');
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-oide-src') === v) n++;
    return { src: v, instances: Math.max(1, n) };
  }
  function textOf(el) { return String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300); }
  function layer(css) {
    var d = document.createElement('div');
    d.setAttribute('data-oide-picker', '');
    d.setAttribute('aria-hidden', 'true');
    d.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;' + css;
    (document.body || document.documentElement).appendChild(d);
    return d;
  }
  function place(d, el, pad) {
    var r = el.getBoundingClientRect();
    d.style.left = (r.left - pad) + 'px';
    d.style.top = (r.top - pad) + 'px';
    d.style.width = (r.width + pad * 2) + 'px';
    d.style.height = (r.height + pad * 2) + 'px';
    d.style.display = 'block';
  }
  function target(e) { var el = e.target; return el && el.nodeType === 1 && !ours(el) && el !== document.documentElement ? el : null; }
  function onMove(e) {
    if (!on) return;
    var el = target(e);
    if (!el) return;
    if (!hover) hover = layer('border:2px solid #7AA2F7;border-radius:4px;background:rgba(122,162,247,0.12);');
    place(hover, el, 2);
  }
  function swallow(e) {
    if (!on || !target(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function onClick(e) {
    if (!on) return;
    var el = target(e);
    if (!el) return;
    swallow(e);
    var r = el.getBoundingClientRect();
    var m = { type: 'oide-picked', selector: selectorOf(el), tag: el.tagName.toLowerCase().slice(0, 40), text: textOf(el), page: page(), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, viewport: { w: window.innerWidth || 1, h: window.innerHeight || 1 } };
    var s = map === 'on' ? srcOf(el) : null;
    if (s) { m.src = s.src; m.instances = s.instances; }
    post(m);
  }
  function onKey(e) {
    if (on && e.key === 'Escape') { e.preventDefault(); post({ type: 'oide-pick-cancel' }); }
  }
  function setOn(v) {
    on = v === true;
    document.documentElement.style.cursor = on ? 'crosshair' : '';
    if (!on && hover) hover.style.display = 'none';
  }
  function drawPins() {
    marks.forEach(function (m) { if (m.box.parentNode) m.box.parentNode.removeChild(m.box); if (m.badge.parentNode) m.badge.parentNode.removeChild(m.badge); });
    marks = [];
    pins.forEach(function (p) {
      var el = null;
      try { el = document.querySelector(p.selector); } catch (e) { el = null; }
      if (!el) return;
      var box = layer('border:2px dashed #F2C078;border-radius:4px;');
      var badge = layer('min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#F2C078;color:#0E1013;font:600 11px/18px Inter,system-ui,sans-serif;text-align:center;');
      badge.textContent = String(p.n);
      marks.push({ el: el, box: box, badge: badge });
    });
    reposition();
  }
  function reposition() {
    marks.forEach(function (m) {
      place(m.box, m.el, 2);
      var r = m.el.getBoundingClientRect();
      m.badge.style.left = Math.max(0, r.left - 9) + 'px';
      m.badge.style.top = Math.max(0, r.top - 9) + 'px';
      m.badge.style.display = 'block';
    });
  }
  window.addEventListener('message', function (e) {
    if (e.source !== host) return;
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'oide-pick-mode') setOn(d.on);
    else if (d.type === 'oide-pins' && Array.isArray(d.pins)) {
      pins = d.pins.filter(function (p) { return p && typeof p.selector === 'string' && p.selector.length <= 500 && typeof p.n === 'number'; }).slice(0, 100);
      drawPins();
    }
  });
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('pointerdown', swallow, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  // React designs render after load: draw the pins again once the page has settled.
  window.addEventListener('load', function () { setTimeout(drawPins, 300); });
  post({ type: 'oide-picker-ready', page: page(), map: map });
})();
`;

/** An HTML page with the picker added (before the last `</body>`, else at the end). */
export function withPicker(html: string, map: SourceMapState = 'off'): string {
  const tag = pickerTag(map);
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at === -1 ? `${html}\n${tag}\n` : `${html.slice(0, at)}${tag}\n${html.slice(at)}`;
}

/**
 * An HTML page with the network reporter as its first script, so it hears the violations of the
 * `<link>`s and `<img>`s that follow: right after the first `<head>` tag, else right after the
 * doctype (a script before it would switch the page to quirks mode), else at the very start.
 */
export function withNetReporter(html: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  const at = head ? head.index + head[0].length : afterDoctype(html);
  return `${html.slice(0, at)}${NET_TAG}${html.slice(at)}`;
}

/**
 * The index just after a leading `<!doctype …>` (only whitespace and comments before it), else 0.
 * A plain scan, not one regex: a lazy comment body inside a repeated group backtracks exponentially.
 */
function afterDoctype(html: string): number {
  let i = 0;
  for (;;) {
    while (i < html.length && /\s/.test(html[i]!)) i++;
    if (!html.startsWith('<!--', i)) break;
    const end = html.indexOf('-->', i + 4);
    if (end === -1) return 0;
    i = end + 3;
  }
  if (html.slice(i, i + 9).toLowerCase() !== '<!doctype') return 0;
  const close = html.indexOf('>', i);
  return close === -1 ? 0 : close + 1;
}

/**
 * Every HTML page main serves: the source map (ADR 0046) when `path` is given (the page's path inside
 * the artifact) and the page is not too large, then the network reporter first and the picker last.
 * The map goes on first, so its offsets are those of the file as stored.
 */
export function withFrameScripts(html: string, path?: string): string {
  const mapped = path === undefined ? { html, state: 'off' as const } : withSourceMap(html, path);
  return withPicker(withNetReporter(mapped.html), mapped.state);
}

/**
 * The page that previews a React design. The source goes in a JSON script block with `<`, U+2028
 * and U+2029 escaped, so no source text can close the block or start markup (`</script>` stays a
 * string); the runtime reads it with JSON.parse. Nothing in the page comes from anywhere else.
 */
export function reactPreviewPage(source: string, opts: { file?: string; sourceMap?: boolean } = {}): string {
  const map = opts.sourceMap === false ? 'off' : 'on';
  const file = (opts.file ?? 'App.jsx').replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const json = JSON.stringify(source).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `${NET_TAG}\n` +
    '<title>Preview</title>\n</head>\n<body>\n' +
    '<div id="root"></div>\n' +
    `<script type="application/json" id="oide-src" data-file="${file}" data-map="${map}">${json}</script>\n` +
    `<script src="/${REACT_RUNTIME_PATH}"></script>\n` +
    `${pickerTag(map)}\n` +
    '</body>\n</html>\n'
  );
}

export type ArtifactResponse = { file: string; mime: string } | { body: string; mime: string };

const JS_MIME = 'text/javascript; charset=utf-8';
const HTML_MIME = 'text/html; charset=utf-8';

/**
 * What `oide-artifact://<id>/<path>` answers: the runtime (only `__oide/react-runtime.js`, only for
 * an artifact that exists), the generated page for a React design's `index.html`, or a file inside
 * the artifact's folder (resolveArtifactUrl and its checks). Anything else is null (404).
 */
export async function resolveArtifactRequest(artifacts: ArtifactStore, url: string, runtimeFile: string | undefined): Promise<ArtifactResponse | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:`) return null;
  let id: string;
  let rel: string;
  try {
    id = decodeURIComponent(u.hostname || u.host);
    rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
  let meta;
  try {
    meta = artifacts.metaOf(id);
  } catch {
    return null;
  }
  // `__oide` is oIDE's own namespace (case-folded, as Windows and macOS ignore case): one exact file.
  const first = rel.split(/[\\/]/)[0]?.toLowerCase().replace(/[. ]+$/, '');
  if (first === '__oide') {
    if (rel === PICKER_PATH) return { body: PICKER_SOURCE, mime: JS_MIME };
    if (rel === NET_PATH) return { body: NET_SOURCE, mime: JS_MIME };
    return rel === REACT_RUNTIME_PATH && runtimeFile ? { file: runtimeFile, mime: JS_MIME } : null;
  }
  if (meta.version === 0) return null; // nothing retrieved yet
  const sourceMap = u.searchParams.get(SOURCE_MAP_PARAM) !== 'off';
  if (isReactDesign(meta) && rel === HTML_DESIGN_ENTRY) {
    try {
      const { content } = await artifacts.read(id);
      return { body: reactPreviewPage(content, { file: safeEntry(meta), sourceMap }), mime: HTML_MIME };
    } catch {
      return null;
    }
  }
  const hit = resolveArtifactUrl(artifacts, url);
  // Every HTML page gets the network reporter and the point-and-comment picker (inert until the
  // Artifacts screen turns it on), and the source map unless the URL turns it off (ADR 0046).
  if (hit && /^text\/html\b/i.test(hit.mime)) {
    try {
      return { body: withFrameScripts(await readFile(hit.file, 'utf8'), sourceMap ? rel : undefined), mime: hit.mime };
    } catch {
      return null;
    }
  }
  return hit;
}

/** The artifact id of an `oide-artifact://<id>/…` URL, or undefined. */
export function artifactIdOfUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== `${ARTIFACT_SCHEME}:`) return undefined;
    return decodeURIComponent(u.hostname || u.host) || undefined;
  } catch {
    return undefined;
  }
}

/** A design that opens on React source (`App.jsx`, or any .jsx / .tsx entry): previewed through the generated page. */
export function isReactDesign(meta: Pick<ArtifactMeta, 'kind' | 'entry'>): boolean {
  return meta.kind === 'design' && isReactEntry(safeEntry(meta));
}

/**
 * `oide-artifact://<id>/<entry>` with each path segment encoded, so relative links in the entry
 * (`site.css`, `shots/home.png`, other pages) resolve against its folder. A React design opens on
 * the generated page at `index.html`. `sourceMap: false` (thumbnails, captures) serves the page
 * without the `data-oide-src` attributes (ADR 0046).
 */
export function previewUrlOf(meta: Pick<ArtifactMeta, 'id' | 'kind' | 'entry'>, opts: { sourceMap?: boolean } = {}): string {
  const path = isReactDesign(meta) ? HTML_DESIGN_ENTRY : safeEntry(meta);
  const query = opts.sourceMap === false ? `?${SOURCE_MAP_PARAM}=off` : '';
  return `${ARTIFACT_SCHEME}://${encodeURIComponent(meta.id)}/${path.split('/').map(encodeURIComponent).join('/')}${query}`;
}
