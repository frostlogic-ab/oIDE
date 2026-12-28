import { ARTIFACT_LIMITS, HTML_DESIGN_ENTRY, isSafeArtifactPath, REACT_VARIANT_PAGE, type ArtifactMeta } from '@oide/protocol';
import { isReactEntry, safeEntry, type ArtifactStore } from '@oide/store';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { ARTIFACT_SCHEME, artifactMimeOf, fileInsideFolder, resolveArtifactUrl } from './core.js';
import { SOURCE_MAP_PARAM, withoutSourceMap } from './artifact-scheme.js';
import { withSourceMap, type SourceMapState } from './design-source-map.js';

/**
 * React designs (ADR 0013). A claude.ai design is usually a React component (`App.jsx`), which a
 * browser cannot run as is. The preview iframe loads `oide-artifact://<id>/index.html`; for a React
 * design main answers with a generated page that holds the source as JSON and loads the bundled
 * offline runtime (apps/desktop/src/artifact-runtime) from `/__oide/react-runtime.js`. The runtime
 * compiles the JSX in the sandboxed frame and renders it. The artifact CSP stays as it is: no network
 * beyond the web hosts the user allowed (ADR 0032).
 */

/**
 * Past versions (ADR 0048): `__oide/v/<n>/<path>` is file `<path>` of version n's snapshot
 * (`.versions/<n>/`), served read-only with the same checks, CSP and frame scripts as the current
 * version. The request names only the number; the store finds the folder.
 */
export const VERSION_PREFIX = '__oide/v/';
/** The paths under `__oide/`; anything else there is refused. */
export const REACT_RUNTIME_PATH = '__oide/react-runtime.js';
/** The point-and-comment picker, loaded by every HTML page main serves (see PICKER_SOURCE). */
export const PICKER_PATH = '__oide/picker.js';
/** The picker tag; `data-oide-map` tells it whether the page carries the source map (ADR 0046). */
const pickerTag = (map: SourceMapState) => `<script src="/${PICKER_PATH}" data-oide-map="${map}"></script>`;
export { SOURCE_MAP_PARAM } from './artifact-scheme.js';
/** The network reporter, loaded first by every HTML page main serves (see NET_SOURCE). */
export const NET_PATH = '__oide/net.js';
const NET_TAG = `<script src="/${NET_PATH}"></script>`;
/** Assets › Blocks thumbnails: `?oide-block=<name>` shows only that block of the page (see BLOCK_VIEW_SOURCE). */
export const BLOCK_VIEW_PATH = '__oide/block.js';
export const BLOCK_VIEW_PARAM = 'oide-block';
/**
 * The block view: once the page is parsed, its body holds only a copy of the element marked
 * `data-oide-block` with the name the script tag carries (the page's styles still apply). Reads and
 * changes nothing else, posts nothing.
 */
export const BLOCK_VIEW_SOURCE = String.raw`(function () {
  'use strict';
  var me = document.currentScript;
  var name = me ? me.getAttribute('data-name') : null;
  if (!name) return;
  function show() {
    var all = document.querySelectorAll('[data-oide-block]');
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('data-oide-block') !== name) continue;
      var copy = all[i].cloneNode(true);
      document.body.replaceChildren(copy);
      document.body.style.margin = '0';
      document.body.style.padding = '16px';
      return;
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
  else show();
})();
`;
/** The block view's tag for a block name (attribute-escaped; at most 100 characters, one line). */
export function blockViewTag(name: string): string {
  const safe = name.slice(0, 100).replace(/[&"<>\r\n]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<script src="/${BLOCK_VIEW_PATH}" data-name="${safe}"></script>`;
}
/**
 * Live preview of unsaved edits: `oide-artifact://<id>/__oide/draft/<path>` is the artifact as the
 * user is editing it (PreviewDrafts below), every other URL the saved version. Only the open view's
 * preview loads it, so grid thumbnails, comment panes and review captures never see a draft.
 */
export const DRAFT_PREFIX = '__oide/draft/';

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
 *   markers on the elements already commented. A click on a marker's number posts `oide-pin-clicked`
 *   (its number); once the page has settled (load and 300 ms) each drawing posts `oide-pins-placed`
 *   with the numbers whose selector found no element on this page (the tray flags them).
 * - `{ type: 'oide-select-mode', on: true }` (Select): hover outlines, a click selects (accent box and
 *   a "320 × 48" label under it) and posts `oide-selected` (selector, tag, text, box, box model, a
 *   subset of the computed style as bounded strings, the ancestor path, where it can step to). Enter /
 *   Shift+Enter select the first child / the parent, Tab / Shift+Tab the next / previous sibling (also
 *   from the parent: `{ type: 'oide-select-nav', to }`). With a selection, holding Alt over another
 *   element draws red distance lines and posts `oide-measure` (the distances); `oide-measure-end` when
 *   Alt is released. Esc with a selection clears it (one element or several) and posts
 *   `oide-deselected`, as does a click on the empty page (the body itself, or below it) and
 *   `{ type: 'oide-select-clear' }`; Esc with nothing selected posts `oide-pick-cancel` (the tool
 *   goes off). V / C post `oide-tool` to switch tools.
 * - `{ type: 'oide-set-vars', vars: [{ name, value }] }` (Design panel › Styles): sets custom properties
 *   (`--name` only, at most 200, values up to 200 characters without `; { } < >`) on the page's root
 *   element as a live preview of an edit; `value: null` removes one again. Nothing else is touched.
 * - `{ type: 'oide-apply-style', src?, selector?, styles: [{ prop, value }], text? }` (Design panel
 *   direct edits): sets inline styles on the elements with that `data-oide-src` (else the one the
 *   selector finds) as a live preview; `value: null` puts back what the page had, as does `text: null`
 *   for the text (only of an element without child elements); `classes: [{ name, on }]` adds
 *   (`true`) or removes (`false`) a class, or puts back the page's own (`null`). Property names are lowercase CSS
 *   names, values at most 300 characters without `; { } < >`. The selection is reported again.
 *   With Select on, a double-click on a text-only element edits its text in place (Enter or a
 *   click away posts `oide-text-edited`, Esc puts it back), as do F2 and `{ type: 'oide-edit-text' }`
 *   (Design panel › Edit text) for the selection; Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z post
 *   `oide-history` so the panel's Undo / Redo work from inside the frame, and Ctrl/Cmd+S posts
 *   `oide-save`.
 * - Layers panel: `{ type: 'oide-tree-watch', on: true }` makes the frame post `oide-tree` (the
 *   page's elements under `body` in document order, at most 2000 and 30 deep: tag, kind, a name from
 *   `data-name`, id, first class or the start of the text, `data-oide-src`, hidden) now and again
 *   (debounced) after each change of the page's elements; with it on, `oide-selected` carries the
 *   element's row (`node`). `{ type: 'oide-select-node', index, src? }` selects a row's element (Select
 *   on); `{ type: 'oide-hide', index, src?, tag?, name?, hidden }` hides it in the preview only (`display: none`,
 *   never saved; the screen keeps the list and sends it again after each load, by `src` when it has
 *   one, else by its place, then only while the element there has that `tag` and `name`: the rows
 *   are read once for it when nothing watches them). `{ type: 'oide-structure', op, … }` shows a structural edit live by the
 *   elements' `data-oide-src`: `duplicate` (src, newId: the copies' references get `+newId`),
 *   `delete` (src), `move` (src, beforeSrc or intoSrc), `insert` (html or cloneSrc; intoSrc, afterSrc, beforeSrc or none: the end of body), `wrap` (srcs, ref: a flex-column `div`
 *   around them), `unwrap` (src), `rename` (src, name: `data-name`). With Select on and an element
 *   selected, Ctrl/Cmd+D, Del, Ctrl/Cmd+G, Shift+Ctrl/Cmd+G and Ctrl/Cmd+[ / ] post `oide-layers-key`;
 *   Alt+1 posts `oide-layers-toggle`.
 * - Insert where dropped or clicked: `{ type: 'oide-drop-probe', x, y }` (an Assets drag over the
 *   preview, in the page's CSS pixels; `clear: true` ends it) and `{ type: 'oide-place-mode', on }`
 *   (Frame or Text with nothing selected: the pointer places, a click ends it) find the element under
 *   the point and where a new element would go by it (before or after it along its parent's flow, or
 *   last inside a frame from the frame's middle; `end` on the page itself), draw the insertion line,
 *   and post `oide-drop-place` (zone, selector, tag, label, src; `final: true` for the click). Esc
 *   while placing posts `oide-place-cancel`.
 * - Canvas (Select on, one element selected): 8 resize handles, padding handles and gap handles (a flex
 *   or grid container's), all picker layers (`data-oide-handle`). A drag sets the inline style live and,
 *   on release, posts `oide-canvas-edit` (action resize / padding / gap / move / nudge, the styles);
 *   dragging the selection moves a positioned element (`left` / `top`) or, in a flex or grid parent,
 *   reorders it (ghost, insertion line) and posts `oide-canvas-reorder` (beforeSrc or intoSrc). Resize
 *   and move snap within 4px to the siblings' and the parent's edges and centres, with guides and
 *   distances. A positioned element moves through the sides that hold it (left / top, right / bottom,
 *   or both). Arrow keys nudge (margin in the flow, unless that margin is auto: then
 *   `oide-canvas-refused` says why; the sides that hold it when positioned); with several selected,
 *   all of them move (the outermost ones), in one `oide-canvas-edit` whose `also` lists the others,
 *   or none does. A duplicate keeps the multiple selection on the copies; a delete drops the
 *   deleted ones from it. Shift+click (or
 *   `oide-select-node` with `add: true`) adds to or takes from a multiple selection, posted as
 *   `oide-multi-selected` (each one's box, position, left / top, and the shared parent's layout).
 * - Canvas frame (`{ type: 'oide-canvas-frame', on: true }`, the design Canvas): Select inspects only:
 *   no handles or gestures, no text edited in place, and none of the edit keys (Ctrl/Cmd+Z, Ctrl/Cmd+S,
 *   the Layers keys, F / T, arrow nudges), so nothing the Canvas does not keep is ever shown as made.
 *   Ctrl/Cmd+wheel posts `oide-wheel` (pointer and deltas) instead of zooming the page, the Canvas's
 *   zoom keys post `oide-canvas-key`, and the page posts `oide-page-height` (its body's height and the
 *   viewport height it was measured at) now, after the page or the frame changes size, and again when
 *   the Canvas sends `oide-canvas-frame` (as it does after a frame's width changes).
 * - By finger (`pointer: coarse`): a marker's number has a hit area of 44 px on the screen (`oide-pins` with
 *   `scale`: how large the frame is drawn), and the drag handles are not drawn, as only a mouse drags them.
 *   `{ type: 'oide-tap', x, y }` (a Canvas frame, which takes no touch of its own: the Canvas pans and pinches
 *   over it) is a click at that point of the page. `{ type: 'oide-show', selector?, cover? }` scrolls that
 *   element, else the selection, into the part of the page above the lowest `cover` CSS pixels (a comment form
 *   lies there) and keeps it there when the frame is resized (a sheet or the keyboard opened), until the
 *   person moves the page; `selector: null` ends it.
 * - Scroll: the page posts `oide-scroll` (the document's scroll offset in CSS pixels) at most every
 *   150 ms, or once per animation frame after `{ type: 'oide-scroll-sync', on: true }` (Compare ›
 *   Visual); `{ type: 'oide-scroll-to', x, y }` scrolls it there at once (`behavior: 'instant'`,
 *   whatever the page's `scroll-behavior`), retrying for a second while the page grows, without
 *   posting that scroll back.
 * - `{ type: 'oide-check', id }` (Check) runs the design checks at the frame's current width and
 *   answers `oide-check-result` (at most 100 findings: rule, selector, tag, the start of the text
 *   and numbers such as the contrast ratio or the box size; never free text of its own):
 *   text contrast below 4.5:1 (3:1 for large text) from computed colours, `<img>` without `alt`,
 *   controls without an accessible name, controls under 24×24 px, and elements reaching past the
 *   right edge of the page. `{ type: 'oide-highlight', selector }` outlines one element and scrolls it
 *   into view (null clears; a selector that finds nothing before the page settles is tried again then).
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
  var hoverEl = null;
  // A finger is the main pointer (the renderer's touch: variant asks the same).
  var finger = false;
  try { finger = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) { finger = false; }
  // How large the parent draws this frame (oide-pins): a marker is a finger's size on the screen, not in the page.
  var pinScale = 1;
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
  // Elements an Insert tool never puts anything inside (it goes after them instead).
  var VOIDISH = /^(AREA|BASE|BR|COL|EMBED|HR|IMG|INPUT|LINK|META|PARAM|SOURCE|TRACK|WBR|TEXTAREA|SELECT|IFRAME|SVG|VIDEO|AUDIO|CANVAS|PICTURE|OBJECT|SCRIPT|STYLE|TEMPLATE)$/i;
  var STYLE_KEYS = ['display', 'position', 'width', 'height', 'flexDirection', 'flexWrap', 'justifyContent', 'alignItems', 'gridTemplateColumns', 'gridTemplateRows', 'rowGap', 'columnGap', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'color', 'backgroundColor', 'backgroundImage', 'borderStyle', 'borderColor', 'borderRadius', 'boxShadow', 'opacity'];
  var pins = [];
  var marks = [];
  // Direct edits: what the page had before the panel changed an element (per element, per property).
  var originals = typeof WeakMap === 'function' ? new WeakMap() : null;
  var editing = null;
  var editingWas = '';
  // Layers panel: the elements of the last tree posted (a row's index is its place here), and the
  // ones hidden in the preview with what their inline display was.
  var TREE_MAX = 2000;
  var TREE_DEPTH = 30;
  var treeOn = false;
  var treeEls = [];
  var treeTimer = null;
  var hiddenEls = [];
  var hiddenWas = [];
  // A Canvas frame (oide-canvas-frame): Select inspects only (no handles, gestures, in-place text or
  // edit keys); Ctrl/Cmd+wheel and the Canvas's zoom keys go to the Canvas; the page's height is posted.
  var canvasFrame = false;
  var lastHeight = '';
  var heightTimer = null;
  // Whether this page carries the source map (ADR 0046): 'on', 'off' (a thumbnail or capture) or
  // 'too-large' (served without it). Read once, from this script's own tag.
  var me = document.currentScript;
  var map = String((me && me.getAttribute('data-oide-map')) || 'off');
  if (map !== 'on' && map !== 'too-large') map = 'off';
  function post(m) { try { host.postMessage(m, '*'); } catch (e) { /* parent gone */ } }
  // The file's path in the design: the web server serves it under /_frame/<key>/artifact/<id>/ (server/http.ts).
  function page() { try { return decodeURIComponent(location.pathname.replace(/^\/+/, '')).replace(/^_frame\/[^/]+\/artifact\/[^/]+\//, '').replace(/^__oide\/draft\//, '').slice(0, 500); } catch (e) { return ''; } }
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
    if (placing) { probe(e.clientX, e.clientY); return; }
    if (drag) { dragMove(e); if (drag && drag.kind !== 'press') return; }
    if (!on && !selOn) return;
    var el = target(e);
    if (!el) return;
    if (on) {
      if (!hover) hover = layer('border:2px solid #7AA2F7;border-radius:4px;background:rgba(122,162,247,0.12);');
      hoverEl = el;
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
  function inEditing(e) { return !!(editing && e.target && e.target.nodeType === 1 && editing.contains(e.target)); }
  function swallow(e) {
    if (placing && target(e)) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); return; }
    if ((!on && !selOn) || !target(e) || inEditing(e)) return;
    // A press on the selection may become a drag (reorder, move). Chromium fires no mousedown /
    // mousemove / mouseup after a cancelled pointerdown, so that one is only kept from the page.
    if (e.type === 'pointerdown' && selOn && !canvasFrame && selected && !e.shiftKey && !extras.length && (e.target === selected || selected.contains(e.target))) {
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function onClick(e) {
    if (placing) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      var pl = placeAt(e.clientX, e.clientY);
      setPlacing(false);
      post(placeMsg(pl, true));
      return;
    }
    if (!on && !selOn) return;
    if (dragged) { dragged = false; e.preventDefault(); e.stopPropagation(); return; }
    // Select: a click on the empty page (the body itself, or below it) clears the selection.
    if (selOn && !e.shiftKey && (e.target === document.body || e.target === document.documentElement)) {
      e.preventDefault();
      e.stopPropagation();
      if (editing) commitText();
      if (selected) clearSelection();
      return;
    }
    var el = target(e);
    if (!el || inEditing(e)) return;
    if (editing) commitText();
    swallow(e);
    if (selOn) { if (e.shiftKey && selected) toggleMulti(el); else selectEl(el); return; }
    var r = el.getBoundingClientRect();
    var m = { type: 'oide-picked', selector: selectorOf(el), tag: el.tagName.toLowerCase().slice(0, 40), text: textOf(el), page: page(), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, viewport: { w: window.innerWidth || 1, h: window.innerHeight || 1 } };
    var s = map === 'on' ? srcOf(el) : null;
    if (s) { m.src = s.src; m.instances = s.instances; }
    post(m);
  }
  function editable(el) { return !!(el && el.nodeType === 1 && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))); }
  function canvasKey(e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')) return 'zoom_in';
    if (mod && !e.altKey && (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract')) return 'zoom_out';
    if (!mod && !e.altKey && e.shiftKey && e.code === 'Digit1') return 'fit';
    if (!mod && !e.altKey && e.shiftKey && e.code === 'Digit0') return 'actual';
    if (!mod && !e.altKey && e.shiftKey && e.code === 'Digit2') return 'frame';
    return '';
  }
  function onKey(e) {
    if (placing && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPlacing(false); post({ type: 'oide-place-cancel' }); return; }
    if (canvasFrame && !editable(e.target)) {
      var ck = canvasKey(e);
      if (ck) { e.preventDefault(); e.stopPropagation(); post({ type: 'oide-canvas-key', key: ck }); return; }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'Digit1' || e.key === '1') && !editing && !canvasFrame) {
      e.preventDefault();
      post({ type: 'oide-layers-toggle' });
      return;
    }
    if (!on && !selOn) return;
    if (editing) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelText(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); commitText(); }
      return;
    }
    if (selOn && !canvasFrame && (e.ctrlKey || e.metaKey) && !e.altKey && String(e.key || '').toLowerCase() === 'z' && !editable(e.target)) {
      e.preventDefault();
      post({ type: 'oide-history', redo: !!e.shiftKey });
      return;
    }
    if (selOn && !canvasFrame && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 's') {
      e.preventDefault();
      post({ type: 'oide-save' });
      return;
    }
    if (selOn && !canvasFrame && selected && !editable(e.target)) {
      var mod = e.ctrlKey || e.metaKey;
      var lk = String(e.key || '').toLowerCase();
      var act = '';
      if (mod && !e.altKey && !e.shiftKey && lk === 'd') act = 'duplicate';
      else if (mod && !e.altKey && lk === 'g') act = e.shiftKey ? 'ungroup' : 'group';
      else if (mod && !e.altKey && (lk === '[' || e.code === 'BracketLeft')) act = 'move_up';
      else if (mod && !e.altKey && (lk === ']' || e.code === 'BracketRight')) act = 'move_down';
      else if (!mod && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) act = 'delete';
      if (act) { e.preventDefault(); e.stopPropagation(); post({ type: 'oide-layers-key', action: act }); return; }
    }
    if (selOn && e.key === 'Alt') {
      if (selected && lastHover && lastHover !== selected) measureTo(lastHover);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Esc with a selection clears it (Select stays on); Esc again leaves the tool.
    if (e.key === 'Escape') { e.preventDefault(); if (selOn && selected) clearSelection(); else post({ type: 'oide-pick-cancel' }); return; }
    if (editable(e.target)) return;
    if (selOn && !canvasFrame && selected && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) { e.preventDefault(); nudge(e.key, e.shiftKey ? 10 : 1); return; }
    // F2: edit the selection's text in place, as a double-click does (keyboard users).
    if (selOn && !canvasFrame && selected && e.key === 'F2') { e.preventDefault(); startText(selected); return; }
    var k = String(e.key || '').toLowerCase();
    if (!e.shiftKey && (k === 'v' || k === 'c')) { e.preventDefault(); post({ type: 'oide-tool', tool: k === 'v' ? 'select' : 'comment' }); return; }
    if (selOn && !canvasFrame && !e.shiftKey && (k === 'f' || k === 't')) { e.preventDefault(); post({ type: 'oide-insert-key', what: k === 'f' ? 'frame' : 'text' }); return; }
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
      if (placing) setPlacing(false);
      if (editing) cancelText();
      cancelDrag();
      extras = [];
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
    var info = {
      type: 'oide-selected', selector: selectorOf(el), tag: tagOf(el), text: textOf(el), page: page(),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height }, viewport: { w: window.innerWidth || 1, h: window.innerHeight || 1 },
      box: { margin: sides(cs, 'margin', ''), padding: sides(cs, 'padding', ''), border: sides(cs, 'border', 'Width') },
      style: style, path: path,
      nav: { parent: !!parentOf(el), child: !!firstChild(el), prev: !!sibling(el, false), next: !!sibling(el, true) }
    };
    var pe = el.parentElement;
    if (pe) { var pcs = window.getComputedStyle(pe); info.parent = { display: String(pcs.display || '').slice(0, 300), flexDirection: String(pcs.flexDirection || '').slice(0, 300) }; }
    info.inline = { width: String(el.style.width || '').slice(0, 300), height: String(el.style.height || '').slice(0, 300), flex: String(el.style.flex || '').slice(0, 300) };
    info.textOnly = textOnly(el);
    if (el.tagName === 'IMG') info.alt = String(el.getAttribute('alt') || '').slice(0, 300);
    var bn = el.getAttribute('data-oide-block');
    if (bn) info.block = String(bn).slice(0, 100);
    info.container = !VOIDISH.test(el.tagName);
    // Where it comes from (ADR 0046), for direct edits; never part of the selector or the CSS.
    var s = map === 'on' ? srcOf(el) : null;
    if (s) { info.src = s.src; info.instances = s.instances; }
    var ni = treeOn ? treeEls.indexOf(el) : -1;
    if (ni >= 0) info.node = ni;
    return info;
  }
  // Nothing selected any more, Select still on (Esc, a click on the empty page, the parent's
  // oide-select-clear): the outlines go and the parent hears oide-deselected.
  function clearSelection() {
    if (editing) cancelText();
    cancelDrag();
    extras = [];
    selected = null;
    endMeasure();
    if (selHover) selHover.style.display = 'none';
    drawSelection();
    post({ type: 'oide-deselected' });
  }
  function selectEl(el, keep) {
    if (!usable(el)) return;
    if (!keep && extras.length) { extras = []; selected = el; postMulti(); }
    selected = el;
    endMeasure();
    if (selHover) selHover.style.display = 'none';
    drawSelection();
    post(infoOf(el));
  }
  function drawSelection() {
    drawMulti();
    drawHandles();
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
  function redline(x1, y1, x2, y2, v, list) {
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
    (list || mlayers).push(line, tag);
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
  // The page has settled (load, then a moment for a React design to render): only then is a pin whose
  // selector finds nothing reported as lost (oide-pins-placed), never while the page is still building.
  var settled = false;
  function drawPins() {
    marks.forEach(function (m) { if (m.box.parentNode) m.box.parentNode.removeChild(m.box); if (m.badge.parentNode) m.badge.parentNode.removeChild(m.badge); });
    marks = [];
    var missing = [];
    pins.forEach(function (p) {
      var el = null;
      try { el = document.querySelector(p.selector); } catch (e) { el = null; }
      if (!el) { missing.push(p.n); return; }
      var box = layer('border:2px dashed #F2C078;border-radius:4px;');
      // The badge takes clicks (the only picker layer that does): a click opens its comment in the tray.
      var badge = layer('min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#F2C078;color:#0E1013;font:600 11px/18px Inter,system-ui,sans-serif;text-align:center;pointer-events:auto;cursor:pointer;');
      if (finger) {
        // 22px to look at and a clear border around it that takes the tap: 44px in all.
        var u = 1 / pinScale;
        badge.style.minWidth = badge.style.height = 44 * u + 'px';
        badge.style.border = 11 * u + 'px solid transparent';
        badge.style.backgroundClip = 'padding-box';
        badge.style.borderRadius = 22 * u + 'px';
        badge.style.font = '600 ' + 13 * u + 'px/' + 22 * u + 'px Inter,system-ui,sans-serif';
      }
      badge.textContent = String(p.n);
      badge.title = 'Comment ' + p.n;
      var n = p.n;
      badge.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); }, false);
      badge.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'oide-pin-clicked', n: n, page: page() });
      }, false);
      marks.push({ el: el, box: box, badge: badge });
    });
    reposition();
    if (settled) post({ type: 'oide-pins-placed', page: page(), missing: missing });
  }
  function reposition() {
    drawSelection();
    if (measuring) { var m = measuring; clearMeasure(); measuring = null; measureTo(m); }
    if (finger && hover && hoverEl && hover.style.display !== 'none') place(hover, hoverEl, 2);
    // By finger the badge has a clear border: that may lie outside the page, the number may not.
    var edge = finger ? 11 / pinScale : 0;
    var off = finger ? 22 / pinScale : 9;
    marks.forEach(function (m) {
      place(m.box, m.el, 2);
      var r = m.el.getBoundingClientRect();
      m.badge.style.left = Math.max(-edge, r.left - off) + 'px';
      m.badge.style.top = Math.max(-edge, r.top - off) + 'px';
      m.badge.style.display = 'block';
    });
    if (flash && flashEl && flash.style.display !== 'none') place(flash, flashEl, 3);
  }
  // ---------------------------------------------------------------- design checks (oide-check)
  var CHECK_MAX = 100;
  var SCAN_MAX = 10000;
  var CONTROLS = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"]';
  function hex2(h) { return parseInt(h.length === 1 ? h + h : h, 16); }
  function parseColor(s) {
    s = String(s || '').trim().toLowerCase();
    if (!s || s === 'transparent') return [0, 0, 0, 0];
    var m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,\/]\s*([\d.]+)(%?))?\s*\)$/.exec(s);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4]];
    m = /^#([0-9a-f]{3,8})$/.exec(s);
    if (m && m[1].length !== 5 && m[1].length !== 7) {
      var x = m[1];
      var n = x.length <= 4 ? 1 : 2;
      var a = x.length === 4 || x.length === 8 ? hex2(x.substr(n * 3, n)) / 255 : 1;
      return [hex2(x.substr(0, n)), hex2(x.substr(n, n)), hex2(x.substr(n * 2, n)), a];
    }
    if (s === 'white') return [255, 255, 255, 1];
    if (s === 'black') return [0, 0, 0, 1];
    return null;
  }
  function over(top, under) {
    var a = top[3];
    return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
  }
  function lum(c) {
    function ch(v) { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  }
  // The colour behind an element: its own and its ancestors' backgrounds over a white canvas; null
  // when an image or gradient is behind it (no way to know the colour, so no finding).
  function backdrop(el) {
    var layers = [];
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      var cs = getComputedStyle(e);
      var img = String(cs.backgroundImage || 'none');
      if (img && img !== 'none' && img !== 'initial') return null;
      var c = parseColor(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    var bg = [255, 255, 255, 1];
    for (var i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  }
  function shown(el, cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function hiddenFromAT(el) { return !!(el.closest && el.closest('[aria-hidden="true"]')); }
  function ownText(el) {
    var t = '';
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) t += c.nodeValue;
    return t.replace(/\s+/g, ' ').trim();
  }
  function textById(ids) {
    return String(ids || '').split(/\s+/).map(function (id) { var e = id && document.getElementById(id); return e ? String(e.textContent || '') : ''; }).join(' ').trim();
  }
  function nameOf(el) {
    var t = (el.getAttribute('aria-label') || '').trim() || textById(el.getAttribute('aria-labelledby'));
    if (t) return t;
    var tag = el.tagName.toLowerCase();
    var type = String(el.getAttribute('type') || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (el.labels && el.labels.length) for (var i = 0; i < el.labels.length; i++) if (String(el.labels[i].textContent || '').trim()) return 'label';
      if (tag === 'input' && (type === 'submit' || type === 'reset')) return 'default';
      if (tag === 'input' && type === 'button' && String(el.value || '').trim()) return 'value';
      if (tag === 'input' && type === 'image') return (el.getAttribute('alt') || '').trim() || (el.getAttribute('title') || '').trim();
      return (el.getAttribute('placeholder') || '').trim() || (el.getAttribute('title') || '').trim();
    }
    if (String(el.textContent || '').trim()) return 'text';
    var named = el.querySelectorAll('img[alt],[aria-label],svg title,[aria-labelledby]');
    for (var j = 0; j < named.length; j++) {
      var n = named[j];
      var v = n.tagName.toLowerCase() === 'title' ? n.textContent : n.getAttribute('alt') || n.getAttribute('aria-label') || textById(n.getAttribute('aria-labelledby'));
      if (String(v || '').trim()) return 'child';
    }
    return (el.getAttribute('title') || '').trim();
  }
  // A link inside a sentence takes its size from the text (WCAG 2.5.8's inline exception).
  function inlineInText(el, cs) {
    if (cs.display !== 'inline' || !el.parentElement) return false;
    return String(el.parentElement.textContent || '').trim().length > String(el.textContent || '').trim().length;
  }
  function clippedX(el) {
    for (var e = el.parentElement; e && e !== document.documentElement && e !== document.body; e = e.parentElement) {
      var o = getComputedStyle(e).overflowX;
      if (o === 'hidden' || o === 'auto' || o === 'scroll' || o === 'clip') return true;
    }
    return false;
  }
  function round1(v) { return Math.floor(v * 10) / 10; }
  function runCheck() {
    var findings = [];
    var truncated = false;
    var vw = document.documentElement.clientWidth || window.innerWidth || 1;
    function add(rule, el, extra) {
      if (findings.length >= CHECK_MAX) { truncated = true; return false; }
      var f = { rule: rule, selector: selectorOf(el), tag: el.tagName.toLowerCase().slice(0, 40), text: textOf(el).slice(0, 120) };
      for (var k in extra) f[k] = extra[k];
      findings.push(f);
      return true;
    }
    var all = (document.body || document.documentElement).querySelectorAll('*');
    var els = [];
    for (var i = 0; i < all.length && els.length < SCAN_MAX; i++) {
      var tag = all[i].tagName.toLowerCase();
      if (ours(all[i]) || tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'title' || tag === 'head' || tag === 'meta' || tag === 'link') continue;
      els.push(all[i]);
    }
    var styles = els.map(function (el) { return getComputedStyle(el); });
    // 1. Horizontal overflow: the outermost elements that reach past the right edge of the page.
    var wide = [];
    for (var a = 0; a < els.length && wide.length < 10; a++) {
      var el = els[a];
      if (styles[a].position === 'fixed' || !shown(el, styles[a])) continue;
      var r = el.getBoundingClientRect();
      if (r.right <= vw + 1 || r.left >= vw) continue;
      if (wide.some(function (w) { return w.contains(el); }) || clippedX(el)) continue;
      wide.push(el);
      if (!add('overflow', el, { w: Math.round(r.width), viewport: Math.round(vw), by: Math.round(r.right - vw) })) break;
    }
    // 2. Controls without an accessible name; 3. images without alt; 4. small tap targets.
    for (var b = 0; b < els.length; b++) {
      var c = els[b];
      var cs = styles[b];
      var ctag = c.tagName.toLowerCase();
      if (ctag === 'img') {
        if (!c.hasAttribute('alt') && !hiddenFromAT(c) && !/^(presentation|none)$/.test(c.getAttribute('role') || '') && !add('alt', c, {})) break;
        continue;
      }
      if (!c.matches(CONTROLS) || (ctag === 'input' && String(c.getAttribute('type') || '').toLowerCase() === 'hidden')) continue;
      if (!shown(c, cs) || hiddenFromAT(c)) continue;
      if (!nameOf(c) && !add('name', c, {})) break;
      var box = c.getBoundingClientRect();
      if ((box.width < 24 || box.height < 24) && !inlineInText(c, cs) && !(c.labels && c.labels.length)) {
        if (!add('tap-size', c, { w: Math.round(box.width), h: Math.round(box.height) })) break;
      }
    }
    // 5. Text contrast below 4.5:1 (3:1 for large text: 24px, or 18.66px bold).
    for (var t = 0; t < els.length && !truncated; t++) {
      var te = els[t];
      if (!ownText(te) || !shown(te, styles[t])) continue;
      var fg = parseColor(styles[t].color);
      if (!fg || fg[3] === 0) continue;
      var bg = backdrop(te);
      if (!bg) continue;
      var op = parseFloat(styles[t].opacity);
      if (op >= 0 && op < 1) fg = [fg[0], fg[1], fg[2], fg[3] * op];
      var l1 = lum(over(fg, bg));
      var l2 = lum(bg);
      var ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      var size = parseFloat(styles[t].fontSize) || 16;
      var weight = styles[t].fontWeight === 'bold' ? 700 : parseFloat(styles[t].fontWeight) || 400;
      var need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
      if (ratio < need && !add('contrast', te, { ratio: round1(ratio), need: need })) break;
    }
    return { findings: findings, truncated: truncated, vw: vw };
  }
  var flash = null;
  var flashEl = null;
  // A selector asked for before the page settled that found nothing yet (a React design still
  // rendering): tried once more when it settles.
  var flashLater = null;
  function highlight(sel) {
    flashEl = null;
    flashLater = null;
    if (typeof sel === 'string' && sel.length <= 500) { try { flashEl = document.querySelector(sel); } catch (e) { flashEl = null; } }
    if (!flashEl) { if (flash) flash.style.display = 'none'; if (!settled && typeof sel === 'string' && sel.length <= 500) flashLater = sel; return; }
    if (!flash) flash = layer('border:2px solid #7AA2F7;border-radius:4px;background:rgba(122,162,247,0.18);box-shadow:0 0 0 4px rgba(122,162,247,0.25);');
    try { flashEl.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* old engine */ }
    place(flash, flashEl, 3);
  }

  // ---- Direct edits (Design panel): live inline styles and text, and text edited in place.
  function textOnly(el) { return !!el && !el.firstElementChild && !SKIP.test(el.tagName) && !/^(TEXTAREA|INPUT|SELECT|IMG|SVG|VIDEO|CANVAS|IFRAME|BR|HR)$/i.test(el.tagName); }
  function remember(el) {
    if (!originals) return null;
    var o = originals.get(el);
    if (!o) { o = { styles: {}, text: undefined, classes: {} }; originals.set(el, o); }
    return o;
  }
  function targets(d) {
    var list = [];
    if (typeof d.src === 'string' && d.src.length <= 600) {
      var all = document.querySelectorAll('[data-oide-src]');
      for (var i = 0; i < all.length && list.length < 1000; i++) if (all[i].getAttribute('data-oide-src') === d.src) list.push(all[i]);
    } else if (typeof d.selector === 'string' && d.selector.length <= 500) {
      try { var one = document.querySelector(d.selector); if (one) list.push(one); } catch (e) { /* bad selector */ }
    }
    return list.filter(function (el) { return !ours(el); });
  }
  // Inline styles on elements, remembering what each had first (null puts that back).
  function styleEl(el, styles) {
    var o = remember(el);
    styles.forEach(function (st) {
      if (!st || typeof st.prop !== 'string' || !/^[a-z-]{1,40}$/.test(st.prop)) return;
      if (o && !(st.prop in o.styles)) o.styles[st.prop] = [el.style.getPropertyValue(st.prop), el.style.getPropertyPriority(st.prop)];
      if (st.value === null) {
        var was = o && o.styles[st.prop];
        if (was && was[0]) el.style.setProperty(st.prop, was[0], was[1]); else el.style.removeProperty(st.prop);
      } else if (typeof st.value === 'string' && st.value.length <= 300 && !/[;{}<>]/.test(st.value)) el.style.setProperty(st.prop, st.value);
    });
    return o;
  }
  function applyStyle(d) {
    var els = targets(d);
    var styles = Array.isArray(d.styles) ? d.styles.slice(0, 100) : [];
    els.forEach(function (el) {
      var o = styleEl(el, styles);
      // Classes (a React element's class chips): on adds, off removes, null puts back what the page had.
      (Array.isArray(d.classes) ? d.classes.slice(0, 100) : []).forEach(function (c) {
        if (!c || typeof c.name !== 'string' || !/^[A-Za-z0-9_\-:/.%#[\]()!,@*+=~]{1,100}$/.test(c.name)) return;
        if (o && !(c.name in o.classes)) o.classes[c.name] = el.classList.contains(c.name);
        var want = c.on === null ? !!(o && o.classes[c.name]) : c.on === true;
        el.classList.toggle(c.name, want);
      });
      if (d.text !== undefined && textOnly(el) && el !== editing) {
        if (o && o.text === undefined) o.text = el.textContent;
        if (d.text === null) { if (o && o.text !== undefined) el.textContent = o.text; }
        else if (typeof d.text === 'string' && d.text.length <= 5000) el.textContent = d.text;
      }
    });
    if (selected && els.indexOf(selected) !== -1) { drawSelection(); post(infoOf(selected)); }
    else reposition();
    // Aligned or distributed: the multiple selection's boxes moved.
    if (extras.length) postMulti();
  }
  function startText(el) {
    if (editing || !textOnly(el)) return;
    editing = el;
    editingWas = el.textContent || '';
    var o = remember(el);
    if (o && o.text === undefined) o.text = editingWas;
    try { el.setAttribute('contenteditable', 'plaintext-only'); } catch (e) { el.setAttribute('contenteditable', 'true'); }
    if (!el.isContentEditable) el.setAttribute('contenteditable', 'true');
    el.focus();
    try { var r = document.createRange(); r.selectNodeContents(el); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); } catch (e) { /* old engine */ }
  }
  function stopText() {
    var el = editing;
    editing = null;
    if (!el) return null;
    el.removeAttribute('contenteditable');
    try { window.getSelection().removeAllRanges(); } catch (e) { /* old engine */ }
    return el;
  }
  function commitText() {
    var el = stopText();
    if (!el) return;
    var text = String(el.textContent || '').slice(0, 5000);
    if (text === editingWas) return;
    var m = { type: 'oide-text-edited', selector: selectorOf(el), page: page(), text: text };
    var s = map === 'on' ? srcOf(el) : null;
    if (s) m.src = s.src;
    post(m);
    if (el === selected) { drawSelection(); post(infoOf(el)); }
  }
  function cancelText() {
    var el = stopText();
    if (el) { el.textContent = editingWas; drawSelection(); }
  }
  function onDblClick(e) {
    if (!selOn || inEditing(e)) return;
    var el = target(e);
    if (!el || !usable(el)) return;
    e.preventDefault();
    e.stopPropagation();
    if (el !== selected) selectEl(el);
    if (!canvasFrame) startText(el);
  }

  // ---- Layers panel: the page's tree, rows selected and hidden, structural edits shown live.
  var TEXT_TAGS = /^(H[1-6]|P|SPAN|LABEL|A|STRONG|EM|B|I|U|SMALL|BLOCKQUOTE|CODE|LI|DT|DD|FIGCAPTION|CAPTION|TH|TD|LEGEND|SUMMARY|PRE|Q|CITE|MARK|TIME|ABBR)$/;
  function kindOf(el) {
    var t = el.tagName.toUpperCase();
    if (/^(IMG|PICTURE|VIDEO|CANVAS)$/.test(t)) return 'image';
    if (t === 'SVG') return 'svg';
    var type = String(el.getAttribute('type') || '').toLowerCase();
    if (t === 'BUTTON' || el.getAttribute('role') === 'button' || (t === 'INPUT' && /^(button|submit|reset)$/.test(type))) return 'button';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t)) return 'input';
    if (TEXT_TAGS.test(t) || (!el.firstElementChild && String(el.textContent || '').trim())) return 'text';
    return 'frame';
  }
  function layerName(el) {
    var n = String(el.getAttribute('data-name') || '').replace(/\s+/g, ' ').trim();
    if (n) return n.slice(0, 80);
    if (el.id) return String(el.id).slice(0, 80);
    var c = String(el.getAttribute('class') || '').trim().split(/\s+/)[0];
    if (c) return c.slice(0, 80);
    return textOf(el).slice(0, 40);
  }
  function walkTree() {
    var nodes = [];
    var els = [];
    var truncated = false;
    function visit(parent, depth) {
      for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
        if (!usable(c)) continue;
        if (nodes.length >= TREE_MAX) { truncated = true; return; }
        var n = { tag: tagOf(c), name: layerName(c), kind: kindOf(c), depth: depth };
        var s = map === 'on' ? c.getAttribute('data-oide-src') : null;
        if (s && s.length <= 600) n.src = s;
        if (hiddenEls.indexOf(c) !== -1) n.hidden = true;
        nodes.push(n);
        els.push(c);
        if (n.kind === 'svg' || n.kind === 'image' || n.kind === 'input' || !c.firstElementChild) continue;
        if (depth + 1 > TREE_DEPTH) truncated = true;
        else visit(c, depth + 1);
      }
    }
    if (document.body) visit(document.body, 0);
    treeEls = els;
    return { nodes: nodes, truncated: truncated };
  }
  function postTree() {
    if (treeTimer) { clearTimeout(treeTimer); treeTimer = null; }
    if (!treeOn) return;
    var t = walkTree();
    var m = { type: 'oide-tree', page: page(), nodes: t.nodes, truncated: t.truncated };
    var root = map === 'on' && document.body ? document.body.getAttribute('data-oide-src') : null;
    if (root && root.length <= 600) m.root = root;
    post(m);
    // The selection's row may have moved: report it again.
    if (selOn && selected && selected.isConnected) post(infoOf(selected));
  }
  function queueTree() { if (treeOn && !treeTimer) treeTimer = setTimeout(postTree, 120); }
  var treeObserver = typeof MutationObserver === 'function' ? new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      var t = r.target && r.target.nodeType === 1 ? r.target : r.target && r.target.parentNode;
      if (t && ours(t)) continue;
      if (r.type === 'childList') {
        var mine = true;
        var lists = [r.addedNodes, r.removedNodes];
        for (var l = 0; l < 2; l++) for (var j = 0; j < lists[l].length; j++) { var n = lists[l][j]; if (!(n.nodeType === 1 && n.hasAttribute && n.hasAttribute('data-oide-picker'))) mine = false; }
        if (mine) continue;
      }
      queueTree();
      return;
    }
  }) : null;
  function watchTree(v) {
    treeOn = v === true;
    if (treeObserver) {
      treeObserver.disconnect();
      if (treeOn && document.body) treeObserver.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-name', 'id', 'class'] });
    }
    if (treeOn) postTree();
    else { treeEls = []; if (treeTimer) { clearTimeout(treeTimer); treeTimer = null; } }
  }
  function rowEl(d) {
    // Nothing watched yet (a hidden list put back on a new page before the panel opens): read the rows once.
    if (!treeEls.length && typeof d.index === 'number') walkTree();
    var el = typeof d.index === 'number' && d.index >= 0 && d.index < treeEls.length ? treeEls[Math.floor(d.index)] : null;
    // The tree changed since the parent saw it: the row's source names the element.
    if (typeof d.src === 'string' && (!el || el.getAttribute('data-oide-src') !== d.src)) el = byRef(d.src) || null;
    // A row without a source, named by its place only (a hidden row put back after a reload): only
    // when the element there is still the one it was (its tag and name), never another one moved in.
    else if (typeof d.src !== 'string' && el && typeof d.tag === 'string' && (tagOf(el) !== d.tag || (typeof d.name === 'string' && layerName(el) !== d.name))) el = null;
    return el && el.isConnected && usable(el) ? el : null;
  }
  function selectRow(d) {
    var el = rowEl(d);
    if (!el) return;
    if (!selOn) setSel(true);
    try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old engine */ }
    if (d.add === true && selected) toggleMulti(el);
    else selectEl(el);
  }
  function setHidden(el, hide) {
    var i = hiddenEls.indexOf(el);
    if (hide && i === -1) {
      hiddenEls.push(el);
      hiddenWas.push([el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
      el.style.setProperty('display', 'none', 'important');
    } else if (!hide && i !== -1) {
      var was = hiddenWas[i];
      hiddenEls.splice(i, 1);
      hiddenWas.splice(i, 1);
      if (was[0]) el.style.setProperty('display', was[0], was[1]); else el.style.removeProperty('display');
    }
    reposition();
    queueTree();
  }
  function byRef(src) {
    if (typeof src !== 'string' || src.length > 600) return null;
    var all = document.querySelectorAll('[data-oide-src]');
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-oide-src') === src && !ours(all[i])) return all[i];
    return null;
  }
  var NEW_ID = /^n\d{1,6}$/;
  function structure(d) {
    var op = d.op;
    if (op === 'insert') { insertNode(d); return; }
    var el = op === 'wrap' ? null : byRef(d.src);
    if (op !== 'wrap' && (!el || el === document.body || el === document.documentElement)) return;
    if (op === 'duplicate') {
      if (typeof d.newId !== 'string' || !NEW_ID.test(d.newId)) return;
      var copy = el.cloneNode(true);
      var pairs = [[el, copy]];
      var from = el.querySelectorAll('*');
      var to = copy.querySelectorAll('*');
      for (var k = 0; k < from.length && k < to.length; k++) pairs.push([from[k], to[k]]);
      pairs.forEach(function (p) {
        var s = p[1].getAttribute('data-oide-src');
        if (s) p[1].setAttribute('data-oide-src', (s + '+' + d.newId).slice(0, 600));
        var h = hiddenEls.indexOf(p[0]);
        if (h !== -1) { var was = hiddenWas[h]; if (was[0]) p[1].style.setProperty('display', was[0], was[1]); else p[1].style.removeProperty('display'); }
      });
      var gap = el.nextSibling && el.nextSibling.nodeType === 3 && !String(el.nextSibling.nodeValue).trim();
      el.parentNode.insertBefore(copy, el.nextSibling);
      if (gap) el.parentNode.insertBefore(document.createTextNode(' '), copy);
      // A multiple selection moves to the copies, as one does in a design tool.
      var xi = extras.indexOf(el);
      if (xi !== -1) { extras[xi] = copy; drawSelection(); postMulti(); }
      else if (selected === el) { selectEl(copy, true); if (extras.length) postMulti(); }
    } else if (op === 'delete') {
      el.parentNode.removeChild(el);
      var had = extras.length;
      extras = extras.filter(function (x) { return x.isConnected; });
      if (selected && !selected.isConnected) { selected = extras.pop() || null; if (selected) post(infoOf(selected)); }
      drawSelection();
      if (had && extras.length !== had) postMulti();
    } else if (op === 'move') {
      var t = byRef(typeof d.beforeSrc === 'string' ? d.beforeSrc : d.intoSrc);
      if (!t || el.contains(t)) return;
      if (typeof d.beforeSrc === 'string') t.parentNode.insertBefore(el, t); else t.appendChild(el);
      if (selected === el) selectEl(el);
    } else if (op === 'wrap') {
      if (!Array.isArray(d.srcs) || typeof d.ref !== 'string' || d.ref.length > 600 || !/:n\d{1,6}$/.test(d.ref)) return;
      var els = d.srcs.slice(0, 50).map(byRef).filter(function (x) { return x && x !== document.body; });
      if (!els.length || els.some(function (x) { return x.parentNode !== els[0].parentNode; })) return;
      els.sort(function (a, b) { return a.compareDocumentPosition(b) & 4 ? -1 : 1; });
      var first = els[0];
      var last = els[els.length - 1];
      var w = document.createElement('div');
      w.setAttribute('data-oide-src', d.ref);
      w.setAttribute('data-name', 'Frame');
      w.setAttribute('style', 'display: flex; flex-direction: column;');
      first.parentNode.insertBefore(w, first);
      for (var n = first; n;) { var next = n.nextSibling; w.appendChild(n); if (n === last) break; n = next; }
      if (selected && els.indexOf(selected) !== -1) selectEl(w);
    } else if (op === 'unwrap') {
      var p = el.parentNode;
      var kid = el.firstElementChild;
      while (el.firstChild) p.insertBefore(el.firstChild, el);
      p.removeChild(el);
      if (selected === el) { if (kid && usable(kid)) selectEl(kid); else { selected = null; drawSelection(); } }
    } else if (op === 'rename') {
      if (typeof d.name !== 'string' || d.name.length > 100) return;
      if (d.name) el.setAttribute('data-name', d.name); else el.removeAttribute('data-name');
    } else if (op === 'block') {
      if (typeof d.name !== 'string' || d.name.length > 100) return;
      if (d.name) el.setAttribute('data-oide-block', d.name); else el.removeAttribute('data-oide-block');
      if (el === selected) post(infoOf(el));
    } else if (op === 'image') {
      if (el.tagName !== 'IMG' || !livePicture(d.picture)) return;
      el.removeAttribute('srcset');
      el.setAttribute('src', d.picture);
      if (el === selected) post(infoOf(el));
    } else return;
    reposition();
    queueTree();
  }
  // Insert tools: a picture shown live before it is saved is a data: URL of an image, or a path of the design.
  function livePicture(v) { return typeof v === 'string' && v.length <= 8000000 && (/^data:image\/(png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+\/=]+$/.test(v) || /^[A-Za-z0-9._\-\/%()!'~*@$,;=+]{1,600}$/.test(v)); }
  function insertNode(d) {
    var made = null;
    if (typeof d.html === 'string' && d.html.length <= 200000) {
      // A template parses without running anything; only its first element goes in.
      var t = document.createElement('template');
      t.innerHTML = d.html;
      made = t.content.firstElementChild;
    } else if (typeof d.cloneSrc === 'string') {
      var from = byRef(d.cloneSrc);
      if (!from || from === document.body) return;
      made = from.cloneNode(true);
      var nm = from.getAttribute('data-oide-block');
      made.removeAttribute('data-oide-block');
      if (nm && !made.hasAttribute('data-name')) made.setAttribute('data-name', nm.slice(0, 100));
    }
    if (!made || made.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|LINK|META|BASE|IFRAME|OBJECT|EMBED)$/i.test(made.tagName)) return;
    made.removeAttribute('data-oide-src');
    made.removeAttribute('data-oide-block');
    // A block inside a block is a plain element in the copy, as main writes it.
    var inner = made.querySelectorAll('[data-oide-src], [data-oide-block]');
    for (var i = 0; i < inner.length; i++) { inner[i].removeAttribute('data-oide-src'); inner[i].removeAttribute('data-oide-block'); }
    if (typeof d.ref === 'string' && d.ref.length <= 600 && /:n\d{1,6}$/.test(d.ref)) made.setAttribute('data-oide-src', d.ref);
    if (made.tagName === 'IMG' && livePicture(d.picture)) made.setAttribute('src', d.picture);
    // Last inside intoSrc, right after afterSrc, right before beforeSrc (an Assets drop, a placing click), else at the end of body.
    var at = typeof d.intoSrc === 'string' ? byRef(d.intoSrc) : typeof d.afterSrc === 'string' ? byRef(d.afterSrc) : typeof d.beforeSrc === 'string' ? byRef(d.beforeSrc) : document.body;
    if (!at) return;
    if (typeof d.intoSrc !== 'string' && (typeof d.afterSrc === 'string' || typeof d.beforeSrc === 'string')) {
      if (at === document.body || !at.parentNode) return;
      at.parentNode.insertBefore(made, typeof d.afterSrc === 'string' ? at.nextSibling : at);
    } else at.appendChild(made);
    reposition();
    queueTree();
    if (selOn) {
      try { made.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old engine */ }
      selectEl(made);
      if (d.edit === true) startText(made);
    }
  }

  // ---- Canvas: handles on the selection (resize, padding, gap), drag to reorder or move, smart
  // guides, arrow-key nudges and the multiple selection (Shift+click). Every handle, guide and box is
  // one of the picker's own layers (data-oide-picker): never part of the page, its tree or an edit.
  var SNAP = 4;
  var DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  var CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
  var SIDES = ['top', 'right', 'bottom', 'left'];
  var PINK = '#F07FB8';
  var PINK_FILL = 'rgba(240,127,184,0.28)';
  var extras = [];
  var multiBoxes = [];
  var boxHandles = null;
  var padHandles = null;
  var padShade = [];
  var gapHandles = [];
  var gapInfo = [];
  var guides = [];
  var ghost = null;
  var dropLine = null;
  var drag = null;
  var dragged = false;
  function rectOf(el) { var r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.left + r.width, b: r.top + r.height, w: r.width, h: r.height }; }
  function pxv(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function fmt(n) { var v = Math.round(n * 100) / 100; return (v === 0 ? 0 : v) + 'px'; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function positioned(cs) { return cs.position === 'absolute' || cs.position === 'fixed'; }
  function isFlexD(d) { return /flex/.test(String(d || '')); }
  function isGridD(d) { return /grid/.test(String(d || '')); }
  function handleEl(css, name) {
    var h = layer(css);
    h.style.pointerEvents = 'auto';
    h.setAttribute('data-oide-handle', name);
    return h;
  }
  // The element's children that take part in its layout (shown, not positioned out of the flow).
  function flowKids(el) {
    var out = [];
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (!usable(c)) continue;
      var cs = window.getComputedStyle(c);
      if (cs.display === 'none' || positioned(cs)) continue;
      out.push(c);
    }
    return out;
  }
  // The elements an edit of the selection shows on: all those made from its source (a React loop).
  function liveEls(el) {
    var s = map === 'on' ? el.getAttribute('data-oide-src') : null;
    var list = s ? targets({ src: s }) : [];
    return list.length ? list : [el];
  }
  function setLive(el, styles) { liveEls(el).forEach(function (x) { styleEl(x, styles); }); }
  // Whether setting one inline property (important, for a moment) leaves the element's box as it is.
  function probeSame(el, prop, value) {
    var was = el.style.getPropertyValue(prop);
    var pri = el.style.getPropertyPriority(prop);
    var a = el.getBoundingClientRect();
    el.style.setProperty(prop, value, 'important');
    var b = el.getBoundingClientRect();
    if (was) el.style.setProperty(prop, was, pri); else el.style.removeProperty(prop);
    return Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
  }
  // Where a positioned element sits: its left / top / right / bottom (computed, else measured from its
  // containing block), and which sides hold it: left (top), right (bottom), or both (stretched). A
  // side holds it when setting it to auto would move or resize it.
  function offsetOf(el, cs) {
    var r = el.getBoundingClientRect();
    var cb = { l: 0, t: 0, r: window.innerWidth || 0, b: window.innerHeight || 0 };
    var op = cs.position === 'fixed' ? null : el.offsetParent;
    if (op) {
      var orr = op.getBoundingClientRect();
      var ocs = window.getComputedStyle(op);
      cb = { l: orr.left + pxv(ocs.borderLeftWidth), t: orr.top + pxv(ocs.borderTopWidth), r: orr.left + orr.width - pxv(ocs.borderRightWidth), b: orr.top + orr.height - pxv(ocs.borderBottomWidth) };
    }
    var l = parseFloat(cs.left);
    var t = parseFloat(cs.top);
    var rt = parseFloat(cs.right);
    var bt = parseFloat(cs.bottom);
    if (!isFinite(l)) l = r.left - cb.l - pxv(cs.marginLeft);
    if (!isFinite(t)) t = r.top - cb.t - pxv(cs.marginTop);
    if (!isFinite(rt)) rt = cb.r - r.left - r.width - pxv(cs.marginRight);
    if (!isFinite(bt)) bt = cb.b - r.top - r.height - pxv(cs.marginBottom);
    var rOn = !probeSame(el, 'right', 'auto');
    var bOn = !probeSame(el, 'bottom', 'auto');
    var ax = rOn ? (probeSame(el, 'left', 'auto') ? 'right' : 'both') : 'left';
    var ay = bOn ? (probeSame(el, 'top', 'auto') ? 'bottom' : 'both') : 'top';
    return { left: l, top: t, right: rt, bottom: bt, ax: ax, ay: ay };
  }
  // The declarations that move a positioned element by (dx, dy) through the sides that hold it (so a
  // badge held by right: 16px moves instead of stretching). 'all': the sides not moved too, as null
  // (shown as the page has them).
  function shiftStyles(o, dx, dy, all) {
    var out = [];
    function axis(dl, near, far, vNear, vFar, anchor) {
      dl = Math.round(dl * 100) / 100;
      if (!dl && !all) return;
      if (anchor !== far) out.push({ prop: near, value: dl ? fmt(vNear + dl) : null });
      if (anchor !== near) out.push({ prop: far, value: dl ? fmt(vFar - dl) : null });
    }
    axis(dx, 'left', 'right', o.left, o.right, o.ax);
    axis(dy, 'top', 'bottom', o.top, o.bottom, o.ay);
    return out;
  }

  // ---- drawing the handles
  function showHandles() { return selOn && !canvasFrame && !finger && !!selected && selected.isConnected && !extras.length && !editing && !(drag && drag.kind === 'reorder'); }
  function drawHandles() {
    var show = showHandles();
    if (!show) {
      if (boxHandles) for (var k in boxHandles) boxHandles[k].style.display = 'none';
      if (padHandles) for (var p in padHandles) padHandles[p].style.display = 'none';
      gapHandles.forEach(function (g) { g.style.display = 'none'; });
      if (!drag) shade(null);
      return;
    }
    var r = rectOf(selected);
    if (!boxHandles) {
      boxHandles = {};
      DIRS.forEach(function (d) { boxHandles[d] = handleEl('width:8px;height:8px;border:1px solid #7AA2F7;background:#FFFFFF;border-radius:1px;cursor:' + CURSORS[d] + ';', d); });
    }
    DIRS.forEach(function (d) {
      var h = boxHandles[d];
      var x = /w/.test(d) ? r.l : /e/.test(d) ? r.r : (r.l + r.r) / 2;
      var y = /n/.test(d) ? r.t : /s/.test(d) ? r.b : (r.t + r.b) / 2;
      h.style.left = (x - 4) + 'px';
      h.style.top = (y - 4) + 'px';
      // Too small for side handles: the corners are enough.
      h.style.display = d.length === 1 && ((d === 'n' || d === 's') ? r.w < 24 : r.h < 24) ? 'none' : 'block';
    });
    drawPadHandles(r);
    drawGapHandles();
  }
  function padBox(el) {
    var cs = window.getComputedStyle(el);
    var b = { top: pxv(cs.borderTopWidth), right: pxv(cs.borderRightWidth), bottom: pxv(cs.borderBottomWidth), left: pxv(cs.borderLeftWidth) };
    var pd = { top: pxv(cs.paddingTop), right: pxv(cs.paddingRight), bottom: pxv(cs.paddingBottom), left: pxv(cs.paddingLeft) };
    return { b: b, p: pd };
  }
  function drawPadHandles(r) {
    var tag = selected.tagName;
    var fits = r.w >= 40 && r.h >= 40 && !/^(IMG|INPUT|TEXTAREA|SELECT|SVG|VIDEO|CANVAS|IFRAME|HR|BR)$/i.test(tag);
    if (!padHandles) {
      padHandles = {};
      SIDES.forEach(function (side) {
        var across = side === 'top' || side === 'bottom';
        var h = handleEl('width:' + (across ? 16 : 4) + 'px;height:' + (across ? 4 : 16) + 'px;border-radius:2px;background:' + PINK + ';box-shadow:0 0 0 1px #FFFFFF;cursor:' + (across ? 'ns-resize' : 'ew-resize') + ';', 'pad-' + side);
        h.addEventListener('mouseenter', function () { if (!drag) shade(side); });
        h.addEventListener('mouseleave', function () { if (!drag) shade(null); });
        padHandles[side] = h;
      });
    }
    var bx = padBox(selected);
    // At the content edge, at least 10px in so they never sit on a resize handle.
    var top = r.t + bx.b.top + Math.max(bx.p.top, 10);
    var bottom = r.b - bx.b.bottom - Math.max(bx.p.bottom, 10);
    var left = r.l + bx.b.left + Math.max(bx.p.left, 10);
    var right = r.r - bx.b.right - Math.max(bx.p.right, 10);
    var cx = (r.l + r.r) / 2;
    var cy = (r.t + r.b) / 2;
    var at = { top: [cx - 8, top - 2], bottom: [cx - 8, bottom - 2], left: [left - 2, cy - 8], right: [right - 2, cy - 8] };
    SIDES.forEach(function (side) {
      var h = padHandles[side];
      h.style.left = at[side][0] + 'px';
      h.style.top = at[side][1] + 'px';
      h.style.display = fits ? 'block' : 'none';
    });
  }
  // The padding as pink areas (one side, or all with Alt while dragging), with its value.
  function shade(side, all) {
    padShade.forEach(function (x) { if (x.parentNode) x.parentNode.removeChild(x); });
    padShade = [];
    if (!side || !selected) return;
    var r = rectOf(selected);
    var bx = padBox(selected);
    var il = r.l + bx.b.left;
    var it = r.t + bx.b.top;
    var ir = r.r - bx.b.right;
    var ib = r.b - bx.b.bottom;
    var areas = {
      top: [il, it, ir - il, bx.p.top],
      bottom: [il, ib - bx.p.bottom, ir - il, bx.p.bottom],
      left: [il, it, bx.p.left, ib - it],
      right: [ir - bx.p.right, it, bx.p.right, ib - it]
    };
    (all ? SIDES : [side]).forEach(function (s) {
      var a = areas[s];
      var d = layer('background:' + PINK_FILL + ';');
      d.style.left = a[0] + 'px';
      d.style.top = a[1] + 'px';
      d.style.width = Math.max(0, a[2]) + 'px';
      d.style.height = Math.max(0, a[3]) + 'px';
      padShade.push(d);
    });
    var a0 = areas[side];
    var label = layer('padding:0 4px;border-radius:3px;background:' + PINK + ';color:#0E1013;font:600 10px/14px Inter,system-ui,sans-serif;white-space:nowrap;');
    label.textContent = String(num(bx.p[side]));
    label.style.left = (a0[0] + a0[2] / 2 - 8) + 'px';
    label.style.top = (a0[1] + a0[3] / 2 - 7) + 'px';
    padShade.push(label);
  }
  // The gaps between a flex or grid container's children: each child's nearest neighbour to the
  // right (on the same row) and below (in the same column).
  function gapsOf(el) {
    var cs = window.getComputedStyle(el);
    var d = String(cs.display || '');
    if (!isFlexD(d) && !isGridD(d)) return [];
    var ks = flowKids(el);
    if (ks.length < 2) return [];
    var grid = isGridD(d);
    var col = !grid && /column/.test(String(cs.flexDirection || ''));
    var wrap = !grid && /wrap/.test(String(cs.flexWrap || '')) && !/nowrap/.test(String(cs.flexWrap || ''));
    var rs = ks.map(rectOf);
    var out = [];
    function propFor(axis) {
      var main = col ? 'y' : 'x';
      if (!grid && !wrap && axis === main) return 'gap';
      return axis === 'x' ? 'column-gap' : 'row-gap';
    }
    for (var i = 0; i < rs.length && out.length < 30; i++) {
      var a = rs[i];
      var right = null;
      var below = null;
      for (var j = 0; j < rs.length; j++) {
        if (i === j) continue;
        var b = rs[j];
        if (b.l >= a.r - 0.5 && Math.min(a.b, b.b) > Math.max(a.t, b.t) && (!right || b.l < right.l)) right = b;
        if (b.t >= a.b - 0.5 && Math.min(a.r, b.r) > Math.max(a.l, b.l) && (!below || b.t < below.t)) below = b;
      }
      if (right) out.push({ axis: 'x', prop: propFor('x'), v0: pxv(cs.columnGap), l: a.r, r: right.l, t: Math.max(a.t, right.t), b: Math.min(a.b, right.b) });
      if (below) out.push({ axis: 'y', prop: propFor('y'), v0: pxv(cs.rowGap), l: Math.max(a.l, below.l), r: Math.min(a.r, below.r), t: a.b, b: below.t });
    }
    return out;
  }
  function drawGapHandles() {
    gapInfo = drag && drag.kind === 'gap' ? gapInfo : gapsOf(selected);
    for (var i = 0; i < gapInfo.length; i++) {
      var g = gapInfo[i];
      var h = gapHandles[i];
      if (!h) {
        h = handleEl('display:flex;align-items:center;justify-content:center;', 'gap-' + i);
        var pill = document.createElement('div');
        pill.style.cssText = 'pointer-events:none;border-radius:1px;background:' + PINK + ';';
        h.appendChild(pill);
        (function (band) {
          band.addEventListener('mouseenter', function () { band.style.background = PINK_FILL; });
          band.addEventListener('mouseleave', function () { if (!drag || drag.handle !== band) band.style.background = ''; });
        })(h);
        gapHandles[i] = h;
      }
      var w = g.r - g.l;
      var ht = g.b - g.t;
      // At least 6px to grab, centred on the gap.
      var x = g.axis === 'x' && w < 6 ? (g.l + g.r) / 2 - 3 : g.l;
      var y = g.axis === 'y' && ht < 6 ? (g.t + g.b) / 2 - 3 : g.t;
      h.style.left = x + 'px';
      h.style.top = y + 'px';
      h.style.width = Math.max(g.axis === 'x' ? 6 : 1, w) + 'px';
      h.style.height = Math.max(g.axis === 'y' ? 6 : 1, ht) + 'px';
      h.style.cursor = g.axis === 'x' ? 'col-resize' : 'row-resize';
      h.firstChild.style.width = g.axis === 'x' ? '2px' : '12px';
      h.firstChild.style.height = g.axis === 'x' ? '12px' : '2px';
      h.style.display = 'flex';
    }
    for (var k = gapInfo.length; k < gapHandles.length; k++) gapHandles[k].style.display = 'none';
  }
  function drawMulti() {
    var live = extras.filter(function (x) { return x.isConnected; });
    if (live.length !== extras.length) { extras = live; if (selected) postMulti(); }
    var show = selOn && !!selected && extras.length > 0;
    for (var i = 0; i < (show ? extras.length : 0); i++) {
      if (!multiBoxes[i]) multiBoxes[i] = layer('border:2px solid #7AA2F7;');
      place(multiBoxes[i], extras[i], 1);
    }
    for (var j = show ? extras.length : 0; j < multiBoxes.length; j++) multiBoxes[j].style.display = 'none';
  }

  // ---- smart guides: snap to the edges and centres of the siblings and the parent
  function snapTargets(el) {
    var xs = [];
    var ys = [];
    var rects = [];
    var p = el.parentElement;
    if (!p || p === document.documentElement) return { xs: xs, ys: ys, rects: rects, parent: null };
    var pr = rectOf(p);
    var bx = padBox(p);
    var inner = { l: pr.l + bx.b.left + bx.p.left, t: pr.t + bx.b.top + bx.p.top, r: pr.r - bx.b.right - bx.p.right, b: pr.b - bx.b.bottom - bx.p.bottom };
    xs.push(pr.l, (pr.l + pr.r) / 2, pr.r, inner.l, inner.r);
    ys.push(pr.t, (pr.t + pr.b) / 2, pr.b, inner.t, inner.b);
    for (var c = p.firstElementChild; c; c = c.nextElementSibling) {
      if (c === el || !usable(c)) continue;
      var r = rectOf(c);
      if (!r.w && !r.h) continue;
      rects.push(r);
      xs.push(r.l, (r.l + r.r) / 2, r.r);
      ys.push(r.t, (r.t + r.b) / 2, r.b);
    }
    return { xs: xs, ys: ys, rects: rects, parent: pr, inner: inner };
  }
  // The closest line to any of the moving ones, within SNAP px: how far to move, and where.
  function snapTo(moving, lines) {
    var best = null;
    for (var i = 0; i < moving.length; i++) {
      for (var j = 0; j < lines.length; j++) {
        var d = lines[j] - moving[i];
        if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, at: lines[j] };
      }
    }
    return best;
  }
  function clearGuides() {
    guides.forEach(function (l) { if (l.parentNode) l.parentNode.removeChild(l); });
    guides = [];
  }
  // A snapped line across the parent, and the distances from the element to its nearest neighbours.
  function drawGuides(el, st, sx, sy) {
    clearGuides();
    var r = rectOf(el);
    var pr = st.parent || r;
    if (sx) {
      var gx = layer('background:' + PINK + ';width:1px;');
      gx.setAttribute('data-oide-guide', 'x');
      gx.style.left = sx.at + 'px';
      gx.style.top = Math.min(pr.t, r.t) + 'px';
      gx.style.height = (Math.max(pr.b, r.b) - Math.min(pr.t, r.t)) + 'px';
      guides.push(gx);
    }
    if (sy) {
      var gy = layer('background:' + PINK + ';height:1px;');
      gy.setAttribute('data-oide-guide', 'y');
      gy.style.top = sy.at + 'px';
      gy.style.left = Math.min(pr.l, r.l) + 'px';
      gy.style.width = (Math.max(pr.r, r.r) - Math.min(pr.l, r.l)) + 'px';
      guides.push(gy);
    }
    var inner = st.inner || pr;
    var cx = (r.l + r.r) / 2;
    var cy = (r.t + r.b) / 2;
    var near = { left: [inner.l, r.l - inner.l], right: [inner.r, inner.r - r.r], top: [inner.t, r.t - inner.t], bottom: [inner.b, inner.b - r.b] };
    st.rects.forEach(function (o) {
      var vo = Math.min(o.b, r.b) > Math.max(o.t, r.t);
      var ho = Math.min(o.r, r.r) > Math.max(o.l, r.l);
      if (vo && o.r <= r.l && r.l - o.r < near.left[1]) near.left = [o.r, r.l - o.r];
      if (vo && o.l >= r.r && o.l - r.r < near.right[1]) near.right = [o.l, o.l - r.r];
      if (ho && o.b <= r.t && r.t - o.b < near.top[1]) near.top = [o.b, r.t - o.b];
      if (ho && o.t >= r.b && o.t - r.b < near.bottom[1]) near.bottom = [o.t, o.t - r.b];
    });
    redline(near.left[0], cy, r.l, cy, num(near.left[1]), guides);
    redline(r.r, cy, near.right[0], cy, num(near.right[1]), guides);
    redline(cx, near.top[0], cx, r.t, num(near.top[1]), guides);
    redline(cx, r.b, cx, near.bottom[0], num(near.bottom[1]), guides);
  }

  // ---- gestures
  function onDown(e) {
    dragged = false;
    if (placing) return;
    if (!selOn || canvasFrame || editing || (typeof e.button === 'number' && e.button !== 0)) return;
    var t = e.target && e.target.nodeType === 1 ? e.target : null;
    var h = t && t.closest ? t.closest('[data-oide-handle]') : null;
    if (h && selected && showHandles()) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      startDrag(h, e);
      return;
    }
    if (!selected || e.shiftKey || extras.length) return;
    var el = target(e);
    if (!el || !(el === selected || selected.contains(el))) return;
    // A press on the selection: dragging it moves it (positioned) or reorders it (in a flex or grid parent).
    drag = { kind: 'press', x0: e.clientX, y0: e.clientY };
  }
  function startDrag(h, e) {
    var name = h.getAttribute('data-oide-handle') || '';
    var cs = window.getComputedStyle(selected);
    var d = { handle: h, x0: e.clientX, y0: e.clientY, r: rectOf(selected), cs: cs, st: snapTargets(selected), out: null };
    if (CURSORS[name]) {
      var bx = padBox(selected);
      var border = cs.boxSizing === 'border-box';
      d.kind = 'resize';
      d.dir = name;
      d.w0 = d.r.w - (border ? 0 : bx.b.left + bx.b.right + bx.p.left + bx.p.right);
      d.h0 = d.r.h - (border ? 0 : bx.b.top + bx.b.bottom + bx.p.top + bx.p.bottom);
      d.pos = positioned(cs) ? offsetOf(selected, cs) : null;
    } else if (/^pad-/.test(name)) {
      d.kind = 'padding';
      d.side = name.slice(4);
      d.v0 = pxv(cs['padding' + cap(d.side)]);
      // Remember the inline padding as the page has it before anything changes (Alt sets the shorthand).
      liveEls(selected).forEach(function (x) {
        var o = remember(x);
        if (!o) return;
        ['padding'].concat(SIDES.map(function (sd) { return 'padding-' + sd; })).forEach(function (pp) { if (!(pp in o.styles)) o.styles[pp] = [x.style.getPropertyValue(pp), x.style.getPropertyPriority(pp)]; });
      });
    } else if (/^gap-\d+$/.test(name)) {
      var g = gapInfo[Number(name.slice(4))];
      if (!g) return;
      d.kind = 'gap';
      d.gap = g;
      h.style.background = PINK_FILL;
    } else return;
    drag = d;
  }
  function dragMove(e) {
    var d = drag;
    if (!d) return;
    if (typeof e.buttons === 'number' && e.buttons === 0 && e.type === 'mousemove') { finishDrag(e); return; }
    var dx = e.clientX - d.x0;
    var dy = e.clientY - d.y0;
    if (d.kind === 'press') {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      var cs = window.getComputedStyle(selected);
      var p = selected.parentElement;
      var pd = p && p !== document.documentElement ? String(window.getComputedStyle(p).display || '') : '';
      var base = { x0: d.x0, y0: d.y0, r: rectOf(selected), cs: cs, st: snapTargets(selected), out: null };
      if (positioned(cs)) { base.kind = 'move'; base.pos = offsetOf(selected, cs); }
      else if (p && (isFlexD(pd) || isGridD(pd))) { base.kind = 'reorder'; base.parent = p; base.pcs = window.getComputedStyle(p); }
      else { drag = null; return; }
      drag = d = base;
      if (selHover) selHover.style.display = 'none';
      drawHandles();
    }
    if (e.preventDefault) e.preventDefault();
    if (d.kind === 'resize') resizeTo(d, dx, dy, e);
    else if (d.kind === 'padding') padTo(d, dx, dy, e);
    else if (d.kind === 'gap') gapTo(d, dx, dy);
    else if (d.kind === 'move') moveTo(d, dx, dy, e);
    else if (d.kind === 'reorder') reorderTo(d, e);
  }
  function resizeTo(d, dx, dy, e) {
    var sx = /e/.test(d.dir) ? 1 : /w/.test(d.dir) ? -1 : 0;
    var sy = /s/.test(d.dir) ? 1 : /n/.test(d.dir) ? -1 : 0;
    var k = e.altKey ? 2 : 1;
    var dw = sx * dx * k;
    var dh = sy * dy * k;
    var snapX = null;
    var snapY = null;
    if (!e.altKey) {
      // The side that moves: the right / bottom one in the flow (it grows that way); a positioned
      // element's pulled side.
      var leftSide = sx < 0 && d.pos;
      var topSide = sy < 0 && d.pos;
      // Only along an axis the pointer moved on: a corner pulled sideways keeps its height.
      if (sx && dx) { snapX = snapTo([leftSide ? d.r.l - dw : d.r.r + dw], d.st.xs); if (snapX) dw += leftSide ? -snapX.d : snapX.d; }
      if (sy && dy) { snapY = snapTo([topSide ? d.r.t - dh : d.r.b + dh], d.st.ys); if (snapY) dh += topSide ? -snapY.d : snapY.d; }
    }
    var w = d.w0 + dw;
    var h = d.h0 + dh;
    if (e.shiftKey && d.w0 > 0 && d.h0 > 0) {
      var ratio = d.w0 / d.h0;
      if (sx && (!sy || Math.abs(dw / d.w0) >= Math.abs(dh / d.h0))) h = w / ratio;
      else w = h * ratio;
    }
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    // Only what changed is written (a corner pulled sideways sets the width alone); the rest shows as the page has it.
    var out = [];
    var back = [];
    if (w !== Math.round(d.w0)) out.push({ prop: 'width', value: w + 'px' }); else back.push({ prop: 'width', value: null });
    if (h !== Math.round(d.h0)) out.push({ prop: 'height', value: h + 'px' }); else back.push({ prop: 'height', value: null });
    if (d.pos) {
      // The sides that hold it follow the sides pulled: left / top for the near ones, right / bottom
      // for the far ones (half each from the centre).
      var p = d.pos;
      var gw = w - d.w0;
      var gh = h - d.h0;
      var near = { x: e.altKey ? gw / 2 : sx < 0 ? gw : 0, y: e.altKey ? gh / 2 : sy < 0 ? gh : 0 };
      var far = { x: e.altKey ? gw / 2 : sx > 0 ? gw : 0, y: e.altKey ? gh / 2 : sy > 0 ? gh : 0 };
      [['left', p.ax !== 'right', p.left, near.x], ['right', p.ax !== 'left', p.right, far.x], ['top', p.ay !== 'bottom', p.top, near.y], ['bottom', p.ay !== 'top', p.bottom, far.y]].forEach(function (a) {
        if (a[1] && Math.round(a[3] * 100)) out.push({ prop: a[0], value: fmt(a[2] - a[3]) });
        else back.push({ prop: a[0], value: null });
      });
    }
    d.out = out;
    setLive(selected, back.concat(out));
    drawSelection();
    drawGuides(selected, d.st, snapX, snapY);
  }
  function padTo(d, dx, dy, e) {
    var delta = d.side === 'top' ? dy : d.side === 'bottom' ? -dy : d.side === 'left' ? dx : -dx;
    var v = Math.max(0, Math.round(d.v0 + delta)) + 'px';
    d.out = e.altKey ? [{ prop: 'padding', value: v }] : [{ prop: 'padding-' + d.side, value: v }];
    // Alt let go: the page's own padding back first (the shorthand, then each side as it was).
    if (!e.altKey && d.alt) setLive(selected, [{ prop: 'padding', value: null }].concat(SIDES.map(function (s) { return { prop: 'padding-' + s, value: null }; })));
    d.alt = !!e.altKey;
    setLive(selected, d.out);
    drawSelection();
    shade(d.side, e.altKey);
  }
  function gapTo(d, dx, dy) {
    var v = Math.max(0, Math.round(d.gap.v0 + (d.gap.axis === 'x' ? dx : dy)));
    d.out = [{ prop: d.gap.prop, value: v + 'px' }];
    setLive(selected, d.out);
    drawSelection();
    clearGuides();
    var g = d.gap;
    var cx = (g.l + g.r) / 2;
    var cy = (g.t + g.b) / 2;
    if (g.axis === 'x') redline(cx - v / 2, cy, cx + v / 2, cy, v, guides);
    else redline(cx, cy - v / 2, cx, cy + v / 2, v, guides);
  }
  function moveTo(d, dx, dy, e) {
    // Shift keeps to one axis.
    if (e.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
    var r = d.r;
    var snapX = snapTo([r.l + dx, (r.l + r.r) / 2 + dx, r.r + dx], d.st.xs);
    var snapY = snapTo([r.t + dy, (r.t + r.b) / 2 + dy, r.b + dy], d.st.ys);
    if (snapX && !(e.shiftKey && !dx)) dx += snapX.d; else snapX = null;
    if (snapY && !(e.shiftKey && !dy)) dy += snapY.d; else snapY = null;
    d.out = shiftStyles(d.pos, dx, dy, false);
    setLive(selected, shiftStyles(d.pos, dx, dy, true));
    drawSelection();
    drawGuides(selected, d.st, snapX, snapY);
  }
  // Reorder: which sibling the element would go before (null: last), from the pointer and the parent's flow.
  function slotOf(d, x, y) {
    var pcs = d.pcs;
    var grid = isGridD(pcs.display);
    var wrap = !grid && /wrap/.test(String(pcs.flexWrap || '')) && !/nowrap/.test(String(pcs.flexWrap || ''));
    var dir = String(pcs.flexDirection || 'row');
    var sibs = flowKids(d.parent).filter(function (c) { return c !== selected; });
    for (var i = 0; i < sibs.length; i++) {
      var r = rectOf(sibs[i]);
      var cx = (r.l + r.r) / 2;
      var cy = (r.t + r.b) / 2;
      var hit;
      if (grid || wrap) hit = y < r.t || (y <= r.b && x < cx);
      else if (/column/.test(dir)) hit = /reverse/.test(dir) ? y > cy : y < cy;
      else hit = /reverse/.test(dir) ? x > cx : x < cx;
      if (hit) return { before: sibs[i], sibs: sibs };
    }
    return { before: null, sibs: sibs };
  }
  function reorderTo(d, e) {
    var r = d.r;
    if (!ghost) ghost = layer('border:1px dashed #7AA2F7;background:rgba(122,162,247,0.16);border-radius:2px;');
    ghost.setAttribute('data-oide-ghost', '');
    ghost.style.left = (r.l + e.clientX - d.x0) + 'px';
    ghost.style.top = (r.t + e.clientY - d.y0) + 'px';
    ghost.style.width = r.w + 'px';
    ghost.style.height = r.h + 'px';
    ghost.style.display = 'block';
    var s = slotOf(d, e.clientX, e.clientY);
    d.slot = s;
    if (!dropLine) dropLine = layer('background:#7AA2F7;border-radius:1px;');
    dropLine.setAttribute('data-oide-drop-line', '');
    var col = !isGridD(d.pcs.display) && /column/.test(String(d.pcs.flexDirection || ''));
    var ref = s.before ? rectOf(s.before) : s.sibs.length ? rectOf(s.sibs[s.sibs.length - 1]) : rectOf(d.parent);
    var edge = s.before ? (col ? ref.t : ref.l) - 2 : col ? ref.b + 1 : ref.r + 1;
    if (col) { dropLine.style.left = ref.l + 'px'; dropLine.style.top = edge + 'px'; dropLine.style.width = ref.w + 'px'; dropLine.style.height = '2px'; }
    else { dropLine.style.left = edge + 'px'; dropLine.style.top = ref.t + 'px'; dropLine.style.width = '2px'; dropLine.style.height = ref.h + 'px'; }
    dropLine.style.display = 'block';
  }
  function cancelDrag() {
    drag = null;
    clearGuides();
    shade(null);
    if (ghost) ghost.style.display = 'none';
    if (dropLine) dropLine.style.display = 'none';
    gapHandles.forEach(function (g) { g.style.background = ''; });
  }
  function postEdit(action, styles) {
    if (!selected || !styles || !styles.length) return;
    var m = { type: 'oide-canvas-edit', action: action, selector: selectorOf(selected), page: page(), styles: styles };
    var s = map === 'on' ? srcOf(selected) : null;
    if (s) m.src = s.src;
    post(m);
  }
  function finishDrag(e) {
    var d = drag;
    cancelDrag();
    if (!d || d.kind === 'press') return;
    dragged = true;
    if (e) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); }
    if (d.kind === 'reorder') {
      var s = d.slot;
      if (!s) return;
      // Where it already is: nothing to do.
      var at = s.sibs.filter(function (c) { return selected.compareDocumentPosition(c) & 4; })[0] || null;
      if (at === s.before) return;
      var m = { type: 'oide-canvas-reorder', selector: selectorOf(selected), page: page(), before: s.before ? { tag: tagOf(s.before), label: layerName(s.before).slice(0, 80) } : null };
      var me = map === 'on' ? selected.getAttribute('data-oide-src') : null;
      if (me && me.length <= 600) m.src = me;
      var ref = map === 'on' ? (s.before || d.parent).getAttribute('data-oide-src') : null;
      if (ref && ref.length <= 600) { if (s.before) m.beforeSrc = ref; else m.intoSrc = ref; }
      post(m);
      return;
    }
    if (d.out && d.out.length) {
      postEdit(d.kind, d.out);
      drawSelection();
      post(infoOf(selected));
    }
  }
  function onUp(e) { if (drag) finishDrag(e); }
  // Arrow keys: 1px (Shift: 10) by margin in the flow, by left / top when positioned.
  // A multiple selection moves together (one oide-canvas-edit, the others in also), or not at all.
  function nudgeStyles(el, dx, dy) {
    var cs = window.getComputedStyle(el);
    if (positioned(cs)) return shiftStyles(offsetOf(el, cs), dx, dy, false);
    var side = dx ? 'left' : 'top';
    // An auto margin (centred with margin: 0 auto, pushed with margin-left: auto) would become a
    // fixed px value that holds at this width only: say so instead.
    var inline = el.style.getPropertyValue('margin-' + side);
    if (inline === 'auto' || (pxv(cs['margin' + cap(side)]) > 0 && probeSame(el, 'margin-' + side, 'auto'))) return null;
    return [{ prop: 'margin-' + side, value: fmt(pxv(cs['margin' + cap(side)]) + (dx || dy)) }];
  }
  function nudge(key, step) {
    var dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    var dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    // Outermost only: an element inside another selected one moves with it.
    var els = extras.concat([selected]).filter(function (x, i, all) {
      return x.isConnected && !all.some(function (y) { return y !== x && y.contains(x); });
    });
    var plans = [];
    for (var i = 0; i < els.length; i++) {
      var styles = nudgeStyles(els[i], dx, dy);
      if (!styles) { post({ type: 'oide-canvas-refused', reason: 'auto-margin' }); return; }
      if (styles.length) plans.push({ el: els[i], styles: styles });
    }
    if (!plans.length) return;
    plans.forEach(function (p) { setLive(p.el, p.styles); });
    drawSelection();
    var main = plans[plans.length - 1];
    var m = { type: 'oide-canvas-edit', action: 'nudge', selector: selectorOf(main.el), page: page(), styles: main.styles };
    var s = map === 'on' ? srcOf(main.el) : null;
    if (s) m.src = s.src;
    if (plans.length > 1) {
      m.also = plans.slice(0, -1).map(function (p) {
        var o = { selector: selectorOf(p.el), styles: p.styles };
        var ps = map === 'on' ? srcOf(p.el) : null;
        if (ps) o.src = ps.src;
        return o;
      });
    }
    post(m);
    if (selected && selected.isConnected) post(infoOf(selected));
    if (extras.length) postMulti();
  }

  // ---- multiple selection (Shift+click, Shift+click in Layers)
  function toggleMulti(el) {
    if (!usable(el)) return;
    if (!selected) { selectEl(el); return; }
    var i = extras.indexOf(el);
    if (el === selected) {
      if (!extras.length) return;
      selected = extras.pop();
    } else if (i !== -1) extras.splice(i, 1);
    else if (extras.length < 49) { extras.push(selected); selected = el; }
    else return;
    endMeasure();
    if (selHover) selHover.style.display = 'none';
    drawSelection();
    post(infoOf(selected));
    postMulti();
  }
  function multiItem(el) {
    var cs = window.getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var o = positioned(cs) ? offsetOf(el, cs) : { left: 0, top: 0, right: 0, bottom: 0, ax: 'left', ay: 'top' };
    var it = { selector: selectorOf(el), tag: tagOf(el), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, position: String(cs.position || 'static').slice(0, 20), left: num(o.left), top: num(o.top), right: num(o.right), bottom: num(o.bottom), anchorX: o.ax, anchorY: o.ay };
    var s = map === 'on' ? el.getAttribute('data-oide-src') : null;
    if (s && s.length <= 600) it.src = s;
    var ni = treeOn ? treeEls.indexOf(el) : -1;
    if (ni >= 0) it.node = ni;
    return it;
  }
  function postMulti() {
    var els = selected && extras.length ? extras.concat([selected]) : [];
    var m = { type: 'oide-multi-selected', page: page(), items: els.map(multiItem) };
    var p = els.length ? els[0].parentElement : null;
    if (p && p !== document.documentElement && els.every(function (x) { return x.parentElement === p; })) {
      var pcs = window.getComputedStyle(p);
      m.parent = { selector: selectorOf(p), tag: tagOf(p), display: String(pcs.display || '').slice(0, 300), flexDirection: String(pcs.flexDirection || '').slice(0, 300), flexWrap: String(pcs.flexWrap || '').slice(0, 300) };
      var ps = map === 'on' ? p.getAttribute('data-oide-src') : null;
      if (ps && ps.length <= 600) m.parent.src = ps;
    }
    post(m);
  }

  // ---- Insert where dropped or clicked: the element under a point, and where a new element goes by
  // it (before or after it along its parent's flow, or last inside a frame when the point is in the
  // frame's middle), drawn as an insertion line (and the frame's outline). An Assets drag over the
  // preview sends oide-drop-probe (x, y in the page's CSS pixels; clear ends it); placing
  // (oide-place-mode, a Frame or Text with nothing selected) follows the pointer and a click posts
  // the place with final: true; Esc posts oide-place-cancel.
  var placing = false;
  var placeLine = null;
  var placeBox = null;
  var lastPlace = null;
  function rowFlow(p) {
    if (!p) return false;
    var cs = window.getComputedStyle(p);
    return isGridD(cs.display) || (isFlexD(cs.display) && !/column/.test(String(cs.flexDirection || '')));
  }
  function placeAt(x, y) {
    var el = null;
    try { el = document.elementFromPoint(x, y); } catch (e) { el = null; }
    // Up to an element a new one can be placed by: the page's own (not a picker layer), with a
    // source when the page carries the map (main writes by it).
    while (el && el !== document.body && (ours(el) || !usable(el) || (map === 'on' && !el.getAttribute('data-oide-src')))) el = el.parentElement;
    if (!el || el === document.body || el === document.documentElement) return { zone: 'end', el: null, row: false };
    var r = rectOf(el);
    var row = rowFlow(el.parentElement);
    var ratio = row ? (r.w > 0 ? (x - r.l) / r.w : 0) : (r.h > 0 ? (y - r.t) / r.h : 0);
    var zone;
    if (!VOIDISH.test(el.tagName) && kindOf(el) === 'frame') zone = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'into';
    else zone = ratio < 0.5 ? 'before' : 'after';
    return { zone: zone, el: el, row: row };
  }
  function lastKid(el) { for (var c = el.lastElementChild; c; c = c.previousElementSibling) if (usable(c)) return c; return null; }
  function drawPlace(pl) {
    if (!placeLine) { placeLine = layer('background:#7AA2F7;border-radius:1px;'); placeLine.setAttribute('data-oide-place-line', ''); }
    if (!placeBox) placeBox = layer('border:1px dashed #7AA2F7;border-radius:2px;background:rgba(122,162,247,0.08);');
    placeBox.style.display = 'none';
    var row;
    var r;
    var after;
    if (pl.zone === 'before' || pl.zone === 'after') {
      row = pl.row;
      r = rectOf(pl.el);
      after = pl.zone === 'after';
    } else {
      // Last inside the frame (or the page): the line goes after its last child.
      var host = pl.el || document.body;
      if (pl.el) place(placeBox, pl.el, 0);
      var last = lastKid(host);
      row = last ? rowFlow(host) : false;
      r = rectOf(last || host);
      after = !!last;
      if (!last) { r = { l: r.l + 4, t: r.t + 4, r: r.r - 4, b: r.b - 4, w: Math.max(0, r.w - 8), h: Math.max(0, r.h - 8) }; }
    }
    var vw = window.innerWidth || 0;
    var vh = window.innerHeight || 0;
    if (row) {
      placeLine.style.left = ((after ? r.r + 1 : r.l - 2)) + 'px';
      placeLine.style.top = Math.max(0, r.t) + 'px';
      placeLine.style.width = '2px';
      placeLine.style.height = Math.max(2, Math.min(r.b, vh) - Math.max(0, r.t)) + 'px';
    } else {
      placeLine.style.left = Math.max(0, r.l) + 'px';
      placeLine.style.top = Math.max(0, Math.min(vh - 2, after ? r.b + 1 : r.t - 2)) + 'px';
      placeLine.style.width = Math.max(8, Math.min(r.r, vw) - Math.max(0, r.l)) + 'px';
      placeLine.style.height = '2px';
    }
    placeLine.style.display = 'block';
  }
  function clearPlace() {
    lastPlace = null;
    if (placeLine) placeLine.style.display = 'none';
    if (placeBox) placeBox.style.display = 'none';
  }
  function placeMsg(pl, final) {
    var el = pl.el;
    var m = { type: 'oide-drop-place', zone: pl.zone, selector: el ? selectorOf(el) : 'body', tag: el ? tagOf(el) : 'body', label: el ? layerName(el).slice(0, 80) : '', page: page(), final: !!final };
    var s = el && map === 'on' ? srcOf(el) : null;
    if (s) { m.src = s.src; m.instances = s.instances; }
    return m;
  }
  // Draw where a point would place, and tell the parent when that changes.
  function probe(x, y) {
    var pl = placeAt(x, y);
    drawPlace(pl);
    if (lastPlace && lastPlace.el === pl.el && lastPlace.zone === pl.zone) return;
    lastPlace = pl;
    post(placeMsg(pl, false));
  }
  function dropProbe(d) {
    if (d.clear === true) { clearPlace(); return; }
    if (typeof d.x !== 'number' || typeof d.y !== 'number' || !isFinite(d.x) || !isFinite(d.y)) return;
    probe(Math.max(0, Math.min(100000, d.x)), Math.max(0, Math.min(100000, d.y)));
  }
  function setPlacing(v) {
    placing = v === true;
    document.documentElement.style.cursor = placing ? 'crosshair' : '';
    if (!placing) clearPlace();
    else if (selHover) selHover.style.display = 'none';
  }

  // ---- By finger: a tap the Canvas passes on, and an element kept in the part of the page that is seen.
  function tapAt(d) {
    if (!canvasFrame || (!on && !selOn) || typeof d.x !== 'number' || typeof d.y !== 'number' || !isFinite(d.x) || !isFinite(d.y)) return;
    var el = null;
    try { el = document.elementFromPoint(d.x, d.y); } catch (e) { el = null; }
    if (!el) return;
    // A pin's number opens its comment.
    if (ours(el)) { if (el.click) el.click(); return; }
    var none = function () { /* no event to stop */ };
    var e = { type: 'click', target: el, clientX: d.x, clientY: d.y, shiftKey: false, altKey: false, preventDefault: none, stopPropagation: none };
    if (on) onMove(e);
    onClick(e);
  }
  var showing = null;
  // Room below the page's end while something covers the lower part, so that its last element can be scrolled above it.
  var below = null;
  function clearBelow() { if (below) below.remove(); below = null; }
  function addBelow(dy) {
    var de = document.documentElement;
    if (below || !showing.cover || dy <= de.scrollHeight - (window.innerHeight || 0) - (window.scrollY || 0)) return;
    below = document.createElement('div');
    below.setAttribute('data-oide-picker', '');
    below.setAttribute('aria-hidden', 'true');
    below.style.cssText = 'position:absolute;pointer-events:none;visibility:hidden;left:0;width:1px;top:' + de.scrollHeight + 'px;height:' + (showing.cover + 8) + 'px;';
    de.appendChild(below);
  }
  function showNow() {
    var el = showing && (showing.el || selected);
    if (!el || !el.isConnected) return;
    var r = el.getBoundingClientRect();
    var room = Math.max(0, (window.innerHeight || 0) - showing.cover);
    if (r.top >= 0 && r.bottom <= room) return;
    // Inside boxes that scroll first, then the page: its lower end above what covers it, its top always in view.
    try { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch (e) { /* old engine */ }
    r = el.getBoundingClientRect();
    var dy = r.bottom > room - 8 ? r.bottom - room + 8 : 0;
    dy = Math.min(dy, r.top - 8);
    if (dy > 0) addBelow(dy);
    if (dy) try { window.scrollBy({ left: 0, top: dy, behavior: 'instant' }); } catch (e) { window.scrollBy(0, dy); }
    reposition();
  }
  function show(d) {
    showing = null;
    clearBelow();
    if (d.selector === null) { hoverEl = null; if (hover) hover.style.display = 'none'; return; }
    var el = null;
    if (typeof d.selector === 'string') {
      if (d.selector.length <= 500) try { el = document.querySelector(d.selector); } catch (e) { el = null; }
      if (!el) return;
    }
    showing = { el: el, cover: typeof d.cover === 'number' && isFinite(d.cover) ? Math.max(0, Math.min(100000, d.cover)) : 0, left: 5 };
    showNow();
  }

  function setVars(list) {
    var root = document.documentElement;
    list.slice(0, 200).forEach(function (v) {
      if (!v || typeof v.name !== 'string' || !/^--[A-Za-z0-9_-]{1,100}$/.test(v.name)) return;
      if (v.value === null) root.style.removeProperty(v.name);
      else if (typeof v.value === 'string' && v.value.length <= 200 && !/[;{}<>]/.test(v.value)) root.style.setProperty(v.name, v.value);
    });
  }

  window.addEventListener('message', function (e) {
    if (e.source !== host) return;
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'oide-pick-mode') setOn(d.on);
    else if (d.type === 'oide-select-mode') setSel(d.on);
    else if (d.type === 'oide-canvas-frame') { canvasFrame = d.on === true; if (canvasFrame) { cancelDrag(); lastHeight = ''; postHeight(); heightSoon(); } drawSelection(); }
    else if (d.type === 'oide-select-clear') { if (selOn && selected) clearSelection(); }
    else if (d.type === 'oide-select-nav' && typeof d.to === 'string') go(d.to, typeof d.levels === 'number' && isFinite(d.levels) ? Math.max(0, Math.min(50, Math.floor(d.levels))) : 0);
    else if (d.type === 'oide-tap') tapAt(d);
    else if (d.type === 'oide-show') show(d);
    else if (d.type === 'oide-pins' && Array.isArray(d.pins)) {
      pinScale = typeof d.scale === 'number' && isFinite(d.scale) ? Math.max(0.1, Math.min(4, d.scale)) : 1;
      pins = d.pins.filter(function (p) { return p && typeof p.selector === 'string' && p.selector.length <= 500 && typeof p.n === 'number' && p.n >= 1 && p.n <= 1e6 && Math.floor(p.n) === p.n; }).slice(0, 100);
      drawPins();
    } else if (d.type === 'oide-check') {
      var id = typeof d.id === 'number' && d.id >= 0 && d.id < 1e9 ? Math.floor(d.id) : 0;
      var res = runCheck();
      post({ type: 'oide-check-result', id: id, page: page(), findings: res.findings, truncated: res.truncated, viewport: { w: res.vw, h: window.innerHeight || 1 } });
    } else if (d.type === 'oide-highlight') highlight(d.selector);
    else if (d.type === 'oide-set-vars' && Array.isArray(d.vars)) setVars(d.vars);
    else if (d.type === 'oide-apply-style') applyStyle(d);
    else if (d.type === 'oide-edit-text') { if (selOn && !canvasFrame && selected) startText(selected); }
    else if (d.type === 'oide-tree-watch') watchTree(d.on);
    else if (d.type === 'oide-select-node') selectRow(d);
    else if (d.type === 'oide-hide') { var hel = rowEl(d); if (hel) setHidden(hel, d.hidden === true); }
    else if (d.type === 'oide-drop-probe') dropProbe(d);
    else if (d.type === 'oide-place-mode') setPlacing(d.on === true);
    else if (d.type === 'oide-structure' && typeof d.op === 'string') structure(d);
    else if (d.type === 'oide-scroll-sync') scrollSync = d.on === true;
    else if (d.type === 'oide-scroll-to' && typeof d.x === 'number' && typeof d.y === 'number' && isFinite(d.x) && isFinite(d.y)) scrollBack(scrollPx(d.x), scrollPx(d.y));
  });
  // The page's scroll position (oide-scroll): a preview reloaded with new edits opens where the user
  // was, and Compare › Visual scrolls the other version's frame with it. At most every 150 ms; once per
  // animation frame while the parent has turned scroll sync on (oide-scroll-sync), so the two frames
  // move together. oide-scroll-to puts the page there: instantly (a page with scroll-behavior: smooth
  // would animate, post its in-between offsets and pull the other frame back), tried again for a
  // second as a React design renders (and grows tall enough) after load. An offset it was asked for is
  // not posted back, and the person's own scroll, or a newer oide-scroll-to, stops the retries.
  var scrollSync = false;
  var scrollTimer = null;
  var scrollQueued = false;
  var applied = null;
  var setting = false;
  var scrollGen = 0;
  function scrollPx(v) { return Math.max(0, Math.min(10000000, Math.round(v))); }
  function scrollPos() { return { x: scrollPx(window.scrollX || 0), y: scrollPx(window.scrollY || 0) }; }
  function scrollIsOurs(at) { return !!applied && Math.abs(applied.x - at.x) < 2 && Math.abs(applied.y - at.y) < 2; }
  function scrollNow(x, y) {
    setting = true;
    try { window.scrollTo({ left: x, top: y, behavior: 'instant' }); } catch (e) {
      try { window.scrollTo(x, y); } catch (e2) { /* old engine */ }
    }
    setting = false;
    applied = scrollPos();
  }
  function scrollBack(x, y) {
    var gen = ++scrollGen;
    var tries = 0;
    (function go() {
      if (gen !== scrollGen) return;
      scrollNow(x, y);
      if (++tries < 10 && (Math.abs((window.scrollY || 0) - y) > 1 || Math.abs((window.scrollX || 0) - x) > 1)) setTimeout(go, 100);
    })();
  }
  function reportScroll() {
    scrollTimer = null;
    scrollQueued = false;
    var at = scrollPos();
    if (!scrollIsOurs(at)) post({ type: 'oide-scroll', x: at.x, y: at.y });
  }
  window.addEventListener('scroll', function () {
    if (setting || scrollIsOurs(scrollPos())) return;
    // The person scrolled: no scroll-back in progress moves the page again.
    applied = null;
    scrollGen++;
    if (scrollSync) {
      if (scrollQueued) return;
      scrollQueued = true;
      if (window.requestAnimationFrame) window.requestAnimationFrame(reportScroll);
      else setTimeout(reportScroll, 16);
    } else if (!scrollTimer) scrollTimer = setTimeout(reportScroll, 150);
  });
  document.addEventListener('mousemove', onMove, true);
  // Before swallow: a press on a handle or the selection starts a canvas gesture.
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('mouseup', onUp, true);
  document.addEventListener('pointerdown', swallow, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('dblclick', onDblClick, true);
  document.addEventListener('focusout', function (e) { if (editing && e.target === editing) commitText(); }, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKeyUp, true);
  // A Canvas frame: Ctrl/Cmd+wheel (a trackpad pinch too) zooms the Canvas, not the page.
  document.addEventListener('wheel', function (e) {
    if (!canvasFrame || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    var clip = function (v, m) { v = Number(v) || 0; return Math.max(-m, Math.min(m, v)); };
    post({ type: 'oide-wheel', x: clip(e.clientX, 100000), y: clip(e.clientY, 100000), deltaX: clip(e.deltaX, 10000), deltaY: clip(e.deltaY, 10000), deltaMode: e.deltaMode === 1 || e.deltaMode === 2 ? e.deltaMode : 0 });
  }, { passive: false, capture: true });
  // A Canvas frame: the page's full height (Full height), now and after the page or the frame changes
  // size, with the viewport height it was measured at (vh). The Canvas keeps only a measurement made at
  // the device's height: one made while the frame shows the page at full height would grow with any
  // content sized by the viewport (100vh), and feed back on itself.
  function postHeight() {
    if (!canvasFrame) return;
    // The body's own height (its content), not the document's: that is never less than the frame, so a
    // Full height frame could never shrink again. A page without a body falls back to the document.
    var de = document.documentElement;
    var b = document.body;
    var h = 0;
    if (b) {
      var mb = 0;
      try { mb = parseFloat(window.getComputedStyle(b).marginBottom) || 0; } catch (e) { /* detached */ }
      h = Math.max(b.scrollHeight, b.getBoundingClientRect().bottom + (window.scrollY || 0) + mb);
    }
    if (!(h > 0)) h = de ? de.scrollHeight : 0;
    var vh = Math.min(1000000, Math.max(0, Math.round(window.innerHeight || 0)));
    var key = Math.round(h) + 'x' + vh;
    if (!(h > 0) || key === lastHeight) return;
    lastHeight = key;
    post({ type: 'oide-page-height', h: Math.min(1000000, Math.round(h)), vh: vh });
  }
  function heightSoon() { if (!canvasFrame || heightTimer) return; heightTimer = setTimeout(function () { heightTimer = null; postHeight(); }, 200); }
  if (typeof ResizeObserver === 'function') {
    try { var ro = new ResizeObserver(heightSoon); ro.observe(document.documentElement); if (document.body) ro.observe(document.body); } catch (e) { /* old engine */ }
  }
  window.addEventListener('load', heightSoon);
  // The frame resized (a new width, or Full height on or off): measure again, even if the page is as tall.
  window.addEventListener('resize', heightSoon);
  window.addEventListener('blur', function () { endMeasure(); if (drag) finishDrag(null); });
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  // The frame got its new size a moment after the message that asked to show an element.
  // The keyboard and a sheet change the frame's height: the element stays in view until the person moves the page.
  // Around a resize the browser may scroll once more on its own: put right too, a few times at most (a page may scroll itself).
  window.addEventListener('resize', function () { if (showing) showing.left = 5; showNow(); });
  window.addEventListener('scroll', function () { if (showing && showing.left-- > 0) showNow(); });
  ['touchmove', 'wheel'].forEach(function (t) { window.addEventListener(t, function () { showing = null; }, { capture: true, passive: true }); });
  // React designs render after load: draw the pins again once the page has settled.
  window.addEventListener('load', function () {
    setTimeout(function () {
      settled = true;
      drawPins();
      if (flashLater) highlight(flashLater);
    }, 300);
  });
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

/** At most this many files of one artifact have a draft at once (the entry and an open file, with room to spare). */
const MAX_DRAFT_FILES = 8;
/** At most this many artifacts have drafts at once; setting one more forgets the one set longest ago. */
const MAX_DRAFT_ARTIFACTS = 16;

/** Why `PreviewDrafts.set` refused (the IPC handler turns it into an IpcError with this code). */
export class PreviewDraftError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'invalid_input',
  ) {
    super(message);
  }
}

/**
 * Unsaved edits the open view previews live (`artifacts.previewDraft`): per artifact, the text of
 * the files the user is editing, for the version they belong to. Only in memory, never written to
 * disk: cleared by the renderer (save, discard, close), on any new version (core.ts: the user's own
 * save or someone else's change) and gone at quit. Served only under DRAFT_PREFIX.
 */
export class PreviewDrafts {
  private readonly byId = new Map<string, { version: number; files: Map<string, string> }>();
  /** Bumped by each clear, so a `set` still checking the file when it was cleared does not land after it. */
  private readonly gens = new Map<string, number>();

  /** Set (or with null, clear) the draft of one text file of the artifact's current version. */
  async set(artifacts: ArtifactStore, id: string, path: string, content: string | null): Promise<void> {
    if (content === null) return this.clear(id, path);
    if (!isSafeArtifactPath(path)) throw new PreviewDraftError('Not a valid file path inside an artifact', 'invalid_input');
    if (Buffer.byteLength(content, 'utf8') > ARTIFACT_LIMITS.fileBytes) throw new PreviewDraftError(`${path} is too large to preview.`, 'invalid_input');
    let meta: ArtifactMeta;
    try {
      meta = artifacts.metaOf(id);
    } catch {
      throw new PreviewDraftError(`Unknown artifact ${id}`, 'not_found');
    }
    if (meta.version === 0) throw new PreviewDraftError(`${meta.title} has no files yet.`, 'invalid_input');
    const gen = this.genOf(id, path);
    const file = (await artifacts.files(id)).find((f) => f.path === path);
    if (!file?.text) throw new PreviewDraftError(`${path} is not a text file of ${meta.title}.`, 'invalid_input');
    // Cleared, or a new version, while the files were listed: this draft is already out of date.
    if (this.genOf(id, path) !== gen) return;
    try {
      if (artifacts.metaOf(id).version !== meta.version) return;
    } catch {
      return;
    }
    const prev = this.byId.get(id);
    const entry = prev && prev.version === meta.version ? prev : { version: meta.version, files: new Map<string, string>() };
    if (!entry.files.has(path) && entry.files.size >= MAX_DRAFT_FILES) throw new PreviewDraftError('Too many unsaved files to preview at once.', 'invalid_input');
    entry.files.set(path, content);
    // Most recently set last, so the oldest is the one forgotten past the cap.
    this.byId.delete(id);
    this.byId.set(id, entry);
    for (const old of this.byId.keys()) {
      if (this.byId.size <= MAX_DRAFT_ARTIFACTS) break;
      this.clear(old);
    }
  }

  /** Forget one file's draft, or (no path) every draft of the artifact. */
  clear(id: string, path?: string): void {
    this.gens.set(id, (this.gens.get(id) ?? 0) + 1);
    if (path !== undefined) this.gens.set(`${id}\0${path}`, (this.gens.get(`${id}\0${path}`) ?? 0) + 1);
    const entry = this.byId.get(id);
    if (!entry) return;
    if (path === undefined) this.byId.delete(id);
    else {
      entry.files.delete(path);
      if (entry.files.size === 0) this.byId.delete(id);
    }
  }

  clearAll(): void {
    for (const id of [...this.byId.keys()]) this.clear(id);
  }

  /** The draft of `path`, only while the artifact is still at the version it was set for. */
  get(id: string, path: string, version: number): string | undefined {
    const entry = this.byId.get(id);
    return entry && entry.version === version ? entry.files.get(path) : undefined;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  private genOf(id: string, path: string): string {
    return `${this.gens.get(id) ?? 0}:${this.gens.get(`${id}\0${path}`) ?? 0}`;
  }
}

const JS_MIME = 'text/javascript; charset=utf-8';
const HTML_MIME = 'text/html; charset=utf-8';

/**
 * What `oide-artifact://<id>/<path>` answers: the runtime (only `__oide/react-runtime.js`, only for
 * an artifact that exists), the generated page for a React design's `index.html` or a React
 * variation's `variants/<name>.jsx.html`, or a file inside
 * the artifact's folder (resolveArtifactUrl and its checks). Under `__oide/v/<n>/` the same for a past
 * version (ADR 0048). Under `__oide/draft/` the current version, except that a file with a draft in
 * `drafts` is answered with the draft (a React design's page is built from its entry's draft).
 * Anything else is null (404).
 */
export async function resolveArtifactRequest(artifacts: ArtifactStore, url: string, runtimeFile: string | undefined, drafts?: PreviewDrafts): Promise<ArtifactResponse | null> {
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
  // `__oide` is oIDE's own namespace (case-folded, as Windows and macOS ignore case): exact files, and
  // past versions under `__oide/v/<n>/` (exact spelling, a plain number; ADR 0048).
  const first = rel.split(/[\\/]/)[0]?.toLowerCase().replace(/[. ]+$/, '');
  if (first === '__oide') {
    const past = /^__oide\/v\/([1-9][0-9]{0,8})\/(.*)$/s.exec(rel);
    if (past) return resolveVersionRequest(artifacts, meta, Number(past[1]), past[2]!);
    if (rel === PICKER_PATH) return { body: PICKER_SOURCE, mime: JS_MIME };
    if (rel === NET_PATH) return { body: NET_SOURCE, mime: JS_MIME };
    if (rel === BLOCK_VIEW_PATH) return { body: BLOCK_VIEW_SOURCE, mime: JS_MIME };
    if (rel.startsWith(DRAFT_PREFIX)) return draftResponse(artifacts, meta, u, rel.slice(DRAFT_PREFIX.length), drafts);
    return rel === REACT_RUNTIME_PATH && runtimeFile ? { file: runtimeFile, mime: JS_MIME } : null;
  }
  return savedResponse(artifacts, meta, url, rel);
}

/** A file of the draft preview: its draft when it has one, else the saved file. */
async function draftResponse(artifacts: ArtifactStore, meta: ArtifactMeta, u: URL, path: string, drafts: PreviewDrafts | undefined): Promise<ArtifactResponse | null> {
  // The same path rules as a saved file (no `..`, no oIDE names, no backslashes), before anything else.
  if (meta.version === 0 || !isSafeArtifactPath(path)) return null;
  if (isReactDesign(meta) && path === HTML_DESIGN_ENTRY) {
    const source = drafts?.get(meta.id, safeEntry(meta), meta.version);
    // Unsaved text: its places are not the stored file's, so no source map (ADR 0046).
    if (source !== undefined) return { body: reactPreviewPage(source, { file: safeEntry(meta), sourceMap: false }), mime: HTML_MIME };
  } else {
    const draft = drafts?.get(meta.id, path, meta.version);
    if (draft !== undefined) {
      const mime = artifactMimeOf(path);
      return { body: /^text\/html\b/i.test(mime) ? withFrameScripts(draft) : draft, mime };
    }
  }
  const saved = `${u.protocol}//${u.host}/${path.split('/').map(encodeURIComponent).join('/')}`;
  return savedResponse(artifacts, meta, saved, path);
}

/** A file of the saved version (`rel` is the decoded path of `url`). */
async function savedResponse(artifacts: ArtifactStore, meta: ArtifactMeta, url: string, rel: string): Promise<ArtifactResponse | null> {
  const id = meta.id;
  if (meta.version === 0) return null; // nothing retrieved yet
  // `?oide-map=off` (thumbnails, captures): served without the source map (ADR 0046).
  const params = new URL(url).searchParams;
  const sourceMap = params.get(SOURCE_MAP_PARAM) !== 'off';
  // `?oide-block=<name>` (Assets › Blocks thumbnails): only that block shows.
  const block = params.get(BLOCK_VIEW_PARAM);
  if (isReactDesign(meta) && rel === HTML_DESIGN_ENTRY) {
    try {
      const { content } = await artifacts.read(id);
      return { body: reactPreviewPage(content, { file: safeEntry(meta), sourceMap }), mime: HTML_MIME };
    } catch {
      return null;
    }
  }
  // A React variation (artifacts.md › Variations): `variants/<name>.jsx` previews through a generated
  // page at `variants/<name>.jsx.html`, read through the store (its path checks), like the entry's.
  if (meta.kind === 'design' && REACT_VARIANT_PAGE.test(rel)) {
    try {
      const src = await artifacts.readFile(id, rel.slice(0, -'.html'.length));
      return src.encoding === 'utf8' ? { body: reactPreviewPage(src.data), mime: HTML_MIME } : null;
    } catch {
      return null;
    }
  }
  const hit = resolveArtifactUrl(artifacts, url);
  // Every HTML page gets the network reporter and the point-and-comment picker (inert until the
  // Artifacts screen turns it on), and the source map unless the URL turns it off (ADR 0046).
  if (hit && /^text\/html\b/i.test(hit.mime)) {
    try {
      const body = withFrameScripts(await readFile(hit.file, 'utf8'), sourceMap ? rel : undefined);
      return { body: block ? `${body}\n${blockViewTag(block)}\n` : body, mime: hit.mime };
    } catch {
      return null;
    }
  }
  return hit;
}

/**
 * File `rel` of version `version`'s snapshot, or null: what `__oide/v/<n>/<rel>` answers. The path
 * must be a valid artifact path (no `..`, backslash, NUL, reserved or 8.3 names), then goes through
 * `fileInsideFolder` on the snapshot's real folder with links refused. A React design's past version
 * answers `index.html` with the generated page of the entry that version had.
 */
async function resolveVersionRequest(artifacts: ArtifactStore, meta: ArtifactMeta, version: number, rel: string): Promise<ArtifactResponse | null> {
  if (meta.version === 0 || !isSafeArtifactPath(rel)) return null;
  let dir: string;
  let entry: string;
  try {
    const snap = await artifacts.versionSnapshot(meta.id, version);
    dir = realpathSync.native(snap.dir);
    entry = snap.entry;
  } catch {
    return null;
  }
  const react = meta.kind === 'design' && isReactEntry(entry) && rel === HTML_DESIGN_ENTRY;
  const hit = fileInsideFolder(dir, react ? entry : rel, { noLinks: true });
  if (!hit) return null;
  // Every HTML page gets the network reporter and the picker, as the current version's do. A past
  // version is read-only: no source map (ADR 0046), nothing to edit there.
  if (react ||/^text\/html\b/i.test(hit.mime)) {
    try {
      const text = await readFile(hit.file, 'utf8');
      return react ? { body: reactPreviewPage(text, { file: entry, sourceMap: false }), mime: HTML_MIME } : { body: withFrameScripts(text), mime: hit.mime };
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
 * the generated page at `index.html`. `draft`: the same page under DRAFT_PREFIX (unsaved edits).
 * `sourceMap: false` (thumbnails, captures) serves the page without the `data-oide-src` attributes
 * (ADR 0046).
 */
export function previewUrlOf(meta: Pick<ArtifactMeta, 'id' | 'kind' | 'entry'>, opts: { draft?: boolean; sourceMap?: boolean } = {}): string {
  const path = isReactDesign(meta) ? HTML_DESIGN_ENTRY : safeEntry(meta);
  const url = `${ARTIFACT_SCHEME}://${encodeURIComponent(meta.id)}/${opts.draft ? DRAFT_PREFIX : ''}${path.split('/').map(encodeURIComponent).join('/')}`;
  return opts.sourceMap === false ? withoutSourceMap(url) : url;
}

/**
 * `oide-artifact://<id>/__oide/v/<n>/<entry>`: version n's entry (from `versionSnapshot`), each
 * segment encoded, so its relative links resolve inside the same snapshot. A React entry opens on the
 * generated page at `index.html` (ADR 0048).
 */
export function versionPreviewUrlOf(meta: Pick<ArtifactMeta, 'id' | 'kind'>, version: number, entry: string): string {
  const path = meta.kind === 'design' && isReactEntry(entry) ? HTML_DESIGN_ENTRY : entry;
  return `${ARTIFACT_SCHEME}://${encodeURIComponent(meta.id)}/${VERSION_PREFIX}${version}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
