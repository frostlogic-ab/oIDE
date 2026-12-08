import { HTML_DESIGN_ENTRY, type ArtifactMeta } from '@oide/protocol';
import { isReactEntry, safeEntry, type ArtifactStore } from '@oide/store';
import { readFile } from 'node:fs/promises';
import { ARTIFACT_SCHEME, resolveArtifactUrl } from './core.js';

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
const PICKER_TAG = `<script src="/${PICKER_PATH}"></script>`;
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
 * Point and comment, and Select (Artifacts › open view › Preview toolbar). Inert until the Artifacts
 * screen (the frame's parent, and only it) turns a tool on:
 * - `{ type: 'oide-pick-mode', on: true }` (Comment): it outlines the element under the pointer,
 *   swallows the click and posts `oide-picked` (a CSS selector, tag, the start of its text, the page,
 *   its box) to the parent; Esc posts `oide-pick-cancel`. `{ type: 'oide-pins', pins }` draws numbered
 *   markers on the elements already commented.
 * - `{ type: 'oide-select-mode', on: true }` (Select): hover outlines, a click selects (accent box and
 *   a "320 × 48" label under it) and posts `oide-selected` (selector, tag, text, box, box model, a
 *   subset of the computed style as bounded strings, the ancestor path, where it can step to). Enter /
 *   Shift+Enter select the first child / the parent, Tab / Shift+Tab the next / previous sibling (also
 *   from the parent: `{ type: 'oide-select-nav', to }`). With a selection, holding Alt over another
 *   element draws red distance lines and posts `oide-measure` (the distances); `oide-measure-end` when
 *   Alt is released. Esc posts `oide-pick-cancel`; V / C post `oide-tool` to switch tools.
 * It reads only the page's own DOM, makes no requests (the artifact CSP blocks them anyway) and posts
 * only to the parent, which treats every message as untrusted (PreviewPickerMessage in @oide/protocol).
 */
export const PICKER_SOURCE = String.raw`(function () {
  'use strict';
  if (window.__oidePicker) return;
  window.__oidePicker = true;
  var host = window.parent;
  if (!host || host === window) return;
  var on = false;
  var hover = null;
  // Select tool: its own hover outline, the selection's box and size label, the measure layers.
  var selOn = false;
  var selected = null;
  var selHover = null;
  var selBox = null;
  var selLabel = null;
  var lastHover = null;
  var measuring = null;
  var mlayers = [];
  var SKIP = /^(SCRIPT|STYLE|TEMPLATE|LINK|META|NOSCRIPT|TITLE|HEAD|BASE)$/;
  var STYLE_KEYS = ['display', 'position', 'width', 'height', 'flexDirection', 'flexWrap', 'justifyContent', 'alignItems', 'gridTemplateColumns', 'gridTemplateRows', 'rowGap', 'columnGap', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'color', 'backgroundColor', 'backgroundImage', 'borderStyle', 'borderColor', 'borderRadius', 'boxShadow', 'opacity'];
  var pins = [];
  var marks = [];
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
    if (!on && !selOn) return;
    var el = target(e);
    if (!el) return;
    if (on) {
      if (!hover) hover = layer('border:2px solid #7AA2F7;border-radius:4px;background:rgba(122,162,247,0.12);');
      place(hover, el, 2);
      return;
    }
    lastHover = el;
    if (e.altKey && selected && el !== selected) {
      if (selHover) selHover.style.display = 'none';
      measureTo(el);
      return;
    }
    endMeasure();
    if (el === selected) { if (selHover) selHover.style.display = 'none'; return; }
    if (!selHover) selHover = layer('border:1px solid #7AA2F7;');
    place(selHover, el, 0);
  }
  function swallow(e) {
    if ((!on && !selOn) || !target(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function onClick(e) {
    if (!on && !selOn) return;
    var el = target(e);
    if (!el) return;
    swallow(e);
    if (selOn) { selectEl(el); return; }
    var r = el.getBoundingClientRect();
    post({ type: 'oide-picked', selector: selectorOf(el), tag: el.tagName.toLowerCase().slice(0, 40), text: textOf(el), page: page(), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, viewport: { w: window.innerWidth || 1, h: window.innerHeight || 1 } });
  }
  function editable(el) { return !!(el && el.nodeType === 1 && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))); }
  function onKey(e) {
    if (!on && !selOn) return;
    if (selOn && e.key === 'Alt') {
      if (selected && lastHover && lastHover !== selected) measureTo(lastHover);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); post({ type: 'oide-pick-cancel' }); return; }
    if (editable(e.target)) return;
    var k = String(e.key || '').toLowerCase();
    if (!e.shiftKey && (k === 'v' || k === 'c')) { e.preventDefault(); post({ type: 'oide-tool', tool: k === 'v' ? 'select' : 'comment' }); return; }
    if (!selOn || !selected) return;
    // Only when there is somewhere to go, so Tab still leaves the frame from the last sibling.
    var to = e.key === 'Enter' ? (e.shiftKey ? 'parent' : 'child') : e.key === 'Tab' ? (e.shiftKey ? 'prev' : 'next') : '';
    if (to && destination(to, 0)) { e.preventDefault(); go(to, 0); }
  }
  function onKeyUp(e) { if (e.key === 'Alt') endMeasure(); }
  function setOn(v) {
    on = v === true;
    if (on) setSel(false);
    document.documentElement.style.cursor = on ? 'crosshair' : '';
    if (!on && hover) hover.style.display = 'none';
  }
  function setSel(v) {
    selOn = v === true;
    if (selOn && on) setOn(false);
    if (!selOn) {
      selected = null;
      lastHover = null;
      endMeasure();
      if (selHover) selHover.style.display = 'none';
    }
    drawSelection();
  }

  // ---- Select tool
  function tagOf(el) { return el.tagName.toLowerCase().slice(0, 40); }
  function usable(el) { return !!el && el.nodeType === 1 && el !== document.documentElement && !ours(el) && !SKIP.test(el.tagName); }
  function parentOf(el) { var p = el.parentElement; return el !== document.body && p && p !== document.documentElement ? p : null; }
  function firstChild(el) { var c = el.firstElementChild; while (c && !usable(c)) c = c.nextElementSibling; return c; }
  function sibling(el, next) { var n = el; do { n = next ? n.nextElementSibling : n.previousElementSibling; } while (n && !usable(n)); return n; }
  function destination(to, levels) {
    if (!selected) return null;
    if (to === 'parent') return parentOf(selected);
    if (to === 'child') return firstChild(selected);
    if (to === 'next' || to === 'prev') return sibling(selected, to === 'next');
    if (to === 'up') { var n = selected; for (var i = 0; i < levels && n; i++) n = parentOf(n); return n; }
    return null;
  }
  function go(to, levels) {
    if (!selOn) return;
    var n = destination(to, levels);
    if (n && usable(n)) selectEl(n);
  }
  function num(v) { return Math.round(v * 100) / 100; }
  function px(v) { var n = parseFloat(v); return isFinite(n) ? num(n) : 0; }
  function sides(cs, pre, post) { return { top: px(cs[pre + 'Top' + post]), right: px(cs[pre + 'Right' + post]), bottom: px(cs[pre + 'Bottom' + post]), left: px(cs[pre + 'Left' + post]) }; }
  function labelOf(el) {
    if (el.id) return ('#' + el.id).slice(0, 80);
    var c = String(el.getAttribute('class') || '').trim().split(/\s+/)[0];
    return c ? ('.' + c).slice(0, 80) : '';
  }
  function infoOf(el) {
    var cs = window.getComputedStyle(el);
    var style = {};
    for (var i = 0; i < STYLE_KEYS.length; i++) {
      var k = STYLE_KEYS[i];
      var v = cs[k];
      if (typeof v !== 'string' || !v) continue;
      // Gradients only: an image URL never leaves the frame.
      if (k === 'backgroundImage' && (!/gradient\(/i.test(v) || /url\(/i.test(v))) continue;
      style[k] = v.slice(0, 300);
    }
    var path = [];
    for (var p = parentOf(el); p && path.length < 12; p = parentOf(p)) path.unshift({ tag: tagOf(p), label: labelOf(p) });
    var r = el.getBoundingClientRect();
    return {
      type: 'oide-selected', selector: selectorOf(el), tag: tagOf(el), text: textOf(el), page: page(),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height }, viewport: { w: window.innerWidth || 1, h: window.innerHeight || 1 },
      box: { margin: sides(cs, 'margin', ''), padding: sides(cs, 'padding', ''), border: sides(cs, 'border', 'Width') },
      style: style, path: path,
      nav: { parent: !!parentOf(el), child: !!firstChild(el), prev: !!sibling(el, false), next: !!sibling(el, true) }
    };
  }
  function selectEl(el) {
    if (!usable(el)) return;
    selected = el;
    endMeasure();
    if (selHover) selHover.style.display = 'none';
    drawSelection();
    post(infoOf(el));
  }
  function drawSelection() {
    if (!selOn || !selected || !selected.isConnected) {
      if (selBox) selBox.style.display = 'none';
      if (selLabel) selLabel.style.display = 'none';
      return;
    }
    if (!selBox) selBox = layer('border:2px solid #7AA2F7;');
    if (!selLabel) selLabel = layer('padding:1px 6px;border-radius:4px;background:#7AA2F7;color:#0E1013;font:600 11px/16px Inter,system-ui,sans-serif;white-space:nowrap;');
    place(selBox, selected, 1);
    var r = selected.getBoundingClientRect();
    selLabel.textContent = num(r.width) + ' \u00d7 ' + num(r.height);
    selLabel.style.display = 'block';
    var lw = selLabel.offsetWidth || 0;
    var vh = window.innerHeight || 0;
    selLabel.style.left = Math.max(0, r.left + r.width / 2 - lw / 2) + 'px';
    selLabel.style.top = (vh && r.bottom + 24 > vh ? Math.max(0, r.top - 22) : r.bottom + 4) + 'px';
  }

  // ---- Measure (Alt): Figma-style redlines from the selection to the element under the pointer.
  function edges(el) { var r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.left + r.width, b: r.top + r.height }; }
  function distancesOf(a, b) {
    var d = {};
    if (b.l >= a.r || b.r <= a.l || b.t >= a.b || b.b <= a.t) {
      if (b.l >= a.r) d.right = num(b.l - a.r); else if (b.r <= a.l) d.left = num(a.l - b.r);
      if (b.t >= a.b) d.bottom = num(b.t - a.b); else if (b.b <= a.t) d.top = num(a.t - b.b);
    } else {
      // One holds the other (or they overlap): the insets between matching edges.
      d.top = num(Math.abs(a.t - b.t)); d.right = num(Math.abs(b.r - a.r)); d.bottom = num(Math.abs(b.b - a.b)); d.left = num(Math.abs(a.l - b.l));
    }
    return d;
  }
  function redline(x1, y1, x2, y2, v) {
    if (!(v > 0)) return;
    var line = layer('background:#F08A8A;');
    line.style.left = Math.min(x1, x2) + 'px';
    line.style.top = Math.min(y1, y2) + 'px';
    line.style.width = (x1 === x2 ? 1 : Math.abs(x2 - x1)) + 'px';
    line.style.height = (y1 === y2 ? 1 : Math.abs(y2 - y1)) + 'px';
    var tag = layer('padding:0 4px;border-radius:3px;background:#F08A8A;color:#0E1013;font:600 10px/14px Inter,system-ui,sans-serif;white-space:nowrap;');
    tag.textContent = String(v);
    tag.style.left = ((x1 + x2) / 2 + (x1 === x2 ? 4 : -10)) + 'px';
    tag.style.top = ((y1 + y2) / 2 + (y1 === y2 ? 4 : -7)) + 'px';
    mlayers.push(line, tag);
  }
  function measureTo(el) {
    if (measuring === el || !selected) return;
    clearMeasure();
    measuring = el;
    var a = edges(selected);
    var b = edges(el);
    var d = distancesOf(a, b);
    var outline = layer('border:1px solid #F08A8A;');
    place(outline, el, 0);
    mlayers.push(outline);
    var ox = Math.max(a.l, b.l);
    var oy = Math.max(a.t, b.t);
    var x = ox < Math.min(a.r, b.r) ? (ox + Math.min(a.r, b.r)) / 2 : (a.l + a.r) / 2;
    var y = oy < Math.min(a.b, b.b) ? (oy + Math.min(a.b, b.b)) / 2 : (a.t + a.b) / 2;
    var inset = d.top !== undefined && d.right !== undefined;
    if (d.top !== undefined) redline(x, inset ? Math.min(a.t, b.t) : b.b, x, inset ? Math.max(a.t, b.t) : a.t, d.top);
    if (d.bottom !== undefined) redline(x, inset ? Math.min(a.b, b.b) : a.b, x, inset ? Math.max(a.b, b.b) : b.t, d.bottom);
    if (d.left !== undefined) redline(inset ? Math.min(a.l, b.l) : b.r, y, inset ? Math.max(a.l, b.l) : a.l, y, d.left);
    if (d.right !== undefined) redline(inset ? Math.min(a.r, b.r) : a.r, y, inset ? Math.max(a.r, b.r) : b.l, y, d.right);
    post({ type: 'oide-measure', tag: tagOf(el), distances: d });
  }
  function clearMeasure() {
    mlayers.forEach(function (l) { if (l.parentNode) l.parentNode.removeChild(l); });
    mlayers = [];
  }
  function endMeasure() {
    if (!measuring) return;
    clearMeasure();
    measuring = null;
    post({ type: 'oide-measure-end' });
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
    drawSelection();
    if (measuring) { var m = measuring; clearMeasure(); measuring = null; measureTo(m); }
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
    else if (d.type === 'oide-select-mode') setSel(d.on);
    else if (d.type === 'oide-select-nav' && typeof d.to === 'string') go(d.to, typeof d.levels === 'number' && isFinite(d.levels) ? Math.max(0, Math.min(50, Math.floor(d.levels))) : 0);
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
  document.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', endMeasure);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  // React designs render after load: draw the pins again once the page has settled.
  window.addEventListener('load', function () { setTimeout(drawPins, 300); });
  post({ type: 'oide-picker-ready', page: page() });
})();
`;

/** An HTML page with the picker added (before the last `</body>`, else at the end). */
export function withPicker(html: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at === -1 ? `${html}\n${PICKER_TAG}\n` : `${html.slice(0, at)}${PICKER_TAG}\n${html.slice(at)}`;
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

/** Every HTML page main serves: the network reporter first, the picker last. */
export function withFrameScripts(html: string): string {
  return withPicker(withNetReporter(html));
}

/**
 * The page that previews a React design. The source goes in a JSON script block with `<`, U+2028
 * and U+2029 escaped, so no source text can close the block or start markup (`</script>` stays a
 * string); the runtime reads it with JSON.parse. Nothing in the page comes from anywhere else.
 */
export function reactPreviewPage(source: string): string {
  const json = JSON.stringify(source).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `${NET_TAG}\n` +
    '<title>Preview</title>\n</head>\n<body>\n' +
    '<div id="root"></div>\n' +
    `<script type="application/json" id="oide-src">${json}</script>\n` +
    `<script src="/${REACT_RUNTIME_PATH}"></script>\n` +
    `${PICKER_TAG}\n` +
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
  if (isReactDesign(meta) && rel === HTML_DESIGN_ENTRY) {
    try {
      const { content } = await artifacts.read(id);
      return { body: reactPreviewPage(content), mime: HTML_MIME };
    } catch {
      return null;
    }
  }
  const hit = resolveArtifactUrl(artifacts, url);
  // Every HTML page gets the network reporter and the point-and-comment picker (inert until the
  // Artifacts screen turns it on).
  if (hit && /^text\/html\b/i.test(hit.mime)) {
    try {
      return { body: withFrameScripts(await readFile(hit.file, 'utf8')), mime: hit.mime };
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
 * the generated page at `index.html`.
 */
export function previewUrlOf(meta: Pick<ArtifactMeta, 'id' | 'kind' | 'entry'>): string {
  const path = isReactDesign(meta) ? HTML_DESIGN_ENTRY : safeEntry(meta);
  return `${ARTIFACT_SCHEME}://${encodeURIComponent(meta.id)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
